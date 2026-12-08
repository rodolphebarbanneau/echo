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
  readonly error: string | null;
  readonly hello: EchoHello | null;
  readonly revision: number;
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
    error: null,
    hello: null,
    revision: 0,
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
    error: null,
    revision: snapshot.revision,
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
      const next = new Map(state.projects);
      next.delete(entity.id);
      return { ...state, projects: next };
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
      const next = new Map(state.boards);
      next.delete(entity.id);
      return { ...state, boards: next };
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
