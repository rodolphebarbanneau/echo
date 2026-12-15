import { selectActiveSpaces } from "@echo/client/state/spaces";
import { managedThreadKey, type EchoClientState } from "@echo/client/sync";
import {
  workerThreadTitle,
  type Goal,
  type GoalId,
  type Space,
  type SpaceId,
} from "@echo/contracts";
import {
  indexSpaces,
  internalThreadPredicate,
  resolveThreadSpaceId,
  isThreadSettled,
  isThreadSnoozed,
  threadVisualStatus,
  type SidebarT3Project,
  type SidebarThreadShell,
  type ThreadVisualStatus,
} from "./scope";
import { projectKey } from "./internalProjects";

export interface Progress {
  met: number;
  total: number;
  pending: number;
}

export interface SpaceSummary extends Progress {
  space: Space;
  projects: string[];
  goals: number;
  openGoals: number;
  leadGoal: string | null;
  working: number;
  activity: Record<ThreadVisualStatus | "ask" | "landed", number>;
  latest: string;
}

export function summarizeSidebar(
  state: EchoClientState,
  threads: readonly SidebarThreadShell[],
  projects: readonly SidebarT3Project[],
  nowMs = Date.now(),
) {
  const rootSummary = { space: null, goals: 0, working: 0 };
  const summaries = new Map<SpaceId, SpaceSummary>();
  const progress = new Map<GoalId, Progress>();
  const lead = new Map<SpaceId, Goal>();
  const goalsBySpace = new Map<SpaceId, Goal[]>();
  const projectNames = new Map(projects.map((p) => [projectKey(p.environmentId, p.id), p.title]));
  for (const space of selectActiveSpaces(state)) {
    summaries.set(space.id, {
      space,
      projects: [],
      goals: 0,
      openGoals: 0,
      leadGoal: null,
      working: 0,
      activity: { working: 0, failed: 0, waiting: 0, idle: 0, ask: 0, landed: 0 },
      latest: space.updatedAt,
      pending: 0,
      met: 0,
      total: 0,
    });
  }
  for (const { spaceId, project } of state.members) {
    summaries
      .get(spaceId)
      ?.projects.push(
        projectNames.get(projectKey(project.environmentId, project.projectId)) ?? project.projectId,
      );
  }
  for (const goal of state.goals.values()) {
    progress.set(goal.id, { pending: 0, met: 0, total: 0 });
    const goals = goalsBySpace.get(goal.spaceId) ?? [];
    goals.push(goal);
    goalsBySpace.set(goal.spaceId, goals);
    const summary = summaries.get(goal.spaceId);
    if (summary && goal.status !== "achieved") summary.openGoals++;
    if (goal.status !== "active") continue;
    if (summary) {
      summary.goals++;
      rootSummary.goals++;
    }
    const current = lead.get(goal.spaceId);
    if (
      !current ||
      (current.closeMode === "standing" && goal.closeMode !== "standing") ||
      ((current.closeMode === "standing") === (goal.closeMode === "standing") &&
        goal.createdAt < current.createdAt)
    ) {
      lead.set(goal.spaceId, goal);
    }
  }
  for (const goals of goalsBySpace.values())
    goals.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const check of state.checks.values()) {
    const counts = progress.get(check.goalId);
    if (!counts || check.status !== "active") continue;
    counts.total++;
    if (check.met) counts.met++;
  }
  for (const [id, goal] of lead) {
    const summary = summaries.get(id);
    const counts = progress.get(goal.id);
    if (!summary || !counts || goal.closeMode === "standing") continue;
    summary.leadGoal = goal.title;
    summary.met = counts.met;
    summary.total = counts.total;
  }
  const waitingForInput = new Map<string, Set<SpaceId>>();
  for (const action of state.actions.values()) {
    if (action.status !== "open") continue;
    const summary = action.spaceId ? summaries.get(action.spaceId) : undefined;
    if (summary) {
      summary.pending++;
      if (action.spaceId && action.environmentId && action.threadId) {
        const key = managedThreadKey(action.environmentId, action.threadId);
        const spaces = waitingForInput.get(key) ?? new Set<SpaceId>();
        spaces.add(action.spaceId);
        waitingForInput.set(key, spaces);
      }
      if (summary.latest < action.createdAt) summary.latest = action.createdAt;
    }
    const check = action.checkId && state.checks.get(action.checkId);
    const counts = check && progress.get(check.goalId);
    if (counts) counts.pending++;
  }
  const assignment = indexSpaces(state);
  const today = new Date(nowMs);
  today.setHours(0, 0, 0, 0);
  for (const effect of state.effects.values()) {
    if (effect.kind !== "merge_pr" || effect.status !== "done") continue;
    const finished = effect.finishedAt ?? effect.createdAt;
    const time = Date.parse(finished);
    if (!(time >= today.getTime() && time <= nowMs)) continue;
    const origin =
      (effect.actionId ? state.actions.get(effect.actionId) : null) ??
      (effect.wakeId ? state.wakes.get(effect.wakeId) : null);
    const linked =
      "projectId" in effect.payload
        ? assignment.get(projectKey(effect.payload.environmentId, effect.payload.projectId))
        : undefined;
    const scopes = origin ? (origin.spaceId ? [origin.spaceId] : []) : linked;
    for (const id of scopes ?? []) {
      const summary = summaries.get(id);
      if (!summary) continue;
      summary.activity.landed++;
      if (summary.latest < finished) summary.latest = finished;
    }
  }
  const threadTitles = new Map<string, string>();
  const threadProjects = new Map<string, string>();
  const hidden = internalThreadPredicate(state);
  for (const thread of threads) {
    if (thread.deletedAt !== null || thread.archivedAt !== null || hidden(thread)) continue;
    const key = managedThreadKey(thread.environmentId, thread.id);
    if (threadTitles.has(key)) continue;
    threadTitles.set(key, workerThreadTitle(thread.title, thread.id) ?? "Untitled thread");
    const project = projectNames.get(projectKey(thread.environmentId, thread.projectId));
    if (project) threadProjects.set(key, project);
    const owner = resolveThreadSpaceId(state, thread);
    const summary = owner && summaries.get(owner);
    if (summary && summary.latest < thread.updatedAt) summary.latest = thread.updatedAt;
    if (isThreadSettled(thread) || isThreadSnoozed(thread, nowMs)) continue;
    const status = threadVisualStatus(thread);
    // Root also covers work that has not been assigned to a Space.
    if (status === "working") rootSummary.working++;
    if (!summary || !owner) continue;
    if (status === "working") summary.working++;
    summary.activity[waitingForInput.get(key)?.has(owner) ? "ask" : status]++;
  }
  return {
    rootSummary,
    summaries: [...summaries.values()],
    progress,
    threadTitles,
    threadProjects,
    goalsBySpace,
  };
}
