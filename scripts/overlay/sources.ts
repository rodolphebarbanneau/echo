import * as Fs from "node:fs";
import * as Path from "node:path";
import * as Process from "node:process";
import type { OverlayManifest } from "./inventory.ts";
import { REPO_ROOT } from "../shared/paths.ts";
import { git, UPSTREAM_DIR } from "./worktree.ts";

function isIgnoredEntry(name: string): boolean {
  return (
    name === "node_modules" ||
    name === "dist" ||
    name === ".vite-plus" ||
    name === ".turbo" ||
    name === ".DS_Store"
  );
}

function copyRecursive(src: string, dest: string): void {
  const stat = Fs.statSync(src);
  if (stat.isDirectory()) {
    Fs.mkdirSync(dest, { recursive: true });
    for (const entry of Fs.readdirSync(src, { withFileTypes: true })) {
      if (isIgnoredEntry(entry.name)) continue;
      copyRecursive(Path.join(src, entry.name), Path.join(dest, entry.name));
    }
    return;
  }
  Fs.mkdirSync(Path.dirname(dest), { recursive: true });
  Fs.copyFileSync(src, dest);
}

export function collectFiles(dir: string, base = dir): Array<string> {
  if (!Fs.existsSync(dir)) return [];
  const stat = Fs.statSync(dir);
  if (!stat.isDirectory()) return [Path.relative(base, dir) || Path.basename(dir)];
  const out: Array<string> = [];
  for (const entry of Fs.readdirSync(dir, { withFileTypes: true })) {
    if (isIgnoredEntry(entry.name)) continue;
    const full = Path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full, base));
    } else {
      out.push(Path.relative(base, full));
    }
  }
  return out.sort();
}

function echoVersion(): string {
  const pkg = JSON.parse(Fs.readFileSync(Path.join(REPO_ROOT, "package.json"), "utf8")) as {
    version: string;
  };
  return Process.env.ECHO_VERSION?.trim() || pkg.version;
}

function sourceVersion(manifest: OverlayManifest): string | undefined {
  return /^v\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(manifest.upstreamPin)
    ? manifest.upstreamPin.slice(1)
    : undefined;
}

export function generatedPackage(manifest: OverlayManifest, path: string): string {
  const pkg = JSON.parse(git(["show", manifest.upstreamCommit + ":" + path], UPSTREAM_DIR));
  if (path === "apps/desktop/package.json") {
    pkg.version = echoVersion();
    pkg.productName = "Echo";
  } else {
    // The pinned tag precedes T3's version bump.
    pkg.version = sourceVersion(manifest) ?? pkg.version;
    if (path === "apps/web/package.json") pkg.echoVersion = echoVersion();
  }
  const additions = manifest.packageDependencies[path]!;
  if (Object.keys(additions).length) {
    pkg.dependencies = Object.fromEntries(
      Object.entries({ ...pkg.dependencies, ...additions }).sort(([a], [b]) =>
        a.localeCompare(b, "en"),
      ),
    );
  }
  return JSON.stringify(pkg, null, 2) + "\n";
}

export function applyDependencies(buildDir: string, manifest: OverlayManifest): void {
  for (const path of Object.keys(manifest.packageDependencies)) {
    Fs.writeFileSync(Path.join(buildDir, path), generatedPackage(manifest, path));
  }
  Fs.copyFileSync(Path.join(REPO_ROOT, manifest.lockfile), Path.join(buildDir, "pnpm-lock.yaml"));
}

export function isEchoExclusiveDir(targetRel: string): boolean {
  const norm = targetRel.replace(/\\/g, "/");
  return (
    norm.startsWith("packages/echo-") ||
    norm === "apps/desktop/src/echo" ||
    norm === "apps/server/src/echo" ||
    norm === "apps/web/src/echo"
  );
}

function pruneStaleFiles(src: string, dest: string): void {
  if (!Fs.existsSync(dest) || !Fs.statSync(dest).isDirectory()) return;
  const srcSet = new Set(collectFiles(src));
  for (const rel of collectFiles(dest)) {
    if (!srcSet.has(rel)) {
      Fs.rmSync(Path.join(dest, rel), { force: true });
    }
  }
}

export function applyCopies(buildDir: string, manifest: OverlayManifest): void {
  for (const copy of manifest.copies) {
    const src = Path.join(REPO_ROOT, copy.from);
    const dest = Path.join(buildDir, copy.to);
    if (!Fs.existsSync(src)) {
      throw new Error(`Overlay copy source missing: ${copy.from}`);
    }
    if (Fs.statSync(src).isDirectory() && isEchoExclusiveDir(copy.to)) {
      pruneStaleFiles(src, dest);
    }
    copyRecursive(src, dest);
  }
  console.log(`[overlay] Copied ${manifest.copies.length} overlay targets.`);
}

export function watchOverlay(buildDir: string, manifest: OverlayManifest): void {
  if (!Fs.existsSync(buildDir)) {
    throw new Error(`Build tree missing at ${buildDir}. Run overlay apply first.`);
  }
  console.log("[overlay] Watching Echo sources and mirroring edits into build tree...");
  for (const copy of manifest.copies) {
    const src = Path.join(REPO_ROOT, copy.from);
    const dest = Path.join(buildDir, copy.to);
    Fs.watch(src, { recursive: true }, (_event, filename) => {
      if (!filename || isIgnoredEntry(filename)) return;
      const srcFile = Fs.statSync(src).isDirectory() ? Path.join(src, filename) : src;
      const destFile = Fs.statSync(src).isDirectory() ? Path.join(dest, filename) : dest;
      if (Fs.existsSync(srcFile) && Fs.statSync(srcFile).isFile()) {
        Fs.mkdirSync(Path.dirname(destFile), { recursive: true });
        Fs.copyFileSync(srcFile, destFile);
        console.log(`[overlay] Synced ${copy.from}/${filename}`);
      }
    });
  }
}
