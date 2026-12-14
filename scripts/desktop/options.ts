import * as Fs from "node:fs";
import * as Path from "node:path";
import * as Process from "node:process";
import { REPO_ROOT } from "../shared/paths.ts";

const ROOT_PKG = JSON.parse(Fs.readFileSync(Path.join(REPO_ROOT, "package.json"), "utf8")) as {
  readonly version: string;
};

export type Platform = "win" | "mac" | "linux";
type Arch = "x64" | "arm64" | "universal";

export interface CliOptions {
  readonly platform: Platform;
  readonly arch: Arch;
  readonly target: string | null;
  readonly version: string;
  readonly outputDir: string;
  readonly keepUnpackedDir: string | null;
  readonly smokeOnlyDir: string | null;
  readonly smokeLocal: boolean;
  readonly signed: boolean;
  readonly skipOverlay: boolean;
  readonly skipBuild: boolean;
  readonly smoke: boolean;
  readonly verbose: boolean;
}

function detectHostPlatform(): Platform {
  if (Process.platform === "win32") return "win";
  if (Process.platform === "darwin") return "mac";
  if (Process.platform === "linux") return "linux";
  throw new Error(`Unsupported host platform: ${Process.platform}`);
}

function detectHostArch(): Arch {
  return Process.arch === "arm64" ? "arm64" : "x64";
}

export function parseArgs(argv: ReadonlyArray<string>): CliOptions {
  let platform: Platform = detectHostPlatform();
  let arch: Arch = detectHostArch();
  let target: string | null = null;
  let version = ROOT_PKG.version;
  let outputDir = Path.join(REPO_ROOT, "dist", "desktop");
  let keepUnpackedDir: string | null = null;
  let smokeOnlyDir: string | null = null;
  let smokeLocal = false;
  let signed = false;
  let skipOverlay = false;
  let skipBuild = false;
  let smoke = false;
  let verbose = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const next = () => {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) {
        throw new Error(`Missing value for flag ${arg}`);
      }
      i += 1;
      return value;
    };
    switch (arg) {
      case "--platform": {
        const val = next();
        if (val !== "win" && val !== "mac" && val !== "linux") {
          throw new Error(`Invalid --platform: ${val} (expected win, mac, or linux)`);
        }
        platform = val;
        break;
      }
      case "--arch": {
        const val = next();
        if (val !== "x64" && val !== "arm64" && val !== "universal") {
          throw new Error(`Invalid --arch: ${val} (expected x64, arm64, or universal)`);
        }
        arch = val;
        break;
      }
      case "--target":
        target = next();
        break;
      case "--version":
        version = next();
        break;
      case "--output-dir":
        outputDir = Path.resolve(REPO_ROOT, next());
        break;
      case "--keep-unpacked-dir":
        keepUnpackedDir = Path.resolve(REPO_ROOT, next());
        break;
      case "--smoke-only-dir":
        smokeOnlyDir = Path.resolve(REPO_ROOT, next());
        break;
      case "--smoke-local":
        smokeLocal = true;
        break;
      case "--signed":
        signed = true;
        break;
      case "--skip-overlay":
        skipOverlay = true;
        break;
      case "--skip-build":
        skipBuild = true;
        break;
      case "--smoke":
        smoke = true;
        break;
      case "--verbose":
        verbose = true;
        break;
      default:
        throw new Error(`Unknown flag: ${arg}`);
    }
  }

  return {
    platform,
    arch,
    target,
    version,
    outputDir,
    keepUnpackedDir,
    smokeOnlyDir,
    smokeLocal,
    signed,
    skipOverlay,
    skipBuild,
    smoke,
    verbose,
  };
}
