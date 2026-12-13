import { PassThrough } from "node:stream";
import { observeMaster } from "./server-process.ts";
import assert from "node:assert/strict";
import { ChildProcess, spawnSync } from "node:child_process";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { test } from "node:test";
import { prepareDemoRoot } from "./demo.ts";
import { resolveEchoStage } from "../overlay/branding/release.ts";
import { detectPlatform, installerUrls, primaryInstaller } from "../site/downloads.js";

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
    [Array(17).fill(patch), /Patch budget exceeded: 17 > 16 patches/],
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
