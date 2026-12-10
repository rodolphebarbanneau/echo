import * as Fs from "node:fs";
import * as Path from "node:path";
import * as Process from "node:process";
import { execFileSync } from "node:child_process";
import { resolveVpBinary } from "./overlay.ts";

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
    const routeTreePath = Path.join(BUILD_DIR, "apps", "web", "src", "routeTree.gen.ts");
    const hasEchoRoutes =
      Fs.existsSync(routeTreePath) && Fs.readFileSync(routeTreePath, "utf8").includes("/echo");
    if (!hasEchoRoutes) {
      console.log("[run-in-build] Generating TanStack route tree via @t3tools/web build...");
      execFileSync(vp, ["run", "--filter", "@t3tools/web", "build"], {
        cwd: BUILD_DIR,
        stdio: "inherit",
      });
    }
    execFileSync(
      vp,
      ["run", "--filter", "@echo/*", "--filter", "t3", "--filter", "@t3tools/desktop", "typecheck"],
      {
        cwd: BUILD_DIR,
        stdio: "inherit",
      },
    );
    execFileSync(vp, ["exec", "--", "effect-tsgo", "tsrs", "--noEmit"], {
      cwd: Path.join(BUILD_DIR, "apps", "web"),
      stdio: "inherit",
    });
    return;
  }
  if (cmd === "test") {
    execFileSync(vp, ["run", "--filter", "@echo/*", "test"], {
      cwd: BUILD_DIR,
      stdio: "inherit",
    });
    execFileSync(vp, ["test", "run", "--project", "unit", "--passWithNoTests", "src/echo"], {
      cwd: Path.join(BUILD_DIR, "apps", "web"),
      stdio: "inherit",
    });
    execFileSync(vp, ["test", "run", "--passWithNoTests", "src/echo"], {
      cwd: Path.join(BUILD_DIR, "apps", "server"),
      stdio: "inherit",
    });
    execFileSync(
      vp,
      ["test", "run", "--passWithNoTests", "src/updates/EchoGitHubUpdates.test.ts", "src/echo"],
      {
        cwd: Path.join(BUILD_DIR, "apps", "desktop"),
        stdio: "inherit",
      },
    );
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
