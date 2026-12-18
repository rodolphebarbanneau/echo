import { selectOpenActions } from "@echo/client/state/actions";
import type { EchoClientState } from "@echo/client/sync";
import {
  isReportDecision,
  type Action,
  type ActionId,
  type GoalId,
  type SpaceId,
} from "@echo/contracts";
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

export interface ReportRestartTarget {
  readonly resultId: string;
  readonly itemId: string;
}

export interface ReportRestartReviewIntent {
  readonly kind: "restart";
  readonly scope: "all" | "items";
  readonly items: readonly ReportRestartTarget[];
  readonly invalidCount: number;
  readonly requestKey?: string | undefined;
}

export interface ParsedConversationActionHref {
  readonly actionId: ActionId;
  readonly reportReview: ReportRestartReviewIntent | null;
}

export interface ActiveReportRestartReview {
  readonly review: ReportRestartReviewIntent;
  readonly requestKey: string;
}

const MAX_RESTART_REVIEW_ITEMS = 256;
let nextRestartReviewNonce = 0;

function hasControlChars(value: string): boolean {
  return /[\u0000-\u001f]/u.test(value);
}

/** Parse review-only restart query parameters. Never upgrades a malformed
 * targeted selection (`item=...`) into selecting all stopped items. */
export function parseReportRestartSearch(search: string): ReportRestartReviewIntent | null {
  if (!search || hasControlChars(search)) return null;
  const params = new URLSearchParams(search);
  if (params.get("reportReview") !== "restart") return null;
  const rawItems = params.getAll("item");
  if (rawItems.length === 0) {
    return { kind: "restart", scope: "all", items: [], invalidCount: 0 };
  }
  const items: ReportRestartTarget[] = [];
  const seen = new Set<string>();
  let invalidCount = 0;
  for (const raw of rawItems) {
    const parts = raw.split("/");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      invalidCount++;
      continue;
    }
    let resultId: string;
    let itemId: string;
    try {
      resultId = decodeURIComponent(parts[0]);
      itemId = decodeURIComponent(parts[1]);
    } catch {
      invalidCount++;
      continue;
    }
    if (!resultId || !itemId || hasControlChars(resultId) || hasControlChars(itemId)) {
      invalidCount++;
      continue;
    }
    const key = JSON.stringify([resultId, itemId]);
    if (seen.has(key)) continue;
    if (items.length >= MAX_RESTART_REVIEW_ITEMS) {
      invalidCount++;
      continue;
    }
    seen.add(key);
    items.push({ resultId, itemId });
  }
  return { kind: "restart", scope: "items", items, invalidCount };
}

/** Parse canonical in-app Action links in conversation Markdown, including
 * optional review-only restart deep links (`/echo/actions/<id>?reportReview=restart...`). */
export function parseConversationActionHref(href: string): ParsedConversationActionHref | null {
  if (!href || !/^\/echo\/(?:orbit\/)?actions\/[^/?#]+(?:[?#].*)?$/u.test(href)) return null;
  if (/[\\\u0000-\u001f]/u.test(href)) return null;
  let url: URL;
  try {
    url = new URL(href, "https://echo.invalid");
  } catch {
    return null;
  }
  const path = href.split(/[?#]/, 1)[0]!;
  if (url.pathname !== path) return null;
  const match = /^\/echo\/(?:orbit\/)?actions\/([^/]+)$/u.exec(path);
  if (!match?.[1]) return null;
  let actionId: ActionId;
  try {
    const decoded = decodeURIComponent(match[1]);
    if (!decoded || hasControlChars(decoded)) return null;
    actionId = decoded as ActionId;
  } catch {
    return null;
  }
  const reportReview = url.search ? parseReportRestartSearch(url.search) : null;
  return { actionId, reportReview };
}

export function validReportRestartReview(
  review: ReportRestartReviewIntent | undefined,
): review is ReportRestartReviewIntent {
  if (!review || review.kind !== "restart") return false;
  if (review.scope !== "all" && review.scope !== "items") return false;
  if (!Array.isArray(review.items) || review.items.length > MAX_RESTART_REVIEW_ITEMS) return false;
  if (!Number.isSafeInteger(review.invalidCount) || review.invalidCount < 0) return false;
  if (review.scope === "all" && review.items.length > 0) return false;
  if (review.requestKey !== undefined && !id(review.requestKey)) return false;
  for (const item of review.items) {
    if (!item || !id(item.resultId) || !id(item.itemId)) return false;
    if (hasControlChars(item.resultId) || hasControlChars(item.itemId)) return false;
  }
  return true;
}

export function stampReportRestartReview(
  review: ReportRestartReviewIntent,
): ReportRestartReviewIntent {
  nextRestartReviewNonce += 1;
  return {
    ...review,
    requestKey: `restart:${nextRestartReviewNonce}`,
  };
}

export function createReportRestartReview(
  items?: readonly ReportRestartTarget[],
): ReportRestartReviewIntent {
  if (!items) {
    return stampReportRestartReview({ kind: "restart", scope: "all", items: [], invalidCount: 0 });
  }
  const deduped: ReportRestartTarget[] = [];
  const seen = new Set<string>();
  let invalidCount = 0;
  for (const item of items) {
    if (
      !item ||
      !id(item.resultId) ||
      !id(item.itemId) ||
      hasControlChars(item.resultId) ||
      hasControlChars(item.itemId)
    ) {
      invalidCount++;
      continue;
    }
    const key = JSON.stringify([item.resultId, item.itemId]);
    if (seen.has(key)) continue;
    if (deduped.length >= MAX_RESTART_REVIEW_ITEMS) {
      invalidCount++;
      continue;
    }
    seen.add(key);
    deduped.push({ resultId: item.resultId, itemId: item.itemId });
  }
  return stampReportRestartReview({
    kind: "restart",
    scope: "items",
    items: deduped,
    invalidCount,
  });
}

export function isEligibleReportRestartAction(action: Action): boolean {
  return action.status === "resolved" && isReportDecision(action);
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
  readonly reportReview?: ReportRestartReviewIntent | undefined;
}

type Entry = {
  readonly href: string;
  readonly pathname: string;
  readonly searchStr?: string | undefined;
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
        if (
          id(key) &&
          id(entry?.id) &&
          validActionOrigin(entry.origin) &&
          (entry.reportReview === undefined || validReportRestartReview(entry.reportReview))
        )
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
    (stored.reportReview !== undefined && !validReportRestartReview(stored.reportReview)) ||
    stored.origin.presentation !== (route.kind === "orbit" ? "orbit" : "standard")
  )
    return null;
  return stored;
}

export function readActiveReportRestartReview(
  location: Entry,
  actionId: ActionId,
  masterId: string | null,
): ActiveReportRestartReview | null {
  const entry = readActionEntry(location);
  if (entry) {
    if (entry.id !== actionId || entry.origin.masterId !== masterId || !entry.reportReview) {
      return null;
    }
    const requestKey =
      entry.reportReview.requestKey ??
      location.state.__TSR_key ??
      JSON.stringify([entry.id, entry.reportReview]);
    return { review: entry.reportReview, requestKey };
  }
  const route = resolveEchoRouteTarget(location.pathname);
  if (!route || !("actionId" in route) || route.actionId !== actionId) return null;
  const search =
    location.searchStr ??
    (location.href.includes("?") ? location.href.slice(location.href.indexOf("?")) : "");
  const review = search ? parseReportRestartSearch(search) : null;
  if (!review) return null;
  const requestKey = location.state.__TSR_key
    ? `route:${location.state.__TSR_key}:${actionId}:${search}`
    : `url:${actionId}:${search}`;
  return { review, requestKey };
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
  // Returning from Settings/Usage must not reopen a previously triggered restart review.
  const retainedEntry: ActionEntry = { id: entry.id, origin: entry.origin };
  modalEntries.set(key, retainedEntry);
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
