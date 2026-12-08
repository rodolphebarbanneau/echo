import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import Process from "node:process";
import { spawn, type ChildProcess } from "node:child_process";
import { resolveVpBinary } from "./overlay.ts";

const REPO_ROOT = Path.resolve(import.meta.dirname, "..");
const BUILD_DIR = Path.join(REPO_ROOT, ".build", "t3code");
const DEV_ROOT = Path.join(Os.homedir(), ".echo", "dev");

/**
 * Starts a dedicated Master Echo server and an isolated stock Worker T3 Code server
 * side by side using separate --base-dir homes (never touching ~/.t3/userdata).
 */
function main(): void {
  if (!Fs.existsSync(BUILD_DIR)) {
    throw new Error(`Build tree missing at ${BUILD_DIR}. Run: npm run overlay:apply`);
  }

  const masterT3Home = Path.join(DEV_ROOT, "master-t3-home");
  const masterEchoHome = Path.join(DEV_ROOT, "master-echo-home");
  const workerT3Home = Path.join(DEV_ROOT, "worker-t3-home");

  Fs.mkdirSync(masterT3Home, { recursive: true });
  Fs.mkdirSync(masterEchoHome, { recursive: true });
  Fs.mkdirSync(workerT3Home, { recursive: true });

  const vp = resolveVpBinary();
  const useShellOnWindows = Process.platform === "win32" && !vp.toLowerCase().endsWith(".exe");
  const children: Array<ChildProcess> = [];

  const shutdown = () => {
    for (const child of children) {
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore already-exited children
      }
    }
    Process.exit(0);
  };
  Process.on("SIGINT", shutdown);
  Process.on("SIGTERM", shutdown);

  console.log("[dev] Starting stock Worker T3 Code server on port 5744...");
  const worker = spawn(
    vp,
    [
      "run",
      "--filter",
      "t3",
      "dev",
      "--",
      "serve",
      "--base-dir",
      workerT3Home,
      "--port",
      "5744",
      "--host",
      "127.0.0.1",
    ],
    {
      cwd: BUILD_DIR,
      stdio: "inherit",
      shell: useShellOnWindows,
      env: {
        ...Process.env,
        ECHO_ENABLED: "0",
        T3CODE_DEV_SEED: "0",
      },
    },
  );
  children.push(worker);

  console.log("[dev] Starting Master Echo server + web dev server on port 5733...");
  const master = spawn(vp, ["run", "dev", "--", "--home-dir", masterT3Home, "--no-seed"], {
    cwd: BUILD_DIR,
    stdio: "inherit",
    shell: useShellOnWindows,
    env: {
      ...Process.env,
      ECHO_ENABLED: "1",
      ECHO_HOME: masterEchoHome,
      T3CODE_DEV_SEED: "0",
    },
  });
  children.push(master);
}

main();
