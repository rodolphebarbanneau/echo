// oxlint-disable effecttsgo/node-builtin-import -- Each test owns a temporary orchestrator workspace.
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { onTestFinished } from "vite-plus/test";
import type { EffectPayload, EnvironmentId, RunId, ThreadId } from "@echo/contracts";
import { OrchestrationEngine } from "../api/OrchestrationEngine.ts";
import type { GatewayThreadShell, T3Gateway } from "../fleet/T3Gateway.ts";
import type { EchoHost } from "../host/EchoHost.ts";
import type { PublicGitHubIssueVerifier } from "./publicGitHubIssueVerify.ts";
import type { PublicGitHubReaderOptions } from "../inspection/publicGitHub.ts";

export function createMcpHarness(
  readDigest?: T3Gateway["readThreadDigest"],
  openInspection?: T3Gateway["openInspection"],
  publicGitHub?: PublicGitHubReaderOptions,
  verifyPublicGitHubIssue?: PublicGitHubIssueVerifier,
  persistent = false,
) {
  const tmpDir = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-mcp-test-"));
  let shells: Array<GatewayThreadShell> = [];
  const executed: EffectPayload[] = [];

  const host: EchoHost = {
    echoHome: tmpDir,
    masterEnvironmentId: "env_master" as EnvironmentId,
    masterLoopbackUrl: "http://127.0.0.1:3773",
    getMasterLoopbackToken: async () => "tok",
    getSecret: async () => null,
    setSecret: async () => undefined,
    deleteSecret: async () => undefined,
    registerOrchestratorMcp: async () => undefined,
    revokeMasterSession: async () => true,
  };

  const gateway: T3Gateway = {
    ...(openInspection && { openInspection }),
    redeemPairingUrl: async () => {
      throw new Error("unused");
    },
    createScopedPairingCredential: async () => ({ pairingUrl: "", sessionId: "" }),
    revokeMachineSession: async () => true,
    pollShellDelta: async (envId, cursor) => ({
      environmentId: envId,
      cursor: cursor + 1,
      threads: shells.filter((s) => s.environmentId === envId),
    }),
    readThreadDigest:
      readDigest ??
      (async (envId, threadId) => ({
        environmentId: envId,
        threadId,
        title: "Worker thread",
        status: "completed",
        latestReply: "Implemented endpoint.",
        pendingRequests: [],
        changedFiles: [],
        pullRequests: [],
      })),
    readThreadDiff: async () => ({
      repository: "org/repo",
      fromBranch: "feat/x",
      toBranch: "main",
      additions: 1,
      deletions: 0,
      files: [{ path: "a.ts", additions: 1, deletions: 0 }],
      patch: "+1",
      truncated: false,
    }),
    readPullRequest: async () => null,
    checkFileExists: async () => true,
    runApprovedCommand: async () => ({
      exitCode: 0,
      stdout: "",
      stderr: "",
      cwd: "/test",
      durationMs: 1,
      error: null,
    }),
    executeEffect: async (effect) => {
      executed.push(effect);
      return {
        threadId: effect.kind === "settle_thread" ? effect.threadId : ("thr_new" as ThreadId),
      };
    },
    sendMasterOrchestratorWake: async (input) => ({
      threadId: input.orchestratorThreadId ?? ("thr_orch" as ThreadId),
      runId: "run_1" as RunId,
    }),
  };

  // MCP tests exercise the real migrations, transactions and receipts in a
  // single process. Persistence is opt-in for cold restart scenarios.
  const open = () =>
    new OrchestrationEngine({
      host,
      gateway,
      ...(publicGitHub ? { publicGitHub } : {}),
      ...(verifyPublicGitHubIssue ? { verifyPublicGitHubIssue } : {}),
      dbPath: persistent ? Path.join(tmpDir, "echo.sqlite") : ":memory:",
      disableBackgroundTimers: true,
    });
  let engine = open();
  onTestFinished(() => {
    engine.stop();
    Fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  return {
    engine,
    async restart() {
      if (!persistent) throw new Error("Restart requires a persistent database.");
      engine.stop();
      engine = open();
      await engine.start();
      return engine;
    },
    executed,
    setShells: (next: Array<GatewayThreadShell>) => {
      shells = next;
    },
  };
}
