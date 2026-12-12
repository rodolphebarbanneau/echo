import { selectOpenActions, selectSnoozedActions } from "@echo/client-runtime/state/actions";
import {
  selectGoalChecks,
  selectGoalProgress,
  selectLeadGoal,
  selectProjectGoals,
} from "@echo/client-runtime/state/goals";
import { selectActiveProjects, selectProjectMembers } from "@echo/client-runtime/state/projects";
import { managedThreadKey, type EchoClientState } from "@echo/client-runtime/sync";
import type {
  Action,
  ActionId,
  EchoProject,
  EchoProjectId,
  EffectRecord,
  Goal,
  GoalCheck,
  GoalId,
  ThreadId,
} from "@echo/contracts";

export interface ProjectSidebarSummary {
  readonly project: EchoProject;
  readonly openActionCount: number;
  readonly leadGoal: Goal | null;
  readonly leadGoalProgress: {
    readonly met: number;
    readonly total: number;
    readonly percent: number;
  } | null;
  readonly pulse: "blocked" | "active" | "calm";
}

export type ThreadVisualStatus = "working" | "waiting" | "failed" | "idle";
export type SidebarSortMode = "recent" | "created";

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
}

export interface ThreadPulseSquare {
  readonly key: string;
  readonly title: string;
  readonly tone: "ask" | "working" | "waiting" | "failed" | "idle";
}

export interface ProjectCardSummary extends ProjectSidebarSummary {
  readonly repoCount: number;
  readonly repoSummary: string;
  readonly workingCount: number;
  readonly failedCount: number;
  readonly waitingCount: number;
  readonly landedTodayCount: number;
  readonly settleHoldReason: string | null;
  readonly pulseSquares: ReadonlyArray<ThreadPulseSquare>;
  readonly latestActivityAt: string;
  readonly isActive: boolean;
}

export interface PartitionedHomeProjects {
  readonly active: ReadonlyArray<ProjectCardSummary>;
  readonly idle: ReadonlyArray<ProjectCardSummary>;
  readonly settled: ReadonlyArray<ProjectCardSummary>;
}

export interface EchoRouteContext {
  readonly kind: "action" | "goal" | "board" | "rules" | "fleet" | "widget" | "thread";
  readonly label: string;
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

export function getHomeOrchestratorThreadId(state: EchoClientState): ThreadId | null {
  const extended = state as EchoClientState & {
    readonly homeOrchestratorThreadId?: ThreadId | null;
  };
  return extended.homeOrchestratorThreadId ?? null;
}

export function resolveHomeOrchestratorThreadId(state: EchoClientState): ThreadId | null {
  const direct = getHomeOrchestratorThreadId(state);
  if (direct) return direct;

  let latestHomeWakeAt = "";
  let latestThreadId: ThreadId | null = null;
  for (const wake of state.wakes.values()) {
    if (wake.echoProjectId !== null || !wake.orchestratorThreadId) continue;
    if (wake.createdAt >= latestHomeWakeAt) {
      latestHomeWakeAt = wake.createdAt;
      latestThreadId = wake.orchestratorThreadId;
    }
  }
  return latestThreadId;
}

export function extractEchoProjectIdFromPath(pathname: string): EchoProjectId | null {
  const match = /^\/echo(?:\/orbit)?\/projects\/([^/]+)/.exec(pathname);
  return match?.[1] ? (decodeURIComponent(match[1]) as EchoProjectId) : null;
}

export function extractActionIdFromPath(pathname: string): ActionId | null {
  const match = /^\/echo(?:\/orbit)?\/actions\/([^/]+)/.exec(pathname);
  return match?.[1] ? (decodeURIComponent(match[1]) as ActionId) : null;
}

export function extractThreadRouteRef(
  pathname: string,
): { readonly environmentId: string; readonly threadId: string } | null {
  const match = /^\/([^/]+)\/([^/]+)\/?$/.exec(pathname);
  if (!match?.[1] || !match[2]) return null;
  const first = decodeURIComponent(match[1]);
  if (RESERVED_TOP_LEVEL_SEGMENTS.has(first)) return null;
  return {
    environmentId: first,
    threadId: decodeURIComponent(match[2]),
  };
}

export function isEchoHomePath(pathname: string): boolean {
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

/**
 * Resolves the effective Echo project scope for the sidebar, orchestrator panel, and global shortcuts.
 * Keeps the active project pinned across Action, Goal, and Thread navigation until the user
 * explicitly returns to Home (`/echo` or "Home (all projects)").
 */
export function resolveEffectiveEchoProjectId(
  pathname: string,
  stickyProjectId: EchoProjectId | null,
  state: EchoClientState,
  t3Threads: ReadonlyArray<Pick<SidebarThreadShell, "environmentId" | "id" | "projectId">> = [],
): EchoProjectId | null {
  const urlProjectId = extractEchoProjectIdFromPath(pathname);
  if (urlProjectId !== null) {
    return urlProjectId;
  }

  if (isEchoHomePath(pathname)) {
    return null;
  }

  const isActiveProject = (id: EchoProjectId | null): id is EchoProjectId =>
    id !== null && state.projects.get(id)?.status === "active";

  const actionId = extractActionIdFromPath(pathname);
  if (actionId !== null) {
    const action = state.actions.get(actionId) ?? null;
    if (isActiveProject(stickyProjectId)) {
      if (action?.echoProjectId && isActiveProject(action.echoProjectId)) {
        return action.echoProjectId;
      }
      return stickyProjectId;
    }
    return null;
  }

  const threadRoute = extractThreadRouteRef(pathname);
  if (threadRoute !== null) {
    const thread = t3Threads.find(
      (t) => t.environmentId === threadRoute.environmentId && t.id === threadRoute.threadId,
    );
    if (thread) {
      const threadProjectId = resolveThreadEchoProjectId(state, thread);
      if (isActiveProject(threadProjectId)) {
        return threadProjectId;
      }
    } else {
      const managed = state.managedThreads.get(
        managedThreadKey(threadRoute.environmentId, threadRoute.threadId),
      );
      if (managed?.echoProjectId && isActiveProject(managed.echoProjectId)) {
        return managed.echoProjectId;
      }
    }
    return isActiveProject(stickyProjectId) ? stickyProjectId : null;
  }

  return isActiveProject(stickyProjectId) ? stickyProjectId : null;
}

export function collectOrchestratorThreadIds(state: EchoClientState): ReadonlySet<ThreadId> {
  const ids = new Set<ThreadId>();
  const homeThreadId = getHomeOrchestratorThreadId(state);
  if (homeThreadId) {
    ids.add(homeThreadId);
  }
  for (const project of state.projects.values()) {
    if (project.orchestratorThreadId) {
      ids.add(project.orchestratorThreadId);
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

const INTERNAL_ECHO_PATH_RE = /(?:^|[\\/])\.echo(?:[\\/]|$)/i;
const INTERNAL_ORCHESTRATOR_TITLE_RE = /^Echo Orchestrator [-\u2014] /;

/**
 * Returns true when a T3 project represents internal Echo Master machinery
 * (the `.echo` state home, orchestrator workspaces, or widget builder workspaces)
 * that should never appear in user-facing project lists or repo pickers.
 */
export function isInternalEchoT3Project(
  project: Pick<SidebarT3Project, "title" | "workspaceRoot">,
): boolean {
  const root = project.workspaceRoot ?? "";
  if (
    INTERNAL_ECHO_PATH_RE.test(root) ||
    root.includes("/orchestrators/") ||
    root.includes("\\orchestrators\\") ||
    root.endsWith("/orchestrators") ||
    root.endsWith("\\orchestrators") ||
    root.includes("/widget-builders/") ||
    root.includes("\\widget-builders\\") ||
    root.endsWith("/widget-builders") ||
    root.endsWith("\\widget-builders")
  ) {
    return true;
  }
  const title = (project.title ?? "").trim();
  if (
    title === "Echo Home Orchestrator" ||
    INTERNAL_ORCHESTRATOR_TITLE_RE.test(title) ||
    title.startsWith("Widget · ")
  ) {
    return true;
  }
  return false;
}

function normalizeWorkspacePathForCompare(raw: string): string {
  return raw.replace(/\\/gu, "/").replace(/\/+$/u, "").toLowerCase();
}

/**
 * Filters out archived T3 projects, T3's built-in Scratch workspace (when `scratchRootsByEnv`
 * is provided), and internal Master orchestrator / widget-builder workspaces
 * (`<echo-home>/*`, `<echo-home>/orchestrators/*`, `<echo-home>/widget-builders/*`, or any project
 * hosting a Home/Project/Wake orchestrator or Widget builder thread) so repo pickers, Settings →
 * Projects, and "New thread" never expose or target internal Echo folders.
 */
export function filterWorkT3Projects<T extends SidebarT3Project>(
  state: EchoClientState,
  t3Projects: ReadonlyArray<T>,
  t3Threads: ReadonlyArray<Pick<SidebarThreadShell, "environmentId" | "id" | "projectId">> = [],
  scratchRootsByEnv?: ReadonlyMap<string, string>,
): ReadonlyArray<T> {
  const masterEnvIds = new Set<string>();
  for (const env of state.environments.values()) {
    if (env.role === "master") {
      masterEnvIds.add(env.environmentId);
    }
  }

  const orchestratorThreadIds = collectOrchestratorThreadIds(state);
  const orchestratorProjectKeys = new Set<string>();
  for (const thread of t3Threads) {
    if (!orchestratorThreadIds.has(thread.id as ThreadId)) continue;
    if (masterEnvIds.size === 0 || masterEnvIds.has(thread.environmentId)) {
      orchestratorProjectKeys.add(`${thread.environmentId}:${thread.projectId}`);
    }
  }

  return t3Projects.filter((project) => {
    if (project.archivedAt != null) return false;
    const key = `${project.environmentId}:${project.id}`;
    if (orchestratorProjectKeys.has(key)) return false;

    const scratchRoot = scratchRootsByEnv?.get(project.environmentId);
    if (
      scratchRoot &&
      normalizeWorkspacePathForCompare(project.workspaceRoot) ===
        normalizeWorkspacePathForCompare(scratchRoot)
    ) {
      return false;
    }

    const isMaster = masterEnvIds.size === 0 || masterEnvIds.has(project.environmentId);
    if (isMaster && isInternalEchoT3Project(project)) {
      return false;
    }

    return true;
  });
}

export function formatRepoSummary(
  repoCount: number,
  activeGoalCount = 0,
  environmentNames: ReadonlyArray<string> = [],
): string {
  if (repoCount <= 0) {
    return activeGoalCount > 0
      ? `${activeGoalCount} ${activeGoalCount === 1 ? "goal" : "goals"}`
      : "No repos linked";
  }
  const base = repoCount === 1 ? "1 repo" : `${repoCount} repos`;
  const uniqueEnvNames: Array<string> = [];
  const seen = new Set<string>();
  for (const rawName of environmentNames) {
    const name = rawName.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    uniqueEnvNames.push(name);
  }
  return uniqueEnvNames.length > 0 ? `${base} · ${uniqueEnvNames.join(", ")}` : base;
}

export function formatProjectSettleHoldReason(counts: {
  readonly workingCount: number;
  readonly failedCount: number;
  readonly waitingCount: number;
  readonly openActionCount: number;
}): string | null {
  const parts: Array<string> = [];
  if (counts.workingCount > 0) {
    parts.push(
      `${counts.workingCount} ${counts.workingCount === 1 ? "thread" : "threads"} working`,
    );
  }
  if (counts.failedCount > 0) {
    parts.push(
      `${counts.failedCount} ${counts.failedCount === 1 ? "thread" : "threads"} failed`,
    );
  }
  if (counts.waitingCount > 0) {
    parts.push(`${counts.waitingCount} waiting`);
  }
  if (counts.openActionCount > 0) {
    parts.push(`${counts.openActionCount} waiting on you`);
  }
  if (parts.length === 0) return null;
  return `Can't settle yet: ${parts.join(", ")}`;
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

export function buildProjectSummaries(state: EchoClientState): ReadonlyArray<ProjectSidebarSummary> {
  return selectActiveProjects(state).map((project) => {
    const openActions = selectOpenActions(state, project.id);
    const leadGoal = selectLeadGoal(state, project.id);
    const leadGoalProgress = leadGoal ? selectGoalProgress(state, leadGoal.id) : null;
    const hasBlocked = openActions.some((a) => a.kind === "approval" || a.kind === "failed");
    const pulse: ProjectSidebarSummary["pulse"] = hasBlocked
      ? "blocked"
      : openActions.length > 0
        ? "active"
        : "calm";
    return {
      project,
      openActionCount: openActions.length,
      leadGoal,
      leadGoalProgress,
      pulse,
    };
  });
}

function buildMemberToProjectMap(state: EchoClientState): ReadonlyMap<string, EchoProjectId> {
  const map = new Map<string, EchoProjectId>();
  for (const member of state.members) {
    map.set(`${member.environmentId}:${member.t3ProjectId}`, member.echoProjectId);
  }
  return map;
}

export function resolveThreadEchoProjectId(
  state: EchoClientState,
  thread: Pick<SidebarThreadShell, "environmentId" | "id" | "projectId">,
  memberMap?: ReadonlyMap<string, EchoProjectId>,
): EchoProjectId | null {
  const managed = state.managedThreads.get(managedThreadKey(thread.environmentId, thread.id));
  if (managed?.echoProjectId) return managed.echoProjectId;
  const map = memberMap ?? buildMemberToProjectMap(state);
  return map.get(`${thread.environmentId}:${thread.projectId}`) ?? null;
}

const PULSE_TONE_PRIORITY: Record<ThreadPulseSquare["tone"], number> = {
  ask: 0,
  failed: 1,
  working: 2,
  waiting: 3,
  idle: 4,
};

const MAX_PULSE_SQUARES = 14;

function maxIso(a: string, b: string | null | undefined): string {
  if (!b) return a;
  return b > a ? b : a;
}

function isSameLocalCalendarDay(tsMs: number, nowMs: number): boolean {
  const target = new Date(tsMs);
  const now = new Date(nowMs);
  return (
    target.getFullYear() === now.getFullYear() &&
    target.getMonth() === now.getMonth() &&
    target.getDate() === now.getDate()
  );
}

function resolveEffectEchoProjectId(
  state: EchoClientState,
  effect: EffectRecord,
  memberMap: ReadonlyMap<string, EchoProjectId>,
): EchoProjectId | null {
  if (effect.actionId) {
    const action = state.actions.get(effect.actionId);
    if (action?.echoProjectId) return action.echoProjectId;
  }
  if (effect.wakeId) {
    const wake = state.wakes.get(effect.wakeId);
    if (wake?.echoProjectId) return wake.echoProjectId;
  }
  if ("projectId" in effect.payload) {
    const byMember = memberMap.get(`${effect.payload.environmentId}:${effect.payload.projectId}`);
    if (byMember) return byMember;
  }
  if ("threadId" in effect.payload && effect.payload.threadId) {
    const managed = state.managedThreads.get(
      managedThreadKey(effect.payload.environmentId, effect.payload.threadId),
    );
    if (managed?.echoProjectId) return managed.echoProjectId;
  }
  return null;
}

function compareProjectSummaries(
  a: ProjectCardSummary,
  b: ProjectCardSummary,
  sortBy: SidebarSortMode,
): number {
  if (sortBy === "created") {
    return (
      b.project.createdAt.localeCompare(a.project.createdAt) ||
      a.project.name.localeCompare(b.project.name)
    );
  }
  return (
    b.latestActivityAt.localeCompare(a.latestActivityAt) ||
    a.project.name.localeCompare(b.project.name)
  );
}

export function partitionHomeProjects(
  state: EchoClientState,
  threads: ReadonlyArray<SidebarThreadShell>,
  searchQuery: string,
  sortBy: SidebarSortMode = "recent",
  nowMs = Date.now(),
  t3Projects: ReadonlyArray<SidebarT3Project> = [],
): PartitionedHomeProjects {
  const orchestratorIds = collectOrchestratorThreadIds(state);
  const memberMap = buildMemberToProjectMap(state);
  const t3ProjectByKey = new Map(t3Projects.map((p) => [`${p.environmentId}:${p.id}`, p]));
  const repoNameByKey = new Map(
    t3Projects.map((p) => [`${p.environmentId}:${p.id}`, p.title.toLowerCase()]),
  );
  const q = searchQuery.trim().toLowerCase();

  // Group open, non-orchestrator, non-settled threads by EchoProjectId,
  // and track latest thread activity across all non-deleted project threads.
  const threadsByProject = new Map<EchoProjectId, Array<SidebarThreadShell>>();
  const latestThreadAtByProject = new Map<EchoProjectId, string>();
  for (const thread of threads) {
    if (thread.deletedAt !== null) continue;
    if (orchestratorIds.has(thread.id as ThreadId)) continue;
    const t3Project = t3ProjectByKey.get(`${thread.environmentId}:${thread.projectId}`);
    if (t3Project && isInternalEchoT3Project(t3Project)) continue;
    if (!t3Project && isInternalEchoT3Project({ title: thread.title, workspaceRoot: "" })) continue;
    const projectId = resolveThreadEchoProjectId(state, thread, memberMap);
    if (!projectId) continue;

    latestThreadAtByProject.set(
      projectId,
      maxIso(latestThreadAtByProject.get(projectId) ?? "", thread.updatedAt),
    );

    if (isThreadSettled(thread) || isThreadSnoozed(thread, nowMs)) continue;
    const bucket = threadsByProject.get(projectId);
    if (bucket) {
      bucket.push(thread);
    } else {
      threadsByProject.set(projectId, [thread]);
    }
  }

  // Count completed merge_pr effects that landed today per Echo project.
  const landedTodayByProject = new Map<EchoProjectId, { count: number; latestAt: string }>();
  for (const effect of state.effects.values()) {
    if (effect.kind !== "merge_pr" || effect.status !== "done") continue;
    const landedAt = effect.finishedAt ?? effect.createdAt;
    const ts = Date.parse(landedAt);
    if (Number.isNaN(ts) || !isSameLocalCalendarDay(ts, nowMs)) continue;
    const projectId = resolveEffectEchoProjectId(state, effect, memberMap);
    if (!projectId) continue;
    const existing = landedTodayByProject.get(projectId);
    if (existing) {
      existing.count += 1;
      existing.latestAt = maxIso(existing.latestAt, landedAt);
    } else {
      landedTodayByProject.set(projectId, { count: 1, latestAt: landedAt });
    }
  }

  const active: Array<ProjectCardSummary> = [];
  const idle: Array<ProjectCardSummary> = [];
  const settled: Array<ProjectCardSummary> = [];

  for (const project of state.projects.values()) {
    const members = selectProjectMembers(state, project.id);
    const projectGoals = selectProjectGoals(state, project.id);

    const envNames: Array<string> = [];
    for (const member of members) {
      const env = state.environments.get(member.environmentId);
      if (env && env.status !== "removed" && env.name) {
        envNames.push(env.name);
      }
    }

    if (q) {
      const nameMatches = project.name.toLowerCase().includes(q);
      const goalMatches = projectGoals.some((goal) => goal.title.toLowerCase().includes(q));
      const repoMatches = members.some((member) =>
        (repoNameByKey.get(`${member.environmentId}:${member.t3ProjectId}`) ?? "").includes(q),
      );
      if (!nameMatches && !goalMatches && !repoMatches) continue;
    }

    const openActions = selectOpenActions(state, project.id);
    const leadGoal = selectLeadGoal(state, project.id);
    const leadGoalProgress = leadGoal ? selectGoalProgress(state, leadGoal.id) : null;
    const projectThreads = threadsByProject.get(project.id) ?? [];
    const landedInfo = landedTodayByProject.get(project.id);
    const landedTodayCount = landedInfo?.count ?? 0;

    const askedThreadKeys = new Set<string>();
    for (const action of openActions) {
      if (action.environmentId && action.threadId) {
        askedThreadKeys.add(`${action.environmentId}:${action.threadId}`);
      }
    }

    let workingCount = 0;
    let failedCount = 0;
    let waitingCount = 0;
    let latestActivityAt = maxIso(project.createdAt, latestThreadAtByProject.get(project.id));
    if (landedInfo) {
      latestActivityAt = maxIso(latestActivityAt, landedInfo.latestAt);
    }

    for (const action of openActions) {
      latestActivityAt = maxIso(latestActivityAt, action.createdAt);
    }

    const squares: Array<ThreadPulseSquare> = [];
    for (const thread of projectThreads) {
      latestActivityAt = maxIso(latestActivityAt, thread.updatedAt);
      const tKey = `${thread.environmentId}:${thread.id}`;
      const isAsked = askedThreadKeys.has(tKey);
      const st = threadVisualStatus(thread);
      if (!isAsked) {
        if (st === "working") workingCount += 1;
        else if (st === "failed") failedCount += 1;
        else if (st === "waiting") waitingCount += 1;
      }
      const tone: ThreadPulseSquare["tone"] = isAsked ? "ask" : st;
      squares.push({
        key: tKey,
        title: thread.title || "Untitled thread",
        tone,
      });
    }

    squares.sort((a, b) => PULSE_TONE_PRIORITY[a.tone] - PULSE_TONE_PRIORITY[b.tone]);

    const hasBlocked =
      openActions.some((a) => a.kind === "approval" || a.kind === "failed") || failedCount > 0;
    const isActive =
      openActions.length > 0 || workingCount > 0 || failedCount > 0 || waitingCount > 0;
    const pulse: ProjectSidebarSummary["pulse"] = hasBlocked
      ? "blocked"
      : isActive
        ? "active"
        : "calm";
    const settleHoldReason = formatProjectSettleHoldReason({
      workingCount,
      failedCount,
      waitingCount,
      openActionCount: openActions.length,
    });

    const summary: ProjectCardSummary = {
      project,
      openActionCount: openActions.length,
      leadGoal,
      leadGoalProgress,
      pulse,
      repoCount: members.length,
      repoSummary: formatRepoSummary(members.length, projectGoals.length, envNames),
      workingCount,
      failedCount,
      waitingCount,
      landedTodayCount,
      settleHoldReason,
      pulseSquares: squares.slice(0, MAX_PULSE_SQUARES),
      latestActivityAt,
      isActive,
    };

    if (project.status === "archived") {
      settled.push(summary);
    } else if (isActive) {
      active.push(summary);
    } else {
      idle.push(summary);
    }
  }

  active.sort((a, b) => compareProjectSummaries(a, b, sortBy));
  idle.sort((a, b) => compareProjectSummaries(a, b, sortBy));
  settled.sort((a, b) => compareProjectSummaries(a, b, sortBy));

  return { active, idle, settled };
}

export function buildProjectCardSummaries(
  state: EchoClientState,
  threads: ReadonlyArray<SidebarThreadShell>,
  searchQuery: string,
  sortBy: SidebarSortMode = "recent",
  nowMs = Date.now(),
  t3Projects: ReadonlyArray<SidebarT3Project> = [],
): ReadonlyArray<ProjectCardSummary> {
  const { active, idle } = partitionHomeProjects(
    state,
    threads,
    searchQuery,
    sortBy,
    nowMs,
    t3Projects,
  );
  return [...active, ...idle];
}

export function filterVisibleActions(
  state: EchoClientState,
  echoProjectId: EchoProjectId | null,
  searchQuery: string,
): ReadonlyArray<Action> {
  const open = selectOpenActions(state, echoProjectId);
  const q = searchQuery.trim().toLowerCase();
  if (!q) return open;
  return open.filter((a) => {
    if (a.ask.toLowerCase().includes(q) || a.summary.toLowerCase().includes(q)) return true;
    if (a.echoProjectId) {
      const projectName = state.projects.get(a.echoProjectId)?.name.toLowerCase();
      if (projectName?.includes(q)) return true;
    }
    return false;
  });
}

export function filterSnoozedActions(
  state: EchoClientState,
  echoProjectId: EchoProjectId | null,
  searchQuery: string,
): ReadonlyArray<Action> {
  const snoozed = selectSnoozedActions(state, echoProjectId);
  const q = searchQuery.trim().toLowerCase();
  if (!q) return snoozed;
  return snoozed.filter((a) => {
    if (a.ask.toLowerCase().includes(q) || a.summary.toLowerCase().includes(q)) return true;
    if (a.echoProjectId) {
      const projectName = state.projects.get(a.echoProjectId)?.name.toLowerCase();
      if (projectName?.includes(q)) return true;
    }
    return false;
  });
}

export function filterProjectGoals(
  state: EchoClientState,
  echoProjectId: EchoProjectId,
  searchQuery = "",
): ReadonlyArray<{ readonly goal: Goal; readonly checks: ReadonlyArray<GoalCheck> }> {
  const q = searchQuery.trim().toLowerCase();
  return selectProjectGoals(state, echoProjectId)
    .filter((goal) => !q || goal.title.toLowerCase().includes(q))
    .map((goal) => ({
      goal,
      checks: selectGoalChecks(state, goal.id, false),
    }));
}

export function countOpenActionsForGoal(state: EchoClientState, goalId: GoalId): number {
  let count = 0;
  for (const action of state.actions.values()) {
    if (action.status !== "open" || !action.checkId) continue;
    const check = state.checks.get(action.checkId);
    if (check?.goalId === goalId) count += 1;
  }
  return count;
}

export function findGoalForAction(state: EchoClientState, action: Action): Goal | null {
  if (!action.checkId) return null;
  const check = state.checks.get(action.checkId);
  if (!check) return null;
  return state.goals.get(check.goalId) ?? null;
}

export function partitionSidebarThreads<T extends SidebarThreadShell>(
  state: EchoClientState,
  threads: ReadonlyArray<T>,
  t3Projects: ReadonlyArray<SidebarT3Project>,
  activeProjectId: EchoProjectId | null,
  searchQuery: string,
  sortBy: SidebarSortMode = "recent",
  nowMs = Date.now(),
): {
  readonly active: ReadonlyArray<T>;
  readonly idle: ReadonlyArray<T>;
  readonly snoozed: ReadonlyArray<T>;
  readonly settled: ReadonlyArray<T>;
} {
  const orchestratorIds = collectOrchestratorThreadIds(state);
  const memberMap = buildMemberToProjectMap(state);
  const t3ProjectByKey = new Map(t3Projects.map((p) => [`${p.environmentId}:${p.id}`, p]));
  const repoNameByKey = new Map(t3Projects.map((p) => [`${p.environmentId}:${p.id}`, p.title]));
  const q = searchQuery.trim().toLowerCase();

  // De-duplicate threads that already have an open or snoozed Action in the current scope
  const askedThreadKeys = new Set<string>();
  const scopedOpen = selectOpenActions(state, activeProjectId);
  const scopedSnoozed = selectSnoozedActions(state, activeProjectId);
  for (const action of [...scopedOpen, ...scopedSnoozed]) {
    if (activeProjectId === null && action.echoProjectId !== null) continue;
    if (action.environmentId && action.threadId) {
      askedThreadKeys.add(`${action.environmentId}:${action.threadId}`);
    }
  }

  const active: Array<T> = [];
  const idle: Array<T> = [];
  const snoozed: Array<T> = [];
  const settled: Array<T> = [];

  for (const thread of threads) {
    if (thread.deletedAt !== null) continue;
    // Filter out Echo's own Home + Project orchestrator & widget-builder threads from work thread lists (Spec 6.1)
    if (orchestratorIds.has(thread.id as ThreadId)) continue;
    const t3Project = t3ProjectByKey.get(`${thread.environmentId}:${thread.projectId}`);
    if (t3Project && isInternalEchoT3Project(t3Project)) continue;
    if (!t3Project && isInternalEchoT3Project({ title: thread.title, workspaceRoot: "" })) continue;

    const echoProjectId = resolveThreadEchoProjectId(state, thread, memberMap);
    if (activeProjectId !== null) {
      if (echoProjectId !== activeProjectId) continue;
    } else {
      // On Home, threads belonging to a project roll up into their project card's pulse squares
      if (echoProjectId !== null) continue;
    }

    const tKey = `${thread.environmentId}:${thread.id}`;
    if (askedThreadKeys.has(tKey)) continue;

    if (q) {
      const repoName = repoNameByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? "";
      const haystack = `${thread.title} ${thread.branch ?? ""} ${repoName}`.toLowerCase();
      if (!haystack.includes(q)) continue;
    }

    if (isThreadSettled(thread)) {
      settled.push(thread);
      continue;
    }
    if (isThreadSnoozed(thread, nowMs)) {
      snoozed.push(thread);
      continue;
    }

    const st = threadVisualStatus(thread);
    if (st === "working" || st === "waiting" || st === "failed") {
      active.push(thread);
    } else {
      idle.push(thread);
    }
  }

  const sortThreads = (a: T, b: T) =>
    sortBy === "created"
      ? b.createdAt.localeCompare(a.createdAt)
      : b.updatedAt.localeCompare(a.updatedAt);

  active.sort(sortThreads);
  idle.sort(sortThreads);
  snoozed.sort(sortThreads);
  settled.sort(sortThreads);

  return { active, idle, snoozed, settled };
}

export function hasRunningWake(
  state: EchoClientState,
  echoProjectId?: EchoProjectId | null,
): boolean {
  for (const wake of state.wakes.values()) {
    if (wake.status !== "delivered") continue;
    if (echoProjectId === undefined) return true;
    if (wake.echoProjectId === echoProjectId) return true;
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

const BUILTIN_WIDGET_ROUTE_TITLES: Readonly<Record<string, string>> = {
  brief: "Brief",
  by_project: "By project",
  goals: "Goals",
  in_progress: "In progress",
  landed: "Landed",
  handled_for_you: "Handled for you",
  pull_requests: "Pull requests",
  builds: "Builds & checks",
  usage_and_limits: "Usage & limits",
  where_it_works: "Where it works",
  rules: "Project rules",
};

function findBoardByScopeAndSlug(
  state: EchoClientState | undefined,
  echoProjectId: EchoProjectId | null,
  slug: string | null,
): string | null {
  if (!state) return null;
  const scopedBoards = [...state.boards.values()]
    .filter((b) => b.echoProjectId === echoProjectId)
    .sort((a, b) => a.position - b.position);
  if (slug) {
    const exact = scopedBoards.find((b) => b.slug === slug);
    if (exact) return exact.title;
  }
  return scopedBoards[0]?.title ?? null;
}

export function describeEchoRouteContext(
  pathname: string,
  state?: EchoClientState,
  t3Threads?: ReadonlyArray<Pick<SidebarThreadShell, "environmentId" | "id" | "title">>,
): EchoRouteContext {
  const actionId = extractActionIdFromPath(pathname);
  if (actionId) {
    const action = state?.actions.get(actionId) ?? null;
    return { kind: "action", label: action?.ask ?? "Viewing Action" };
  }

  const goalMatch = /^\/echo\/projects\/([^/]+)\/goals\/([^/]+)/.exec(pathname);
  if (goalMatch?.[2]) {
    const goalId = decodeURIComponent(goalMatch[2]) as GoalId;
    const goal = state?.goals.get(goalId) ?? null;
    return { kind: "goal", label: goal?.title ?? "Viewing Goal" };
  }

  const rulesMatch = /^\/echo\/projects\/([^/]+)\/rules(\/|$)/.exec(pathname);
  if (rulesMatch?.[1]) {
    const projectId = decodeURIComponent(rulesMatch[1]) as EchoProjectId;
    const project = state?.projects.get(projectId) ?? null;
    return { kind: "rules", label: project ? `${project.name} rules` : "Settings and rules" };
  }

  const projectBoardSlugMatch = /^\/echo\/projects\/([^/]+)\/boards\/([^/]+)/.exec(pathname);
  if (projectBoardSlugMatch?.[1] && projectBoardSlugMatch[2]) {
    const projectId = decodeURIComponent(projectBoardSlugMatch[1]) as EchoProjectId;
    const slug = decodeURIComponent(projectBoardSlugMatch[2]);
    const boardTitle = findBoardByScopeAndSlug(state, projectId, slug);
    return { kind: "board", label: boardTitle ?? "Viewing Board" };
  }

  const projectRootMatch = /^\/echo\/projects\/([^/]+)(\/board)?\/?$/.exec(pathname);
  if (projectRootMatch?.[1]) {
    const projectId = decodeURIComponent(projectRootMatch[1]) as EchoProjectId;
    const boardTitle = findBoardByScopeAndSlug(state, projectId, null);
    const project = state?.projects.get(projectId) ?? null;
    return {
      kind: "board",
      label: boardTitle ?? (project ? `${project.name} Board` : "Project Board"),
    };
  }

  const homeBoardSlugMatch = /^\/echo\/boards\/([^/]+)/.exec(pathname);
  if (homeBoardSlugMatch?.[1]) {
    const slug = decodeURIComponent(homeBoardSlugMatch[1]);
    const boardTitle = findBoardByScopeAndSlug(state, null, slug);
    return { kind: "board", label: boardTitle ?? "Viewing Board" };
  }

  if (pathname.startsWith("/echo/fleet")) {
    return { kind: "fleet", label: "Environments" };
  }

  if (
    pathname === "/echo/widgets" ||
    pathname === "/echo/widgets/" ||
    pathname === "/settings/widgets" ||
    pathname === "/settings/widgets/"
  ) {
    return { kind: "widget", label: "Widgets" };
  }

  const widgetMatch = /^\/(?:echo|settings)\/widgets\/([^/]+)/.exec(pathname);
  if (widgetMatch?.[1]) {
    const slug = decodeURIComponent(widgetMatch[1]);
    const widget = state
      ? [...state.widgets.values()].find((w) => w.slug === slug) ?? null
      : null;
    const builtinTitle = BUILTIN_WIDGET_ROUTE_TITLES[slug];
    return {
      kind: "widget",
      label: widget?.manifest?.title ?? builtinTitle ?? slug.replaceAll("_", " "),
    };
  }

  const threadRoute = extractThreadRouteRef(pathname);
  if (threadRoute) {
    const thread = t3Threads?.find(
      (t) => t.environmentId === threadRoute.environmentId && t.id === threadRoute.threadId,
    );
    return {
      kind: "thread",
      label: thread?.title || "Viewing Thread",
    };
  }

  const homeBoardTitle = findBoardByScopeAndSlug(state, null, null);
  return { kind: "board", label: homeBoardTitle ?? "Home Board" };
}
