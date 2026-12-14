import * as Crypto from "node:crypto";
import * as Fs from "node:fs";
import * as Path from "node:path";
import * as Process from "node:process";
import { execFileSync } from "node:child_process";

interface CopySpec {
  readonly from: string;
  readonly to: string;
}

interface OverlayManifest {
  readonly upstreamPin: string;
  readonly upstreamCommit: string;
  readonly buildDir: string;
  readonly copies: ReadonlyArray<CopySpec>;
  readonly patches: ReadonlyArray<string>;
  readonly packageDependencies: Record<string, Record<string, string>>;
  readonly lockfile: string;
}

const REPO_ROOT = Path.resolve(import.meta.dirname, "..");
const UPSTREAM_DIR = Path.join(REPO_ROOT, "upstream", "t3code");
const MANIFEST_PATH = Path.join(REPO_ROOT, "overlay", "manifest.json");

function loadManifest(): OverlayManifest {
  return JSON.parse(Fs.readFileSync(MANIFEST_PATH, "utf8")) as OverlayManifest;
}

function run(cmd: string, args: ReadonlyArray<string>, cwd: string): string {
  return execFileSync(cmd, [...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function runWithInput(
  cmd: string,
  args: ReadonlyArray<string>,
  cwd: string,
  input: string,
): string {
  return execFileSync(cmd, [...args], {
    cwd,
    input,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  }).trim();
}

function runInherit(cmd: string, args: ReadonlyArray<string>, cwd: string): void {
  execFileSync(cmd, [...args], { cwd, stdio: "inherit" });
}

/** TanStack types come from the generated route tree. A fresh checkout contains only upstream routes. */
export function ensureWebRoutes(buildDir: string, vp: string): void {
  const routes = Path.join(buildDir, "apps", "web", "src", "routeTree.gen.ts");
  if (Fs.existsSync(routes) && Fs.readFileSync(routes, "utf8").includes("/settings/workspaces")) return;
  console.log("[overlay] Generating TanStack routes via the web build...");
  runInherit(vp, ["run", "--filter", "@t3tools/web", "build"], buildDir);
}

export function resolveVpBinary(): string {
  const pathDirs = (Process.env.PATH ?? "")
    .split(Path.delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  const candidates =
    Process.platform === "win32"
      ? [
          Path.join(Process.env.LOCALAPPDATA ?? "", "vite-plus", "bin", "vp.exe"),
          Path.join(Process.env.USERPROFILE ?? "", ".vite-plus", "bin", "vp.exe"),
          ...pathDirs.flatMap((dir) => [Path.join(dir, "vp.exe"), Path.join(dir, "vp.cmd")]),
        ]
      : [
          Path.join(Process.env.HOME ?? "", ".vite-plus", "bin", "vp"),
          Path.join(Process.env.HOME ?? "", ".local", "bin", "vp"),
          ...pathDirs.map((dir) => Path.join(dir, "vp")),
        ];
  for (const candidate of candidates) {
    if (candidate.includes(Path.sep) && Fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return "vp";
}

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

function hashFile(filePath: string): string {
  return Crypto.createHash("sha256").update(Fs.readFileSync(filePath)).digest("hex");
}

function collectFiles(dir: string, base = dir): Array<string> {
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

// Git walks up to the parent repository if .git is missing. In that case a
// reset/clean in the generated directory could discard the developer's work.
function assertBuildTarget(buildDir: string): void {
  const expected = Path.join(REPO_ROOT, ".build", "t3code");
  if (buildDir !== expected || [Path.dirname(expected), expected].some(
    (dir) => Fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink(),
  )) {
    throw new Error(`Refusing unsafe overlay build path: ${buildDir}`);
  }
  if (!Fs.existsSync(buildDir)) return;
  const gitDir = Path.join(buildDir, ".git");
  const commonDir = (cwd: string) =>
    Fs.realpathSync(run("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], cwd));
  if (
    !Fs.lstatSync(gitDir, { throwIfNoEntry: false })?.isFile() ||
    Fs.realpathSync(run("git", ["rev-parse", "--show-toplevel"], buildDir)) !== Fs.realpathSync(buildDir) ||
    commonDir(buildDir) !== commonDir(UPSTREAM_DIR) ||
    run("git", ["rev-parse", "--abbrev-ref", "HEAD"], buildDir) !== "HEAD"
  ) {
    throw new Error(`Expected a detached upstream worktree at ${buildDir}. No files were changed.`);
  }
}

function ensureBuildWorktree(buildDir: string, commit: string, forceReset: boolean): void {
  if (!Fs.existsSync(Path.join(UPSTREAM_DIR, ".git"))) {
    throw new Error(
      `Upstream submodule not initialized at ${UPSTREAM_DIR}. Run: git submodule update --init`,
    );
  }

  if (forceReset && Fs.existsSync(buildDir)) {
    run("git", ["worktree", "remove", "--force", buildDir], UPSTREAM_DIR);
  }

  if (!Fs.existsSync(buildDir)) {
    Fs.mkdirSync(Path.dirname(buildDir), { recursive: true });
    runInherit(
      "git",
      ["-c", "core.autocrlf=false", "worktree", "add", "--detach", buildDir, commit],
      UPSTREAM_DIR,
    );
  } else {
    // Reset tracked files and remove untracked Echo copies except dependencies and the native build cache (Windows can hold its executable open).
    runInherit("git", ["-c", "core.autocrlf=false", "reset", "--hard", commit], buildDir);
    runInherit(
      "git",
      ["clean", "-fdx", "-e", "node_modules", "-e", "apps/*/node_modules", "-e", "packages/*/node_modules", "-e", "native/resource-monitor/target/"],
      buildDir,
    );
  }
}

function echoVersion(): string {
  const pkg = JSON.parse(Fs.readFileSync(Path.join(REPO_ROOT, "package.json"), "utf8")) as { version: string };
  return Process.env.ECHO_VERSION?.trim() || pkg.version;
}

function sourceVersion(manifest: OverlayManifest): string | undefined {
  return /^v\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(manifest.upstreamPin)
    ? manifest.upstreamPin.slice(1)
    : undefined;
}

function applyDependencies(buildDir: string, manifest: OverlayManifest): void {
  for (const [relPkg, deps] of Object.entries(manifest.packageDependencies)) {
    const pkgPath = Path.join(buildDir, relPkg);
    const pkg = JSON.parse(Fs.readFileSync(pkgPath, "utf8")) as {
      dependencies?: Record<string, string>;
      version?: string;
      echoVersion?: string;
    };
    // Upstream tags precede the package bump. Modified manifests also disable native tag inference.
    const version = sourceVersion(manifest);
    if (version && (relPkg === "apps/server/package.json" || relPkg === "apps/web/package.json")) {
      pkg.version = version;
    }
    if (relPkg === "apps/web/package.json") pkg.echoVersion = echoVersion();
    pkg.dependencies = pkg.dependencies ?? {};
    for (const [depName, depVersion] of Object.entries(deps)) {
      pkg.dependencies[depName] = depVersion;
    }
    // Sort dependencies alphabetically to keep diffs clean
    pkg.dependencies = Object.fromEntries(
      Object.entries(pkg.dependencies).sort(([a], [b]) => a.localeCompare(b)),
    );
    Fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
  }
}

function readPatches(manifest: OverlayManifest) {
  let totalChangedLines = 0;
  if (manifest.patches.length > 20) {
    throw new Error(`Patch budget exceeded: ${manifest.patches.length} > 20 patches`);
  }
  const patches = manifest.patches.map((relPatch) => {
    const patchPath = Path.join(REPO_ROOT, relPatch);
    const patchText = Fs.readFileSync(patchPath, "utf8").replace(/\r\n/g, "\n");
    for (const line of patchText.split("\n")) {
      if ((line.startsWith("+") && !line.startsWith("+++")) || (line.startsWith("-") && !line.startsWith("---"))) {
        totalChangedLines += 1;
      }
    }
    return { relPatch, patchText };
  });
  const lineBudget = 1770;
  if (totalChangedLines > lineBudget) {
    throw new Error(`Patch budget exceeded: ${totalChangedLines} > ${lineBudget} changed lines`);
  }
  console.log(`[overlay] Checked ${patches.length} patches (${totalChangedLines}/${lineBudget} lines budgeted).`);
  return patches;
}

function applyPatches(buildDir: string, manifest: OverlayManifest, patches: ReturnType<typeof readPatches>): void {
  for (const { relPatch, patchText } of patches) {
    try {
      runWithInput("git", ["apply", "--whitespace=nowarn", "-"], buildDir, patchText);
    } catch (error) {
      throw new Error(
        `Failed to apply patch ${relPatch} against upstream ${manifest.upstreamPin} (${manifest.upstreamCommit}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}

function isEchoExclusiveDir(targetRel: string): boolean {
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

function applyCopies(buildDir: string, manifest: OverlayManifest): void {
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

function installDependencies(buildDir: string, manifest: OverlayManifest, skipInstall: boolean): void {
  if (skipInstall) {
    console.log("[overlay] Skipping dependency install (--no-install).");
    return;
  }
  const lockSrc = Path.join(REPO_ROOT, manifest.lockfile);
  const lockDest = Path.join(buildDir, "pnpm-lock.yaml");
  const vp = resolveVpBinary();

  if (Fs.existsSync(lockSrc)) {
    Fs.copyFileSync(lockSrc, lockDest);
    console.log("[overlay] Installing dependencies with frozen overlay lockfile...");
    try {
      runInherit(vp, ["i", "--frozen-lockfile"], buildDir);
      return;
    } catch (error) {
      if (Process.env.CI) throw error;
      console.warn("[overlay] Frozen install failed; regenerating overlay lockfile...");
    }
  } else {
    console.log("[overlay] Generating initial overlay lockfile with vp i...");
  }

  runInherit(vp, ["i", "--no-frozen-lockfile"], buildDir);
  Fs.mkdirSync(Path.dirname(lockSrc), { recursive: true });
  Fs.copyFileSync(lockDest, lockSrc);
  console.log(`[overlay] Saved updated lockfile to ${manifest.lockfile}.`);
}

function checkOverlay(buildDir: string, manifest: OverlayManifest, patches: ReturnType<typeof readPatches>): void {
  if (!Fs.existsSync(buildDir)) {
    throw new Error(`Build tree does not exist at ${buildDir}. Run: npm run overlay:apply`);
  }
  const drifts: Array<string> = [];
  if (run("git", ["rev-parse", "HEAD"], buildDir) !== manifest.upstreamCommit) {
    drifts.push(`Build worktree is not at the pinned upstream commit ${manifest.upstreamCommit}`);
  }
  for (const app of ["web", "server"]) {
    const file = Path.join(buildDir, "apps", app, "package.json");
    const pkg = JSON.parse(Fs.readFileSync(file, "utf8")) as { version: string; echoVersion?: string };
    const version = sourceVersion(manifest);
    if (version && pkg.version !== version) drifts.push(app + " is missing the pinned T3 Code version");
    if (app === "web" && pkg.echoVersion !== echoVersion()) drifts.push("Stale Echo web release identity");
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
  const paths = new Set(patches.flatMap(({patchText}) =>
    [...patchText.matchAll(/^\+\+\+ b\/(.+)$/gm)].map(match => match[1]!)));
  const git = (args: string[], input?: string) =>
    execFileSync("git", ["-c", "core.autocrlf=input", ...args], {
      env: { ...Process.env, GIT_INDEX_FILE: index }, cwd: buildDir, input,
      stdio: ["pipe", "pipe", "pipe"],
    });
  try {
    git(["add", "--force", "--", ...paths]);
    for (const { relPatch, patchText } of patches.toReversed()) {
      try {
        git(["apply", "--cached", "--reverse", "--whitespace=nowarn", "-"], patchText);
      } catch {
        drifts.push(`Patch not applied cleanly in build tree: ${relPatch}`);
      }
    }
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

function watchOverlay(buildDir: string, manifest: OverlayManifest): void {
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

function main(): void {
  const args = Process.argv.slice(2);
  const command = args[0] ?? "apply";
  const skipInstall = args.includes("--no-install");
  const forceReset = args.includes("--fresh") || command === "reset";
  const manifest = loadManifest();
  const buildDir = Path.join(REPO_ROOT, manifest.buildDir);
  assertBuildTarget(buildDir);

  if (command === "reset") {
    if (Fs.existsSync(buildDir)) {
      run("git", ["worktree", "remove", "--force", buildDir], UPSTREAM_DIR);
    }
    console.log(`[overlay] Reset ${manifest.buildDir}.`);
    return;
  }

  if (command === "check") {
    checkOverlay(buildDir, manifest, readPatches(manifest));
    return;
  }

  if (command === "sync") {
    if (!Fs.existsSync(buildDir)) {
      throw new Error(`Build tree missing at ${buildDir}. Run overlay apply first.`);
    }
    applyCopies(buildDir, manifest);
    applyDependencies(buildDir, manifest);
    return;
  }

  if (command === "watch") {
    watchOverlay(buildDir, manifest);
    return;
  }

  if (command === "apply") {
    const patches = readPatches(manifest);
    ensureBuildWorktree(buildDir, manifest.upstreamCommit, forceReset);
    applyCopies(buildDir, manifest);
    applyPatches(buildDir, manifest, patches);
    applyDependencies(buildDir, manifest);
    installDependencies(buildDir, manifest, skipInstall);
    console.log(`[overlay] Ready at ${buildDir}`);
    return;
  }

  throw new Error(`Unknown overlay command: ${command}. Expected: apply | watch | check | reset`);
}

if (Process.argv[1] && Path.resolve(Process.argv[1]) === Path.resolve(import.meta.filename)) {
  main();
}
