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
  EchoProject,
  EchoProjectId,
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
  ProjectMember,
  ProjectPolicy,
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
  readonly status: "disconnected" | "connecting" | "connected" | "unavailable";
  readonly hydrated: boolean;
  readonly error: string | null;
  readonly hello: EchoHello | null;
  readonly revision: number;
  readonly homeOrchestratorThreadId: ThreadId | null;
  readonly projects: ReadonlyMap<EchoProjectId, EchoProject>;
  readonly members: ReadonlyArray<ProjectMember>;
  readonly policies: ReadonlyMap<EchoProjectId, ProjectPolicy>;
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
  readonly managedThreads: ReadonlyMap<string, ManagedThread>;
  readonly boards: ReadonlyMap<BoardId, Board>;
  readonly boardWidgets: ReadonlyMap<BoardWidgetId, BoardWidget>;
  readonly widgets: ReadonlyMap<WidgetId, WidgetRecord>;
  readonly widgetApprovals: ReadonlyArray<WidgetApproval>;
  readonly widgetSnapshots: ReadonlyMap<string, WidgetSnapshot>;
  readonly recentActivity: ReadonlyArray<ActivityEntry>;
}

export function managedThreadKey(environmentId: string, threadId: string): string {
  return `${environmentId}:${threadId}`;
}

export function widgetSnapshotKey(widgetId: string, size: string, configDigest = "default"): string {
  return `${widgetId}:${size}:${configDigest}`;
}

export function emptyEchoState(): EchoClientState {
  return {
    status: "disconnected",
    hydrated: false,
    error: null,
    hello: null,
    revision: 0,
    homeOrchestratorThreadId: null,
    projects: new Map(),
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
    managedThreads: new Map(),
    boards: new Map(),
    boardWidgets: new Map(),
    widgets: new Map(),
    widgetApprovals: [],
    widgetSnapshots: new Map(),
    recentActivity: [],
  };
}

export function applySnapshot(
  prev: EchoClientState,
  snapshot: EchoSnapshot,
): EchoClientState {
  return {
    ...prev,
    status: "connected",
    hydrated: true,
    error: null,
    revision: snapshot.revision,
    homeOrchestratorThreadId: snapshot.homeOrchestratorThreadId ?? null,
    projects: new Map(snapshot.projects.map((p) => [p.id, p])),
    members: [...snapshot.members],
    policies: new Map(snapshot.policies.map((p) => [p.echoProjectId, p])),
    rules: new Map(snapshot.rules.map((r) => [r.id, r])),
    goals: new Map(snapshot.goals.map((g) => [g.id, g])),
    checks: new Map(snapshot.checks.map((c) => [c.id, c])),
    links: new Map(snapshot.links.map((l) => [l.id, l])),
    actions: new Map(snapshot.actions.map((a) => [a.id, a])),
    effects: new Map(snapshot.effects.map((e) => [e.id, e])),
    wakes: new Map(snapshot.wakes.map((w) => [w.id, w])),
    environments: new Map(snapshot.environments.map((e) => [e.environmentId, e])),
    devices: new Map(snapshot.devices.map((d) => [d.id, d])),
    deviceGrants: [...snapshot.deviceGrants],
    managedThreads: new Map(
      snapshot.managedThreads.map((t) => [managedThreadKey(t.environmentId, t.threadId), t]),
    ),
    boards: new Map(snapshot.boards.map((b) => [b.id, b])),
    boardWidgets: new Map(snapshot.boardWidgets.map((bw) => [bw.id, bw])),
    widgets: new Map(snapshot.widgets.map((w) => [w.id, w])),
    widgetApprovals: [...snapshot.widgetApprovals],
    widgetSnapshots: new Map(
      snapshot.widgetSnapshots.map((s) => [widgetSnapshotKey(s.widgetId, s.size, s.configDigest), s]),
    ),
    recentActivity: [...snapshot.recentActivity],
  };
}

function applyDeltaEntity(state: EchoClientState, entity: EchoDeltaEntity): EchoClientState {
  switch (entity.kind) {
    case "project": {
      const next = new Map(state.projects);
      next.set(entity.value.id, entity.value);
      return { ...state, projects: next };
    }
    case "project_deleted": {
      const nextProjects = new Map(state.projects);
      nextProjects.delete(entity.id);

      const nextPolicies = new Map(state.policies);
      nextPolicies.delete(entity.id);

      const nextMembers = state.members.filter((m) => m.echoProjectId !== entity.id);

      const nextRules = new Map(state.rules);
      for (const [ruleId, rule] of state.rules) {
        if (rule.echoProjectId === entity.id) nextRules.delete(ruleId);
      }

      const removedGoalIds = new Set<GoalId>();
      const nextGoals = new Map(state.goals);
      for (const [goalId, goal] of state.goals) {
        if (goal.echoProjectId === entity.id) {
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
        if (board.echoProjectId === entity.id) {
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
        projects: nextProjects,
        policies: nextPolicies,
        members: nextMembers,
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
            m.echoProjectId === entity.value.echoProjectId &&
            m.environmentId === entity.value.environmentId &&
            m.t3ProjectId === entity.value.t3ProjectId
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
              m.echoProjectId === entity.echoProjectId &&
              m.environmentId === entity.environmentId &&
              m.t3ProjectId === entity.t3ProjectId
            ),
        ),
      };
    }
    case "policy": {
      const next = new Map(state.policies);
      next.set(entity.value.echoProjectId, entity.value);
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

      return { ...state, goals: nextGoals, checks: nextChecks, links: nextLinks };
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
      next.set(entity.value.id, entity.value);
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
          !(
            g.deviceId === entity.value.deviceId &&
            g.environmentId === entity.value.environmentId
          ),
      );
      return { ...state, deviceGrants: [...filtered, entity.value] };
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
      const next = new Map(state.widgets);
      next.set(entity.value.id, entity.value);
      return { ...state, widgets: next };
    }
    case "widget_deleted": {
      const nextWidgets = new Map(state.widgets);
      nextWidgets.delete(entity.id);

      const nextBoardWidgets = new Map(state.boardWidgets);
      for (const [bwId, bw] of state.boardWidgets) {
        if (bw.widgetId === entity.id) nextBoardWidgets.delete(bwId);
      }

      const nextApprovals = state.widgetApprovals.filter((a) => a.widgetId !== entity.id);

      const nextSnapshots = new Map(state.widgetSnapshots);
      for (const [snapKey, snap] of state.widgetSnapshots) {
        if (snap.widgetId === entity.id) nextSnapshots.delete(snapKey);
      }

      return {
        ...state,
        widgets: nextWidgets,
        boardWidgets: nextBoardWidgets,
        widgetApprovals: nextApprovals,
        widgetSnapshots: nextSnapshots,
      };
    }
    case "widget_approval": {
      const filtered = state.widgetApprovals.filter((a) => a.widgetId !== entity.value.widgetId);
      return { ...state, widgetApprovals: [...filtered, entity.value] };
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
    case "home_orchestrator_thread":
      return { ...state, homeOrchestratorThreadId: entity.threadId };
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
