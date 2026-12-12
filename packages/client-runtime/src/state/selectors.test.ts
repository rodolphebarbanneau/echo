import { describe, expect, it } from "vite-plus/test";
import type {
  Action,
  ActionId,
  Board,
  BoardId,
  BoardWidget,
  BoardWidgetId,
  Device,
  DeviceGrant,
  DeviceId,
  EchoProject,
  EchoProjectId,
  EchoSnapshot,
  EnvironmentId,
  FleetEnvironment,
  Goal,
  GoalCheck,
  GoalCheckId,
  GoalId,
  IsoDateTime,
  LearnedRule,
  LearnedRuleId,
  ManagedThread,
  ProjectId,
  ProjectMember,
  ProjectPolicy,
  ThreadId,
  ThreadLink,
  ThreadLinkId,
  WidgetApproval,
  WidgetId,
  WidgetRecord,
  WidgetSlug,
  WidgetSnapshot,
} from "@echo/contracts";
import { applySyncEvent, emptyEchoState } from "../sync/changeFeed.ts";
import {
  selectActionById,
  selectActionsForCheck,
  selectActionsForThread,
  selectAdjacentActionId,
  selectAllScopedActions,
  selectHandledForYouActions,
  selectOpenActions,
  selectPastActions,
  selectRecentlyResolvedActions,
  selectSnoozedActions,
} from "./actions.ts";
import { selectBoardWidgets, selectBoardsForScope } from "./boards.ts";
import {
  selectActiveDevices,
  selectDeviceGrants,
  selectFleetEnvironments,
  selectWorkerEnvironments,
} from "./fleet.ts";
import {
  deriveCheckActivity,
  selectCheckLinks,
  selectGoalChecks,
  selectGoalProgress,
  selectLeadGoal,
  selectLinksForThread,
  selectProjectGoals,
} from "./goals.ts";
import { selectProjectPolicy, selectProjectRules } from "./policy.ts";
import {
  selectActiveProjects,
  selectEchoProjectForT3Project,
  selectManagedThread,
  selectProjectMembers,
} from "./projects.ts";
import {
  selectAllWidgets,
  selectWidgetApproval,
  selectWidgetById,
  selectWidgetSnapshot,
} from "./widgets.ts";

const EMPTY_CONFIG_DIGEST =
  "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a";

function makeBaseAction(overrides: Partial<Action>): Action {
  return {
    id: "act_1" as ActionId,
    echoProjectId: "proj_a" as EchoProjectId,
    checkId: null,
    environmentId: "env_master" as EnvironmentId,
    threadId: "thr_1" as ThreadId,
    source: "engine",
    sourceRef: null,
    dedupeKey: "dk_1",
    kind: "approval",
    rank: 1,
    ask: "Approve change",
    summary: "Summary",
    options: [],
    steps: [],
    recommendation: null,
    evidence: [],
    effect: null,
    payloadDigest: null,
    status: "open",
    snoozedUntil: null,
    resolvedBy: null,
    resolution: null,
    undo: null,
    createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
    resolvedAt: null,
    ...overrides,
  };
}

function makeBaseCheck(overrides: Partial<GoalCheck>): GoalCheck {
  return {
    id: "chk_1" as GoalCheckId,
    goalId: "goal_1" as GoalId,
    text: "Tests pass",
    position: 0,
    status: "active",
    decider: "echo",
    verifierKind: "none",
    verifierConfig: { kind: "none" },
    verifierApprovalDigest: null,
    expectedProof: null,
    met: false,
    heldOpen: false,
    proofKind: null,
    proofText: null,
    proofBy: null,
    proofAt: null,
    lastVerifiedAt: null,
    ...overrides,
  };
}

function buildFullSnapshot(): EchoSnapshot {
  const projA: EchoProject = {
    id: "proj_a" as EchoProjectId,
    name: "Bravo",
    color: "#6366f1",
    status: "active",
    orchestratorThreadId: "thr_orch_a" as ThreadId,
    createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
  };
  const projB: EchoProject = {
    id: "proj_b" as EchoProjectId,
    name: "Alpha",
    color: "#10b981",
    status: "active",
    orchestratorThreadId: null,
    createdAt: "2026-01-02T00:00:00.000Z" as IsoDateTime,
  };
  const projArchived: EchoProject = {
    id: "proj_arch" as EchoProjectId,
    name: "Archived",
    color: "#94a3b8",
    status: "archived",
    orchestratorThreadId: null,
    createdAt: "2026-01-03T00:00:00.000Z" as IsoDateTime,
  };

  const member: ProjectMember = {
    echoProjectId: projA.id,
    environmentId: "env_master" as EnvironmentId,
    t3ProjectId: "t3proj_1" as ProjectId,
    addedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
  };

  const policy: ProjectPolicy = {
    echoProjectId: projA.id,
    handleSmallThings: true,
    reviewEnabled: true,
    reviewMaxRounds: 3,
    landingMode: "ask",
    landingBranches: [],
    protectedBranches: ["main"],
    threadRuntimeMode: "auto",
    machines: [],
    orchestratorProfile: { provider: "anthropic", model: "claude" },
    budgets: {
      orchestratorRunsPerHour: 12,
      orchestratorRunsPerDay: 100,
      maxAutoFollowUpsWithoutProgress: 3,
      maxToolCallsPerRun: 25,
    },
    updatedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
  };

  const rules: Array<LearnedRule> = [
    {
      id: "rule_1" as LearnedRuleId,
      echoProjectId: projA.id,
      text: "Always run unit tests",
      enabled: true,
      sourceActionId: null,
      createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
    },
    {
      id: "rule_2" as LearnedRuleId,
      echoProjectId: projA.id,
      text: "Prefer small diffs",
      enabled: false,
      sourceActionId: null,
      createdAt: "2026-01-02T00:00:00.000Z" as IsoDateTime,
    },
  ];

  const goals: Array<Goal> = [
    {
      id: "goal_standing" as GoalId,
      echoProjectId: projA.id,
      title: "Keep CI green",
      dueAt: null,
      closeMode: "standing",
      status: "active",
      loopEnabled: true,
      loopSchedule: null,
      createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
      achievedAt: null,
    },
    {
      id: "goal_1" as GoalId,
      echoProjectId: projA.id,
      title: "Ship v1",
      dueAt: null,
      closeMode: "all_checks",
      status: "active",
      loopEnabled: true,
      loopSchedule: null,
      createdAt: "2026-01-02T00:00:00.000Z" as IsoDateTime,
      achievedAt: null,
    },
  ];

  const checks: Array<GoalCheck> = [
    makeBaseCheck({ id: "chk_1" as GoalCheckId, goalId: "goal_1" as GoalId, position: 0, met: true }),
    makeBaseCheck({ id: "chk_2" as GoalCheckId, goalId: "goal_1" as GoalId, position: 1, met: false }),
    makeBaseCheck({
      id: "chk_prop" as GoalCheckId,
      goalId: "goal_1" as GoalId,
      position: 2,
      status: "proposed",
    }),
    makeBaseCheck({
      id: "chk_rem" as GoalCheckId,
      goalId: "goal_1" as GoalId,
      position: 3,
      status: "removed",
    }),
    makeBaseCheck({
      id: "chk_fail" as GoalCheckId,
      goalId: "goal_1" as GoalId,
      position: 4,
      met: false,
    }),
    makeBaseCheck({
      id: "chk_work" as GoalCheckId,
      goalId: "goal_1" as GoalId,
      position: 5,
      met: false,
    }),
    makeBaseCheck({
      id: "chk_done" as GoalCheckId,
      goalId: "goal_1" as GoalId,
      position: 6,
      met: false,
    }),
  ];

  const links: Array<ThreadLink> = [
    {
      id: "lnk_1" as ThreadLinkId,
      checkId: "chk_work" as GoalCheckId,
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_working" as ThreadId,
      role: "works_for",
      status: "linked",
      createdBy: "user",
      createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
    },
    {
      id: "lnk_2" as ThreadLinkId,
      checkId: "chk_done" as GoalCheckId,
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_done" as ThreadId,
      role: "works_for",
      status: "linked",
      createdBy: "echo",
      createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
    },
    {
      id: "lnk_dismissed" as ThreadLinkId,
      checkId: "chk_work" as GoalCheckId,
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_working" as ThreadId,
      role: "works_for",
      status: "dismissed",
      createdBy: "echo",
      createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
    },
  ];

  const actions: Array<Action> = [
    makeBaseAction({ id: "act_open_2" as ActionId, rank: 2, checkId: "chk_2" as GoalCheckId }),
    makeBaseAction({
      id: "act_open_1" as ActionId,
      rank: 1,
      kind: "failed",
      checkId: "chk_fail" as GoalCheckId,
    }),
    makeBaseAction({
      id: "act_other_proj" as ActionId,
      echoProjectId: projB.id,
      rank: 0,
    }),
    makeBaseAction({
      id: "act_snoozed" as ActionId,
      status: "snoozed",
      snoozedUntil: "2026-02-01T00:00:00.000Z" as IsoDateTime,
    }),
    makeBaseAction({
      id: "act_echo_handled" as ActionId,
      status: "resolved",
      resolvedBy: "echo",
      resolvedAt: "2026-01-05T00:00:00.000Z" as IsoDateTime,
    }),
    makeBaseAction({
      id: "act_user_resolved" as ActionId,
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: "2026-01-06T00:00:00.000Z" as IsoDateTime,
    }),
  ];

  const environments: Array<FleetEnvironment> = [
    {
      environmentId: "env_worker_b" as EnvironmentId,
      name: "Zulu Worker",
      role: "worker",
      endpointUrl: "http://worker-b:3773",
      sessionSecretRef: "s2",
      scopes: [],
      status: "connected",
      t3Version: "1.0.0",
      capabilities: [],
      versionWarning: null,
      lastSeenAt: null,
    },
    {
      environmentId: "env_master" as EnvironmentId,
      name: "Master Node",
      role: "master",
      endpointUrl: "http://127.0.0.1:3773",
      sessionSecretRef: "s1",
      scopes: [],
      status: "connected",
      t3Version: "1.0.0",
      capabilities: [],
      versionWarning: null,
      lastSeenAt: null,
    },
    {
      environmentId: "env_removed" as EnvironmentId,
      name: "Removed Worker",
      role: "worker",
      endpointUrl: "http://old:3773",
      sessionSecretRef: "s3",
      scopes: [],
      status: "removed",
      t3Version: null,
      capabilities: [],
      versionWarning: null,
      lastSeenAt: null,
    },
  ];

  const devices: Array<Device> = [
    {
      id: "dev_active" as DeviceId,
      label: "Phone",
      masterSessionId: "sess_1",
      enrolledAt: "2026-01-02T00:00:00.000Z" as IsoDateTime,
      lastSeenAt: null,
      revokedAt: null,
    },
    {
      id: "dev_revoked" as DeviceId,
      label: "Old Tablet",
      masterSessionId: "sess_2",
      enrolledAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
      lastSeenAt: null,
      revokedAt: "2026-01-03T00:00:00.000Z" as IsoDateTime,
    },
  ];

  const deviceGrants: Array<DeviceGrant> = [
    {
      deviceId: "dev_active" as DeviceId,
      environmentId: "env_worker_b" as EnvironmentId,
      workerSessionId: "ws_1",
      scopes: [],
      issuedAt: "2026-01-02T00:00:00.000Z" as IsoDateTime,
      revokedAt: null,
    },
    {
      deviceId: "dev_active" as DeviceId,
      environmentId: "env_removed" as EnvironmentId,
      workerSessionId: "ws_2",
      scopes: [],
      issuedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
      revokedAt: "2026-01-03T00:00:00.000Z" as IsoDateTime,
    },
  ];

  const managedThreads: Array<ManagedThread> = [
    {
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_working" as ThreadId,
      echoProjectId: projA.id,
      launchedByEcho: true,
      managed: true,
      purpose: "work",
      autoFollowUps: 1,
      reviewRound: 0,
    },
  ];

  const boards: Array<Board> = [
    {
      id: "brd_home_2" as BoardId,
      echoProjectId: null,
      slug: "ops" as Board["slug"],
      title: "Ops",
      position: 1,
    },
    {
      id: "brd_home_1" as BoardId,
      echoProjectId: null,
      slug: "board" as Board["slug"],
      title: "Home",
      position: 0,
    },
    {
      id: "brd_proj_a" as BoardId,
      echoProjectId: projA.id,
      slug: "board" as Board["slug"],
      title: "Project Board",
      position: 0,
    },
  ];

  const boardWidgets: Array<BoardWidget> = [
    {
      id: "bw_2" as BoardWidgetId,
      boardId: "brd_home_1" as BoardId,
      widgetId: "wdg_b" as WidgetId,
      size: "l",
      position: 1,
      hidden: false,
      config: {},
    },
    {
      id: "bw_1" as BoardWidgetId,
      boardId: "brd_home_1" as BoardId,
      widgetId: "wdg_a" as WidgetId,
      size: "s",
      position: 0,
      hidden: false,
      config: {},
    },
    {
      id: "bw_hidden" as BoardWidgetId,
      boardId: "brd_home_1" as BoardId,
      widgetId: "wdg_b" as WidgetId,
      size: "xl",
      position: 2,
      hidden: true,
      config: {},
    },
  ];

  const widgets: Array<WidgetRecord> = [
    {
      id: "wdg_b" as WidgetId,
      kind: "custom",
      slug: "z-widget" as WidgetSlug,
      origin: "local",
      status: "ok",
      manifest: null,
      manifestDigest: "m1",
      codeDigest: "c1",
      gitCommitSha: null,
      updatedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
    },
    {
      id: "wdg_a" as WidgetId,
      kind: "custom",
      slug: "a-widget" as WidgetSlug,
      origin: "local",
      status: "ok",
      manifest: null,
      manifestDigest: "m2",
      codeDigest: "c2",
      gitCommitSha: null,
      updatedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
    },
  ];

  const widgetApprovals: Array<WidgetApproval> = [
    {
      widgetId: "wdg_a" as WidgetId,
      capabilitiesDigest: "cap_old",
      codeDigest: null,
      approvedBySessionId: "sess_old",
      approvedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
      revokedAt: "2026-01-02T00:00:00.000Z" as IsoDateTime,
    },
    {
      widgetId: "wdg_a" as WidgetId,
      capabilitiesDigest: "cap_new",
      codeDigest: "c2",
      approvedBySessionId: "sess_new",
      approvedAt: "2026-01-03T00:00:00.000Z" as IsoDateTime,
      revokedAt: null,
    },
  ];

  const widgetSnapshots: Array<WidgetSnapshot> = [
    {
      widgetId: "wdg_a" as WidgetId,
      size: "l",
      configDigest: EMPTY_CONFIG_DIGEST,
      tree: { type: "empty", message: "default empty config snapshot" },
      data: { kind: "empty-cfg" },
      error: null,
      refreshedAt: "2026-01-03T00:00:00.000Z" as IsoDateTime,
      durationMs: 12,
    },
    {
      widgetId: "wdg_a" as WidgetId,
      size: "l",
      configDigest: "custom_digest_abc",
      tree: { type: "empty", message: "custom config snapshot" },
      data: { kind: "custom-cfg" },
      error: null,
      refreshedAt: "2026-01-04T00:00:00.000Z" as IsoDateTime,
      durationMs: 14,
    },
    {
      widgetId: "wdg_b" as WidgetId,
      size: "s",
      configDigest: "only_custom_digest",
      tree: { type: "empty", message: "fallback snapshot" },
      data: null,
      error: null,
      refreshedAt: "2026-01-05T00:00:00.000Z" as IsoDateTime,
      durationMs: 10,
    },
  ];

  return {
    revision: 10,
    homeOrchestratorThreadId: "thr_home_initial" as ThreadId,
    projects: [projA, projB, projArchived],
    members: [member],
    policies: [policy],
    rules,
    goals,
    checks,
    links,
    actions,
    effects: [],
    wakes: [],
    environments,
    devices,
    deviceGrants,
    managedThreads,
    boards,
    boardWidgets,
    widgets,
    widgetApprovals,
    widgetSnapshots,
    recentActivity: [],
  };
}

describe("@echo/client-runtime state selectors & homeOrchestratorThreadId sync", () => {
  it("hydrates and updates homeOrchestratorThreadId via snapshot and delta", () => {
    let state = emptyEchoState();
    expect(state.homeOrchestratorThreadId).toBeNull();

    state = applySyncEvent(state, { type: "snapshot", snapshot: buildFullSnapshot() });
    expect(state.homeOrchestratorThreadId).toBe("thr_home_initial");

    state = applySyncEvent(state, {
      type: "delta",
      revision: 11,
      changes: [{ kind: "home_orchestrator_thread", threadId: "thr_home_updated" as ThreadId }],
    });
    expect(state.homeOrchestratorThreadId).toBe("thr_home_updated");

    state = applySyncEvent(state, {
      type: "delta",
      revision: 12,
      changes: [{ kind: "home_orchestrator_thread", threadId: null }],
    });
    expect(state.homeOrchestratorThreadId).toBeNull();
  });

  it("selects actions cleanly across open, snoozed, handled-for-you, resolved, and adjacent navigation", () => {
    const state = applySyncEvent(emptyEchoState(), {
      type: "snapshot",
      snapshot: buildFullSnapshot(),
    });

    const allOpen = selectOpenActions(state);
    expect(allOpen.map((a) => a.id)).toEqual(["act_other_proj", "act_open_1", "act_open_2"]);

    const projAOpen = selectOpenActions(state, "proj_a" as EchoProjectId);
    expect(projAOpen.map((a) => a.id)).toEqual(["act_open_1", "act_open_2"]);

    expect(selectSnoozedActions(state).map((a) => a.id)).toEqual(["act_snoozed"]);
    expect(selectHandledForYouActions(state).map((a) => a.id)).toEqual(["act_echo_handled"]);
    expect(selectRecentlyResolvedActions(state).map((a) => a.id)).toEqual([
      "act_user_resolved",
      "act_echo_handled",
    ]);
    expect(selectActionById(state, "act_open_1" as ActionId)?.kind).toBe("failed");
    expect(selectAdjacentActionId(state, "act_open_1" as ActionId, 1, "proj_a" as EchoProjectId)).toBe(
      "act_open_2",
    );
    expect(selectAdjacentActionId(state, "act_open_1" as ActionId, -1, "proj_a" as EchoProjectId)).toBe(
      "act_open_2",
    );

    expect(selectPastActions(state, "proj_a" as EchoProjectId).map((a) => a.id)).toEqual([
      "act_user_resolved",
      "act_echo_handled",
    ]);
    expect(selectAllScopedActions(state, "proj_a" as EchoProjectId).map((a) => a.id)).toEqual([
      "act_open_1",
      "act_open_2",
      "act_snoozed",
      "act_user_resolved",
      "act_echo_handled",
    ]);
    expect(
      selectActionsForThread(state, "env_master" as EnvironmentId, "thr_1" as ThreadId).length,
    ).toBe(6);
    expect(selectActionsForCheck(state, "chk_fail" as GoalCheckId).map((a) => a.id)).toEqual([
      "act_open_1",
    ]);
  });

  it("selects goals, checks, progress, links, and derives check activity accurately", () => {
    const state = applySyncEvent(emptyEchoState(), {
      type: "snapshot",
      snapshot: buildFullSnapshot(),
    });
    const projA = "proj_a" as EchoProjectId;
    const goal1 = "goal_1" as GoalId;

    expect(selectProjectGoals(state, projA).map((g) => g.id)).toEqual(["goal_standing", "goal_1"]);
    // Lead goal prefers active non-standing goal
    expect(selectLeadGoal(state, projA)?.id).toBe("goal_1");

    // Excludes removed; optionally excludes proposed
    expect(selectGoalChecks(state, goal1, true).map((c) => c.id)).toEqual([
      "chk_1",
      "chk_2",
      "chk_prop",
      "chk_fail",
      "chk_work",
      "chk_done",
    ]);
    expect(selectGoalChecks(state, goal1, false).map((c) => c.id)).toEqual([
      "chk_1",
      "chk_2",
      "chk_fail",
      "chk_work",
      "chk_done",
    ]);

    expect(selectGoalProgress(state, goal1)).toEqual({ met: 1, total: 5, percent: 20 });

    expect(selectCheckLinks(state, "chk_work" as GoalCheckId).map((l) => l.id)).toEqual(["lnk_1"]);
    expect(
      selectLinksForThread(state, "env_master" as EnvironmentId, "thr_working" as ThreadId).map(
        (r) => r.check.id,
      ),
    ).toEqual(["chk_work"]);

    const threadStatuses = new Map<string, "working" | "waiting" | "failed" | "done" | "idle">([
      ["env_master:thr_working", "working"],
      ["env_master:thr_done", "done"],
    ]);

    expect(deriveCheckActivity(state, state.checks.get("chk_1" as GoalCheckId)!, threadStatuses)).toBe("met");
    expect(deriveCheckActivity(state, state.checks.get("chk_fail" as GoalCheckId)!, threadStatuses)).toBe("stopped");
    expect(deriveCheckActivity(state, state.checks.get("chk_2" as GoalCheckId)!, threadStatuses)).toBe("waiting_you");
    expect(deriveCheckActivity(state, state.checks.get("chk_work" as GoalCheckId)!, threadStatuses)).toBe("working");
    expect(deriveCheckActivity(state, state.checks.get("chk_done" as GoalCheckId)!, threadStatuses)).toBe("finished_unproven");
    expect(deriveCheckActivity(state, state.checks.get("chk_prop" as GoalCheckId)!, threadStatuses)).toBe("open");

    // Linked thread in "waiting" status maps cleanly to "waiting_you"
    const waitingStatuses = new Map<string, "working" | "waiting" | "failed" | "done" | "idle">([
      ["env_master:thr_working", "waiting"],
    ]);
    expect(deriveCheckActivity(state, state.checks.get("chk_work" as GoalCheckId)!, waitingStatuses)).toBe(
      "waiting_you",
    );
  });

  it("selects projects, policies, rules, boards, widgets (including snapshot fallback), and fleet", () => {
    const state = applySyncEvent(emptyEchoState(), {
      type: "snapshot",
      snapshot: buildFullSnapshot(),
    });
    const projA = "proj_a" as EchoProjectId;

    // Projects
    expect(selectActiveProjects(state).map((p) => p.name)).toEqual(["Alpha", "Bravo"]);
    expect(selectProjectMembers(state, projA).length).toBe(1);
    expect(
      selectEchoProjectForT3Project(state, "env_master" as EnvironmentId, "t3proj_1" as ProjectId)?.id,
    ).toBe(projA);
    expect(
      selectManagedThread(state, "env_master" as EnvironmentId, "thr_working" as ThreadId)?.managed,
    ).toBe(true);

    // Policy & rules
    expect(selectProjectPolicy(state, projA)?.landingMode).toBe("ask");
    expect(selectProjectRules(state, projA).map((r) => r.id)).toEqual(["rule_2", "rule_1"]);

    // Boards & board widgets
    expect(selectBoardsForScope(state, null).map((b) => b.id)).toEqual(["brd_home_1", "brd_home_2"]);
    expect(selectBoardsForScope(state, projA).map((b) => b.id)).toEqual(["brd_proj_a"]);
    expect(selectBoardWidgets(state, "brd_home_1" as BoardId).map((bw) => bw.id)).toEqual([
      "bw_1",
      "bw_2",
    ]);
    expect(selectBoardWidgets(state, "brd_home_1" as BoardId, true).map((bw) => bw.id)).toEqual([
      "bw_1",
      "bw_2",
      "bw_hidden",
    ]);

    // Widgets & selectWidgetSnapshot exact + fallback resolution
    expect(selectAllWidgets(state).map((w) => w.slug)).toEqual(["a-widget", "z-widget"]);
    expect(selectWidgetById(state, "wdg_a" as WidgetId)?.slug).toBe("a-widget");
    expect(selectWidgetApproval(state, "wdg_a" as WidgetId)?.capabilitiesDigest).toBe("cap_new");

    // 1) Exact digest match
    expect(
      selectWidgetSnapshot(state, "wdg_a" as WidgetId, "l", "custom_digest_abc")?.data,
    ).toEqual({ kind: "custom-cfg" });
    // 2) No digest passed -> matches WidgetRunner's empty `{}` SHA-256 digest!
    expect(selectWidgetSnapshot(state, "wdg_a" as WidgetId, "l")?.data).toEqual({
      kind: "empty-cfg",
    });
    // 3) Unknown digest -> falls back cleanly to default empty `{}` snapshot
    expect(selectWidgetSnapshot(state, "wdg_a" as WidgetId, "l", "missing_digest")?.data).toEqual({
      kind: "empty-cfg",
    });
    // 4) Widget with only a custom digest -> falls back to matching (widgetId, size)
    expect(selectWidgetSnapshot(state, "wdg_b" as WidgetId, "s")?.configDigest).toBe(
      "only_custom_digest",
    );
    // 5) Missing size -> null
    expect(selectWidgetSnapshot(state, "wdg_b" as WidgetId, "xl")).toBeNull();

    // Fleet
    expect(selectFleetEnvironments(state).map((e) => e.environmentId)).toEqual([
      "env_master",
      "env_worker_b",
    ]);
    expect(selectWorkerEnvironments(state).map((e) => e.environmentId)).toEqual(["env_worker_b"]);
    expect(selectActiveDevices(state).map((d) => d.id)).toEqual(["dev_active"]);
    expect(selectDeviceGrants(state, "dev_active" as DeviceId).map((g) => g.workerSessionId)).toEqual([
      "ws_1",
    ]);
  });
});
