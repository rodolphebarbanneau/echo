import { execFileSync } from "node:child_process";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { round2 } from "./statistics.ts";

export interface HardwareMetadata {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly osRelease: string;
  readonly osVersion: string;
  readonly cpuModel: string;
  readonly cpuLogicalCores: number;
  readonly cpuSpeedMHz: number;
  readonly totalMemoryGB: number;
  readonly freeMemoryGB: number;
  readonly nodeVersion: string;
  readonly nodeExecPath: string;
}

export function collectHardwareMetadata(): HardwareMetadata {
  const cpus = Os.cpus();
  const primary = cpus[0];
  return {
    platform: process.platform,
    arch: process.arch,
    osRelease: Os.release(),
    osVersion: typeof Os.version === "function" ? Os.version() : Os.release(),
    cpuModel: primary?.model?.trim() ?? "unknown",
    cpuLogicalCores: cpus.length,
    cpuSpeedMHz: primary?.speed ?? 0,
    totalMemoryGB: round2(Os.totalmem() / 1024 ** 3),
    freeMemoryGB: round2(Os.freemem() / 1024 ** 3),
    nodeVersion: process.version,
    nodeExecPath: process.execPath,
  };
}

function safeGit(repoRoot: string, args: readonly string[]): string | null {
  try {
    return execFileSync("git", args, {
      cwd: repoRoot,
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

export interface ArtifactStamp {
  readonly path: string;
  readonly exists: boolean;
  readonly sizeBytes: number;
  readonly mtimeIso: string | null;
}

function stampFile(repoRoot: string, relPath: string): ArtifactStamp {
  const abs = Path.resolve(repoRoot, relPath);
  try {
    const stat = Fs.statSync(abs);
    return {
      path: relPath,
      exists: true,
      sizeBytes: stat.size,
      mtimeIso: stat.mtime.toISOString(),
    };
  } catch {
    return { path: relPath, exists: false, sizeBytes: 0, mtimeIso: null };
  }
}

export interface BuildMetadata {
  readonly appVersion: string;
  readonly gitBranch: string | null;
  readonly gitCommit: string | null;
  readonly gitDirtyFiles: number | null;
  readonly artifacts: ReadonlyArray<ArtifactStamp>;
}

export function collectBuildMetadata(repoRoot: string): BuildMetadata {
  let appVersion = "unknown";
  try {
    const pkg = JSON.parse(Fs.readFileSync(Path.join(repoRoot, "package.json"), "utf8")) as {
      version?: string;
    };
    if (pkg.version) appVersion = pkg.version;
  } catch {
    // ignore
  }
  const porcelain = safeGit(repoRoot, ["status", "--porcelain"]);
  const dirtyCount =
    porcelain === null ? null : porcelain.length === 0 ? 0 : porcelain.split(/\r?\n/u).length;
  return {
    appVersion,
    gitBranch: safeGit(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]),
    gitCommit: safeGit(repoRoot, ["rev-parse", "HEAD"]),
    gitDirtyFiles: dirtyCount,
    artifacts: [
      stampFile(repoRoot, ".build/t3code/apps/web/dist/index.html"),
      stampFile(repoRoot, ".build/t3code/apps/server/dist/client/index.html"),
      stampFile(repoRoot, ".build/t3code/apps/server/dist/bin.mjs"),
      stampFile(repoRoot, ".build/t3code/apps/desktop/dist-electron/main.cjs"),
      stampFile(repoRoot, ".build/t3code/apps/desktop/dist-electron/preload.cjs"),
    ],
  };
}
