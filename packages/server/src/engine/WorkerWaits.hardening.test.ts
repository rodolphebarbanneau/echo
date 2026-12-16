// oxlint-disable effecttsgo/node-builtin-import -- Isolated on-disk SQLite test harness.
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import type {
  EffectId,
  EnvironmentId,
  FleetEvent,
  FleetEventId,
  ProjectId,
  RunId,
  SpaceId,
  ThreadId,
} from "@echo/contracts";
import { OrchestrationEngine } from "../api/OrchestrationEngine.ts";
import type { GatewayThreadShell, T3Gateway } from "../fleet/T3Gateway.ts";
import type { EchoHost } from "../host/EchoHost.ts";
import { nowIso } from "../time.ts";

const MASTER_ENV = "env_master" as EnvironmentId;
const PROJECT_ID = "proj_alpha" as ProjectId;
const BETA_PROJECT_ID = "proj_beta" as ProjectId;

const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.useRealTimers();
  while (cleanups.length > 0) cleanups.pop()?.();
});

function reportText(nextSteps: string[], blockers: string[] = []) {
  return (
    "```echo-report\n" +
    JSON.stringify({
      version: 1,
      outcome: blockers.length ? "blocked" : "partial",
      summary: "Structured worker report.",
      changes: [],
      verification: [],
      evidence: [],
      decisions: [],
      blockers: blockers.map((text, idx) => ({
        key: `blk_${idx + 1}`,
        text,
        evidenceKeys: [],
      })),
      nextSteps: nextSteps.map((text, idx) => ({
        key: `step_${idx + 1}`,
        text,
        dependsOn: [],
        evidenceKeys: [],
      })),
    }) +
    "\n```"
  );
}

function createHarness(options?: {
  readonly dbPath?: string;
  readonly tmpDir?: string;
  readonly keepTmpDir?: boolean;
  readonly omitRunId?: boolean;
}) {
  const tmpDir = options?.tmpDir ?? Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-wait-hardening-"));
  let shells: GatewayThreadShell[] = [];
  let launchedSeq = 0;
  let runSeq = 0;
  let wakeSeq = 0;
  let omitRunId = options?.omitRunId ?? false;
  const secrets = new Map<string, string>();
  const wakeCalls: Array<{ prompt: string; threadId: ThreadId | null }> = [];

  const host: EchoHost = {
    echoHome: tmpDir,
    masterEnvironmentId: MASTER_ENV,
    masterLoopbackUrl: "http://127.0.0.1:3773",
    masterVersion: "0.1.16",
    getMasterLoopbackToken: async () => "tok",
    getSecret: async (k) => secrets.get(k) ?? null,
    setSecret: async (k, v) => {
      secrets.set(k, v);
    },
    deleteSecret: async (k) => {
      secrets.delete(k);
    },
    registerOrchestratorMcp: async () => undefined,
    issueMasterPairingCredential: async () => ({
      pairingUrl: "http://127.0.0.1:3773/pair?token=master",
      sessionId: "master_sess",
    }),
    revokeMasterSession: async () => true,
    ensureMasterOrchestratorThread: async (input) => ({
      threadId: (input.existingThreadId ?? "thr_orch_main") as ThreadId,
      projectId: "t3p_orch" as ProjectId,
    }),
  };

  const gateway: T3Gateway = {
    redeemPairingUrl: async () => ({
      environmentId: "env_worker" as EnvironmentId,
      endpointUrl: "http://10.0.0.5:3773",
      name: "Worker",
      sessionToken: "tok_worker",
      scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      t3Version: "0.1.16",
      capabilities: ["threads"],
    }),
    createScopedPairingCredential: async () => ({
      pairingUrl: "http://10.0.0.5:3773/pair#narrow",
      sessionId: "worker_sess",
    }),
    revokeMachineSession: async () => true,
    pollShellDelta: async (envId, cursor) => ({
      environmentId: envId,
      cursor: cursor + 1,
      threads: shells.filter((s) => s.environmentId === envId),
    }),
    readThreadDigest: async (envId, threadId) => ({
      environmentId: envId,
      threadId,
      title: "Worker",
      status: "completed",
      latestReply: "Done",
      pendingRequests: [],
      changedFiles: [],
      pullRequests: [],
    }),
    readThreadDiff: async () => ({
      repository: "org/app",
      fromBranch: "feat",
      toBranch: "main",
      additions: 1,
      deletions: 0,
      files: [],
      patch: "",
      truncated: false,
    }),
    readPullRequest: async (_envId, _projId, prNumber) => ({
      number: prNumber,
      repository: "org/app",
      title: `PR #${prNumber}`,
      state: "open",
      headSha: "1234567890",
      baseBranch: "main",
      url: `https://github.com/org/app/pull/${prNumber}`,
      checks: [],
      allChecksGreen: true,
    }),
    checkFileExists: async () => true,
    runApprovedCommand: async () => ({
      exitCode: 0,
      stdout: "PASS",
      stderr: "",
      cwd: "/test",
      durationMs: 1,
      error: null,
    }),
    executeEffect: async (eff) => {
      if (eff.kind === "launch_thread") {
        launchedSeq += 1;
        runSeq += 1;
        return {
          threadId: `thr_launched_${launchedSeq}` as ThreadId,
          ...(omitRunId ? {} : { runId: `run_launched_${runSeq}` as RunId }),
        };
      }
      if (eff.kind === "send_message") {
        runSeq += 1;
        return omitRunId ? {} : { runId: `run_sent_${runSeq}` as RunId };
      }
      return {};
    },
    sendMasterOrchestratorWake: async (input) => {
      wakeSeq += 1;
      wakeCalls.push({ prompt: input.prompt, threadId: input.orchestratorThreadId });
      return {
        threadId: (input.orchestratorThreadId ?? "thr_orch_main") as ThreadId,
        runId: `run_orch_${wakeSeq}` as RunId,
      };
    },
  };

  const engine = new OrchestrationEngine({
    host,
    gateway,
    ...(options?.dbPath ? { dbPath: options.dbPath } : {}),
    disableBackgroundTimers: true,
    wakeCoalesceMs: 60_000,
    wakeMaxCoalesceMs: 60_000,
  });

  cleanups.push(() => {
    try {
      engine.stop();
    } catch {
      // ignore already closed
    }
    if (!options?.keepTmpDir) Fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  let started = false;
  const makeSpace = async (name = "Hardening Space") => {
    if (!started) {
      await engine.start();
      started = true;
    }
    const space = engine.store.createSpace({ actor: "test", name, color: "#3b82f6" });
    engine.store.updatePolicy("test", space.id, {
      handleSmallThings: true,
      reviewEnabled: false,
    });
    engine.store.addSpaceProject("test", space.id, MASTER_ENV, PROJECT_ID);
    return space;
  };

  const registerWorkerThread = (spaceId: SpaceId, threadId: ThreadId) => {
    engine.store.assignThread("test", {
      environmentId: MASTER_ENV,
      threadId,
      spaceId,
      mode: "bind",
    });
    engine.store.upsertManagedThread("test", {
      environmentId: MASTER_ENV,
      threadId,
      spaceId,
      launchedByEcho: true,
      managed: true,
      purpose: "work",
      autoFollowUps: 0,
      reviewRound: 0,
    });
    const owner = engine.store.getThreadAssignment(MASTER_ENV, threadId)!;
    engine.store.workerCapture.register(owner, true);
    return owner;
  };

  const captureReport = (input: {
    spaceId: SpaceId;
    threadId: ThreadId;
    runId: RunId;
    title: string;
    reply: string;
    eventId?: FleetEventId;
    projectId?: ProjectId;
    status?: string;
    nativeStatus?: string;
    captureState?: string;
    stopActor?: string;
  }) => {
    const owner = engine.store.getThreadAssignment(MASTER_ENV, input.threadId)!;
    const eventId = (input.eventId ?? `ev_${input.threadId}_${input.runId}`) as FleetEventId;
    const event: FleetEvent = {
      id: eventId,
      type: "run_settled",
      environmentId: MASTER_ENV,
      threadId: input.threadId,
      runId: input.runId,
      dedupeKey: eventId,
      observedAt: nowIso(),
      processedAt: null,
      payload: {
        spaceId: input.spaceId,
        assignmentRevision: owner.revision,
        status: input.status ?? "completed",
        ...(input.nativeStatus ? { nativeStatus: input.nativeStatus } : {}),
        ...(input.captureState ? { captureState: input.captureState } : {}),
        ...(input.stopActor ? { stopActor: input.stopActor } : {}),
        projectId: input.projectId ?? PROJECT_ID,
        latestReply: input.reply,
      },
    };
    engine.store.recordFleetEvent(event);
    engine.wakeDispatcher.inbox.capture(input.spaceId, event, input.title);
    return eventId;
  };

  const callTool = async (
    spaceId: SpaceId,
    name: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
    const binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(spaceId);
    const result = await engine.mcpServer.callTool(binding, name, args);
    return result as Record<string, unknown>;
  };

  const makeShell = (
    overrides: Partial<GatewayThreadShell> & { threadId: ThreadId },
  ): GatewayThreadShell => ({
    environmentId: MASTER_ENV,
    projectId: PROJECT_ID,
    title: "Worker Thread",
    status: "working",
    latestRunId: null,
    activeRunId: null,
    hasPendingWork: false,
    branch: null,
    pendingRequests: [],
    pendingRequestsComplete: true,
    updatedAt: nowIso(),
    ...overrides,
  });

  const setShells = async (next: GatewayThreadShell[]) => {
    shells = next;
    await engine.mirror.pollEnvironment(MASTER_ENV);
  };

  const refreshMasterHeartbeat = () => {
    const env = engine.store.fleet.getEnvironment(MASTER_ENV)!;
    engine.store.fleet.saveEnvironment("test", {
      ...env,
      status: "connected",
      lastSeenAt: nowIso(),
    });
  };

  const settleAnyInFlight = async (spaceId: SpaceId) => {
    await expect
      .poll(() => engine.wakeDispatcher.getActiveWake(spaceId)?.status ?? "none")
      .not.toBe("queued");
    const active = engine.wakeDispatcher.getActiveWake(spaceId);
    if (active && active.status === "delivered") {
      engine.wakeDispatcher.markWakeSettled(spaceId, "settled", active.runId ?? undefined);
      return active;
    }
    return null;
  };

  const flushAndSettleWake = async (spaceId: SpaceId) => {
    const existing = await settleAnyInFlight(spaceId);
    if (existing) return existing;
    const wake = await engine.wakeDispatcher.flushScope(spaceId, true);
    if (wake && wake.status === "delivered") {
      engine.wakeDispatcher.markWakeSettled(spaceId, "settled", wake.runId ?? undefined);
    }
    return wake;
  };

  const deliverWake = async (spaceId: SpaceId) => {
    await expect
      .poll(() => engine.wakeDispatcher.getActiveWake(spaceId)?.status ?? "none")
      .not.toBe("queued");
    const active = engine.wakeDispatcher.getActiveWake(spaceId);
    if (active && active.status === "delivered") return active;
    return engine.wakeDispatcher.flushScope(spaceId, true);
  };

  return {
    engine,
    tmpDir,
    wakeCalls,
    setOmitRunId: (v: boolean) => {
      omitRunId = v;
    },
    makeSpace,
    registerWorkerThread,
    captureReport,
    callTool,
    makeShell,
    setShells,
    refreshMasterHeartbeat,
    deliverWake,
    settleAnyInFlight,
    flushAndSettleWake,
  };
}

describe("WorkerWaits hardening (#18 findings 1, 2, 7)", () => {
  it("expires an unmatched send after later runs and rejects another wait on the same send", async () => {
    vi.useFakeTimers();
    vi.setSystemTime("2026-06-02T10:00:00.000Z");
    const h = createHarness();
    const space = await h.makeSpace("Uncorrelated Space");
    const inbox = h.engine.wakeDispatcher.inbox;

    const srcThread = "thr_src_1" as ThreadId;
    h.registerWorkerThread(space.id, srcThread);
    const resId = h.captureReport({
      spaceId: space.id,
      threadId: srcThread,
      runId: "run_src_1" as RunId,
      title: "Report A",
      reply: reportText(["Finalize release checklist."]),
    });
    await h.deliverWake(space.id);

    // Launch worker thread with known project, then send an uncorrelated message (run_id IS NULL).
    const launchRes = (await h.callTool(space.id, "echo_launch_thread", {
      environmentId: MASTER_ENV,
      projectId: PROJECT_ID,
      prompt: "Initial worker turn.",
      purpose: "work",
      idempotencyKey: "k_f1_launch",
    })) as { effectId: EffectId; threadId: ThreadId };
    const workerThread = launchRes.threadId;

    h.setOmitRunId(true);
    const send1 = (await h.callTool(space.id, "echo_send_message", {
      environmentId: MASTER_ENV,
      threadId: workerThread,
      message: "Check schema compatibility.",
      idempotencyKey: "k_f1_send_1",
    })) as { effectId: EffectId };
    const receipt1 = h.engine.store.database.db
      .prepare("SELECT run_id FROM worker_command_receipt WHERE effect_id=?")
      .get(send1.effectId) as { run_id: string | null };
    expect(receipt1.run_id).toBeNull();

    let rep = inbox.read(space.id, resId);
    const task = rep.items.find((i) => i.kind === "task")!;
    await h.callTool(space.id, "echo_account_item", {
      resultId: resId,
      itemId: task.id,
      outcome: "waiting",
      reference: send1.effectId,
      revision: rep.revision,
      reason: "Waiting on uncorrelated send_message follow-up run.",
      idempotencyKey: "k_f1_wait_1",
    });
    rep = inbox.read(space.id, resId);
    await h.callTool(space.id, "echo_account_item", {
      resultId: resId,
      itemId: "review",
      outcome: "handled",
      revision: rep.revision,
      reason: "Reviewed report after waiting on uncorrelated follow-up.",
      idempotencyKey: "k_f1_rev_1",
    });
    await h.settleAnyInFlight(space.id);

    // Another command is dispatched later and runs on the same thread (keeping thread busy!).
    vi.advanceTimersByTime(2 * 60_000);
    h.setOmitRunId(false);
    const send2 = (await h.callTool(space.id, "echo_send_message", {
      environmentId: MASTER_ENV,
      threadId: workerThread,
      message: "Unrelated second turn on same thread.",
      idempotencyKey: "k_f1_send_2",
    })) as { effectId: EffectId };
    const run2 = (
      h.engine.store.database.db
        .prepare("SELECT run_id FROM worker_command_receipt WHERE effect_id=?")
        .get(send2.effectId) as { run_id: RunId }
    ).run_id;
    await h.setShells([
      h.makeShell({
        threadId: workerThread,
        status: "working",
        activeRunId: run2,
        latestRunId: run2,
      }),
    ]);

    // Advance past 15m while the thread is still busy with run2 (uncorrelated to send1).
    vi.advanceTimersByTime(14 * 60_000);
    h.refreshMasterHeartbeat();
    inbox.recover();

    rep = inbox.read(space.id, resId);
    expect(rep.items.find((i) => i.id === task.id)?.disposition).toBeUndefined();
    const missingReviews = rep.items.filter((i) => i.id.startsWith("wait_review_"));
    expect(missingReviews).toHaveLength(1);
    expect(missingReviews[0]!.text).toContain("15 minutes");

    // Mark the missing review handled, then try to re-wait on the overdue dead effectId while thread is busy -> REJECTED!
    await h.callTool(space.id, "echo_account_item", {
      resultId: resId,
      itemId: missingReviews[0]!.id,
      outcome: "handled",
      revision: rep.revision,
      reason: "Inspected the worker thread after missing timeout review.",
      idempotencyKey: "k_f1_handle_missing",
    });
    rep = inbox.read(space.id, resId);
    await expect(
      h.callTool(space.id, "echo_account_item", {
        resultId: resId,
        itemId: task.id,
        outcome: "waiting",
        reference: send1.effectId,
        revision: rep.revision,
        reason: "Trying to re-wait on overdue dead effect while thread is busy.",
        idempotencyKey: "k_f1_rewait_dead",
      }),
    ).rejects.toThrow("already timed out, failed, or could not be captured");

    // Even a separate report cannot start a brand-new wait on overdue uncorrelated send1 while another turn runs.
    const srcThread2 = "thr_src_2" as ThreadId;
    h.registerWorkerThread(space.id, srcThread2);
    const resId2 = h.captureReport({
      spaceId: space.id,
      threadId: srcThread2,
      runId: "run_src_2" as RunId,
      title: "Report B",
      reply: reportText(["Follow up after schema check."]),
    });
    const rep2 = inbox.read(space.id, resId2);
    const task2 = rep2.items.find((i) => i.kind === "task")!;
    await expect(
      h.callTool(space.id, "echo_account_item", {
        resultId: resId2,
        itemId: task2.id,
        outcome: "waiting",
        reference: send1.effectId,
        revision: rep2.revision,
        reason: "Second report attempting to wait on dead overdue effect.",
        idempotencyKey: "k_f1_other_report_dead",
      }),
    ).rejects.toThrow("already timed out, failed, or could not be captured");
  });

  it("bounds waits on continuously busy threads while allowing a single 16-minute turn", async () => {
    vi.useFakeTimers();
    vi.setSystemTime("2026-06-02T11:00:00.000Z");
    const h = createHarness({ omitRunId: true });
    const space = await h.makeSpace("Busy Ceiling Space");
    const inbox = h.engine.wakeDispatcher.inbox;

    const srcThread = "thr_busy_src" as ThreadId;
    h.registerWorkerThread(space.id, srcThread);
    const resId = h.captureReport({
      spaceId: space.id,
      threadId: srcThread,
      runId: "run_busy_src" as RunId,
      title: "Busy source",
      reply: reportText(["Proceed once long worker run finishes."]),
    });
    await h.deliverWake(space.id);

    const launchRes = (await h.callTool(space.id, "echo_launch_thread", {
      environmentId: MASTER_ENV,
      projectId: PROJECT_ID,
      prompt: "Long stock-T3 turn.",
      purpose: "work",
      idempotencyKey: "k_busy_launch",
    })) as { effectId: EffectId; threadId: ThreadId };

    let rep = inbox.read(space.id, resId);
    const task = rep.items.find((i) => i.kind === "task")!;
    await h.callTool(space.id, "echo_account_item", {
      resultId: resId,
      itemId: task.id,
      outcome: "waiting",
      reference: launchRes.effectId,
      revision: rep.revision,
      reason: "Waiting on long uncorrelated stock-T3 worker turn.",
      idempotencyKey: "k_busy_wait",
    });
    rep = inbox.read(space.id, resId);
    await h.callTool(space.id, "echo_account_item", {
      resultId: resId,
      itemId: "review",
      outcome: "handled",
      revision: rep.revision,
      reason: "Reviewed busy report after linking wait.",
      idempotencyKey: "k_busy_rev",
    });
    await h.settleAnyInFlight(space.id);

    // Thread is busy with one untagged run (could be the launch turn itself).
    await h.setShells([
      h.makeShell({
        threadId: launchRes.threadId,
        status: "working",
        activeRunId: "run_stock_long" as RunId,
        latestRunId: "run_stock_long" as RunId,
      }),
    ]);

    // At 16m with no evidence of a subsequent run, do NOT prematurely time out.
    vi.advanceTimersByTime(16 * 60_000);
    h.refreshMasterHeartbeat();
    inbox.recover();
    expect(inbox.read(space.id, resId).items.find((i) => i.id === task.id)?.disposition?.kind).toBe(
      "waiting",
    );

    // At 31m (past uncorrelated ceiling), release with missing review so it can never stall endlessly.
    vi.advanceTimersByTime(15 * 60_000);
    h.refreshMasterHeartbeat();
    inbox.recover();
    rep = inbox.read(space.id, resId);
    expect(rep.items.find((i) => i.id === task.id)?.disposition).toBeUndefined();
    expect(rep.items.filter((i) => i.id.startsWith("wait_review_"))).toHaveLength(1);
  });

  it("keeps distinct reviews for lost and failed runs without resetting attempts on each wait", async () => {
    vi.useFakeTimers();
    vi.setSystemTime("2026-06-02T12:00:00.000Z");
    const h = createHarness();
    const space = await h.makeSpace("Collision & Churn Space");
    const inbox = h.engine.wakeDispatcher.inbox;
    h.engine.store.addSpaceProject("test", space.id, MASTER_ENV, BETA_PROJECT_ID);

    const srcThread = "thr_col_src" as ThreadId;
    const srcThread2 = "thr_col_src_2" as ThreadId;
    const srcThread3 = "thr_col_src_3" as ThreadId;
    h.registerWorkerThread(space.id, srcThread);
    h.registerWorkerThread(space.id, srcThread2);
    h.registerWorkerThread(space.id, srcThread3);
    const resId = h.captureReport({
      spaceId: space.id,
      threadId: srcThread,
      runId: "run_col_src" as RunId,
      title: "Collision source",
      reply: reportText(["Follow up after beta check."]),
    });
    const resId2 = h.captureReport({
      spaceId: space.id,
      threadId: srcThread2,
      runId: "run_col_src_2" as RunId,
      title: "Churn source",
      reply: reportText(["Second task for churn bound."]),
    });
    const resId3 = h.captureReport({
      spaceId: space.id,
      threadId: srcThread3,
      runId: "run_col_src_3" as RunId,
      title: "Total cap source",
      reply: reportText(["Third task for total wait cap."]),
    });
    await h.deliverWake(space.id);

    const launchRes = (await h.callTool(space.id, "echo_launch_thread", {
      environmentId: MASTER_ENV,
      projectId: BETA_PROJECT_ID,
      prompt: "Active beta check.",
      purpose: "work",
      idempotencyKey: "k_col_launch",
    })) as { effectId: EffectId; threadId: ThreadId };
    const run1 = (
      h.engine.store.database.db
        .prepare("SELECT run_id FROM worker_command_receipt WHERE effect_id=?")
        .get(launchRes.effectId) as { run_id: RunId }
    ).run_id;

    let rep = inbox.read(space.id, resId);
    const task1 = rep.items.find((i) => i.text.includes("beta check"))!;
    let rep2 = inbox.read(space.id, resId2);
    const task2 = rep2.items.find((i) => i.text.includes("churn bound"))!;
    let rep3 = inbox.read(space.id, resId3);
    const task3 = rep3.items.find((i) => i.text.includes("total wait cap"))!;

    // 1) Wait task1 on run1 -> unlink project -> "lost" review added -> handle review -> re-link -> re-wait -> fail run1 -> "failed" review MUST be added!
    await h.callTool(space.id, "echo_account_item", {
      resultId: resId,
      itemId: task1.id,
      outcome: "waiting",
      reference: launchRes.effectId,
      revision: rep.revision,
      reason: "Waiting on beta project check run.",
      idempotencyKey: "k_col_wait_1",
    });
    rep = inbox.read(space.id, resId);
    await h.callTool(space.id, "echo_account_item", {
      resultId: resId,
      itemId: "review",
      outcome: "handled",
      revision: rep.revision,
      reason: "Reviewed collision source after waiting.",
      idempotencyKey: "k_col_rev_1",
    });

    // Put task2 into its initial wait before settling the wake so neither report has an in-flight wake during recover().
    const launch2 = (await h.callTool(space.id, "echo_launch_thread", {
      environmentId: MASTER_ENV,
      projectId: BETA_PROJECT_ID,
      prompt: "Active churn run.",
      purpose: "work",
      idempotencyKey: "k_churn_launch",
    })) as { effectId: EffectId; threadId: ThreadId };
    await h.callTool(space.id, "echo_account_item", {
      resultId: resId2,
      itemId: task2.id,
      outcome: "waiting",
      reference: launch2.effectId,
      revision: rep2.revision,
      reason: "First wait on churn test run.",
      idempotencyKey: "k_churn_w1",
    });
    rep2 = inbox.read(space.id, resId2);
    await h.callTool(space.id, "echo_account_item", {
      resultId: resId2,
      itemId: "review",
      outcome: "handled",
      revision: rep2.revision,
      reason: "Reviewed churn source after waiting.",
      idempotencyKey: "k_churn_rev_1",
    });

    // Handle review on resId3 and start wait 1 of 3 on resId3 before settling wake.
    const capLaunch1 = (await h.callTool(space.id, "echo_launch_thread", {
      environmentId: MASTER_ENV,
      projectId: PROJECT_ID,
      prompt: "Cap run 1.",
      purpose: "work",
      idempotencyKey: "k_cap_l1",
    })) as { effectId: EffectId; threadId: ThreadId };
    const capRun1 = (
      h.engine.store.database.db
        .prepare("SELECT run_id FROM worker_command_receipt WHERE effect_id=?")
        .get(capLaunch1.effectId) as { run_id: RunId }
    ).run_id;
    await h.callTool(space.id, "echo_account_item", {
      resultId: resId3,
      itemId: task3.id,
      outcome: "waiting",
      reference: capLaunch1.effectId,
      revision: rep3.revision,
      reason: "First wait toward per-item total wait cap.",
      idempotencyKey: "k_cap_w1",
    });
    rep3 = inbox.read(space.id, resId3);
    await h.callTool(space.id, "echo_account_item", {
      resultId: resId3,
      itemId: "review",
      outcome: "handled",
      revision: rep3.revision,
      reason: "Reviewed total cap source after first wait.",
      idempotencyKey: "k_cap_rev",
    });

    await h.settleAnyInFlight(space.id);

    // Unlink beta project -> releases BOTH resId (task1) and resId2 (task2) with "lost" reviews!
    h.engine.store.removeSpaceProject("test", space.id, MASTER_ENV, BETA_PROJECT_ID);
    inbox.recover();
    rep = inbox.read(space.id, resId);
    expect(rep.items.find((i) => i.id === task1.id)?.disposition).toBeUndefined();
    const lostReview = rep.items.find((i) => i.id.startsWith("wait_review_"))!;
    expect(lostReview.text).toContain("Access to the waited run");

    await h.callTool(space.id, "echo_account_item", {
      resultId: resId,
      itemId: lostReview.id,
      outcome: "handled",
      revision: rep.revision,
      reason: "Confirmed temporary project unlink before relinking.",
      idempotencyKey: "k_col_handle_lost",
    });
    h.engine.store.addSpaceProject("test", space.id, MASTER_ENV, BETA_PROJECT_ID);
    rep = inbox.read(space.id, resId);
    await h.callTool(space.id, "echo_account_item", {
      resultId: resId,
      itemId: task1.id,
      outcome: "waiting",
      reference: launchRes.effectId,
      revision: rep.revision,
      reason: "Re-waiting on active beta run after project relink.",
      idempotencyKey: "k_col_wait_2",
    });

    // Fail run1 -> distinct "failed" review MUST appear (not dropped by ID collision with handled "lost" review).
    h.captureReport({
      spaceId: space.id,
      threadId: launchRes.threadId,
      runId: run1,
      projectId: BETA_PROJECT_ID,
      title: "Beta worker",
      status: "failed",
      nativeStatus: "failed",
      reply: "Build failed.",
    });
    rep = inbox.read(space.id, resId);
    const reviews = rep.items.filter((i) => i.id.startsWith("wait_review_"));
    expect(reviews).toHaveLength(2);
    expect(reviews.some((r) => r.text.includes("Access to the waited run"))).toBe(true);
    expect(reviews.some((r) => r.text.includes("failed") && !r.disposition)).toBe(true);

    // 2) Same-target repeated "lost" churn on task2 (resId2): 2nd "lost" emits disambiguated review, 3rd wait on same run is rejected!
    rep2 = inbox.read(space.id, resId2);
    const churnLost1 = rep2.items.find(
      (i) => i.id.startsWith("wait_review_") && !i.disposition && i.text.includes("Access"),
    )!;
    expect(churnLost1).toBeDefined();
    await h.callTool(space.id, "echo_account_item", {
      resultId: resId2,
      itemId: churnLost1.id,
      outcome: "handled",
      revision: rep2.revision,
      reason: "Handled first lost review before relinking project.",
      idempotencyKey: "k_churn_h1",
    });

    // Simulate 1 stalled attempt on report, then verify re-waiting does NOT reset attempts!
    h.engine.store.database.db
      .prepare("UPDATE worker_result SET attempts=1 WHERE id=?")
      .run(resId2);
    rep2 = inbox.read(space.id, resId2);
    await h.callTool(space.id, "echo_account_item", {
      resultId: resId2,
      itemId: task2.id,
      outcome: "waiting",
      reference: launch2.effectId,
      revision: rep2.revision,
      reason: "Second wait on same run after project relink.",
      idempotencyKey: "k_churn_w2",
    });
    expect(inbox.read(space.id, resId2).attempts).toBe(1);

    // Second "lost" release preserves attempts AND adds a new disambiguated review (_2).
    h.engine.store.removeSpaceProject("test", space.id, MASTER_ENV, BETA_PROJECT_ID);
    inbox.recover();
    rep2 = inbox.read(space.id, resId2);
    expect(rep2.attempts).toBe(1);
    const churnLost2 = rep2.items.find((i) => i.id === `${churnLost1.id}_2` && !i.disposition);
    expect(churnLost2).toBeDefined();

    // Re-link and attempt 3rd wait on the exact same run -> REJECTED!
    h.engine.store.addSpaceProject("test", space.id, MASTER_ENV, BETA_PROJECT_ID);
    await expect(
      h.callTool(space.id, "echo_account_item", {
        resultId: resId2,
        itemId: task2.id,
        outcome: "waiting",
        reference: launch2.effectId,
        revision: rep2.revision,
        reason: "Third wait on same target should hit churn limit.",
        idempotencyKey: "k_churn_w3",
      }),
    ).rejects.toThrow("Wait limit reached for this run");

    // 3) Per-item total wait cap across different arriving runs (3 waits allowed, 4th rejected).
    h.captureReport({
      spaceId: space.id,
      threadId: capLaunch1.threadId,
      runId: capRun1,
      title: "Cap run 1",
      reply: "Done 1.",
    });
    for (let idx = 2; idx <= 3; idx += 1) {
      const capLaunch = (await h.callTool(space.id, "echo_launch_thread", {
        environmentId: MASTER_ENV,
        projectId: PROJECT_ID,
        prompt: `Cap run ${idx}.`,
        purpose: "work",
        idempotencyKey: `k_cap_l${idx}`,
      })) as { effectId: EffectId; threadId: ThreadId };
      const capRun = (
        h.engine.store.database.db
          .prepare("SELECT run_id FROM worker_command_receipt WHERE effect_id=?")
          .get(capLaunch.effectId) as { run_id: RunId }
      ).run_id;
      rep3 = inbox.read(space.id, resId3);
      await h.callTool(space.id, "echo_account_item", {
        resultId: resId3,
        itemId: task3.id,
        outcome: "waiting",
        reference: capLaunch.effectId,
        revision: rep3.revision,
        reason: `Wait ${idx} toward per-item total wait cap.`,
        idempotencyKey: `k_cap_w${idx}`,
      });
      h.captureReport({
        spaceId: space.id,
        threadId: capLaunch.threadId,
        runId: capRun,
        title: `Cap run ${idx}`,
        reply: `Done ${idx}.`,
      });
    }
    const capLaunch4 = (await h.callTool(space.id, "echo_launch_thread", {
      environmentId: MASTER_ENV,
      projectId: PROJECT_ID,
      prompt: "Cap run 4.",
      purpose: "work",
      idempotencyKey: "k_cap_l4",
    })) as { effectId: EffectId; threadId: ThreadId };
    rep3 = inbox.read(space.id, resId3);
    await expect(
      h.callTool(space.id, "echo_account_item", {
        resultId: resId3,
        itemId: task3.id,
        outcome: "waiting",
        reference: capLaunch4.effectId,
        revision: rep3.revision,
        reason: "Fourth wait on same item should hit total wait cap.",
        idempotencyKey: "k_cap_w4",
      }),
    ).rejects.toThrow("Wait limit reached for this item");
  });

  it("releases waits on confirmed terminal evidence even when missing runs cannot be inspected", async () => {
    vi.useFakeTimers();
    vi.setSystemTime("2026-06-02T13:00:00.000Z");
    const h = createHarness();
    const space = await h.makeSpace("Terminal Proof Space");
    const inbox = h.engine.wakeDispatcher.inbox;

    const setupWait = async (suffix: string) => {
      const srcThread = `thr_f2_src_${suffix}` as ThreadId;
      h.registerWorkerThread(space.id, srcThread);
      const resId = h.captureReport({
        spaceId: space.id,
        threadId: srcThread,
        runId: `run_f2_src_${suffix}` as RunId,
        title: `Source ${suffix}`,
        reply: reportText([`Task ${suffix}.`]),
      });
      await h.deliverWake(space.id);
      const launchRes = (await h.callTool(space.id, "echo_launch_thread", {
        environmentId: MASTER_ENV,
        projectId: PROJECT_ID,
        prompt: `Run ${suffix}`,
        purpose: "work",
        idempotencyKey: `k_f2_l_${suffix}`,
      })) as { effectId: EffectId; threadId: ThreadId };
      const runId = (
        h.engine.store.database.db
          .prepare("SELECT run_id FROM worker_command_receipt WHERE effect_id=?")
          .get(launchRes.effectId) as { run_id: RunId }
      ).run_id;
      let rep = inbox.read(space.id, resId);
      const task = rep.items.find((i) => i.kind === "task")!;
      await h.callTool(space.id, "echo_account_item", {
        resultId: resId,
        itemId: task.id,
        outcome: "waiting",
        reference: launchRes.effectId,
        revision: rep.revision,
        reason: `Waiting on terminal test run ${suffix}.`,
        idempotencyKey: `k_f2_w_${suffix}`,
      });
      rep = inbox.read(space.id, resId);
      await h.callTool(space.id, "echo_account_item", {
        resultId: resId,
        itemId: "review",
        outcome: "handled",
        revision: rep.revision,
        reason: `Reviewed source ${suffix} after waiting.`,
        idempotencyKey: `k_f2_r_${suffix}`,
      });
      await h.settleAnyInFlight(space.id);
      return { resId, taskId: task.id, threadId: launchRes.threadId, runId };
    };

    const unavailCase = await setupWait("unavail");
    const stopCase = await setupWait("stop");
    const failedCapCase = await setupWait("failed_cap");
    const shellFailCase = await setupWait("shell_fail");

    // 1) capture_state='unavailable' with event_id=NULL while a newer turn (run_newer) keeps hasPendingWork=true & canInspectMissingRun=false!
    const unavailOwner = h.engine.store.getThreadAssignment(MASTER_ENV, unavailCase.threadId)!;
    h.engine.store.database.db
      .prepare(
        `INSERT OR REPLACE INTO worker_capture
         (environment_id,thread_id,assignment_revision,run_id,space_id,role,project_id,observed_at,capture_state,attempts)
         VALUES (?,?,?,?,?,?,?,?,'unavailable',3)`,
      )
      .run(
        MASTER_ENV,
        unavailCase.threadId,
        unavailOwner.revision,
        unavailCase.runId,
        space.id,
        "work",
        PROJECT_ID,
        nowIso(),
      );

    // 2) stop_actor persisted with no worker_result and NO shell (simulates post-restart before mirror poll -> canInspectMissingRun=false).
    const stopOwner = h.engine.store.getThreadAssignment(MASTER_ENV, stopCase.threadId)!;
    h.engine.store.database.db
      .prepare(
        `INSERT OR REPLACE INTO worker_capture
         (environment_id,thread_id,assignment_revision,run_id,space_id,role,project_id,observed_at,capture_state,stop_actor)
         VALUES (?,?,?,?,?,?,?,?,'missing','user')`,
      )
      .run(
        MASTER_ENV,
        stopCase.threadId,
        stopOwner.revision,
        stopCase.runId,
        space.id,
        "work",
        PROJECT_ID,
        nowIso(),
      );

    // 3) native_status='failed' persisted with no worker_result and NO shell.
    const failOwner = h.engine.store.getThreadAssignment(MASTER_ENV, failedCapCase.threadId)!;
    h.engine.store.database.db
      .prepare(
        `INSERT OR REPLACE INTO worker_capture
         (environment_id,thread_id,assignment_revision,run_id,space_id,role,project_id,observed_at,capture_state,native_status)
         VALUES (?,?,?,?,?,?,?,?,'missing','failed')`,
      )
      .run(
        MASTER_ENV,
        failedCapCase.threadId,
        failOwner.revision,
        failedCapCase.runId,
        space.id,
        "work",
        PROJECT_ID,
        nowIso(),
      );

    // 4) Exact-run shell failure while hasPendingWork=true (canInspectMissingRun=false).
    await h.setShells([
      h.makeShell({
        threadId: unavailCase.threadId,
        status: "working",
        activeRunId: "run_newer" as RunId,
        latestRunId: "run_newer" as RunId,
        hasPendingWork: true,
        mayHaveHeldRuns: true,
      }),
      h.makeShell({
        threadId: shellFailCase.threadId,
        status: "failed",
        nativeStatus: "failed",
        latestRunId: shellFailCase.runId,
        activeRunId: null,
        hasPendingWork: true,
      }),
    ]);

    expect(
      h.engine.wakeDispatcher.canInspectMissingRun(
        MASTER_ENV,
        unavailCase.threadId,
        unavailCase.runId,
      ),
    ).toBe(false);
    expect(
      h.engine.wakeDispatcher.canInspectMissingRun(
        MASTER_ENV,
        shellFailCase.threadId,
        shellFailCase.runId,
      ),
    ).toBe(false);

    inbox.recover();

    const unavailRep = inbox.read(space.id, unavailCase.resId);
    expect(unavailRep.items.find((i) => i.id === unavailCase.taskId)?.disposition).toBeUndefined();
    expect(unavailRep.items.find((i) => i.id.startsWith("wait_review_"))?.text).toContain(
      "could not be captured",
    );

    const stopRep = inbox.read(space.id, stopCase.resId);
    expect(stopRep.items.find((i) => i.id === stopCase.taskId)?.disposition).toBeUndefined();
    expect(stopRep.items.find((i) => i.id.startsWith("wait_review_"))?.text).toContain("cancelled");

    const failCapRep = inbox.read(space.id, failedCapCase.resId);
    expect(
      failCapRep.items.find((i) => i.id === failedCapCase.taskId)?.disposition,
    ).toBeUndefined();
    expect(failCapRep.items.find((i) => i.id.startsWith("wait_review_"))?.text).toContain("failed");

    const shellFailRep = inbox.read(space.id, shellFailCase.resId);
    expect(
      shellFailRep.items.find((i) => i.id === shellFailCase.taskId)?.disposition,
    ).toBeUndefined();
    expect(shellFailRep.items.find((i) => i.id.startsWith("wait_review_"))?.text).toContain(
      "failed",
    );
  });

  it("rejects terminal runs without receipts and rechecks the linked Project after restart", async () => {
    const tmpDir = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-wait-f7-"));
    const dbPath = Path.join(tmpDir, "echo.sqlite");
    cleanups.push(() => Fs.rmSync(tmpDir, { recursive: true, force: true }));

    const h1 = createHarness({ dbPath, tmpDir, keepTmpDir: true });
    const space = await h1.makeSpace("Documentation");
    const inbox1 = h1.engine.wakeDispatcher.inbox;
    h1.engine.store.addSpaceProject("test", space.id, MASTER_ENV, BETA_PROJECT_ID);

    const srcThread = "thr_f7_src" as ThreadId;
    const srcThreadBefore = "thr_f7_src_before" as ThreadId;
    const extThread = "thr_f7_ext" as ThreadId;
    h1.registerWorkerThread(space.id, srcThread);
    h1.registerWorkerThread(space.id, srcThreadBefore);
    h1.registerWorkerThread(space.id, extThread);

    const resId = h1.captureReport({
      spaceId: space.id,
      threadId: srcThread,
      runId: "run_f7_src" as RunId,
      title: "Release checklist",
      reply: reportText([
        "Task waiting on external run.",
        "Task waiting on beta send_message after restart.",
      ]),
    });
    const resBeforeId = h1.captureReport({
      spaceId: space.id,
      threadId: srcThreadBefore,
      runId: "run_f7_src_before" as RunId,
      title: "Preflight checks before restart",
      reply: reportText(["Task waiting on beta send_message before restart."]),
    });
    await h1.deliverWake(space.id);

    // 1) No-receipt run that already failed/cancelled while hasPendingWork is true -> REJECTED!
    const failedRunId = "run_ext_failed" as RunId;
    await h1.setShells([
      h1.makeShell({
        threadId: extThread,
        status: "failed",
        nativeStatus: "failed",
        latestRunId: failedRunId,
        activeRunId: null,
        hasPendingWork: true,
      }),
    ]);
    let rep = inbox1.read(space.id, resId);
    const taskExt = rep.items.find((i) => i.text.includes("external run"))!;
    await expect(
      h1.callTool(space.id, "echo_account_item", {
        resultId: resId,
        itemId: taskExt.id,
        outcome: "waiting",
        run: { environmentId: MASTER_ENV, threadId: extThread, runId: failedRunId },
        revision: rep.revision,
        reason: "Cannot wait on an already-failed unreceipted run.",
        idempotencyKey: "k_f7_failed_run",
      }),
    ).rejects.toThrow("already failed or stopped");

    const cancelledRunId = "run_ext_cancelled" as RunId;
    await h1.setShells([
      h1.makeShell({
        threadId: extThread,
        status: "working",
        nativeStatus: "cancelled",
        latestRunId: cancelledRunId,
        activeRunId: null,
        hasPendingWork: true,
      }),
    ]);
    await expect(
      h1.callTool(space.id, "echo_account_item", {
        resultId: resId,
        itemId: taskExt.id,
        outcome: "waiting",
        run: { environmentId: MASTER_ENV, threadId: extThread, runId: cancelledRunId },
        revision: rep.revision,
        reason: "Cannot wait on an already-cancelled unreceipted run.",
        idempotencyKey: "k_f7_cancelled_run",
      }),
    ).rejects.toThrow("already failed or stopped");

    // 2) send_message on a thread launched in proj_beta (omit runId, empty mirror cache!)
    //    Launch boundary preserves proj_beta even with no shell and no capture!
    const betaLaunch = (await h1.callTool(space.id, "echo_launch_thread", {
      environmentId: MASTER_ENV,
      projectId: BETA_PROJECT_ID,
      prompt: "Start beta thread.",
      purpose: "work",
      idempotencyKey: "k_f7_beta_launch",
    })) as { effectId: EffectId; threadId: ThreadId };
    h1.setOmitRunId(true);
    const betaSend1 = (await h1.callTool(space.id, "echo_send_message", {
      environmentId: MASTER_ENV,
      threadId: betaLaunch.threadId,
      message: "Follow-up 1 on beta thread.",
      idempotencyKey: "k_f7_beta_send_1",
    })) as { effectId: EffectId };
    const betaSend2 = (await h1.callTool(space.id, "echo_send_message", {
      environmentId: MASTER_ENV,
      threadId: betaLaunch.threadId,
      message: "Follow-up 2 on beta thread.",
      idempotencyKey: "k_f7_beta_send_2",
    })) as { effectId: EffectId };

    // Wait on betaSend1 BEFORE restart (shell is absent for betaLaunch.threadId; projectId resolved from launch boundary and persisted!).
    let repBefore = inbox1.read(space.id, resBeforeId);
    const taskBefore = repBefore.items.find((i) => i.text.includes("before restart"))!;
    const taskAfter = rep.items.find((i) => i.text.includes("after restart"))!;
    await h1.callTool(space.id, "echo_account_item", {
      resultId: resBeforeId,
      itemId: taskBefore.id,
      outcome: "waiting",
      reference: betaSend1.effectId,
      revision: repBefore.revision,
      reason: "Waiting on beta send_message with project resolved from boundary.",
      idempotencyKey: "k_f7_wait_before",
    });
    repBefore = inbox1.read(space.id, resBeforeId);
    await h1.callTool(space.id, "echo_account_item", {
      resultId: resBeforeId,
      itemId: "review",
      outcome: "handled",
      revision: repBefore.revision,
      reason: "Reviewed before-restart report after linking wait.",
      idempotencyKey: "k_f7_rev_before",
    });

    // Also test a non-helper thread with NO known projectId anywhere -> rejected when shell is absent.
    const unknownProjThread = "thr_f7_noproj" as ThreadId;
    h1.registerWorkerThread(space.id, unknownProjThread);
    const noProjSend = (await h1.callTool(space.id, "echo_send_message", {
      environmentId: MASTER_ENV,
      threadId: unknownProjThread,
      message: "Send to thread with unknown project.",
      idempotencyKey: "k_f7_noproj_send",
    })) as { effectId: EffectId };
    rep = inbox1.read(space.id, resId);
    await expect(
      h1.callTool(space.id, "echo_account_item", {
        resultId: resId,
        itemId: taskAfter.id,
        outcome: "waiting",
        reference: noProjSend.effectId,
        revision: rep.revision,
        reason: "Cannot wait when non-helper thread Project is unconfirmed.",
        idempotencyKey: "k_f7_wait_noproj",
      }),
    ).rejects.toThrow("Confirm the worker thread's Project");

    // Restart Master (empty mirror cache), then unlink proj_beta!
    await h1.settleAnyInFlight(space.id);
    h1.engine.stop();
    const h2 = createHarness({ dbPath, tmpDir, keepTmpDir: true, omitRunId: true });
    await h2.engine.start();
    await h2.settleAnyInFlight(space.id);
    const inbox2 = h2.engine.wakeDispatcher.inbox;
    h2.engine.store.removeSpaceProject("test", space.id, MASTER_ENV, BETA_PROJECT_ID);

    // visibleWaitDisposition strips wait coordinates IMMEDIATELY on read even before recover() and while shell is absent!
    const repBeforeAfterRestart = inbox2.read(space.id, resBeforeId);
    const beforeDisp = repBeforeAfterRestart.items.find((i) => i.id === taskBefore.id)?.disposition;
    expect(beforeDisp?.kind).toBe("waiting");
    expect(beforeDisp?.wait).toBeUndefined();
    expect(beforeDisp?.reference).toBeUndefined();

    // Attempting to start a fresh wait on betaSend2 after restart + unlink MUST fail even with empty mirror cache!
    const repAfterRestart = inbox2.read(space.id, resId);
    await expect(
      h2.callTool(space.id, "echo_account_item", {
        resultId: resId,
        itemId: taskAfter.id,
        outcome: "waiting",
        reference: betaSend2.effectId,
        revision: repAfterRestart.revision,
        reason: "Should fail because beta project was unlinked across restart.",
        idempotencyKey: "k_f7_wait_after_unlink",
      }),
    ).rejects.toThrow("Project is no longer linked");

    // recover() releases taskBefore with a "lost" review even while shell is absent.
    inbox2.recover();
    const afterRecover = inbox2.read(space.id, resBeforeId);
    expect(afterRecover.items.find((i) => i.id === taskBefore.id)?.disposition).toBeUndefined();
    expect(
      afterRecover.items.some(
        (i) => i.id.startsWith("wait_review_") && i.text.includes("Access to the waited run"),
      ),
    ).toBe(true);
  });
});
