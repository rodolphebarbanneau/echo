import * as Fs from "node:fs";
import * as Path from "node:path";

export const MASTER_ENV_ID = "env_master_bench";
export const WORKER_ENV_ID = "env_worker_bench";

const BASE_EPOCH_MS = Date.parse("2026-12-01T00:00:00.000Z");

export function detIso(offsetSeconds: number): string {
  return new Date(BASE_EPOCH_MS + offsetSeconds * 1000).toISOString();
}

export function padId(n: number): string {
  return String(n).padStart(4, "0");
}

/**
 * Prepares a disposable synthetic echoHome with a pre-created widgets/.git
 * directory so WidgetRepository never invokes `git` subprocesses.
 */
export function prepareSyntheticEchoHome(baseDir: string, name: string): string {
  const echoHome = Path.join(baseDir, name);
  Fs.mkdirSync(Path.join(echoHome, "widgets", ".git"), { recursive: true });
  Fs.mkdirSync(Path.join(echoHome, "orchestrators", "root"), { recursive: true });
  return echoHome;
}

export function createSyntheticHost(echoHome: string) {
  const secrets = new Map<string, string>();
  return {
    echoHome,
    masterEnvironmentId: MASTER_ENV_ID,
    masterLoopbackUrl: "http://127.0.0.1:41999",
    masterName: "Master Bench",
    masterVersion: "0.1.16",
    getMasterLoopbackToken: async () => "bench-loopback-token",
    getSecret: async (key: string) => secrets.get(key) ?? null,
    setSecret: async (key: string, value: string) => {
      secrets.set(key, value);
    },
    deleteSecret: async (key: string) => {
      secrets.delete(key);
    },
    registerOrchestratorMcp: async () => {},
    revokeMasterSession: async () => true,
  };
}

export function createSyntheticSandbox() {
  return {
    run: async () => ({
      tree: { kind: "empty", message: "ok" },
      data: { ok: true },
      durationMs: 1,
    }),
  };
}

export function buildSyntheticThreadShells(
  scale: number,
  generation: number,
  options?: { readonly mutatedFraction?: number; readonly withReplies?: boolean },
) {
  const mutatedEvery = options?.mutatedFraction
    ? Math.max(1, Math.round(1 / options.mutatedFraction))
    : 1;
  const shells = [];
  for (let i = 1; i <= scale; i++) {
    const k = padId(i);
    const mutated = generation === 0 || i % mutatedEvery === 0;
    const runNum = mutated ? generation + 1 : 1;
    const runId = `run_${k}_${String(runNum).padStart(2, "0")}`;
    const isWaiting = i % 10 === 0;
    const isCompleted = !isWaiting && i % 2 === 1;
    const status = isWaiting ? "waiting" : isCompleted ? "completed" : "working";
    shells.push({
      environmentId: MASTER_ENV_ID,
      threadId: `thr_${k}`,
      projectId: `proj_${k}`,
      createdAt: detIso(i * 10),
      title: `Worker thread ${k} — synthetic task implementation`,
      status,
      nativeStatus: status === "working" ? "running" : status,
      latestRunId: runId,
      activeRunId: status === "working" ? runId : null,
      ...(options?.withReplies && isCompleted
        ? {
            latestReply: `Completed run ${runNum} for milestone ${k}. Updated modules and verified assertions.`,
          }
        : {}),
      hasPendingWork: status === "working",
      settled: isCompleted,
      branch: `feat/milestone-${k}`,
      pendingRequests: isWaiting
        ? [
            {
              requestId: `req_live_${k}_${runNum}`,
              runId,
              source: "t3_request" as const,
              kind: "input" as const,
              title: `Confirm deployment option for ${k}`,
              detail: `Should milestone ${k} enable strict validation mode?`,
              options: [
                { id: "yes", label: "Yes, enable strict mode" },
                { id: "no", label: "No, keep default" },
              ],
            },
          ]
        : [],
      pendingRequestsComplete: true,
      updatedAt: mutated ? detIso(10_000 + generation * 100 + i) : detIso(10_000 + i),
    });
  }
  return shells;
}

export function createSyntheticGateway(initialShells: ReadonlyArray<Record<string, unknown>>) {
  let cursor = 1;
  let currentShells = initialShells;
  const wakeCalls: Array<Record<string, unknown>> = [];

  const gateway = {
    setShells(next: ReadonlyArray<Record<string, unknown>>) {
      currentShells = next;
      cursor += 1;
    },
    getWakeCallCount() {
      return wakeCalls.length;
    },
    redeemPairingUrl: async () => {
      throw new Error("Unused in synthetic benchmark");
    },
    createScopedPairingCredential: async () => {
      throw new Error("Unused in synthetic benchmark");
    },
    revokeMachineSession: async () => true,
    pollShellDelta: async (environmentId: string) => ({
      environmentId,
      cursor,
      threads: environmentId === MASTER_ENV_ID ? currentShells : [],
      archivedThreads: [],
    }),
    readThreadDigest: async (environmentId: string, threadId: string) => ({
      environmentId,
      threadId,
      title: `Thread ${threadId}`,
      status: "completed",
      latestReply: `Synthetic digest reply for ${threadId}.`,
      pendingRequests: [],
      changedFiles: [],
      pullRequests: [],
    }),
    readWorkerRuns: async (
      _environmentId: string,
      query: { threadId: string; through: string },
    ) => {
      const parsedOrd = Number(query.through.split("_").at(-1));
      const ordinal = Number.isSafeInteger(parsedOrd) && parsedOrd > 0 ? parsedOrd : 2;
      return [
        {
          runId: query.through,
          status: "completed" as const,
          ordinal,
          completedAt: detIso(20_000 + ordinal * 10),
          nativeStatus: "completed",
          latestReply: `Synthetic worker output for ${query.threadId} (${query.through}). Changes verified cleanly.`,
          replyTruncated: false,
          resultDigest: `r_${query.threadId}_${query.through}`,
          sourceDigest: `s_${query.threadId}_${query.through}`,
          captureState: "complete" as const,
          totalChars: 92,
        },
      ];
    },
    readThreadDiff: async () => ({
      repository: "echo/bench",
      fromBranch: "feat/bench",
      toBranch: "main",
      additions: 120,
      deletions: 30,
      files: [{ path: "src/module.ts", additions: 120, deletions: 30 }],
      patch: "+synthetic diff line\n".repeat(400),
      truncated: false,
    }),
    readPullRequest: async () => null,
    checkFileExists: async () => true,
    runApprovedCommand: async () => ({
      exitCode: 0,
      stdout: "ok",
      stderr: "",
      cwd: "/bench",
      durationMs: 1,
      error: null,
    }),
    executeEffect: async () => ({}),
    sendMasterOrchestratorWake: async (input: Record<string, unknown>) => {
      wakeCalls.push(input);
      return {
        threadId: (input.orchestratorThreadId as string | null) ?? "thr_orch_root",
        runId: `orch_run_${wakeCalls.length}`,
      };
    },
  };
  return gateway;
}

/** Builds a realistic multi-turn native thread projection for nativeProjection benchmarks. */
export function buildSyntheticProjection(threadId: string, runCount: number, itemsPerRun: number) {
  const runs: Array<Record<string, unknown>> = [];
  const turnItems: Array<Record<string, unknown>> = [];
  const messages: Array<Record<string, unknown>> = [];
  const runtimeRequests: Array<Record<string, unknown>> = [];
  const subagents: Array<Record<string, unknown>> = [];
  const checkpoints: Array<Record<string, unknown>> = [];

  for (let s = 1; s <= 12; s++) {
    subagents.push({ id: `sub_${s}`, status: "completed", role: `worker-${s}` });
  }

  for (let r = 1; r <= runCount; r++) {
    const runId = `${threadId}_run_${r}`;
    const msgId = `msg_${r}`;
    runs.push({
      id: runId,
      threadId,
      ordinal: r,
      status: "completed",
      requestedAt: detIso(r * 60),
      completedAt: detIso(r * 60 + 30),
      userMessageId: r % 3 === 0 ? `msg_echo:cmd_${r}` : `msg_user_${r}`,
      checkpointId: `chkpt_${r}`,
      output:
        r % 4 === 0
          ? { value: { summary: `Structured output ${r}`, ok: true, count: r } }
          : undefined,
    });
    for (let j = 0; j < itemsPerRun; j++) {
      turnItems.push({
        id: `ti_${r}_${j}`,
        threadId,
        runId,
        type:
          j === itemsPerRun - 1 ? "assistant_message" : j % 3 === 0 ? "file_change" : "tool_call",
        phase: j === itemsPerRun - 1 ? "final_answer" : undefined,
        messageId: j === itemsPerRun - 1 ? msgId : undefined,
        fileName: j % 3 === 0 ? `packages/server/src/mod_${j}.ts` : undefined,
        additions: j % 3 === 0 ? 12 : undefined,
        deletions: j % 3 === 0 ? 4 : undefined,
        text:
          j === itemsPerRun - 1
            ? `Run ${r} completed successfully. Summary: updated ${j} steps, verified tests, no regressions observed in module pipeline.`
            : undefined,
      });
    }
    messages.push({
      id: msgId,
      threadId,
      runId,
      role: "assistant",
      phase: "final_answer",
      text: `Run ${r} completed successfully. Summary: verified tests and checked invariants.`,
    });
    checkpoints.push({
      id: `chkpt_${r}`,
      runId,
      files: [
        { path: `packages/server/src/file_${r}_a.ts`, additions: 24, deletions: 6 },
        { path: `packages/server/src/file_${r}_b.ts`, additions: 10, deletions: 2 },
      ],
    });
  }

  // Add pending requests + matching cards at the end of turnItems
  for (let p = 1; p <= 8; p++) {
    const reqId = `req_proj_${p}`;
    runtimeRequests.push({
      id: reqId,
      status: p <= 4 ? "pending" : "resolved",
      kind: p % 2 === 0 ? "command" : "user_input",
      nodeId: `sub_${p}`,
      responseCapability: { type: "resumable", supportsFeedback: true },
    });
    turnItems.push(
      p % 2 === 0
        ? {
            id: `ti_req_${p}`,
            threadId,
            runId: `${threadId}_run_${runCount}`,
            nodeId: `sub_${p}`,
            type: "approval_request",
            requestId: reqId,
            requestKind: "command",
            title: `Run test suite ${p}`,
            prompt: `Execute focused check ${p}`,
            command: `node --test suite_${p}.test.ts`,
            options: [
              { id: "accept", decision: "accept", label: "Approve" },
              { id: "decline", decision: "decline", label: "Reject" },
            ],
          }
        : {
            id: `ti_req_${p}`,
            threadId,
            runId: `${threadId}_run_${runCount}`,
            nodeId: `sub_${p}`,
            type: "user_input_request",
            requestId: reqId,
            questions: [
              {
                id: `q_${p}`,
                header: `Option ${p}`,
                question: `Choose target environment ${p}`,
                options: [
                  { label: "Staging", description: "Deploy to staging", value: "staging" },
                  { label: "Canary", description: "Deploy to canary", value: "canary" },
                ],
              },
            ],
          },
    );
  }

  return {
    thread: {
      id: threadId,
      projectId: "proj_0001",
      title: "Synthetic Multi-Turn Worker",
      branch: "feat/perf",
    },
    runs,
    turnItems,
    messages,
    runtimeRequests,
    subagents,
    checkpoints,
  };
}

export function buildSyntheticDiff(fileCount: number, linesPerFile: number): string {
  const parts: string[] = [];
  for (let f = 1; f <= fileCount; f++) {
    const filePath = `packages/server/src/module_${padId(f)}.ts`;
    parts.push(
      `diff --git a/${filePath} b/${filePath}`,
      `index 1111111..2222222 100644`,
      `--- a/${filePath}`,
      `+++ b/${filePath}`,
      `@@ -1,${linesPerFile} +1,${linesPerFile} @@`,
    );
    for (let l = 1; l <= linesPerFile; l++) {
      if (l % 5 === 0) {
        parts.push(`-  const oldValue_${l} = computeLegacyMetric(input, ${l});`);
        parts.push(`+  const newValue_${l} = computeIndexedMetric(input, ${l});`);
      } else {
        parts.push(`   const unchangedLine_${l} = state.items[${l % 16}];`);
      }
    }
  }
  return parts.join("\n");
}

export function buildRedactionCorpus(): ReadonlyArray<string> {
  const cleanParagraph =
    "Implemented the deterministic scheduler pipeline and verified all workspace invariants across 500 spaces. " +
    "Refactored queue flushing, snapshot hydration, and board widget indexing with zero schema changes. " +
    "Latency dropped across median and p95 percentiles without altering permission checks or wire payloads.\n";
  const proseWithKeywords =
    "Updated the tokenizer parser and status code handling in the HTTP client. " +
    "The key configuration map validates every pin layout and code path cleanly. " +
    "See https://example.internal/docs/architecture for background notes on authorization flows.\n";
  const sensitiveLine =
    "Warning: leaked header Authorization: Bearer secret_bench_token_1234567890 and api_key=sk-1234567890abcdef123456 " +
    "plus postgres://admin:supersecret@db.internal:5432/app\n";
  return [
    "Fix layout alignment on Space board",
    "feat/server-perf-baseline",
    cleanParagraph.repeat(40),
    proseWithKeywords.repeat(40),
    cleanParagraph.repeat(20) + sensitiveLine + proseWithKeywords.repeat(20),
  ];
}

export function buildOversizedEvidenceBlocks() {
  const bigPatch = buildSyntheticDiff(30, 180);
  const bigMarkdown = "Detailed worker verification notes and benchmark summary output. ".repeat(
    3_500,
  );
  return [
    {
      kind: "note" as const,
      tone: "info" as const,
      title: "Overview",
      body: "Synthetic overview block that fits well inside the 256 KB cap.",
      provenance: { source: "orchestrator" as const, readAt: detIso(100) },
    },
    {
      kind: "change" as const,
      repository: "echo/bench",
      fromBranch: "feat/bench",
      toBranch: "main",
      additions: 1080,
      deletions: 1080,
      files: Array.from({ length: 30 }, (_, idx) => ({
        path: `packages/server/src/module_${padId(idx + 1)}.ts`,
        additions: 36,
        deletions: 36,
      })),
      patch: bigPatch,
      truncated: false,
      provenance: {
        source: "t3_diff" as const,
        environmentId: MASTER_ENV_ID,
        threadId: "thr_0001",
        readAt: detIso(100),
      },
    },
    {
      kind: "excerpt" as const,
      title: "Large excerpt",
      markdown: bigMarkdown,
      provenance: {
        source: "t3_thread" as const,
        environmentId: MASTER_ENV_ID,
        threadId: "thr_0001",
        readAt: detIso(100),
      },
    },
  ];
}
