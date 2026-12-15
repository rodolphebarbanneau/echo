// oxlint-disable effecttsgo/node-builtin-import -- Two real offline desktop backends, isolated in a temporary test profile.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as Net from "@t3tools/shared/Net";
import {
  AuthAccessTokenType,
  AuthEnvironmentBootstrapTokenType,
  AuthStandardClientScopes,
  AuthTokenExchangeGrantType,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpClient, HttpClientRequest } from "effect/http";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import * as NodeTimersPromises from "node:timers/promises";
import { expect, it } from "vite-plus/test";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as Pool from "../backend/DesktopBackendPool.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { buildHostConfig, startEchoHosts, startHost } from "./EchoHostServices.ts";
import {
  createHost,
  hostPaths,
  initializeRegistry,
  readVerifiedHost,
  requireRegistry,
  saveRegistry,
  updateHost,
  type Host,
} from "./EchoHostRegistry.ts";

function launchConfig(stateDir: string, host: Host, backendEntryPath: string) {
  // Restrict PATH to the runtime and system utilities. No user agent executable or login shell.
  const git = process.env.PATH?.split(NodePath.delimiter).find((dir) =>
    NodeFS.existsSync(NodePath.join(dir, process.platform === "win32" ? "git.exe" : "git")),
  );
  const path = [
    git,
    NodePath.dirname(process.execPath),
    process.platform === "win32"
      ? NodePath.join(process.env.SystemRoot ?? "C:\\Windows", "System32")
      : "/usr/bin",
  ]
    .filter(Boolean)
    .join(NodePath.delimiter);
  return Effect.runPromise(
    buildHostConfig(
      host,
      { stateDir, backendEntryPath, isPackaged: false, compileCachePath: "" },
      {
        PATH: path,
        SystemRoot: process.env.SystemRoot,
        WINDIR: process.env.WINDIR,
        ComSpec: process.env.ComSpec,
        PATHEXT: process.env.PATHEXT,
        HOME: stateDir,
        USERPROFILE: stateDir,
      },
    ).pipe(Effect.provide(Layer.merge(Net.layer, NodeCrypto.layer))),
  );
}

it("rotates independent per-host credentials and never reuses a primary home", async () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-host-launch-"));
  try {
    initializeRegistry(dir);
    const a = createHost(dir, { kind: "create", name: "One" });
    const b = createHost(dir, { kind: "create", name: "Two" });
    const one = await launchConfig(dir, a, "fixture");
    const two = await launchConfig(dir, b, "fixture");
    expect(one.extendEnv).toBe(false);
    expect(one.bootstrap.t3Home).not.toEqual(two.bootstrap.t3Home);
    expect(one.bootstrap.desktopBootstrapToken === two.bootstrap.desktopBootstrapToken).toBe(false);
    expect(one.bootstrap.desktopBootstrapSecret === two.bootstrap.desktopBootstrapSecret).toBe(
      false,
    );
    expect(
      (await Effect.runPromise(one.currentBootstrapToken!)) === one.bootstrap.desktopBootstrapToken,
    ).toBe(true);
    expect(one.bootstrap.host).toEqual("127.0.0.1");
    for (const { bootstrap } of [one, two]) {
      expect(bootstrap.desktopBrowserFd).toBeUndefined();
      expect(bootstrap.desktopBrowserControlFd).toBeUndefined();
    }
    expect(one.args).toEqual(["fixture", "--bootstrap-fd", "3"]);
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

it("prepares private CLI homes before the first probe and leaves native discovery alone", async () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-host-profiles-"));
  try {
    initializeRegistry(dir);
    const local = createHost(dir, { kind: "create", name: "Personal", agentProfile: "system" });
    const privateHost = createHost(dir, {
      kind: "create",
      name: "Separate",
      agentProfile: "workspace",
    });
    const native = await launchConfig(dir, local, "fixture");
    expect(native.env.HOME).toBe(dir);
    expect(native.env.USERPROFILE).toBe(dir);
    expect(native.env.CODEX_HOME).toBeUndefined();
    expect(native.env.CLAUDE_CONFIG_DIR).toBeUndefined();
    expect(native.extendEnv).toBe(false);
    expect(native.env.T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING).toBe("1");
    const first = await launchConfig(dir, privateHost, "fixture");
    expect(first.env.T3CODE_HOME).not.toBe(native.env.T3CODE_HOME);
    expect(first.env.ECHO_HOME).not.toBe(native.env.ECHO_HOME);
    const home = NodePath.join(hostPaths(dir, privateHost).home, "profile");
    expect(first.env.CODEX_HOME).toBe(NodePath.join(home, ".codex"));
    expect(first.env.CLAUDE_CONFIG_DIR).toBe(NodePath.join(home, ".claude"));
    for (const key of ["CODEX_HOME", "CLAUDE_CONFIG_DIR"]) {
      const folder = first.env[key]!;
      const stat = NodeFS.statSync(folder);
      expect(stat.isDirectory()).toBe(true);
      if (process.platform !== "win32") expect(stat.mode & 0o077).toBe(0);
      NodeFS.writeFileSync(NodePath.join(folder, "existing"), "unchanged");
    }
    const second = await launchConfig(dir, privateHost, "fixture");
    for (const key of ["CODEX_HOME", "CLAUDE_CONFIG_DIR"]) {
      expect(NodeFS.readFileSync(NodePath.join(second.env[key]!, "existing"), "utf8")).toBe(
        "unchanged",
      );
    }
    await expect(
      launchConfig(dir, { ...privateHost, agentProfile: "system" }, "fixture"),
    ).rejects.toThrow(/unavailable/u);
    for (const folder of [".codex", ".claude"]) {
      expect(NodeFS.existsSync(NodePath.join(dir, folder))).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(hostPaths(dir, local).home, "profile", folder))).toBe(
        false,
      );
    }
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

it("never prepares a workspace whose folder is gone and refuses to relaunch one that disappears", async () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-host-missing-"));
  try {
    initializeRegistry(dir);
    const kept = createHost(dir, { kind: "create", name: "One" });
    const gone = createHost(dir, { kind: "create", name: "Gone" });
    NodeFS.rmSync(hostPaths(dir, gone).home, { recursive: true });
    const specs: Pool.BackendInstanceSpec[] = [];
    let restarts = 0;
    const pool = {
      get: () =>
        Effect.succeed(
          specs.length
            ? Option.some({
                start: Effect.sync(() => {
                  restarts += 1;
                }),
              })
            : Option.none(),
        ),
      register: (spec: Pool.BackendInstanceSpec) =>
        Effect.sync(() => {
          specs.push(spec);
          return { start: Effect.void };
        }),
    };
    const environment = {
      stateDir: dir,
      backendEntryPath: "fixture",
      isPackaged: false,
      compileCachePath: "",
    };
    const start = (host: Host) =>
      Effect.runPromise(
        startHost(host).pipe(
          Effect.provideService(Pool.DesktopBackendPool, pool as never),
          Effect.provideService(DesktopEnvironment.DesktopEnvironment, environment as never),
          Effect.provide(Layer.merge(Net.layer, NodeCrypto.layer)),
        ),
      );
    // The caller's copy still says running, as it does when a folder disappears mid-session.
    await start(gone);
    expect(specs).toHaveLength(0);
    expect(NodeFS.existsSync(hostPaths(dir, gone).home)).toBe(false);
    await start(kept);
    expect(specs).toHaveLength(1);
    const resolve = () => Effect.runPromise(specs[0]!.configResolve);
    expect(Option.isNone((await resolve()).preflightFailure)).toBe(true);
    const paths = hostPaths(dir, kept);
    NodeFS.writeFileSync(paths.identity, gone.id);
    NodeFS.mkdirSync(paths.echoHome);
    NodeFS.writeFileSync(paths.database, "foreign files");
    await start(kept);
    expect(restarts).toBe(0);
    expect(Option.getOrUndefined((await resolve()).preflightFailure)?.fatal).toBe(true);
    await expect(launchConfig(dir, kept, "fixture")).rejects.toThrow(/unavailable/u);
    await Effect.runPromise(specs[0]!.onReady!(new URL("http://127.0.0.1/"), 1));
    expect(NodeFS.existsSync(NodePath.join(paths.home, "initialized"))).toBe(false);
    NodeFS.rmSync(hostPaths(dir, kept).home, { recursive: true });
    expect(Option.getOrUndefined((await resolve()).preflightFailure)?.fatal).toBe(true);
    expect(NodeFS.existsSync(hostPaths(dir, kept).home)).toBe(false);
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

it("starts running non-primary hosts concurrently, respects stopped/login/missing state, and isolates failures", async () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-host-concurrent-"));
  try {
    initializeRegistry(dir);
    const makeHost = (id: string, name: string, running: boolean, autoStart = false): Host => ({
      id,
      environmentId: id,
      name,
      primary: false,
      running,
      autoStart,
      archived: false,
      backupAt: null,
    });
    const one = makeHost("00000000-0000-4000-8000-000000000001", "One", true, true);
    const two = makeHost("00000000-0000-4000-8000-000000000002", "Two", true);
    const failing = makeHost("11111111-1111-4111-8111-111111111111", "Failing", true);
    const stopped = makeHost("22222222-2222-4222-8222-222222222222", "Stopped", false);
    const gone = makeHost("33333333-3333-4333-8333-333333333333", "Gone", true);
    for (const host of [one, two, failing, stopped, gone]) {
      const paths = hostPaths(dir, host);
      NodeFS.mkdirSync(paths.stateDir, { recursive: true, mode: 0o700 });
      NodeFS.writeFileSync(paths.identity, host.id + "\n", { mode: 0o600 });
    }
    saveRegistry(dir, {
      ...requireRegistry(dir),
      hosts: [one, two, failing, stopped, gone],
    });
    NodeFS.rmSync(hostPaths(dir, gone).home, { recursive: true });

    let inFlight = 0;
    let maxConcurrent = 0;
    let nextPort = 41_000;
    const gate = Deferred.makeUnsafe<void>();
    const started: string[] = [];
    const registered: string[] = [];
    const pool = {
      get: () => Effect.succeedNone,
      register: (spec: Pool.BackendInstanceSpec) => {
        if (spec.id === Pool.BackendInstanceId("echo:" + failing.id)) {
          return Effect.fail({ _tag: "SimulatedRegistrationFailure" } as const);
        }
        registered.push(spec.id);
        return Effect.succeed({
          start: Effect.sync(() => {
            started.push(spec.id);
          }),
        });
      },
    };
    const net = {
      reserveLoopbackPort: () =>
        Effect.gen(function* () {
          inFlight += 1;
          maxConcurrent = Math.max(maxConcurrent, inFlight);
          if (inFlight >= 3) yield* Deferred.succeed(gate, undefined);
          yield* Deferred.await(gate).pipe(Effect.timeoutOption(Duration.millis(500)));
          inFlight -= 1;
          return nextPort++;
        }),
    };
    const environment = {
      stateDir: dir,
      backendEntryPath: "fixture",
      isPackaged: false,
      compileCachePath: "",
      platform: "linux",
    };

    const runStartAll = () =>
      Effect.runPromise(
        Effect.scoped(
          startEchoHosts.pipe(
            Effect.provideService(Pool.DesktopBackendPool, pool as never),
            Effect.provideService(DesktopEnvironment.DesktopEnvironment, environment as never),
            Effect.provideService(ElectronWindow.ElectronWindow, {} as never),
            Effect.provideService(DesktopState.DesktopState, {} as never),
            Effect.provideService(Net.NetService, net as never),
            Effect.provide(NodeCrypto.layer),
          ),
        ),
      );

    await runStartAll();
    expect(maxConcurrent).toBe(3);
    expect(new Set(registered)).toEqual(new Set(["echo:" + one.id, "echo:" + two.id]));
    expect(new Set(started)).toEqual(new Set(["echo:" + one.id, "echo:" + two.id]));
    expect(NodeFS.existsSync(hostPaths(dir, gone).home)).toBe(false);

    // At sign-in, only autostart-enabled running hosts launch while non-autostart hosts stay deferred.
    registered.length = 0;
    started.length = 0;
    initializeRegistry(dir, true);
    await runStartAll();
    expect(registered).toEqual(["echo:" + one.id]);
    expect(started).toEqual(["echo:" + one.id]);
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

it("keeps host labels current across renames/corruption, writes initialized once, and fails closed on primary identity loss", async () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-host-label-"));
  try {
    const primaryEnvId = "8d6a5599-b76a-408f-8458-065c6f81d60e";
    NodeFS.writeFileSync(NodePath.join(dir, "environment-id"), primaryEnvId + "\n");
    NodeFS.mkdirSync(NodePath.join(dir, "echo"));
    NodeFS.writeFileSync(NodePath.join(dir, "echo", "echo.sqlite"), "primary");
    initializeRegistry(dir);
    const host = createHost(dir, { kind: "create", name: "Alpha" });
    const paths = hostPaths(dir, host);
    const specs: Pool.BackendInstanceSpec[] = [];
    const pool = {
      get: () => Effect.succeedNone,
      register: (spec: Pool.BackendInstanceSpec) =>
        Effect.sync(() => {
          specs.push(spec);
          return { start: Effect.void };
        }),
    };
    const environment = {
      stateDir: dir,
      backendEntryPath: "fixture",
      isPackaged: false,
      compileCachePath: "",
    };

    await Effect.runPromise(
      startHost(host).pipe(
        Effect.provideService(Pool.DesktopBackendPool, pool as never),
        Effect.provideService(DesktopEnvironment.DesktopEnvironment, environment as never),
        Effect.provide(Layer.merge(Net.layer, NodeCrypto.layer)),
      ),
    );
    expect(specs).toHaveLength(1);
    const spec = specs[0]!;
    const readLabel = () => Effect.runPromise(spec.label);
    const resolve = () => Effect.runPromise(spec.configResolve);

    expect(await readLabel()).toBe("Alpha");
    // Same-length rename via saveRegistry must be reflected immediately.
    saveRegistry(dir, {
      ...requireRegistry(dir),
      hosts: requireRegistry(dir).hosts.map((item) =>
        item.id === host.id ? updateHost(item, { kind: "rename", name: "Bravo" }) : item,
      ),
    });
    expect(await readLabel()).toBe("Bravo");
    expect((await resolve()).env.ECHO_MASTER_NAME).toBe("Bravo");

    // External file edit updates the stat-checked label cache.
    const registryFile = NodePath.join(dir, "echo-hosts.json");
    const savedRaw = NodeFS.readFileSync(registryFile, "utf8");
    NodeFS.writeFileSync(registryFile, savedRaw.replace('"workspace"', '"system"'));
    expect(Option.getOrUndefined((await resolve()).preflightFailure)?.fatal).toBe(true);
    NodeFS.writeFileSync(registryFile, savedRaw.replace('"Bravo"', '"Charlie"'));
    expect(await readLabel()).toBe("Charlie");

    // Damaged registry falls back cleanly for label and fails closed for verification/relaunch.
    NodeFS.writeFileSync(registryFile, "{broken");
    expect(await readLabel()).toBe("Alpha");
    expect(readVerifiedHost(dir, host.id)).toBeUndefined();
    expect(Option.getOrUndefined((await resolve()).preflightFailure)?.fatal).toBe(true);

    // Restore valid registry and verify initialized marker is written once and not rewritten on warm starts.
    NodeFS.writeFileSync(registryFile, savedRaw);
    NodeFS.mkdirSync(paths.echoHome, { recursive: true });
    NodeFS.writeFileSync(paths.database, "db");
    await Effect.runPromise(spec.onReady!(new URL("http://127.0.0.1:1"), 1));
    const initializedFile = NodePath.join(paths.home, "initialized");
    expect(NodeFS.readFileSync(initializedFile, "utf8")).toBe(host.id);
    NodeFS.writeFileSync(initializedFile, "preserved");
    await Effect.runPromise(spec.onReady!(new URL("http://127.0.0.1:1"), 1));
    expect(NodeFS.readFileSync(initializedFile, "utf8")).toBe("preserved");

    // Primary identity tampering stops verification of secondary hosts as well.
    NodeFS.writeFileSync(NodePath.join(dir, "environment-id"), host.id + "\n");
    expect(readVerifiedHost(dir, host.id)).toBeUndefined();
    expect(Option.getOrUndefined((await resolve()).preflightFailure)?.fatal).toBe(true);
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

type Config = Awaited<ReturnType<typeof launchConfig>>;
const request = (input: HttpClientRequest.HttpClientRequest) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const response = yield* HttpClient.execute(input);
      return { status: response.status, text: yield* response.text };
    }).pipe(Effect.provide(NodeHttpClient.layerUndici), Effect.timeout(Duration.seconds(3))),
  );
async function exchange(config: Config, token: string) {
  const response = await request(
    HttpClientRequest.post(new URL("/oauth/token", config.httpBaseUrl)).pipe(
      HttpClientRequest.bodyUrlParams({
        grant_type: AuthTokenExchangeGrantType,
        subject_token_type: AuthEnvironmentBootstrapTokenType,
        subject_token: token,
        requested_token_type: AuthAccessTokenType,
        scope: AuthStandardClientScopes.join(" "),
      }),
    ),
  );
  if (response.status === 200) {
    const access = JSON.parse(response.text).access_token;
    const hello = await request(
      HttpClientRequest.post(new URL("/api/echo/rpc", config.httpBaseUrl)).pipe(
        HttpClientRequest.bearerToken(access),
        HttpClientRequest.bodyJsonUnsafe({ method: "echo.hello", payload: {} }),
      ),
    );
    expect(hello.status).toBe(200);
    expect(JSON.parse(hello.text).result.masterEnvironmentId).toBe(
      config.env.T3CODE_DESKTOP_HOST_SCOPE,
    );
  }
  return response.status;
}

// Run after building the server, with ECHO_DESKTOP_SMOKE_SERVER pointing at dist/bin.mjs.
it.runIf(process.env.ECHO_DESKTOP_SMOKE_SERVER)(
  "authenticates two live independent servers and rejects the other host's credential",
  async ({ signal }) => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-host-smoke-"));
    const children: NodeChildProcess.ChildProcess[] = [];
    try {
      initializeRegistry(dir);
      async function launch(name: string) {
        const host = createHost(dir, { kind: "create", name, agentProfile: "workspace" });
        const config = await launchConfig(dir, host, process.env.ECHO_DESKTOP_SMOKE_SERVER!);
        signal.throwIfAborted();
        const child = NodeChildProcess.spawn(config.executablePath, config.args, {
          cwd: config.cwd,
          env: {
            ...config.env,
            T3CODE_TELEMETRY_ENABLED: "false",
            T3CODE_DEV_MANAGED_POLICY_PATH: NodePath.join(dir, "test-policy.json"),
            NO_UPDATE_NOTIFIER: "1",
          },
          stdio: ["ignore", "ignore", "ignore", "pipe", "pipe", "pipe", "pipe", "pipe"],
          windowsHide: true,
        });
        children.push(child);
        const input = child.stdio[3];
        if (!(input instanceof NodeStream.Writable))
          throw new Error("Missing desktop bootstrap channel");
        input.end(JSON.stringify(config.bootstrap) + "\n");
        // The runner owns the deadline. Stop polling as soon as it cancels this test.
        while (!signal.aborted) {
          if (child.exitCode !== null) throw new Error("Server exited with code " + child.exitCode);
          const response = await request(
            HttpClientRequest.get(new URL("/.well-known/t3/environment", config.httpBaseUrl)),
          ).catch(() => undefined);
          if (response?.status === 200 && NodeFS.existsSync(hostPaths(dir, host).database)) {
            const descriptor = JSON.parse(response.text);
            expect(descriptor.environmentId).toBe(host.id);
            return config;
          }
          await NodeTimersPromises.setTimeout(100, undefined, { signal });
        }
        throw new Error("Desktop service startup cancelled for " + name);
      }
      // A failure in one launch must not let the other spawn after cleanup.
      const [first, second] = await Promise.allSettled([launch("One"), launch("Two")]);
      if (first.status === "rejected") throw first.reason;
      if (second.status === "rejected") throw second.reason;
      const a = first.value;
      const b = second.value;
      expect(await exchange(a, a.bootstrap.desktopBootstrapToken)).toBe(200);
      expect(await exchange(b, b.bootstrap.desktopBootstrapToken)).toBe(200);
      expect([400, 401, 403]).toContain(await exchange(a, b.bootstrap.desktopBootstrapToken));
      expect([400, 401, 403]).toContain(await exchange(b, a.bootstrap.desktopBootstrapToken));
    } finally {
      await Promise.all(
        children.map(
          (child) =>
            new Promise<void>((resolve) => {
              if (child.exitCode !== null || child.signalCode !== null) return resolve();
              child.once("exit", () => resolve());
              child.kill();
            }),
        ),
      );
      NodeFS.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);
