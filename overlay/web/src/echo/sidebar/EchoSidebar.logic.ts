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
  readonly kind: "action" | "goal" | "board" | "rules" | "fleet" | "widget";
  readonly label: string;
}

export function extractEchoProjectIdFromPath(pathname: string): EchoProjectId | null {
  const match = /^\/echo\/projects\/([^/]+)/.exec(pathname);
  return match?.[1] ? (decodeURIComponent(match[1]) as EchoProjectId) : null;
}

export function collectOrchestratorThreadIds(state: EchoClientState): ReadonlySet<ThreadId> {
  const ids = new Set<ThreadId>();
  for (const project of state.projects.values()) {
    if (project.orchestratorThreadId) {
      ids.add(project.orchestratorThreadId);
    }
  }
  return ids;
}

export function formatRepoSummary(repoCount: number): string {
  if (repoCount <= 0) return "Echo project";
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
  if (status === "failed" || thread.latestRun?.status === "failed" || Boolean(thread.runtime?.lastError)) {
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
): ReadonlyArray<ProjectCardSummary> {
  const orchestratorIds = collectOrchestratorThreadIds(state);
  const memberMap = buildMemberToProjectMap(state);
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
    if (q && !project.name.toLowerCase().includes(q)) continue;

    const members = selectProjectMembers(state, project.id);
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
      repoSummary: formatRepoSummary(members.length),
      workingCount,
      failedCount,
      waitingCount,
      pulseSquares: squares.slice(0, 10),
      latestActivityAt,
      isActive,
    });
  }

  return summaries.sort((a, b) => {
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
  return snoozed.filter(
    (a) => a.ask.toLowerCase().includes(q) || a.summary.toLowerCase().includes(q),
  );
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
  const settled: Array<T> = [];

  for (const thread of threads) {
    if (thread.deletedAt !== null) continue;
    // Filter out Echo's own orchestrator threads from work thread lists (Spec 6.1)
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
  settled.sort(sortThreads);

  return { active, idle, settled };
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

export function describeEchoRouteContext(pathname: string): EchoRouteContext {
  if (pathname.startsWith("/echo/actions/")) {
    return { kind: "action", label: "Viewing Action" };
  }
  if (/^\/echo\/projects\/[^/]+\/goals\//.test(pathname)) {
    return { kind: "goal", label: "Viewing Goal" };
  }
  if (/^\/echo\/projects\/[^/]+\/rules(\/|$)/.test(pathname)) {
    return { kind: "rules", label: "Viewing Rules" };
  }
  if (pathname.startsWith("/echo/fleet")) {
    return { kind: "fleet", label: "Viewing Fleet" };
  }
  if (pathname.startsWith("/echo/widgets/")) {
    return { kind: "widget", label: "Viewing Widget" };
  }
  return { kind: "board", label: "Viewing Board" };
}
