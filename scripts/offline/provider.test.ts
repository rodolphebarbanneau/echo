import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { launchFixture } from "./provider.ts";
import { offlineEnvironment } from "./environment.ts";
import { getFreePort } from "../shared/server-process.ts";

function temporaryHome(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "echo-offline-"));
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return home;
}

test("Offline profiles allowlist the environment and cannot start without IPC", (t) => {
  const home = temporaryHome(t);
  const env = offlineEnvironment(home);
  assert.equal(env.USERPROFILE, home);
  assert.equal(env.HOME, home);
  assert.equal(env.T3CODE_ENVIRONMENT_LABEL, "Demo workstation");
  for (const key of [
    "NODE_OPTIONS",
    "OPENAI_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "GITHUB_TOKEN",
    "SSH_AUTH_SOCK",
    "HTTP_PROXY",
    "T3CODE_RELAY_URL",
    "ECHO_PUBLIC_URL",
  ]) {
    assert.equal(env[key], undefined);
  }
  const result = spawnSync(process.execPath, [join(import.meta.dirname, "child.ts")], {
    cwd: home,
    env,
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Missing isolated fixture process/);
});

test("A demo inside a checkout only discovers its own Git repositories", (t) => {
  const checkout = temporaryHome(t);
  const home = join(checkout, "demo");
  const env = offlineEnvironment(home);
  const options = { env, encoding: "utf8", windowsHide: true } as const;
  execFileSync("git", ["init", "--quiet", checkout], options);
  const outside = spawnSync("git", ["rev-parse", "--show-toplevel"], { ...options, cwd: home });
  assert.notEqual(outside.status, 0);
  const project = join(home, "project");
  execFileSync("git", ["init", "--quiet", project], options);
  assert.equal(
    execFileSync("git", ["rev-parse", "--is-inside-work-tree"], {
      ...options,
      cwd: project,
    }).trim(),
    "true",
  );
});

test(
  "Resolve workspace links without granting access to the parent directory",
  {
    skip: process.platform === "win32",
  },
  (t) => {
    const home = temporaryHome(t);
    symlinkSync("local", join(home, "redirected"));
    const guard = new URL("./guard.ts", import.meta.url).href;
    const result = spawnSync(
      process.execPath,
      [
        "--permission",
        "--allow-fs-read=" + import.meta.dirname,
        "--allow-fs-read=" + home,
        "--allow-fs-write=" + home,
        "--input-type=module",
        "-e",
        [
          "import { installFixtureGuard } from " + JSON.stringify(guard) + ";",
          "import { realpath, readdirSync } from 'node:fs';",
          "import { promisify } from 'node:util';",
          "import assert from 'node:assert/strict';",
          "installFixtureGuard(1234, () => process.exit(1));",
          "assert.throws(() => readdirSync('..'), {code:'ERR_ACCESS_DENIED'});",
          "const resolve = promisify(realpath);",
          "assert.equal(await resolve('config'), process.cwd() + '/config');",
          "assert.equal(await resolve('redirected'), process.cwd() + '/local');",
        ].join("\n"),
      ],
      { cwd: home, env: offlineEnvironment(home), encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
  },
);

test(
  "The Linux search library can identify libc without child process permission",
  {
    skip: process.platform !== "linux",
  },
  (t) => {
    const home = temporaryHome(t);
    const guard = new URL("./guard.ts", import.meta.url).href;
    const result = spawnSync(
      process.execPath,
      [
        "--permission",
        "--allow-fs-read=" + import.meta.dirname,
        "--input-type=module",
        "-e",
        [
          "import { installFixtureGuard } from " + JSON.stringify(guard) + ";",
          "import { execSync } from 'child_process';",
          "import assert from 'node:assert/strict';",
          "const blocked = [];",
          "installFixtureGuard(1234, (name) => blocked.push(name));",
          "const probe = command => execSync(command, { encoding: 'utf-8', timeout: 5000 });",
          "assert.equal(process.permission.has('child'), false);",
          "const expected = process.report.getReport().header.glibcVersionRuntime ? 'glibc' : 'musl';",
          "assert.equal(probe('ldd --version 2>&1'), expected);",
          "assert.deepEqual(blocked, []);",
          "assert.throws(() => probe('ldd --version 2>&1 && echo unexpected'));",
          "assert.deepEqual(blocked, ['providerProcesses']);",
        ].join("\n"),
      ],
      { cwd: home, env: offlineEnvironment(home), encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
  },
);

test("Rejected calls stay visible even when a caller catches the error", (t) => {
  const home = temporaryHome(t);
  const guard = new URL("./guard.ts", import.meta.url).href;
  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      [
        "import { installFixtureGuard } from " + JSON.stringify(guard) + ";",
        "import { connect } from 'node:net'; import { execFile, execFileSync } from 'node:child_process';",
        "const deny = installFixtureGuard(1234, (name) => console.log(name));",
        "for (const attempt of [deny, () => connect(4321,'127.0.0.1'),",
        "  () => execFileSync('echo-never-execute', []), () => execFile('gh', ['--version']),",
        "  () => execFile('taskkill', ['/pid','not-a-fixture-pid','/T','/F'], {windowsHide:true})]) {",
        "  try { attempt(); process.exit(1); } catch {}",
        "}",
      ].join("\n"),
    ],
    { cwd: home, env: offlineEnvironment(home), encoding: "utf8", windowsHide: true },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split(/\r?\n/), [
    "realAdapters",
    "externalConnections",
    "providerProcesses",
    "providerProcesses",
    "providerProcesses",
  ]);
});

test(
  "Opening Settings can check voice support without probing hardware or stopping the demo",
  { timeout: 100_000 },
  async (t) => {
    const port = await getFreePort();
    const home = temporaryHome(t);
    const alias = join(temporaryHome(t), "linked-home");
    symlinkSync(home, alias, "junction");
    const server = launchFixture(alias, port);
    try {
      assert.equal(server.home, realpathSync.native(home));
      const base = `http://127.0.0.1:${port}`;
      const session = await fetch(base + "/api/auth/browser-session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ credential: await server.waitForPairing() }),
      });
      assert.equal(session.status, 200);
      const cookie = session.headers
        .getSetCookie()
        .map((entry) => entry.split(";", 1)[0])
        .join("; ");
      const voice = await fetch(base + "/api/voice/status", { headers: { cookie } });
      assert.equal(voice.status, 200);
      assert.equal(((await voice.json()) as { supported: boolean }).supported, false);

      const snapshot = await fetch(base + "/api/echo/rpc", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ method: "echo.sync.snapshot", payload: {} }),
      });
      assert.equal(snapshot.status, 200);
      assert.equal(((await snapshot.json()) as { ok: boolean }).ok, true);
    } finally {
      // Stop the child before temporaryHome removes its open databases on Windows.
      await server.stop();
    }
    server.assertIsolated();
  },
);

test(
  "Broken registration aborts before the engine or a session can start",
  { timeout: 100_000 },
  async (t) => {
    const home = temporaryHome(t);
    const server = launchFixture(home, await getFreePort(), "broken");
    t.after(server.stop);
    const [code] = await once(server.child, "close");
    assert.notEqual(code, 0);
    assert.match(server.logTail(), /Offline provider registration failed before engine startup/);
    assert.equal(server.counters.verified, 0);
    assert.equal(server.counters.registrationFailures, 1);
    assert.equal(server.counters.realAdapters, 0);
    assert.equal(server.counters.sessions + server.counters.requests, 0);
    assert.equal(server.counters.providerProcesses + server.counters.externalConnections, 0);
    assert.throws(server.assertIsolated, /Offline isolation failed/);
  },
);
