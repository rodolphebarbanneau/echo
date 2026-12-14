import { selectThreadSpaceId } from "@echo/client/state/spaces";
import type { EchoClientState } from "@echo/client/sync";
import type { Action, ActionId, Goal, SpaceId, ThreadId } from "@echo/contracts";
import { safeDecodeURIComponent } from "../routes/echoRoutes";
import { isInternalProject, projectKey } from "./internalProjects";

export { isInternalProject } from "./internalProjects";

export type ThreadVisualStatus = "working" | "waiting" | "failed" | "idle";
export interface SidebarThreadShell {
  readonly environmentId: string;
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly branch: string | null;
  readonly runtimeMode: string;
  readonly remoteWorking?: boolean | undefined;
  readonly runtime: {
    readonly status: string;
    readonly lastError: string | null;
  } | null;
  readonly latestRun: {
    readonly status: string;
  } | null;
  readonly hasPendingApprovals: boolean;
  readonly hasPendingUserInput: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  readonly settledOverride: "settled" | "active" | null;
  readonly settledAt: string | null;
  readonly snoozedUntil: string | null;
  readonly deletedAt: string | null;
}

export interface SidebarT3Project {
  readonly environmentId: string;
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly archivedAt?: unknown;
  readonly isScratch?: boolean;
}
const RESERVED_TOP_LEVEL_SEGMENTS = new Set([
  "echo",
  "settings",
  "draft",
  "pair",
  "connect",
  "connect-agent",
  "welcome",
  "linked",
  "pull-requests",
  "issues",
  "usage",
  "projects",
  "new",
]);

export function resolveOrchestratorThreadId(
  state: EchoClientState,
  spaceId: SpaceId | null,
): ThreadId | null {
  // A Space may still be loading or have been removed. Only the root scope may use the root thread.
  if (spaceId !== null) return state.spaces.get(spaceId)?.orchestratorThreadId ?? null;
  const direct = state.rootOrchestratorThreadId;
  if (direct) return direct;

  let latestRootWakeAt = "";
  let latestThreadId: ThreadId | null = null;
  for (const wake of state.wakes.values()) {
    if (wake.spaceId !== null || !wake.orchestratorThreadId) continue;
    if (wake.createdAt >= latestRootWakeAt) {
      latestRootWakeAt = wake.createdAt;
      latestThreadId = wake.orchestratorThreadId;
    }
  }
  return latestThreadId;
}

export function extractSpaceIdFromPath(pathname: string): SpaceId | null {
  const match = /^\/echo(?:\/orbit)?\/spaces\/([^/]+)/.exec(pathname);
  return match?.[1] ? (safeDecodeURIComponent(match[1]) as SpaceId) : null;
}

export function extractActionIdFromPath(pathname: string): ActionId | null {
  const match = /^\/echo(?:\/orbit)?\/actions\/([^/]+)/.exec(pathname);
  return match?.[1] ? (safeDecodeURIComponent(match[1]) as ActionId) : null;
}

export function extractThreadRouteRef(
  pathname: string,
): { readonly environmentId: string; readonly threadId: string } | null {
  const match = /^\/([^/]+)\/([^/]+)\/?$/.exec(pathname);
  if (!match?.[1] || !match[2]) return null;
  const first = safeDecodeURIComponent(match[1]);
  if (RESERVED_TOP_LEVEL_SEGMENTS.has(first)) return null;
  return {
    environmentId: first,
    threadId: safeDecodeURIComponent(match[2]),
  };
}

export function isEchoRootPath(pathname: string): boolean {
  return (
    pathname === "/echo" ||
    pathname === "/echo/" ||
    pathname === "/echo/orchestrator" ||
    pathname === "/echo/orchestrator/" ||
    pathname === "/echo/orbit" ||
    pathname === "/echo/orbit/" ||
    pathname === "/echo/orbit/loose" ||
    pathname === "/echo/orbit/loose/" ||
    pathname === "/echo/board" ||
    pathname === "/echo/board/" ||
    pathname.startsWith("/echo/boards/")
  );
}

export interface SidebarDraftRef {
  readonly draftId?: string;
  readonly threadId: string;
  readonly projectId: string;
  readonly environmentId: string;
}

type ThreadRef = Pick<SidebarThreadShell, "environmentId" | "id" | "projectId">;

/** Project membership is many-to-many. Keep all candidates until a user or thread
 * association supplies a scope, including when a Project has multiple checkouts. */
export function indexSpaces(state: Pick<EchoClientState, "members" | "spaces">) {
  const index = new Map<string, Set<SpaceId>>();
  for (const { spaceId, project } of state.members) {
    if (state.spaces.get(spaceId)?.status !== "active") continue;
    const key = projectKey(project.environmentId, project.projectId);
    const candidates = index.get(key) ?? new Set<SpaceId>();
    candidates.add(spaceId);
    index.set(key, candidates);
  }
  return index;
}

/** Membership is a creation-time default only. Assignment is keyed by the native machine and ID. */
export function resolveThreadSpaceId(
  state: EchoClientState,
  thread: Pick<ThreadRef, "environmentId" | "id">,
): SpaceId | null {
  const owner = selectThreadSpaceId(state, thread.environmentId, thread.id);
  return owner && state.spaces.get(owner)?.status === "active" ? owner : null;
}

export function resolveEffectiveSpaceId(
  pathname: string,
  sticky: SpaceId | null,
  state: EchoClientState,
  origin?: SpaceId | null,
): SpaceId | null {
  const routed = extractSpaceIdFromPath(pathname);
  if (routed !== null) return routed;
  if (isEchoRootPath(pathname)) return null;
  const active = (id: SpaceId | null) =>
    id && (!state.hydrated || state.spaces.get(id)?.status === "active") ? id : null;
  const actionId = extractActionIdFromPath(pathname);
  if (actionId !== null) {
    if (origin !== undefined) return active(origin);
    const action = state.actions.get(actionId);
    return active(action ? action.spaceId : sticky);
  }
  const route = extractThreadRouteRef(pathname);
  if (route) {
    if (origin !== undefined) return active(origin);
    return active(selectThreadSpaceId(state, route.environmentId, route.threadId));
  }
  return active(pathname.startsWith("/draft/") && origin !== undefined ? origin : sticky);
}

// Native IDs are local to a single T3 server. The handshake identifies that
// server even before the fleet snapshot has arrived.
function internalWorkspaceHost(state: EchoClientState) {
  return (
    state.hello?.masterEnvironmentId ??
    [...state.environments.values()].find(
      (env) => env.role === "master" && env.status !== "removed",
    )?.environmentId
  );
}

export function internalThreadPredicate(state: EchoClientState) {
  const hidden = collectOrchestratorThreadIds(state);
  const master = internalWorkspaceHost(state);
  return (thread: Pick<ThreadRef, "id" | "environmentId">) =>
    state.otherWorkspaceHosts?.has(thread.environmentId) ||
    ((!master || master === thread.environmentId) && hidden.has(thread.id as ThreadId));
}

/** Scope before native filtering. Explicitly archived owners keep their history at Root. */
export function filterThreadsForSpace<T extends ThreadRef>(
  state: EchoClientState,
  threads: readonly T[],
  active: SpaceId | null,
  showAllOnRoot: boolean,
): T[] {
  const hidden = internalThreadPredicate(state);
  return threads.filter((thread) => {
    if (hidden(thread)) return false;
    if (active === null && showAllOnRoot) return true;
    const owner = selectThreadSpaceId(state, thread.environmentId, thread.id);
    return owner === active && (!owner || state.spaces.get(owner)?.status === "active");
  });
}

export function collectOrchestratorThreadIds(state: EchoClientState): ReadonlySet<ThreadId> {
  const ids = new Set<ThreadId>();
  const rootThreadId = state.rootOrchestratorThreadId;
  if (rootThreadId) {
    ids.add(rootThreadId);
  }
  for (const space of state.spaces.values()) {
    if (space.orchestratorThreadId) {
      ids.add(space.orchestratorThreadId);
    }
  }
  for (const wake of state.wakes.values()) {
    if (wake.orchestratorThreadId) {
      ids.add(wake.orchestratorThreadId);
    }
  }
  for (const widget of state.widgets.values()) {
    if (widget.builderThreadId) {
      ids.add(widget.builderThreadId);
    }
  }
  return ids;
}
export function normalizeWorkspacePathForCompare(raw: string): string {
  return raw.replace(/\\/gu, "/").replace(/\/+$/u, "").toLowerCase();
}

/**
 * Filters out archived T3 projects, T3's built-in Scratch workspace (when `scratchRootsByEnv`
 * is provided), and internal Master orchestrator / widget-builder workspaces
 * (`<echo-home>/orchestrators/*`, `<echo-home>/widget-builders/*`, or any project
 * hosting a Root/Space/Wake orchestrator or Widget builder thread) so repo pickers, Settings →
 * Projects, and "New thread" never expose or target internal Echo folders.
 */
export function filterWorkT3Projects<T extends SidebarT3Project>(
  state: EchoClientState,
  t3Projects: ReadonlyArray<T>,
  t3Threads: ReadonlyArray<Pick<SidebarThreadShell, "environmentId" | "id" | "projectId">> = [],
  scratchRootsByEnv?: ReadonlyMap<string, string>,
): ReadonlyArray<T> {
  const master = internalWorkspaceHost(state);
  const orchestratorThreadIds = collectOrchestratorThreadIds(state);
  const orchestratorProjectKeys = new Set<string>();
  for (const thread of t3Threads) {
    if (!orchestratorThreadIds.has(thread.id as ThreadId)) continue;
    if (!master || master === thread.environmentId) {
      orchestratorProjectKeys.add(projectKey(thread.environmentId, thread.projectId));
    }
  }

  return t3Projects.filter((project) => {
    if (state.otherWorkspaceHosts?.has(project.environmentId)) return false;
    if (project.archivedAt != null || project.isScratch) return false;
    const key = projectKey(project.environmentId, project.id);
    if (orchestratorProjectKeys.has(key)) return false;

    const scratchRoot = scratchRootsByEnv?.get(project.environmentId);
    if (
      scratchRoot &&
      normalizeWorkspacePathForCompare(project.workspaceRoot) ===
        normalizeWorkspacePathForCompare(scratchRoot)
    ) {
      return false;
    }

    const isMaster = !master || master === project.environmentId;
    if (isMaster && isInternalProject(project)) {
      return false;
    }

    return true;
  });
}
export function threadVisualStatus(thread: SidebarThreadShell): ThreadVisualStatus {
  const status = thread.runtime?.status;
  if (
    thread.remoteWorking === true ||
    status === "preparing" ||
    status === "queued" ||
    status === "starting" ||
    status === "running"
  ) {
    return "working";
  }
  if (
    status === "failed" ||
    thread.latestRun?.status === "failed" ||
    Boolean(thread.runtime?.lastError)
  ) {
    return "failed";
  }
  if (status === "waiting" || thread.hasPendingApprovals || thread.hasPendingUserInput) {
    return "waiting";
  }
  return "idle";
}

export function isThreadSettled(thread: SidebarThreadShell): boolean {
  if (thread.archivedAt !== null) return true;
  if (thread.settledOverride === "settled") return true;
  if (thread.settledOverride === "active") return false;
  return thread.settledAt !== null;
}

export function isThreadSnoozed(thread: SidebarThreadShell, nowMs = Date.now()): boolean {
  if (!thread.snoozedUntil) return false;
  const ts = Date.parse(thread.snoozedUntil);
  return !Number.isNaN(ts) && ts > nowMs;
}

export function findGoalForAction(state: EchoClientState, action: Action): Goal | null {
  if (!action.checkId) return null;
  const check = state.checks.get(action.checkId);
  if (!check) return null;
  return state.goals.get(check.goalId) ?? null;
}

export function hasRunningWake(state: EchoClientState, spaceId?: SpaceId | null): boolean {
  for (const wake of state.wakes.values()) {
    if (wake.status !== "delivered") continue;
    if (spaceId === undefined) return true;
    if (wake.spaceId === spaceId) return true;
  }
  return false;
}

export function formatSnoozeWake(iso: string | null | undefined, nowMs = Date.now()): string {
  if (!iso) return "Snoozed";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "Snoozed";
  const diffMin = Math.round((ts - nowMs) / 60_000);
  if (diffMin <= 1) return "Soon";
  if (diffMin < 60) return `in ${diffMin}m`;
  const target = new Date(ts);
  const now = new Date(nowMs);
  const sameDay =
    target.getFullYear() === now.getFullYear() &&
    target.getMonth() === now.getMonth() &&
    target.getDate() === now.getDate();
  const timeStr = target.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  if (sameDay) return timeStr;
  const tomorrow = new Date(nowMs + 86_400_000);
  const isTomorrow =
    target.getFullYear() === tomorrow.getFullYear() &&
    target.getMonth() === tomorrow.getMonth() &&
    target.getDate() === tomorrow.getDate();
  if (isTomorrow) return `Tomorrow ${timeStr}`;
  return target.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
