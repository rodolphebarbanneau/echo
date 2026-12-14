import { PassThrough } from "node:stream";
import { observeMaster } from "./server-process.ts";
import assert from "node:assert/strict";
import { ChildProcess, spawnSync } from "node:child_process";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { test } from "node:test";
import { generateEchoDesktopArtifactScript } from "./build-desktop.ts";
import { prepareDemoRoot } from "./demo.ts";
import { resolveEchoStage } from "../overlay/branding/release.ts";
import { detectPlatform, installerUrls, primaryInstaller } from "../site/downloads.js";

test("the Docker context allowlist includes every individually copied overlay file", () => {
  const root = new URL("../", import.meta.url);
  const manifest = JSON.parse(Fs.readFileSync(new URL("overlay/manifest.json", root), "utf8"));
  const allowlist = Fs.readFileSync(new URL(".dockerignore", root), "utf8")
    .split(/\r?\n/)
    .filter((rule) => rule.startsWith("!"))
    .map((rule) => rule.slice(1));
  // The server image applies the complete overlay before building the server subset.
  for (const { from } of manifest.copies) {
    if (Fs.statSync(new URL(from, root)).isDirectory()) continue;
    assert.ok(allowlist.some((glob) => Path.posix.matchesGlob(from, glob)), `Missing Docker input: ${from}`);
  }
});

test("the pinned packager signs Echo independently of optional macOS passkey entitlements", () => {
  const source = Fs.readFileSync(new URL("../upstream/t3code/scripts/build-desktop-artifact.ts", import.meta.url), "utf8");
  const built = generateEchoDesktopArtifactScript(source);
  assert.ok(built.includes('const DESKTOP_APP_ID = "com.echo.desktop"'));
  assert.ok(built.includes('options.signed && process.env.T3CODE_MACOS_PROVISIONING_PROFILE?.trim()'));
  assert.match(built, /sign: path\.join\(repoRoot, "scripts\/sign-macos\.ts"\),\s+notarize: true,\s+hardenedRuntime: true,/);
  assert.match(built, /!macPasskeySigning \? \{\s+entitlements: path\.join\(repoRoot, "apps\/desktop\/resources\/entitlements\.mac\.plist"\)/);
  assert.ok(built.includes('entitlements: macPasskeySigning.entitlementsPath'));
  const base = Fs.readFileSync(new URL("../overlay/desktop/resources/entitlements.mac.plist", import.meta.url), "utf8");
  const keys = (plist) => [...plist.matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g)].map((match) => match[1]).sort();
  const upstream = source.slice(source.indexOf("export function renderMacPasskeyEntitlements("), source.indexOf("export function resolveFffNativeDependencies("));
  assert.deepEqual(keys(base), keys(upstream).filter((key) => key.startsWith("com.apple.security.")));
  assert.ok(keys(base).includes("com.apple.security.device.audio-input"));
  assert.doesNotMatch(base, /associated-domains|application-identifier|team-identifier|keychain-access-groups|browser\.public-key-credential/);
  assert.ok(built.includes('platform === "mac" && !signed'));
  assert.ok(built.includes('...(signed ? {} : { verifyUpdateCodeSignature: false })'));
});

test("the worker classifier benchmark is offline by default and rejects unauthorized runs", () => {
  const run = (args, env = {}, labels) =>
    spawnSync(
      process.execPath,
      [
        "--import",
        "data:text/javascript,globalThis.fetch%3D()%3D%3Eprocess.exit(77)",
        "scripts/eval-worker-classifier.ts",
        ...args,
      ],
      {
        cwd: new URL("../", import.meta.url),
        encoding: "utf8",
        env: { SystemRoot: process.env.SystemRoot, ...env },
        input: JSON.stringify(labels ?? {
          provider: "openai",
          apiKey: "fake-test-secret",
          model: "test",
          purpose: "synthetic-evaluation",
        }),
      },
    );
  const dryRun = run([]);
  assert.equal(dryRun.status, 0, dryRun.stderr);
  const { mode, requests, examples } = JSON.parse(dryRun.stdout);
  assert.equal(mode, "dry-run");
  assert.equal(requests, 0);
  assert.ok(examples > 0);
  const proof = run(["--score-labels"], {}, Array(examples).fill("verification"));
  assert.equal(proof.status, 1, "strict mismatches fail the evaluation");
  const score = JSON.parse(proof.stdout);
  assert.equal(score.requests, 0);
  assert.equal(score.correct, 3);
  assert.equal(score.correctObligations, 4);
  const settled = JSON.parse(run(["--score-labels"], {}, Array(examples).fill("information")).stdout);
  assert.equal(settled.correct, 1);
  assert.equal(settled.correctObligations, 4);
  const uncertain = JSON.parse(run(["--score-labels"], {}, Array(examples).fill("uncertain")).stdout);
  assert.equal(uncertain.correctObligations, 0);
  for (const result of [run(["--score-labels"]), run(["--live"]), run(["--authorize-one-request"], { CI: "1" })]) {
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Benchmark unavailable/);
    assert.doesNotMatch(result.stdout + result.stderr, /test-secret/);
  }
});

test("downloads select only the requested platform and architecture", () => {
  const assets = [
    "Echo-1.0-arm64.dmg",
    "Echo-1.0-x64.dmg",
    "Echo-1.0-x64.exe",
    "Echo-arm64.AppImage",
    "Echo-x86_64.AppImage",
    "Echo-1.0-amd64.deb",
  ].map((name) => ({ name, browser_download_url: name }));
  const urls = installerUrls(assets);
  const pick = (platform) => primaryInstaller(urls, detectPlatform({ platform }));
  assert.equal(pick("Win32"), "Echo-1.0-x64.exe");
  assert.equal(pick("Linux x86_64"), "Echo-x86_64.AppImage");
  assert.equal(pick("Linux aarch64"), "Echo-arm64.AppImage");
  assert.equal(urls["linux-x64-deb"], "Echo-1.0-amd64.deb");
  assert.equal(urls["mac-x64-dmg"], "Echo-1.0-x64.dmg");
  assert.equal(pick("MacIntel"), "#download");
  assert.equal(pick("Linux armv7l"), "#download");
  assert.equal(pick("Android"), "#download");
  assert.equal(pick(""), "#download");
  const armOnly = installerUrls(assets.filter((asset) => asset.name.includes("arm64")));
  assert.equal(primaryInstaller(armOnly, { os: "linux", arch: "x64" }), "#download");
});

test("overlay refuses to reset or sync into a directory missing its worktree metadata", (t) => {
  const root = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-overlay-test-"));
  t.after(() => Fs.rmSync(root, { recursive: true, force: true }));
  const buildDir = ".build/t3code";
  const sentinel = Path.join(root, buildDir, "keep.txt");
  for (const dir of ["scripts", "overlay", buildDir]) {
    Fs.mkdirSync(Path.join(root, dir), { recursive: true });
  }
  Fs.writeFileSync(sentinel, "keep");
  Fs.copyFileSync(new URL("./overlay.ts", import.meta.url), Path.join(root, "scripts", "overlay.ts"));
  Fs.writeFileSync(Path.join(root, "package.json"), JSON.stringify({ type: "module" }));
  Fs.writeFileSync(Path.join(root, "overlay", "manifest.json"), JSON.stringify({ buildDir, copies: [] }));
  for (const command of ["sync", "reset", "apply"]) {
    const result = spawnSync(process.execPath, ["scripts/overlay.ts", command], {
      cwd: root,
      encoding: "utf8",
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Expected a detached upstream worktree/);
    assert.equal(Fs.readFileSync(sentinel, "utf8"), "keep");
  }
});

test("overlay check and apply enforce the same patch limits before touching the build tree", (t) => {
  const root = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-overlay-limits-"));
  t.after(() => Fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ["scripts", "overlay"]) Fs.mkdirSync(Path.join(root, dir));
  Fs.copyFileSync(new URL("./overlay.ts", import.meta.url), Path.join(root, "scripts", "overlay.ts"));
  Fs.writeFileSync(Path.join(root, "package.json"), JSON.stringify({ type: "module" }));
  const patch = "overlay/test.patch";
  Fs.writeFileSync(Path.join(root, patch), "--- a/file\n+++ b/file\n" + "-old\n+new\n".repeat(1000));
  for (const [patches, reason] of [
    [[patch], /Patch budget exceeded: 2000 > \d+ changed lines/],
    [Array(21).fill(patch), /Patch budget exceeded: 21 > 20 patches/],
  ]) {
    const manifest = { buildDir: ".build/t3code", patches };
    Fs.writeFileSync(Path.join(root, "overlay", "manifest.json"), JSON.stringify(manifest));
    for (const command of ["check", "apply"]) {
      const result = spawnSync(process.execPath, ["scripts/overlay.ts", command], { cwd: root, encoding: "utf8" });
      assert.equal(result.status, 1);
      assert.match(result.stderr, reason);
      assert.equal(Fs.existsSync(Path.join(root, manifest.buildDir)), false);
    }
  }
});

test("Echo controls web and desktop stage identity independently of the server version", () => {
  assert.equal(resolveEchoStage("0.1.0-alpha.5", false), "Alpha");
  assert.equal(resolveEchoStage("0.1.0-nightly.20261212.1", false), "Nightly");
  assert.equal(resolveEchoStage("0.1.0-preview.20261212.2", false), "Nightly");
  assert.equal(resolveEchoStage("0.1.0-nightly.20261212.1", true), "Dev");
  assert.equal(resolveEchoStage("0.1.0", false), "Beta");
});

test("restarting or refreshing the demo retains native projects and unrelated files", (t) => {
  const parent = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-demo-test-"));
  t.after(() => Fs.rmSync(parent, { recursive: true, force: true }));
  const root = prepareDemoRoot(Path.join(parent, "demo"), false);
  const repo = Path.join(root, "t3", "projects", "test");
  Fs.mkdirSync(repo, { recursive: true });
  const file = Path.join(repo, "uncommitted.txt");
  Fs.writeFileSync(file, "work");
  assert.equal(prepareDemoRoot(root, false), root);
  const fresh = prepareDemoRoot(root, true);
  assert.notEqual(fresh, root);
  assert.deepEqual(Fs.readdirSync(fresh), []);
  assert.equal(Fs.readFileSync(file, "utf8"), "work");
});

test("startup reads complete pairing links, isolates streams and redacts bounded logs", async () => {
  const child = new ChildProcess();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  const master = observeMaster(child);
  child.stdout.write("http://127.0.0.1/pair#token=first_part");
  child.stderr.write("a".repeat(9000) + "\n");
  child.stderr.write("database ready\n");
  child.stdout.end("_second_part\n");
  child.stderr.end("token=private\n");
  assert.equal(await master.waitForPairing(), "first_part_second_part");
  assert.ok(master.logTail().length <= 8000);
  assert.match(master.logTail(), /database ready/);
  assert.doesNotMatch(master.logTail(), /first_part|second_part|private/);
  assert.match(master.logTail(), /token=\[redacted\]/);
});
