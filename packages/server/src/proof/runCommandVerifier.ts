// oxlint-disable effecttsgo/node-builtin-import -- Verifiers execute in the native project workspace.
// oxlint-disable effecttsgo/global-timers -- Bound the lifetime of a single child process.
import { redactCredentials } from "../redaction.ts";
import { terminateProcessTree } from "../terminateProcessTree.ts";
import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";
import { windowsSystem32Path } from "@t3tools/shared/windowsSystem";
import type { CommandVerificationResult, CommandVerifierConfig } from "@echo/contracts";

const MAX_OUTPUT = 4096;
const isWindows = process.platform === "win32";

function invocation(config: CommandVerifierConfig) {
  if (config.mode === "exec") {
    return { executable: config.executable, args: config.args, windowsVerbatimArguments: false };
  }
  if (!isWindows) {
    return { executable: "/bin/sh", args: ["-c", config.command], windowsVerbatimArguments: false };
  }
  // With /s, cmd.exe strips just the outer pair. C runtime escaping of the inner
  // quotes can otherwise turn a failing command into a successful no-op.
  return {
    executable: windowsSystem32Path(process.env, "cmd.exe"),
    args: ["/d", "/s", "/v:off", "/c", `"${config.command}"`],
    windowsVerbatimArguments: true,
  };
}

function excerpt(output: string): string {
  const clean = redactCredentials(output);
  return clean.length <= MAX_OUTPUT ? clean : `${clean.slice(0, MAX_OUTPUT)}\n… (truncated)`;
}

/** A launch error, timeout or cancellation is never a verdict. Only an exit code is. */
export const COMMAND_CANCELLED = "Cancelled before the command finished.";

/** Keep draining both pipes after the display limit. Verbose commands must still exit normally. */
export async function runCommandVerifier(
  config: CommandVerifierConfig,
  cwd: string,
  signal?: AbortSignal,
): Promise<CommandVerificationResult> {
  const start = performance.now();
  const { executable, args, windowsVerbatimArguments } = invocation(config);
  if (isWindows && config.mode === "exec" && /\.(?:cmd|bat)$/iu.test(config.executable)) {
    throw new Error("Windows batch files require Shell mode.");
  }
  if (isWindows && config.mode === "shell" && /[\r\n]/u.test(config.command)) {
    throw new Error("Windows Shell mode accepts one line. Use a script for multiple lines.");
  }

  if (signal?.aborted) {
    return { cwd, exitCode: null, stdout: "", stderr: "", error: COMMAND_CANCELLED, durationMs: 0 };
  }

  return new Promise((resolve) => {
    const child = spawn(executable, args, {
      cwd,
      shell: false,
      detached: !isWindows,
      windowsVerbatimArguments,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const collect = (current: string, chunk: string) =>
      current.length > MAX_OUTPUT
        ? current
        : current + chunk.slice(0, MAX_OUTPUT + 1 - current.length);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout = collect(stdout, chunk);
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr = collect(stderr, chunk);
    });

    let finished = false;
    const finish = (exitCode: number | null, error: string | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      resolve({
        cwd,
        exitCode,
        stdout: excerpt(stdout),
        stderr: excerpt(stderr),
        error,
        durationMs: Math.round(performance.now() - start),
      });
    };
    const stop = (error: string) => {
      terminateProcessTree(child);
      child.stdout.destroy();
      child.stderr.destroy();
      finish(null, error);
    };
    // The owning job lost its claim, or the verifier stopped. Do not leave the
    // process tree running for the rest of its own timeout.
    const cancel = () => stop(COMMAND_CANCELLED);
    const timer = setTimeout(
      () => stop(`Timed out after ${config.timeoutMs} ms`),
      config.timeoutMs,
    );
    signal?.addEventListener("abort", cancel, { once: true });
    child.once("error", (error) => finish(null, error.message));
    child.once("close", (code, signal) => finish(code, signal ? `Stopped by ${signal}` : null));
  });
}
