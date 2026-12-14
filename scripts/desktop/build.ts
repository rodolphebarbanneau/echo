/** Build Echo installers from the pinned overlay without modifying upstream sources.
 *
 * Run npm run build:desktop -- --platform win --arch x64 --target nsis --smoke
 * or use --smoke-local / --smoke-only-dir <path> to verify an existing build.
 */
import { execFileSync } from "node:child_process";
import * as Crypto from "node:crypto";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import * as Process from "node:process";
import { resolveVpBinary } from "../shared/toolchain.ts";
import { BUILD_DIR, REPO_ROOT } from "../shared/paths.ts";
import { generateEchoDesktopArtifactScript, PACKAGING_MONITOR_TARGET } from "./artifact.ts";
import { type CliOptions, parseArgs } from "./options.ts";
import { runLocalElectronSmoke, runPackagedElectronSmoke } from "./smoke.ts";

function writeSha256Sums(outputDir: string): void {
  const entries = Fs.readdirSync(outputDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name !== "SHA256SUMS.txt")
    .map((entry) => entry.name)
    .sort();
  if (entries.length === 0) return;

  const lines: Array<string> = [];
  for (const name of entries) {
    const filePath = Path.join(outputDir, name);
    const hash = Crypto.createHash("sha256").update(Fs.readFileSync(filePath)).digest("hex");
    lines.push(`${hash}  ${name}`);
  }
  const sumsPath = Path.join(outputDir, "SHA256SUMS.txt");
  Fs.writeFileSync(sumsPath, `${lines.join("\n")}\n`, "utf8");
  console.log(`[build-desktop] Wrote ${sumsPath} (${entries.length} artifact(s)).`);
}

// Match the Windows release job. Cargo verifies the target, compiler and locked dependencies
// directly, and both the installer and the unpacked smoke build reuse the resulting binary.
function buildPackagingMonitor(options: CliOptions): boolean {
  if (
    Process.platform !== "win32" ||
    options.platform !== "win" ||
    options.signed ||
    Process.env.T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR !== undefined
  )
    return false;
  if (options.arch === "universal") throw new Error("Windows requires --arch x64 or arm64.");
  const target = options.arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
  execFileSync(
    "cargo",
    [
      "build",
      "--locked",
      "--release",
      "--manifest-path",
      "native/resource-monitor/Cargo.toml",
      "--target-dir",
      PACKAGING_MONITOR_TARGET,
      "--target",
      target,
    ],
    { cwd: BUILD_DIR, stdio: "inherit", windowsHide: true },
  );
  return true;
}

function prepareOverlay(opts: CliOptions): void {
  if (!opts.skipOverlay) {
    console.log("[build-desktop] Ensuring Echo overlay is applied...");
    // The dependency graph can change even if node_modules already exists.
    execFileSync(Process.execPath, ["scripts/overlay/cli.ts", "apply"], {
      cwd: REPO_ROOT,
      stdio: "inherit",
      env: { ...Process.env, ECHO_VERSION: opts.version },
    });
  }

  console.log("[build-desktop] Verifying Echo branding hygiene...");
  execFileSync(Process.execPath, ["scripts/quality/branding.ts"], {
    cwd: REPO_ROOT,
    stdio: "inherit",
  });
}

function verifyUpdateManifest(opts: CliOptions): void {
  if (
    opts.target === "dir" ||
    Process.env.ECHO_DISABLE_UPDATE_PUBLISH === "1" ||
    Process.env.ECHO_DISABLE_UPDATE_PUBLISH === "true"
  ) {
    return;
  }
  const producedFiles = Fs.readdirSync(opts.outputDir);
  const hasUpdateManifest = producedFiles.some((name) =>
    /^(?:latest|nightly)(?:-[a-z0-9-]+)?\.yml$/iu.test(name),
  );
  if (!hasUpdateManifest) {
    throw new Error(
      `[build-desktop] Expected electron-updater manifest (*.yml) in ${opts.outputDir}, found: ${producedFiles.join(", ")}`,
    );
  }
  console.log(
    `[build-desktop] Verified updater manifest(s): ${producedFiles.filter((n) => n.endsWith(".yml")).join(", ")}`,
  );
}

async function main(): Promise<void> {
  const opts = parseArgs(Process.argv.slice(2));
  if (opts.smokeLocal) {
    await runLocalElectronSmoke();
    return;
  }
  if (opts.smokeOnlyDir) {
    await runPackagedElectronSmoke(opts.smokeOnlyDir, opts.platform);
    return;
  }

  const vp = resolveVpBinary();
  prepareOverlay(opts);

  const upstreamScriptPath = Path.join(BUILD_DIR, "scripts", "build-desktop-artifact.ts");
  const echoScriptPath = Path.join(BUILD_DIR, "scripts", "build-echo-desktop-artifact.ts");
  const upstreamSource = Fs.readFileSync(upstreamScriptPath, "utf8");
  const packagedMonitor = buildPackagingMonitor(opts);
  const echoSource = generateEchoDesktopArtifactScript(upstreamSource, packagedMonitor);
  const env = packagedMonitor
    ? { ...Process.env, T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR: "true" }
    : Process.env;

  const smokeDir =
    opts.keepUnpackedDir ??
    (opts.smoke ? Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-desktop-smoke-dir-")) : null);
  const cleanupSmokeDir = opts.keepUnpackedDir === null && smokeDir !== null;

  try {
    Fs.writeFileSync(echoScriptPath, echoSource, "utf8");
    const build = (args: string[]) =>
      execFileSync(
        vp,
        [
          "exec",
          "--",
          "node",
          "scripts/build-echo-desktop-artifact.ts",
          "--platform",
          opts.platform,
          "--arch",
          opts.arch,
          ...args,
          ...(opts.verbose ? ["--verbose"] : []),
        ],
        { cwd: BUILD_DIR, env, stdio: "inherit", windowsHide: true },
      );

    console.log(
      `[build-desktop] Building Echo ${opts.version} (${opts.platform}/${opts.arch}${opts.target ? `/${opts.target}` : ""}, signed=${opts.signed})...`,
    );
    build([
      "--build-version",
      opts.version,
      "--output-dir",
      opts.outputDir,
      ...(opts.target ? ["--target", opts.target] : []),
      ...(opts.signed ? ["--signed"] : []),
      ...(opts.skipBuild ? ["--skip-build"] : []),
    ]);
    verifyUpdateManifest(opts);
    writeSha256Sums(opts.outputDir);

    if (smokeDir && opts.target !== "dir") {
      console.log(
        "[build-desktop] Producing unpacked dir target (--skip-build) for packaged verification...",
      );
      build([
        "--target",
        "dir",
        "--build-version",
        opts.version,
        "--output-dir",
        smokeDir,
        "--skip-build",
      ]);
    }
    if (opts.smoke && smokeDir) {
      await runPackagedElectronSmoke(
        opts.target === "dir" ? opts.outputDir : smokeDir,
        opts.platform,
      );
    }
  } finally {
    Fs.rmSync(echoScriptPath, { force: true });
    if (cleanupSmokeDir && smokeDir) {
      Fs.rmSync(smokeDir, { recursive: true, force: true });
    }
  }
}

if (import.meta.main) await main();
