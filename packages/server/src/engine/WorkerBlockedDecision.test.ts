// oxlint-disable effecttsgo/node-builtin-import -- Isolated on-disk SQLite test harness.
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
  type ActionId,
  type EffectId,
  type EnvironmentId,
  type FleetEventId,
  type OrchestratorWork,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@echo/contracts";
import { OrchestrationEngine } from "../api/OrchestrationEngine.ts";
import type { GatewayThreadShell, T3Gateway } from "../fleet/T3Gateway.ts";
import type { EchoAuthenticatedUser, EchoHost } from "../host/EchoHost.ts";
import { nowIso } from "../time.ts";
import { canManageReportDecision } from "./ReportDecision.ts";
import { decisionState } from "./WorkerDependencies.ts";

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
const PROJECT_ID = "proj_export" as ProjectId;

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

const EXPORT_REPORT =
  "```echo-report\n" +
  JSON.stringify({
    version: 1,
    outcome: "partial",
    summary: "Reviewed available formats.",
    changes: [],
    verification: [],
    evidence: [],
    decisions: [],
    blockers: [],
    nextSteps: [
      { key: "prepare", text: "Prepare an export", dependsOn: [], evidenceKeys: [] },
      { key: "inspect", text: "Check the export", dependsOn: ["prepare"], evidenceKeys: [] },
    ],
  }) +
  "\n```";

function createHarness() {
  const tmpDir = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-blocked-"));
  let shells: GatewayThreadShell[] = [];
  let runSeq = 0;
  let launchedSeq = 0;
  let wakeSeq = 0;
  const executedEffects: Array<{ kind: string; payload: unknown; commandId: string }> = [];
  const secrets = new Map<string, string>();

  const host: EchoHost = {
    echoHome: tmpDir,
    masterEnvironmentId: MASTER_ENV,
    masterLoopbackUrl: "http://127.0.0.1:3773",
    masterVersion: "0.1.19",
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
    redeemPairingUrl: async () => {
      throw new Error("unused");
    },
    createScopedPairingCredential: async () => ({
      pairingUrl: "http://127.0.0.1:3773/pair#narrow",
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
          runId: `run_launched_${runSeq}` as RunId,
        };
      }
      return {};
    },
    sendMasterOrchestratorWake: async (input) => {
      wakeSeq += 1;
      return {
        threadId: (input.orchestratorThreadId ?? "thr_orch_main") as ThreadId,
        runId: `run_orch_${wakeSeq}` as RunId,
      };
    },
  };

  const engine = new OrchestrationEngine({
    host,
    gateway,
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
    Fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function setup(mode: "same" | "cross" | "space") {
    await engine.start();
    const space = engine.store.createSpace({ actor: "test", name: "Exports", color: "#3b82f6" });
    engine.store.updatePolicy("test", space.id, {
      handleSmallThings: true,
      reviewEnabled: false,
    });
    engine.store.addSpaceProject("test", space.id, MASTER_ENV, PROJECT_ID);

    const taskThreadId = "thr_export" as ThreadId;
    const taskRunId = "run_export_1" as RunId;
    const decisionThreadId = "thr_decision" as ThreadId;

    const bindThread = (threadId: ThreadId) => {
      engine.store.assignThread("test", {
        environmentId: MASTER_ENV,
        threadId,
        spaceId: space.id,
        mode: "bind",
      });
      engine.store.upsertManagedThread("test", {
        environmentId: MASTER_ENV,
        threadId,
        spaceId: space.id,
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

    bindThread(taskThreadId);
    const baseShell: GatewayThreadShell = {
      environmentId: MASTER_ENV,
      threadId: taskThreadId,
      projectId: PROJECT_ID,
      title: "Export worker",
      status: "completed",
      branch: null,
      latestRunId: taskRunId,
      latestReply: EXPORT_REPORT,
      updatedAt: nowIso(),
      runningSubagentCount: 0,
      hasPendingWork: false,
      pendingRequests: [],
    };
    shells = [baseShell];
    if (mode === "cross") {
      bindThread(decisionThreadId);
      shells.push({
        ...baseShell,
        threadId: decisionThreadId,
        title: "Choose format",
        latestRunId: "run_decision_1" as RunId,
        latestReply: "Finished.",
      });
    }
    await engine.mirror.pollEnvironment(MASTER_ENV);

    const inbox = engine.wakeDispatcher.inbox;
    const resultId = inbox.recent(space.id).find((r) => r.threadId === taskThreadId)?.resultId;
    if (!resultId) throw new Error("Expected settled worker report from mirror poll.");

    const binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(space.id);
    const targetThread =
      mode === "same" ? taskThreadId : mode === "cross" ? decisionThreadId : undefined;
    const { actionId } = (await engine.mcpServer.callTool(binding, "echo_create_action", {
      kind: "review",
      ...(targetThread ? { environmentId: MASTER_ENV, threadId: targetThread } : {}),
      ask: "Which export format should we use?",
      summary: "Both CSV and JSON are supported.",
      options: [
        { id: "csv", label: "CSV", hint: "Export as comma-separated values." },
        { id: "json", label: "JSON", hint: "Export as a JSON array." },
      ],
    })) as { actionId: ActionId };

    const report = () => inbox.read(space.id, resultId);
    const [taskA, taskB] = report().items.filter((i) => i.kind === "task");
    return {
      engine,
      inbox,
      space,
      binding,
      resultId,
      taskThreadId,
      decisionThreadId,
      actionId,
      taskA: taskA!,
      taskB: taskB!,
      report,
      executedEffects,
    };
  }

  return { setup };
}

describe("WorkerInbox blocked decision source validation (#65, #66)", () => {
  it.each(["same", "cross", "space"] as const)(
    "returns the accessible %s-scope blocking decision and redacted reason for open and snoozed states without duplicating work",
    async (mode) => {
      const { setup } = createHarness();
      const {
        engine,
        inbox,
        space,
        binding,
        resultId,
        actionId,
        taskA,
        taskB,
        report,
        executedEffects,
      } = await setup(mode);
      const db = engine.store.database.db;
      const counts = () => ({
        actions: engine.store.actions.listActions({}).length,
        operations: Number(db.prepare("SELECT count(*) AS n FROM worker_operation").get()?.n ?? 0),
        effects: executedEffects.length,
      });

      // Plain pending prerequisite keeps its separate prerequisite message.
      expect(() => inbox.operationSource(space.id, resultId, taskB.id)).toThrow(
        "A prerequisite is still open. Continue independent work.",
      );

      // Record a blocked disposition with a secret-like token to confirm redaction.
      const reason =
        "The export format is undecided and requires token Bearer secret-token-1234567890abcdef.";
      inbox.account(space.id, resultId, taskA.id, "blocked", reason, actionId, report().revision, [
        taskB.id,
      ]);

      for (const status of ["open", "snoozed"] as const) {
        if (status === "snoozed") {
          await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsSnooze, {
            actionId,
            snoozedUntil: "2099-01-01T00:00:00.000Z",
          });
        }
        const before = counts();
        let caught: string | null = null;
        try {
          await engine.mcpServer.callTool(binding, "echo_launch_thread", {
            resultId,
            itemId: taskA.id,
            idempotencyKey: `launch-${mode}-${status}`,
            environmentId: MASTER_ENV,
            projectId: PROJECT_ID,
            prompt: "Prepare an export.",
            purpose: "work",
          });
        } catch (err) {
          caught = err instanceof Error ? err.message : String(err);
        }
        expect(caught).toBeTruthy();
        expect(caught).toContain(status);
        expect(caught).toContain(actionId);
        expect(caught).toContain(`/echo/actions/${actionId}`);
        expect(caught).toContain("The export format is undecided");
        expect(caught).not.toContain("secret-token-1234567890abcdef");
        expect(counts()).toEqual(before);
      }

      // Preserves #59 approvalId pass-through when explicitly executing this approval.
      expect(inbox.operationSource(space.id, resultId, taskA.id, actionId)).toMatchObject({
        resultId,
        itemId: taskA.id,
      });

      // Normal resolution revalidates and unblocks taskA while keeping taskB behind taskA.
      const work = (await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorWork, {
        spaceId: space.id,
        actionId,
      })) as OrchestratorWork;
      await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
        actionId,
        resolution: { optionId: "csv" },
        reportVersion: work.reportVersion,
      });
      expect(inbox.operationSource(space.id, resultId, taskA.id)).toMatchObject({
        resultId,
        itemId: taskA.id,
      });
      expect(() => inbox.operationSource(space.id, resultId, taskB.id)).toThrow(
        "A prerequisite is still open. Continue independent work.",
      );
      expect(executedEffects).toHaveLength(0);
    },
  );

  it("links only the live cross-thread prerequisite during launch and hides it after deletion", async () => {
    const {
      engine,
      inbox,
      space,
      binding,
      resultId,
      decisionThreadId,
      actionId,
      taskA,
      taskB,
      report,
      executedEffects,
    } = await createHarness().setup("cross");
    const db = engine.store.database.db;
    inbox.account(
      space.id,
      resultId,
      taskA.id,
      "blocked",
      "Internal preparation details.",
      actionId,
      report().revision,
    );
    const launch = () =>
      engine.mcpServer.callTool(binding, "echo_launch_thread", {
        resultId,
        itemId: taskB.id,
        environmentId: MASTER_ENV,
        projectId: PROJECT_ID,
        prompt: "Check the export.",
        purpose: "work",
      });
    const revision = report().revision;
    const original = engine.store.actions.listActions().length;
    for (const status of ["open", "snoozed"] as const) {
      if (status === "snoozed")
        await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsSnooze, {
          actionId,
          snoozedUntil: "2099-01-01T00:00:00.000Z",
        });
      await expect(launch()).rejects.toThrow(
        new RegExp(
          `prerequisite.*${status} decision ${actionId}.*/echo/actions/${actionId}.*Which export format`,
        ),
      );
      expect(report().revision).toBe(revision);
      expect(engine.store.actions.listActions()).toHaveLength(original);
    }
    engine.store.reconcileNativeDeletions(engine.store.fleet.getEnvironment(MASTER_ENV)!, {
      projectIds: [],
      threadIds: [decisionThreadId],
    });
    await expect(launch()).rejects.toThrow(
      /^A prerequisite is still open\. Continue independent work\.$/,
    );
    expect(db.prepare("SELECT id FROM worker_operation").all()).toEqual([]);
    expect(executedEffects).toEqual([]);
  });

  it("follows cyclic prerequisites once, preferring the nearest visible decision and ignoring recovery links", async () => {
    const { engine, inbox, space, binding, resultId, actionId, taskA, taskB, report } =
      await createHarness().setup("space");
    const { actionId: nearby } = (await engine.mcpServer.callTool(binding, "echo_create_action", {
      kind: "review",
      ask: "Which checks should we run?",
      summary: "Select a verification mode.",
      options: [{ id: "full", label: "Full", hint: "Check the complete export." }],
    })) as { actionId: ActionId };
    const { db } = engine.store.database;
    // Older reports may contain cycles and missing or repeated references.
    const dependency = (reference: ActionId) => ({
      kind: "blocked",
      reference,
      reason: "Private dependency notes.",
      at: nowIso(),
    });
    db.prepare("UPDATE worker_result SET items_json=? WHERE id=?").run(
      JSON.stringify([
        ...report().items.filter((item) => item.id !== taskA.id && item.id !== taskB.id),
        { ...taskB, dependsOn: ["unknown", taskA.id, "nearby", "nearby"] },
        { ...taskA, dependsOn: [taskB.id, "remote"] },
        { ...taskA, id: "remote", disposition: dependency(actionId) },
        { ...taskA, id: "nearby", disposition: dependency(nearby) },
      ]),
      resultId,
    );
    const start = () => inbox.operationSource(space.id, resultId, taskB.id);
    expect(start).toThrow(`/echo/actions/${nearby}`);
    db.prepare("UPDATE action SET dedupe_key=? WHERE id=?").run("worker-recovery:test", nearby);
    expect(start).toThrow(`/echo/actions/${actionId}`);
    db.prepare("UPDATE action SET status='expired' WHERE id=?").run(actionId);
    expect(start).toThrow(/^A prerequisite is still open\. Continue independent work\.$/);
  });

  it("reverts to generic denial and clears waiting count when the blocking decision thread moves to another Space", async () => {
    const { setup } = createHarness();
    const { engine, inbox, space, resultId, decisionThreadId, actionId, taskA, taskB, report } =
      await setup("cross");
    inbox.account(
      space.id,
      resultId,
      taskA.id,
      "blocked",
      "The export format is undecided.",
      actionId,
      report().revision,
    );

    const beforeWork = (await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorWork, {
      spaceId: space.id,
      resultId,
    })) as OrchestratorWork;
    expect(beforeWork.results[0]?.waiting).toBe(1);
    expect(() => inbox.operationSource(space.id, resultId, taskA.id)).toThrow(actionId);

    // Move ONLY the decision thread to another Space.
    const other = engine.store.createSpace({ actor: "test", name: "Other", color: "#112233" });
    engine.store.assignThread("test", {
      environmentId: MASTER_ENV,
      threadId: decisionThreadId,
      spaceId: other.id,
      mode: "move",
      expectedRevision: engine.store.getThreadAssignment(MASTER_ENV, decisionThreadId)!.revision,
    });

    const afterWork = (await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorWork, {
      spaceId: space.id,
      resultId,
    })) as OrchestratorWork;
    expect(afterWork.results[0]?.waiting).toBe(0);

    // Must not expose the moved decision ID or reason.
    expect(() => inbox.operationSource(space.id, resultId, taskB.id)).toThrow(
      /^A prerequisite is still open\. Continue independent work\.$/,
    );
    expect(() => inbox.operationSource(space.id, resultId, taskA.id)).toThrow(
      "Reference a pending task in this Space.",
    );
    // Cross-Space query also receives generic denial.
    expect(() => inbox.operationSource(other.id, resultId, taskA.id)).toThrow(
      "Reference a pending task in this Space.",
    );
  });

  it("preserves explicit user stops on the item and on its prerequisite over blocked dispositions", async () => {
    const { setup } = createHarness();
    const { engine, inbox, space, binding, resultId, actionId, taskA, taskB, report } =
      await setup("same");

    inbox.account(
      space.id,
      resultId,
      taskA.id,
      "blocked",
      "The export format is undecided.",
      actionId,
      report().revision,
    );
    const work = (await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorWork, {
      spaceId: space.id,
      actionId,
    })) as OrchestratorWork;
    await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      actionId,
      resolution: {
        optionId: "csv",
        stopItems: [{ resultId, revision: report().revision, itemIds: [taskA.id] }],
      },
      reportCommand: "stop",
      reportVersion: work.reportVersion,
    });

    // Stopped item itself preserves user stop guidance.
    expect(() => inbox.operationSource(space.id, resultId, taskA.id)).toThrow(
      new RegExp(`user stopped this report item.*/echo/actions/${actionId}`),
    );

    // Block taskB on a second open decision; the user stop on prerequisite taskA still takes priority.
    const { actionId: secondId } = (await engine.mcpServer.callTool(binding, "echo_create_action", {
      kind: "review",
      ask: "How should we verify the export?",
      summary: "Pick verification mode.",
      options: [
        { id: "auto", label: "Automated", hint: "Run automated verification checks." },
        { id: "manual", label: "Manual", hint: "Verify the export manually." },
      ],
    })) as { actionId: ActionId };
    inbox.account(
      space.id,
      resultId,
      taskB.id,
      "blocked",
      "Verification approach is still undecided.",
      secondId,
      report().revision,
    );

    expect(() => inbox.operationSource(space.id, resultId, taskB.id)).toThrow(
      new RegExp(`user stopped a prerequisite.*/echo/actions/${actionId}`),
    );
  });

  it("never resurrects pre-move visibility, links, waiting counts, or controls after moving a decision thread away and back", async () => {
    const { setup } = createHarness();
    const {
      engine,
      inbox,
      space,
      binding,
      resultId,
      decisionThreadId,
      actionId,
      taskA,
      taskB,
      report,
    } = await setup("cross");

    const original = engine.store.actions.getAction(actionId)!;
    expect(original.createdRevision).toBeTypeOf("number");
    expect(original.createdRevision!).toBeGreaterThan(0);

    inbox.account(
      space.id,
      resultId,
      taskA.id,
      "blocked",
      "The export format is undecided.",
      actionId,
      report().revision,
    );

    const other = engine.store.createSpace({ actor: "test", name: "Other", color: "#22c55e" });
    // Move thr_decision A -> B
    engine.store.assignThread("test", {
      environmentId: MASTER_ENV,
      threadId: decisionThreadId,
      spaceId: other.id,
      mode: "move",
      expectedRevision: engine.store.getThreadAssignment(MASTER_ENV, decisionThreadId)!.revision,
    });
    // Move thr_decision B -> A (back)
    engine.store.assignThread("test", {
      environmentId: MASTER_ENV,
      threadId: decisionThreadId,
      spaceId: space.id,
      mode: "move",
      expectedRevision: engine.store.getThreadAssignment(MASTER_ENV, decisionThreadId)!.revision,
    });

    const backOwner = engine.store.getThreadAssignment(MASTER_ENV, decisionThreadId)!;
    expect(engine.store.actions.actionPredatesMove(actionId, backOwner)).toBe(true);

    // Pre-move blocking decision must stay invisible and unusable after move-back.
    expect(() => inbox.operationSource(space.id, resultId, taskB.id)).toThrow(
      /^A prerequisite is still open\. Continue independent work\.$/,
    );
    expect(() => inbox.operationSource(space.id, resultId, taskA.id)).toThrow(
      "Reference a pending task in this Space.",
    );
    const workAfterBack = (await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorWork, {
      spaceId: space.id,
      resultId,
    })) as OrchestratorWork;
    expect(workAfterBack.results[0]?.waiting).toBe(0);
    expect(() =>
      inbox.account(
        space.id,
        resultId,
        taskB.id,
        "blocked",
        "Trying to reuse a pre-move decision after move-back.",
        actionId,
        report().revision,
      ),
    ).toThrow("Choose a current open or snoozed Action in this Space.");
    expect(decisionState(engine.store, space.id, actionId)).toBe("review");
    await expect(
      engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorWork, {
        spaceId: space.id,
        actionId,
      }),
    ).rejects.toThrow("Choose a report decision in this Space.");

    // Resolving and reopening a pre-move decision does not allow report management or link restoration.
    const resolvedPreMove = engine.store.actions.updateAction("test", {
      ...original,
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: nowIso(),
      resolution: { optionId: "csv" },
    });
    expect(resolvedPreMove.createdRevision).toBe(original.createdRevision);
    expect(canManageReportDecision(engine.store, resolvedPreMove)).toBe(false);
    // Even if taskA was released when the decision resolved before moving back, restoreDecisionLinks
    // must NOT re-block taskA on the pre-move decision.
    const revBeforeRestore = report().revision;
    inbox.restoreDecisionLinks(resolvedPreMove);
    expect(report().revision).toBe(revBeforeRestore);

    // Positive control: a NEW decision created on the moved-back thread postdates the move and works.
    const { actionId: freshId } = (await engine.mcpServer.callTool(binding, "echo_create_action", {
      kind: "review",
      environmentId: MASTER_ENV,
      threadId: decisionThreadId,
      ask: "Which post-move export format should we use?",
      summary: "Choose after the thread returned.",
      options: [{ id: "csv", label: "CSV", hint: "Export as CSV." }],
    })) as { actionId: ActionId };
    const fresh = engine.store.actions.getAction(freshId)!;
    expect(fresh.createdRevision!).toBeGreaterThanOrEqual(backOwner.revision);
    expect(engine.store.actions.actionPredatesMove(freshId, backOwner)).toBe(false);
    inbox.account(
      space.id,
      resultId,
      taskB.id,
      "blocked",
      "Post-move export format is undecided.",
      freshId,
      report().revision,
    );
    expect(() => inbox.operationSource(space.id, resultId, taskB.id)).toThrow(freshId);
    const freshWork = (await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorWork, {
      spaceId: space.id,
      actionId: freshId,
    })) as OrchestratorWork;
    expect(freshWork.results).toHaveLength(1);
    expect(freshWork.results[0]?.waiting).toBe(1);
  });

  it("blocks orchestratorWork linked lookup when only the decision thread moves away", async () => {
    const { setup } = createHarness();
    const {
      engine,
      inbox,
      space,
      binding,
      resultId,
      decisionThreadId,
      actionId,
      taskA,
      taskB,
      report,
    } = await setup("cross");

    inbox.account(
      space.id,
      resultId,
      taskA.id,
      "blocked",
      "The export format is undecided.",
      actionId,
      report().revision,
      [taskB.id],
    );
    const beforeMove = (await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorWork, {
      spaceId: space.id,
      actionId,
    })) as OrchestratorWork;
    await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      actionId,
      resolution: {
        optionId: "csv",
        stopItems: [{ resultId, revision: report().revision, itemIds: [taskA.id] }],
      },
      reportVersion: beforeMove.reportVersion,
      reportCommand: "stop",
    });

    const other = engine.store.createSpace({ actor: "test", name: "Other", color: "#22c55e" });
    engine.store.assignThread("test", {
      environmentId: MASTER_ENV,
      threadId: decisionThreadId,
      spaceId: other.id,
      mode: "move",
      expectedRevision: engine.store.getThreadAssignment(MASTER_ENV, decisionThreadId)!.revision,
    });

    const action = engine.store.actions.getAction(actionId)!;
    expect(canManageReportDecision(engine.store, action)).toBe(false);
    const read = (await engine.mcpServer.callTool(binding, "echo_read_action", { actionId })) as {
      action: { reportRecovery: { stoppedCount: number; unavailableCount: number } };
    };
    expect(read.action.reportRecovery).toMatchObject({ stoppedCount: 0, unavailableCount: 1 });
    await expect(
      engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorWork, {
        spaceId: space.id,
        actionId,
      }),
    ).rejects.toThrow("Choose a report decision in this Space.");
    await expect(
      engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorWork, {
        spaceId: space.id,
        actionId,
        includePending: true,
      }),
    ).rejects.toThrow("Choose a report decision in this Space.");
  });

  it("surfaces transitive user-stopped prerequisites in operationSource and rejects removed environments in account", async () => {
    const { setup } = createHarness();
    const { engine, inbox, space, binding } = await setup("space");

    const chainReply =
      "```echo-report\n" +
      JSON.stringify({
        version: 1,
        outcome: "partial",
        summary: "Chained steps.",
        changes: [],
        verification: [],
        evidence: [],
        decisions: [],
        blockers: [],
        nextSteps: [
          { key: "stepA", text: "Prepare export", dependsOn: [], evidenceKeys: [] },
          { key: "stepB", text: "Validate export", dependsOn: ["stepA"], evidenceKeys: [] },
          { key: "stepC", text: "Publish export", dependsOn: ["stepB"], evidenceKeys: [] },
          { key: "stepD", text: "Archive logs", dependsOn: [], evidenceKeys: [] },
        ],
      }) +
      "\n```";
    const chainThread = "thr_chain" as ThreadId;
    engine.store.assignThread("test", {
      environmentId: MASTER_ENV,
      threadId: chainThread,
      spaceId: space.id,
      mode: "bind",
    });
    engine.store.upsertManagedThread("test", {
      environmentId: MASTER_ENV,
      threadId: chainThread,
      spaceId: space.id,
      launchedByEcho: true,
      managed: true,
      purpose: "work",
      autoFollowUps: 0,
      reviewRound: 0,
    });
    const chainOwner = engine.store.getThreadAssignment(MASTER_ENV, chainThread)!;
    engine.store.workerCapture.register(chainOwner, true);
    const chainEvent = {
      id: "fev_chain" as FleetEventId,
      type: "run_settled" as const,
      environmentId: MASTER_ENV,
      threadId: chainThread,
      runId: "run_chain_1" as RunId,
      dedupeKey: "fev_chain",
      observedAt: nowIso(),
      processedAt: null,
      payload: {
        spaceId: space.id,
        projectId: PROJECT_ID,
        assignmentRevision: chainOwner.revision,
        status: "completed",
        latestReply: chainReply,
        captureState: "complete",
      },
    };
    engine.store.recordFleetEvent(chainEvent);
    inbox.capture(space.id, chainEvent, "Chain worker");

    const readChain = () => inbox.read(space.id, "fev_chain");
    const [stepA, stepB, stepC, stepD] = readChain().items.filter((i) => i.kind === "task");

    const { actionId: act1 } = (await engine.mcpServer.callTool(binding, "echo_create_action", {
      kind: "review",
      ask: "Which format for step A?",
      summary: "Choose step A format.",
      options: [{ id: "csv", label: "CSV", hint: "Export CSV." }],
    })) as { actionId: ActionId };
    inbox.account(
      space.id,
      "fev_chain",
      stepA!.id,
      "blocked",
      "Waiting on step A format choice.",
      act1,
      readChain().revision,
    );
    expect(() => inbox.operationSource(space.id, "fev_chain", stepC!.id)).toThrow(
      new RegExp(`prerequisite.*/echo/actions/${act1}`),
    );
    const w1 = (await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorWork, {
      spaceId: space.id,
      actionId: act1,
    })) as OrchestratorWork;
    await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      actionId: act1,
      resolution: {
        optionId: "csv",
        stopItems: [
          { resultId: "fev_chain", revision: readChain().revision, itemIds: [stepA!.id] },
        ],
      },
      reportVersion: w1.reportVersion,
      reportCommand: "stop",
    });

    // Transitive stop while stepC is pending surfaces user-stop guidance for act1.
    expect(() => inbox.operationSource(space.id, "fev_chain", stepC!.id)).toThrow(
      new RegExp(`user stopped a prerequisite.*/echo/actions/${act1}`),
    );

    // Transitive stop takes priority even when stepC is blocked on a second open decision.
    const { actionId: act2 } = (await engine.mcpServer.callTool(binding, "echo_create_action", {
      kind: "review",
      ask: "Which target bucket?",
      summary: "Choose destination.",
      options: [{ id: "prod", label: "Prod", hint: "Production bucket." }],
    })) as { actionId: ActionId };
    inbox.account(
      space.id,
      "fev_chain",
      stepB!.id,
      "blocked",
      "Validation depends on the destination.",
      act2,
      readChain().revision,
    );
    // Neither the nearer prerequisite nor the task's own decision may mask a stop.
    expect(() => inbox.operationSource(space.id, "fev_chain", stepC!.id)).toThrow(
      new RegExp(`user stopped a prerequisite.*/echo/actions/${act1}`),
    );
    inbox.account(
      space.id,
      "fev_chain",
      stepC!.id,
      "blocked",
      "Target bucket is undecided.",
      act2,
      readChain().revision,
    );
    expect(() => inbox.operationSource(space.id, "fev_chain", stepC!.id)).toThrow(
      new RegExp(`user stopped a prerequisite.*/echo/actions/${act1}`),
    );

    // account() rejects linking to an Action on a removed environment.
    const removedEnv = "env_removed" as EnvironmentId;
    engine.store.fleet.saveEnvironment("test", {
      environmentId: removedEnv,
      name: "OldWorker",
      role: "worker",
      endpointUrl: "http://127.0.0.1:4999",
      sessionSecretRef: "sec_old",
      scopes: [],
      status: "removed",
      t3Version: null,
      capabilities: [],
      versionWarning: null,
      lastSeenAt: null,
    });
    engine.store.assignThread("test", {
      environmentId: removedEnv,
      threadId: "thr_old" as ThreadId,
      spaceId: space.id,
      mode: "bind",
    });
    const removedAction = engine.store.actions.upsertAction("test", {
      spaceId: space.id,
      checkId: null,
      environmentId: removedEnv,
      threadId: "thr_old" as ThreadId,
      source: "orchestrator",
      sourceRef: null,
      dedupeKey: "removed-env-action",
      kind: "review",
      rank: 20,
      ask: "Old machine decision",
      summary: "Details",
      options: [{ id: "ok", label: "OK" }],
      steps: [],
      recommendation: null,
      evidence: [],
      effect: null,
      status: "open",
      snoozedUntil: null,
      resolvedBy: null,
      resolution: null,
      undo: null,
      resolvedAt: null,
    });
    expect(() =>
      inbox.account(
        space.id,
        "fev_chain",
        stepD!.id,
        "blocked",
        "Blocked on removed machine decision.",
        removedAction.id,
        readChain().revision,
      ),
    ).toThrow("Choose a current open or snoozed Action in this Space.");
  });

  it("keeps complete restart links and counts within the MCP budget for a long dependency chain", async () => {
    const { engine, space, binding, actionId, resultId, report, taskA } =
      await createHarness().setup("space");
    const ids = Array.from({ length: 32 }, (_, i) => `item_${String(i).padStart(20, "0")}`);
    const items = ids.map((id, i) => ({
      ...taskA,
      id,
      text: `Prepare export ${i}`,
      dependsOn: i ? [ids[i - 1]] : [],
    }));
    engine.store.database.db
      .prepare("UPDATE worker_result SET items_json=? WHERE id=?")
      .run(JSON.stringify(items), resultId);
    await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      actionId,
      resolution: { optionId: "csv" },
    });
    await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorControlReportItems, {
      actionId,
      optionId: "csv",
      spaceId: space.id,
      operation: "stop",
      resultId,
      revision: report().revision,
      itemIds: ids,
    });
    type History = ReturnType<typeof engine.wakeDispatcher.inbox.reportStopHistory>;
    const readAction = async () =>
      (await engine.mcpServer.callTool(binding, "echo_read_action", { actionId })) as {
        action: { reportRecovery: History["reportRecovery"] };
      };
    const result = await readAction();
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(20_000);
    const recovery = result.action.reportRecovery;
    expect(recovery.stoppedCount).toBe(ids.length);
    expect(recovery.hasMoreStoppedItems).toBe(true);
    expect(recovery.stoppedItems!.length).toBeGreaterThan(0);
    const selected = (href: string) =>
      new URL(href, "https://echo.invalid").searchParams.getAll("item");
    expect(selected(recovery.restartPath!)).toEqual(ids.map((id) => `${resultId}/${id}`));
    for (const entry of recovery.stoppedItems!) {
      expect(selected(entry.restartPath)).toEqual([`${resultId}/${entry.itemId}`]);
      if (entry.restartWithPrerequisitesPath)
        expect(selected(entry.restartWithPrerequisitesPath)).toContain(
          `${resultId}/${entry.itemId}`,
        );
    }

    // Historical selections can recur after many restarts of the same work.
    const saved = engine.store.actions.getAction(actionId)!;
    engine.store.actions.updateAction("test", {
      ...saved,
      resolution: {
        ...saved.resolution,
        stopItems: Array.from({ length: 30 }, () => saved.resolution!.stopItems![0]!),
      },
    });
    const large = await readAction();
    expect(Buffer.byteLength(JSON.stringify(large))).toBeLessThanOrEqual(20_000);
    expect(large.action).not.toHaveProperty("resolution.stopItems");
    expect(large.action.reportRecovery).toMatchObject({
      stopHistoryOmitted: true,
      stoppedCount: ids.length,
      restartPath: recovery.restartPath,
    });
    expect(large.action.reportRecovery.stoppedItems!.length).toBeGreaterThan(0);
  });

  it("projects server-derived prerequisiteState before includePending filtering, including exact step answers, delegation outcomes, and independent waiting/review flags", async () => {
    const { setup } = createHarness();
    const { engine, inbox, space, binding } = await setup("space");
    const db = engine.store.database.db;

    const richReply =
      "```echo-report\n" +
      JSON.stringify({
        version: 1,
        outcome: "partial",
        summary: "Complex dependencies.",
        changes: [],
        verification: [],
        evidence: [],
        decisions: [
          {
            key: "telemetry",
            question: "Include telemetry?",
            options: [
              { key: "no", label: "No", consequence: "Skip telemetry." },
              { key: "yes", label: "Yes", consequence: "Include telemetry." },
            ],
            allowCustom: false,
            evidenceKeys: [],
          },
          {
            key: "fmt",
            question: "Which format should we use?",
            options: [
              { key: "csv", label: "CSV", consequence: "Export CSV." },
              { key: "json", label: "JSON", consequence: "Export JSON." },
            ],
            allowCustom: false,
            evidenceKeys: [],
          },
        ],
        blockers: [],
        nextSteps: [
          { key: "prepare", text: "Prepare export", dependsOn: [], evidenceKeys: [] },
          { key: "openPrereq", text: "Check permissions", dependsOn: [], evidenceKeys: [] },
          { key: "reviewPrereq", text: "Dismissed extraction", dependsOn: [], evidenceKeys: [] },
          { key: "inspect", text: "Check export", dependsOn: ["prepare"], evidenceKeys: [] },
          {
            key: "both",
            text: "Publish after prepare and permissions",
            dependsOn: ["prepare", "openPrereq"],
            evidenceKeys: [],
          },
          {
            key: "stopAndReview",
            text: "Publish after prepare and review",
            dependsOn: ["prepare", "reviewPrereq"],
            evidenceKeys: [],
          },
          {
            key: "afterTelemetry",
            text: "Send telemetry",
            dependsOn: ["telemetry"],
            evidenceKeys: [],
          },
          {
            key: "afterFmt",
            text: "Run after format choice",
            dependsOn: ["fmt"],
            evidenceKeys: [],
          },
          { key: "delegDone", text: "Run child export", dependsOn: [], evidenceKeys: [] },
          {
            key: "afterDelegDone",
            text: "Verify child export",
            dependsOn: ["delegDone"],
            evidenceKeys: [],
          },
          { key: "delegCancel", text: "Run optional child", dependsOn: [], evidenceKeys: [] },
          {
            key: "afterDelegCancel",
            text: "Verify optional child",
            dependsOn: ["delegCancel"],
            evidenceKeys: [],
          },
        ],
      }) +
      "\n```";

    const richThread = "thr_rich" as ThreadId;
    engine.store.assignThread("test", {
      environmentId: MASTER_ENV,
      threadId: richThread,
      spaceId: space.id,
      mode: "bind",
    });
    engine.store.upsertManagedThread("test", {
      environmentId: MASTER_ENV,
      threadId: richThread,
      spaceId: space.id,
      launchedByEcho: true,
      managed: true,
      purpose: "work",
      autoFollowUps: 0,
      reviewRound: 0,
    });
    const richOwner = engine.store.getThreadAssignment(MASTER_ENV, richThread)!;
    engine.store.workerCapture.register(richOwner, true);
    const richEvent = {
      id: "fev_rich" as FleetEventId,
      type: "run_settled" as const,
      environmentId: MASTER_ENV,
      threadId: richThread,
      runId: "run_rich_1" as RunId,
      dedupeKey: "fev_rich",
      observedAt: nowIso(),
      processedAt: null,
      payload: {
        spaceId: space.id,
        projectId: PROJECT_ID,
        assignmentRevision: richOwner.revision,
        status: "completed",
        latestReply: richReply,
        captureState: "complete",
      },
    };
    engine.store.recordFleetEvent(richEvent);
    inbox.capture(space.id, richEvent, "Rich worker");

    const readRich = () => inbox.read(space.id, "fev_rich");
    const byText = (text: string) => readRich().items.find((i) => i.text === text)!;

    // Answer the routed 2-step report-question: telemetry="No", fmt="CSV", mark delivery completed.
    const telemetryItem = byText("Include telemetry?");
    const fmtItem = byText("Which format should we use?");
    const routedActionId = telemetryItem.disposition?.reference as ActionId;
    const routed = engine.store.actions.getAction(routedActionId)!;
    const runAfterChoice = () =>
      inbox.operationSource(space.id, "fev_rich", byText("Run after format choice").id);
    expect(runAfterChoice).toThrow(`/echo/actions/${routedActionId}`);
    const answers: Record<string, string> = {};
    for (const step of routed.steps) {
      answers[step.id] = step.question.includes("telemetry") ? "No" : "CSV";
    }
    await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      actionId: routedActionId,
      resolution: { answers },
    });
    db.prepare("UPDATE action_delivery SET state='completed' WHERE action_id=?").run(
      routedActionId,
    );
    expect(runAfterChoice().itemId).toBe(byText("Run after format choice").id);

    // Seed two delegated child runs: one completed & handled (ready), one cancelled (stopped).
    const setupChild = (
      threadId: ThreadId,
      runId: RunId,
      eventId: FleetEventId,
      effId: EffectId,
      status: "completed" | "cancelled",
      handled: boolean,
    ) => {
      engine.store.assignThread("test", {
        environmentId: MASTER_ENV,
        threadId,
        spaceId: space.id,
        mode: "bind",
      });
      engine.store.upsertManagedThread("test", {
        environmentId: MASTER_ENV,
        threadId,
        spaceId: space.id,
        launchedByEcho: true,
        managed: true,
        purpose: "work",
        autoFollowUps: 0,
        reviewRound: 0,
      });
      const childOwner = engine.store.getThreadAssignment(MASTER_ENV, threadId)!;
      engine.store.workerCapture.register(childOwner, true);
      const childEvent = {
        id: eventId,
        type: "run_settled" as const,
        environmentId: MASTER_ENV,
        threadId,
        runId,
        dedupeKey: eventId,
        observedAt: nowIso(),
        processedAt: null,
        payload: {
          spaceId: space.id,
          projectId: PROJECT_ID,
          assignmentRevision: childOwner.revision,
          status,
          latestReply:
            status === "completed"
              ? "```echo-report\n" +
                JSON.stringify({
                  version: 1,
                  outcome: "completed",
                  summary: "Done.",
                  changes: [],
                  verification: [],
                  evidence: [],
                  decisions: [],
                  blockers: [],
                  nextSteps: [],
                }) +
                "\n```"
              : "Cancelled.",
          captureState: "complete",
        },
      };
      engine.store.recordFleetEvent(childEvent);
      inbox.capture(space.id, childEvent, "Child worker");
      if (handled) {
        db.prepare("UPDATE worker_result SET handled_at=? WHERE id=?").run(nowIso(), eventId);
      }
      db.prepare(
        "INSERT INTO worker_command_receipt (effect_id, environment_id, thread_id, assignment_revision, run_id, accepted_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).run(effId, MASTER_ENV, threadId, childOwner.revision, runId, nowIso());
    };
    setupChild(
      "thr_child_done" as ThreadId,
      "run_cd" as RunId,
      "fev_cd" as FleetEventId,
      "eff_cd" as EffectId,
      "completed",
      true,
    );
    setupChild(
      "thr_child_cancel" as ThreadId,
      "run_cc" as RunId,
      "fev_cc" as FleetEventId,
      "eff_cc" as EffectId,
      "cancelled",
      false,
    );

    // Mark delegDone/delegCancel as delegated and reviewPrereq as extraction_error on the report.
    const delegDoneItem = byText("Run child export");
    const delegCancelItem = byText("Run optional child");
    const reviewPrereqItem = byText("Dismissed extraction");
    const rawItems = JSON.parse(
      String(
        db.prepare("SELECT items_json FROM worker_result WHERE id='fev_rich'").get()?.items_json,
      ),
    ) as Array<Record<string, unknown>>;
    for (const entry of rawItems) {
      if (entry.id === delegDoneItem.id) {
        entry.disposition = {
          kind: "delegated",
          reference: "eff_cd",
          reason: "Delegated.",
          at: nowIso(),
        };
      } else if (entry.id === delegCancelItem.id) {
        entry.disposition = {
          kind: "delegated",
          reference: "eff_cc",
          reason: "Delegated.",
          at: nowIso(),
        };
      } else if (entry.id === reviewPrereqItem.id) {
        entry.disposition = { kind: "extraction_error", reason: "Example only.", at: nowIso() };
      }
    }
    db.prepare("UPDATE worker_result SET items_json=? WHERE id='fev_rich'").run(
      JSON.stringify(rawItems),
    );

    // Stop `prepare` via act1, then query `includePending: true` under resolved `act2`.
    const { actionId: act1 } = (await engine.mcpServer.callTool(binding, "echo_create_action", {
      kind: "review",
      ask: "How should we proceed with the export preparation?",
      summary: "Decide whether preparation should stay queued or be held.",
      options: [
        {
          id: "hold",
          label: "Hold export",
          hint: "Leave preparation stopped until you restart it.",
        },
      ],
    })) as { actionId: ActionId };
    const { actionId: act2 } = (await engine.mcpServer.callTool(binding, "echo_create_action", {
      kind: "review",
      ask: "Should we keep secondary checks active?",
      summary: "Review remaining pending items.",
      options: [
        {
          id: "ok",
          label: "Keep active",
          hint: "Leave unrelated follow-ups eligible in the queue.",
        },
      ],
    })) as { actionId: ActionId };

    const prepareItem = byText("Prepare export");
    inbox.account(
      space.id,
      "fev_rich",
      prepareItem.id,
      "blocked",
      "Prepare depends on act1.",
      act1,
      readRich().revision,
    );
    const w1 = (await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorWork, {
      spaceId: space.id,
      actionId: act1,
    })) as OrchestratorWork;
    await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      actionId: act1,
      resolution: {
        optionId: "hold",
        stopItems: [
          { resultId: "fev_rich", revision: readRich().revision, itemIds: [prepareItem.id] },
        ],
      },
      reportVersion: w1.reportVersion,
      reportCommand: "stop",
    });
    await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      actionId: act2,
      resolution: { optionId: "ok" },
    });

    const otherWork = (await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorWork, {
      spaceId: space.id,
      actionId: act2,
      includePending: true,
    })) as OrchestratorWork;
    const projected = otherWork.results.find((r) => r.id === "fev_rich")!;
    // Prerequisites prepare, fmt, telemetry, delegDone, delegCancel are stripped by includePending: true.
    expect(projected.items.some((i) => i.id === prepareItem.id)).toBe(false);
    expect(projected.items.some((i) => i.id === fmtItem.id)).toBe(false);
    expect(projected.items.some((i) => i.id === delegDoneItem.id)).toBe(false);

    const itemByText = (text: string) => projected.items.find((i) => i.text === text)!;
    // Finding 5: stripped user-stopped prerequisite stays "stopped", stripped ready decision stays "ready".
    expect(itemByText("Check export").prerequisiteState).toEqual({
      status: "stopped",
      stoppedIds: [prepareItem.id],
      hasWaiting: false,
      hasReview: false,
    });
    expect(itemByText("Run after format choice").prerequisiteState).toEqual({
      status: "ready",
      stoppedIds: [],
      hasWaiting: false,
      hasReview: false,
    });
    // Finding 6.1: multi-step report-question scopes per-step answers ("No" auto-stopped
    // Send telemetry via recheckDependencies while leaving Run after format choice pending & ready).
    expect(projected.items.some((i) => i.text === "Send telemetry")).toBe(false);
    const fullWork = (await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorWork, {
      spaceId: space.id,
      resultId: "fev_rich",
    })) as OrchestratorWork;
    const sendTelemetry = fullWork.results[0]!.items.find((i) => i.text === "Send telemetry")!;
    expect(sendTelemetry.disposition?.kind).toBe("stopped");
    expect(sendTelemetry.prerequisiteState).toEqual({
      status: "stopped",
      stoppedIds: [telemetryItem.id],
      hasWaiting: false,
      hasReview: false,
    });
    // Finding 6.1: delegated child run outcomes (completed+handled -> ready, cancelled -> stopped).
    expect(itemByText("Verify child export").prerequisiteState).toEqual({
      status: "ready",
      stoppedIds: [],
      hasWaiting: false,
      hasReview: false,
    });
    expect(projected.items.some((i) => i.text === "Verify optional child")).toBe(false);
    const verifyOptional = fullWork.results[0]!.items.find(
      (i) => i.text === "Verify optional child",
    )!;
    expect(verifyOptional.disposition?.kind).toBe("stopped");
    expect(verifyOptional.prerequisiteState).toEqual({
      status: "stopped",
      stoppedIds: [delegCancelItem.id],
      hasWaiting: false,
      hasReview: false,
    });
    // Independent hasWaiting and hasReview flags preserved alongside stoppedIds for mixed prerequisites.
    expect(itemByText("Publish after prepare and permissions").prerequisiteState).toEqual({
      status: "stopped",
      stoppedIds: [prepareItem.id],
      hasWaiting: true,
      hasReview: false,
    });
    expect(itemByText("Publish after prepare and review").prerequisiteState).toEqual({
      status: "stopped",
      stoppedIds: [prepareItem.id],
      hasWaiting: false,
      hasReview: true,
    });

    // The restart links shared by the coordinator must see these same live
    // statuses, including the delivered answer and completed delegation.
    const fmt = itemByText("Run after format choice").id;
    const delegated = itemByText("Verify child export").id;
    const mixed = itemByText("Publish after prepare and permissions").id;
    await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorControlReportItems, {
      actionId: act1,
      optionId: "hold",
      spaceId: space.id,
      operation: "stop",
      resultId: "fev_rich",
      revision: readRich().revision,
      itemIds: [fmt, delegated, mixed],
    });
    const { reportRecovery } = inbox.reportStopHistory(engine.store.actions.getAction(act1)!);
    const stopped = new Map(reportRecovery.stoppedItems!.map((item) => [item.itemId, item]));
    expect(stopped.get(fmt)).not.toHaveProperty("prerequisites");
    expect(stopped.get(delegated)).not.toHaveProperty("prerequisites");
    expect(stopped.get(mixed)?.prerequisites).toEqual({
      stoppedSameDecisionIds: [prepareItem.id],
      hasOpenPrerequisite: true,
    });
  });
});
