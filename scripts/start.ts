import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import Process from "node:process";
import { spawn } from "node:child_process";

const REPO_ROOT = Path.resolve(import.meta.dirname, "..");
const SERVER_DIR = Path.join(REPO_ROOT, ".build", "t3code", "apps", "server");
const SERVER_BIN = Path.join(SERVER_DIR, "dist", "bin.mjs");

function main(): void {
  if (!Fs.existsSync(SERVER_BIN)) {
    console.error(
      `Built Master server not found at ${SERVER_BIN}.\nRun:\n  npm run overlay:apply\n  npm run build`,
    );
    Process.exit(1);
  }

  const port = Process.env.ECHO_PORT ?? "4773";
  const host = Process.env.ECHO_HOST ?? "127.0.0.1";
  // Keep Echo's isolated local state OUTSIDE any git repo and separate from ~/.t3/userdata
  // so T3 Code enables loose threads ("Threads without a project") and never mounts apps/server as a workspace.
  const dataRoot = Process.env.ECHO_DATA_DIR ?? Path.join(Os.homedir(), ".echo", "local");
  const t3BaseDir = Path.join(dataRoot, "t3");
  const echoHome = Process.env.ECHO_HOME ?? Path.join(dataRoot, "echo");

  Fs.mkdirSync(t3BaseDir, { recursive: true });
  Fs.mkdirSync(echoHome, { recursive: true });

  console.log(`[echo] Starting Echo Master server on http://${host}:${port}`);
  console.log(`[echo] Isolated data dir: ${dataRoot} (leaves ~/.t3/userdata untouched)`);

  const child = spawn(
    Process.execPath,
    [SERVER_BIN, "--host", host, "--port", port, "--base-dir", t3BaseDir],
    {
      cwd: dataRoot,
      stdio: "inherit",
      env: {
        ...Process.env,
        ECHO_HOME: echoHome,
        // The launcher cwd is a data directory, never a project to index.
        T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "false",
      },
    },
  );

  const shutdown = () => {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
  };
  Process.on("SIGINT", shutdown);
  Process.on("SIGTERM", shutdown);
  child.on("exit", (code) => Process.exit(code ?? 0));
}

main();
