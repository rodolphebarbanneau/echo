/** Source transformations for the pinned upstream desktop packager. */
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { BUILD_DIR, REPO_ROOT } from "../shared/paths.ts";

// Windows locks the dev server's executable while it is running. Keep local packaging
// output separate. CI can still supply its prebuilt monitor in the upstream location.
export const PACKAGING_MONITOR_TARGET = "native/resource-monitor/target/packaging";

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

function applyProductIdentity(src: string): string {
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
  return src;
}

function applyMacSigningAndProtocols(src: string): string {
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
  return src;
}

function applyLinuxMetadata(src: string): string {
  // Avoid shadowing the system echo command.
  src = replaceExactOrThrow(
    src,
    'executableName: "t3code",',
    'executableName: "echo-desktop",',
    "linux executableName",
  );
  src = replaceExactOrThrow(
    src,
    'synopsis: "Desktop GUI for coding agents",',
    'synopsis: "Coordinate your AI agents across projects and machines",',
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
  return src;
}

function applyPackageMetadata(src: string): string {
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
    '"Echo is an open-source workspace for coordinating AI agents across projects and machines. Set shared goals, review their work, and make decisions in one inbox."',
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
  return src;
}

function applyWindowsOptions(src: string): string {
  // Native Windows builds generate V8 server compile cache (~30 files inside resources/server-compile-cache),
  // whereas upstream cross-builds Windows on Linux without compile cache (~76 files <= 80).
  src = replaceExactOrThrow(
    src,
    "export const WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT = 80;",
    "export const WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT = 160;",
    "WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT",
  );

  // Unsigned Windows NSIS builds still verify SHA-512 against latest.yml in electron-updater,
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
  return src;
}

function isIsolatedBuildDirectory(directory: string): boolean {
  for (let path = Path.resolve(directory); ; path = Path.dirname(path)) {
    if (Fs.existsSync(Path.join(path, "node_modules"))) return false;
    if (Path.dirname(path) === path) return true;
  }
}

function isolateDependencyProbe(src: string): string {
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

/** Fail on missing or ambiguous upstream anchors before writing a generated packager. */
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

  src = applyProductIdentity(src);
  src = applyMacSigningAndProtocols(src);
  src = applyLinuxMetadata(src);
  src = applyPackageMetadata(src);
  src = applyWindowsOptions(src);
  return isolateDependencyProbe(src);
}
