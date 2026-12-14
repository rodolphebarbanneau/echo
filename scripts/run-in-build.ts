import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import * as Process from "node:process";
import { execFileSync } from "node:child_process";
import { ensureWebRoutes, resolveVpBinary } from "./overlay.ts";
import { offlineEnvironment } from "./offline-environment.ts";

const REPO_ROOT = Path.resolve(import.meta.dirname, "..");
const BUILD_DIR = Path.join(REPO_ROOT, ".build", "t3code");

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

function main(): void {
  const args = Process.argv.slice(2);
  if (!Fs.existsSync(BUILD_DIR)) {
    throw new Error(`Build tree missing at ${BUILD_DIR}. Run: npm run overlay:apply`);
  }
  const vp = resolveVpBinary();
  const cmd = args[0];
  if (cmd === "tc") {
    ensureWebRoutes(BUILD_DIR, vp);
    execFileSync(vp, ["run", "--filter", "@echo/*", "typecheck"], {
      cwd: BUILD_DIR,
      stdio: "inherit",
    });
    // The injected server modules run without browser globals. Typecheck them with
    // Node's Web Crypto types, separately from the browser scenarios.
    for (const config of ["tsconfig.json", "tsconfig.fixture.json"]) {
      execFileSync(
        vp,
        [
          "exec",
          "--",
          "effect-tsgo",
          "tsrs",
          "--noEmit",
          "-p",
          Path.join(REPO_ROOT, "scripts", config),
        ],
        {
          cwd: BUILD_DIR,
          stdio: "inherit",
        },
      );
    }
    // T3 Code 0.1.16 removed the application-level typecheck scripts.
    for (const app of ["server", "desktop", "web"]) {
      execFileSync(vp, ["exec", "--", "effect-tsgo", "tsrs", "--noEmit"], {
        cwd: Path.join(BUILD_DIR, "apps", app),
        stdio: "inherit",
      });
    }
    return;
  }
  if (cmd === "test:native") {
    ensureWebRoutes(BUILD_DIR, vp);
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
  if (cmd === "test:hosts") {
    if (!Fs.existsSync(Path.join(BUILD_DIR, "apps/server/dist/bin.mjs"))) {
      throw new Error("Build the server before running the live host checks.");
    }
    runOfflineTests(["test", "run", "src/echo"], Path.join(BUILD_DIR, "apps/desktop"));
    return;
  }
  if (cmd === "test") {
    runOfflineTests(
      [
        "--test",
        "scripts/fixture-provider.test.ts",
        "scripts/worker-recovery.test.ts",
        "scripts/repository.test.ts",
        "scripts/performance/diagnostics.test.ts",
        "scripts/provision-workspace.test.ts",
        "scripts/migrate-spaces.test.ts",
        "scripts/scenarios/visual/visual-regression.test.ts",
        "scripts/demo/story-script.test.ts",
        "scripts/demo/story-rollout.integration.test.ts",
      ],
      REPO_ROOT,
      true,
    );
    runOfflineTests(["run", "--filter", "@echo/*", "test"], BUILD_DIR);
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
        "src/components/Sidebar.logic.test.ts",
        "src/components/Sidebar.drag.test.ts",
        "src/components/CommandPalette.logic.test.ts",
        "src/shortcuts/chatRouteCommands.test.ts",
      ],
      Path.join(BUILD_DIR, "apps", "web"),
    );
    runOfflineTests(
      [
        "test",
        "run",
        "src/echo",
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
  execFileSync(vp, ["run", ...args], {
    cwd: BUILD_DIR,
    stdio: "inherit",
  });
}

main();
