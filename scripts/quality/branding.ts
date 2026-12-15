import * as Fs from "node:fs";
import * as Path from "node:path";
import * as Process from "node:process";
import * as Url from "node:url";

import { REPO_ROOT, BUILD_DIR } from "../shared/paths.ts";

interface BrandingCheck {
  readonly file: string;
  readonly mustContain: ReadonlyArray<string>;
  readonly mustNotContain: ReadonlyArray<string>;
}

const CHECKS: ReadonlyArray<BrandingCheck> = [
  {
    file: "src/components/settings/NotificationSettings.tsx",
    mustContain: ["new Actions", "while Echo is open"],
    mustNotContain: ["T3 Code"],
  },
  {
    file: "src/components/settings/SettingsPanels.tsx",
    mustContain: ["Show a banner for new Actions", "tools used by Echo"],
    mustNotContain: ["product usage data T3 Code collects"],
  },
  ...[
    "src/desktopAppActivation.ts",
    "src/hooks/useOpenLocalWorkspace.ts",
    "src/shortcuts/chatRouteCommands.ts",
    "src/components/sidebar/SidebarFolderDrop.tsx",
    "src/components/promptLinks/HostedPromptLinkLanding.tsx",
    "src/components/preview/PreviewPanel.tsx",
    "src/components/preview/PreviewView.tsx",
    "src/components/RightPanelTabs.tsx",
    "src/components/chat/McpSignInCard.tsx",
    "src/components/settings/BrowserImportWizard.tsx",
  ].map((file) => ({ file, mustContain: ["Echo"], mustNotContain: ["T3 Code"] })),
  {
    file: "src/components/settings/CodexSetupSection.tsx",
    mustContain: ["return to Echo"],
    mustNotContain: ["return to T3 Code"],
  },
  {
    file: "src/components/promptLinks/NewThreadLinkView.tsx",
    mustContain: ["Echo could not open a new thread"],
    mustNotContain: ["T3 Code could not open a new thread"],
  },
  {
    file: "index.html",
    mustContain: ["<title>Echo</title>", "echo-tab-icon.svg", "echo-app-icon.svg"],
    mustNotContain: ["<title>T3 Code</title>", 'alt="T3 Code"', "T3 Code splash screen"],
  },
  {
    file: "vite.config.ts",
    mustContain: ["process.env.ECHO_DESKTOP_UPDATE_REPOSITORY"],
    mustNotContain: ["process.env.T3CODE_DESKTOP_UPDATE_REPOSITORY"],
  },
  {
    file: "public/manifest.webmanifest",
    mustContain: ['"name": "Echo"', '"short_name": "Echo"'],
    mustNotContain: ['"name": "T3 Code"', '"short_name": "T3 Code"'],
  },
  {
    file: "src/branding.ts",
    mustContain: [
      '?? "Echo"',
      "ECHO_TRADEMARK_NOTICE",
      "export const ECHO_VERSION = pkg.echoVersion",
      "export const APP_VERSION = import.meta.env.APP_VERSION || pkg.version",
      "unofficial open-source project",
      "T3 Code source code (MIT)",
      "T3 Tools, Inc.",
    ],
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
    file: "src/components/GitHubStarPrompt.tsx",
    mustContain: [
      'const REPOSITORY = "rodolphebarbanneau/echo";',
      "Enjoying Echo?",
      "It really helps Echo grow.",
      'const SENT_KEY = "t3code:github-star-prompt:sent";',
      'const DISMISSED_KEY = "t3code:github-star-prompt:dismissed";',
      "githubStarPromptDismissed",
    ],
    mustNotContain: ["pingdotgg/t3code", "Enjoying T3 Code?", "It really helps T3 Code grow."],
  },
  {
    file: "src/lib/bootError.ts",
    mustContain: [
      'textContent: "gh issue list --repo rodolphebarbanneau/echo"',
      'const DOWNLOAD_URL = "https://github.com/rodolphebarbanneau/echo/releases";',
      'const ISSUE_URL = "https://github.com/rodolphebarbanneau/echo/issues/new";',
      "const version = pkg.echoVersion;",
      "Echo failed to start",
      "Download and reinstall Echo",
      "Check open Echo issues with the GitHub CLI",
    ],
    mustNotContain: [
      "https://t3.codes/download",
      "pingdotgg/t3code",
      "T3 Code failed to start",
      "bug_report.yml",
      "Download and reinstall T3 Code",
      "Run this on the computer that runs T3 Code.",
      "void resolveTriageCommand(bridge)",
    ],
  },
  {
    file: "src/components/sidebar/updateEverythingRun.tsx",
    mustContain: [
      "getUpdateEverythingToastView(result, ECHO_VERSION)",
      "Echo is still on ${{ current: ECHO_VERSION }}.",
      "t3code:update-everything-result:v1",
    ],
    mustNotContain: ["T3 Code is still on "],
  },
  {
    file: "src/components/sidebar/UpdateEverythingDialog.tsx",
    mustContain: ["Echo <span", '<span role="columnheader">Echo</span>'],
    mustNotContain: ["T3 Code <span", '<span role="columnheader">T3 Code</span>'],
  },
  {
    file: "src/components/settings/UpdateTrackSwitchDialog.tsx",
    mustContain: ["If Echo does not reopen after it restarts, open it again."],
    mustNotContain: ["If T3 Code does not reopen"],
  },
  {
    file: "src/components/ServerUpdateAction.tsx",
    mustContain: [
      "Update the desktop apps on",
      "Update the desktop app that runs",
      "Reconnected on t3@",
    ],
    mustNotContain: ["T3 Code desktop app"],
  },
  {
    file: "src/components/sidebar/SidebarHostPressureWarning.tsx",
    mustContain: ["where Echo keeps its data and worktrees."],
    mustNotContain: ["where T3 Code keeps its data and worktrees"],
  },
  {
    file: "src/components/settings/ChatGptWelcomeCoordinator.tsx",
    mustContain: ["Eligible usage in Echo uses your ChatGPT plan."],
    mustNotContain: ["Eligible usage in T3 Code"],
  },
  {
    file: "src/components/promptLinks/linkedPrompt.ts",
    mustContain: ["Echo removed ${{ count: prompt.hiddenCharacters }} hidden character"],
    mustNotContain: ["T3 Code removed "],
  },
  {
    file: "src/components/CommandPalette.tsx",
    mustContain: ["An agent investigates an Echo problem and helps file an issue"],
    mustNotContain: ["An agent investigates a T3 Code problem"],
  },
  {
    file: "src/hooks/useStartTriage.ts",
    mustContain: ["Echo could not open a new thread."],
    mustNotContain: ["T3 Code could not open a new thread."],
  },
  {
    file: "src/components/chat/TriageDraftHero.tsx",
    mustContain: ["The agent reads Echo's logs and source here"],
    mustNotContain: ["The agent reads T3 Code's logs and source"],
  },
  {
    file: "src/components/InstallT3Commands.tsx",
    // Keep stock `t3` worker CLI installation commands compatible with upstream releases.
    mustContain: ["https://t3.codes/install.sh", "https://t3.codes/install.ps1"],
    mustNotContain: [],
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

const DESKTOP_CHECKS: ReadonlyArray<BrandingCheck> = [
  {
    file: "src/app/DesktopAppActivationBroker.ts",
    mustContain: ["Echo is shutting down.", "The Echo window closed"],
    mustNotContain: ["T3 Code"],
  },
  {
    file: "package.json",
    mustContain: ['"productName": "Echo"'],
    mustNotContain: ['"productName": "T3 Code'],
  },
  {
    file: "src/app/DesktopApp.ts",
    mustContain: ['m(msg("Echo failed to start"))'],
    mustNotContain: ['m(msg("T3 Code failed to start"))'],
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
    file: "src/updates/DesktopUpdates.ts",
    mustContain: ['"Your administrator manages Echo updates."'],
    mustNotContain: ['"Your administrator manages T3 Code updates."'],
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
    file: "src/window/DesktopFrontendPages.ts",
    mustContain: [
      'export const GUIDE = "https://t3.codes/docs/custom-frontends";',
      'export const TERMS = "https://github.com/rodolphebarbanneau/echo/blob/main/LICENSE";',
      "Echo will load this frontend at startup.",
      "Echo is provided as-is under its open-source license.",
    ],
    mustNotContain: [
      "https://t3.codes/terms-of-service",
      "T3 Code will load this frontend",
      "T3 Tools’ liability",
      "T3 Tools' liability",
    ],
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

const SERVER_CHECKS: ReadonlyArray<BrandingCheck> = [
  {
    file: "src/environment/ServerEnvironment.ts",
    mustContain: ["agentFeedback: false,"],
    mustNotContain: ["agentFeedback: true,"],
  },
  {
    file: "src/triage/TriageService.ts",
    mustContain: ['const T3CODE_REPOSITORY_URL = "https://github.com/rodolphebarbanneau/echo";'],
    mustNotContain: ["pingdotgg/t3code"],
  },
  {
    file: "src/triage/triagePrompt.ts",
    // The pinned module also exports a reference playbook. Only the seed is sent to the agent.
    mustContain: [
      'import { ECHO_TRIAGE_PLAYBOOK } from "../echo/integration/echoTriage.ts";',
      "An Echo user started this session",
      "${ECHO_TRIAGE_PLAYBOOK}",
      "# Echo triage context",
      'generatedBy: "the Echo app"',
      "## This session runs inside Echo",
      "inside the Echo server",
      "- Repo: https://github.com/rodolphebarbanneau/echo",
    ],
    mustNotContain: ["${TRIAGE_PLAYBOOK}", "- Repo: https://github.com/pingdotgg/t3code"],
  },
  {
    file: "src/echo/integration/echoTriage.ts",
    mustContain: [
      "export const ECHO_TRIAGE_PLAYBOOK = `# Echo triage playbook",
      "https://github.com/rodolphebarbanneau/echo/issues/new",
    ],
    mustNotContain: ["T3 Code", "pingdotgg/t3code", "via-triage", ".github/triage/PLAYBOOK.md"],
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

export const BRANDING_CHECKED_FILES: ReadonlyArray<string> = [
  ...CHECKS.map((check) => `apps/web/${check.file}`),
  ...RASTER_BRANDING_ASSETS.map((asset) => `apps/web/public/${asset}`),
  ...DESKTOP_CHECKS.map((check) => `apps/desktop/${check.file}`),
  ...DESKTOP_BINARY_ASSETS.map((asset) => asset.target),
  ...SERVER_CHECKS.map((check) => `apps/server/${check.file}`),
  "apps/server/src/httpCors.ts",
  "apps/server/src/server.ts",
  "packages/shared/src/providerAuthReturnUrl.ts",
  "packages/contracts/src/t3ProjectFile.ts",
];

function runCheckGroup(
  baseDir: string,
  labelPrefix: string,
  checks: ReadonlyArray<BrandingCheck>,
  failures: Array<string>,
): void {
  for (const check of checks) {
    const label = labelPrefix ? `${labelPrefix}/${check.file}` : check.file;
    const fullPath = Path.join(baseDir, check.file);
    if (!Fs.existsSync(fullPath)) {
      failures.push(`Missing file: ${label}`);
      continue;
    }
    const content = Fs.readFileSync(fullPath, "utf8");
    for (const expected of check.mustContain) {
      if (!content.includes(expected)) {
        failures.push(`${label} is missing expected Echo branding: ${expected}`);
      }
    }
    for (const forbidden of check.mustNotContain) {
      if (content.includes(forbidden)) {
        failures.push(`${label} still contains upstream T3 Code branding: ${forbidden}`);
      }
    }
  }
}

export function verifyBranding(options?: {
  readonly buildDir?: string;
  readonly brandingDir?: string;
}): Array<string> {
  const buildDir = options?.buildDir ?? BUILD_DIR;
  const brandingDir = options?.brandingDir ?? Path.join(REPO_ROOT, "overlay", "branding");
  const webDir = Path.join(buildDir, "apps", "web");
  const desktopDir = Path.join(buildDir, "apps", "desktop");
  const serverDir = Path.join(buildDir, "apps", "server");
  const failures: Array<string> = [];

  runCheckGroup(webDir, "", CHECKS, failures);

  for (const asset of RASTER_BRANDING_ASSETS) {
    const expectedPath = Path.join(brandingDir, asset);
    const deployedPath = Path.join(webDir, "public", asset);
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

  runCheckGroup(desktopDir, "apps/desktop", DESKTOP_CHECKS, failures);

  for (const asset of DESKTOP_BINARY_ASSETS) {
    const expectedPath = Path.join(brandingDir, asset.source);
    const deployedPath = Path.join(buildDir, asset.target);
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

  runCheckGroup(serverDir, "apps/server", SERVER_CHECKS, failures);

  const serverCorsPath = Path.join(serverDir, "src", "httpCors.ts");
  if (!Fs.existsSync(serverCorsPath)) {
    failures.push("Missing server CORS file: apps/server/src/httpCors.ts");
  } else {
    const corsText = Fs.readFileSync(serverCorsPath, "utf8");
    for (const expected of [
      '"echo://app"',
      '"echo-dev://app"',
      '"t3code://app"',
      '"t3code-dev://app"',
    ]) {
      if (!corsText.includes(expected)) {
        failures.push(`apps/server/src/httpCors.ts is missing desktop origin: ${expected}`);
      }
    }
  }

  const returnUrlPath = Path.join(
    buildDir,
    "packages",
    "shared",
    "src",
    "providerAuthReturnUrl.ts",
  );
  if (!Fs.existsSync(returnUrlPath)) {
    failures.push("Missing shared file: packages/shared/src/providerAuthReturnUrl.ts");
  } else {
    const returnUrlText = Fs.readFileSync(returnUrlPath, "utf8");
    for (const expected of ['"echo:"', '"echo-dev:"', '"t3code:"', '"t3code-dev:"']) {
      if (!returnUrlText.includes(expected)) {
        failures.push(
          `packages/shared/src/providerAuthReturnUrl.ts is missing desktop scheme: ${expected}`,
        );
      }
    }
  }

  const projectSchemaPath = Path.join(buildDir, "packages", "contracts", "src", "t3ProjectFile.ts");
  if (!Fs.existsSync(projectSchemaPath)) {
    failures.push("Missing contracts file: packages/contracts/src/t3ProjectFile.ts");
  } else {
    const schemaText = Fs.readFileSync(projectSchemaPath, "utf8");
    if (!schemaText.includes("https://t3.codes/schema/t3.json")) {
      failures.push(
        "packages/contracts/src/t3ProjectFile.ts is missing T3 project schema compatibility URL",
      );
    }
  }

  // The product's About page promises that hosted product telemetry is disabled.
  const serverPath = Path.join(serverDir, "src", "server.ts");
  if (!Fs.existsSync(serverPath)) {
    failures.push("Missing server entrypoint: apps/server/src/server.ts");
  } else {
    const server = Fs.readFileSync(serverPath, "utf8");
    if (
      /AnalyticsService\.layer\b/u.test(server) ||
      !server.includes("Layer.succeed(AnalyticsService.AnalyticsService")
    ) {
      failures.push("Expected the local no-op analytics layer on the Echo server.");
    }
  }

  const distIndexPath = Path.join(webDir, "dist", "index.html");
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

  return failures;
}

function main(): void {
  const failures = verifyBranding();
  if (failures.length > 0) {
    console.error("[check-branding] FAILED:");
    for (const failure of failures) console.error(`  - ${failure}`);
    Process.exit(1);
  }
  console.log("[check-branding] PASSED: All Echo branding replacements verified.");
}

if (Process.argv[1] && Path.resolve(Process.argv[1]) === Url.fileURLToPath(import.meta.url)) {
  main();
}
