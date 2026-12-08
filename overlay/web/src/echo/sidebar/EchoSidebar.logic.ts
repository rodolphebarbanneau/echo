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
  readonly pulseSquares: ReadonlyArray<ThreadPulseSquare>;
  readonly latestActivityAt: string;
  readonly isActive: boolean;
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
  const match = /^\/echo\/projects\/([^/]+)/.exec(pathname);
  return match?.[1] ? (decodeURIComponent(match[1]) as EchoProjectId) : null;
}

export function extractActionIdFromPath(pathname: string): ActionId | null {
  const match = /^\/echo\/actions\/([^/]+)/.exec(pathname);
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
  return ids;
}

/**
 * Filters out archived T3 projects and internal Master orchestrator workspaces
 * (`<echo-home>/orchestrators/*` or any project hosting a Home/Project/Wake orchestrator thread)
 * so repo pickers and "New thread" never expose or target internal orchestrator folders.
 */
export function filterWorkT3Projects<T extends SidebarT3Project>(
  state: EchoClientState,
  t3Projects: ReadonlyArray<T>,
  t3Threads: ReadonlyArray<Pick<SidebarThreadShell, "environmentId" | "id" | "projectId">> = [],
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

    const isMaster = masterEnvIds.size === 0 || masterEnvIds.has(project.environmentId);
    if (isMaster) {
      const root = project.workspaceRoot ?? "";
      if (
        root.includes("/orchestrators/") ||
        root.includes("\\orchestrators\\") ||
        root.endsWith("/orchestrators") ||
        root.endsWith("\\orchestrators")
      ) {
        return false;
      }
    }

    return true;
  });
}

export function formatRepoSummary(repoCount: number, activeGoalCount = 0): string {
  if (repoCount <= 0) {
    return activeGoalCount > 0
      ? `${activeGoalCount} ${activeGoalCount === 1 ? "goal" : "goals"}`
      : "No repos linked";
  }
  return repoCount === 1 ? "1 repo" : `${repoCount} repos`;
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

function maxIso(a: string, b: string | null | undefined): string {
  if (!b) return a;
  return b > a ? b : a;
}

export function buildProjectCardSummaries(
  state: EchoClientState,
  threads: ReadonlyArray<SidebarThreadShell>,
  searchQuery: string,
  sortBy: SidebarSortMode = "recent",
  nowMs = Date.now(),
  t3Projects: ReadonlyArray<SidebarT3Project> = [],
): ReadonlyArray<ProjectCardSummary> {
  const orchestratorIds = collectOrchestratorThreadIds(state);
  const memberMap = buildMemberToProjectMap(state);
  const repoNameByKey = new Map(
    t3Projects.map((p) => [`${p.environmentId}:${p.id}`, p.title.toLowerCase()]),
  );
  const q = searchQuery.trim().toLowerCase();

  // Group open, non-orchestrator, non-settled threads by EchoProjectId
  const threadsByProject = new Map<EchoProjectId, Array<SidebarThreadShell>>();
  for (const thread of threads) {
    if (thread.deletedAt !== null) continue;
    if (orchestratorIds.has(thread.id as ThreadId)) continue;
    if (isThreadSettled(thread) || isThreadSnoozed(thread, nowMs)) continue;
    const projectId = resolveThreadEchoProjectId(state, thread, memberMap);
    if (!projectId) continue;
    const bucket = threadsByProject.get(projectId);
    if (bucket) {
      bucket.push(thread);
    } else {
      threadsByProject.set(projectId, [thread]);
    }
  }

  const summaries: Array<ProjectCardSummary> = [];
  for (const project of selectActiveProjects(state)) {
    const members = selectProjectMembers(state, project.id);
    const projectGoals = selectProjectGoals(state, project.id);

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

    const askedThreadKeys = new Set<string>();
    for (const action of openActions) {
      if (action.environmentId && action.threadId) {
        askedThreadKeys.add(`${action.environmentId}:${action.threadId}`);
      }
    }

    let workingCount = 0;
    let failedCount = 0;
    let waitingCount = 0;
    let latestActivityAt = project.createdAt;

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

    summaries.push({
      project,
      openActionCount: openActions.length,
      leadGoal,
      leadGoalProgress,
      pulse,
      repoCount: members.length,
      repoSummary: formatRepoSummary(members.length, projectGoals.length),
      workingCount,
      failedCount,
      waitingCount,
      pulseSquares: squares.slice(0, 10),
      latestActivityAt,
      isActive,
    });
  }

  // Active/waiting projects always sort above calm/newly created projects within the Projects fold.
  return summaries.sort((a, b) => {
    if (a.isActive !== b.isActive) {
      return a.isActive ? -1 : 1;
    }
    if (sortBy === "created") {
      return b.project.createdAt.localeCompare(a.project.createdAt);
    }
    return b.latestActivityAt.localeCompare(a.latestActivityAt);
  });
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
    // Filter out Echo's own Home + Project orchestrator threads from work thread lists (Spec 6.1)
    if (orchestratorIds.has(thread.id as ThreadId)) continue;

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

export function countElsewhereOpenActions(
  state: EchoClientState,
  activeProjectId: EchoProjectId | null,
): number {
  if (!activeProjectId) return 0;
  const totalOpen = selectOpenActions(state, null).length;
  const inProject = selectOpenActions(state, activeProjectId).length;
  return Math.max(0, totalOpen - inProject);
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

  if (pathname === "/echo/widgets" || pathname === "/echo/widgets/") {
    return { kind: "widget", label: "Widgets" };
  }

  const widgetMatch = /^\/echo\/widgets\/([^/]+)/.exec(pathname);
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
