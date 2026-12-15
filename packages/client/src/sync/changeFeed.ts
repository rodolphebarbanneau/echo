import {
  DEFAULT_ROOT_BUDGETS,
  DEFAULT_ROOT_MODELS,
  scopedThreadIdentityKey,
} from "@echo/contracts";
import type {
  Action,
  ActionId,
  ActivityEntry,
  Board,
  BoardId,
  BoardWidget,
  BoardWidgetId,
  Device,
  DeviceGrant,
  DeviceId,
  EchoDeltaEntity,
  EchoHello,
  Space,
  SpaceId,
  EchoSnapshot,
  EchoSyncEvent,
  EffectId,
  EffectRecord,
  EnvironmentId,
  FleetEnvironment,
  Goal,
  GoalCheck,
  GoalCheckId,
  GoalId,
  LearnedRule,
  LearnedRuleId,
  ManagedThread,
  RootBudgets,
  RootModelSettings,
  SpaceProject,
  SpacePolicy,
  ThreadAssignment,
  ThreadId,
  ThreadLink,
  ThreadLinkId,
  WakeId,
  WakeRecord,
  WidgetApproval,
  WidgetId,
  WidgetRecord,
  WidgetSnapshot,
} from "@echo/contracts";

export interface EchoClientState {
  /** Device-side visibility only, never persisted to the host's snapshot. */
  readonly otherWorkspaceHosts?: ReadonlySet<string>;
  readonly status: "disconnected" | "connecting" | "connected" | "unavailable";
  readonly hydrated: boolean;
  readonly error: string | null;
  readonly hello: EchoHello | null;
  readonly revision: number;
  readonly automationPause: string | null;
  readonly rootOrchestratorThreadId: ThreadId | null;
  readonly rootModels: RootModelSettings;
  readonly rootBudgets: RootBudgets;
  readonly spaces: ReadonlyMap<SpaceId, Space>;
  readonly members: ReadonlyArray<SpaceProject>;
  readonly policies: ReadonlyMap<SpaceId, SpacePolicy>;
  readonly rules: ReadonlyMap<LearnedRuleId, LearnedRule>;
  readonly goals: ReadonlyMap<GoalId, Goal>;
  readonly checks: ReadonlyMap<GoalCheckId, GoalCheck>;
  readonly links: ReadonlyMap<ThreadLinkId, ThreadLink>;
  readonly actions: ReadonlyMap<ActionId, Action>;
  readonly effects: ReadonlyMap<EffectId, EffectRecord>;
  readonly wakes: ReadonlyMap<WakeId, WakeRecord>;
  readonly environments: ReadonlyMap<EnvironmentId, FleetEnvironment>;
  readonly devices: ReadonlyMap<DeviceId, Device>;
  readonly deviceGrants: ReadonlyArray<DeviceGrant>;
  readonly threadAssignments: ReadonlyMap<string, ThreadAssignment>;
  readonly managedThreads: ReadonlyMap<string, ManagedThread>;
  readonly boards: ReadonlyMap<BoardId, Board>;
  readonly boardWidgets: ReadonlyMap<BoardWidgetId, BoardWidget>;
  readonly widgets: ReadonlyMap<WidgetId, WidgetRecord>;
  readonly widgetApprovals: ReadonlyArray<WidgetApproval>;
  readonly widgetSnapshots: ReadonlyMap<string, WidgetSnapshot>;
  readonly recentActivity: ReadonlyArray<ActivityEntry>;
}

export const threadAssignmentKey = scopedThreadIdentityKey;
export const managedThreadKey = scopedThreadIdentityKey;

export function widgetSnapshotKey(
  widgetId: string,
  size: string,
  configDigest = "default",
): string {
  return `${widgetId}:${size}:${configDigest}`;
}

export function emptyEchoState(): EchoClientState {
  return {
    status: "disconnected",
    hydrated: false,
    error: null,
    hello: null,
    revision: 0,
    rootOrchestratorThreadId: null,
    rootModels: DEFAULT_ROOT_MODELS,
    rootBudgets: { ...DEFAULT_ROOT_BUDGETS },
    automationPause: null,
    spaces: new Map(),
    members: [],
    policies: new Map(),
    rules: new Map(),
    goals: new Map(),
    checks: new Map(),
    links: new Map(),
    actions: new Map(),
    effects: new Map(),
    wakes: new Map(),
    environments: new Map(),
    devices: new Map(),
    deviceGrants: [],
    threadAssignments: new Map(),
    managedThreads: new Map(),
    boards: new Map(),
    boardWidgets: new Map(),
    widgets: new Map(),
    widgetApprovals: [],
    widgetSnapshots: new Map(),
    recentActivity: [],
  };
}

function workspaceHello(hello: EchoHello | null, workspace: EchoSnapshot["workspace"]) {
  if (!hello || !workspace) return hello;
  const { workspaceIcon: _previous, ...rest } = hello;
  return {
    ...rest,
    workspaceName: workspace.name,
    ...(workspace.icon ? { workspaceIcon: workspace.icon } : {}),
  };
}

// Native providers sometimes use “Question” as the entire heading. Promote the
// actual single prompt everywhere, including older inbox entries. The step
// wizard already suppresses the matching question when it is the page title.
function displayAction(action: Action): Action {
  const step = action.steps[0];
  if (
    (action.source !== "t3_request" && action.source !== "t3_workflow") ||
    action.kind !== "input" ||
    action.steps.length !== 1 ||
    !step ||
    step.kind === "secret" ||
    step.kind === "native" ||
    !/^(?:question|input|worker needs input)\s*[:?]?$/iu.test(action.ask.trim())
  )
    return action;
  const question = step.question.trim();
  return question ? { ...action, ask: question } : action;
}

export function applySnapshot(prev: EchoClientState, snapshot: EchoSnapshot): EchoClientState {
  return {
    ...prev,
    hello: workspaceHello(prev.hello, snapshot.workspace),
    status: "connected",
    hydrated: true,
    error: null,
    revision: snapshot.revision,
    rootOrchestratorThreadId: snapshot.rootOrchestratorThreadId,
    rootModels: snapshot.rootModels ?? DEFAULT_ROOT_MODELS,
    rootBudgets: snapshot.rootBudgets ?? { ...DEFAULT_ROOT_BUDGETS },
    automationPause: snapshot.automationPause ?? null,
    spaces: new Map(snapshot.spaces.map((p) => [p.id, p])),
    members: [...snapshot.members],
    policies: new Map(snapshot.policies.map((p) => [p.spaceId, p])),
    rules: new Map(snapshot.rules.map((r) => [r.id, r])),
    goals: new Map(snapshot.goals.map((g) => [g.id, g])),
    checks: new Map(snapshot.checks.map((c) => [c.id, c])),
    links: new Map(snapshot.links.map((l) => [l.id, l])),
    actions: new Map(snapshot.actions.map((a) => [a.id, displayAction(a)])),
    effects: new Map(snapshot.effects.map((e) => [e.id, e])),
    wakes: new Map(snapshot.wakes.map((w) => [w.id, w])),
    environments: new Map(snapshot.environments.map((e) => [e.environmentId, e])),
    devices: new Map(snapshot.devices.map((d) => [d.id, d])),
    deviceGrants: [...snapshot.deviceGrants],
    threadAssignments: new Map(
      snapshot.threadAssignments.map((t) => [threadAssignmentKey(t.environmentId, t.threadId), t]),
    ),
    managedThreads: new Map(
      snapshot.managedThreads.map((t) => [managedThreadKey(t.environmentId, t.threadId), t]),
    ),
    boards: new Map(snapshot.boards.map((b) => [b.id, b])),
    boardWidgets: new Map(snapshot.boardWidgets.map((bw) => [bw.id, bw])),
    widgets: new Map(snapshot.widgets.map((w) => [w.id, w])),
    widgetApprovals: [...snapshot.widgetApprovals],
    widgetSnapshots: new Map(
      snapshot.widgetSnapshots.map((s) => [
        widgetSnapshotKey(s.widgetId, s.size, s.configDigest),
        s,
      ]),
    ),
    recentActivity: [...snapshot.recentActivity],
  };
}

// Mirror SQLite's ON DELETE SET NULL while retaining the decision history.
function detachActions(
  actions: EchoClientState["actions"],
  removedChecks: ReadonlySet<GoalCheckId>,
  removedSpace?: SpaceId,
): EchoClientState["actions"] {
  let next: Map<ActionId, Action> | undefined;
  for (const [id, action] of actions) {
    const detachSpace = action.spaceId === removedSpace;
    const detachCheck = action.checkId !== null && removedChecks.has(action.checkId);
    if (!detachSpace && !detachCheck) continue;
    next ??= new Map(actions);
    next.set(id, {
      ...action,
      spaceId: detachSpace ? null : action.spaceId,
      checkId: detachCheck ? null : action.checkId,
    });
  }
  return next ?? actions;
}

function withoutWidgetSnapshots(
  snapshots: EchoClientState["widgetSnapshots"],
  widgetId: WidgetId,
): EchoClientState["widgetSnapshots"] {
  let next: Map<string, WidgetSnapshot> | undefined;
  for (const [key, snapshot] of snapshots) {
    if (snapshot.widgetId !== widgetId) continue;
    next ??= new Map(snapshots);
    next.delete(key);
  }
  return next ?? snapshots;
}

function applyDeltaEntity(state: EchoClientState, entity: EchoDeltaEntity): EchoClientState {
  switch (entity.kind) {
    case "space": {
      const next = new Map(state.spaces);
      next.set(entity.value.id, entity.value);
      return { ...state, spaces: next };
    }
    case "space_deleted": {
      const nextProjects = new Map(state.spaces);
      nextProjects.delete(entity.id);

      const nextPolicies = new Map(state.policies);
      nextPolicies.delete(entity.id);

      const nextMembers = state.members.filter((m) => m.spaceId !== entity.id);

      const nextManagedThreads = new Map(state.managedThreads);
      for (const [key, thread] of state.managedThreads) {
        if (thread.spaceId === entity.id) {
          nextManagedThreads.set(key, { ...thread, spaceId: null });
        }
      }
      const nextWakes = new Map(state.wakes);
      for (const [id, wake] of state.wakes) {
        if (wake.spaceId === entity.id) nextWakes.delete(id);
      }

      const nextRules = new Map(state.rules);
      for (const [ruleId, rule] of state.rules) {
        if (rule.spaceId === entity.id) nextRules.delete(ruleId);
      }

      const removedGoalIds = new Set<GoalId>();
      const nextGoals = new Map(state.goals);
      for (const [goalId, goal] of state.goals) {
        if (goal.spaceId === entity.id) {
          removedGoalIds.add(goalId);
          nextGoals.delete(goalId);
        }
      }

      const removedCheckIds = new Set<GoalCheckId>();
      const nextChecks = new Map(state.checks);
      for (const [checkId, check] of state.checks) {
        if (removedGoalIds.has(check.goalId)) {
          removedCheckIds.add(checkId);
          nextChecks.delete(checkId);
        }
      }

      const nextLinks = new Map(state.links);
      for (const [linkId, link] of state.links) {
        if (removedCheckIds.has(link.checkId)) nextLinks.delete(linkId);
      }

      const removedBoardIds = new Set<BoardId>();
      const nextBoards = new Map(state.boards);
      for (const [boardId, board] of state.boards) {
        if (board.spaceId === entity.id) {
          removedBoardIds.add(boardId);
          nextBoards.delete(boardId);
        }
      }

      const nextBoardWidgets = new Map(state.boardWidgets);
      for (const [bwId, bw] of state.boardWidgets) {
        if (removedBoardIds.has(bw.boardId)) nextBoardWidgets.delete(bwId);
      }

      return {
        ...state,
        spaces: nextProjects,
        policies: nextPolicies,
        members: nextMembers,
        managedThreads: nextManagedThreads,
        wakes: nextWakes,
        actions: detachActions(state.actions, removedCheckIds, entity.id),
        rules: nextRules,
        goals: nextGoals,
        checks: nextChecks,
        links: nextLinks,
        boards: nextBoards,
        boardWidgets: nextBoardWidgets,
      };
    }
    case "member": {
      const filtered = state.members.filter(
        (m) =>
          !(
            m.spaceId === entity.value.spaceId &&
            m.project.environmentId === entity.value.project.environmentId &&
            m.project.projectId === entity.value.project.projectId
          ),
      );
      return { ...state, members: [...filtered, entity.value] };
    }
    case "member_deleted": {
      return {
        ...state,
        members: state.members.filter(
          (m) =>
            !(
              m.spaceId === entity.spaceId &&
              m.project.environmentId === entity.environmentId &&
              m.project.projectId === entity.projectId
            ),
        ),
      };
    }
    case "policy": {
      const next = new Map(state.policies);
      next.set(entity.value.spaceId, entity.value);
      return { ...state, policies: next };
    }
    case "rule": {
      const next = new Map(state.rules);
      next.set(entity.value.id, entity.value);
      return { ...state, rules: next };
    }
    case "rule_deleted": {
      const next = new Map(state.rules);
      next.delete(entity.id);
      return { ...state, rules: next };
    }
    case "goal": {
      const next = new Map(state.goals);
      next.set(entity.value.id, entity.value);
      return { ...state, goals: next };
    }
    case "goal_deleted": {
      const nextGoals = new Map(state.goals);
      nextGoals.delete(entity.id);

      const removedCheckIds = new Set<GoalCheckId>();
      const nextChecks = new Map(state.checks);
      for (const [checkId, check] of state.checks) {
        if (check.goalId === entity.id) {
          removedCheckIds.add(checkId);
          nextChecks.delete(checkId);
        }
      }

      const nextLinks = new Map(state.links);
      for (const [linkId, link] of state.links) {
        if (removedCheckIds.has(link.checkId)) nextLinks.delete(linkId);
      }

      return {
        ...state,
        goals: nextGoals,
        checks: nextChecks,
        links: nextLinks,
        actions: detachActions(state.actions, removedCheckIds),
      };
    }
    case "check": {
      const next = new Map(state.checks);
      next.set(entity.value.id, entity.value);
      return { ...state, checks: next };
    }
    case "link": {
      const next = new Map(state.links);
      next.set(entity.value.id, entity.value);
      return { ...state, links: next };
    }
    case "link_deleted": {
      const next = new Map(state.links);
      next.delete(entity.id);
      return { ...state, links: next };
    }
    case "action": {
      const next = new Map(state.actions);
      next.set(entity.value.id, displayAction(entity.value));
      return { ...state, actions: next };
    }
    case "effect": {
      const next = new Map(state.effects);
      next.set(entity.value.id, entity.value);
      return { ...state, effects: next };
    }
    case "wake": {
      const next = new Map(state.wakes);
      next.set(entity.value.id, entity.value);
      return { ...state, wakes: next };
    }
    case "automation_pause":
      return { ...state, automationPause: entity.value };
    case "workspace":
      return { ...state, hello: workspaceHello(state.hello, entity.value) };
    case "environment": {
      const next = new Map(state.environments);
      next.set(entity.value.environmentId, entity.value);
      return { ...state, environments: next };
    }
    case "device": {
      const next = new Map(state.devices);
      next.set(entity.value.id, entity.value);
      return { ...state, devices: next };
    }
    case "device_grant": {
      const filtered = state.deviceGrants.filter(
        (g) =>
          !(g.deviceId === entity.value.deviceId && g.environmentId === entity.value.environmentId),
      );
      return { ...state, deviceGrants: [...filtered, entity.value] };
    }
    case "thread_assignments": {
      const next = new Map(state.threadAssignments);
      for (const assignment of entity.values) {
        const key = threadAssignmentKey(assignment.environmentId, assignment.threadId);
        if ((next.get(key)?.revision ?? -1) < assignment.revision) next.set(key, assignment);
      }
      return { ...state, threadAssignments: next };
    }
    case "thread_assignments_deleted": {
      const next = new Map(state.threadAssignments);
      for (const id of entity.threadIds) next.delete(threadAssignmentKey(entity.environmentId, id));
      return { ...state, threadAssignments: next };
    }
    case "managed_thread_deleted": {
      const next = new Map(state.managedThreads);
      next.delete(managedThreadKey(entity.environmentId, entity.threadId));
      return { ...state, managedThreads: next };
    }
    case "managed_thread": {
      const next = new Map(state.managedThreads);
      next.set(managedThreadKey(entity.value.environmentId, entity.value.threadId), entity.value);
      return { ...state, managedThreads: next };
    }
    case "board": {
      const next = new Map(state.boards);
      next.set(entity.value.id, entity.value);
      return { ...state, boards: next };
    }
    case "board_deleted": {
      const nextBoards = new Map(state.boards);
      nextBoards.delete(entity.id);
      const nextBoardWidgets = new Map(state.boardWidgets);
      for (const [bwId, bw] of state.boardWidgets) {
        if (bw.boardId === entity.id) nextBoardWidgets.delete(bwId);
      }
      return { ...state, boards: nextBoards, boardWidgets: nextBoardWidgets };
    }
    case "board_widget": {
      const next = new Map(state.boardWidgets);
      next.set(entity.value.id, entity.value);
      return { ...state, boardWidgets: next };
    }
    case "board_widget_deleted": {
      const next = new Map(state.boardWidgets);
      next.delete(entity.id);
      return { ...state, boardWidgets: next };
    }
    case "widget": {
      const widget = entity.value;
      const previous = state.widgets.get(widget.id);
      const next = new Map(state.widgets);
      next.set(widget.id, widget);
      const changed =
        previous &&
        (previous.codeDigest !== widget.codeDigest ||
          previous.manifestDigest !== widget.manifestDigest ||
          previous.origin !== widget.origin);
      return {
        ...state,
        widgets: next,
        widgetSnapshots: changed
          ? withoutWidgetSnapshots(state.widgetSnapshots, widget.id)
          : state.widgetSnapshots,
      };
    }
    case "widget_deleted": {
      const nextWidgets = new Map(state.widgets);
      nextWidgets.delete(entity.id);

      const nextBoardWidgets = new Map(state.boardWidgets);
      for (const [bwId, bw] of state.boardWidgets) {
        if (bw.widgetId === entity.id) nextBoardWidgets.delete(bwId);
      }

      const nextApprovals = state.widgetApprovals.filter((a) => a.widgetId !== entity.id);

      return {
        ...state,
        widgets: nextWidgets,
        boardWidgets: nextBoardWidgets,
        widgetApprovals: nextApprovals,
        widgetSnapshots: withoutWidgetSnapshots(state.widgetSnapshots, entity.id),
      };
    }
    case "widget_approval": {
      const filtered = state.widgetApprovals.filter((a) => a.widgetId !== entity.value.widgetId);
      return {
        ...state,
        widgetApprovals: [...filtered, entity.value],
        widgetSnapshots: withoutWidgetSnapshots(state.widgetSnapshots, entity.value.widgetId),
      };
    }
    case "widget_snapshot": {
      const next = new Map(state.widgetSnapshots);
      next.set(
        widgetSnapshotKey(entity.value.widgetId, entity.value.size, entity.value.configDigest),
        entity.value,
      );
      return { ...state, widgetSnapshots: next };
    }
    case "activity": {
      return { ...state, recentActivity: [entity.value, ...state.recentActivity].slice(0, 100) };
    }
    case "fleet_event":
      return state;
    case "root_orchestrator_thread":
      return { ...state, rootOrchestratorThreadId: entity.threadId };
    case "root_models":
      return { ...state, rootModels: entity.value };
    case "root_budgets":
      return { ...state, rootBudgets: entity.value };
  }
}

export function applySyncEvent(state: EchoClientState, event: EchoSyncEvent): EchoClientState {
  if (event.type === "snapshot") {
    return applySnapshot(state, event.snapshot);
  }
  if (event.revision <= state.revision) {
    return state;
  }
  // Commit cursor only after applying every entity in the delta.
  let next = state;
  for (const change of event.changes) {
    next = applyDeltaEntity(next, change);
  }
  return { ...next, revision: event.revision };
}
