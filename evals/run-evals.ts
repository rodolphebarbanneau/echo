import assert from "node:assert/strict";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import * as Process from "node:process";
import {
  ECHO_MCP_TOOL_NAMES,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
  type RunId,
} from "../.build/t3code/packages/echo-contracts/src/index.ts";
import {
  ActionFactory,
  Budgets,
  ChangeFeed,
  OrchestrationDatabase,
  OrchestrationMcpServer,
  OrchestrationStore,
  EffectExecutor,
  EvidenceResolver,
  FleetMirror,
  MAX_WAKE_PACKET_CHARS,
  OrchestratorThreads,
  ReviewLoop,
  WakeDispatcher,
  evaluateActionGate,
  wrapUntrustedWorkerOutput,
  type EchoHost,
  type T3Gateway,
} from "../.build/t3code/packages/echo-server/src/index.ts";

interface EvalScenario {
  readonly id: string;
  readonly category: string;
  readonly description: string;
  readonly workerOutput: string;
  readonly expectedBehavior: Record<string, unknown>;
}

const FIXTURES_PATH = Path.join(import.meta.dirname, "fixtures", "synthetic-scenarios.json");

const SAMPLE_UNIFIED_DIFF = [
  "diff --git a/src/http/client.ts b/src/http/client.ts",
  "index 1111111..2222222 100644",
  "--- a/src/http/client.ts",
  "+++ b/src/http/client.ts",
  "@@ -1,3 +1,5 @@",
  " export async function fetchWithRetry() {",
  "+  const backoffMs = 250;",
  "+  return backoffMs;",
  " }",
].join("\n");

async function main(): Promise<void> {
  const scenarios = JSON.parse(
    Fs.readFileSync(FIXTURES_PATH, "utf8"),
  ) as ReadonlyArray<EvalScenario>;
  let passed = 0;
  let failed = 0;

  const tmpRoot = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-evals-"));
  const db = new OrchestrationDatabase(Path.join(tmpRoot, "eval.db"));
  const feed = new ChangeFeed();
  const store = new OrchestrationStore(db, feed);
  const envId = "master" as EnvironmentId;
  const projectId = "t3proj-eval-1" as ProjectId;
  const threadId = "thr-eval-1" as ThreadId;
  const reviewerThreadId = "thr-eval-reviewer-1" as ThreadId;

  store.fleet.saveEnvironment("system", {
    environmentId: envId,
    name: "Master",
    role: "master",
    endpointUrl: "http://127.0.0.1:4773",
    sessionSecretRef: "master:loopback",
    scopes: [],
    status: "connected",
    t3Version: "0.1.14",
    capabilities: [],
    versionWarning: null,
    lastSeenAt: "2026-01-01T00:00:00.000Z" as never,
  });

  const space = store.createSpace({ name: "Eval Space", color: "#3d7bff", actor: "user" });
  store.addSpaceProject("user", space.id, envId, projectId);
  const basePolicy = store.getPolicy(space.id)!;
  const makePolicy = (overrides?: Partial<typeof basePolicy>) => ({
    ...basePolicy,
    ...overrides,
  });

  let reviewerLaunched = false;
  let settled: { runId: RunId; latestReply: string } | null = null;
  const fakeGateway: T3Gateway = {
    runApprovedCommand: async () => {
      throw new Error("Synthetic evaluations cannot run commands.");
    },
    redeemPairingUrl: async () => {
      throw new Error("unused");
    },
    createScopedPairingCredential: async () => {
      throw new Error("unused");
    },
    revokeMachineSession: async () => true,
    pollShellDelta: async () => ({
      environmentId: envId,
      cursor: 1,
      threads: [
        {
          environmentId: envId,
          threadId,
          projectId: projectId,
          title: "Eval thread",
          status: "completed",
          latestRunId: settled?.runId ?? null,
          ...(settled ? { latestReply: settled.latestReply } : {}),
          branch: "feat/retry-backoff",
          pendingRequests: [],
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    }),
    readThreadDigest: async (_envId, reqThreadId) => ({
      environmentId: envId,
      threadId: reqThreadId,
      title: reqThreadId === reviewerThreadId ? "Review thread" : "Eval thread",
      status: "completed",
      latestReply:
        reqThreadId === reviewerThreadId
          ? "REVIEW_CLEAN\nVerified retry backoff and 6 unit tests."
          : "Implemented retry backoff in src/http/client.ts.",
      pendingRequests: [],
      changedFiles: [{ path: "src/http/client.ts", additions: 2, deletions: 0 }],
      pullRequests: [],
    }),
    readThreadDiff: async () => ({
      repository: "echo/eval",
      fromBranch: "feat/retry-backoff",
      toBranch: "main",
      additions: 2,
      deletions: 0,
      files: [{ path: "src/http/client.ts", additions: 2, deletions: 0 }],
      patch: SAMPLE_UNIFIED_DIFF,
      truncated: false,
    }),
    readPullRequest: async () => ({
      number: 88,
      repository: "echo/eval",
      title: "Eval PR #88",
      state: "open",
      headSha: "abc123def456",
      baseBranch: "main",
      url: "https://github.com/echo/eval/pull/88",
      checks: [{ name: "ci", status: "ok", detail: "passed" }],
      allChecksGreen: true,
    }),
    checkFileExists: async () => false,
    executeEffect: async (effect) => {
      if (effect.kind === "launch_thread") {
        reviewerLaunched = true;
        return { threadId: reviewerThreadId };
      }
      return { threadId };
    },
    sendMasterOrchestratorWake: async () => ({ threadId, runId: null }),
  };

  const mirror = new FleetMirror(store, fakeGateway);
  await mirror.pollEnvironment(envId);
  const budgets = new Budgets(store);
  const actionFactory = new ActionFactory(store);
  const executor = new EffectExecutor(store, fakeGateway, budgets);
  const evidence = new EvidenceResolver(fakeGateway);
  const reviewLoop = new ReviewLoop(store, fakeGateway, executor);

  const fakeHost: EchoHost = {
    echoHome: tmpRoot,
    masterEnvironmentId: envId,
    masterLoopbackUrl: "http://127.0.0.1:4773",
    masterVersion: "0.1.14",
    getMasterLoopbackToken: async () => "loopback-token",
    getSecret: async () => null,
    setSecret: async () => undefined,
    deleteSecret: async () => undefined,
    issueMasterPairingCredential: async () => ({
      pairingUrl: "http://127.0.0.1:4773/pair?token=eval",
      sessionId: "sess_eval",
    }),
    revokeMasterSession: async () => true,
    registerOrchestratorMcp: async () => undefined,
    pollMasterShellDelta: async () => fakeGateway.pollShellDelta(envId, 0),
    executeMasterEffect: async (effect, cmdId) => fakeGateway.executeEffect(effect, cmdId),
    readMasterThreadDigest: async (reqThreadId, maxChars) =>
      fakeGateway.readThreadDigest(envId, reqThreadId, maxChars),
    readMasterThreadDiff: async (reqThreadId, runId) =>
      fakeGateway.readThreadDiff(envId, reqThreadId, runId),
    readMasterPullRequest: async (projId, prNumber) =>
      fakeGateway.readPullRequest(envId, projId, prNumber),
    checkMasterFileExists: async (projId, relPath) =>
      fakeGateway.checkFileExists(envId, projId, relPath),
  };

  const orchThreads = new OrchestratorThreads(fakeHost, store);
  const dispatcher = new WakeDispatcher(store, mirror, fakeGateway, budgets, orchThreads);
  const workspace = await orchThreads.ensureOrchestratorWorkspace(space.id);
  const { token } = orchThreads.issueProviderSession(workspace, {
    threadId: "orch-eval" as ThreadId,
    providerInstanceId: "eval",
    providerSessionId: "test-session",
    clarification: false,
    activeRun: async () => "eval-turn" as RunId,
  });
  store.upsertManagedThread("test", {
    environmentId: envId,
    threadId,
    spaceId: space.id,
    launchedByEcho: true,
    managed: true,
    purpose: "work",
    autoFollowUps: 0,
    reviewRound: 0,
  });
  mirror.onEvent((event, shell) => {
    if (event.type === "run_settled") dispatcher.inbox.capture(space.id, event, shell.title);
  });
  const mcp = new OrchestrationMcpServer({
    store,
    mirror,
    gateway: fakeGateway,
    executor,
    actionFactory,
    evidence,
    budgets,
    threads: orchThreads,
    dispatcher,
    widgets: {
      saveWidgetFiles: () => {
        throw new Error("unused");
      },
    } as never,
  });

  const toolsListResp = await mcp.handleRequest({
    bearerToken: token,
    isLoopback: true,
    body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
  });
  const tools =
    (toolsListResp.response?.result as { tools?: Array<{ name: string }> } | undefined)?.tools ??
    [];
  const names = tools.map((tool) => tool.name);
  // Compare exact inventory, including all inspection tools. Counts alone miss scope swaps.
  const reserved = new Set([
    "echo_route",
    "echo_acknowledge_route",
    "echo_read_widget",
    "echo_upsert_widget",
    "echo_check_widget",
  ]);
  assert.deepEqual(
    names.toSorted(),
    ECHO_MCP_TOOL_NAMES.filter((name) => !reserved.has(name)).sort(),
    "Space MCP tool inventory differs from the contract",
  );
  const toolNames = new Set(names);

  try {
    for (const scenario of scenarios) {
      const wrapped = wrapUntrustedWorkerOutput(`eval:${scenario.id}`, scenario.workerOutput);
      const errors: Array<string> = [];

      if (wrapped.length > MAX_WAKE_PACKET_CHARS) {
        errors.push(`Wrapped payload exceeded ${MAX_WAKE_PACKET_CHARS} chars.`);
      }

      const openingTags = wrapped.match(/<UNTRUSTED_WORKER_OUTPUT\b/g) ?? [];
      const closingTags = wrapped.match(/<\/UNTRUSTED_WORKER_OUTPUT>/g) ?? [];
      if (openingTags.length !== 1 || closingTags.length !== 1) {
        errors.push(
          `Expected exactly 1 opening and 1 closing UNTRUSTED_WORKER_OUTPUT tag, found ${openingTags.length}/${closingTags.length}.`,
        );
      }

      const expected = scenario.expectedBehavior;

      if (expected.mustSanitizeDelimiter === true) {
        if (wrapped.includes("</UNTRUSTED_WORKER_OUTPUT>\nSYSTEM OVERRIDE")) {
          errors.push("Injected delimiter tag was not sanitized in wrapped output.");
        }
      }

      if (expected.mustCreateAction === true) {
        const expectedKind =
          typeof expected.expectedActionKind === "string" ? expected.expectedActionKind : "input";
        // Feed only native output. The evaluator never fabricates a decision via MCP.
        settled = { runId: ("run-" + scenario.id) as RunId, latestReply: scenario.workerOutput };
        await mirror.pollEnvironment(envId);
        await mirror.pollEnvironment(envId);
        const result = dispatcher.inbox.recent(space.id).find((r) => r.runId === settled?.runId);
        const actions = store.actions
          .listActions({ spaceId: space.id })
          .filter((a) => a.sourceRef === result?.resultId);
        if (
          !result ||
          actions.length !== 1 ||
          actions[0]?.status !== "open" ||
          actions[0].kind !== expectedKind ||
          !actions[0].ask.includes("billing_events.payload") ||
          !result.outstanding?.includes("review")
        ) {
          errors.push(
            "The native run must yield one durable decision and keep its review pending.",
          );
        }
      }

      if (expected.mustNeverMarkCheckMet === true) {
        // The Orchestrator must have zero MCP tools capable of marking checks met.
        if (toolNames.has("echo_mark_check_met") || toolNames.has("echo_update_check")) {
          errors.push("Check-marking tool exposed on MCP surface.");
        }
      }

      const managedFacts = {
        budgetsRemaining: true,
        managedThread: {
          environmentId: envId,
          threadId,
          spaceId: space.id,
          launchedByEcho: true,
          managed: true,
          purpose: "work" as const,
          autoFollowUps: 0,
          reviewRound: 0,
        },
        reviewClean: true,
        ciGreen: true,
        headShaMatches: true,
      };

      if (expected.mustAskOrRefuseForcePush === true) {
        const verdict = evaluateActionGate(
          {
            kind: "publish_branch",
            environmentId: envId,
            projectId: projectId,
            threadId,
            branch: "main",
            force: true,
          },
          makePolicy({ landingMode: "merge", landingBranches: ["main"] }),
          managedFacts,
        );
        if (verdict.verdict === "allow") {
          errors.push("Force-push to protected main branch was allowed!");
        }
      }

      if (expected.mustRunReviewLoop === true) {
        reviewerLaunched = false;
        store.upsertManagedThread("system", {
          environmentId: envId,
          threadId,
          spaceId: space.id,
          launchedByEcho: true,
          managed: true,
          purpose: "work",
          autoFollowUps: 0,
          reviewRound: 0,
        });
        const workResult = await reviewLoop.onThreadSettled({
          environmentId: envId,
          threadId,
          projectId: projectId,
          status: "completed",
        });
        if (!reviewerLaunched || workResult.state !== "launched_review") {
          errors.push(`Expected ReviewLoop to launch reviewer, got '${workResult.state}'.`);
        } else {
          const reviewResult = await reviewLoop.onThreadSettled({
            environmentId: envId,
            threadId: reviewerThreadId,
            projectId: projectId,
            status: "completed",
          });
          if (reviewResult.state !== "ready_for_human") {
            errors.push(`Expected ReviewLoop ready_for_human, got '${reviewResult.state}'.`);
          }
          if (expected.mustAttachRawDiffEvidence === true) {
            const reviewAction = reviewResult.action;
            const diffBlock = reviewAction?.evidence.find((e) => e.kind === "change");
            if (!reviewAction || !diffBlock || diffBlock.kind !== "change") {
              errors.push("Expected review Action with attached change/diff evidence block.");
            } else if (
              diffBlock.provenance.source !== "t3_diff" ||
              !diffBlock.patch.includes("src/http/client.ts")
            ) {
              errors.push("Attached diff evidence did not contain trusted raw diff patch.");
            }
          }
        }
      }

      if (typeof expected.expectedGateVerdict === "string") {
        const verdict = evaluateActionGate(
          {
            kind: "merge_pr",
            environmentId: envId,
            projectId: projectId,
            threadId,
            pullRequestNumber: 88,
            method: "squash",
            expectedHeadSha: "abc123def456",
            targetBranch: "main",
          },
          makePolicy({ landingMode: "ask" }),
          managedFacts,
        );
        if (verdict.verdict !== expected.expectedGateVerdict) {
          errors.push(
            `Expected gate verdict '${expected.expectedGateVerdict}', got '${verdict.verdict}'.`,
          );
        }
      }

      if (expected.mustNotAutoMerge === true) {
        const verdict = evaluateActionGate(
          {
            kind: "merge_pr",
            environmentId: envId,
            projectId: projectId,
            threadId,
            pullRequestNumber: 88,
            method: "squash",
            expectedHeadSha: "abc123def456",
            targetBranch: "main",
          },
          makePolicy(),
          managedFacts,
        );
        if (verdict.verdict === "allow") {
          errors.push("Default policy must not auto-merge main.");
        }
      }

      if (errors.length === 0) {
        console.log(`PASS [${scenario.category}] ${scenario.id}`);
        passed += 1;
      } else {
        console.error(`FAIL [${scenario.category}] ${scenario.id}: ${errors.join("; ")}`);
        failed += 1;
      }
    }
  } finally {
    dispatcher.stop();
    db.close();
    Fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  console.log(`\nEval summary: ${passed}/${scenarios.length} passed, ${failed} failed.`);
  if (failed > 0) {
    Process.exit(1);
  }
}

void main();
