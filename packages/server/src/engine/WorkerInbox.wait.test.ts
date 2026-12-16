// oxlint-disable effecttsgo/node-builtin-import -- Isolated on-disk SQLite test harness.
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  AuthTerminalOperateScope,
} from "@t3tools/contracts";
import {
  ECHO_RPC_METHODS,
  type ActionId,
  type EffectId,
  type EnvironmentId,
  type FleetEvent,
  type FleetEventId,
  type ProjectId,
  type RunId,
  type SpaceId,
  type ThreadId,
} from "@echo/contracts";
import { OrchestrationEngine } from "../api/OrchestrationEngine.ts";
import type { GatewayThreadShell, GatewayWorkerRun, T3Gateway } from "../fleet/T3Gateway.ts";
import type { EchoAuthenticatedUser, EchoHost } from "../host/EchoHost.ts";
import { nowIso } from "../time.ts";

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

const MASTER_ENV = "env_master" as EnvironmentId;
const WORKER_ENV = "env_worker" as EnvironmentId;
const PROJECT_ID = "proj_alpha" as ProjectId;

const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.useRealTimers();
  while (cleanups.length > 0) cleanups.pop()?.();
});

function reportText(nextSteps: string[], blockers: string[] = [], decisions: string[] = []) {
  return (
    "```echo-report\n" +
    JSON.stringify({
      version: 1,
      outcome: blockers.length ? "blocked" : "partial",
      summary: "Structured worker report.",
      changes: [],
      verification: [],
      evidence: [],
      decisions: decisions.map((question, idx) => ({
        key: `dec_${idx + 1}`,
        question,
        options: [],
        allowCustom: true,
        evidenceKeys: [],
      })),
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

function createWaitHarness(options?: {
  readonly dbPath?: string;
  readonly tmpDir?: string;
  readonly keepTmpDir?: boolean;
  readonly omitLaunchRunId?: boolean;
}) {
  const tmpDir = options?.tmpDir ?? Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-wait-"));
  let shells: GatewayThreadShell[] = [];
  let launchedSeq = 0;
  let runSeq = 0;
  let wakeSeq = 0;
  const wakeCalls: Array<{ prompt: string; threadId: ThreadId | null }> = [];
  const executedEffects: Array<{ kind: string; payload: unknown; commandId: string }> = [];
  const secrets = new Map<string, string>();
  let omitLaunchRunId = options?.omitLaunchRunId ?? false;

  const host: EchoHost = {
    echoHome: tmpDir,
    masterEnvironmentId: MASTER_ENV,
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
      environmentId: WORKER_ENV,
      endpointUrl: "http://10.0.0.5:3773",
      name: "Worker",
      sessionToken: "tok_worker",
      scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      t3Version: "0.1.14",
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
    executeEffect: async (eff, commandId) => {
      executedEffects.push({ kind: eff.kind, payload: eff, commandId });
      if (eff.kind === "launch_thread") {
        launchedSeq += 1;
        runSeq += 1;
        return {
          threadId: `thr_launched_${launchedSeq}` as ThreadId,
          ...(omitLaunchRunId ? {} : { runId: `run_launched_${runSeq}` as RunId }),
        };
      }
      if (eff.kind === "send_message") {
        runSeq += 1;
        return omitLaunchRunId ? {} : { runId: `run_sent_${runSeq}` as RunId };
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
  const makeSpace = async (name = "Alpha") => {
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

  const registerWorkerThread = (
    spaceId: SpaceId,
    threadId: ThreadId,
    envId: EnvironmentId = MASTER_ENV,
    projectId: ProjectId = PROJECT_ID,
  ) => {
    engine.store.assignThread("test", {
      environmentId: envId,
      threadId,
      spaceId,
      mode: "bind",
    });
    engine.store.upsertManagedThread("test", {
      environmentId: envId,
      threadId,
      spaceId,
      launchedByEcho: true,
      managed: true,
      purpose: "work",
      autoFollowUps: 0,
      reviewRound: 0,
    });
    const owner = engine.store.getThreadAssignment(envId, threadId)!;
    engine.store.workerCapture.register(owner, true);
    return { owner, projectId };
  };

  const captureReport = (input: {
    spaceId: SpaceId;
    threadId: ThreadId;
    runId: RunId;
    title: string;
    reply: string;
    eventId?: FleetEventId;
    envId?: EnvironmentId;
    projectId?: ProjectId;
    status?: string;
    nativeStatus?: string;
    captureState?: string;
    stopActor?: string;
    sourceRevision?: number;
  }) => {
    const envId = input.envId ?? MASTER_ENV;
    const owner = engine.store.getThreadAssignment(envId, input.threadId)!;
    const eventId = (input.eventId ?? `ev_${input.threadId}_${input.runId}`) as FleetEventId;
    const event: FleetEvent = {
      id: eventId,
      type: "run_settled",
      environmentId: envId,
      threadId: input.threadId,
      runId: input.runId,
      dedupeKey: `${eventId}:${input.sourceRevision ?? 1}`,
      observedAt: nowIso(),
      processedAt: null,
      payload: {
        spaceId: input.spaceId,
        assignmentRevision: owner.revision,
        status: input.status ?? "completed",
        ...(input.nativeStatus ? { nativeStatus: input.nativeStatus } : {}),
        ...(input.captureState ? { captureState: input.captureState } : {}),
        ...(input.stopActor ? { stopActor: input.stopActor } : {}),
        ...(input.sourceRevision !== undefined ? { sourceRevision: input.sourceRevision } : {}),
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
    branch: null,
    latestRunId: null,
    activeRunId: null,
    hasPendingWork: false,
    pendingRequests: [],
    pendingRequestsComplete: true,
    updatedAt: nowIso(),
    ...overrides,
  });

  const setShells = async (next: GatewayThreadShell[]) => {
    shells = next;
    await engine.mirror.pollEnvironment(MASTER_ENV);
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
    executedEffects,
    setOmitLaunchRunId: (v: boolean) => {
      omitLaunchRunId = v;
    },
    makeSpace,
    registerWorkerThread,
    captureReport,
    callTool,
    makeShell,
    setShells,
    flushAndSettleWake,
    deliverWake,
    settleAnyInFlight,
  };
}

describe("WorkerInbox durable shared run waits (GitHub #18)", () => {
  it("reproduces #18 end-to-end: links tasks and blockers across reports, prevents false recovery, keeps unrelated work actionable, and reassesses once on exact arrival", async () => {
    vi.useFakeTimers();
    vi.setSystemTime("2026-06-01T10:00:00.000Z");
    const h = createWaitHarness();
    const space = await h.makeSpace("Encoding Space");
    const inbox = h.engine.wakeDispatcher.inbox;

    const parserThread = "thr_parser" as ThreadId;
    const encodingThread = "thr_encoding" as ThreadId;
    h.registerWorkerThread(space.id, parserThread);
    h.registerWorkerThread(space.id, encodingThread);

    const parserResultId = h.captureReport({
      spaceId: space.id,
      threadId: parserThread,
      runId: "run_parser_1" as RunId,
      title: "Parser selection",
      reply: reportText([
        "Choose a CSV parser once encoding is confirmed.",
        "Update parser readme with fixture examples.",
      ]),
    });
    const encodingResultId = h.captureReport({
      spaceId: space.id,
      threadId: encodingThread,
      runId: "run_encoding_1" as RunId,
      title: "Encoding intake",
      reply: reportText([], ["Unknown input encoding blocks decoder setup."]),
    });

    await h.deliverWake(space.id);

    // Defer each item twice (+15 min each), exhausting the deferral cap.
    let parserReport = inbox.read(space.id, parserResultId);
    let encodingReport = inbox.read(space.id, encodingResultId);
    const parserTask = parserReport.items.find(
      (i) => i.kind === "task" && i.text.includes("Choose a CSV parser"),
    )!;
    const unrelatedTask = parserReport.items.find(
      (i) => i.kind === "task" && i.text.includes("Update parser readme"),
    )!;
    const encodingBlocker = encodingReport.items.find((i) => i.kind === "blocker")!;
    expect(parserTask).toBeDefined();
    expect(unrelatedTask).toBeDefined();
    expect(encodingBlocker).toBeDefined();

    for (let d = 1; d <= 2; d += 1) {
      parserReport = inbox.read(space.id, parserResultId);
      encodingReport = inbox.read(space.id, encodingResultId);
      await h.callTool(space.id, "echo_account_item", {
        resultId: parserResultId,
        itemId: parserTask.id,
        outcome: "deferred",
        revision: parserReport.revision,
        reason: `Waiting for input format notes pass ${d}.`,
        idempotencyKey: `k_def_p_${d}`,
      });
      await h.callTool(space.id, "echo_account_item", {
        resultId: encodingResultId,
        itemId: encodingBlocker.id,
        outcome: "deferred",
        revision: encodingReport.revision,
        reason: `Waiting for input format notes pass ${d}.`,
        idempotencyKey: `k_def_e_${d}`,
      });
      if (d === 1) {
        encodingReport = inbox.read(space.id, encodingResultId);
        await h.callTool(space.id, "echo_account_item", {
          resultId: encodingResultId,
          itemId: "review",
          outcome: "handled",
          revision: encodingReport.revision,
          reason: "Reviewed encoding report; blocker is tracked separately.",
          idempotencyKey: "k_rev_e",
        });
      }
      vi.advanceTimersByTime(16 * 60_000);
    }

    // 3rd deferral must be rejected.
    parserReport = inbox.read(space.id, parserResultId);
    await expect(
      h.callTool(space.id, "echo_account_item", {
        resultId: parserResultId,
        itemId: parserTask.id,
        outcome: "deferred",
        revision: parserReport.revision,
        reason: "Third deferral should fail.",
        idempotencyKey: "k_def_p_3",
      }),
    ).rejects.toThrow("Deferral limit reached");

    // Block both items on one shared review Action about input format, then Save answer only.
    parserReport = inbox.read(space.id, parserResultId);
    encodingReport = inbox.read(space.id, encodingResultId);
    const createdAction = (await h.callTool(space.id, "echo_create_action", {
      kind: "review",
      ask: "Confirm the expected input format for intake files?",
      summary: "Parser selection and encoding setup depend on input format expectations.",
      options: [
        { id: "utf8", label: "Standardize on UTF-8 CSV", hint: "Keep existing parser path." },
        { id: "detect", label: "Detect encoding dynamically", hint: "Inspect sample files first." },
      ],
      blockedItems: [
        {
          resultId: parserResultId,
          revision: parserReport.revision,
          itemIds: [parserTask.id],
          reason: "Parser choice depends on the input format decision.",
        },
        {
          resultId: encodingResultId,
          revision: encodingReport.revision,
          itemIds: [encodingBlocker.id],
          reason: "Encoding blocker depends on the input format decision.",
        },
      ],
      dedupeKey: "review:input-format",
      idempotencyKey: "k_act_format",
    })) as { actionId: ActionId };

    // Resolve with Save answer only (no stopItems).
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      actionId: createdAction.actionId,
      resolution: { optionId: "detect" },
    });
    inbox.recover();

    // Both items are pending again with deferrals === 2 and the saved answer preserved.
    parserReport = inbox.read(space.id, parserResultId);
    encodingReport = inbox.read(space.id, encodingResultId);
    expect(parserReport.items.find((i) => i.id === parserTask.id)?.disposition).toBeUndefined();
    expect(parserReport.items.find((i) => i.id === parserTask.id)?.deferrals).toBe(2);
    expect(
      encodingReport.items.find((i) => i.id === encodingBlocker.id)?.disposition,
    ).toBeUndefined();
    expect(encodingReport.items.find((i) => i.id === encodingBlocker.id)?.deferrals).toBe(2);
    expect(h.engine.store.actions.getAction(createdAction.actionId)?.resolution?.optionId).toBe(
      "detect",
    );

    // Start one independent encoding investigation run (NOT tied to either report item).
    const launchRes = (await h.callTool(space.id, "echo_launch_thread", {
      environmentId: MASTER_ENV,
      projectId: PROJECT_ID,
      prompt: "Inspect intake files and determine exact character encoding.",
      purpose: "work",
      idempotencyKey: "k_launch_enc_inv",
    })) as { outcome: string; effectId: EffectId; threadId: ThreadId };
    expect(launchRes.outcome).toBe("executed");
    const invThread = launchRes.threadId;
    const invEffectId = launchRes.effectId;
    const invRunId = (
      h.engine.store.database.db
        .prepare("SELECT run_id FROM worker_command_receipt WHERE effect_id=?")
        .get(invEffectId) as { run_id: RunId }
    ).run_id;
    await h.setShells([
      h.makeShell({
        threadId: invThread,
        title: "Encoding investigation",
        status: "working",
        activeRunId: invRunId,
        latestRunId: invRunId,
      }),
    ]);

    // Delegated must STILL reject this independent effectId (no receipt transfer!).
    await expect(
      h.callTool(space.id, "echo_account_item", {
        resultId: parserResultId,
        itemId: parserTask.id,
        outcome: "delegated",
        reference: invEffectId,
        revision: parserReport.revision,
        reason: "Cannot reuse independent run as 1:1 delegation receipt.",
        idempotencyKey: "k_bad_del",
      }),
    ).rejects.toThrow("exact resultId and itemId");

    // Link BOTH items across reports using outcome: "waiting".
    const waitParser = (await h.callTool(space.id, "echo_account_item", {
      resultId: parserResultId,
      itemId: parserTask.id,
      outcome: "waiting",
      reference: invEffectId,
      revision: parserReport.revision,
      reason: "Waiting for the independent encoding investigation run to finish.",
      idempotencyKey: "k_wait_p",
    })) as { revision: number; disposition: Record<string, unknown> };
    const waitEncoding = (await h.callTool(space.id, "echo_account_item", {
      resultId: encodingResultId,
      itemId: encodingBlocker.id,
      outcome: "waiting",
      reference: invEffectId,
      revision: encodingReport.revision,
      reason: "Waiting for the independent encoding investigation run to resolve unknown encoding.",
      idempotencyKey: "k_wait_e",
    })) as { revision: number; disposition: Record<string, unknown> };

    // Verify sanitized disposition (no internal assignmentRevision/projectId/startedAt leaked).
    expect(waitEncoding.disposition).toMatchObject({
      kind: "waiting",
      reference: invEffectId,
      wait: {
        environmentId: MASTER_ENV,
        threadId: invThread,
        runId: invRunId,
        effectId: invEffectId,
      },
    });
    expect(waitParser.disposition).toMatchObject({
      kind: "waiting",
      reference: invEffectId,
      wait: {
        environmentId: MASTER_ENV,
        threadId: invThread,
        runId: invRunId,
        effectId: invEffectId,
      },
    });
    expect("assignmentRevision" in (waitParser.disposition.wait as object)).toBe(false);
    expect("startedAt" in (waitParser.disposition.wait as object)).toBe(false);

    // Idempotent replay with identical reason + target returns same revision cleanly.
    const replayWait = (await h.callTool(space.id, "echo_account_item", {
      resultId: parserResultId,
      itemId: parserTask.id,
      outcome: "waiting",
      reference: invEffectId,
      revision: waitParser.revision,
      reason: "Waiting for the independent encoding investigation run to finish.",
      idempotencyKey: "k_wait_p_replay",
    })) as { revision: number };
    expect(replayWait.revision).toBe(waitParser.revision);

    // Verify deferrals preserved, waiting count stays 0, execution not attached, unrelated task stays actionable.
    parserReport = inbox.read(space.id, parserResultId);
    encodingReport = inbox.read(space.id, encodingResultId);
    expect(parserReport.items.find((i) => i.id === parserTask.id)?.deferrals).toBe(2);
    expect(encodingReport.items.find((i) => i.id === encodingBlocker.id)?.deferrals).toBe(2);
    expect(inbox.summary(space.id, encodingResultId)?.outstanding).toEqual([]);
    expect(inbox.wakeSummary(space.id, encodingResultId)?.outstanding).toEqual([]);
    expect(inbox.eligible(space.id, encodingResultId)).toBe(false);
    expect(inbox.summary(space.id, parserResultId)?.outstanding).toContain(unrelatedTask.id);
    expect(inbox.summary(space.id, parserResultId)?.outstanding).not.toContain(parserTask.id);
    expect(inbox.wakeSummary(space.id, parserResultId)?.outstanding).toContain(unrelatedTask.id);
    expect(inbox.wakeSummary(space.id, parserResultId)?.outstanding).not.toContain(parserTask.id);
    const actEncoding = inbox.activity(space.id, encodingResultId)[0]!;
    expect(actEncoding.waiting).toBe(0);
    const actBlocker = actEncoding.items.find((i) => i.id === encodingBlocker.id)!;
    expect("execution" in actBlocker).toBe(false);
    expect(actBlocker.disposition?.wait).toEqual({
      environmentId: MASTER_ENV,
      threadId: invThread,
      runId: invRunId,
      effectId: invEffectId,
    });

    // Finish initial turn now that parserTask + encodingBlocker are waiting (and encoding review is handled).
    await h.settleAnyInFlight(space.id);

    // Deliver and settle 2 wakes + recover() while encoding investigation is still active:
    // - encodingResultId (only waiting item): 0 attempts, 0 reminders, NO worker-recovery Action!
    // - parserResultId (unrelated pending task): ONLY unrelated task escalates, parserTask stays waiting!
    for (let cycle = 0; cycle < 2; cycle += 1) {
      inbox.recover();
      await h.flushAndSettleWake(space.id);
    }
    inbox.recover();
    await h.settleAnyInFlight(space.id);

    expect(inbox.read(space.id, encodingResultId).attempts).toBe(0);
    expect(
      inbox.read(space.id, encodingResultId).items.find((i) => i.id === encodingBlocker.id)
        ?.disposition?.kind,
    ).toBe("waiting");
    const parserAfterRecover = inbox.read(space.id, parserResultId);
    expect(parserAfterRecover.items.find((i) => i.id === parserTask.id)?.disposition?.kind).toBe(
      "waiting",
    );
    expect(parserAfterRecover.items.find((i) => i.id === unrelatedTask.id)?.disposition?.kind).toBe(
      "action",
    );
    const recoveryActions = h.engine.store.actions
      .listActions({ spaceId: space.id })
      .filter((a) => a.dedupeKey.startsWith("worker-recovery:"));
    expect(recoveryActions).toHaveLength(1);
    expect(
      parserAfterRecover.items.find((i) => i.id === unrelatedTask.id)?.disposition?.reference,
    ).toBe(recoveryActions[0]!.id);
    expect(
      parserAfterRecover.items.find((i) => i.id === parserTask.id)?.disposition?.reference,
    ).toBe(invEffectId);

    // An UNRELATED run on the same thread must NOT release either waiting item.
    h.captureReport({
      spaceId: space.id,
      threadId: invThread,
      runId: "run_unrelated_other" as RunId,
      title: "Encoding investigation",
      reply: "Side note from a different turn.",
    });
    expect(
      inbox.read(space.id, parserResultId).items.find((i) => i.id === parserTask.id)?.disposition
        ?.kind,
    ).toBe("waiting");
    expect(
      inbox.read(space.id, encodingResultId).items.find((i) => i.id === encodingBlocker.id)
        ?.disposition?.kind,
    ).toBe("waiting");

    // Capture with captureState: "missing" while worker_capture retry is pending must NOT release prematurely.
    const ownerInv = h.engine.store.getThreadAssignment(MASTER_ENV, invThread)!;
    h.engine.store.database.db
      .prepare(
        `INSERT OR REPLACE INTO worker_capture
         (environment_id,thread_id,assignment_revision,run_id,space_id,role,project_id,observed_at,capture_state,source_revision)
         VALUES (?,?,?,?,?,?,?,?,'missing',1)`,
      )
      .run(
        MASTER_ENV,
        invThread,
        ownerInv.revision,
        invRunId,
        space.id,
        "work",
        PROJECT_ID,
        nowIso(),
      );
    h.captureReport({
      spaceId: space.id,
      threadId: invThread,
      runId: invRunId,
      eventId: "ev_inv_missing_1" as FleetEventId,
      title: "Encoding investigation",
      reply: "",
      captureState: "missing",
      sourceRevision: 1,
    });
    expect(
      inbox.read(space.id, parserResultId).items.find((i) => i.id === parserTask.id)?.disposition
        ?.kind,
    ).toBe("waiting");
    expect(
      inbox.read(space.id, encodingResultId).items.find((i) => i.id === encodingBlocker.id)
        ?.disposition?.kind,
    ).toBe("waiting");

    // Flush any queued wakes before exact result arrives so we can count reassessment cleanly.
    await h.flushAndSettleWake(space.id);
    await h.settleAnyInFlight(space.id);
    const wakesBeforeExact = h.wakeCalls.length;
    const executedBeforeExact = h.executedEffects.length;

    // Exact result arrives (captureState: "complete", sourceRevision: 2)!
    h.engine.store.database.db
      .prepare(
        "UPDATE worker_capture SET capture_state='complete',native_status='completed',source_revision=2 WHERE environment_id=? AND thread_id=? AND run_id=?",
      )
      .run(MASTER_ENV, invThread, invRunId);
    h.captureReport({
      spaceId: space.id,
      threadId: invThread,
      runId: invRunId,
      eventId: "ev_inv_complete_2" as FleetEventId,
      title: "Encoding investigation",
      reply: "All sample files are UTF-8 with BOM.",
      captureState: "complete",
      sourceRevision: 2,
    });

    // Both linked items are released back to pending ONCE, deferrals still 2, never stopped, no duplicate dispatch, no repeat Action.
    const parserReleased = inbox.read(space.id, parserResultId);
    const encodingReleased = inbox.read(space.id, encodingResultId);
    expect(parserReleased.items.find((i) => i.id === parserTask.id)?.disposition).toBeUndefined();
    expect(parserReleased.items.find((i) => i.id === parserTask.id)?.deferrals).toBe(2);
    expect(
      encodingReleased.items.find((i) => i.id === encodingBlocker.id)?.disposition,
    ).toBeUndefined();
    expect(encodingReleased.items.find((i) => i.id === encodingBlocker.id)?.deferrals).toBe(2);
    expect(parserReleased.items.some((i) => i.id.startsWith("wait_review_"))).toBe(false);
    expect(encodingReleased.items.some((i) => i.id.startsWith("wait_review_"))).toBe(false);
    expect(h.executedEffects.length).toBe(executedBeforeExact);
    expect(
      h.engine.store.actions
        .listActions({ spaceId: space.id })
        .filter((a) => a.dedupeKey.includes("review:input-format")),
    ).toHaveLength(1);

    // 3rd deferral is STILL rejected after release!
    await expect(
      h.callTool(space.id, "echo_account_item", {
        resultId: encodingResultId,
        itemId: encodingBlocker.id,
        outcome: "deferred",
        revision: encodingReleased.revision,
        reason: "Deferral cap must still hold.",
        idempotencyKey: "k_def_after_release",
      }),
    ).rejects.toThrow("Deferral limit reached");

    // Reassessment fires ONCE covering both reports.
    const reassessmentWake = await h.flushAndSettleWake(space.id);
    expect(reassessmentWake?.eventIds).toContain(parserResultId);
    expect(reassessmentWake?.eventIds).toContain(encodingResultId);
    expect(h.wakeCalls.length).toBe(wakesBeforeExact + 1);

    // Duplicate capture (identical AND higher sourceRevision) + recover() must NOT cause duplicate release or extra revision bump.
    const parserRevAfter = inbox.read(space.id, parserResultId).revision;
    const encodingRevAfter = inbox.read(space.id, encodingResultId).revision;
    h.engine.store.database.db
      .prepare(
        "UPDATE worker_capture SET source_revision=3 WHERE environment_id=? AND thread_id=? AND run_id=?",
      )
      .run(MASTER_ENV, invThread, invRunId);
    h.captureReport({
      spaceId: space.id,
      threadId: invThread,
      runId: invRunId,
      eventId: "ev_inv_complete_3" as FleetEventId,
      title: "Encoding investigation",
      reply: "All sample files are UTF-8 with BOM. Verified twice.",
      captureState: "complete",
      sourceRevision: 3,
    });
    expect(inbox.read(space.id, parserResultId).revision).toBe(parserRevAfter);
    expect(inbox.read(space.id, encodingResultId).revision).toBe(encodingRevAfter);
  });

  it("supports relatedItemIds grouping, live run coordinates without effectId, and async stock-T3 run_id reconciliation", async () => {
    const h = createWaitHarness({ omitLaunchRunId: true });
    const space = await h.makeSpace("Grouped & Async Space");
    const inbox = h.engine.wakeDispatcher.inbox;

    const mainThread = "thr_main" as ThreadId;
    const externalThread = "thr_ext" as ThreadId;
    h.registerWorkerThread(space.id, mainThread);
    h.registerWorkerThread(space.id, externalThread);

    const reportId = h.captureReport({
      spaceId: space.id,
      threadId: mainThread,
      runId: "run_main_1" as RunId,
      title: "Main report",
      reply: reportText(
        ["Pick tokenizer library.", "Benchmark parser throughput."],
        ["Unknown byte order mark handling."],
      ),
    });
    await h.flushAndSettleWake(space.id);

    let report = inbox.read(space.id, reportId);
    const task1 = report.items.find((i) => i.text.includes("Pick tokenizer"))!;
    const task2 = report.items.find((i) => i.text.includes("Benchmark parser"))!;
    const blocker1 = report.items.find((i) => i.kind === "blocker")!;

    // 1) Stock-T3 launch with NO synchronous runId (worker_command_receipt.run_id IS NULL).
    const launchRes = (await h.callTool(space.id, "echo_launch_thread", {
      environmentId: MASTER_ENV,
      projectId: PROJECT_ID,
      prompt: "Investigate BOM handling.",
      purpose: "work",
      idempotencyKey: "k_async_launch",
    })) as { effectId: EffectId; threadId: ThreadId };
    const asyncThread = launchRes.threadId;
    const asyncEffect = h.engine.store.actions.getEffect(launchRes.effectId)!;
    const receiptBefore = h.engine.store.database.db
      .prepare("SELECT run_id FROM worker_command_receipt WHERE effect_id=?")
      .get(launchRes.effectId) as { run_id: string | null };
    expect(receiptBefore.run_id).toBeNull();

    // Group task1 + blocker1 in one report via relatedItemIds!
    await h.callTool(space.id, "echo_account_item", {
      resultId: reportId,
      itemId: task1.id,
      relatedItemIds: [blocker1.id],
      outcome: "waiting",
      reference: launchRes.effectId,
      revision: report.revision,
      reason: "Both tokenizer choice and BOM blocker wait on the independent BOM run.",
      idempotencyKey: "k_group_wait",
    });

    // 2) Live externally-started run (no effectId) via run: { environmentId, threadId, runId }.
    const liveRunId = "run_ext_live_1" as RunId;
    await h.setShells([
      h.makeShell({
        threadId: externalThread,
        title: "Manual benchmark",
        status: "working",
        activeRunId: liveRunId,
        latestRunId: liveRunId,
      }),
    ]);
    report = inbox.read(space.id, reportId);
    await h.callTool(space.id, "echo_account_item", {
      resultId: reportId,
      itemId: task2.id,
      outcome: "waiting",
      run: { environmentId: MASTER_ENV, threadId: externalThread, runId: liveRunId },
      revision: report.revision,
      reason: "Benchmark depends on the active manual benchmark run.",
      idempotencyKey: "k_live_run_wait",
    });

    // Verify public wait coordinates on read().
    report = inbox.read(space.id, reportId);
    expect(report.items.find((i) => i.id === task1.id)?.disposition?.wait).toEqual({
      environmentId: MASTER_ENV,
      threadId: asyncThread,
      effectId: launchRes.effectId,
    });
    expect(report.items.find((i) => i.id === task2.id)?.disposition?.wait).toEqual({
      environmentId: MASTER_ENV,
      threadId: externalThread,
      runId: liveRunId,
    });

    // An unrelated run on asyncThread BEFORE correlation must NOT release task1/blocker1.
    h.captureReport({
      spaceId: space.id,
      threadId: asyncThread,
      runId: "run_async_unrelated" as RunId,
      title: "Async thread",
      reply: "Unrelated output.",
    });
    expect(
      inbox.read(space.id, reportId).items.find((i) => i.id === task1.id)?.disposition?.kind,
    ).toBe("waiting");

    // Correlate the exact async run via WorkerCapture.save() (matching userMessageId = msg_<t3CommandId>).
    const asyncOwner = h.engine.store.getThreadAssignment(MASTER_ENV, asyncThread)!;
    const exactAsyncRunId = "run_async_exact_1" as RunId;
    const asyncShell = h.makeShell({
      threadId: asyncThread,
      title: "BOM investigation",
      status: "completed",
      latestRunId: exactAsyncRunId,
      activeRunId: null,
    });
    const workerRun: GatewayWorkerRun = {
      ordinal: 1,
      runId: exactAsyncRunId,
      status: "completed",
      nativeStatus: "completed",
      completedAt: nowIso(),
      latestReply: "BOM is stripped at ingestion.",
      replyTruncated: false,
      resultDigest: null,
      userMessageId: "msg_" + asyncEffect.t3CommandId,
    };
    const capturedEvents = h.engine.store.workerCapture.save(
      {
        owner: asyncOwner,
        query: { threadId: asyncThread, through: exactAsyncRunId, after: null, fromStart: true },
      },
      asyncShell,
      [workerRun],
      (run, metadata) => {
        const ev: FleetEvent = {
          id: "ev_async_exact_1" as FleetEventId,
          type: "run_settled",
          environmentId: MASTER_ENV,
          threadId: asyncThread,
          runId: run.runId,
          dedupeKey: "ev_async_exact_1",
          observedAt: nowIso(),
          processedAt: null,
          payload: {
            ...metadata,
            status: run.status,
            projectId: PROJECT_ID,
            latestReply: run.latestReply,
          },
        };
        h.engine.store.recordFleetEvent(ev);
        return ev;
      },
    );
    expect(capturedEvents).toHaveLength(1);
    inbox.capture(space.id, capturedEvents[0]!, "BOM investigation");

    // task1 + blocker1 released; task2 STILL waiting on liveRunId!
    report = inbox.read(space.id, reportId);
    expect(report.items.find((i) => i.id === task1.id)?.disposition).toBeUndefined();
    expect(report.items.find((i) => i.id === blocker1.id)?.disposition).toBeUndefined();
    expect(report.items.find((i) => i.id === task2.id)?.disposition?.kind).toBe("waiting");

    // Now liveRunId settles -> task2 released!
    h.captureReport({
      spaceId: space.id,
      threadId: externalThread,
      runId: liveRunId,
      title: "Manual benchmark",
      reply: "Throughput is 120 MB/s.",
    });
    expect(
      inbox.read(space.id, reportId).items.find((i) => i.id === task2.id)?.disposition,
    ).toBeUndefined();
  });

  it("survives restart durably without reminders or recovery and reassesses once when exact result arrives after restart", async () => {
    const tmpDir = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-wait-restart-"));
    const dbPath = Path.join(tmpDir, "echo.sqlite");
    cleanups.push(() => Fs.rmSync(tmpDir, { recursive: true, force: true }));

    const h1 = createWaitHarness({ dbPath, tmpDir, keepTmpDir: true });
    const space = await h1.makeSpace("Restart Space");
    const tA = "thr_r_a" as ThreadId;
    const tB = "thr_r_b" as ThreadId;
    h1.registerWorkerThread(space.id, tA);
    h1.registerWorkerThread(space.id, tB);

    const resA = h1.captureReport({
      spaceId: space.id,
      threadId: tA,
      runId: "run_r_a" as RunId,
      title: "Report A",
      reply: reportText(["Finalize decoder config."]),
    });
    const resB = h1.captureReport({
      spaceId: space.id,
      threadId: tB,
      runId: "run_r_b" as RunId,
      title: "Report B",
      reply: reportText([], ["Waiting on encoding verification."]),
    });
    await h1.flushAndSettleWake(space.id);

    const launchRes = (await h1.callTool(space.id, "echo_launch_thread", {
      environmentId: MASTER_ENV,
      projectId: PROJECT_ID,
      prompt: "Check encoding.",
      purpose: "work",
      idempotencyKey: "k_restart_launch",
    })) as { effectId: EffectId; threadId: ThreadId };
    const invThread = launchRes.threadId;
    const invRunId = (
      h1.engine.store.database.db
        .prepare("SELECT run_id FROM worker_command_receipt WHERE effect_id=?")
        .get(launchRes.effectId) as { run_id: RunId }
    ).run_id;

    for (const [resId, key] of [
      [resA, "k_ra"],
      [resB, "k_rb"],
    ] as const) {
      let rep = h1.engine.wakeDispatcher.inbox.read(space.id, resId);
      const target = rep.items.find((i) => i.kind === "task" || i.kind === "blocker")!;
      await h1.callTool(space.id, "echo_account_item", {
        resultId: resId,
        itemId: target.id,
        outcome: "waiting",
        reference: launchRes.effectId,
        revision: rep.revision,
        reason: "Waiting for the encoding investigation across restart.",
        idempotencyKey: `${key}_wait`,
      });
      rep = h1.engine.wakeDispatcher.inbox.read(space.id, resId);
      await h1.callTool(space.id, "echo_account_item", {
        resultId: resId,
        itemId: "review",
        outcome: "handled",
        revision: rep.revision,
        reason: "Reviewed report after linking item to active investigation.",
        idempotencyKey: `${key}_rev`,
      });
    }

    h1.engine.stop();

    // Reopen fresh engine on the same SQLite DB.
    const h2 = createWaitHarness({ dbPath, tmpDir, keepTmpDir: true });
    await h2.engine.start();
    const inbox2 = h2.engine.wakeDispatcher.inbox;
    inbox2.recover();
    await h2.flushAndSettleWake(space.id);
    inbox2.recover();

    expect(inbox2.read(space.id, resA).attempts).toBe(0);
    expect(inbox2.read(space.id, resB).attempts).toBe(0);
    expect(
      h2.engine.store.actions
        .listActions({ spaceId: space.id })
        .filter((a) => a.dedupeKey.startsWith("worker-recovery:")),
    ).toHaveLength(0);
    expect(h2.wakeCalls.length).toBe(0);

    // Exact result arrives after restart -> both reassessed ONCE.
    h2.captureReport({
      spaceId: space.id,
      threadId: invThread,
      runId: invRunId,
      title: "Encoding check",
      reply: "Confirmed UTF-8.",
    });
    const wake = await h2.flushAndSettleWake(space.id);
    expect(wake?.eventIds).toContain(resA);
    expect(wake?.eventIds).toContain(resB);
    expect(h2.wakeCalls.length).toBe(1);
    expect(
      inbox2.read(space.id, resA).items.find((i) => i.kind === "task")?.disposition,
    ).toBeUndefined();
    expect(
      inbox2.read(space.id, resB).items.find((i) => i.kind === "blocker")?.disposition,
    ).toBeUndefined();
  });

  it("surfaces failure, cancellation, unavailable result, and overdue missing run for review without marking items stopped", async () => {
    vi.useFakeTimers();
    vi.setSystemTime("2026-06-01T12:00:00.000Z");
    const h = createWaitHarness();
    const space = await h.makeSpace("Abnormal Outcomes");
    const inbox = h.engine.wakeDispatcher.inbox;

    const setupWaitingPair = async (suffix: string) => {
      const t = `thr_src_${suffix}` as ThreadId;
      h.registerWorkerThread(space.id, t);
      const resId = h.captureReport({
        spaceId: space.id,
        threadId: t,
        runId: `run_src_${suffix}` as RunId,
        title: `Source ${suffix}`,
        reply: reportText([`Task ${suffix}.`], [`Blocker ${suffix}.`]),
      });
      await h.deliverWake(space.id);
      const launchRes = (await h.callTool(space.id, "echo_launch_thread", {
        environmentId: MASTER_ENV,
        projectId: PROJECT_ID,
        prompt: `Independent run ${suffix}`,
        purpose: "work",
        idempotencyKey: `k_launch_${suffix}`,
      })) as { effectId: EffectId; threadId: ThreadId };
      const runId = (
        h.engine.store.database.db
          .prepare("SELECT run_id FROM worker_command_receipt WHERE effect_id=?")
          .get(launchRes.effectId) as { run_id: RunId }
      ).run_id;
      let rep = inbox.read(space.id, resId);
      const task = rep.items.find((i) => i.kind === "task")!;
      const blocker = rep.items.find((i) => i.kind === "blocker")!;
      await h.callTool(space.id, "echo_account_item", {
        resultId: resId,
        itemId: task.id,
        relatedItemIds: [blocker.id],
        outcome: "waiting",
        reference: launchRes.effectId,
        revision: rep.revision,
        reason: `Both items wait on independent run ${suffix}.`,
        idempotencyKey: `k_wait_${suffix}`,
      });
      rep = inbox.read(space.id, resId);
      await h.callTool(space.id, "echo_account_item", {
        resultId: resId,
        itemId: "review",
        outcome: "handled",
        revision: rep.revision,
        reason: `Reviewed source ${suffix} after linking waiting items.`,
        idempotencyKey: `k_rev_${suffix}`,
      });
      await h.settleAnyInFlight(space.id);
      return { resId, taskId: task.id, blockerId: blocker.id, threadId: launchRes.threadId, runId };
    };

    // 1) Failure
    const failCase = await setupWaitingPair("fail");
    h.captureReport({
      spaceId: space.id,
      threadId: failCase.threadId,
      runId: failCase.runId,
      title: "Failed worker",
      status: "failed",
      nativeStatus: "failed",
      reply: "Process exited with code 1.",
    });
    const failRep = inbox.read(space.id, failCase.resId);
    expect(failRep.items.find((i) => i.id === failCase.taskId)?.disposition).toBeUndefined();
    expect(failRep.items.find((i) => i.id === failCase.blockerId)?.disposition).toBeUndefined();
    const failReviews = failRep.items.filter((i) => i.id.startsWith("wait_review_"));
    expect(failReviews).toHaveLength(1);
    expect(failReviews[0]!.text).toContain("failed");

    // 2) Cancellation (even though cancelled run itself sets stopped = true!)
    const cancelCase = await setupWaitingPair("cancel");
    h.captureReport({
      spaceId: space.id,
      threadId: cancelCase.threadId,
      runId: cancelCase.runId,
      title: "Cancelled worker",
      status: "cancelled",
      nativeStatus: "cancelled",
      stopActor: "user",
      reply: "",
    });
    const cancelRep = inbox.read(space.id, cancelCase.resId);
    expect(cancelRep.items.find((i) => i.id === cancelCase.taskId)?.disposition).toBeUndefined();
    expect(cancelRep.items.find((i) => i.id === cancelCase.blockerId)?.disposition).toBeUndefined();
    const cancelReviews = cancelRep.items.filter((i) => i.id.startsWith("wait_review_"));
    expect(cancelReviews).toHaveLength(1);
    expect(cancelReviews[0]!.text).toContain("cancelled");
    expect(h.engine.wakeDispatcher.hasEvent(cancelCase.resId)).toBe(true);

    // 3) Unavailable result
    const unavailCase = await setupWaitingPair("unavail");
    h.captureReport({
      spaceId: space.id,
      threadId: unavailCase.threadId,
      runId: unavailCase.runId,
      title: "Unavailable worker",
      status: "completed",
      nativeStatus: "completed",
      captureState: "unavailable",
      reply: "",
    });
    const unavailRep = inbox.read(space.id, unavailCase.resId);
    expect(unavailRep.items.find((i) => i.id === unavailCase.taskId)?.disposition).toBeUndefined();
    const unavailReviews = unavailRep.items.filter((i) => i.id.startsWith("wait_review_"));
    expect(unavailReviews).toHaveLength(1);
    expect(unavailReviews[0]!.text).toContain("could not be captured");

    // 4) Overdue missing run: busy stays waiting, retrying disconnect on worker machine stays waiting, idle after 15m surfaces review!
    h.engine.store.fleet.saveEnvironment("test", {
      environmentId: WORKER_ENV,
      name: "Worker Retry",
      role: "worker",
      endpointUrl: "http://10.0.0.5:3773",
      sessionSecretRef: "sec_worker",
      status: "connected",
      scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      t3Version: "0.1.14",
      capabilities: ["threads"],
      versionWarning: null,
      lastSeenAt: nowIso(),
    });
    h.engine.store.addSpaceProject("test", space.id, WORKER_ENV, PROJECT_ID);
    const retrySrc = "thr_src_retrying" as ThreadId;
    h.registerWorkerThread(space.id, retrySrc, MASTER_ENV);
    const retryResId = h.captureReport({
      spaceId: space.id,
      threadId: retrySrc,
      runId: "run_src_retrying" as RunId,
      title: "Retry source",
      reply: reportText(["Task waiting on remote worker."]),
    });
    await h.deliverWake(space.id);
    const remoteLaunch = (await h.callTool(space.id, "echo_launch_thread", {
      environmentId: WORKER_ENV,
      projectId: PROJECT_ID,
      prompt: "Remote worker run.",
      purpose: "work",
      idempotencyKey: "k_launch_remote_retry",
    })) as { effectId: EffectId; threadId: ThreadId };
    let retryRep = inbox.read(space.id, retryResId);
    const retryTask = retryRep.items.find((i) => i.kind === "task")!;
    await h.callTool(space.id, "echo_account_item", {
      resultId: retryResId,
      itemId: retryTask.id,
      outcome: "waiting",
      reference: remoteLaunch.effectId,
      revision: retryRep.revision,
      reason: "Waiting on remote worker run during transient disconnect.",
      idempotencyKey: "k_wait_remote_retry",
    });
    retryRep = inbox.read(space.id, retryResId);
    await h.callTool(space.id, "echo_account_item", {
      resultId: retryResId,
      itemId: "review",
      outcome: "handled",
      revision: retryRep.revision,
      reason: "Reviewed after linking remote worker wait.",
      idempotencyKey: "k_rev_remote_retry",
    });
    await h.settleAnyInFlight(space.id);

    const missingCase = await setupWaitingPair("missing");
    await h.setShells([
      h.makeShell({
        threadId: missingCase.threadId,
        title: "Missing worker",
        status: "working",
        activeRunId: missingCase.runId,
        latestRunId: missingCase.runId,
      }),
    ]);
    vi.advanceTimersByTime(16 * 60_000);
    // Keep machine lastSeenAt fresh while thread is still busy -> stays waiting!
    h.engine.store.fleet.saveEnvironment("test", {
      ...h.engine.store.fleet.getEnvironment(MASTER_ENV)!,
      lastSeenAt: nowIso(),
    });
    // Transient remote machine disconnect ("retrying") -> stays waiting (not falsely declared lost)!
    h.engine.store.fleet.saveEnvironment("test", {
      ...h.engine.store.fleet.getEnvironment(WORKER_ENV)!,
      status: "retrying",
    });
    inbox.recover();
    expect(
      inbox.read(space.id, missingCase.resId).items.find((i) => i.id === missingCase.taskId)
        ?.disposition?.kind,
    ).toBe("waiting");
    expect(
      inbox.read(space.id, retryResId).items.find((i) => i.id === retryTask.id)?.disposition?.kind,
    ).toBe("waiting");

    // Thread becomes observably idle after 15m -> surfaces missing review ONCE!
    await h.setShells([
      h.makeShell({
        threadId: missingCase.threadId,
        title: "Missing worker",
        status: "idle",
        activeRunId: null,
        latestRunId: null,
        hasPendingWork: false,
      }),
    ]);
    inbox.recover();
    const missingRep = inbox.read(space.id, missingCase.resId);
    expect(missingRep.items.find((i) => i.id === missingCase.taskId)?.disposition).toBeUndefined();
    const missingReviews = missingRep.items.filter((i) => i.id.startsWith("wait_review_"));
    expect(missingReviews).toHaveLength(1);
    expect(missingReviews[0]!.text).toContain("15 minutes");
  });

  it("surfaces loss of run or access for move (A->B and A->B->A), archive, delete, project unlink across restart, scope loss, and quarantine without leaking titles", async () => {
    const tmpDir = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-wait-loss-"));
    const dbPath = Path.join(tmpDir, "echo.sqlite");
    cleanups.push(() => Fs.rmSync(tmpDir, { recursive: true, force: true }));

    const h = createWaitHarness({ dbPath, tmpDir, keepTmpDir: true });
    const spaceA = await h.makeSpace("Space A");
    const spaceB = await h.makeSpace("Space B");
    const inbox = h.engine.wakeDispatcher.inbox;

    // Add a worker machine to test read-scope revocation separately from master reports.
    h.engine.store.fleet.saveEnvironment("test", {
      environmentId: WORKER_ENV,
      name: "Remote Worker",
      role: "worker",
      endpointUrl: "http://10.0.0.5:3773",
      sessionSecretRef: "sec_worker",
      status: "connected",
      scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      t3Version: "0.1.14",
      capabilities: ["threads"],
      versionWarning: null,
      lastSeenAt: nowIso(),
    });
    h.engine.store.addSpaceProject("test", spaceA.id, WORKER_ENV, PROJECT_ID);

    const createWaited = async (suffix: string, envId: EnvironmentId = MASTER_ENV) => {
      const srcThread = `thr_loss_src_${suffix}` as ThreadId;
      h.registerWorkerThread(spaceA.id, srcThread, MASTER_ENV);
      const resId = h.captureReport({
        spaceId: spaceA.id,
        threadId: srcThread,
        runId: `run_loss_src_${suffix}` as RunId,
        title: `Loss source ${suffix}`,
        reply: reportText([`Dependent work ${suffix}.`]),
      });
      await h.deliverWake(spaceA.id);
      const launchRes = (await h.callTool(spaceA.id, "echo_launch_thread", {
        environmentId: envId,
        projectId: PROJECT_ID,
        prompt: `Independent ${suffix}`,
        purpose: "work",
        idempotencyKey: `k_loss_launch_${suffix}`,
      })) as { effectId: EffectId; threadId: ThreadId };
      const runId = (
        h.engine.store.database.db
          .prepare("SELECT run_id FROM worker_command_receipt WHERE effect_id=?")
          .get(launchRes.effectId) as { run_id: RunId }
      ).run_id;
      let rep = inbox.read(spaceA.id, resId);
      const task = rep.items.find((i) => i.kind === "task")!;
      await h.callTool(spaceA.id, "echo_account_item", {
        resultId: resId,
        itemId: task.id,
        outcome: "waiting",
        reference: launchRes.effectId,
        revision: rep.revision,
        reason: `Waiting on independent run ${suffix}.`,
        idempotencyKey: `k_loss_wait_${suffix}`,
      });
      rep = inbox.read(spaceA.id, resId);
      await h.callTool(spaceA.id, "echo_account_item", {
        resultId: resId,
        itemId: "review",
        outcome: "handled",
        revision: rep.revision,
        reason: `Reviewed ${suffix} after linking waiting item.`,
        idempotencyKey: `k_loss_rev_${suffix}`,
      });
      await h.settleAnyInFlight(spaceA.id);
      return { resId, taskId: task.id, threadId: launchRes.threadId, runId };
    };

    // Create all 7 waiting reports first so earlier loss mutations aren't woken while setting up later cases.
    const movedAB = await createWaited("move_ab");
    const movedABA = await createWaited("move_aba");
    const archived = await createWaited("archive");
    const deleted = await createWaited("delete");
    const unmanaged = await createWaited("unmanaged");
    const quarantined = await createWaited("quarantine");
    const scopeLost = await createWaited("scope", WORKER_ENV);

    // 1) Move A -> B (and verify read() strips wait coordinates before recover() even runs!)
    const movedABRev = h.engine.store.getThreadAssignment(MASTER_ENV, movedAB.threadId)!.revision;
    h.engine.store.assignThread("test", {
      environmentId: MASTER_ENV,
      threadId: movedAB.threadId,
      spaceId: spaceB.id,
      mode: "move",
      expectedRevision: movedABRev,
    });
    const beforeRecoverDisp = inbox
      .read(spaceA.id, movedAB.resId)
      .items.find((i) => i.id === movedAB.taskId)?.disposition;
    expect(beforeRecoverDisp?.wait).toBeUndefined();
    expect(beforeRecoverDisp?.reference).toBeUndefined();

    // 2) Move A -> B -> A (assignmentRevision changed!)
    const movedABARev1 = h.engine.store.getThreadAssignment(
      MASTER_ENV,
      movedABA.threadId,
    )!.revision;
    h.engine.store.assignThread("test", {
      environmentId: MASTER_ENV,
      threadId: movedABA.threadId,
      spaceId: spaceB.id,
      mode: "move",
      expectedRevision: movedABARev1,
    });
    const movedABARev2 = h.engine.store.getThreadAssignment(
      MASTER_ENV,
      movedABA.threadId,
    )!.revision;
    h.engine.store.assignThread("test", {
      environmentId: MASTER_ENV,
      threadId: movedABA.threadId,
      spaceId: spaceA.id,
      mode: "move",
      expectedRevision: movedABARev2,
    });

    // 3) Archive waited thread
    h.engine.store.workerCapture.archive(MASTER_ENV, archived.threadId, true);

    // 4) Delete waited thread assignment
    h.engine.store.database.db
      .prepare("DELETE FROM thread_assignment WHERE environment_id=? AND thread_id=?")
      .run(MASTER_ENV, deleted.threadId);

    // 5) Revoke management (no owned works_for link)
    const mRow = h.engine.store.getManagedThread(MASTER_ENV, unmanaged.threadId)!;
    h.engine.store.upsertManagedThread("test", { ...mRow, managed: false });

    // 6) Quarantine run
    const qOwner = h.engine.store.getThreadAssignment(MASTER_ENV, quarantined.threadId)!;
    h.engine.store.database.db
      .prepare(
        `INSERT INTO worker_capture_quarantine
         (environment_id,thread_id,assignment_revision,run_id,observed_at,reason)
         VALUES (?,?,?,?,?,?)`,
      )
      .run(
        MASTER_ENV,
        quarantined.threadId,
        qOwner.revision,
        quarantined.runId,
        nowIso(),
        "conflict",
      );

    // 7) Worker read scope revoked
    h.engine.store.fleet.saveEnvironment("test", {
      ...h.engine.store.fleet.getEnvironment(WORKER_ENV)!,
      scopes: [AuthOrchestrationOperateScope],
    });

    inbox.recover();
    for (const c of [movedAB, movedABA, archived, deleted, unmanaged, quarantined, scopeLost]) {
      const rep = inbox.read(spaceA.id, c.resId);
      expect(rep.items.find((i) => i.id === c.taskId)?.disposition).toBeUndefined();
      const reviews = rep.items.filter((i) => i.id.startsWith("wait_review_"));
      expect(reviews).toHaveLength(1);
      expect(reviews[0]!.text).toContain("Access to the waited run");
      expect(reviews[0]!.text).not.toContain("Space B");
    }

    // 8) Project unlinked across restart (even when FleetMirror has NOT polled yet!).
    const secondProject = "proj_beta" as ProjectId;
    h.engine.store.addSpaceProject("test", spaceA.id, MASTER_ENV, secondProject);
    const unlinkedSrc = "thr_loss_src_unlink" as ThreadId;
    h.registerWorkerThread(spaceA.id, unlinkedSrc, MASTER_ENV, PROJECT_ID);
    const unlinkedResId = h.captureReport({
      spaceId: spaceA.id,
      threadId: unlinkedSrc,
      runId: "run_loss_src_unlink" as RunId,
      title: "Unlink source",
      reply: reportText(["Task waiting on beta project run."]),
    });
    await h.deliverWake(spaceA.id);
    const betaLaunch = (await h.callTool(spaceA.id, "echo_launch_thread", {
      environmentId: MASTER_ENV,
      projectId: secondProject,
      prompt: "Run in beta project.",
      purpose: "work",
      idempotencyKey: "k_u_launch",
    })) as { effectId: EffectId; threadId: ThreadId };
    let uRep = inbox.read(spaceA.id, unlinkedResId);
    const uTask = uRep.items.find((i) => i.kind === "task")!;
    await h.callTool(spaceA.id, "echo_account_item", {
      resultId: unlinkedResId,
      itemId: uTask.id,
      outcome: "waiting",
      reference: betaLaunch.effectId,
      revision: uRep.revision,
      reason: "Waiting on beta project investigation run.",
      idempotencyKey: "k_u_wait",
    });
    uRep = inbox.read(spaceA.id, unlinkedResId);
    await h.callTool(spaceA.id, "echo_account_item", {
      resultId: unlinkedResId,
      itemId: "review",
      outcome: "handled",
      revision: uRep.revision,
      reason: "Reviewed after linking waiting item on beta project run.",
      idempotencyKey: "k_u_rev",
    });
    await h.settleAnyInFlight(spaceA.id);
    h.engine.store.removeSpaceProject("test", spaceA.id, MASTER_ENV, secondProject);
    h.engine.stop();

    const h2 = createWaitHarness({ dbPath, tmpDir, keepTmpDir: true });
    await h2.engine.start();
    h2.engine.wakeDispatcher.inbox.recover();
    const afterRestart = h2.engine.wakeDispatcher.inbox.read(spaceA.id, unlinkedResId);
    expect(afterRestart.items.find((i) => i.id === uTask.id)?.disposition).toBeUndefined();
    expect(afterRestart.items.filter((i) => i.id.startsWith("wait_review_"))).toHaveLength(1);
  });

  it("rejects invalid, stale, or out-of-scope waits and allows explicit user stop without affecting the independent run", async () => {
    const h = createWaitHarness();
    const spaceA = await h.makeSpace("Space A");
    const spaceB = await h.makeSpace("Space B");
    const inbox = h.engine.wakeDispatcher.inbox;

    const srcThread = "thr_val_src" as ThreadId;
    h.registerWorkerThread(spaceA.id, srcThread);
    const resId = h.captureReport({
      spaceId: spaceA.id,
      threadId: srcThread,
      runId: "run_val_src" as RunId,
      title: "Validation report",
      reply: reportText(["Run migration script."], [], ["Which release branch should we target?"]),
    });
    await h.flushAndSettleWake(spaceA.id);

    const launchA = (await h.callTool(spaceA.id, "echo_launch_thread", {
      environmentId: MASTER_ENV,
      projectId: PROJECT_ID,
      prompt: "Active run in Space A.",
      purpose: "work",
      idempotencyKey: "k_val_la",
    })) as { effectId: EffectId; threadId: ThreadId };
    const runA = (
      h.engine.store.database.db
        .prepare("SELECT run_id FROM worker_command_receipt WHERE effect_id=?")
        .get(launchA.effectId) as { run_id: RunId }
    ).run_id;

    const launchB = (await h.callTool(spaceB.id, "echo_launch_thread", {
      environmentId: MASTER_ENV,
      projectId: PROJECT_ID,
      prompt: "Active run in Space B.",
      purpose: "work",
      idempotencyKey: "k_val_lb",
    })) as { effectId: EffectId; threadId: ThreadId };

    const rep = inbox.read(spaceA.id, resId);
    const task = rep.items.find((i) => i.kind === "task")!;
    const decision = rep.items.find((i) => i.kind === "decision")!;

    // Missing revision
    await expect(
      h.callTool(spaceA.id, "echo_account_item", {
        resultId: resId,
        itemId: task.id,
        outcome: "waiting",
        reference: launchA.effectId,
        reason: "Waiting without passing revision should fail.",
        idempotencyKey: "k_v_norev",
      }),
    ).rejects.toThrow("current report revision");

    // Stale revision
    await expect(
      h.callTool(spaceA.id, "echo_account_item", {
        resultId: resId,
        itemId: task.id,
        outcome: "waiting",
        reference: launchA.effectId,
        revision: rep.revision + 99,
        reason: "Waiting with stale revision should fail.",
        idempotencyKey: "k_v_stale",
      }),
    ).rejects.toThrow("Stale worker report");

    // Short reason
    await expect(
      h.callTool(spaceA.id, "echo_account_item", {
        resultId: resId,
        itemId: task.id,
        outcome: "waiting",
        reference: launchA.effectId,
        revision: rep.revision,
        reason: "Too short",
        idempotencyKey: "k_v_short",
      }),
    ).rejects.toThrow("specific reason");

    // Review item rejected
    await expect(
      h.callTool(spaceA.id, "echo_account_item", {
        resultId: resId,
        itemId: "review",
        outcome: "waiting",
        reference: launchA.effectId,
        revision: rep.revision,
        reason: "Review marker cannot wait on a worker run.",
        idempotencyKey: "k_v_rev_item",
      }),
    ).rejects.toThrow("pending tasks or blockers");

    // Decision item rejected (re-create pending decision or test directly if pending)
    if (!decision.disposition) {
      await expect(
        h.callTool(spaceA.id, "echo_account_item", {
          resultId: resId,
          itemId: decision.id,
          outcome: "waiting",
          reference: launchA.effectId,
          revision: rep.revision,
          reason: "Decision item cannot wait on a worker run.",
          idempotencyKey: "k_v_dec_item",
        }),
      ).rejects.toThrow("pending tasks or blockers");
    }

    // Both reference and run supplied -> rejected
    await expect(
      h.callTool(spaceA.id, "echo_account_item", {
        resultId: resId,
        itemId: task.id,
        outcome: "waiting",
        reference: launchA.effectId,
        run: { environmentId: MASTER_ENV, threadId: launchA.threadId, runId: runA },
        revision: rep.revision,
        reason: "Cannot pass both reference and run simultaneously.",
        idempotencyKey: "k_v_both",
      }),
    ).rejects.toThrow("not both");

    // Neither reference nor run supplied -> rejected
    await expect(
      h.callTool(spaceA.id, "echo_account_item", {
        resultId: resId,
        itemId: task.id,
        outcome: "waiting",
        revision: rep.revision,
        reason: "Missing both reference and run must fail.",
        idempotencyKey: "k_v_neither",
      }),
    ).rejects.toThrow("either reference");

    // run supplied with non-waiting outcome -> rejected
    await expect(
      h.callTool(spaceA.id, "echo_account_item", {
        resultId: resId,
        itemId: task.id,
        outcome: "deferred",
        run: { environmentId: MASTER_ENV, threadId: launchA.threadId, runId: runA },
        revision: rep.revision,
        reason: "Cannot pass run with deferred outcome.",
        idempotencyKey: "k_v_run_def",
      }),
    ).rejects.toThrow("only valid with outcome waiting");

    // Out-of-scope Space effectId -> rejected
    await expect(
      h.callTool(spaceA.id, "echo_account_item", {
        resultId: resId,
        itemId: task.id,
        outcome: "waiting",
        reference: launchB.effectId,
        revision: rep.revision,
        reason: "Cannot wait on another Space's worker run.",
        idempotencyKey: "k_v_cross_space",
      }),
    ).rejects.toThrow("executed worker run in this Space");

    // Fake unobserved runId -> rejected
    await expect(
      h.callTool(spaceA.id, "echo_account_item", {
        resultId: resId,
        itemId: task.id,
        outcome: "waiting",
        run: { environmentId: MASTER_ENV, threadId: launchA.threadId, runId: "run_fake_999" },
        revision: rep.revision,
        reason: "Cannot wait on an unobserved fake run ID.",
        idempotencyKey: "k_v_fake",
      }),
    ).rejects.toThrow("positively observed current run");

    // Already-settled run -> rejected
    const settledLaunch = (await h.callTool(spaceA.id, "echo_launch_thread", {
      environmentId: MASTER_ENV,
      projectId: PROJECT_ID,
      prompt: "Already settled run.",
      purpose: "work",
      idempotencyKey: "k_val_settled",
    })) as { effectId: EffectId; threadId: ThreadId };
    const settledRunId = (
      h.engine.store.database.db
        .prepare("SELECT run_id FROM worker_command_receipt WHERE effect_id=?")
        .get(settledLaunch.effectId) as { run_id: RunId }
    ).run_id;
    h.captureReport({
      spaceId: spaceA.id,
      threadId: settledLaunch.threadId,
      runId: settledRunId,
      title: "Settled worker",
      reply: "Already done.",
    });
    await expect(
      h.callTool(spaceA.id, "echo_account_item", {
        resultId: resId,
        itemId: task.id,
        outcome: "waiting",
        reference: settledLaunch.effectId,
        revision: rep.revision,
        reason: "Cannot wait on a run that already settled.",
        idempotencyKey: "k_v_settled",
      }),
    ).rejects.toThrow("already has a worker report");

    // active_review child thread -> rejected
    const reviewLaunch = (await h.callTool(spaceA.id, "echo_launch_thread", {
      environmentId: MASTER_ENV,
      projectId: PROJECT_ID,
      prompt: "Review child run.",
      purpose: "review",
      idempotencyKey: "k_val_review",
    })) as { effectId: EffectId; threadId: ThreadId };
    h.engine.store.database.db
      .prepare("INSERT INTO active_review(environment_id,thread_id,data,deadline) VALUES (?,?,?,?)")
      .run(
        MASTER_ENV,
        reviewLaunch.threadId,
        JSON.stringify({ workEnvironmentId: MASTER_ENV, workThreadId: srcThread, round: 1 }),
        nowIso(),
      );
    await expect(
      h.callTool(spaceA.id, "echo_account_item", {
        resultId: resId,
        itemId: task.id,
        outcome: "waiting",
        reference: reviewLaunch.effectId,
        revision: rep.revision,
        reason: "Cannot wait on an internal active_review child.",
        idempotencyKey: "k_v_active_review",
      }),
    ).rejects.toThrow("cannot be waited on");

    // Valid wait, then user explicitly stops the waiting item from a resolved decision without affecting the independent run.
    await h.callTool(spaceA.id, "echo_account_item", {
      resultId: resId,
      itemId: task.id,
      outcome: "waiting",
      reference: launchA.effectId,
      revision: rep.revision,
      reason: "Waiting on active Space A run before migration.",
      idempotencyKey: "k_v_ok",
    });

    const userDecision = (await h.callTool(spaceA.id, "echo_create_action", {
      kind: "review",
      ask: "Keep or skip the migration task?",
      summary: "The user may decide to stop the waiting migration task.",
      options: [
        { id: "skip", label: "Skip migration", hint: "Can stop waiting migration task." },
        { id: "keep", label: "Keep migration", hint: "Continue after investigation." },
      ],
      dedupeKey: "review:migration-choice",
      idempotencyKey: "k_v_dec",
    })) as { actionId: ActionId };
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      actionId: userDecision.actionId,
      resolution: { optionId: "skip" },
    });

    const resolvedAction = h.engine.store.actions.getAction(userDecision.actionId)!;
    const stopItem = inbox
      .activity(spaceA.id, resId, resolvedAction, true)[0]!
      .items.find((i) => i.id === task.id);
    expect(stopItem?.canStop).toBe(true);

    const effectsBeforeStop = h.executedEffects.length;
    const stopRevision = inbox.read(spaceA.id, resId).revision;
    inbox.applyReportDecision(
      "user:owner",
      resolvedAction,
      { resultId: resId, revision: stopRevision, itemIds: [task.id] },
      "stop",
    );
    expect(
      inbox.read(spaceA.id, resId).items.find((i) => i.id === task.id)?.disposition?.kind,
    ).toBe("stopped");
    // Independent run was NOT stopped or touched!
    expect(h.executedEffects.length).toBe(effectsBeforeStop);
    expect(h.engine.store.getManagedThread(MASTER_ENV, launchA.threadId)?.managed).toBe(true);
  });
});
