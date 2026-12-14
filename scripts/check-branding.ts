import * as Fs from "node:fs";
import * as Path from "node:path";
import * as Process from "node:process";

const REPO_ROOT = Path.resolve(import.meta.dirname, "..");
const BUILD_DIR = Path.join(REPO_ROOT, ".build", "t3code");
const WEB_DIR = Path.join(BUILD_DIR, "apps", "web");
const DESKTOP_DIR = Path.join(BUILD_DIR, "apps", "desktop");
const BRANDING_DIR = Path.join(REPO_ROOT, "overlay", "branding");

const CHECKS: ReadonlyArray<{
  readonly file: string;
  readonly mustContain: ReadonlyArray<string>;
  readonly mustNotContain: ReadonlyArray<string>;
}> = [
  {
    file: "index.html",
    mustContain: ["<title>Echo</title>", "echo-tab-icon.svg", "echo-app-icon.svg"],
    mustNotContain: ["<title>T3 Code</title>", 'alt="T3 Code"', "T3 Code splash screen"],
  },
  {
    file: "public/manifest.webmanifest",
    mustContain: ['"name": "Echo"', '"short_name": "Echo"'],
    mustNotContain: ['"name": "T3 Code"', '"short_name": "T3 Code"'],
  },
  {
    file: "src/branding.ts",
    mustContain: ['?? "Echo"', "ECHO_TRADEMARK_NOTICE", "unofficial open-source project"],
    mustNotContain: ['?? "T3 Code"', "https://t3.codes/download"],
  },
  {
    file: "src/components/T3Wordmark.tsx",
    mustContain: ['aria-label="Echo"', 'viewBox="17 17 86 86"'],
    mustNotContain: ['viewBox="15.5309 37 94.3941 56.96"'],
  },
  {
    file: "src/components/T3AppIcon.tsx",
    mustContain: ["/echo-app-icon.svg"],
    mustNotContain: ["t3-black-web-apple-touch-180.png"],
  },
  {
    file: "src/components/desktopUpdate.logic.ts",
    mustContain: [
      'DEFAULT_DESKTOP_RELEASE_REPOSITORY = "rodolphebarbanneau/echo"',
      "restart Echo?",
    ],
    mustNotContain: ["pingdotgg/t3code", "T3 Code"],
  },
  {
    file: "src/components/ui/standalone-page.tsx",
    mustContain: ['aria-label="Echo"', ">Echo<"],
    mustNotContain: ['aria-label="T3 Code"', ">Code<"],
  },
  {
    file: "src/components/sidebar/SidebarChrome.tsx",
    mustContain: ["aria-label={gt`Echo`}", '{"Echo"}'],
    mustNotContain: ["T3 Code home", '{"Code"}'],
  },
  {
    file: "src/routes/_chat.settings.about.tsx",
    mustContain: ["ECHO_TRADEMARK_NOTICE", "/settings/open-source-licenses"],
    mustNotContain: ["AboutSettingsPanel", "T3 Connect", "pseudonymous product usage data"],
  },
  {
    file: "src/routes/connect.tsx",
    mustContain: ["Echo", "/settings/connections"],
    mustNotContain: ["ConnectCliAuthorizeSurface", "connectCliAuthRoutesEnabled"],
  },
  {
    file: "src/routes/connect-agent.tsx",
    mustContain: ["Echo", "/settings/connections"],
    mustNotContain: ["ConnectAgentSurface"],
  },
  {
    file: "src/routes/welcome.tsx",
    // The native provider and project steps remain available by explicit
    // navigation. Only Echo's workspace picker owns the first-run screen.
    mustContain: ["return <WorkspaceWelcome", 'to: "/echo"', "Continue without an agent"],
    mustNotContain: ['<Navigate to="/echo"', "Welcome to T3 Code"],
  },
  {
    file: "src/echo/workspaces/WorkspaceWelcome.tsx",
    mustContain: [
      "Welcome to Echo",
      "/echo-app-icon.svg",
      "Create a workspace",
      "Connect to a workspace",
    ],
    mustNotContain: ["Welcome to T3 Code", "t3-black-web-apple-touch-180.png"],
  },
];

const DESKTOP_CHECKS: ReadonlyArray<{
  readonly file: string;
  readonly mustContain: ReadonlyArray<string>;
  readonly mustNotContain: ReadonlyArray<string>;
}> = [
  {
    file: "package.json",
    mustContain: ['"productName": "Echo"'],
    mustNotContain: ['"productName": "T3 Code'],
  },
  {
    file: "src/app/DesktopStatePaths.ts",
    mustContain: ['".echo"'],
    mustNotContain: ['".t3"'],
  },
  {
    file: "src/app/DesktopUserData.ts",
    mustContain: ['"echo-v1"', '"echo-dev"'],
    mustNotContain: ['"t3code-v2"', '"t3code-dev"', "T3 Code (Alpha)"],
  },
  {
    file: "src/app/DesktopEnvironment.ts",
    mustContain: ['APP_BASE_NAME = "Echo"', '"com.echo.desktop"', '"com.echo.desktop.dev"'],
    mustNotContain: ['APP_BASE_NAME = "T3 Code"', '"com.t3tools.t3code"'],
  },
  {
    file: "src/app/DesktopEarlyElectronStartup.ts",
    mustContain: ['"com.echo.Desktop.desktop"', '"com.echo.Desktop.Development.desktop"'],
    mustNotContain: ['"com.t3tools.T3Code.desktop"'],
  },
  {
    file: "src/app/DesktopStartupRecovery.ts",
    mustContain: ["https://github.com/rodolphebarbanneau/echo/releases", "Echo could not start"],
    mustNotContain: ["pingdotgg/t3code", "T3 Code could not start"],
  },
  {
    file: "src/compileCache.ts",
    mustContain: ['NodePath.join(cacheRoot, "echo", "compile-cache")'],
    mustNotContain: ['NodePath.join(cacheRoot, "t3code", "compile-cache")'],
  },
  {
    file: "src/electron/ElectronProtocol.ts",
    mustContain: ['DESKTOP_PRODUCTION_SCHEME = "echo"', 'DESKTOP_DEVELOPMENT_SCHEME = "echo-dev"'],
    mustNotContain: [
      'DESKTOP_PRODUCTION_SCHEME = "t3code"',
      'DESKTOP_DEVELOPMENT_SCHEME = "t3code-dev"',
    ],
  },
  {
    file: "src/updates/DesktopUpdatePolicy.ts",
    mustContain: ["Echo cannot use the managed policy"],
    mustNotContain: ["T3 Code cannot use the managed policy"],
  },
  {
    file: "src/updates/EchoGitHubUpdates.ts",
    mustContain: ['ECHO_GITHUB_REPOSITORY = "rodolphebarbanneau/echo"'],
    mustNotContain: ["pingdotgg/t3code"],
  },
  {
    file: "src/main.ts",
    mustContain: ["EchoGitHubUpdates.decorate(DesktopUpdates.layer"],
    mustNotContain: [],
  },
  {
    file: "src/window/DesktopApplicationMenu.ts",
    mustContain: ["A new version of Echo is available.", "Echo will restart to install it."],
    mustNotContain: ["A new version of T3 Code", "T3 Code will restart"],
  },
  {
    file: "resources/installer.nsh",
    mustContain: ["ECHO_INSTALL_DIR", "'Echo'"],
    mustNotContain: ["T3CODE_INSTALL_DIR", "'T3 Code"],
  },
  {
    file: "resources/linux/com.echo.desktop.metainfo.xml",
    mustContain: [
      "<id>com.echo.desktop</id>",
      "<binary>echo-desktop</binary>",
      "rodolphebarbanneau/echo",
    ],
    mustNotContain: ["com.t3tools.t3code", "pingdotgg/t3code"],
  },
  {
    file: "resources/dmg/dmg-background-latest.svg",
    mustContain: ["Drag Echo into Applications."],
    mustNotContain: ["Drag T3 Code"],
  },
  {
    file: "resources/dmg/dmg-background-nightly.svg",
    mustContain: ["Drag Echo into Applications."],
    mustNotContain: ["Drag T3 Code"],
  },
];

const DESKTOP_BINARY_ASSETS: ReadonlyArray<{
  readonly source: string;
  readonly target: string;
}> = [
  { source: "desktop-macos-1024.png", target: "assets/prod/black-macos-1024.png" },
  { source: "desktop-universal-1024.png", target: "assets/prod/black-universal-1024.png" },
  { source: "desktop-windows.ico", target: "assets/prod/t3-black-windows.ico" },
  { source: "desktop-macos-1024.png", target: "assets/dev/blueprint-macos-1024.png" },
  { source: "desktop-universal-1024.png", target: "assets/dev/blueprint-universal-1024.png" },
  { source: "desktop-windows.ico", target: "assets/dev/blueprint-windows.ico" },
  { source: "desktop-macos-1024.png", target: "assets/nightly/nightly-macos-1024.png" },
  { source: "desktop-universal-1024.png", target: "assets/nightly/nightly-universal-1024.png" },
  { source: "desktop-windows.ico", target: "assets/nightly/nightly-windows.ico" },
];

const RASTER_BRANDING_ASSETS: ReadonlyArray<string> = [
  "favicon.ico",
  "favicon-16x16.png",
  "favicon-32x32.png",
  "apple-touch-icon.png",
  "icon-192x192.png",
  "icon-512x512.png",
];

function main(): void {
  const failures: Array<string> = [];

  for (const check of CHECKS) {
    const fullPath = Path.join(WEB_DIR, check.file);
    if (!Fs.existsSync(fullPath)) {
      failures.push(`Missing file: ${check.file}`);
      continue;
    }
    const content = Fs.readFileSync(fullPath, "utf8");
    for (const expected of check.mustContain) {
      if (!content.includes(expected)) {
        failures.push(`${check.file} is missing expected Echo branding: ${expected}`);
      }
    }
    for (const forbidden of check.mustNotContain) {
      if (content.includes(forbidden)) {
        failures.push(`${check.file} still contains upstream T3 Code branding: ${forbidden}`);
      }
    }
  }

  for (const asset of RASTER_BRANDING_ASSETS) {
    const expectedPath = Path.join(BRANDING_DIR, asset);
    const deployedPath = Path.join(WEB_DIR, "public", asset);
    if (!Fs.existsSync(expectedPath)) {
      failures.push(`Missing source branding asset: overlay/branding/${asset}`);
      continue;
    }
    if (!Fs.existsSync(deployedPath)) {
      failures.push(`Missing deployed branding asset: public/${asset}`);
      continue;
    }
    const expectedBytes = Fs.readFileSync(expectedPath);
    const deployedBytes = Fs.readFileSync(deployedPath);
    if (!expectedBytes.equals(deployedBytes)) {
      failures.push(`public/${asset} does not match overlay/branding/${asset}`);
    }
  }

  for (const check of DESKTOP_CHECKS) {
    const fullPath = Path.join(DESKTOP_DIR, check.file);
    if (!Fs.existsSync(fullPath)) {
      failures.push(`Missing desktop file: apps/desktop/${check.file}`);
      continue;
    }
    const content = Fs.readFileSync(fullPath, "utf8");
    for (const expected of check.mustContain) {
      if (!content.includes(expected)) {
        failures.push(`apps/desktop/${check.file} is missing expected Echo branding: ${expected}`);
      }
    }
    for (const forbidden of check.mustNotContain) {
      if (content.includes(forbidden)) {
        failures.push(
          `apps/desktop/${check.file} still contains upstream T3 Code branding: ${forbidden}`,
        );
      }
    }
  }

  for (const asset of DESKTOP_BINARY_ASSETS) {
    const expectedPath = Path.join(BRANDING_DIR, asset.source);
    const deployedPath = Path.join(BUILD_DIR, asset.target);
    if (!Fs.existsSync(expectedPath)) {
      failures.push(`Missing source desktop icon asset: overlay/branding/${asset.source}`);
      continue;
    }
    if (!Fs.existsSync(deployedPath)) {
      failures.push(`Missing deployed desktop icon asset: ${asset.target}`);
      continue;
    }
    if (!Fs.readFileSync(expectedPath).equals(Fs.readFileSync(deployedPath))) {
      failures.push(`${asset.target} does not match overlay/branding/${asset.source}`);
    }
  }

  const serverCorsPath = Path.join(BUILD_DIR, "apps", "server", "src", "httpCors.ts");
  if (!Fs.existsSync(serverCorsPath)) {
    failures.push("Missing server CORS file: apps/server/src/httpCors.ts");
  } else {
    const corsText = Fs.readFileSync(serverCorsPath, "utf8");
    for (const expected of ['"echo://app"', '"echo-dev://app"']) {
      if (!corsText.includes(expected)) {
        failures.push(`apps/server/src/httpCors.ts is missing desktop origin: ${expected}`);
      }
    }
  }

  const returnUrlPath = Path.join(
    BUILD_DIR,
    "packages",
    "shared",
    "src",
    "providerAuthReturnUrl.ts",
  );
  if (!Fs.existsSync(returnUrlPath)) {
    failures.push("Missing shared file: packages/shared/src/providerAuthReturnUrl.ts");
  } else {
    const returnUrlText = Fs.readFileSync(returnUrlPath, "utf8");
    for (const expected of ['"echo:"', '"echo-dev:"']) {
      if (!returnUrlText.includes(expected)) {
        failures.push(
          `packages/shared/src/providerAuthReturnUrl.ts is missing desktop scheme: ${expected}`,
        );
      }
    }
  }

  // The product's About page promises that hosted product telemetry is disabled.
  const server = Fs.readFileSync(Path.join(BUILD_DIR, "apps/server/src/server.ts"), "utf8");
  if (
    /AnalyticsService\.layer\b/u.test(server) ||
    !server.includes("Layer.succeed(AnalyticsService.AnalyticsService")
  ) {
    failures.push("Expected the local no-op analytics layer on the Echo server.");
  }
  const distIndexPath = Path.join(WEB_DIR, "dist", "index.html");
  if (Fs.existsSync(distIndexPath)) {
    const distHtml = Fs.readFileSync(distIndexPath, "utf8");
    for (const expected of ["Echo", "echo-tab-icon.svg", "echo-app-icon.svg"]) {
      if (!distHtml.includes(expected)) {
        failures.push(`dist/index.html is missing expected Echo branding: ${expected}`);
      }
    }
    for (const forbidden of [
      "<title>T3 Code",
      'alt="T3 Code"',
      "T3 Code splash screen",
      "t3-black-web-apple-touch",
    ]) {
      if (distHtml.includes(forbidden)) {
        failures.push(`dist/index.html still contains upstream T3 Code branding: ${forbidden}`);
      }
    }
  }

  if (failures.length > 0) {
    console.error("[check-branding] FAILED:");
    for (const failure of failures) console.error(`  - ${failure}`);
    Process.exit(1);
  }
  console.log("[check-branding] PASSED: All Echo branding replacements verified.");
}

main();
