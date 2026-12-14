// oxlint-disable effecttsgo/node-builtin-import -- Cancel only a child process group started by Echo.
import { spawn, type ChildProcess } from "node:child_process";
import { windowsSystem32Path } from "@t3tools/shared/windowsSystem";

/** POSIX callers start a dedicated process group with detached: true. */
export function terminateProcessTree(child: ChildProcess): void {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    const kill = spawn(
      windowsSystem32Path(process.env, "taskkill.exe"),
      ["/PID", String(child.pid), "/T", "/F"],
      { stdio: "ignore", windowsHide: true, timeout: 3000 },
    );
    kill.once("error", () => child.kill("SIGKILL"));
    kill.once("exit", (code) => {
      if (code !== 0) child.kill("SIGKILL");
    });
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}
