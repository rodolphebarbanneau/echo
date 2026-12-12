import * as Fs from "node:fs";
import * as Path from "node:path";
import * as Process from "node:process";
import { execFileSync } from "node:child_process";
import { ensureWebRoutes, resolveVpBinary } from "./overlay.ts";

const REPO_ROOT = Path.resolve(import.meta.dirname, "..");
const BUILD_DIR = Path.join(REPO_ROOT, ".build", "t3code");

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
    execFileSync(
      vp,
      [
        "test",
        "run",
        "--project",
        "browser",
        "--browser.connectTimeout=180000",
        "src/components/settings/ScheduledTasksSettings.browser.test.tsx",
        "src/echo/actions/ActionDecisionPanel.browser.test.tsx",
        "src/components/Sidebar.browser.test.tsx",
        "src/components/Sidebar.search.browser.test.tsx",
        "src/components/sidebar/SidebarDraftBlock.browser.test.tsx",
        "src/components/CommandPalette.browser.test.tsx",
        "src/components/CommandPalette.composition.browser.test.tsx",
        "src/shortcuts/chatRouteCommands.browser.test.ts",
      ],
      { cwd: Path.join(BUILD_DIR, "apps", "web"), stdio: "inherit" },
    );
    return;
  }
  if (cmd === "test") {
    execFileSync(
      Process.execPath,
      ["--test", "scripts/repository.test.mjs", "scripts/migrate-spaces.test.mjs"],
      {
        cwd: REPO_ROOT,
        stdio: "inherit",
      },
    );
    execFileSync(vp, ["run", "--filter", "@echo/*", "test"], {
      cwd: BUILD_DIR,
      stdio: "inherit",
    });
    // Integration patches change native destinations, drag behavior and the row editor.
    execFileSync(vp, ["test", "run", "src/threadRowLayout.test.ts"], {
      cwd: Path.join(BUILD_DIR, "packages", "client-runtime"),
      stdio: "inherit",
    });
    execFileSync(
      vp,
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
      {
        cwd: Path.join(BUILD_DIR, "apps", "web"),
        stdio: "inherit",
      },
    );
    execFileSync(
      vp,
      ["test", "run", "src/echo", "src/mcp/OrchestratorMcpService.schedules.test.ts"],
      {
        cwd: Path.join(BUILD_DIR, "apps", "server"),
        stdio: "inherit",
      },
    );
    execFileSync(vp, ["test", "run", "src/updates/EchoGitHubUpdates.test.ts", "src/echo"], {
      cwd: Path.join(BUILD_DIR, "apps", "desktop"),
      stdio: "inherit",
    });
    return;
  }
  if (cmd === "evals") {
    execFileSync(vp, ["test", "run", Path.join(REPO_ROOT, "evals")], {
      cwd: BUILD_DIR,
      stdio: "inherit",
    });
    return;
  }
  execFileSync(vp, ["run", ...args], {
    cwd: BUILD_DIR,
    stdio: "inherit",
  });
}

main();
