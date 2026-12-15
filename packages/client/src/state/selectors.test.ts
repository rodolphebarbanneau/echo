import { describe, expect, it } from "vite-plus/test";
import { DEFAULT_ROOT_BUDGETS, EMPTY_WIDGET_CONFIG_DIGEST } from "@echo/contracts";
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
  Space,
  SpaceId,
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
  SpaceProject,
  SpacePolicy,
  ThreadId,
  ThreadLink,
  ThreadLinkId,
  WidgetApproval,
  WidgetId,
  WidgetRecord,
  WidgetSlug,
  WidgetSnapshot,
} from "@echo/contracts";
import { applySyncEvent, emptyEchoState, managedThreadKey } from "../sync/changeFeed.ts";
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
  selectMachineEnvironments,
} from "./fleet.ts";
import {
  deriveCheckActivity,
  selectCheckLinks,
  selectGoalChecks,
  selectGoalProgress,
  selectLeadGoal,
  selectLinksForThread,
  selectSpaceGoals,
} from "./goals.ts";
import { selectRootBudgets, selectSpacePolicy, selectSpaceRules } from "./policy.ts";
import {
  selectActiveSpaces,
  selectSpaceForProject,
  selectManagedThread,
  selectSpaceProjects,
} from "./spaces.ts";
import {
  selectAllWidgets,
  selectWidgetApproval,
  selectWidgetById,
  selectWidgetDisplaySnapshot,
  selectWidgetSnapshot,
} from "./widgets.ts";

function makeBaseAction(overrides: Partial<Action>): Action {
  return {
    id: "act_1" as ActionId,
    spaceId: "proj_a" as SpaceId,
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
    lastCommandResult: null,
    ...overrides,
  };
}

function buildFullSnapshot(): EchoSnapshot {
  const projA: Space = {
    id: "proj_a" as SpaceId,
    name: "Bravo",
    color: "#6366f1",
    status: "active",
    description: "",
    pinned: false,
    position: 0,
    icon: null,
    updatedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
    orchestratorThreadId: "thr_orch_a" as ThreadId,
    createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
  };
  const projB: Space = {
    id: "proj_b" as SpaceId,
    name: "Alpha",
    color: "#10b981",
    status: "active",
    description: "",
    pinned: false,
    position: 0,
    icon: null,
    updatedAt: "2026-01-02T00:00:00.000Z" as IsoDateTime,
    orchestratorThreadId: null,
    createdAt: "2026-01-02T00:00:00.000Z" as IsoDateTime,
  };
  const projArchived: Space = {
    id: "proj_arch" as SpaceId,
    name: "Archived",
    color: "#94a3b8",
    status: "archived",
    description: "",
    pinned: false,
    position: 0,
    icon: null,
    updatedAt: "2026-01-03T00:00:00.000Z" as IsoDateTime,
    orchestratorThreadId: null,
    createdAt: "2026-01-03T00:00:00.000Z" as IsoDateTime,
  };

  const member: SpaceProject = {
    spaceId: projA.id,
    project: { environmentId: "env_master" as EnvironmentId, projectId: "t3proj_1" as ProjectId },
    addedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
  };

  const policy: SpacePolicy = {
    spaceId: projA.id,
    handleSmallThings: true,
    reviewEnabled: true,
    reviewMaxRounds: 3,
    landingMode: "ask",
    landingBranches: [],
    protectedBranches: ["main"],
    threadRuntimeMode: "auto",
    workerModelSelection: null,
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
      spaceId: projA.id,
      text: "Always run unit tests",
      enabled: true,
      sourceActionId: null,
      createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
    },
    {
      id: "rule_2" as LearnedRuleId,
      spaceId: projA.id,
      text: "Prefer small diffs",
      enabled: false,
      sourceActionId: null,
      createdAt: "2026-01-02T00:00:00.000Z" as IsoDateTime,
    },
  ];

  const goals: Array<Goal> = [
    {
      id: "goal_standing" as GoalId,
      spaceId: projA.id,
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
      spaceId: projA.id,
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
    makeBaseCheck({
      id: "chk_1" as GoalCheckId,
      goalId: "goal_1" as GoalId,
      position: 0,
      met: true,
    }),
    makeBaseCheck({
      id: "chk_2" as GoalCheckId,
      goalId: "goal_1" as GoalId,
      position: 1,
      met: false,
    }),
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
      spaceId: projB.id,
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
      spaceId: projA.id,
      launchedByEcho: true,
      managed: true,
      purpose: "work",
      autoFollowUps: 1,
      reviewRound: 0,
    },
  ];

  const boards: Array<Board> = [
    {
      id: "brd_root_2" as BoardId,
      spaceId: null,
      slug: "ops" as Board["slug"],
      title: "Ops",
      position: 1,
    },
    {
      id: "brd_root_1" as BoardId,
      spaceId: null,
      slug: "board" as Board["slug"],
      title: "Root",
      position: 0,
    },
    {
      id: "brd_proj_a" as BoardId,
      spaceId: projA.id,
      slug: "board" as Board["slug"],
      title: "Space Board",
      position: 0,
    },
  ];

  const boardWidgets: Array<BoardWidget> = [
    {
      id: "bw_2" as BoardWidgetId,
      boardId: "brd_root_1" as BoardId,
      widgetId: "wdg_b" as WidgetId,
      size: "l",
      position: 1,
      hidden: false,
      config: {},
      configDigest: EMPTY_WIDGET_CONFIG_DIGEST,
    },
    {
      id: "bw_1" as BoardWidgetId,
      boardId: "brd_root_1" as BoardId,
      widgetId: "wdg_a" as WidgetId,
      size: "s",
      position: 0,
      hidden: false,
      config: {},
      configDigest: EMPTY_WIDGET_CONFIG_DIGEST,
    },
    {
      id: "bw_hidden" as BoardWidgetId,
      boardId: "brd_root_1" as BoardId,
      widgetId: "wdg_b" as WidgetId,
      size: "xl",
      position: 2,
      hidden: true,
      config: {},
      configDigest: EMPTY_WIDGET_CONFIG_DIGEST,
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
      configDigest: EMPTY_WIDGET_CONFIG_DIGEST,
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
    rootOrchestratorThreadId: "thr_root_initial" as ThreadId,
    spaces: [projA, projB, projArchived],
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
    threadAssignments: [],
    managedThreads,
    boards,
    boardWidgets,
    widgets,
    widgetApprovals,
    widgetSnapshots,
    recentActivity: [],
  };
}

describe("@echo/client state selectors & rootOrchestratorThreadId sync", () => {
  it("hydrates and updates rootOrchestratorThreadId via snapshot and delta", () => {
    let state = emptyEchoState();
    expect(state.rootOrchestratorThreadId).toBeNull();

    state = applySyncEvent(state, { type: "snapshot", snapshot: buildFullSnapshot() });
    expect(state.rootOrchestratorThreadId).toBe("thr_root_initial");

    state = applySyncEvent(state, {
      type: "delta",
      revision: 11,
      changes: [{ kind: "root_orchestrator_thread", threadId: "thr_root_updated" as ThreadId }],
    });
    expect(state.rootOrchestratorThreadId).toBe("thr_root_updated");

    state = applySyncEvent(state, {
      type: "delta",
      revision: 12,
      changes: [{ kind: "root_orchestrator_thread", threadId: null }],
    });
    expect(state.rootOrchestratorThreadId).toBeNull();
  });

  it("defaults rootBudgets to off and syncs snapshot and delta updates", () => {
    let state = emptyEchoState();
    expect(selectRootBudgets(state)).toEqual(DEFAULT_ROOT_BUDGETS);

    state = applySyncEvent(state, { type: "snapshot", snapshot: buildFullSnapshot() });
    expect(selectRootBudgets(state)).toEqual(DEFAULT_ROOT_BUDGETS);

    const optedIn = {
      orchestratorRunsPerHour: 25,
      orchestratorRunsPerDay: 5000,
      maxToolCallsPerRun: null,
    };
    state = applySyncEvent(state, {
      type: "snapshot",
      snapshot: { ...buildFullSnapshot(), rootBudgets: optedIn },
    });
    expect(selectRootBudgets(state)).toEqual(optedIn);

    state = applySyncEvent(state, {
      type: "delta",
      revision: 11,
      changes: [
        {
          kind: "root_budgets",
          value: { ...DEFAULT_ROOT_BUDGETS, maxToolCallsPerRun: 1000 },
        },
      ],
    });
    expect(selectRootBudgets(state)).toEqual({
      orchestratorRunsPerHour: null,
      orchestratorRunsPerDay: null,
      maxToolCallsPerRun: 1000,
    });
  });

  it("requires an explicit Space when more than one contains a Project", () => {
    const snapshot = buildFullSnapshot();
    const [linked, other] = snapshot.spaces;
    const member = snapshot.members[0]!;
    const state = applySyncEvent(emptyEchoState(), {
      type: "snapshot",
      snapshot: {
        ...snapshot,
        members: [member, { ...member, spaceId: other!.id }],
      },
    });
    const { environmentId, projectId } = member.project;
    expect(selectSpaceForProject(state, environmentId, projectId)).toBeNull();
    expect(selectSpaceForProject(state, environmentId, projectId, linked!.id)).toBe(linked);
    expect(selectSpaceForProject(state, environmentId, projectId, other!.id)).toBe(other);
  });

  it("selects actions cleanly across open, snoozed, handled-for-you, resolved, and adjacent navigation", () => {
    const state = applySyncEvent(emptyEchoState(), {
      type: "snapshot",
      snapshot: buildFullSnapshot(),
    });

    const allOpen = selectOpenActions(state);
    expect(allOpen.map((a) => a.id)).toEqual(["act_other_proj", "act_open_1", "act_open_2"]);

    const projAOpen = selectOpenActions(state, "proj_a" as SpaceId);
    expect(projAOpen.map((a) => a.id)).toEqual(["act_open_1", "act_open_2"]);

    expect(selectSnoozedActions(state).map((a) => a.id)).toEqual(["act_snoozed"]);
    expect(selectHandledForYouActions(state).map((a) => a.id)).toEqual(["act_echo_handled"]);
    expect(selectRecentlyResolvedActions(state).map((a) => a.id)).toEqual([
      "act_user_resolved",
      "act_echo_handled",
    ]);
    expect(selectActionById(state, "act_open_1" as ActionId)?.kind).toBe("failed");
    expect(selectAdjacentActionId(state, "act_open_1" as ActionId, 1, "proj_a" as SpaceId)).toBe(
      "act_open_2",
    );
    expect(selectAdjacentActionId(state, "act_open_1" as ActionId, -1, "proj_a" as SpaceId)).toBe(
      "act_open_2",
    );

    expect(selectPastActions(state, "proj_a" as SpaceId).map((a) => a.id)).toEqual([
      "act_user_resolved",
      "act_echo_handled",
    ]);
    expect(selectAllScopedActions(state, "proj_a" as SpaceId).map((a) => a.id)).toEqual([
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
    const projA = "proj_a" as SpaceId;
    const goal1 = "goal_1" as GoalId;

    expect(selectSpaceGoals(state, projA).map((g) => g.id)).toEqual(["goal_standing", "goal_1"]);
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
      [managedThreadKey("env_master", "thr_working"), "working"],
      [managedThreadKey("env_master", "thr_done"), "done"],
    ]);

    expect(
      deriveCheckActivity(state, state.checks.get("chk_1" as GoalCheckId)!, threadStatuses),
    ).toBe("met");
    expect(
      deriveCheckActivity(state, state.checks.get("chk_fail" as GoalCheckId)!, threadStatuses),
    ).toBe("stopped");
    expect(
      deriveCheckActivity(state, state.checks.get("chk_2" as GoalCheckId)!, threadStatuses),
    ).toBe("waiting_you");
    expect(
      deriveCheckActivity(state, state.checks.get("chk_work" as GoalCheckId)!, threadStatuses),
    ).toBe("working");
    expect(
      deriveCheckActivity(state, state.checks.get("chk_done" as GoalCheckId)!, threadStatuses),
    ).toBe("finished_unproven");
    expect(
      deriveCheckActivity(state, state.checks.get("chk_prop" as GoalCheckId)!, threadStatuses),
    ).toBe("open");

    // Linked thread in "waiting" status maps cleanly to "waiting_you"
    const waitingStatuses = new Map<string, "working" | "waiting" | "failed" | "done" | "idle">([
      [managedThreadKey("env_master", "thr_working"), "waiting"],
    ]);
    expect(
      deriveCheckActivity(state, state.checks.get("chk_work" as GoalCheckId)!, waitingStatuses),
    ).toBe("waiting_you");
  });

  it("orders equal board widget positions consistently after live updates and a reload", () => {
    const snapshot = buildFullSnapshot();
    const boardWidgets = snapshot.boardWidgets.map((entry) => ({ ...entry, position: 0 }));
    const live = applySyncEvent(applySyncEvent(emptyEchoState(), { type: "snapshot", snapshot }), {
      type: "delta",
      revision: snapshot.revision + 1,
      changes: boardWidgets.map((value) => ({ kind: "board_widget" as const, value })),
    });
    const reload = applySyncEvent(emptyEchoState(), {
      type: "snapshot",
      snapshot: { ...snapshot, boardWidgets: boardWidgets.toReversed() },
    });
    const boardId = "brd_root_1" as BoardId;
    expect(selectBoardWidgets(live, boardId).map((widget) => widget.id)).toEqual(["bw_1", "bw_2"]);
    expect(selectBoardWidgets(live, boardId)).toEqual(selectBoardWidgets(reload, boardId));
  });

  it("selects spaces, policies, rules, boards, widgets (including snapshot fallback), and fleet", () => {
    const state = applySyncEvent(emptyEchoState(), {
      type: "snapshot",
      snapshot: buildFullSnapshot(),
    });
    const projA = "proj_a" as SpaceId;

    // Projects
    expect(selectActiveSpaces(state).map((p) => p.name)).toEqual(["Alpha", "Bravo"]);
    expect(selectSpaceProjects(state, projA).length).toBe(1);
    expect(
      selectSpaceForProject(state, "env_master" as EnvironmentId, "t3proj_1" as ProjectId)?.id,
    ).toBe(projA);
    expect(
      selectManagedThread(state, "env_master" as EnvironmentId, "thr_working" as ThreadId)?.managed,
    ).toBe(true);

    // Policy & rules
    expect(selectSpacePolicy(state, projA)?.landingMode).toBe("ask");
    expect(selectSpaceRules(state, projA).map((r) => r.id)).toEqual(["rule_2", "rule_1"]);

    // Boards & board widgets
    expect(selectBoardsForScope(state, null).map((b) => b.id)).toEqual([
      "brd_root_1",
      "brd_root_2",
    ]);
    expect(selectBoardsForScope(state, projA).map((b) => b.id)).toEqual(["brd_proj_a"]);
    expect(selectBoardWidgets(state, "brd_root_1" as BoardId).map((bw) => bw.id)).toEqual([
      "bw_1",
      "bw_2",
    ]);
    expect(selectBoardWidgets(state, "brd_root_1" as BoardId, true).map((bw) => bw.id)).toEqual([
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
    // Neither Studio nor another placement may display a different configuration.
    expect(selectWidgetSnapshot(state, "wdg_a" as WidgetId, "l", "missing_digest")).toBeNull();
    expect(selectWidgetSnapshot(state, "wdg_b" as WidgetId, "s")).toBeNull();
    expect(selectWidgetDisplaySnapshot(state, "wdg_b" as WidgetId, "s")).toBeNull();
    expect(selectWidgetDisplaySnapshot(state, "wdg_a" as WidgetId, "xl", "missing")).toBeNull();
    // A temporary size fallback must also respect the placement's configuration.
    expect(selectWidgetSnapshot(state, "wdg_a" as WidgetId, "xl", "custom_digest_abc")).toBeNull();
    expect(selectWidgetDisplaySnapshot(state, "wdg_a" as WidgetId, "xl")?.data).toEqual({
      kind: "empty-cfg",
    });
    expect(
      selectWidgetDisplaySnapshot(state, "wdg_a" as WidgetId, "xl", "custom_digest_abc")?.data,
    ).toEqual({ kind: "custom-cfg" });

    // Fleet
    expect(selectFleetEnvironments(state).map((e) => e.environmentId)).toEqual([
      "env_master",
      "env_worker_b",
    ]);
    expect(selectMachineEnvironments(state).map((e) => e.environmentId)).toEqual(["env_worker_b"]);
    expect(selectActiveDevices(state).map((d) => d.id)).toEqual(["dev_active"]);
    expect(
      selectDeviceGrants(state, "dev_active" as DeviceId).map((g) => g.workerSessionId),
    ).toEqual(["ws_1"]);
  });
});
