// oxlint-disable effecttsgo/node-builtin-import -- The integration fixture creates and removes isolated, on-disk state synchronously.
import { nowIso } from "../time.ts";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  AuthTerminalOperateScope,
} from "@t3tools/contracts";
import {
  ECHO_RPC_METHODS,
  type Space,
  type EnvironmentId,
  type Goal,
  type GoalCheck,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@echo/contracts";
import { OrchestrationEngine } from "../api/OrchestrationEngine.ts";
import type {
  GatewayThreadShell,
  OrchestratorWakeNotification,
  T3Gateway,
} from "../fleet/T3Gateway.ts";
import type { EchoAuthenticatedUser, EchoHost } from "../host/EchoHost.ts";

const ADMIN_USER: EchoAuthenticatedUser = {
  sessionId: "sess_admin",
  subject: "owner",
  scopes: [
    AuthOrchestrationReadScope,
    AuthOrchestrationOperateScope,
    AuthSettingsWriteScope,
    AuthTerminalOperateScope,
    AuthAccessWriteScope,
  ],
};

const READONLY_USER: EchoAuthenticatedUser = {
  sessionId: "sess_ro",
  subject: "viewer",
  scopes: [AuthOrchestrationReadScope],
};

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

function createScenarioHarness(options?: { readonly dbPath?: string }) {
  const tmpDir = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-scenarios-"));
  let shells: Array<GatewayThreadShell> = [];
  let reviewReplies: Array<string> = ["REVIEW_FINDINGS: missing null check", "REVIEW_CLEAN"];
  let launchedSeq = 0;
  let prState: "open" | "merged" = "open";
  let failNextEffect = false;
  let failReadPrForNumbers = new Set<number>();
  const revokedSessions: Array<string> = [];
  const executedEffects: Array<{ kind: string; payload: unknown; commandId: string }> = [];
  const orchestratorWakeCalls: Array<{
    orchestratorThreadId: ThreadId | null;
    prompt: string;
    title?: string;
    notification?: OrchestratorWakeNotification;
  }> = [];
  const secrets = new Map<string, string>();
  let masterPairSeq = 0;
  let masterOrchSeq = 0;

  const host: EchoHost = {
    echoHome: tmpDir,
    masterEnvironmentId: "env_master" as EnvironmentId,
    masterLoopbackUrl: "http://127.0.0.1:3773",
    masterVersion: "0.1.14",
    getMasterLoopbackToken: async () => "tok",
    getSecret: async (k) => secrets.get(k) ?? null,
    setSecret: async (k, v) => {
      secrets.set(k, v);
    },
    deleteSecret: async (k) => {
      secrets.delete(k);
    },
    registerOrchestratorMcp: async () => undefined,
    issueMasterPairingCredential: async () => {
      masterPairSeq += 1;
      return {
        pairingUrl: `http://127.0.0.1:3773/pair?token=master_pair_${masterPairSeq}`,
        sessionId: `master_dev_sess_${masterPairSeq}`,
      };
    },
    revokeMasterSession: async (sid) => {
      revokedSessions.push(`master:${sid}`);
      return true;
    },
    ensureMasterOrchestratorThread: async (input) => {
      if (input.existingThreadId) {
        return { threadId: input.existingThreadId, projectId: "t3p_orch" as ProjectId };
      }
      masterOrchSeq += 1;
      return {
        threadId: `thr_master_orch_${masterOrchSeq}` as ThreadId,
        projectId: "t3p_orch" as ProjectId,
      };
    },
  };

  const gateway: T3Gateway = {
    redeemPairingUrl: async () => ({
      environmentId: "env_worker_a" as EnvironmentId,
      endpointUrl: "http://10.0.0.5:3773",
      name: "GPU Worker",
      sessionToken: "secret_worker_tok",
      scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      t3Version: "0.1.14",
      capabilities: ["threads"],
    }),
    createScopedPairingCredential: async () => ({
      pairingUrl: "http://10.0.0.5:3773/pair#narrow",
      sessionId: "worker_sess_99",
    }),
    revokeWorkerSession: async (envId, sid) => {
      revokedSessions.push(`${envId}:${sid}`);
      return true;
    },
    pollShellDelta: async (envId, cursor) => ({
      environmentId: envId,
      cursor: cursor + 1,
      threads: shells.filter((s) => s.environmentId === envId),
    }),
    readThreadDigest: async (envId, threadId) => ({
      environmentId: envId,
      threadId,
      title: "Review thread",
      status: "completed",
      latestReply: reviewReplies.shift() ?? "REVIEW_CLEAN",
      pendingRequests: [],
      changedFiles: [],
      pullRequests: [],
    }),
    readThreadDiff: async () => ({
      repository: "org/app",
      fromBranch: "feat/checkout",
      toBranch: "main",
      additions: 24,
      deletions: 4,
      files: [{ path: "src/checkout.ts", additions: 24, deletions: 4 }],
      patch: "+export function checkout() {}",
      truncated: false,
    }),
    readPullRequest: async (_envId, _projId, prNumber) => {
      if (failReadPrForNumbers.has(prNumber)) {
        throw new Error(`Worker unreachable for PR #${prNumber}`);
      }
      return {
        number: prNumber,
        repository: "org/app",
        title: `PR #${prNumber}`,
        state: prState,
        headSha: "1234567890",
        baseBranch: "main",
        url: `https://github.com/org/app/pull/${prNumber}`,
        checks: [{ name: "tests", status: "ok", detail: "12 passed" }],
        allChecksGreen: true,
      };
    },
    checkFileExists: async () => true,
    runApprovedCommand: async () => ({
      exitCode: 0,
      stdout: "PASS",
      stderr: "",
      cwd: "/test",
      durationMs: 1,
      error: null,
    }),
    executeEffect: async (eff, commandId) => {
      executedEffects.push({ kind: eff.kind, payload: eff, commandId });
      if (failNextEffect) {
        failNextEffect = false;
        throw new Error("T3 worker connection refused");
      }
      if (eff.kind === "launch_thread") {
        launchedSeq += 1;
        return { threadId: `thr_auto_${launchedSeq}` as ThreadId };
      }
      return {};
    },
    askSideChat: async () => ({ answer: "It only touches checkout.ts", sideChatThreadId: null }),
    sendMasterOrchestratorWake: async (input) => {
      orchestratorWakeCalls.push({
        orchestratorThreadId: input.orchestratorThreadId,
        prompt: input.prompt,
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.notification === undefined ? {} : { notification: input.notification }),
      });
      return {
        threadId: (input.orchestratorThreadId ?? "thr_orch_1") as ThreadId,
        runId: "run_orch_1" as RunId,
      };
    },
  };

  const engine = new OrchestrationEngine({
    host,
    gateway,
    ...(options?.dbPath ? { dbPath: options.dbPath } : {}),
    disableBackgroundTimers: true,
    wakeCoalesceMs: 10,
    wakeMaxCoalesceMs: 20,
  });

  cleanups.push(() => {
    try {
      engine.stop();
    } catch {
      // ignore if test already closed DB
    }
    Fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  return {
    engine,
    tmpDir,
    secrets,
    revokedSessions,
    executedEffects,
    orchestratorWakeCalls,
    setShells: (next: Array<GatewayThreadShell>) => {
      shells = next;
    },
    setPrState: (next: "open" | "merged") => {
      prState = next;
    },
    setReviewReplies: (replies: Array<string>) => {
      reviewReplies = [...replies];
    },
    setFailNextEffect: (v: boolean) => {
      failNextEffect = v;
    },
    setFailReadPrForNumbers: (nums: ReadonlyArray<number>) => {
      failReadPrForNumbers = new Set(nums);
    },
  };
}

describe("OrchestrationEngine End-to-End Scenarios", () => {
  it("FleetMirror creates immediate Action on needs_input and auto-closes as external on input_resolved", async () => {
    const h = createScenarioHarness();
    await h.engine.start();

    h.setShells([
      {
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_w1" as ThreadId,
        projectId: "t3p_1" as ProjectId,
        title: "DB migration",
        status: "waiting",
        latestRunId: "run_1" as RunId,
        branch: "feat/mig",
        pendingRequests: [
          {
            requestId: "req_42",
            source: "t3_request",
            kind: "approval",
            title: "Run prisma migrate?",
            detail: "Applies schema changes",
            command: "npx prisma migrate deploy",
          },
        ],
        updatedAt: nowIso(),
      },
    ]);

    await h.engine.mirror.pollEnvironment("env_master" as EnvironmentId);
    const open = h.engine.store.listActions({ status: "open" });
    expect(open).toHaveLength(1);
    expect(open[0]?.kind).toBe("approval");
    expect(open[0]?.evidence[0]?.kind).toBe("command");

    // User answers directly in T3 Code -> pendingRequests clears
    h.setShells([
      {
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_w1" as ThreadId,
        projectId: "t3p_1" as ProjectId,
        title: "DB migration",
        status: "working",
        latestRunId: "run_1" as RunId,
        branch: "feat/mig",
        pendingRequests: [],
        updatedAt: nowIso(),
      },
    ]);
    await h.engine.mirror.pollEnvironment("env_master" as EnvironmentId);
    const updated = h.engine.store.getAction(open[0]!.id);
    expect(updated?.status).toBe("resolved");
    expect(updated?.resolvedBy).toBe("external");
  });

  it("ReviewLoop runs 2 review rounds (findings -> fix -> clean) and opens a Review Action with diff", async () => {
    const h = createScenarioHarness();
    await h.engine.start();

    const proj = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.spacesCreate, {
      mutationId: "p_rev",
      name: "Checkout",
      color: "#10b981",
    })) as Space;

    h.engine.store.addSpaceProject(
      "test",
      proj.id,
      "env_master" as EnvironmentId,
      "t3p_1" as ProjectId,
    );
    h.engine.store.upsertManagedThread("test", {
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_work" as ThreadId,
      spaceId: proj.id,
      launchedByEcho: true,
      managed: true,
      purpose: "work",
      autoFollowUps: 0,
      reviewRound: 0,
    });

    // Work settles -> launches review round 1
    const r1 = await h.engine.reviewLoop.onThreadSettled({
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_work" as ThreadId,
      threadTitle: "Database schema",
      projectId: "t3p_1" as ProjectId,
      status: "completed",
    });
    expect(r1.state).toBe("launched_review");
    expect(h.executedEffects.at(-1)?.payload).toMatchObject({ title: "Review round 1 for “Database schema”" });
    expect(r1.round).toBe(1);

    // Review round 1 returns findings -> sends findings back to work thread
    const r1Done = await h.engine.reviewLoop.onThreadSettled({
      environmentId: "env_master" as EnvironmentId,
      threadId: r1.reviewThreadId!,
      projectId: "t3p_1" as ProjectId,
      status: "completed",
    });
    expect(r1Done.state).toBe("sent_findings");
    expect(h.engine.store.getSnapshot().actions).toContainEqual(
      expect.objectContaining({ ask: "Sent round 1 review findings to the worker" }),
    );

    // Work thread settles again -> launches review round 2
    const r2 = await h.engine.reviewLoop.onThreadSettled({
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_work" as ThreadId,
      projectId: "t3p_1" as ProjectId,
      status: "completed",
    });
    expect(r2.state).toBe("launched_review");
    expect(r2.round).toBe(2);

    // Review round 2 returns REVIEW_CLEAN -> opens Review Action with live diff!
    const r2Done = await h.engine.reviewLoop.onThreadSettled({
      environmentId: "env_master" as EnvironmentId,
      threadId: r2.reviewThreadId!,
      projectId: "t3p_1" as ProjectId,
      status: "completed",
    });
    expect(r2Done.state).toBe("ready_for_human");
    expect(r2Done.action?.kind).toBe("review");
    expect(r2Done.action?.evidence[0]?.kind).toBe("change");
  });

  it("Goal auto-achieves when verifier turns true and automatically reopens if verifier reverts", async () => {
    const h = createScenarioHarness();
    await h.engine.start();

    const proj = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.spacesCreate, {
      mutationId: "p_goal",
      name: "Billing",
      color: "#6366f1",
    })) as Space;
    const goal = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.goalsCreate, {
      mutationId: "g1",
      spaceId: proj.id,
      title: "Land PR #101",
    })) as Goal;
    const check = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.checksCreate, {
      mutationId: "c1",
      goalId: goal.id,
      text: "PR #101 merged",
      decider: "echo",
      verifierConfig: {
        kind: "pr_merged",
        environmentId: "env_master" as EnvironmentId,
        projectId: "t3p_1" as ProjectId,
        pullRequestNumber: 101,
      },
    })) as GoalCheck;

    await h.engine.checkVerifier.verifyCheck(check.id);
    expect(h.engine.store.getGoal(goal.id)?.status).toBe("active");

    h.setPrState("merged");
    await h.engine.checkVerifier.verifyCheck(check.id);
    expect(h.engine.store.getCheck(check.id)?.met).toBe(true);
    expect(h.engine.store.getGoal(goal.id)?.status).toBe("achieved");

    // Verifier reverts (e.g. PR reopened) -> Goal automatically reopens!
    h.setPrState("open");
    await h.engine.checkVerifier.verifyCheck(check.id);
    expect(h.engine.store.getCheck(check.id)?.met).toBe(false);
    expect(h.engine.store.getGoal(goal.id)?.status).toBe("active");
  });

  it("RPC enforces T3 scopes, mutation idempotency, and Fleet enrolment + revocation", async () => {
    const h = createScenarioHarness();
    await h.engine.start();

    // Missing scope rejected with insufficient_scope
    await expect(
      h.engine.handleRpc(READONLY_USER, ECHO_RPC_METHODS.spacesCreate, {
        mutationId: "m_ro",
        name: "No",
        color: "#000",
      }),
    ).rejects.toThrow(/requires scope/);

    // Mutation idempotency returns exact same space on retry
    const first = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.spacesCreate, {
      mutationId: "idem_1",
      name: "Idempotent",
      color: "#0ea5e9",
    })) as Space;
    const retry = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.spacesCreate, {
      mutationId: "idem_1",
      name: "Idempotent",
      color: "#0ea5e9",
    })) as Space;
    expect(retry.id).toBe(first.id);
    expect(h.engine.store.listSpaces()).toHaveLength(1);

    // Worker enrolment stores secret in EchoHost secret store, NOT in SQLite
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.fleetAddWorker, {
      mutationId: "w_add",
      pairingUrl: "http://10.0.0.5:3773/pair#abc",
    });
    expect(h.secrets.get("echo.worker.token.env_worker_a")).toBe("secret_worker_tok");

    // Device enrolment & single-step revocation across Master + worker WITHOUT revoking caller admin session!
    const enrolled = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.fleetEnrolDevice, {
      mutationId: "dev_1",
      label: "Laptop",
    })) as {
      readonly device: { readonly id: string; readonly masterSessionId: string };
      readonly credentials: ReadonlyArray<unknown>;
    };
    expect(enrolled.credentials).toHaveLength(2); // Master + Worker
    expect(enrolled.device.masterSessionId).not.toBe(ADMIN_USER.sessionId);

    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.fleetRevokeDevice, {
      mutationId: "dev_rev",
      deviceId: enrolled.device.id,
    });
    expect(h.revokedSessions).toContain(`master:${enrolled.device.masterSessionId}`);
    expect(h.revokedSessions).not.toContain("master:sess_admin");
    expect(h.revokedSessions).toContain("env_worker_a:worker_sess_99");
  });

  it("keeps Action open and throws unavailable when effect execution fails", async () => {
    const h = createScenarioHarness();
    await h.engine.start();

    const action = h.engine.store.upsertAction("test", {
      spaceId: null,
      checkId: null,
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_fail" as ThreadId,
      source: "t3_request",
      sourceRef: "req_fail_1",
      dedupeKey: "req_fail_1",
      kind: "approval",
      rank: 10,
      ask: "Approve command?",
      summary: "Run deploy",
      options: [
        {
          id: "approve",
          label: "Approve",
          effect: {
            kind: "answer_request",
            environmentId: "env_master" as EnvironmentId,
            threadId: "thr_fail" as ThreadId,
            requestId: "req_fail_1",
            source: "t3_request",
            decision: "approve",
          },
        },
      ],
      steps: [],
      recommendation: null,
      evidence: [],
      effect: {
        kind: "answer_request",
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_fail" as ThreadId,
        requestId: "req_fail_1",
        source: "t3_request",
        decision: "approve",
      },
      status: "open",
      snoozedUntil: null,
      resolvedBy: null,
      resolution: null,
      undo: null,
      resolvedAt: null,
    });

    h.setFailNextEffect(true);

    await expect(
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
        mutationId: "res_fail",
        actionId: action.id,
        resolution: { optionId: "approve" },
      }),
    ).rejects.toThrow(/connection refused/i);

    // Action MUST remain open (never falsely marked resolved on failure)!
    expect(h.engine.store.getAction(action.id)?.status).toBe("open");
  });

  it.each([
    { source: "t3_request", decision: "approve" },
    { source: "t3_workflow", decision: "reject" },
  ] as const)("keeps $source permissions open until an explicit $decision", async ({ source, decision }) => {
    const h = createScenarioHarness();
    await h.engine.start();
    const environmentId = "env_master" as EnvironmentId;
    h.setShells([
      {
        environmentId,
        threadId: "thr_ap" as ThreadId,
        projectId: "t3p_1" as ProjectId,
        title: "Build",
        status: "waiting",
        latestRunId: "run_ap" as RunId,
        branch: null,
        pendingRequests: [
          {
            requestId: "req_ap_1",
            source,
            kind: "approval",
            title: "Run the build?",
            detail: "Approval required",
          },
        ],
        updatedAt: nowIso(),
      },
    ]);
    await h.engine.mirror.pollEnvironment(environmentId);
    const action = h.engine.store.listActions({ status: "open" })[0]!;
    expect(action.options.some((option) => option.recommended)).toBe(false);
    const resolve = (mutationId: string, resolution: Record<string, unknown>) =>
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
        mutationId,
        actionId: action.id,
        resolution,
      });
    await expect(resolve("note", { note: "Wait" })).rejects.toThrow(/Approve or Reject/);
    await expect(resolve("answers", { answers: { choice: "approve" } })).rejects.toThrow(
      /Approve or Reject/,
    );
    await expect(resolve("mixed", { optionId: "approve", note: "No" })).rejects.toThrow(
      /Approve or Reject/,
    );
    expect(h.executedEffects).toHaveLength(0);
    expect(h.engine.store.getAction(action.id)?.status).toBe("open");

    await resolve("explicit", { optionId: decision });
    expect(h.executedEffects).toHaveLength(1);
    expect(h.executedEffects[0]?.payload).toMatchObject({
      kind: "answer_request",
      requestId: "req_ap_1",
      source,
      decision,
    });
    expect(h.engine.store.getAction(action.id)?.status).toBe("resolved");
  });

  it("actionsReopen with sendUndoToThread enforces I4 (commits EFFECT row) and I8 (rejects unmanaged threads)", async () => {
    const h = createScenarioHarness();
    await h.engine.start();

    const unmanagedAction = h.engine.store.upsertAction("test", {
      spaceId: null,
      checkId: null,
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_unmanaged" as ThreadId,
      source: "orchestrator",
      sourceRef: "eff_1",
      dedupeKey: "undo_unmanaged",
      kind: "input",
      rank: 99,
      ask: "Answered",
      summary: "Answered",
      options: [],
      steps: [],
      recommendation: null,
      evidence: [],
      effect: null,
      status: "resolved",
      snoozedUntil: null,
      resolvedBy: "echo",
      resolution: { note: "yes" },
      undo: { description: "Undo", instruction: "Revert yes" },
      resolvedAt: nowIso(),
    });

    // I8: Unmanaged thread MUST be refused without calling gateway.executeEffect!
    await expect(
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsReopen, {
        mutationId: "undo_fail_i8",
        actionId: unmanagedAction.id,
        sendUndoToThread: true,
      }),
    ).rejects.toThrow(/Invariant I8/);
    expect(h.executedEffects).toHaveLength(0);

    // Now mark thread managed -> Undo succeeds AND records an EFFECT row (I4)!
    h.engine.store.upsertManagedThread("test", {
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_unmanaged" as ThreadId,
      spaceId: null,
      launchedByEcho: true,
      managed: true,
      purpose: "work",
      autoFollowUps: 0,
      reviewRound: 0,
    });

    const reopened = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsReopen, {
      mutationId: "undo_ok",
      actionId: unmanagedAction.id,
      sendUndoToThread: true,
    })) as { status: string };
    expect(reopened.status).toBe("open");
    expect(h.executedEffects).toHaveLength(1);
    expect(h.executedEffects[0]?.kind).toBe("send_message");
    const snap = h.engine.store.getSnapshot();
    const undoEffects = snap.effects.filter((e) => e.actionId === unmanagedAction.id);
    expect(undoEffects.some((e) => e.status === "done" && e.kind === "send_message")).toBe(true);
  });

  it("wakes snoozed Actions immediately on thread fleet events and auto-declines Master orchestrator approvals", async () => {
    const h = createScenarioHarness();
    await h.engine.start();

    const snoozed = h.engine.store.upsertAction("test", {
      spaceId: null,
      checkId: null,
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_snooze" as ThreadId,
      source: "orchestrator",
      sourceRef: null,
      dedupeKey: "snooze_wake_test",
      kind: "input",
      rank: 20,
      ask: "Review later?",
      summary: "Snoozed item",
      options: [],
      steps: [],
      recommendation: null,
      evidence: [],
      effect: null,
      status: "snoozed",
      snoozedUntil: "2099-01-01T00:00:00.000Z" as any,
      resolvedBy: null,
      resolution: null,
      undo: null,
      resolvedAt: null,
    });

    // Persist Root orchestrator thread ID so FleetMirror recognizes it
    h.engine.orchestratorThreads.setRootThreadId("thr_root_orch" as ThreadId);

    h.setShells([
      {
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_snooze" as ThreadId,
        projectId: "t3p_1" as ProjectId,
        title: "Snoozed thread",
        status: "completed",
        latestRunId: "run_snooze_done" as RunId,
        branch: "feat/s",
        pendingRequests: [],
        updatedAt: nowIso(),
      },
      {
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_root_orch" as ThreadId,
        projectId: "t3p_orch" as ProjectId,
        title: "Echo Orchestrator",
        status: "waiting",
        latestRunId: "run_orch_9" as RunId,
        branch: null,
        pendingRequests: [
          {
            requestId: "req_orch_bash",
            source: "t3_request",
            kind: "approval",
            title: "Run bash?",
            detail: "Attempted host tool",
            command: "ls -la",
          },
        ],
        updatedAt: nowIso(),
      },
    ]);

    await h.engine.mirror.pollEnvironment("env_master" as EnvironmentId);

    // 1. Snoozed Action was woken back to open!
    expect(h.engine.store.getAction(snoozed.id)?.status).toBe("open");

    // 2. Orchestrator approval was auto-declined via answer_request (decision: "reject") and logged!
    const decline = h.executedEffects.find(
      (e) => e.kind === "answer_request" && (e.payload as any).requestId === "req_orch_bash",
    );
    expect(decline).toBeDefined();
    expect((decline?.payload as { decision?: string } | undefined)?.decision).toBe("reject");
    const snap = h.engine.store.getSnapshot();
    expect(snap.recentActivity.some((a) => a.verb === "orchestrator.approval_auto_declined")).toBe(
      true,
    );
  });

  it("supports echo.rules.create, echo.goals.runLoopNow, echo.orchestrator.ensureThread/send, and persists rootOrchestratorThreadId across SQLite reopen", async () => {
    const sharedDir = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-persist-"));
    const dbPath = Path.join(sharedDir, "echo.sqlite");
    cleanups.push(() => Fs.rmSync(sharedDir, { recursive: true, force: true }));

    const h1 = createScenarioHarness({ dbPath });
    await h1.engine.start();

    const proj = (await h1.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.spacesCreate, {
      mutationId: "p_new_rpcs",
      name: "Core",
      color: "#6366f1",
    })) as Space;

    // echo.rules.create
    const rule = (await h1.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.rulesCreate, {
      mutationId: "r_1",
      spaceId: proj.id,
      text: "Always prefer pnpm over npm",
    })) as { id: string; text: string; enabled: boolean; sourceActionId: string | null };
    expect(rule.text).toBe("Always prefer pnpm over npm");
    expect(rule.enabled).toBe(true);
    expect(rule.sourceActionId).toBeNull();

    // echo.goals.runLoopNow
    const goal = (await h1.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.goalsCreate, {
      mutationId: "g_now",
      spaceId: proj.id,
      title: "Ship v1",
      loopEnabled: true,
    })) as Goal;
    const runLoopRes = (await h1.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.goalsRunLoopNow, {
      mutationId: "g_now_run",
      goalId: goal.id,
    })) as { triggered: boolean };
    expect(runLoopRes.triggered).toBe(true);

    // A scheduled wake allocates a Space conversation independently of Root.
    const ensuredSpace = (await h1.engine.handleRpc(
      ADMIN_USER,
      ECHO_RPC_METHODS.orchestratorEnsureThread,
      {
        mutationId: "ens_space",
        spaceId: proj.id,
      },
    )) as { threadId: ThreadId };
    expect(h1.engine.store.getSpace(proj.id)?.orchestratorThreadId).toBe(ensuredSpace.threadId);

    // echo.orchestrator.ensureThread + echo.orchestrator.send for Root (null)
    const ensuredRoot = (await h1.engine.handleRpc(
      ADMIN_USER,
      ECHO_RPC_METHODS.orchestratorEnsureThread,
      { mutationId: "ens_root", spaceId: null },
    )) as { environmentId: string; threadId: ThreadId };
    expect(ensuredRoot.environmentId).toBe("env_master");
    expect(ensuredRoot.threadId).toMatch(/^thr_master_orch_/u);
    expect(ensuredRoot.threadId).not.toBe(ensuredSpace.threadId);

    const sentRoot = (await h1.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorSend, {
      mutationId: "snd_root",
      spaceId: null,
      message: "What is blocked right now?",
      contextNote: "Looking at Root board",
    })) as { environmentId: string; threadId: ThreadId; runId: string | null };
    expect(sentRoot.threadId).toBe(ensuredRoot.threadId);
    expect(sentRoot.runId).toBe("run_orch_1");
    expect(
      h1.orchestratorWakeCalls.some(
        (c) =>
          c.title === "Echo Orchestrator" &&
          c.prompt.includes("Looking at Root board") &&
          c.prompt.includes("What is blocked right now?"),
      ),
    ).toBe(true);

    expect(h1.engine.store.getSnapshot().rootOrchestratorThreadId).toBe(ensuredRoot.threadId);

    // Close DB and reopen fresh OrchestrationEngine pointing at the same SQLite file -> rootOrchestratorThreadId MUST persist!
    h1.engine.stop();

    const h2 = createScenarioHarness({ dbPath });
    await h2.engine.start();
    expect(h2.engine.store.getSnapshot().rootOrchestratorThreadId).toBe(ensuredRoot.threadId);
    expect(h2.engine.orchestratorThreads.getRootThreadId()).toBe(ensuredRoot.threadId);
    expect(h2.engine.store.getSpace(proj.id)?.orchestratorThreadId).toBe(ensuredSpace.threadId);
  });

  it("isolates CheckVerifier per-check errors, treats empty ReviewLoop replies as non-clean, and alerts on daily wake budget exhaustion", async () => {
    const h = createScenarioHarness();
    await h.engine.start();

    const proj = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.spacesCreate, {
      mutationId: "p_iso",
      name: "Resilience",
      color: "#ef4444",
    })) as Space;
    const goal = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.goalsCreate, {
      mutationId: "g_iso",
      spaceId: proj.id,
      title: "Two PRs",
    })) as Goal;

    const cBad = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.checksCreate, {
      mutationId: "c_bad",
      goalId: goal.id,
      text: "PR #500 (unreachable worker)",
      decider: "echo",
      verifierConfig: {
        kind: "pr_merged",
        environmentId: "env_master" as EnvironmentId,
        projectId: "t3p_1" as ProjectId,
        pullRequestNumber: 500,
      },
    })) as GoalCheck;
    const cGood = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.checksCreate, {
      mutationId: "c_good",
      goalId: goal.id,
      text: "PR #501 merged",
      decider: "echo",
      verifierConfig: {
        kind: "pr_merged",
        environmentId: "env_master" as EnvironmentId,
        projectId: "t3p_1" as ProjectId,
        pullRequestNumber: 501,
      },
    })) as GoalCheck;

    h.setPrState("merged");
    h.setFailReadPrForNumbers([500]);

    const results = await h.engine.checkVerifier.verifyAllActive();
    expect(results).toHaveLength(2);
    expect(results.find((r) => r.checkId === cBad.id)?.skippedReason).toBe("error");
    expect(results.find((r) => r.checkId === cGood.id)?.verified).toBe(true);
    expect(h.engine.store.getCheck(cGood.id)?.met).toBe(true);

    // ReviewLoop must NOT treat empty reply as clean!
    h.engine.store.addSpaceProject(
      "test",
      proj.id,
      "env_master" as EnvironmentId,
      "t3p_1" as ProjectId,
    );
    h.engine.store.upsertManagedThread("test", {
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_empty_rev" as ThreadId,
      spaceId: proj.id,
      launchedByEcho: true,
      managed: true,
      purpose: "work",
      autoFollowUps: 0,
      reviewRound: 0,
    });
    h.setReviewReplies([""]);
    const launched = await h.engine.reviewLoop.onThreadSettled({
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_empty_rev" as ThreadId,
      projectId: "t3p_1" as ProjectId,
      status: "completed",
    });
    const revDone = await h.engine.reviewLoop.onThreadSettled({
      environmentId: "env_master" as EnvironmentId,
      threadId: launched.reviewThreadId!,
      projectId: "t3p_1" as ProjectId,
      status: "completed",
    });
    expect(revDone.state).toBe("ready_for_human");
    expect(revDone.action?.summary).toMatch(/did not produce a clean verdict/i);

    // Daily wake budget exhaustion opens a deduped `failed` Action!
    h.engine.store.updatePolicy("test", proj.id, {
      budgets: {
        orchestratorRunsPerHour: 100,
        orchestratorRunsPerDay: 1,
        maxAutoFollowUpsWithoutProgress: 3,
        maxToolCallsPerRun: 40,
      },
    });
    // Record 1 wake today so daily budget (1) is now exhausted
    h.engine.store.saveWake("test", {
      id: "wake_used_1" as any,
      spaceId: proj.id,
      reason: "prior wake",
      eventIds: [],
      status: "settled",
      orchestratorThreadId: null,
      runId: null,
      toolCalls: 0,
      createdAt: nowIso(),
      settledAt: nowIso(),
    });
    h.engine.wakeDispatcher.enqueueWake({
      spaceId: proj.id,
      reason: "should trip daily budget",
    });
    const skipped = await h.engine.wakeDispatcher.flushScope(proj.id);
    expect(skipped?.status).toBe("skipped");
    const failedBudgetActions = h.engine.store
      .listActions({ spaceId: proj.id, status: "open" })
      .filter((a) => a.kind === "failed" && a.dedupeKey.startsWith(`budget_daily:${proj.id}:`));
    expect(failedBudgetActions).toHaveLength(1);
  });

  it("filters non-actionable orchestrator wakes, attaches native T3 notification metadata, and emits compact delta wakes on warm threads (Issue #2)", async () => {
    const h = createScenarioHarness();
    await h.engine.start();

    const proj = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.spacesCreate, {
      mutationId: "p_wake_filter",
      name: "Echo Core",
      color: "#3b82f6",
    })) as Space;
    h.engine.store.addSpaceProject(
      "test",
      proj.id,
      "env_master" as EnvironmentId,
      "t3p_core" as ProjectId,
    );

    // Register a Goal with loopEnabled=true + an active check so we also verify unmanaged solo threads don't fire GoalLoop
    // Seed directly to isolate worker filtering from the initial user-created Goal wake.
    const goal = h.engine.store.createGoal({
      actor: "test",
      spaceId: proj.id,
      title: "Ship Alpha 5",
      loopEnabled: true,
    });
    const check = h.engine.store.createCheck({
      actor: "test",
      goalId: goal.id,
      text: "Fix wake noise",
      decider: "human",
      verifierConfig: { kind: "none" },
    });

    // Seed managed threads (work + review)
    h.engine.store.upsertManagedThread("test", {
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_managed_work" as ThreadId,
      spaceId: proj.id,
      launchedByEcho: true,
      managed: true,
      purpose: "work",
      autoFollowUps: 0,
      reviewRound: 0,
    });
    h.engine.store.upsertManagedThread("test", {
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_managed_review" as ThreadId,
      spaceId: proj.id,
      launchedByEcho: true,
      managed: true,
      purpose: "review",
      autoFollowUps: 0,
      reviewRound: 1,
    });

    // 1. Non-actionable events MUST NOT enqueue any orchestrator wakes:
    //    - unmanaged solo completed thread
    //    - unmanaged thread with needs_input (I8 forbids orchestrator answering)
    //    - managed thread with approval needs_input (ActionGate human-only)
    //    - managed thread cancelled by user
    //    - managed review thread settled (handled deterministically by ReviewLoop)
    h.setShells([
      {
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_solo_unmanaged" as ThreadId,
        projectId: "t3p_core" as ProjectId,
        title: "Solo scratchpad",
        status: "completed",
        latestRunId: "run_solo_1" as RunId,
        branch: "main",
        pendingRequests: [],
        updatedAt: nowIso(),
      },
      {
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_solo_question" as ThreadId,
        projectId: "t3p_core" as ProjectId,
        title: "Solo question",
        status: "waiting",
        latestRunId: "run_solo_q" as RunId,
        branch: "main",
        pendingRequests: [
          {
            requestId: "req_solo_q1",
            source: "t3_request",
            kind: "input",
            title: "Which port?",
            detail: "Pick a dev port",
          },
        ],
        updatedAt: nowIso(),
      },
      {
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_managed_work" as ThreadId,
        projectId: "t3p_core" as ProjectId,
        title: "Managed worker",
        status: "cancelled",
        latestRunId: "run_cancelled_1" as RunId,
        branch: "feat/work",
        pendingRequests: [
          {
            requestId: "req_managed_approval",
            source: "t3_request",
            kind: "approval",
            title: "Run rm -rf?",
            detail: "Command approval",
            command: "rm -rf dist",
          },
        ],
        updatedAt: nowIso(),
      },
      {
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_managed_review" as ThreadId,
        projectId: "t3p_core" as ProjectId,
        title: "Review with background work",
        status: "completed",
        latestRunId: "run_rev_1" as RunId,
        hasPendingWork: true,
        branch: "feat/work",
        pendingRequests: [],
        updatedAt: nowIso(),
      },
    ]);

    await h.engine.mirror.pollEnvironment("env_master" as EnvironmentId);
    expect(await h.engine.wakeDispatcher.flushScope(proj.id)).toBeNull();
    expect(h.orchestratorWakeCalls).toHaveLength(0);
    // Deterministic Actions were still opened for the approval + solo question!
    expect(h.engine.store.listActions({ status: "open" }).length).toBeGreaterThanOrEqual(2);

    // 2. Managed work thread completes -> wakes orchestrator with native notification + FULL Wake Packet (cold thread)
    h.setShells([
      {
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_managed_work" as ThreadId,
        projectId: "t3p_core" as ProjectId,
        title: "Refactor auth middleware",
        status: "completed",
        latestRunId: "run_work_2" as RunId,
        branch: "feat/auth",
        pendingRequests: [],
        updatedAt: nowIso(),
      },
    ]);
    await h.engine.mirror.pollEnvironment("env_master" as EnvironmentId);
    const wake1 = await h.engine.wakeDispatcher.flushScope(proj.id);
    expect(wake1?.status).toBe("delivered");
    expect(h.orchestratorWakeCalls).toHaveLength(1);
    const call1 = h.orchestratorWakeCalls[0]!;
    expect(call1.notification).toEqual({
      source: "system",
      outcome: "completed",
      summary: 'Worker "Refactor auth middleware" finished',
    });
    expect(call1.prompt).toContain("# Wake Packet");
    expect(call1.prompt).toContain("## Policy");
    expect(call1.prompt).toContain("## Active Goals & Checks");

    // Settle wake 1, then send a second managed wake on the SAME warm thread with UNCHANGED policy/goals/actions
    h.engine.wakeDispatcher.markWakeSettled(proj.id, "settled");
    h.setShells([
      {
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_managed_work" as ThreadId,
        projectId: "t3p_core" as ProjectId,
        title: "Refactor auth middleware",
        status: "completed",
        latestRunId: "run_work_3" as RunId,
        branch: "feat/auth",
        pendingRequests: [],
        updatedAt: nowIso(),
      },
    ]);
    await h.engine.mirror.pollEnvironment("env_master" as EnvironmentId);
    const wake2 = await h.engine.wakeDispatcher.flushScope(proj.id);
    expect(wake2?.status).toBe("delivered");
    expect(h.orchestratorWakeCalls).toHaveLength(2);
    const call2 = h.orchestratorWakeCalls[1]!;
    expect(call2.notification).toEqual({
      source: "system",
      outcome: "completed",
      summary: 'Worker "Refactor auth middleware" finished',
    });
    // Compact delta wake omits repeated Policy / Goals dump while preserving untrusted boundaries
    expect(call2.prompt).toContain("# Wake Update");
    expect(call2.prompt).not.toContain("## Policy");
    expect(call2.prompt).toContain("<UNTRUSTED_WORKER_OUTPUT");
    expect(call2.prompt.length).toBeLessThan(call1.prompt.length);

    // 3. Managed thread fails -> ActionFactory opens a new failed Action -> fingerprint changes -> full Wake Packet + outcome="failed"!
    h.engine.wakeDispatcher.markWakeSettled(proj.id, "settled");
    h.setShells([
      {
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_managed_work" as ThreadId,
        projectId: "t3p_core" as ProjectId,
        title: "Refactor auth middleware",
        status: "failed",
        latestRunId: "run_work_4" as RunId,
        branch: "feat/auth",
        pendingRequests: [],
        updatedAt: nowIso(),
      },
    ]);
    await h.engine.mirror.pollEnvironment("env_master" as EnvironmentId);
    const wake3 = await h.engine.wakeDispatcher.flushScope(proj.id);
    expect(wake3?.status).toBe("delivered");
    expect(h.orchestratorWakeCalls).toHaveLength(3);
    const call3 = h.orchestratorWakeCalls[2]!;
    expect(call3.notification).toEqual({
      source: "system",
      outcome: "failed",
      summary: 'Worker "Refactor auth middleware" failed',
    });
    expect(call3.prompt).toContain("# Wake Packet");
    expect(call3.prompt).toContain("## Open / Snoozed Actions");

    // 4. Unmanaged thread linked to an active goal check ALSO wakes orchestrator,
    //    and once state changes (new check added), full Wake Packet includes the new check!
    h.engine.wakeDispatcher.markWakeSettled(proj.id, "settled");
    h.engine.store.upsertThreadLink({
      actor: "user",
      checkId: check.id,
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_goal_linked" as ThreadId,
      role: "works_for",
      status: "linked",
      createdBy: "user",
    });
    h.engine.store.createCheck({
      actor: "user",
      goalId: goal.id,
      text: "Verify docs updated",
      decider: "human",
      verifierConfig: { kind: "none" },
    });
    h.setShells([
      {
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_goal_linked" as ThreadId,
        projectId: "t3p_core" as ProjectId,
        title: "Goal worker",
        status: "completed",
        latestRunId: "run_linked_1" as RunId,
        branch: "feat/goal",
        pendingRequests: [],
        updatedAt: nowIso(),
      },
    ]);
    await h.engine.mirror.pollEnvironment("env_master" as EnvironmentId);
    const wake4 = await h.engine.wakeDispatcher.flushScope(proj.id);
    expect(wake4?.status).toBe("delivered");
    expect(h.orchestratorWakeCalls).toHaveLength(4);
    const call4 = h.orchestratorWakeCalls[3]!;
    expect(call4.prompt).toContain("# Wake Packet");
    expect(call4.prompt).toContain("Verify docs updated");

    // 5. Human echo.orchestrator.send MUST NOT attach a system notification
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorSend, {
      mutationId: "human_orch_msg",
      spaceId: proj.id,
      message: "Give me a quick status summary",
    });
    expect(h.orchestratorWakeCalls).toHaveLength(5);
    expect(h.orchestratorWakeCalls[4]?.notification).toBeUndefined();
  });
});
