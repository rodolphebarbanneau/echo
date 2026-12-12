import type { Action, ActionId, EchoProjectId, EnvironmentId, GoalCheckId, ThreadId } from "@echo/contracts";
import type { EchoClientState } from "../sync/changeFeed.ts";

export function selectOpenActions(
  state: EchoClientState,
  echoProjectId?: EchoProjectId | null,
): ReadonlyArray<Action> {
  const out: Array<Action> = [];
  for (const action of state.actions.values()) {
    if (action.status !== "open") continue;
    if (echoProjectId !== undefined && echoProjectId !== null && action.echoProjectId !== echoProjectId) {
      continue;
    }
    out.push(action);
  }
  return out.sort((a, b) => a.rank - b.rank || a.createdAt.localeCompare(b.createdAt));
}

export function selectSnoozedActions(
  state: EchoClientState,
  echoProjectId?: EchoProjectId | null,
): ReadonlyArray<Action> {
  const out: Array<Action> = [];
  for (const action of state.actions.values()) {
    if (action.status !== "snoozed") continue;
    if (echoProjectId !== undefined && echoProjectId !== null && action.echoProjectId !== echoProjectId) {
      continue;
    }
    out.push(action);
  }
  return out.sort((a, b) => (a.snoozedUntil ?? "").localeCompare(b.snoozedUntil ?? ""));
}

export function selectHandledForYouActions(
  state: EchoClientState,
  echoProjectId?: EchoProjectId | null,
): ReadonlyArray<Action> {
  const out: Array<Action> = [];
  for (const action of state.actions.values()) {
    if (action.status !== "resolved" || action.resolvedBy !== "echo") continue;
    if (echoProjectId !== undefined && echoProjectId !== null && action.echoProjectId !== echoProjectId) {
      continue;
    }
    out.push(action);
  }
  return out.sort((a, b) => (b.resolvedAt ?? "").localeCompare(a.resolvedAt ?? ""));
}

export function selectRecentlyResolvedActions(
  state: EchoClientState,
  echoProjectId?: EchoProjectId | null,
): ReadonlyArray<Action> {
  const out: Array<Action> = [];
  for (const action of state.actions.values()) {
    if (action.status !== "resolved") continue;
    if (echoProjectId !== undefined && echoProjectId !== null && action.echoProjectId !== echoProjectId) {
      continue;
    }
    out.push(action);
  }
  return out.sort((a, b) => (b.resolvedAt ?? "").localeCompare(a.resolvedAt ?? ""));
}

export function selectPastActions(
  state: EchoClientState,
  echoProjectId?: EchoProjectId | null,
): ReadonlyArray<Action> {
  const out: Array<Action> = [];
  for (const action of state.actions.values()) {
    if (action.status !== "resolved" && action.status !== "dismissed" && action.status !== "expired") {
      continue;
    }
    if (echoProjectId !== undefined && echoProjectId !== null && action.echoProjectId !== echoProjectId) {
      continue;
    }
    out.push(action);
  }
  return out.sort((a, b) =>
    (b.resolvedAt ?? b.createdAt).localeCompare(a.resolvedAt ?? a.createdAt),
  );
}

const ACTION_STATUS_ORDER: Record<Action["status"], number> = {
  open: 0,
  snoozed: 1,
  resolved: 2,
  dismissed: 3,
  expired: 4,
};

export function selectAllScopedActions(
  state: EchoClientState,
  echoProjectId?: EchoProjectId | null,
): ReadonlyArray<Action> {
  const out: Array<Action> = [];
  for (const action of state.actions.values()) {
    if (echoProjectId !== undefined && echoProjectId !== null && action.echoProjectId !== echoProjectId) {
      continue;
    }
    out.push(action);
  }
  return out.sort((a, b) => {
    const orderDiff = ACTION_STATUS_ORDER[a.status] - ACTION_STATUS_ORDER[b.status];
    if (orderDiff !== 0) return orderDiff;
    if (a.status === "open") {
      return a.rank - b.rank || a.createdAt.localeCompare(b.createdAt);
    }
    if (a.status === "snoozed") {
      return (a.snoozedUntil ?? "").localeCompare(b.snoozedUntil ?? "");
    }
    return (b.resolvedAt ?? b.createdAt).localeCompare(a.resolvedAt ?? a.createdAt);
  });
}

export function selectActionsForThread(
  state: EchoClientState,
  environmentId: EnvironmentId,
  threadId: ThreadId,
): ReadonlyArray<Action> {
  const out: Array<Action> = [];
  for (const action of state.actions.values()) {
    if (action.environmentId !== environmentId || action.threadId !== threadId) continue;
    out.push(action);
  }
  return out.sort((a, b) => {
    const orderDiff = ACTION_STATUS_ORDER[a.status] - ACTION_STATUS_ORDER[b.status];
    if (orderDiff !== 0) return orderDiff;
    if (a.status === "open") {
      return a.rank - b.rank || a.createdAt.localeCompare(b.createdAt);
    }
    if (a.status === "snoozed") {
      return (a.snoozedUntil ?? "").localeCompare(b.snoozedUntil ?? "");
    }
    return (b.resolvedAt ?? b.createdAt).localeCompare(a.resolvedAt ?? a.createdAt);
  });
}

export function selectActionsForCheck(
  state: EchoClientState,
  checkId: GoalCheckId,
): ReadonlyArray<Action> {
  const out: Array<Action> = [];
  for (const action of state.actions.values()) {
    if (action.checkId !== checkId) continue;
    out.push(action);
  }
  return out.sort((a, b) => {
    const orderDiff = ACTION_STATUS_ORDER[a.status] - ACTION_STATUS_ORDER[b.status];
    if (orderDiff !== 0) return orderDiff;
    return (b.resolvedAt ?? b.createdAt).localeCompare(a.resolvedAt ?? a.createdAt);
  });
}

export function selectActionById(state: EchoClientState, actionId: ActionId): Action | null {
  return state.actions.get(actionId) ?? null;
}

export function selectAdjacentActionId(
  state: EchoClientState,
  currentActionId: ActionId,
  direction: 1 | -1,
  echoProjectId?: EchoProjectId | null,
): ActionId | null {
  const open = selectOpenActions(state, echoProjectId);
  if (open.length === 0) return null;
  const idx = open.findIndex((a) => a.id === currentActionId);
  if (idx < 0) return open[0]?.id ?? null;
  const nextIdx = (idx + direction + open.length) % open.length;
  return open[nextIdx]?.id ?? null;
}
