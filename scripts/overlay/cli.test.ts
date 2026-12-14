import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { contractChanges, inspectOverlay, type OverlayManifest } from "./inventory.ts";
import { ensureBuildWorktree, unexpectedTreeChanges } from "./worktree.ts";
import { REPO_ROOT } from "../shared/paths.ts";

function copyOverlayTools(root: string) {
  for (const dir of ["overlay", "shared"]) {
    const source = Path.join(REPO_ROOT, "scripts", dir);
    Fs.cpSync(source, Path.join(root, "scripts", dir), { recursive: true });
  }
}

test("worktree preparation refuses targets outside the build tree", (t) => {
  const dir = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-invalid-target-"));
  t.after(() => Fs.rmSync(dir, { recursive: true, force: true }));
  assert.throws(() => ensureBuildWorktree(dir, "HEAD", false), /unsafe overlay build path/);
});

test("overlay verification reports unmanaged native edits and retired copies", (t) => {
  const tree = Fs.mkdtempSync(Path.join(Os.tmpdir(), "overlay-test-"));
  t.after(() => Fs.rmSync(tree, { recursive: true, force: true }));
  function git(...args: string[]) {
    const result = spawnSync("git", args, { cwd: tree, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  }
  git("init", "-q");
  for (const file of ["native.ts", "owned.ts"]) Fs.writeFileSync(Path.join(tree, file), "old");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=echo@example.invalid", "commit", "-qm", "base");
  for (const file of ["native.ts", "owned.ts", "retired.ts"])
    Fs.writeFileSync(Path.join(tree, file), "new");
  git("add", "native.ts");
  assert.deepEqual(unexpectedTreeChanges(tree, new Set(["owned.ts"])), ["native.ts", "retired.ts"]);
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
  copyOverlayTools(root);
  Fs.writeFileSync(Path.join(root, "package.json"), JSON.stringify({ type: "module" }));
  Fs.writeFileSync(
    Path.join(root, "overlay", "manifest.json"),
    JSON.stringify({ buildDir, copies: [] }),
  );
  for (const command of ["sync", "reset", "apply"]) {
    const result = spawnSync(process.execPath, ["scripts/overlay/cli.ts", command], {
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
  copyOverlayTools(root);
  Fs.writeFileSync(Path.join(root, "package.json"), JSON.stringify({ type: "module" }));
  const patch = "overlay/test.patch";
  Fs.writeFileSync(
    Path.join(root, patch),
    "--- a/file\n+++ b/file\n" + "-old\n+new\n".repeat(1000),
  );
  for (const [patches, reason] of [
    [[patch], /Patch budget exceeded: 2000 > \d+ changed lines/],
    [Array<string>(21).fill(patch), /Patch budget exceeded: 21 > 20 patches/],
  ] as const) {
    const manifest = { buildDir: ".build/t3code", patches };
    Fs.writeFileSync(Path.join(root, "overlay", "manifest.json"), JSON.stringify(manifest));
    for (const command of ["check", "apply"]) {
      const result = spawnSync(process.execPath, ["scripts/overlay/cli.ts", command], {
        cwd: root,
        encoding: "utf8",
      });
      assert.equal(result.status, 1);
      assert.match(result.stderr, reason);
      assert.equal(Fs.existsSync(Path.join(root, manifest.buildDir)), false);
    }
  }
});

test("native replacements, newly conflicting files, packaging inputs and reordered patch chains require review", (t) => {
  const root = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-native-"));
  t.after(() => Fs.rmSync(root, { force: true, recursive: true }));
  Fs.mkdirSync(Path.join(root, "scripts/desktop"), { recursive: true });
  Fs.mkdirSync(Path.join(root, "routes"));
  Fs.writeFileSync(Path.join(root, "scripts/desktop/artifact.ts"), "");
  Fs.writeFileSync(Path.join(root, "routes/pair.tsx"), "export {}");
  Fs.writeFileSync(Path.join(root, "routes/new.tsx"), "export {}");
  for (const name of ["a.patch", "b.patch"])
    Fs.writeFileSync(Path.join(root, name), "diff --git a/file b/file\n");
  const tree = new Map([
    ["scripts/build-desktop-artifact.ts", "script"],
    ["pnpm-lock.yaml", "lock"],
    ["routes/pair.tsx", "original"],
  ]);
  const manifest = {
    upstreamPin: "test",
    upstreamCommit: "test",
    buildDir: ".build/t3code",
    lockfile: "pnpm-lock.yaml",
    copies: [{ from: "routes", to: "routes" }],
    patches: ["a.patch", "b.patch"],
    packageDependencies: {},
  } satisfies OverlayManifest;
  const contract = () => inspectOverlay(root, manifest, tree).contract;
  const baseline = contract();
  assert.deepEqual(contractChanges(baseline, contract()), []);
  tree.set("routes/pair.tsx", "changed");
  tree.set("routes/new.tsx", "collision");
  tree.set("scripts/build-desktop-artifact.ts", "changed");
  manifest.patches.reverse();
  const changes = contractChanges(baseline, contract()).join("\n");
  for (const name of [
    "routes/pair.tsx",
    "routes/new.tsx",
    "build-desktop-artifact.ts",
    "overlaps file",
  ]) {
    assert.ok(changes.includes(name));
  }
});
