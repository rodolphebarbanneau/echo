/**
 * Builds Echo desktop installers (Windows NSIS, macOS DMG+ZIP, Linux AppImage+DEB)
 * from the pinned `.build/t3code` overlay without modifying `upstream/t3code`.
 *
 * Usage:
 *   node scripts/build-desktop.ts [--platform win|mac|linux] [--arch x64|arm64|universal]
 *                                 [--target nsis|dmg|zip|AppImage|deb|dir]
 *                                 [--version 0.1.0-alpha.1] [--output-dir dist/desktop]
 *                                 [--signed] [--skip-overlay] [--skip-build] [--smoke] [--verbose]
 */
import { execFileSync, spawn } from "node:child_process";
import * as Crypto from "node:crypto";
import * as Fs from "node:fs";
import { getFreePort, observeMaster } from "./server-process.ts";
import { ECHO_API_VERSION } from "../packages/contracts/src/apiVersion.ts";
import * as Os from "node:os";
import * as Path from "node:path";
import * as Process from "node:process";
import { resolveVpBinary } from "./overlay.ts";

const REPO_ROOT = Path.resolve(import.meta.dirname, "..");
const BUILD_DIR = Path.join(REPO_ROOT, ".build", "t3code");
const ROOT_PKG = JSON.parse(Fs.readFileSync(Path.join(REPO_ROOT, "package.json"), "utf8")) as {
  readonly version: string;
};

type Platform = "win" | "mac" | "linux";
type Arch = "x64" | "arm64" | "universal";

interface CliOptions {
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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function detectHostPlatform(): Platform {
  if (Process.platform === "win32") return "win";
  if (Process.platform === "darwin") return "mac";
  if (Process.platform === "linux") return "linux";
  throw new Error(`Unsupported host platform: ${Process.platform}`);
}

function detectHostArch(): Arch {
  return Process.arch === "arm64" ? "arm64" : "x64";
}

function parseArgs(argv: ReadonlyArray<string>): CliOptions {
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

function replaceExactOrThrow(
  source: string,
  find: string,
  replace: string,
  label: string,
  occurrences = 1,
): string {
  if (!source.includes(find)) {
    throw new Error(
      `[build-desktop] Upstream drift detected: expected snippet for "${label}" was not found in build-desktop-artifact.ts.`,
    );
  }
  if (source.split(find).length - 1 !== occurrences) {
    throw new Error(
      `[build-desktop] Ambiguous upstream match for ${label}. Review the packaging transform.`,
    );
  }
  return source.replaceAll(find, () => replace);
}

/**
 * Generates an Echo-branded ephemeral copy of upstream `build-desktop-artifact.ts` inside
 * `.build/t3code/scripts/` so `upstream/t3code` stays untouched
 * and every Echo packaging identity & updater guard is asserted deterministically.
 */
export function generateEchoDesktopArtifactScript(
  upstreamSource: string,
  packagedMonitor = false,
): string {
  let src = upstreamSource.replace(/\r\n/g, "\n");

  if (packagedMonitor) {
    src = replaceExactOrThrow(
      src,
      '"native/resource-monitor/target",',
      JSON.stringify(PACKAGING_MONITOR_TARGET) + ",",
      "standalone Windows resource monitor",
    );
  }

  // 1. App identity, artifact names, product names, and updater safety
  src = replaceExactOrThrow(
    src,
    'const DESKTOP_APP_ID = "com.t3tools.t3code";',
    'const DESKTOP_APP_ID = "com.echo.desktop";',
    "DESKTOP_APP_ID",
  );
  src = replaceExactOrThrow(
    src,
    `export const resolveGitHubPublishConfig = Effect.fn("resolveGitHubPublishConfig")(function* (
  updateChannel: "latest" | "nightly",
) {
  const env = yield* Config.all({
    updateRepository: Config.String("T3CODE_DESKTOP_UPDATE_REPOSITORY").pipe(Config.option),
    githubRepository: Config.String("GITHUB_REPOSITORY").pipe(Config.option),
  });
  const rawRepo = (
    Option.getOrUndefined(env.updateRepository)?.trim() ||
    Option.getOrUndefined(env.githubRepository)?.trim() ||
    ""
  ).trim();`,
    `export const resolveGitHubPublishConfig = Effect.fn("resolveGitHubPublishConfig")(function* (
  updateChannel: "latest" | "nightly",
) {
  // Always publish Echo updater metadata against rodolphebarbanneau/echo (or an explicit
  // ECHO_DESKTOP_UPDATE_REPOSITORY override) and reject pingdotgg/t3code unconditionally so
  // Echo Desktop ships native app-update.yml / latest*.yml / blockmaps aligned with T3 Code.
  const env = yield* Config.all({
    updateRepository: Config.String("ECHO_DESKTOP_UPDATE_REPOSITORY").pipe(Config.option),
    disablePublish: Config.String("ECHO_DISABLE_UPDATE_PUBLISH").pipe(Config.option),
  });
  const disabled = (Option.getOrUndefined(env.disablePublish)?.trim() || "").toLowerCase();
  if (disabled === "1" || disabled === "true") return undefined;
  const rawRepo = (
    Option.getOrUndefined(env.updateRepository)?.trim() || "rodolphebarbanneau/echo"
  ).trim();
  if (rawRepo.toLowerCase() === "pingdotgg/t3code") return undefined;`,
    "resolveGitHubPublishConfig updater guard",
  );
  src = replaceExactOrThrow(
    src,
    `export function resolveDesktopProductName(version: string): string {
  return resolveDesktopUpdateChannel(version) === "nightly"
    ? "T3 Code (Nightly)"
    : (desktopPackageJson.productName ?? "T3 Code");
}`,
    `export function resolveDesktopProductName(version: string): string {
  return resolveDesktopUpdateChannel(version) === "nightly"
    ? "Echo (Nightly)"
    : (desktopPackageJson.productName ?? "Echo");
}`,
    "resolveDesktopProductName",
  );
  src = replaceExactOrThrow(
    src,
    'artifactName: "T3-Code-${version}-${arch}.${ext}",',
    'artifactName: "Echo-${version}-${arch}.${ext}",',
    "artifactName",
  );

  // 2. macOS Info.plist, unsigned marker & URL schemes
  // Developer ID signing and notarization do not require T3's associated
  // domains. Only request restricted passkey entitlements with Echo's own
  // profile. If configured, retain upstream's full profile validation.
  src = replaceExactOrThrow(
    src,
    'const configuredMacPasskeySigning =\n    options.platform === "mac" && options.signed',
    'const configuredMacPasskeySigning =\n    options.platform === "mac" && options.signed && process.env.T3CODE_MACOS_PROVISIONING_PROFILE?.trim()',
    "optional macOS passkey profile",
  );
  src = replaceExactOrThrow(
    src,
    '...(signed ? { sign: path.join(repoRoot, "scripts/sign-macos.ts") } : {}),',
    `...(signed ? {
        sign: path.join(repoRoot, "scripts/sign-macos.ts"),
        notarize: true,
        hardenedRuntime: true,
        // The profile branch below supplies its own plist with the same base permissions.
        ...(!macPasskeySigning ? {
          entitlements: path.join(repoRoot, "apps/desktop/resources/entitlements.mac.plist"),
        } : {}),
      } : {}),`,
    "Developer ID signing and notarization",
  );
  src = replaceExactOrThrow(
    src,
    '...(platform === "mac" ? MAC_APPLE_SPEECH_EXTRA_RESOURCES : []),',
    `...(platform === "mac" ? MAC_APPLE_SPEECH_EXTRA_RESOURCES : []),
      ...(platform === "mac" && !signed
        ? [{ from: "apps/desktop/resources/echo-unsigned-macos", to: "echo-unsigned-macos" }]
        : []),`,
    "mac unsigned update marker extraResources",
  );
  src = replaceExactOrThrow(
    src,
    '"T3 Code connects to devices on your local network for remote environments and commands run by terminals and coding agents."',
    '"Echo connects to devices on your local network for remote environments and commands run by terminals and coding agents."',
    "NSLocalNetworkUsageDescription",
  );
  src = replaceExactOrThrow(
    src,
    '"Commands you run in T3 Code may need access to your calendars."',
    '"Commands you run in Echo may need access to your calendars."',
    "NSCalendarsUsageDescription",
  );
  src = replaceExactOrThrow(
    src,
    '"Commands you run in T3 Code may need to read and write your calendar events."',
    '"Commands you run in Echo may need to read and write your calendar events."',
    "NSCalendarsFullAccessUsageDescription",
  );
  src = replaceExactOrThrow(
    src,
    '"Commands you run in T3 Code may need to add events to your calendars."',
    '"Commands you run in Echo may need to add events to your calendars."',
    "NSCalendarsWriteOnlyAccessUsageDescription",
  );
  src = replaceExactOrThrow(
    src,
    '"T3 Code captures the active window when you use the window capture shortcut."',
    '"Echo captures the active window when you use the window capture shortcut."',
    "NSScreenCaptureUsageDescription",
  );
  src = replaceExactOrThrow(
    src,
    '"T3 Code lets commands run by terminals and coding agents use the camera."',
    '"Echo lets commands run by terminals and coding agents use the camera."',
    "NSCameraUsageDescription",
  );
  src = replaceExactOrThrow(
    src,
    '"T3 Code lets commands run by terminals and coding agents use the microphone."',
    '"Echo lets commands run by terminals and coding agents use the microphone."',
    "NSMicrophoneUsageDescription",
  );
  src = replaceExactOrThrow(
    src,
    '"T3 Code lets commands run by terminals and coding agents control other apps."',
    '"Echo lets commands run by terminals and coding agents control other apps."',
    "NSAppleEventsUsageDescription",
  );
  src = replaceExactOrThrow(
    src,
    '"T3 Code transcribes your dictation on this Mac when you choose Apple Speech."',
    '"Echo transcribes your dictation on this Mac when you choose Apple Speech."',
    "NSSpeechRecognitionUsageDescription",
  );
  src = replaceExactOrThrow(
    src,
    `          name: "T3 Code",
          schemes: ["t3code", "t3code-dev"],`,
    `          name: "Echo",
          schemes: ["echo", "echo-dev"],`,
    "protocol schemes",
    2,
  );

  // 3. Linux executable (echo-desktop so it NEVER shadows POSIX /bin/echo!), WM_CLASS, AppStream, maintainer
  src = replaceExactOrThrow(
    src,
    'executableName: "t3code",',
    'executableName: "echo-desktop",',
    "linux executableName",
  );
  src = replaceExactOrThrow(
    src,
    'synopsis: "Desktop GUI for coding agents",',
    'synopsis: "Goal-driven orchestration, Action inbox, and native widget boards for coding agents",',
    "linux synopsis",
  );
  src = replaceExactOrThrow(
    src,
    'maintainer: "T3 Tools <hello@t3.codes>",',
    'maintainer: "Echo Contributors <https://github.com/rodolphebarbanneau/echo>",',
    "linux maintainer",
  );
  src = replaceExactOrThrow(
    src,
    'StartupWMClass: "com.t3tools.T3Code",',
    'StartupWMClass: "com.echo.Desktop",',
    "linux StartupWMClass",
  );
  src = replaceExactOrThrow(
    src,
    'updateChannel === "nightly" ? "T3-Code-Nightly-${arch}.${ext}" : "T3-Code-${arch}.${ext}",',
    'updateChannel === "nightly" ? "Echo-Nightly-${arch}.${ext}" : "Echo-${arch}.${ext}",',
    "linux appImage artifactName",
  );
  src = replaceExactOrThrow(
    src,
    '`${path.join(repoRoot, "apps/desktop/resources/linux/com.t3tools.t3code.metainfo.xml")}=/usr/share/metainfo/com.t3tools.t3code.metainfo.xml`,',
    '`${path.join(repoRoot, "apps/desktop/resources/linux/com.echo.desktop.metainfo.xml")}=/usr/share/metainfo/com.echo.desktop.metainfo.xml`,',
    "linux metainfo path",
  );
  src = replaceExactOrThrow(
    src,
    '`${path.join(repoRoot, "LICENSE")}=/usr/share/doc/t3code/copyright`,',
    '`${path.join(repoRoot, "LICENSE")}=/usr/share/doc/echo-desktop/copyright`,',
    "linux deb copyright path",
  );

  // 4. Staged package metadata & temp prefix
  src = replaceExactOrThrow(
    src,
    "prefix: `t3code-desktop-${options.platform}-stage-`,",
    "prefix: `echo-desktop-${options.platform}-stage-`,",
    "stage temp prefix",
  );
  src = replaceExactOrThrow(
    src,
    `    name: "t3code",
    version: appVersion,`,
    `    name: "echo-desktop",
    version: appVersion,`,
    "stagePackageJson name",
  );
  src = replaceExactOrThrow(
    src,
    '"T3 Code is an open-source desktop app for coding agents. Work with your existing agent subscriptions, review code changes, and run commands in your projects. Connect from desktop, web, or mobile to continue working remotely."',
    '"Echo brings Spaces, goals, checks, approvals, and widget boards to T3 Code."',
    "stagePackageJson description",
  );
  src = replaceExactOrThrow(
    src,
    'homepage: "https://t3.codes",',
    'homepage: "https://github.com/rodolphebarbanneau/echo",',
    "stagePackageJson homepage",
  );
  src = replaceExactOrThrow(
    src,
    'author: "T3 Tools",',
    'author: "Echo Contributors",',
    "stagePackageJson author",
  );

  // 5. Native Windows builds generate V8 server compile cache (~30 files inside resources/server-compile-cache),
  // whereas upstream cross-builds Windows on Linux without compile cache (~76 files <= 80).
  src = replaceExactOrThrow(
    src,
    "export const WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT = 80;",
    "export const WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT = 160;",
    "WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT",
  );

  // 6. Unsigned Windows NSIS builds still verify SHA-512 against latest.yml in electron-updater,
  // but must disable Authenticode signature verification until code-signing secrets are enabled.
  src = replaceExactOrThrow(
    src,
    `      // Resource editing sets product icons even when code signing is disabled.
      signAndEditExecutable: true,
    };`,
    `      // Resource editing sets product icons even when code signing is disabled.
      signAndEditExecutable: true,
      ...(signed ? {} : { verifyUpdateCodeSignature: false }),
    };`,
    "win unsigned verifyUpdateCodeSignature",
  );

  // The self-containment probe requires a tree with no ancestor node_modules. Keep the ASAR
  // stage in the system temp directory because its native-addon globs skip hidden parents.
  if (!isIsolatedBuildDirectory(Os.tmpdir())) {
    const probeDirectory = [Path.dirname(BUILD_DIR), Path.dirname(REPO_ROOT)].find(
      isIsolatedBuildDirectory,
    );
    if (!probeDirectory) {
      throw new Error(
        "Set TMPDIR (TEMP on Windows) to a directory with no node_modules in it or its parents.",
      );
    }
    src = replaceExactOrThrow(
      src,
      'prefix: "t3code-bundle-selfcheck-",',
      `directory: ${JSON.stringify(probeDirectory)}, prefix: "echo-bundle-selfcheck-",`,
      "isolated packaged dependency probe",
    );
  }
  return src;
}

function resolvePackagedPaths(
  unpackedDir: string,
  platform: Platform,
): { readonly electronBin: string; readonly serverEntry: string } {
  if (platform === "win") {
    const winDir = Fs.readdirSync(unpackedDir).find(
      (entry) => entry.startsWith("win") && entry.endsWith("-unpacked"),
    );
    if (!winDir) {
      throw new Error(`Could not locate win*-unpacked inside ${unpackedDir}`);
    }
    const base = Path.join(unpackedDir, winDir);
    const exeName = Fs.readdirSync(base).find(
      (entry) => entry.endsWith(".exe") && !entry.toLowerCase().includes("uninstall"),
    );
    if (!exeName) {
      throw new Error(`Could not locate Echo executable inside ${base}`);
    }
    return {
      electronBin: Path.join(base, exeName),
      serverEntry: Path.join(base, "resources", "server.asar", "apps", "server", "dist", "bin.mjs"),
    };
  }
  if (platform === "mac") {
    const macDir = Fs.readdirSync(unpackedDir).find((entry) => entry.startsWith("mac"));
    if (!macDir) {
      throw new Error(`Could not locate mac* unpacked directory inside ${unpackedDir}`);
    }
    const base = Path.join(unpackedDir, macDir);
    const appBundle = Fs.readdirSync(base).find((entry) => entry.endsWith(".app"));
    if (!appBundle) {
      throw new Error(`Could not locate .app bundle inside ${base}`);
    }
    const macOsDir = Path.join(base, appBundle, "Contents", "MacOS");
    const binName = Fs.readdirSync(macOsDir)[0];
    if (!binName) {
      throw new Error(`Could not locate Mach-O executable inside ${macOsDir}`);
    }
    return {
      electronBin: Path.join(macOsDir, binName),
      serverEntry: Path.join(
        base,
        appBundle,
        "Contents",
        "Resources",
        "app.asar",
        "apps",
        "server",
        "dist",
        "bin.mjs",
      ),
    };
  }
  const linuxDir = Fs.readdirSync(unpackedDir).find(
    (entry) => entry.startsWith("linux") && entry.endsWith("-unpacked"),
  );
  if (!linuxDir) {
    throw new Error(`Could not locate linux*-unpacked inside ${unpackedDir}`);
  }
  const base = Path.join(unpackedDir, linuxDir);
  return {
    electronBin: Path.join(base, "echo-desktop"),
    serverEntry: Path.join(base, "resources", "app.asar", "apps", "server", "dist", "bin.mjs"),
  };
}

async function runElectronServerSmoke(
  electronBin: string,
  serverEntry: string,
  label: string,
): Promise<void> {
  if (!Fs.existsSync(electronBin)) {
    throw new Error(`[smoke] Electron binary missing: ${electronBin}`);
  }
  console.log(`[build-desktop] Smoke-testing ${label}: ${electronBin}`);
  console.log(`[build-desktop] Server entry: ${serverEntry}`);

  const port = await getFreePort();
  const tmpRoot = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-electron-smoke-"));
  const baseDir = Path.join(tmpRoot, "t3");
  const echoHome = Path.join(tmpRoot, "echo");
  Fs.mkdirSync(baseDir, { recursive: true });
  Fs.mkdirSync(echoHome, { recursive: true });

  const proc = spawn(
    electronBin,
    [
      serverEntry,
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--base-dir",
      baseDir,
      "--no-browser",
    ],
    {
      cwd: tmpRoot,
      env: {
        ...Process.env,
        HOME: tmpRoot,
        USERPROFILE: tmpRoot,
        APPDATA: Path.join(tmpRoot, "appdata"),
        LOCALAPPDATA: Path.join(tmpRoot, "local"),
        XDG_CONFIG_HOME: Path.join(tmpRoot, "config"),
        XDG_DATA_HOME: Path.join(tmpRoot, "data"),
        XDG_CACHE_HOME: Path.join(tmpRoot, "cache"),
        CODEX_HOME: Path.join(tmpRoot, ".codex"),
        CLAUDE_CONFIG_DIR: Path.join(tmpRoot, ".claude"),
        ELECTRON_RUN_AS_NODE: "1",
        ECHO_HOME: echoHome,
        T3CODE_HOME: baseDir,
        T3CODE_DISABLE_AUTO_UPDATE: "true",
        T3CODE_TELEMETRY_ENABLED: "false",
        T3CODE_NO_BROWSER: "1",
      },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  try {
    const baseUrl = `http://127.0.0.1:${port}`;
    const pairingToken = await observeMaster(proc).waitForPairing();

    // 1. Verify branded Echo SPA HTML is served
    const htmlRes = await fetch(`${baseUrl}/`);
    const html = await htmlRes.text();
    if (!htmlRes.ok || !/<title>Echo\b/.test(html) || /<title>T3 Code\b/.test(html)) {
      throw new Error(
        `[smoke] Packaged server / index HTML failed Echo branding check (status=${htmlRes.status})`,
      );
    }

    // 2. Verify unauthenticated RPC fails closed (401)
    const unauthRpc = await fetch(`${baseUrl}/api/echo/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "echo://app" },
      body: JSON.stringify({ method: "echo.hello", payload: {} }),
    });
    if (unauthRpc.status !== 401) {
      throw new Error(`[smoke] Expected 401 on unauth /api/echo/rpc, got ${unauthRpc.status}`);
    }

    // 2b. Verify CORS preflight from Electron Desktop origin (`echo://app`) succeeds for RPC + SSE
    for (const [pathname, method, reqHeaders] of [
      ["/api/echo/rpc", "POST", "authorization,content-type"],
      ["/api/echo/events", "GET", "authorization"],
    ] as const) {
      const preflightRes = await fetch(`${baseUrl}${pathname}`, {
        method: "OPTIONS",
        headers: {
          origin: "echo://app",
          "access-control-request-method": method,
          "access-control-request-headers": reqHeaders,
        },
      });
      if (!preflightRes.ok) {
        throw new Error(
          `[smoke] CORS preflight OPTIONS ${pathname} failed (${preflightRes.status})`,
        );
      }
      const allowOrigin = preflightRes.headers.get("access-control-allow-origin");
      const allowHeaders = (
        preflightRes.headers.get("access-control-allow-headers") ?? ""
      ).toLowerCase();
      if (allowOrigin !== "echo://app" && allowOrigin !== "*") {
        throw new Error(
          `[smoke] Unexpected Access-Control-Allow-Origin on OPTIONS ${pathname}: ${String(allowOrigin)}`,
        );
      }
      if (!allowHeaders.includes("authorization")) {
        throw new Error(
          `[smoke] OPTIONS ${pathname} missing 'authorization' in Access-Control-Allow-Headers: ${allowHeaders}`,
        );
      }
    }

    // 3. Exchange pairing token from packaged Electron desktop origin (`echo://app`)
    const sessRes = await fetch(`${baseUrl}/api/auth/browser-session`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "echo://app",
      },
      body: JSON.stringify({ credential: pairingToken }),
    });
    if (!sessRes.ok) {
      throw new Error(
        `[smoke] /api/auth/browser-session failed (${sessRes.status}): ${await sessRes.text()}`,
      );
    }
    const sessCors = sessRes.headers.get("access-control-allow-origin");
    if (sessCors !== "echo://app" && sessCors !== "*") {
      throw new Error(
        `[smoke] Expected Access-Control-Allow-Origin: echo://app or * on /api/auth/browser-session, got: ${String(sessCors)}`,
      );
    }
    const setCookie = sessRes.headers.get("set-cookie");
    if (!setCookie) {
      throw new Error("[smoke] Missing Set-Cookie from /api/auth/browser-session");
    }
    const cookieHeader = setCookie.split(";")[0]!;

    // 4. Call authenticated Echo RPC with Origin: echo://app (verifies DESKTOP_RENDERER_ORIGINS in EnvironmentAuth!)
    const rpcRes = await fetch(`${baseUrl}/api/echo/rpc`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "echo://app",
        cookie: cookieHeader,
      },
      body: JSON.stringify({ method: "echo.hello", payload: {} }),
    });
    if (!rpcRes.ok) {
      throw new Error(
        `[smoke] Authenticated /api/echo/rpc failed (${rpcRes.status}): ${await rpcRes.text()}`,
      );
    }
    const rpcCors = rpcRes.headers.get("access-control-allow-origin");
    if (rpcCors !== "echo://app" && rpcCors !== "*") {
      throw new Error(
        `[smoke] Expected Access-Control-Allow-Origin: echo://app or * on /api/echo/rpc, got: ${String(rpcCors)}`,
      );
    }
    const rpcJson = (await rpcRes.json()) as {
      readonly ok?: boolean;
      readonly result?: Record<string, unknown>;
    };
    if (!rpcJson.ok || rpcJson.result?.apiVersion !== ECHO_API_VERSION) {
      throw new Error(
        `[smoke] Unexpected /api/echo/rpc echo.hello response: ${JSON.stringify(rpcJson)}`,
      );
    }

    // 4b. Verify untrusted cross-origin cookie request is rejected with 401
    const evilRpcRes = await fetch(`${baseUrl}/api/echo/rpc`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://evil.example",
        cookie: cookieHeader,
      },
      body: JSON.stringify({ method: "echo.hello", payload: {} }),
    });
    if (evilRpcRes.status !== 401) {
      throw new Error(
        `[smoke] Expected 401 for untrusted Origin cookie request on /api/echo/rpc, got ${evilRpcRes.status}`,
      );
    }

    // 5. Verify loopback-only MCP still rejects browser Origin headers with 403
    const mcpOriginRes = await fetch(`${baseUrl}/api/echo/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "echo://app",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    if (mcpOriginRes.status !== 403) {
      throw new Error(
        `[smoke] Expected 403 when Origin header sent to /api/echo/mcp, got ${mcpOriginRes.status}`,
      );
    }

    // 6. Verify Echo SQLite DB initialized cleanly via Electron's built-in node:sqlite
    const echoSqlitePath = Path.join(echoHome, "echo.sqlite");
    if (!Fs.existsSync(echoSqlitePath)) {
      const files = Fs.readdirSync(echoHome);
      throw new Error(
        `[smoke] Expected echo.sqlite to be created inside ${echoHome}, found: ${files.join(", ")}`,
      );
    }

    // 7. Verify custom TypeScript widget sandbox execution under real Electron binary (Issue #1 regression guard)
    const callEchoRpc = async <T>(method: string, payload: Record<string, unknown>): Promise<T> => {
      const res = await fetch(`${baseUrl}/api/echo/rpc`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "echo://app",
          cookie: cookieHeader,
        },
        body: JSON.stringify({ method, payload }),
      });
      const json = (await res.json()) as {
        readonly ok?: boolean;
        readonly result?: T;
        readonly error?: { readonly reason?: string };
      };
      if (!res.ok || !json.ok || json.result === undefined) {
        throw new Error(
          `[smoke] ${method} failed under Electron (${res.status}): ${json.error?.reason ?? JSON.stringify(json)}`,
        );
      }
      return json.result;
    };

    const space = await callEchoRpc<{ id: string }>("echo.spaces.create", {
      mutationId: "electron_smoke_space",
      name: "Desktop Smoke",
      color: "#1267cb",
    });
    const { spaces } = await callEchoRpc<{ spaces: Array<{ id: string }> }>(
      "echo.sync.snapshot",
      {},
    );
    if (!spaces.some(({ id }) => id === space.id)) {
      throw new Error("[smoke] Created Space missing from authenticated snapshot.");
    }

    const createdWidget = await callEchoRpc<{ readonly id: string; readonly slug: string }>(
      "echo.widgets.create",
      {
        mutationId: "electron_smoke_widget_create",
        slug: "electron-smoke-widget",
        title: "Electron Smoke Widget",
        template: "status",
        defaultSize: "l",
      },
    );
    const widgetCheck = await callEchoRpc<{
      readonly ok: boolean;
      readonly errors: ReadonlyArray<string>;
      readonly sizesChecked: ReadonlyArray<string>;
    }>("echo.widgets.check", { slug: createdWidget.slug });
    if (!widgetCheck.ok || widgetCheck.sizesChecked.length === 0) {
      throw new Error(
        `[smoke] Custom widget check failed under Electron: ${widgetCheck.errors.join("; ") || "no sizes checked"}`,
      );
    }
    const widgetRefresh = await callEchoRpc<{
      readonly tree: unknown;
      readonly error: string | null;
    }>("echo.widgets.refresh", {
      mutationId: "electron_smoke_widget_refresh",
      widgetId: createdWidget.id,
      size: "l",
    });
    if (widgetRefresh.error !== null || widgetRefresh.tree === null) {
      throw new Error(
        `[smoke] Custom widget refresh failed under Electron: ${widgetRefresh.error ?? "null tree"}`,
      );
    }

    console.log(
      `[build-desktop] SMOKE PASS (${label}): Electron + @echo/server + node:sqlite + widget sandbox (${widgetCheck.sizesChecked.join("/")}) + echo://app CORS verified (rpc keys=${Object.keys(rpcJson.result).length}).`,
    );
  } finally {
    try {
      if (proc.exitCode === null) {
        proc.kill();
        await Promise.race([
          new Promise<void>((resolve) => proc.once("exit", () => resolve())),
          sleep(2500),
        ]);
      }
      if (proc.exitCode === null) {
        proc.kill("SIGKILL");
        await Promise.race([
          new Promise<void>((resolve) => proc.once("exit", () => resolve())),
          sleep(1500),
        ]);
      }
    } catch {
      // ignore termination race
    }
    try {
      Fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
    } catch {
      // best-effort temp cleanup on Windows file locks
    }
  }
}

async function runPackagedElectronSmoke(unpackedDir: string, platform: Platform): Promise<void> {
  const { electronBin, serverEntry } = resolvePackagedPaths(unpackedDir, platform);
  await runElectronServerSmoke(electronBin, serverEntry, `packaged ${platform}`);
}

async function runLocalElectronSmoke(): Promise<void> {
  const mainBundlePath = Path.join(BUILD_DIR, "apps", "desktop", "dist-electron", "main.cjs");
  if (!Fs.existsSync(mainBundlePath)) {
    throw new Error(`[smoke-local] Built desktop main bundle missing: ${mainBundlePath}`);
  }
  const mainBundle = Fs.readFileSync(mainBundlePath, "utf8");
  for (const expected of ['"com.echo.desktop"', '"echo-v1"', '".echo"', '"echo-dev"']) {
    if (!mainBundle.includes(expected)) {
      throw new Error(
        `[smoke-local] dist-electron/main.cjs is missing Echo identity token: ${expected}`,
      );
    }
  }
  for (const forbidden of [
    '"com.t3tools.t3code"',
    '"t3code-v2"',
    "https://github.com/pingdotgg/t3code/releases",
  ]) {
    if (mainBundle.includes(forbidden)) {
      throw new Error(
        `[smoke-local] dist-electron/main.cjs still contains forbidden upstream token: ${forbidden}`,
      );
    }
  }
  console.log("[build-desktop] Local dist-electron/main.cjs Echo identity audit PASSED.");

  const electronDistDir = Path.join(
    BUILD_DIR,
    "apps",
    "desktop",
    "node_modules",
    "electron",
    "dist",
  );
  const electronBin =
    Process.platform === "win32"
      ? Path.join(electronDistDir, "electron.exe")
      : Process.platform === "darwin"
        ? Path.join(electronDistDir, "Electron.app", "Contents", "MacOS", "Electron")
        : Path.join(electronDistDir, "electron");
  const serverEntry = Path.join(BUILD_DIR, "apps", "server", "dist", "bin.mjs");
  await runElectronServerSmoke(electronBin, serverEntry, `local Electron (${Process.platform})`);
}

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

// Windows locks the dev server's executable while it is running. Keep local packaging
// output separate. CI can still supply its prebuilt monitor in the upstream location.
const PACKAGING_MONITOR_TARGET = "native/resource-monitor/target/packaging";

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

function isIsolatedBuildDirectory(directory: string): boolean {
  for (let path = Path.resolve(directory); ; path = Path.dirname(path)) {
    if (Fs.existsSync(Path.join(path, "node_modules"))) return false;
    if (Path.dirname(path) === path) return true;
  }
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

  if (!opts.skipOverlay) {
    console.log("[build-desktop] Ensuring Echo overlay is applied...");
    // The dependency graph can change even if node_modules already exists.
    execFileSync(Process.execPath, ["scripts/overlay.ts", "apply"], {
      cwd: REPO_ROOT,
      stdio: "inherit",
      env: { ...Process.env, ECHO_VERSION: opts.version },
    });
  }

  console.log("[build-desktop] Verifying Echo branding hygiene...");
  execFileSync(Process.execPath, ["scripts/check-branding.ts"], {
    cwd: REPO_ROOT,
    stdio: "inherit",
  });

  const upstreamScriptPath = Path.join(BUILD_DIR, "scripts", "build-desktop-artifact.ts");
  const echoScriptPath = Path.join(BUILD_DIR, "scripts", "build-echo-desktop-artifact.ts");
  const upstreamSource = Fs.readFileSync(upstreamScriptPath, "utf8");
  const packagedMonitor = buildPackagingMonitor(opts);
  const echoSource = generateEchoDesktopArtifactScript(upstreamSource, packagedMonitor);
  const env = packagedMonitor
    ? { ...Process.env, T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR: "true" }
    : Process.env;
  Fs.writeFileSync(echoScriptPath, echoSource, "utf8");

  const smokeDir =
    opts.keepUnpackedDir ??
    (opts.smoke ? Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-desktop-smoke-dir-")) : null);
  const cleanupSmokeDir = opts.keepUnpackedDir === null && smokeDir !== null;

  try {
    const commonArgs = [
      "exec",
      "--",
      "node",
      "scripts/build-echo-desktop-artifact.ts",
      "--platform",
      opts.platform,
      "--arch",
      opts.arch,
      "--build-version",
      opts.version,
      "--output-dir",
      opts.outputDir,
      ...(opts.target ? ["--target", opts.target] : []),
      ...(opts.signed ? ["--signed"] : []),
      ...(opts.skipBuild ? ["--skip-build"] : []),
      ...(opts.verbose ? ["--verbose"] : []),
    ];

    console.log(
      `[build-desktop] Building Echo ${opts.version} (${opts.platform}/${opts.arch}${opts.target ? `/${opts.target}` : ""}, signed=${opts.signed})...`,
    );
    execFileSync(vp, commonArgs, { cwd: BUILD_DIR, env, stdio: "inherit", windowsHide: true });
    if (
      opts.target !== "dir" &&
      Process.env.ECHO_DISABLE_UPDATE_PUBLISH !== "1" &&
      Process.env.ECHO_DISABLE_UPDATE_PUBLISH !== "true"
    ) {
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
    writeSha256Sums(opts.outputDir);

    if (smokeDir) {
      if (opts.target === "dir") {
        if (opts.smoke) {
          await runPackagedElectronSmoke(opts.outputDir, opts.platform);
        }
      } else {
        console.log(
          "[build-desktop] Producing unpacked dir target (--skip-build) for packaged verification...",
        );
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
            "--target",
            "dir",
            "--build-version",
            opts.version,
            "--output-dir",
            smokeDir,
            "--skip-build",
            ...(opts.verbose ? ["--verbose"] : []),
          ],
          { cwd: BUILD_DIR, env, stdio: "inherit", windowsHide: true },
        );
        if (opts.smoke) {
          await runPackagedElectronSmoke(smokeDir, opts.platform);
        }
      }
    }
  } finally {
    Fs.rmSync(echoScriptPath, { force: true });
    if (cleanupSmokeDir && smokeDir) {
      Fs.rmSync(smokeDir, { recursive: true, force: true });
    }
  }
}

if (import.meta.main) await main();
