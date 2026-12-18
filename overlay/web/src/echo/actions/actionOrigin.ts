import { selectOpenActions } from "@echo/client/state/actions";
import type { EchoClientState } from "@echo/client/sync";
import type { Action, ActionId, GoalId, SpaceId } from "@echo/contracts";
import { resolveEchoRouteTarget } from "../routes/echoRoutes";
import { actionThreadCurrentInSpace } from "../orchestrator/work";
import { extractThreadRouteRef } from "../sidebar/scope";
import type { ActionsSurfaceFilter } from "../stores/orchestratorPanelStore";

export type ActionCollection =
  | { readonly kind: "workspace" }
  | { readonly kind: "goal"; readonly goalId: GoalId }
  | { readonly kind: "thread"; readonly environmentId: string; readonly threadId: string }
  | { readonly kind: "cluster"; readonly clusterId: string }
  | { readonly kind: "loose" }
  | { readonly kind: "history" };

interface ReturnEntry {
  readonly href: string;
  readonly key: string;
  readonly index: number;
  /** The conversation scope can differ from the decision's owning Space. */
  readonly conversationSpaceId?: SpaceId | null;
  readonly panel?: {
    readonly actionId: ActionId;
    readonly filter: ActionsSurfaceFilter;
  };
}

export interface ActionOrigin {
  readonly presentation: "standard" | "orbit";
  readonly spaceId: SpaceId | null;
  readonly collection: ActionCollection;
  readonly returnTo: ReturnEntry | null;
  readonly masterId: string | null;
}

type Cluster = { readonly id: string; readonly name?: string; readonly spaces: readonly SpaceId[] };

function id(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/** Never navigate to an arbitrary href from browser history. In particular,
 * root-relative network paths and dot segments are not workspace addresses. */
export function isActionReturnTarget(href: string): boolean {
  if (!/^\/(?!\/)/.test(href) || /[\\\u0000-\u001f]/u.test(href)) return false;
  const path = href.split(/[?#]/, 1)[0]!;
  if (new URL(href, "https://echo.invalid").pathname !== path) return false;
  const route = resolveEchoRouteTarget(path);
  if (route)
    return route.kind !== "action" && !(route.kind === "orbit" && route.orbitLevel === "action");
  return (
    extractThreadRouteRef(path) !== null ||
    /^\/(?:draft\/[^/]+|settings\/(?:spaces|widgets\/[^/]+)|issues|pull-requests|workflows|projects)\/?$/.test(
      path,
    )
  );
}

function validCollection(collection: ActionCollection) {
  switch (collection?.kind) {
    case "goal":
      return id(collection.goalId);
    case "thread":
      return id(collection.environmentId) && id(collection.threadId);
    case "cluster":
      return id(collection.clusterId);
    case "loose":
    case "history":
    case "workspace":
      return true;
    default:
      return false;
  }
}

export function validActionOrigin(origin: ActionOrigin | undefined): origin is ActionOrigin {
  if (
    !origin ||
    (origin.presentation !== "standard" && origin.presentation !== "orbit") ||
    (origin.spaceId !== null && !id(origin.spaceId)) ||
    (origin.masterId !== null && !id(origin.masterId)) ||
    !validCollection(origin.collection)
  )
    return false;
  const entry = origin.returnTo;
  if (entry?.conversationSpaceId != null && !id(entry.conversationSpaceId)) return false;
  if (
    entry?.panel !== undefined &&
    (!id(entry.panel?.actionId) ||
      !["all", "open", "snoozed", "by_you", "by_echo", "dismissed"].includes(entry.panel.filter))
  )
    return false;
  return (
    entry === null ||
    Boolean(
      entry &&
      id(entry.key) &&
      Number.isSafeInteger(entry.index) &&
      entry.index >= 0 &&
      id(entry.href) &&
      isActionReturnTarget(entry.href),
    )
  );
}

export function actionOriginForLink(
  state: EchoClientState,
  action: Action | null,
  presentation: ActionOrigin["presentation"],
  masterId: string | null,
): ActionOrigin {
  const owner = action?.spaceId;
  return {
    presentation,
    masterId,
    returnTo: null,
    spaceId: owner && state.spaces.get(owner)?.status === "active" ? owner : null,
    collection: { kind: action?.status === "open" ? "workspace" : "history" },
  };
}

type ConversationLinkState = Pick<EchoClientState, "actions" | "spaces" | "threadAssignments"> &
  Partial<Pick<EchoClientState, "environments">>;

/** Resolve a canonical Action link within the current conversation scope.
 * Root may open an accessible decision in its active owning Space; Space
 * conversations stay strictly scoped to their own active Space. */
export function resolveConversationActionTarget(
  state: ConversationLinkState,
  spaceId: SpaceId | null,
  actionId: ActionId,
): { readonly action: Action; readonly spaceId: SpaceId | null } | null {
  const action = state.actions.get(actionId);
  if (!action || action.status === "expired") return null;
  if (action.threadId && !action.environmentId) return null;
  if (action.environmentId && state.environments?.get(action.environmentId)?.status === "removed") {
    return null;
  }
  const owner = action.spaceId;
  if (owner !== null && !actionThreadCurrentInSpace(state, owner, action)) return null;
  if (spaceId === null) {
    if (owner !== null && state.spaces.get(owner)?.status !== "active") return null;
    return { action, spaceId: owner };
  }
  if (owner !== spaceId || state.spaces.get(spaceId)?.status !== "active") return null;
  return { action, spaceId };
}

export function selectActionQueue(
  state: EchoClientState,
  origin: ActionOrigin,
  clusters: readonly Cluster[] = [],
) {
  const { spaceId, collection } = origin;
  const space = spaceId === null ? null : state.spaces.get(spaceId);
  const invalid = {
    available: false,
    label: "Unavailable queue",
    actions: [] as readonly Action[],
  };
  if (spaceId !== null && space?.status !== "active") return invalid;

  switch (collection.kind) {
    case "history":
      return { available: true, label: "History", actions: [] as readonly Action[] };
    case "goal": {
      const goal = state.goals.get(collection.goalId);
      if (!goal || goal.spaceId !== spaceId) return invalid;
      return {
        available: true,
        label: goal.title,
        actions: selectOpenActions(state).filter(
          (action) => action.checkId && state.checks.get(action.checkId)?.goalId === goal.id,
        ),
      };
    }
    case "cluster": {
      const cluster = clusters.find((item) => item.id === collection.clusterId);
      if (!cluster) return invalid;
      const ids = new Set(cluster.spaces.filter((id) => state.spaces.get(id)?.status === "active"));
      if (!ids.size) return invalid;
      return {
        available: true,
        label: cluster.name || "Group",
        actions: selectOpenActions(state).filter(
          (action) => action.spaceId && ids.has(action.spaceId),
        ),
      };
    }
    case "thread":
      if (
        [...state.environments.values()].some(
          (item) => item.environmentId === collection.environmentId && item.status === "removed",
        )
      )
        return invalid;
      return {
        available: true,
        label: "This thread",
        actions: selectOpenActions(state).filter(
          (action) =>
            action.threadId === collection.threadId &&
            action.environmentId === collection.environmentId,
        ),
      };
    case "loose":
      return {
        available: true,
        label: "Outside Spaces",
        actions: selectOpenActions(state).filter((action) => action.spaceId === null),
      };
    case "workspace":
      return {
        available: true,
        label: space?.name ?? "Root",
        actions: selectOpenActions(state, spaceId),
      };
  }
}

export interface ActionEntry {
  readonly id: ActionId;
  readonly origin: ActionOrigin;
}

type Entry = {
  readonly href: string;
  readonly pathname: string;
  readonly state: {
    readonly __TSR_key?: string | undefined;
    readonly __TSR_index: number;
    readonly echoAction?: ActionEntry | undefined;
  };
};

const MODAL_STORAGE = "echo:action:modal-history:v1";
const modalEntries = new Map<string, ActionEntry>();
const seen = new Map<number, string>();
const isOverlay = (path: string) => /^\/(?:settings|usage)(?:\/|$)/.test(path);

// Settings changes the router location while the underlying decision stays
// mounted. Keep only the validated entry identity, never drafts or evidence.
try {
  if (typeof sessionStorage !== "undefined") {
    const records: unknown = JSON.parse(sessionStorage.getItem(MODAL_STORAGE) ?? "[]");
    if (Array.isArray(records)) {
      for (const pair of records.slice(-60)) {
        if (!Array.isArray(pair)) continue;
        const [key, entry] = pair;
        if (id(key) && id(entry?.id) && validActionOrigin(entry.origin))
          modalEntries.set(key, entry);
      }
    }
  }
} catch {
  // Locked profiles can use in-memory history.
}

export function readActionEntry(entry: Entry): ActionEntry | null {
  const route = resolveEchoRouteTarget(entry.pathname);
  const key = entry.state.__TSR_key;
  const retained = key ? modalEntries.get(key) : undefined;
  if (isOverlay(entry.pathname)) return retained ?? null;
  const stored = entry.state.echoAction ?? retained;
  if (
    !stored ||
    !route ||
    !("actionId" in route) ||
    route.actionId !== stored.id ||
    !validActionOrigin(stored.origin) ||
    stored.origin.presentation !== (route.kind === "orbit" ? "orbit" : "standard")
  )
    return null;
  return stored;
}

export function rememberActionNavigation(from: Entry | null | undefined, to: Entry) {
  for (const entry of [from, to]) {
    const key = entry?.state.__TSR_key;
    if (entry && key) seen.set(entry.state.__TSR_index, key);
  }
  if (seen.size > 200) seen.delete(seen.keys().next().value!);
  const key = to.state.__TSR_key;
  if (!key || !from || modalEntries.has(key)) return;
  const entry = readActionEntry(from);
  if (!entry) return;
  const route = resolveEchoRouteTarget(to.pathname);
  const opening = isOverlay(to.pathname) && to.state.__TSR_index >= from.state.__TSR_index;
  const closing =
    isOverlay(from.pathname) &&
    route &&
    "actionId" in route &&
    route.actionId === entry.id &&
    !to.state.echoAction;
  if (!opening && !closing) return;
  modalEntries.set(key, entry);
  if (modalEntries.size > 60) modalEntries.delete(modalEntries.keys().next().value!);
  try {
    if (typeof sessionStorage !== "undefined")
      sessionStorage.setItem(MODAL_STORAGE, JSON.stringify([...modalEntries]));
  } catch {
    // Browser policy may disallow storage.
  }
}

export function sourceEntry(location: Entry): ReturnEntry | null {
  const key = location.state.__TSR_key;
  return key && isActionReturnTarget(location.href)
    ? { href: location.href, index: location.state.__TSR_index, key }
    : null;
}

export function conversationReturn(origin: ActionOrigin, unavailable: boolean) {
  const entry = origin.returnTo;
  if (!entry || !unavailable) return entry;
  const path = entry.href.split(/[?#]/, 1)[0]!;
  if (
    entry.conversationSpaceId == null &&
    (path === "/echo/orchestrator" || path === "/echo/orbit")
  )
    return entry;
  return entry.conversationSpaceId === null && extractThreadRouteRef(path) ? entry : null;
}

export function stepsToOrigin(location: Entry, entry: ReturnEntry): number {
  const delta = location.state.__TSR_index - entry.index;
  return delta > 0 && seen.get(entry.index) === entry.key ? delta : 0;
}
