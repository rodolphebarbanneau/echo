import type { EchoProjectId, Goal } from "@echo/contracts";
import type { FleetMirror } from "../fleet/FleetMirror.ts";
import type { EchoStore } from "../persistence/EchoStore.ts";
import type { WakeDispatcher } from "./WakeDispatcher.ts";

/**
 * Continuous Goal loop (Spec 5.6).
 * For active goals with `loopEnabled = true`, checks whether any unmet active check
 * has no currently running linked thread, and wakes the project orchestrator on
 * check changes, thread settles, or periodic schedule.
 */
export class GoalLoop {
  private readonly store: EchoStore;
  private readonly mirror: FleetMirror;
  private readonly dispatcher: WakeDispatcher;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(store: EchoStore, mirror: FleetMirror, dispatcher: WakeDispatcher) {
    this.store = store;
    this.mirror = mirror;
    this.dispatcher = dispatcher;
  }

  start(intervalMs = 5 * 60 * 1000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.evaluateAllGoals("goal_loop_schedule");
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  evaluateProjectGoals(echoProjectId: EchoProjectId, triggerReason: string): number {
    const snapshot = this.store.getSnapshot();
    const goals = snapshot.goals.filter(
      (g) => g.echoProjectId === echoProjectId && g.status === "active" && g.loopEnabled,
    );
    return this.evaluateGoalList(goals, triggerReason);
  }

  evaluateAllGoals(triggerReason: string): number {
    const snapshot = this.store.getSnapshot();
    const goals = snapshot.goals.filter((g) => g.status === "active" && g.loopEnabled);
    return this.evaluateGoalList(goals, triggerReason);
  }

  private evaluateGoalList(goals: ReadonlyArray<Goal>, triggerReason: string): number {
    const snapshot = this.store.getSnapshot();
    let wakesTriggered = 0;

    for (const goal of goals) {
      const unmetChecks = snapshot.checks.filter(
        (c) => c.goalId === goal.id && c.status === "active" && !c.met && !c.heldOpen,
      );
      if (unmetChecks.length === 0) continue;

      const idleChecks = unmetChecks.filter((check) => {
        const links = snapshot.links.filter(
          (l) => l.checkId === check.id && l.status === "linked",
        );
        const hasWorkingThread = links.some((link) => {
          const shell = this.mirror.getThreadShell(link.environmentId, link.threadId);
          return shell !== null && (shell.status === "working" || shell.status === "waiting");
        });
        return !hasWorkingThread;
      });

      if (idleChecks.length > 0) {
        this.dispatcher.enqueueWake({
          echoProjectId: goal.echoProjectId,
          reason: `${triggerReason}: goal "${goal.title}" has ${idleChecks.length} unmet check(s) with no active worker`,
          eventIds: [],
        });
        wakesTriggered += 1;
      }
    }

    return wakesTriggered;
  }
}
