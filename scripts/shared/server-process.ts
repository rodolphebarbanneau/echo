import type { ChildProcess } from "node:child_process";
import * as Net from "node:net";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

export function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = Net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close();
        reject(new Error("Could not allocate free port"));
        return;
      }
      const { port } = addr;
      server.close(() => resolve(port));
    });
  });
}

/** Read each pipe separately. A pairing URL can span multiple reads while the other
 * stream is writing migration logs. Keep credentials out of the diagnostic buffer. */
export function observeMaster(child: ChildProcess) {
  let token: string | undefined;
  let diagnostic = "";
  let failure: Error | undefined;
  child.once("error", (error) => {
    failure = error;
  });
  for (const input of [child.stdout, child.stderr]) {
    if (!input) continue;
    const lines = createInterface({ input, crlfDelay: Infinity });
    lines.on("error", (error) => {
      failure = error;
    });
    lines.on("line", (line) => {
      token ??= /[?#]token=([\w.~-]{8,})/u.exec(line)?.[1];
      const safe = line.replace(/token=[^\s&]+/giu, "token=[redacted]");
      diagnostic = (diagnostic + safe + "\n").slice(-8000);
    });
  }
  return {
    logTail: () => diagnostic,
    async waitForPairing(): Promise<string> {
      // First-run migrations can exceed 30 seconds on a busy machine.
      const deadline = Date.now() + 90_000;
      while (!token) {
        if (failure) throw failure;
        const exit = child.exitCode ?? child.signalCode;
        if (exit !== null)
          throw new Error(`Echo Master exited during startup (${exit}).\n${diagnostic}`);
        if (Date.now() >= deadline)
          throw new Error(`Echo Master did not provide a pairing token.\n${diagnostic}`);
        await delay(150);
      }
      return token;
    },
  };
}
