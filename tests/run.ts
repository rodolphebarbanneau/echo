import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import * as Process from "node:process";
import { execFileSync } from "node:child_process";
import { ensureWebRoutes, resolveVpBinary, requireBuild } from "../scripts/shared/toolchain.ts";
import { offlineEnvironment } from "../scripts/offline/environment.ts";

import { REPO_ROOT, BUILD_DIR } from "../scripts/shared/paths.ts";

function runOfflineTests(args: string[], cwd: string, node = false) {
  const home = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-tests-"));
  try {
    const env = offlineEnvironment(home);
    const modules = Path.join(BUILD_DIR, "node_modules");
    // CI builds before running tests. Only pass the local build into the
    // desktop suite, never an executable inherited from the user's environment.
    const server = Path.join(BUILD_DIR, "apps/server/dist/bin.mjs");
    if (cwd === Path.join(BUILD_DIR, "apps/desktop") && Fs.existsSync(server)) {
      env.ECHO_DESKTOP_SMOKE_SERVER = server;
    }
    env.PATH = Path.join(modules, ".bin") + Path.delimiter + env.PATH;
    env.CI = "1";
    env.PLAYWRIGHT_BROWSERS_PATH =
      Process.env.PLAYWRIGHT_BROWSERS_PATH ??
      (Process.platform === "win32"
        ? Path.join(Process.env.LOCALAPPDATA!, "ms-playwright")
        : Path.join(
            Os.homedir(),
            Process.platform === "darwin" ? "Library/Caches" : ".cache",
            "ms-playwright",
          ));
    // Invoke the workspace CLI directly to avoid loading a user's Vite+ settings.
    const argv = node ? args : [Path.join(modules, "vite-plus", "bin", "vp"), ...args];
    execFileSync(Process.execPath, argv, { cwd, env, stdio: "inherit", windowsHide: true });
  } finally {
    Fs.rmSync(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
}

function runToolingTests() {
  // Only test files participate. Pre-install checks and operator-run scenarios have their own entry points.
  const files = Fs.globSync(["scripts/**/*.test.ts", "tests/**/*.test.ts"], {
    cwd: REPO_ROOT,
  }).sort();
  if (!files.length) throw new Error("No tooling tests found");
  runOfflineTests(["--test", "--test-concurrency=2", ...files], REPO_ROOT, true);
}

function main(): void {
  requireBuild();
  const cmd = Process.argv[2] ?? "all";
  if (cmd === "install-runtimes") {
    // Both the server's real browser tests and the desktop suite run offline.
    // Provision their pinned runtimes explicitly before network isolation.
    const options = { cwd: BUILD_DIR, stdio: "inherit", windowsHide: true } as const;
    execFileSync(Process.execPath, ["apps/desktop/scripts/ensure-electron-runtime.mjs"], options);
    execFileSync(
      Process.execPath,
      ["apps/web/node_modules/playwright/cli.js", "install", "chromium"],
      options,
    );
    return;
  }
  if (cmd === "tools") return runToolingTests();
  if (cmd === "native") {
    ensureWebRoutes(BUILD_DIR, resolveVpBinary());
    runOfflineTests(
      [
        "test",
        "run",
        "--project",
        "browser",
        "--browser.connectTimeout=180000",
        // Full-shell suites each boot a renderer and native state. Bound
        // concurrency independently of the host's logical CPU count.
        "--maxWorkers=2",
        "src/components/settings/ScheduledTasksSettings.browser.test.tsx",
        "src/components/settings/AddEnvironmentDialog.browser.test.tsx",
        "src/components/settings/EnvironmentsMap.browser.test.tsx",
        "src/echo/fleet/AddMachineDialog.browser.test.tsx",
        "src/echo/actions/ActionDecisionPanel.browser.test.tsx",
        "src/echo/actions/ReportDecision.browser.test.tsx",
        "src/echo/actions/IssueDraftPanel.browser.test.tsx",
        "src/echo/actions/TaskApprovalSource.browser.test.tsx",
        "src/echo/actions/ReportRestartDeepLink.browser.test.tsx",
        "src/echo/actions/RecoveryDecision.browser.test.tsx",
        "src/echo/goals/GoalLinks.browser.test.tsx",
        "src/echo/goals/GoalExperience.browser.test.tsx",
        "src/echo/goals/GoalLoopTimeline.browser.test.tsx",

        "src/echo/actions/SupervisedPaint.browser.test.tsx",
        "src/echo/actions/AssistanceSession.browser.test.tsx",
        "src/echo/actions/ActionDrafts.browser.test.tsx",
        "src/echo/actions/AskFirst.browser.test.tsx",
        "src/echo/orchestrator/AutomationControls.browser.test.tsx",
        "src/echo/orchestrator/ReportExtractionReview.browser.test.tsx",
        "src/echo/settings/RootBudgetsSection.browser.test.tsx",
        "src/echo/settings/ModelSetting.browser.test.tsx",
        "src/components/chat/EchoComposerOptions.browser.test.tsx",
        "src/components/chat/ComposerPendingUserInputPanel.browser.test.tsx",
        "src/components/ThreadNotificationCoordinator.badge.browser.test.ts",
        "src/browser/ServerBrowserSurface.browser.test.tsx",
        "src/components/preview/PreviewView.browser.test.tsx",
        "src/components/Sidebar.browser.test.tsx",
        "src/components/Sidebar.search.browser.test.tsx",
        "src/components/sidebar/SidebarDraftBlock.browser.test.tsx",
        "src/components/CommandPalette.browser.test.tsx",
        "src/components/CommandPalette.composition.browser.test.tsx",
        "src/shortcuts/chatRouteCommands.browser.test.ts",
      ],
      Path.join(BUILD_DIR, "apps", "web"),
    );
    return;
  }
  if (cmd === "hosts") {
    if (!Fs.existsSync(Path.join(BUILD_DIR, "apps/server/dist/bin.mjs"))) {
      throw new Error("Build the server before running the live host checks.");
    }
    runOfflineTests(["test", "run", "src/echo"], Path.join(BUILD_DIR, "apps/desktop"));
    return;
  }
  if (cmd === "all") {
    runToolingTests();
    // Each package launches its own pool. Leave CPU time for the server suite’s
    // deadline-sensitive sandbox processes even on high-core-count hosts.
    runOfflineTests(
      ["run", "--filter", "@echo/*", "--fail-if-no-match", "test", "--maxWorkers=3"],
      BUILD_DIR,
    );
    runOfflineTests(
      ["test", "run", "src/auth.test.ts"],
      Path.join(BUILD_DIR, "packages", "contracts"),
    );
    // Integration patches change native destinations, drag behavior and the row editor.
    runOfflineTests(
      ["test", "run", "src/threadRowLayout.test.ts"],
      Path.join(BUILD_DIR, "packages", "client-runtime"),
    );
    runOfflineTests(
      [
        "test",
        "run",
        "--project",
        "unit",
        "src/echo",
        "src/threadNotifications.test.ts",
        "src/components/ThreadNotificationCoordinator.logic.test.ts",
        "src/components/Sidebar.logic.test.ts",
        "src/components/Sidebar.drag.test.ts",
        "src/components/CommandPalette.logic.test.ts",
        "src/components/chat/folderDrop.test.ts",
        "src/connection/desktopLocal.test.ts",
        "src/wslPaths.test.ts",
        "src/shortcuts/chatRouteCommands.test.ts",
      ],
      Path.join(BUILD_DIR, "apps", "web"),
    );
    runOfflineTests(
      [
        "test",
        "run",
        "src/echo",
        "src/preview/ServerBrowser.test.ts",
        "src/preview/ServerBrowserStream.test.ts",
        "src/mcp/PreviewAutomationBroker.test.ts",
        "src/auth/EnvironmentAuth.test.ts",
        "src/mcp/OrchestratorMcpService.schedules.test.ts",
      ],
      Path.join(BUILD_DIR, "apps", "server"),
    );
    runOfflineTests(
      [
        "test",
        "run",
        "src/updates/EchoGitHubUpdates.test.ts",
        "src/app/DesktopApp.test.ts",
        "src/app/DesktopAppActivation.test.ts",
        "src/app/DesktopAppIdentity.test.ts",
        "src/app/DesktopUserData.test.ts",
        "src/ipc/methods/notificationBadge.test.ts",
        "src/ipc/methods/window.test.ts",
        "src/echo",
      ],
      Path.join(BUILD_DIR, "apps", "desktop"),
    );
    return;
  }
  if (cmd === "evals") {
    runOfflineTests(["evals/run-evals.ts"], REPO_ROOT, true);
    return;
  }
  throw new Error("Unknown test suite: " + cmd);
}
main();
