import * as Fs from "node:fs";
import * as Path from "node:path";
import * as Process from "node:process";
import * as Crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import type { OverlayManifest } from "./inventory.ts";
import { REPO_ROOT } from "../shared/paths.ts";
import { git as readGit, unexpectedTreeChanges } from "./worktree.ts";
import { collectFiles, generatedPackage, isEchoExclusiveDir } from "./sources.ts";

function hashFile(filePath: string): string {
  return Crypto.createHash("sha256").update(Fs.readFileSync(filePath)).digest("hex");
}

export function checkOverlay(
  buildDir: string,
  manifest: OverlayManifest,
  patches: ReadonlyArray<{ relPatch: string; patchText: string }>,
): void {
  if (!Fs.existsSync(buildDir)) {
    throw new Error(`Build tree does not exist at ${buildDir}. Run: npm run overlay:apply`);
  }
  const drifts: Array<string> = [];
  const owned = new Set([
    ...Object.keys(manifest.packageDependencies),
    "pnpm-lock.yaml",
    // TanStack generates this tracked file from the route sources during a build.
    "apps/web/src/routeTree.gen.ts",
  ]);
  if (readGit(["rev-parse", "HEAD"], buildDir) !== manifest.upstreamCommit) {
    drifts.push(`Build worktree is not at the pinned upstream commit ${manifest.upstreamCommit}`);
  }
  for (const path of Object.keys(manifest.packageDependencies)) {
    const actual = Fs.readFileSync(Path.join(buildDir, path), "utf8").replace(/\r\n/g, "\n");
    if (actual !== generatedPackage(manifest, path))
      drifts.push("Generated package differs: " + path);
  }
  if (
    hashFile(Path.join(REPO_ROOT, manifest.lockfile)) !==
    hashFile(Path.join(buildDir, "pnpm-lock.yaml"))
  ) {
    drifts.push("Generated lockfile differs from " + manifest.lockfile);
  }
  for (const copy of manifest.copies) {
    const src = Path.join(REPO_ROOT, copy.from);
    const dest = Path.join(buildDir, copy.to);
    if (!Fs.existsSync(dest)) {
      drifts.push(`Missing in build tree: ${copy.to}`);
      continue;
    }
    const stat = Fs.statSync(src);
    if (!stat.isDirectory()) {
      owned.add(copy.to);
      if (hashFile(src) !== hashFile(dest)) {
        drifts.push(`File differs: ${copy.from} <-> ${copy.to}`);
      }
      continue;
    }
    const srcFiles = collectFiles(src);
    if (isEchoExclusiveDir(copy.to)) {
      const expected = new Set(srcFiles);
      for (const rel of collectFiles(dest)) {
        if (!expected.has(rel)) drifts.push(`Stale file in build tree: ${Path.join(copy.to, rel)}`);
      }
    }
    for (const rel of srcFiles) {
      owned.add(Path.posix.join(copy.to, rel.replaceAll("\\", "/")));
      const s = Path.join(src, rel);
      const d = Path.join(dest, rel);
      if (!Fs.existsSync(d)) {
        drifts.push(`Missing file in build tree: ${Path.join(copy.to, rel)}`);
      } else if (hashFile(s) !== hashFile(d)) {
        drifts.push(`Drifted file: ${Path.join(copy.from, rel)} <-> ${Path.join(copy.to, rel)}`);
      }
    }
  }
  // Later patches can extend a seam introduced by an earlier patch. Undo the
  // stack in order in a throwaway index, leaving the generated worktree intact.
  const index = Path.join(Path.dirname(buildDir), "overlay-check-" + Crypto.randomUUID());
  const paths = new Set(
    patches.flatMap(({ patchText }) =>
      [...patchText.matchAll(/^\+\+\+ b\/(.+)$/gm)].map((match) => match[1]!),
    ),
  );
  for (const file of paths) owned.add(file);
  for (const file of unexpectedTreeChanges(buildDir, owned)) {
    drifts.push("Unowned change or stale copy, reapply overlay: " + file);
  }
  const git = (args: string[], input?: string) =>
    execFileSync("git", ["-c", "core.autocrlf=input", ...args], {
      env: { ...Process.env, GIT_INDEX_FILE: index },
      cwd: buildDir,
      input,
      stdio: ["pipe", "pipe", "pipe"],
    });
  try {
    git(["read-tree", "HEAD"]);
    git(["add", "--force", "--", ...paths]);
    for (const { relPatch, patchText } of patches.toReversed()) {
      try {
        git(["apply", "--cached", "--reverse", "--whitespace=nowarn", "-"], patchText);
      } catch {
        drifts.push(`Patch not applied cleanly in build tree: ${relPatch}`);
      }
    }
    // A patch may still reverse cleanly if someone edited an unrelated hunk.
    const extra = git(["diff", "--cached", "--name-only", "HEAD"]).toString().trim();
    if (extra) drifts.push("Unaccounted native changes after reversing patches: " + extra);
  } finally {
    Fs.rmSync(index, { force: true });
  }
  if (drifts.length > 0) {
    console.error("[overlay] Build tree drifted from Echo sources:");
    for (const drift of drifts) console.error(`  - ${drift}`);
    Process.exit(1);
  }
  console.log("[overlay] Build tree matches Echo sources cleanly.");
}
