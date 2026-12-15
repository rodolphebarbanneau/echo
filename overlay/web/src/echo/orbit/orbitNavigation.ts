import { rememberActionNavigation } from "../actions/actionOrigin";

/** Presentation follows a browser history entry, independent of the sidebar preference. */
type Entry = {
  readonly href: string;
  readonly pathname: string;
  readonly state: { readonly __TSR_key?: string | undefined; readonly __TSR_index: number };
};

interface Origin {
  readonly href: string;
  readonly index: number;
}

const STORAGE_KEY = "echo:orbit:utility-history:v1";
const origins = new Map<string, Origin>();

export function isOrbit(path: string): boolean {
  return /^\/echo\/orbit(?:\/|$)/.test(path);
}

export function isUtility(path: string): boolean {
  return /^\/(?:issues|pull-requests|workflows|projects)(?:\/|$)/.test(path);
}

const isUtilityOrModal = (path: string) =>
  isUtility(path) || /^\/(?:settings|usage)(?:\/|$)/.test(path);

function readSession(): void {
  if (typeof sessionStorage === "undefined") return;
  const raw: unknown = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "[]");
  if (!Array.isArray(raw)) return;
  for (const pair of raw.slice(-100)) {
    if (!Array.isArray(pair)) continue;
    const [key, origin] = pair;
    if (
      typeof key === "string" &&
      typeof origin?.href === "string" &&
      isOrbit(origin.href.split(/[?#]/, 1)[0] ?? "")
    ) {
      // No history traversal past the first entry in the new document.
      origins.set(key, { href: origin.href, index: -1 });
    }
  }
}

try {
  readSession();
} catch {
  // A locked profile still supports in-memory navigation.
}

export function orbitOrigin(entry: Entry): Origin | null {
  if (isOrbit(entry.pathname)) return { href: entry.href, index: entry.state.__TSR_index };
  const key = entry.state.__TSR_key;
  return key && isUtilityOrModal(entry.pathname) ? (origins.get(key) ?? null) : null;
}

export function orbitReturnHref(entry: Entry): string | null {
  return orbitOrigin(entry)?.href ?? null;
}

/** Back steps through utility pages. Escape returns directly to the Orbit entry. */
export function orbitReturnSteps(entry: Entry, target: "previous" | "origin"): number {
  const origin = orbitOrigin(entry);
  if (!origin || origin.index < 0 || origin.index >= entry.state.__TSR_index) return 0;
  return target === "origin" ? entry.state.__TSR_index - origin.index : 1;
}

export function rememberOrbitNavigation(from: Entry | undefined | null, to: Entry): void {
  rememberActionNavigation(from, to);
  const key = to.state.__TSR_key;
  if (!from || !key || !isUtilityOrModal(to.pathname) || origins.has(key)) return;
  // A Back navigation to an existing standard utility must keep its own presentation.
  if (to.state.__TSR_index < from.state.__TSR_index) return;
  const origin = orbitOrigin(from);
  if (!origin) return;
  origins.set(key, origin);
  if (origins.size > 100) origins.delete(origins.keys().next().value ?? "");
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify([...origins]));
  } catch {
    // History keys are sufficient for back/forward in this session.
  }
}

export interface OrbitTransientBase {
  readonly routeKey: string;
  readonly conversationOpen: boolean;
}

export interface OrbitVisitRecord<
  TTransient extends OrbitTransientBase,
  TTabOverride,
  TGoalBoardFace,
> {
  readonly transient: TTransient;
  readonly spaceTabOverride: TTabOverride | null;
  readonly goalBoardFace: TGoalBoardFace | null;
  readonly conversationEntry: boolean;
}

export interface OrbitVisitDraft<
  TTransient extends OrbitTransientBase,
  TTabOverride,
  TGoalBoardFace,
> {
  readonly entryKey: string | null;
  readonly transient: TTransient | null;
  readonly spaceTabOverride: TTabOverride | null;
  readonly goalBoardFace: TGoalBoardFace | null;
  readonly conversationEntry: boolean;
}

/**
 * Resolves the active Orbit visit for the current history entry without clobbering
 * saved visits on same-pathname transitions or back/forward traversal, while keeping
 * Orbit frozen behind Settings/Usage modals (`background === true`).
 */
export function resolveOrbitVisitDraft<
  TTransient extends OrbitTransientBase,
  TTabOverride,
  TGoalBoardFace,
>(args: {
  readonly current: OrbitVisitDraft<TTransient, TTabOverride, TGoalBoardFace>;
  readonly entryKey: string | null;
  readonly savedVisit: OrbitVisitRecord<TTransient, TTabOverride, TGoalBoardFace> | undefined;
  readonly liveConversationEntry: boolean;
  readonly background: boolean;
}): OrbitVisitDraft<TTransient, TTabOverride, TGoalBoardFace> {
  const { current, entryKey, savedVisit, liveConversationEntry, background } = args;
  if (background || entryKey === null) return current;
  if (current.entryKey === entryKey) return current;
  if (savedVisit) {
    return {
      entryKey,
      transient: savedVisit.transient,
      spaceTabOverride: savedVisit.spaceTabOverride,
      goalBoardFace: savedVisit.goalBoardFace,
      conversationEntry: savedVisit.conversationEntry,
    };
  }
  return {
    entryKey,
    transient: null,
    spaceTabOverride: null,
    goalBoardFace: null,
    conversationEntry: liveConversationEntry,
  };
}

/**
 * Resolves transient UI state for `routeKey`: restores matching visit state, keeps an
 * entry's open/closed conversation state across same-entry level/face shifts, and honors
 * `conversationEntry` for fresh visits (such as Orchestrator Space switches).
 */
export function resolveOrbitTransient<TTransient extends OrbitTransientBase>(args: {
  readonly draftTransient: TTransient | null;
  readonly routeKey: string;
  readonly conversationEntry: boolean;
  readonly createEmpty: (routeKey: string) => TTransient;
}): TTransient {
  const { draftTransient, routeKey, conversationEntry, createEmpty } = args;
  if (draftTransient && draftTransient.routeKey === routeKey) {
    return draftTransient;
  }
  return {
    ...createEmpty(routeKey),
    conversationOpen: draftTransient ? draftTransient.conversationOpen : conversationEntry,
  };
}
