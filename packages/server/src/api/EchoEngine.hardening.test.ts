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
  type Action,
  type BoardId,
  type BoardSlug,
  type EchoDeltaEntity,
  type EchoProjectId,
  type EffectPayload,
  type EnvironmentId,
  type GoalId,
  type ProjectId,
  type ThreadId,
  type WidgetRecord,
  type WidgetSlug,
} from "@echo/contracts";
import { evaluateActionGate } from "../engine/ActionGate.ts";
import { Budgets } from "../engine/Budgets.ts";
import { EffectExecutor } from "../engine/EffectExecutor.ts";
import { OrchestratorThreads } from "../engine/OrchestratorThreads.ts";
import { ReviewLoop } from "../engine/ReviewLoop.ts";
import { WakeDispatcher } from "../engine/WakeDispatcher.ts";
import { FleetMirror } from "../fleet/FleetMirror.ts";
import type { GatewayThreadShell, T3Gateway } from "../fleet/T3Gateway.ts";
import type { EchoAuthenticatedUser, EchoHost } from "../host/EchoHost.ts";
import { EchoDatabase } from "../persistence/EchoDatabase.ts";
import { EchoStore } from "../persistence/EchoStore.ts";
import { ChangeFeed } from "./ChangeFeed.ts";
import { EchoEngine } from "./EchoEngine.ts";

const ALL_SCOPES = [
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  AuthTerminalOperateScope,
  AuthAccessWriteScope,
] as const;

const ADMIN_A: EchoAuthenticatedUser = {
  sessionId: "sess_admin_a",
  subject: "alice",
  scopes: [...ALL_SCOPES],
};

const ADMIN_B: EchoAuthenticatedUser = {
  sessionId: "sess_admin_b",
  subject: "bob",
  scopes: [...ALL_SCOPES],
};

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()!();
  }
});

function createEngineFixture() {
  const tmpDir = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-hardening-"));
  let shells: Array<GatewayThreadShell> = [];
  const executedEffects: Array<EffectPayload> = [];
  const wakeDispatches: Array<{
    readonly orchestratorThreadId: ThreadId | null;
    readonly workspacePath: string;
    readonly title?: string;
    readonly prompt: string;
  }> = [];
  const modelSelectionUpdates: Array<{
    readonly threadId: ThreadId;
    readonly provider: string;
    readonly model: string;
    readonly effort?: string;
  }> = [];

  const host: EchoHost = {
    echoHome: tmpDir,
    masterEnvironmentId: "env_master" as EnvironmentId,
    masterLoopbackUrl: "http://127.0.0.1:3773",
    masterVersion: "0.1.14",
    getMasterLoopbackToken: async () => "loopback_tok",
    getSecret: async () => null,
    setSecret: async () => undefined,
    deleteSecret: async () => undefined,
    registerOrchestratorMcp: async () => undefined,
    issueMasterPairingCredential: async (input) => ({
      pairingUrl: `http://127.0.0.1:3773/pair?label=${encodeURIComponent(input.label)}`,
      sessionId: `pair_${Math.random().toString(36).slice(2, 8)}`,
    }),
    revokeMasterSession: async () => true,
    ensureMasterOrchestratorThread: async (input) => ({
      threadId: input.existingThreadId ?? (`thr_orch_${Math.random().toString(36).slice(2, 8)}` as ThreadId),
      projectId: "t3proj_orch" as ProjectId,
    }),
    setMasterOrchestratorModelSelection: async (input) => {
      modelSelectionUpdates.push(input);
    },
  };

  const gateway: T3Gateway = {
    redeemPairingUrl: async () => {
      throw new Error("unused");
    },
    createScopedPairingCredential: async () => ({
      pairingUrl: "http://worker/pair",
      sessionId: "ws_1",
    }),
    revokeWorkerSession: async () => true,
    pollShellDelta: async (envId) => ({
      environmentId: envId,
      cursor: 1,
      threads: shells.filter((s) => s.environmentId === envId),
    }),
    readThreadDigest: async (envId, threadId) => ({
      environmentId: envId,
      threadId,
      title: "Thread",
      status: "completed",
      latestReply: "ok",
      pendingRequests: [],
      changedFiles: [],
      pullRequests: [],
    }),
    readThreadDiff: async () => ({
      repository: "echo/app",
      fromBranch: "",
      toBranch: "main",
      additions: 1,
      deletions: 0,
      files: [{ path: "src/a.ts", additions: 1, deletions: 0 }],
      patch: "diff --git a/src/a.ts b/src/a.ts\n@@ -1 +1,2 @@\n+export const a = 1;\n",
      truncated: false,
    }),
    readPullRequest: async () => ({
      number: 7,
      repository: "echo/app",
      title: "PR 7",
      state: "open",
      headSha: "sha_current",
      baseBranch: "main",
      url: "https://github.com/echo/app/pull/7",
      checks: [{ name: "ci", status: "ok", detail: "green" }],
      allChecksGreen: true,
    }),
    checkFileExists: async () => false,
    runApprovedCommand: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
    executeEffect: async (effect) => {
      executedEffects.push(effect);
      return { threadId: "thr_1" as ThreadId };
    },
    sendMasterOrchestratorWake: async (input) => {
      wakeDispatches.push({
        orchestratorThreadId: input.orchestratorThreadId,
        workspacePath: input.workspacePath,
        ...(input.title === undefined ? {} : { title: input.title }),
        prompt: input.prompt,
      });
      return {
        threadId: input.orchestratorThreadId ?? ("thr_orch_1" as ThreadId),
        runId: "run_1" as any,
      };
    },
    askSideChat: async () => ({ answer: "ok", sideChatThreadId: null }),
  };

  const engine = new EchoEngine({
    host,
    gateway,
    dbPath: Path.join(tmpDir, "echo.sqlite"),
    disableBackgroundTimers: true,
    sandbox: {
      run: async () => ({
        data: { ok: true },
        tree: { type: "empty", message: "ok" },
        durationMs: 5,
      }),
    },
  });

  cleanups.push(() => {
    engine.stop();
    Fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  return {
    tmpDir,
    engine,
    executedEffects,
    wakeDispatches,
    modelSelectionUpdates,
    host,
    gateway,
    setShells: (next: Array<GatewayThreadShell>) => {
      shells = next;
    },
  };
}

describe("EchoEngine P0/P1 hardening & new RPCs", () => {
  it("scopes RPC mutation idempotency cache strictly by (mutationId, method, actor)", async () => {
    const { engine } = createEngineFixture();
    await engine.start();

    // Admin A creates a project with mutationId "mut_shared"
    const projA = (await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.projectsCreate, {
      mutationId: "mut_shared",
      name: "Alice Project",
      color: "#3b82f6",
    })) as { id: string; name: string };

    // Same user + same method + same mutationId -> replays cached response
    const projAReplay = (await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.projectsCreate, {
      mutationId: "mut_shared",
      name: "Ignored Duplicate",
      color: "#000000",
    })) as { id: string; name: string };
    expect(projAReplay.id).toBe(projA.id);
    expect(projAReplay.name).toBe("Alice Project");

    // DIFFERENT user (Admin B) reusing the SAME mutationId MUST NOT receive Alice's cached response!
    const projB = (await engine.handleRpc(ADMIN_B, ECHO_RPC_METHODS.projectsCreate, {
      mutationId: "mut_shared",
      name: "Bob Project",
      color: "#10b981",
    })) as { id: string; name: string };
    expect(projB.id).not.toBe(projA.id);
    expect(projB.name).toBe("Bob Project");

    // SAME user reusing the SAME mutationId on a DIFFERENT method MUST NOT replay the wrong RPC response!
    const enrolled = (await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.fleetEnrolDevice, {
      mutationId: "mut_shared",
      label: "Alice Phone",
    })) as { device?: { label: string } };
    expect(enrolled.device?.label).toBe("Alice Phone");
  });

  it("blocks widgetsApproveExec scope bypass when widget also declares http or mcp without settings:write", async () => {
    const { engine } = createEngineFixture();
    await engine.start();

    const widget = (await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.widgetsSaveFiles, {
      mutationId: "w_combo_1",
      slug: "combo-widget",
      commitMessage: "Create http+exec widget",
      files: {
        "widget.json": JSON.stringify({
          schemaVersion: 1,
          id: "combo-widget",
          title: "Combo Widget",
          icon: "terminal",
          sizes: ["l"],
          defaultSize: "l",
          refreshSeconds: 60,
          capabilities: {
            http: ["https://api.example.com"],
            exec: [{ command: "git", args: ["status"], timeoutMs: 2000, maxOutputBytes: 4096 }],
          },
        }),
        "index.ts": `import { defineWidget, ui } from "@echo/widget-sdk"; export default defineWidget({ read: async () => ({}), render: () => ui.empty("ok") });`,
      },
    })) as WidgetRecord;

    const terminalOnlyUser: EchoAuthenticatedUser = {
      sessionId: "sess_term_only",
      subject: "term_user",
      scopes: [AuthOrchestrationReadScope, AuthTerminalOperateScope],
    };

    // Missing AuthSettingsWriteScope -> MUST reject with insufficient_scope!
    await expect(
      engine.handleRpc(terminalOnlyUser, ECHO_RPC_METHODS.widgetsApproveExec, {
        mutationId: "approve_bypass_attempt",
        widgetId: widget.id,
      }),
    ).rejects.toMatchObject({
      code: "insufficient_scope",
      requiredScope: AuthSettingsWriteScope,
    });

    // User with BOTH terminal:operate AND settings:write succeeds
    const approved = await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.widgetsApproveExec, {
      mutationId: "approve_valid",
      widgetId: widget.id,
    });
    expect(approved).toBeTruthy();
  });

  it("delivers freeform resolution.note & resolution.answers on t3_request input Actions and blocks double-resolution/snooze/dismiss", async () => {
    const { engine, executedEffects } = createEngineFixture();
    await engine.start();

    const proj = engine.store.createProject({ actor: "user", name: "Input Proj", color: "#3b82f6" });

    // Create a t3_request input Action that ALSO has a blank default `action.effect`
    const inputAction = engine.store.upsertAction("system", {
      echoProjectId: proj.id,
      checkId: null,
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_in_1" as ThreadId,
      source: "t3_request",
      sourceRef: "req_input_1",
      dedupeKey: "t3req:env_master:thr_in_1:req_input_1",
      kind: "input",
      rank: 5,
      ask: "Which schema layout?",
      summary: "Need schema layout",
      options: [],
      steps: [],
      recommendation: null,
      evidence: [],
      effect: {
        kind: "answer_request",
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_in_1" as ThreadId,
        requestId: "req_input_1",
        source: "t3_request",
      },
      status: "open",
      snoozedUntil: null,
      resolvedBy: null,
      resolution: null,
      undo: null,
      resolvedAt: null,
    });

    await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.actionsResolve, {
      mutationId: "res_freeform",
      actionId: inputAction.id,
      resolution: {
        note: "Use JSONB with a GIN index",
        answers: { q1: "jsonb", q2: "gin" },
      },
    });

    expect(executedEffects).toHaveLength(1);
    expect(executedEffects[0]).toEqual({
      kind: "answer_request",
      environmentId: "env_master",
      threadId: "thr_in_1",
      requestId: "req_input_1",
      source: "t3_request",
      text: "Use JSONB with a GIN index",
      answers: { q1: "jsonb", q2: "gin" },
    });

    // Double-resolving, snoozing, waking, or dismissing an already-resolved Action MUST throw conflict!
    await expect(
      engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.actionsResolve, {
        mutationId: "res_double",
        actionId: inputAction.id,
        resolution: { note: "again" },
      }),
    ).rejects.toMatchObject({ code: "conflict" });

    await expect(
      engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.actionsSnooze, {
        mutationId: "snooze_resolved",
        actionId: inputAction.id,
        snoozedUntil: "2027-01-01T00:00:00.000Z",
      }),
    ).rejects.toMatchObject({ code: "conflict" });

    await expect(
      engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.actionsDismiss, {
        mutationId: "dismiss_resolved",
        actionId: inputAction.id,
      }),
    ).rejects.toMatchObject({ code: "conflict" });

    await expect(
      engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.actionsWake, {
        mutationId: "wake_resolved",
        actionId: inputAction.id,
      }),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("supports goalsDelete, projectsDelete, widgetsDelete (blocking built-ins), orchestratorSetProfile, dismiss_goal cleanup, and board protections", async () => {
    const { engine, modelSelectionUpdates } = createEngineFixture();
    await engine.start();

    const emittedDeltas: Array<EchoDeltaEntity> = [];
    engine.feed.subscribe(
      engine.database.getRevision(),
      () => engine.store.getSnapshot(),
      (ev) => {
        if (ev.type === "delta") emittedDeltas.push(...ev.changes);
      },
    );

    const proj = (await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.projectsCreate, {
      mutationId: "p_new",
      name: "Lifecycle Proj",
      color: "#6366f1",
    })) as { id: EchoProjectId };

    // 1. dismiss_goal deletes proposed paused goal cleanly
    const binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(proj.id);
    const proposal = (await engine.mcpServer.callTool(binding, "echo_propose_goal", {
      title: "Temporary Proposal",
      checks: [{ text: "Check A", decider: "human" }],
    })) as { goalId: GoalId; actionId: string };
    expect(engine.store.getGoal(proposal.goalId)?.status).toBe("paused");
    await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.actionsResolve, {
      mutationId: "dismiss_prop_1",
      actionId: proposal.actionId,
      resolution: { optionId: "dismiss_goal" },
    });
    expect(engine.store.getGoal(proposal.goalId)).toBeNull();
    expect(emittedDeltas.some((d) => d.kind === "goal_deleted" && d.id === proposal.goalId)).toBe(true);

    // 2. goalsDelete removes goal + emits goal_deleted
    const g = (await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.goalsCreate, {
      mutationId: "g_1",
      echoProjectId: proj.id,
      title: "Delete me",
    })) as { id: GoalId };
    const delGoalRes = (await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.goalsDelete, {
      mutationId: "g_del_1",
      goalId: g.id,
    })) as { removed: boolean };
    expect(delGoalRes.removed).toBe(true);
    expect(engine.store.getGoal(g.id)).toBeNull();

    // 3. orchestratorSetProfile persists Home & Project profile + updates live thread model selection
    const homeThread = (await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.orchestratorEnsureThread, {
      mutationId: "ensure_home",
      echoProjectId: null,
    })) as { threadId: ThreadId };
    const homeProfile = await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.orchestratorSetProfile, {
      mutationId: "prof_home",
      echoProjectId: null,
      profile: { provider: "codex", model: "gpt-5.4", effort: "high" },
    });
    expect(homeProfile).toEqual({ provider: "codex", model: "gpt-5.4", effort: "high" });
    expect(engine.store.getHomeOrchestratorProfile()).toEqual({
      provider: "codex",
      model: "gpt-5.4",
      effort: "high",
    });
    expect(modelSelectionUpdates[0]).toEqual({
      threadId: homeThread.threadId,
      provider: "codex",
      model: "gpt-5.4",
      effort: "high",
    });

    const projThread = (await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.orchestratorEnsureThread, {
      mutationId: "ensure_proj",
      echoProjectId: proj.id,
    })) as { threadId: ThreadId };
    await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.orchestratorSetProfile, {
      mutationId: "prof_proj",
      echoProjectId: proj.id,
      profile: { provider: "claudeAgent", model: "claude-opus-4-6", effort: "medium" },
    });
    expect(engine.store.getPolicy(proj.id)?.orchestratorProfile).toEqual({
      provider: "claudeAgent",
      model: "claude-opus-4-6",
      effort: "medium",
    });
    expect(modelSelectionUpdates[1]).toEqual({
      threadId: projThread.threadId,
      provider: "claudeAgent",
      model: "claude-opus-4-6",
      effort: "medium",
    });

    // 4. widgetsDelete deletes custom widget (emits widget_deleted) & blocks built-in slugs with forbidden
    await expect(
      engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.widgetsDelete, {
        mutationId: "del_builtin",
        slug: "brief",
      }),
    ).rejects.toMatchObject({ code: "forbidden" });

    const customWidget = (await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.widgetsCreate, {
      mutationId: "w_del_create",
      slug: "temp-custom",
      title: "Temp Custom",
    })) as WidgetRecord;
    const delW = (await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.widgetsDelete, {
      mutationId: "w_del_exec",
      slug: "temp-custom",
    })) as { removed: boolean };
    expect(delW.removed).toBe(true);
    expect(emittedDeltas.some((d) => d.kind === "widget_deleted" && d.id === customWidget.id)).toBe(
      true,
    );

    // 5. Board slug reservation ("board"), deduplication, default-board deletion block, and board_widget_deleted emission
    const b1 = (await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.boardsCreate, {
      mutationId: "b_1",
      echoProjectId: null,
      slug: "board" as BoardSlug,
      title: "Custom Board",
    })) as { id: BoardId; slug: string };
    expect(b1.slug).toBe("board-2");
    const b2 = (await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.boardsCreate, {
      mutationId: "b_2",
      echoProjectId: null,
      slug: "ops" as BoardSlug,
      title: "Ops 1",
    })) as { id: BoardId; slug: string };
    const b3 = (await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.boardsCreate, {
      mutationId: "b_3",
      echoProjectId: null,
      slug: "ops" as BoardSlug,
      title: "Ops 2",
    })) as { id: BoardId; slug: string };
    expect(b2.slug).toBe("ops");
    expect(b3.slug).toBe("ops-2");

    await expect(
      engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.boardsDelete, {
        mutationId: "b_del_default",
        boardId: "board_home_default",
      }),
    ).rejects.toMatchObject({ code: "forbidden" });

    const builtinUsage = engine.store.getWidgetBySlug("usage_and_limits")!;
    const bw = engine.store.placeBoardWidget("user", b2.id, builtinUsage.id, "l");
    await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.boardsDelete, {
      mutationId: "b_del_ops",
      boardId: b2.id,
    });
    expect(emittedDeltas.some((d) => d.kind === "board_widget_deleted" && d.id === bw.id)).toBe(true);

    // 6. projectsDelete deletes project and emits project_deleted
    const delP = (await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.projectsDelete, {
      mutationId: "p_del",
      echoProjectId: proj.id,
    })) as { removed: boolean };
    expect(delP.removed).toBe(true);
    expect(engine.store.getProject(proj.id)).toBeNull();
    expect(emittedDeltas.some((d) => d.kind === "project_deleted" && d.id === proj.id)).toBe(true);
  });

  it("hardens EchoDatabase rollback revision, ChangeFeed throwing listeners, ActionGate glob/budget checks, EffectExecutor headSha & autoFollowUps, ReviewLoop strict REVIEW_CLEAN, OrchestratorThreads rotation preservation, and WakeDispatcher inFlight TTL", async () => {
    const { tmpDir, host, gateway } = createEngineFixture();

    // 1. EchoDatabase preserves revision on rollback
    const db = new EchoDatabase(Path.join(tmpDir, "rollback.sqlite"));
    cleanups.push(() => db.close());
    const startRev = db.getRevision();
    expect(() =>
      db.transaction(() => {
        db.bumpRevision();
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(db.getRevision()).toBe(startRev);

    // 2. ChangeFeed isolates throwing listener so healthy listeners still receive events
    const feed = new ChangeFeed();
    const store = new EchoStore(db, feed);
    const received: Array<number> = [];
    feed.subscribe(
      0,
      () => store.getSnapshot(),
      () => {
        throw new Error("broken subscriber");
      },
    );
    feed.subscribe(
      0,
      () => store.getSnapshot(),
      (ev) => {
        if (ev.type === "delta") received.push(ev.revision);
      },
    );
    const proj = store.createProject({ actor: "user", name: "Engine Test", color: "#3b82f6" });
    expect(received.length).toBeGreaterThan(0);

    // 3. ActionGate glob landingBranches + budgetsRemaining + managedThread checks
    const policy = store.getPolicy(proj.id)!;
    const managed = store.upsertManagedThread("user", {
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_m1" as ThreadId,
      echoProjectId: proj.id,
      launchedByEcho: true,
      managed: true,
      purpose: "work",
      autoFollowUps: 0,
      reviewRound: 0,
    });
    const globAllowed = evaluateActionGate(
      {
        kind: "merge_pr",
        environmentId: "env_master" as EnvironmentId,
        projectId: "t3proj_1" as ProjectId,
        threadId: "thr_m1" as ThreadId,
        pullRequestNumber: 7,
        method: "squash",
        expectedHeadSha: "sha_current",
        targetBranch: "release/v1.2",
      },
      { ...policy, landingMode: "merge", landingBranches: ["release/*"], protectedBranches: ["main"] },
      { budgetsRemaining: true, managedThread: managed, reviewClean: true, ciGreen: true, headShaMatches: true },
    );
    expect(globAllowed.verdict).toBe("allow");

    const headMismatch = evaluateActionGate(
      {
        kind: "merge_pr",
        environmentId: "env_master" as EnvironmentId,
        projectId: "t3proj_1" as ProjectId,
        threadId: "thr_m1" as ThreadId,
        pullRequestNumber: 7,
        method: "squash",
        expectedHeadSha: "sha_stale",
        targetBranch: "release/v1.2",
      },
      { ...policy, landingMode: "merge", landingBranches: ["release/*"], protectedBranches: ["main"] },
      { budgetsRemaining: true, managedThread: managed, reviewClean: true, ciGreen: true, headShaMatches: false },
    );
    expect(headMismatch.verdict).toBe("ask");

    const budgetBlocked = evaluateActionGate(
      {
        kind: "answer_request",
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_m1" as ThreadId,
        requestId: "req_1",
        source: "t3_request",
        decision: "approve",
      },
      { ...policy, handleSmallThings: true },
      { budgetsRemaining: false, managedThread: managed },
    );
    expect(budgetBlocked.verdict).toBe("ask");

    // 4. EffectExecutor verifies headSha before merge_pr AND does NOT increment autoFollowUps on user/undo send_message
    const budgets = new Budgets(store);
    const executor = new EffectExecutor(store, gateway, budgets);
    const dummyAction: Action = store.upsertAction("system", {
      echoProjectId: proj.id,
      checkId: null,
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_m1" as ThreadId,
      source: "engine",
      sourceRef: null,
      dedupeKey: "dk_exec_test",
      kind: "approval",
      rank: 1,
      ask: "Test",
      summary: "Test",
      options: [],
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

    const staleMerge = await executor.executeUserApprovedEffect({
      actor: "user:alice",
      action: dummyAction,
      payload: {
        kind: "merge_pr",
        environmentId: "env_master" as EnvironmentId,
        projectId: "t3proj_1" as ProjectId,
        pullRequestNumber: 7,
        targetBranch: "main",
        method: "squash",
        expectedHeadSha: "sha_outdated",
      },
      expectedDigest: null,
    });
    expect(staleMerge.effect.status).toBe("failed");
    expect(staleMerge.error).toContain("expectedHeadSha");

    await executor.executeUserApprovedEffect({
      actor: "user:alice",
      action: dummyAction,
      payload: {
        kind: "send_message",
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_m1" as ThreadId,
        message: "Human note",
      },
      expectedDigest: null,
    });
    expect(store.getManagedThread("env_master" as EnvironmentId, "thr_m1" as ThreadId)?.autoFollowUps).toBe(0);

    // 5. OrchestratorThreads preserves rotationState when threadId is unchanged
    const orchThreads = new OrchestratorThreads(host, store);
    orchThreads.setThreadId(proj.id, "thr_same" as ThreadId, "system");
    for (let i = 0; i < 24; i += 1) {
      orchThreads.recordWakeDelivered(proj.id, "thr_same" as ThreadId);
    }
    // Re-setting the SAME threadId MUST NOT clear accumulated turn count!
    orchThreads.setThreadId(proj.id, "thr_same" as ThreadId, "system");
    expect(orchThreads.getActiveThreadIdOrRotate(proj.id)).toBeNull();
    // Re-attach fresh thread for WakeDispatcher check below
    orchThreads.setThreadId(proj.id, "thr_fresh" as ThreadId, "system");

    // 6. ReviewLoop requires strict REVIEW_CLEAN marker (rejects "This is not clean") and handles empty fromBranch
    let reviewerReply = "This is not clean — fix edge case.";
    let launchCount = 0;
    const reviewGw: T3Gateway = {
      ...gateway,
      executeEffect: async (eff) => {
        if (eff.kind === "launch_thread") {
          launchCount += 1;
          return { threadId: `thr_rev_${launchCount}` as ThreadId };
        }
        return { threadId: "thr_m1" as ThreadId };
      },
      readThreadDigest: async (envId, tid) => ({
        environmentId: envId,
        threadId: tid,
        title: "Review",
        status: "completed",
        latestReply: reviewerReply,
        pendingRequests: [],
        changedFiles: [],
        pullRequests: [],
      }),
    };
    const reviewExec = new EffectExecutor(store, reviewGw, budgets);
    const reviewLoop = new ReviewLoop(store, reviewGw, reviewExec);
    store.updatePolicy("user", proj.id, { reviewEnabled: true, reviewMaxRounds: 1 });
    const launched = await reviewLoop.onThreadSettled({
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_m1" as ThreadId,
      projectId: "t3proj_1" as ProjectId,
      status: "completed",
    });
    expect(launched.state).toBe("launched_review");
    const nonClean = await reviewLoop.onThreadSettled({
      environmentId: "env_master" as EnvironmentId,
      threadId: launched.reviewThreadId!,
      projectId: "t3proj_1" as ProjectId,
      status: "completed",
    });
    expect(nonClean.state).toBe("ready_for_human");
    expect(nonClean.action?.summary).toContain("remaining notes");
    // Empty fromBranch fell back cleanly to threadId ("thr_m1") instead of empty string!
    expect(nonClean.action?.ask).toContain("thr_m1");

    // 7. WakeDispatcher recovers stale inFlight locks past TTL
    const mirror = new FleetMirror(store, gateway);
    let wakeSends = 0;
    const wakeGw: T3Gateway = {
      ...gateway,
      sendMasterOrchestratorWake: async () => {
        wakeSends += 1;
        return { threadId: "thr_same" as ThreadId, runId: "run_wake" as any };
      },
    };
    const dispatcher = new WakeDispatcher(store, mirror, wakeGw, budgets, orchThreads, {
      coalesceMs: 10_000,
      maxCoalesceMs: 60_000,
      inFlightTtlMs: 150,
    });
    dispatcher.enqueueWake({ echoProjectId: proj.id, reason: "First wake" });
    await dispatcher.flushScope(proj.id);
    expect(wakeSends).toBe(1);
    // Immediately blocked while in-flight
    dispatcher.enqueueWake({ echoProjectId: proj.id, reason: "Concurrent wake" });
    const skipped = await dispatcher.flushScope(proj.id);
    expect(skipped).toBeNull();
    // Wait past TTL -> stale in-flight lock automatically cleared so next wake succeeds!
    await new Promise((r) => setTimeout(r, 200));
    const recovered = await dispatcher.flushScope(proj.id);
    expect(recovered).not.toBeNull();
    expect(wakeSends).toBe(2);
    dispatcher.stop();
  });

  it("upgrades existing orchestrator workspaces on ensureOrchestratorWorkspace to disable bypass/auto modes and deny all host tools", async () => {
    const { engine } = createEngineFixture();
    await engine.start();

    const homeBinding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(null);
    const settingsPath = Path.join(homeBinding.workspacePath, ".claude", "settings.local.json");

    // Simulate an older/weakened settings.local.json from a previous version
    Fs.writeFileSync(
      settingsPath,
      JSON.stringify({ permissions: { allow: ["mcp__echo__*"], deny: ["Bash(*)"] } }),
      "utf8",
    );

    // Re-ensuring the workspace MUST rewrite settings.local.json & standing briefs in place
    await engine.orchestratorThreads.ensureOrchestratorWorkspace(null);
    const upgraded = JSON.parse(Fs.readFileSync(settingsPath, "utf8"));
    expect(upgraded.enableAllProjectMcpServers).toBe(true);
    expect(upgraded.permissions.disableBypassPermissionsMode).toBe("disable");
    expect(upgraded.permissions.disableAutoMode).toBe("disable");
    expect(upgraded.permissions.allow).toEqual(["mcp__echo__*"]);
    expect(upgraded.permissions.deny).toEqual(
      expect.arrayContaining([
        "Bash(*)",
        "Edit(*)",
        "Write(*)",
        "MultiEdit(*)",
        "NotebookEdit(*)",
        "WebFetch(*)",
        "WebSearch(*)",
        "Read(*)",
        "Glob(*)",
        "Grep(*)",
        "LS(*)",
        "Agent(*)",
        "Task(*)",
      ]),
    );

    for (const briefFile of ["CLAUDE.md", "AGENTS.md", "GEMINI.md"]) {
      const brief = Fs.readFileSync(Path.join(homeBinding.workspacePath, briefFile), "utf8");
      expect(brief).toContain("echo_build_widget");
      expect(brief).not.toContain("echo_upsert_widget");
    }

    // Widget builder workspaces also receive locked settings.local.json + SDK briefs
    const builderBinding = await engine.orchestratorThreads.ensureWidgetBuilderWorkspace(
      "fip-radio" as WidgetSlug,
      { title: "FIP Radio", targetBoardLabel: "Home · Board" },
    );
    const builderSettings = JSON.parse(
      Fs.readFileSync(Path.join(builderBinding.workspacePath, ".claude", "settings.local.json"), "utf8"),
    );
    expect(builderSettings.enableAllProjectMcpServers).toBe(true);
    expect(builderSettings.permissions.disableBypassPermissionsMode).toBe("disable");
    expect(builderSettings.permissions.disableAutoMode).toBe("disable");
    expect(builderSettings.permissions.allow).toEqual(["mcp__echo__*"]);
    expect(builderSettings.permissions.deny).toEqual(expect.arrayContaining(["Bash(*)", "Edit(*)", "Write(*)"]));
    for (const briefFile of ["CLAUDE.md", "AGENTS.md", "GEMINI.md"]) {
      const brief = Fs.readFileSync(Path.join(builderBinding.workspacePath, briefFile), "utf8");
      expect(brief).toContain("fip-radio");
      expect(brief).toContain("echo_read_widget");
      expect(brief).toContain("echo_upsert_widget");
      expect(brief).toContain("echo_check_widget");
      expect(brief).toContain("ui.audio");
      expect(brief).toContain("completed: true");
    }
  });

  it("runs widgetsStartBuild in a dedicated widget builder thread, blocks premature placement while building, and auto-places only on completion or capability approval", async () => {
    const { engine, wakeDispatches, executedEffects, setShells } = createEngineFixture();
    await engine.start();

    // Ensure Home & Project orchestrator threads exist first so we can verify builderThreadId is distinct!
    const homeOrch = (await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.orchestratorEnsureThread, {
      mutationId: "ensure_home_wb",
      echoProjectId: null,
    })) as { threadId: ThreadId };
    const proj = (await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.projectsCreate, {
      mutationId: "proj_wb",
      name: "Widget Build Proj",
      color: "#6366f1",
    })) as { id: EchoProjectId };
    const projOrch = (await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.orchestratorEnsureThread, {
      mutationId: "ensure_proj_wb",
      echoProjectId: proj.id,
    })) as { threadId: ThreadId };

    // 1. Start build via echo.widgets.startBuild targeting the Home board
    const buildRes = (await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.widgetsStartBuild, {
      mutationId: "wb_start_1",
      prompt: "Build me a FIP Radio live audio widget please",
      targetBoardId: "board_home_default",
    })) as { widget: WidgetRecord; environmentId: EnvironmentId; threadId: ThreadId };

    expect(buildRes.widget.slug).toBe("fip-radio-live-audio");
    expect(buildRes.widget.status).toBe("building");
    expect(buildRes.widget.pendingBoardId).toBe("board_home_default");
    expect(buildRes.widget.buildPrompt).toBe("Build me a FIP Radio live audio widget please");
    expect(buildRes.widget.builderThreadId).toBe(buildRes.threadId);
    expect(buildRes.threadId).not.toBe(homeOrch.threadId);
    expect(buildRes.threadId).not.toBe(projOrch.threadId);

    // Builder thread is tracked as an internal Echo thread (isolated from Actions) and received the prompt
    expect(engine.orchestratorThreads.listOrchestratorThreadIds().has(buildRes.threadId)).toBe(true);
    expect(wakeDispatches).toHaveLength(1);
    expect(wakeDispatches[0]?.orchestratorThreadId).toBe(buildRes.threadId);
    expect(wakeDispatches[0]?.prompt).toContain("fip-radio-live-audio");

    // ensureBuilderThread returns the same dedicated threadId
    const ensuredRes = (await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.widgetsEnsureBuilderThread, {
      mutationId: "wb_ensure_1",
      slug: buildRes.widget.slug,
    })) as { environmentId: EnvironmentId; threadId: ThreadId };
    expect(ensuredRes.threadId).toBe(buildRes.threadId);

    // Widget is NOT placed on any board yet
    expect(
      engine.store.getSnapshot().boardWidgets.some((bw) => bw.widgetId === buildRes.widget.id),
    ).toBe(false);

    // 2. Manual echo.boards.placeWidget is blocked with conflict while status === "building"!
    await expect(
      engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.boardsPlaceWidget, {
        mutationId: "wb_place_early",
        boardId: "board_home_default",
        widgetId: buildRes.widget.id,
        size: "l",
      }),
    ).rejects.toMatchObject({ code: "conflict" });

    // 3. Dedicated widget builder token completes echo_upsert_widget -> auto-places onto targetBoardId & clears pendingBoardId!
    const builderBinding = await engine.orchestratorThreads.ensureWidgetBuilderWorkspace(
      buildRes.widget.slug as WidgetSlug,
    );
    const doneRes = (await engine.mcpServer.callTool(builderBinding, "echo_upsert_widget", {
      slug: buildRes.widget.slug,
      commitMessage: "Implement widget",
      files: {
        "widget.json": JSON.stringify({
          schemaVersion: 1,
          id: buildRes.widget.slug,
          title: "FIP Radio",
          icon: "radio",
          sizes: ["s", "l"],
          defaultSize: "l",
          refreshSeconds: 60,
          capabilities: {},
        }),
        "index.ts": `import { defineWidget, ui } from "@echo/widget-sdk"; export default defineWidget({ async read() { return {}; }, render() { return ui.empty("ok"); } });`,
      },
    })) as { completed: boolean; status: string; placedOnBoardId: string | null };
    expect(doneRes.completed).toBe(true);
    expect(doneRes.status).toBe("ok");
    expect(doneRes.placedOnBoardId).toBe("board_home_default");
    expect(engine.store.getWidget(buildRes.widget.id)?.pendingBoardId).toBeNull();
    expect(
      engine.store
        .getSnapshot()
        .boardWidgets.some(
          (bw) => bw.boardId === "board_home_default" && bw.widgetId === buildRes.widget.id,
        ),
    ).toBe(true);

    // 4. Widget needing capability approval stays off board until widgetsApproveCapabilities runs, then auto-places!
    const httpBuild = (await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.widgetsStartBuild, {
      mutationId: "wb_start_http",
      prompt: "Weather widget using http",
      slug: "weather-http",
      targetBoardId: "board_home_default",
    })) as { widget: WidgetRecord };
    const httpBinding = await engine.orchestratorThreads.ensureWidgetBuilderWorkspace(
      "weather-http" as WidgetSlug,
    );
    const pendingApprovalRes = (await engine.mcpServer.callTool(httpBinding, "echo_upsert_widget", {
      slug: "weather-http",
      commitMessage: "Save http widget",
      files: {
        "widget.json": JSON.stringify({
          schemaVersion: 1,
          id: "weather-http",
          title: "Weather",
          icon: "cloud",
          sizes: ["l"],
          defaultSize: "l",
          refreshSeconds: 60,
          capabilities: { http: ["https://api.weather.example"] },
        }),
        "index.ts": `import { defineWidget, ui } from "@echo/widget-sdk"; export default defineWidget({ async read() { return {}; }, render() { return ui.empty("sunny"); } });`,
      },
    })) as { completed: boolean; status: string; placedOnBoardId: string | null; checkOk: boolean };
    expect(pendingApprovalRes.completed).toBe(false);
    expect(pendingApprovalRes.checkOk).toBe(true);
    expect(pendingApprovalRes.status).toBe("needs_approval");
    expect(pendingApprovalRes.placedOnBoardId).toBeNull();
    expect(engine.store.getWidget(httpBuild.widget.id)?.pendingBoardId).toBe("board_home_default");
    expect(
      engine.store.getSnapshot().boardWidgets.some((bw) => bw.widgetId === httpBuild.widget.id),
    ).toBe(false);

    // User approves capabilities -> refreshes & auto-places onto pendingBoardId + clears pendingBoardId!
    await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.widgetsApproveCapabilities, {
      mutationId: "wb_approve_http",
      widgetId: httpBuild.widget.id,
    });
    expect(engine.store.getWidget(httpBuild.widget.id)?.status).toBe("ok");
    expect(engine.store.getWidget(httpBuild.widget.id)?.pendingBoardId).toBeNull();
    expect(
      engine.store
        .getSnapshot()
        .boardWidgets.some(
          (bw) => bw.boardId === "board_home_default" && bw.widgetId === httpBuild.widget.id,
        ),
    ).toBe(true);
    expect(executedEffects).toHaveLength(0);

    // 5. Host tool approval on a widget builder thread is auto-declined (with widget-builder guidance) and NEVER creates an Action!
    const actionsBefore = engine.store.getSnapshot().actions.length;
    setShells([
      {
        environmentId: "env_master" as EnvironmentId,
        threadId: buildRes.threadId,
        projectId: "t3proj_orch" as ProjectId,
        title: "Widget · FIP Radio",
        status: "waiting",
        latestRunId: "run_wb_1" as any,
        branch: null,
        pendingRequests: [
          {
            requestId: "req_wb_bash",
            source: "t3_request",
            kind: "approval",
            title: "Run bash command",
            detail: "Attempted bash",
            command: "ls",
          },
        ],
        updatedAt: new Date().toISOString(),
      },
    ]);
    await engine.mirror.pollEnvironment("env_master" as EnvironmentId);
    await new Promise((r) => setTimeout(r, 15));
    expect(engine.store.getSnapshot().actions.length).toBe(actionsBefore);
    expect(executedEffects).toHaveLength(1);
    expect(executedEffects[0]).toMatchObject({
      kind: "answer_request",
      threadId: buildRes.threadId,
      requestId: "req_wb_bash",
      decision: "reject",
    });
    expect((executedEffects[0] as { text?: string }).text).toContain("widget builder threads");
  });

  it("persists actionsAskFirst history, supports actionsAttachSideChat, and allows re-snoozing snoozed Actions", async () => {
    const { engine } = createEngineFixture();
    await engine.start();

    const proj = engine.store.createProject({ actor: "user", name: "Audit Proj", color: "#10b981" });
    const action = engine.store.upsertAction("system", {
      echoProjectId: proj.id,
      checkId: null,
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_audit_1" as ThreadId,
      source: "orchestrator",
      sourceRef: null,
      dedupeKey: "audit:ask_history_1",
      kind: "approval",
      rank: 2,
      ask: "Deploy v2.4 to staging?",
      summary: "All tests pass.",
      options: [{ id: "deploy", label: "Deploy", recommended: true }],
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

    // 1. Ask-first persists exchange into action.askHistory in SQLite
    const askRes = (await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.actionsAskFirst, {
      actionId: action.id,
      question: "Did staging smoke tests pass?",
    })) as { answer: string };
    expect(askRes.answer.length).toBeGreaterThan(0);

    const afterAsk = engine.store.getAction(action.id);
    expect(afterAsk?.askHistory).toHaveLength(1);
    expect(afterAsk?.askHistory?.[0]?.question).toBe("Did staging smoke tests pass?");
    expect(afterAsk?.askHistory?.[0]?.answer).toBe(askRes.answer);

    // 2. Attach side-chat thread persists sideChatThreadId without losing askHistory
    const attached = (await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.actionsAttachSideChat, {
      mutationId: "attach_sc_1",
      actionId: action.id,
      sideChatThreadId: "thr_sidechat_99",
    })) as { sideChatThreadId?: string | null; askHistory?: ReadonlyArray<unknown> };
    expect(attached.sideChatThreadId).toBe("thr_sidechat_99");
    expect(attached.askHistory).toHaveLength(1);

    // 3. Re-snoozing an already-snoozed Action updates snoozedUntil cleanly
    const snoozed1 = (await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.actionsSnooze, {
      mutationId: "snz_1",
      actionId: action.id,
      snoozedUntil: "2027-01-01T10:00:00.000Z",
    })) as { status: string; snoozedUntil: string | null };
    expect(snoozed1.status).toBe("snoozed");
    expect(snoozed1.snoozedUntil).toBe("2027-01-01T10:00:00.000Z");

    const snoozed2 = (await engine.handleRpc(ADMIN_A, ECHO_RPC_METHODS.actionsSnooze, {
      mutationId: "snz_2",
      actionId: action.id,
      snoozedUntil: "2027-01-02T15:00:00.000Z",
    })) as { status: string; snoozedUntil: string | null };
    expect(snoozed2.status).toBe("snoozed");
    expect(snoozed2.snoozedUntil).toBe("2027-01-02T15:00:00.000Z");
  });
});
