import * as Fs from "node:fs";
import * as Path from "node:path";
import { execFileSync } from "node:child_process";
import { BUILD_DIR, REPO_ROOT } from "../shared/paths.ts";

export const UPSTREAM_DIR = Path.join(REPO_ROOT, "upstream", "t3code");

export function git(args: ReadonlyArray<string>, cwd: string): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function gitInherit(args: ReadonlyArray<string>, cwd: string): void {
  execFileSync("git", [...args], { cwd, stdio: "inherit" });
}

// Git walks up to the parent repository if .git is missing. In that case a
// reset/clean in the generated directory could discard the developer's work.
export function assertBuildTarget(buildDir: string): void {
  const expected = BUILD_DIR;
  if (
    buildDir !== expected ||
    [Path.dirname(expected), expected].some((dir) =>
      Fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink(),
    )
  ) {
    throw new Error(`Refusing unsafe overlay build path: ${buildDir}`);
  }
  if (!Fs.existsSync(buildDir)) return;
  const gitDir = Path.join(buildDir, ".git");
  const commonDir = (cwd: string) =>
    Fs.realpathSync(git(["rev-parse", "--path-format=absolute", "--git-common-dir"], cwd));
  if (
    !Fs.lstatSync(gitDir, { throwIfNoEntry: false })?.isFile() ||
    Fs.realpathSync(git(["rev-parse", "--show-toplevel"], buildDir)) !==
      Fs.realpathSync(buildDir) ||
    commonDir(buildDir) !== commonDir(UPSTREAM_DIR) ||
    git(["rev-parse", "--abbrev-ref", "HEAD"], buildDir) !== "HEAD"
  ) {
    throw new Error(`Expected a detached upstream worktree at ${buildDir}. No files were changed.`);
  }
}

export function ensureBuildWorktree(buildDir: string, commit: string, forceReset: boolean): void {
  assertBuildTarget(buildDir);
  if (!Fs.existsSync(Path.join(UPSTREAM_DIR, ".git"))) {
    throw new Error(
      `Upstream submodule not initialized at ${UPSTREAM_DIR}. Run: git submodule update --init`,
    );
  }

  if (forceReset && Fs.existsSync(buildDir)) {
    git(["worktree", "remove", "--force", buildDir], UPSTREAM_DIR);
  }

  if (!Fs.existsSync(buildDir)) {
    Fs.mkdirSync(Path.dirname(buildDir), { recursive: true });
    gitInherit(
      ["-c", "core.autocrlf=false", "worktree", "add", "--detach", buildDir, commit],
      UPSTREAM_DIR,
    );
  } else {
    // Reset tracked files and remove untracked Echo copies except dependencies and the native build cache (Windows can hold its executable open).
    gitInherit(["-c", "core.autocrlf=false", "reset", "--hard", commit], buildDir);
    gitInherit(
      [
        "clean",
        "-fdx",
        "-e",
        "node_modules",
        "-e",
        "apps/*/node_modules",
        "-e",
        "packages/*/node_modules",
        "-e",
        "native/resource-monitor/target/",
      ],
      buildDir,
    );
  }
}

export function unexpectedTreeChanges(buildDir: string, owned: ReadonlySet<string>): string[] {
  const changes = [
    git(["diff", "--no-renames", "--name-only", "-z", "HEAD"], buildDir),
    git(["ls-files", "-z", "--others", "--exclude-standard"], buildDir),
  ];
  return changes.flatMap((list) => list.split("\0")).filter((file) => file && !owned.has(file));
}
