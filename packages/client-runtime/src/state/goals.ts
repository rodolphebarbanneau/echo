import type {
  DerivedCheckActivity,
  EchoProjectId,
  EnvironmentId,
  Goal,
  GoalCheck,
  GoalCheckId,
  GoalId,
  ThreadId,
  ThreadLink,
} from "@echo/contracts";
import type { EchoClientState } from "../sync/changeFeed.ts";

export function selectProjectGoals(
  state: EchoClientState,
  echoProjectId: EchoProjectId,
): ReadonlyArray<Goal> {
  const out: Array<Goal> = [];
  for (const goal of state.goals.values()) {
    if (goal.echoProjectId === echoProjectId) out.push(goal);
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function selectGoalChecks(
  state: EchoClientState,
  goalId: GoalId,
  includeProposed = true,
): ReadonlyArray<GoalCheck> {
  const out: Array<GoalCheck> = [];
  for (const check of state.checks.values()) {
    if (check.goalId !== goalId || check.status === "removed") continue;
    if (!includeProposed && check.status === "proposed") continue;
    out.push(check);
  }
  return out.sort((a, b) => a.position - b.position);
}

export function selectGoalProgress(
  state: EchoClientState,
  goalId: GoalId,
): { readonly met: number; readonly total: number; readonly percent: number } {
  const active = selectGoalChecks(state, goalId, false);
  const met = active.filter((c) => c.met).length;
  const total = active.length;
  return {
    met,
    total,
    percent: total === 0 ? 0 : Math.round((met / total) * 100),
  };
}

export function selectLeadGoal(
  state: EchoClientState,
  echoProjectId: EchoProjectId,
): Goal | null {
  const goals = selectProjectGoals(state, echoProjectId);
  return (
    goals.find((g) => g.status === "active" && g.closeMode !== "standing") ??
    goals.find((g) => g.status === "active") ??
    goals[0] ??
    null
  );
}

export function selectCheckLinks(
  state: EchoClientState,
  checkId: GoalCheckId,
): ReadonlyArray<ThreadLink> {
  const out: Array<ThreadLink> = [];
  for (const link of state.links.values()) {
    if (link.checkId === checkId && link.status !== "dismissed") out.push(link);
  }
  return out;
}

export function selectLinksForThread(
  state: EchoClientState,
  environmentId: EnvironmentId,
  threadId: ThreadId,
): ReadonlyArray<{ readonly link: ThreadLink; readonly check: GoalCheck; readonly goal: Goal }> {
  const out: Array<{ readonly link: ThreadLink; readonly check: GoalCheck; readonly goal: Goal }> = [];
  for (const link of state.links.values()) {
    if (link.environmentId !== environmentId || link.threadId !== threadId) continue;
    if (link.status === "dismissed") continue;
    const check = state.checks.get(link.checkId);
    if (!check || check.status === "removed") continue;
    const goal = state.goals.get(check.goalId);
    if (!goal) continue;
    out.push({ link, check, goal });
  }
  return out;
}

export function deriveCheckActivity(
  state: EchoClientState,
  check: GoalCheck,
  threadStatuses?: ReadonlyMap<string, "working" | "waiting" | "failed" | "done" | "idle">,
): DerivedCheckActivity {
  if (check.met) return "met";
  for (const action of state.actions.values()) {
    if (action.status === "open" && action.checkId === check.id) {
      return action.kind === "failed" ? "stopped" : "waiting_you";
    }
  }
  const links = selectCheckLinks(state, check.id).filter((l) => l.status === "linked");
  let sawWorking = false;
  let sawFailed = false;
  let sawDone = false;
  for (const link of links) {
    const status = threadStatuses?.get(`${link.environmentId}:${link.threadId}`);
    if (status === "waiting") return "waiting_you";
    if (status === "working") sawWorking = true;
    if (status === "failed") sawFailed = true;
    if (status === "done") sawDone = true;
  }
  if (sawWorking) return "working";
  if (sawFailed) return "stopped";
  return sawDone ? "finished_unproven" : "open";
}
