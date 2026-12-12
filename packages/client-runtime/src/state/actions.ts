import type {
  Action,
  ActionId,
  SpaceId,
  EnvironmentId,
  GoalCheckId,
  ThreadId,
} from "@echo/contracts";
import type { EchoClientState } from "../sync/changeFeed.ts";

/** The same total order in every queue, including ties across machines and replay. */
export function compareOpenActions(a: Action, b: Action): number {
  return (
    a.rank - b.rank ||
    (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

export function selectOpenActions(
  state: EchoClientState,
  spaceId?: SpaceId | null,
): ReadonlyArray<Action> {
  const out: Array<Action> = [];
  for (const action of state.actions.values()) {
    if (action.status !== "open") continue;
    if (spaceId !== undefined && spaceId !== null && action.spaceId !== spaceId) {
      continue;
    }
    out.push(action);
  }
  return out.sort(compareOpenActions);
}

export function selectSnoozedActions(
  state: EchoClientState,
  spaceId?: SpaceId | null,
): ReadonlyArray<Action> {
  const out: Array<Action> = [];
  for (const action of state.actions.values()) {
    if (action.status !== "snoozed") continue;
    if (spaceId !== undefined && spaceId !== null && action.spaceId !== spaceId) {
      continue;
    }
    out.push(action);
  }
  return out.sort((a, b) => (a.snoozedUntil ?? "").localeCompare(b.snoozedUntil ?? ""));
}

export function selectHandledForYouActions(
  state: EchoClientState,
  spaceId?: SpaceId | null,
): ReadonlyArray<Action> {
  const out: Array<Action> = [];
  for (const action of state.actions.values()) {
    if (action.status !== "resolved" || action.resolvedBy !== "echo") continue;
    if (spaceId !== undefined && spaceId !== null && action.spaceId !== spaceId) {
      continue;
    }
    out.push(action);
  }
  return out.sort((a, b) => (b.resolvedAt ?? "").localeCompare(a.resolvedAt ?? ""));
}

export function selectRecentlyResolvedActions(
  state: EchoClientState,
  spaceId?: SpaceId | null,
): ReadonlyArray<Action> {
  const out: Array<Action> = [];
  for (const action of state.actions.values()) {
    if (action.status !== "resolved") continue;
    if (spaceId !== undefined && spaceId !== null && action.spaceId !== spaceId) {
      continue;
    }
    out.push(action);
  }
  return out.sort((a, b) => (b.resolvedAt ?? "").localeCompare(a.resolvedAt ?? ""));
}

export function selectPastActions(
  state: EchoClientState,
  spaceId?: SpaceId | null,
): ReadonlyArray<Action> {
  const out: Array<Action> = [];
  for (const action of state.actions.values()) {
    if (
      action.status !== "resolved" &&
      action.status !== "dismissed" &&
      action.status !== "expired"
    ) {
      continue;
    }
    if (spaceId !== undefined && spaceId !== null && action.spaceId !== spaceId) {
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

function compareActions(a: Action, b: Action): number {
  const orderDiff = ACTION_STATUS_ORDER[a.status] - ACTION_STATUS_ORDER[b.status];
  if (orderDiff !== 0) return orderDiff;
  if (a.status === "open") return compareOpenActions(a, b);
  if (a.status === "snoozed") return (a.snoozedUntil ?? "").localeCompare(b.snoozedUntil ?? "");
  return (b.resolvedAt ?? b.createdAt).localeCompare(a.resolvedAt ?? a.createdAt);
}

export function selectAllScopedActions(
  state: EchoClientState,
  spaceId?: SpaceId | null,
): ReadonlyArray<Action> {
  const out: Array<Action> = [];
  for (const action of state.actions.values()) {
    if (spaceId !== undefined && spaceId !== null && action.spaceId !== spaceId) {
      continue;
    }
    out.push(action);
  }
  return out.sort(compareActions);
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
  return out.sort(compareActions);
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
  return out.sort(compareActions);
}

export function selectActionById(state: EchoClientState, actionId: ActionId): Action | null {
  return state.actions.get(actionId) ?? null;
}

export function selectAdjacentActionId(
  state: EchoClientState,
  currentActionId: ActionId,
  direction: 1 | -1,
  spaceId?: SpaceId | null,
): ActionId | null {
  const open = selectOpenActions(state, spaceId);
  if (open.length === 0) return null;
  const idx = open.findIndex((a) => a.id === currentActionId);
  if (idx < 0) return open[0]?.id ?? null;
  const nextIdx = (idx + direction + open.length) % open.length;
  return open[nextIdx]?.id ?? null;
}
