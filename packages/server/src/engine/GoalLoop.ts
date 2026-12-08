import type { EchoProjectId, Goal, GoalId } from "@echo/contracts";
import type { FleetMirror } from "../fleet/FleetMirror.ts";
import type { EchoStore } from "../persistence/EchoStore.ts";
import type { WakeDispatcher } from "./WakeDispatcher.ts";

function matchesCronField(field: string, value: number, min: number, max: number, normalizeSevenToZero = false): boolean {
  const parts = field.split(",");
  if (parts.length === 0) return false;

  for (const rawPart of parts) {
    const part = rawPart.trim();
    if (part.length === 0) return false;

    const [rangePart, stepPart, extra] = part.split("/");
    if (extra !== undefined || !rangePart) return false;

    let step = 1;
    if (stepPart !== undefined) {
      if (!/^\d+$/u.test(stepPart)) return false;
      step = Number(stepPart);
      if (!Number.isInteger(step) || step <= 0) return false;
    }

    if (rangePart === "*") {
      if ((value - min) % step === 0) return true;
      continue;
    }

    const dashIdx = rangePart.indexOf("-");
    if (dashIdx !== -1) {
      const startStr = rangePart.slice(0, dashIdx);
      const endStr = rangePart.slice(dashIdx + 1);
      if (!/^\d+$/u.test(startStr) || !/^\d+$/u.test(endStr)) return false;
      let start = Number(startStr);
      let end = Number(endStr);
      if (start < min || end > max || start > end) return false;
      if (normalizeSevenToZero) {
        if (value === 0 && (start === 7 || end === 7)) {
          if ((7 - start) % step === 0) return true;
        }
      }
      if (value >= start && value <= end && (value - start) % step === 0) {
        return true;
      }
      continue;
    }

    if (!/^\d+$/u.test(rangePart)) return false;
    let exact = Number(rangePart);
    if (exact < min || exact > max) return false;
    if (normalizeSevenToZero && exact === 7) exact = 0;
    if (stepPart !== undefined) {
      if (value >= exact && (value - exact) % step === 0) return true;
    } else if (value === exact) {
      return true;
    }
  }
  return false;
}

/**
 * Pure 5-field cron matcher (`minute hour dayOfMonth month dayOfWeek`).
 * Supports `*`, `*\/n`, `a-b`, `a-b/n`, and comma-separated lists.
 * Day of week accepts `0` or `7` for Sunday.
 */
export function matchesCron(expr: string, date: Date): boolean {
  const trimmed = expr.trim();
  if (trimmed.length === 0) return false;
  const fields = trimmed.split(/\s+/u);
  if (fields.length !== 5) return false;
  const [minField, hourField, domField, monthField, dowField] = fields as [
    string,
    string,
    string,
    string,
    string,
  ];

  const minute = date.getMinutes();
  const hour = date.getHours();
  const dom = date.getDate();
  const month = date.getMonth() + 1;
  const dow = date.getDay();

  return (
    matchesCronField(minField, minute, 0, 59) &&
    matchesCronField(hourField, hour, 0, 23) &&
    matchesCronField(domField, dom, 1, 31) &&
    matchesCronField(monthField, month, 1, 12) &&
    matchesCronField(dowField, dow, 0, 7, true)
  );
}

function minuteWindowKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  const h = String(date.getHours()).padStart(2, "0");
  const min = String(date.getMinutes()).padStart(2, "0");
  return `${y}-${m}-${d}T${h}:${min}`;
}

/**
 * Continuous Goal loop (Spec 5.6).
 * For active goals with `loopEnabled = true`, checks whether any unmet active check
 * has no currently running linked thread, and wakes the project orchestrator on
 * check changes, thread settles, or matching cron schedule.
 */
export class GoalLoop {
  private readonly store: EchoStore;
  private readonly mirror: FleetMirror;
  private readonly dispatcher: WakeDispatcher;
  private readonly lastFiredMinute = new Map<string, string>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(store: EchoStore, mirror: FleetMirror, dispatcher: WakeDispatcher) {
    this.store = store;
    this.mirror = mirror;
    this.dispatcher = dispatcher;
  }

  start(intervalMs = 30_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.evaluateScheduledGoals(new Date());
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

  /**
   * Periodic timer handler: ONLY evaluates goals with a non-null `loopSchedule` whose
   * cron expression matches `now` and has not already fired in the current minute window.
   * Goals with `loopSchedule === null` ("On events only") NEVER fire on the periodic timer.
   */
  evaluateScheduledGoals(now = new Date()): number {
    const snapshot = this.store.getSnapshot();
    const key = minuteWindowKey(now);
    const dueGoals: Array<Goal> = [];

    for (const goal of snapshot.goals) {
      if (goal.status !== "active" || !goal.loopEnabled) continue;
      if (goal.loopSchedule === null || goal.loopSchedule.trim().length === 0) continue;
      if (this.lastFiredMinute.get(goal.id) === key) continue;
      if (!matchesCron(goal.loopSchedule, now)) continue;
      this.lastFiredMinute.set(goal.id, key);
      dueGoals.push(goal);
    }

    return this.evaluateGoalList(dueGoals, "goal_loop_schedule");
  }

  /**
   * Immediately triggers a wake for a goal's project (used by `echo.goals.runLoopNow`).
   */
  runGoalNow(goalId: GoalId): { readonly triggered: boolean } {
    const goal = this.store.getGoal(goalId);
    if (!goal || goal.status !== "active") {
      return { triggered: false };
    }
    this.dispatcher.enqueueWake({
      echoProjectId: goal.echoProjectId,
      reason: `goal_loop_manual: run requested for goal "${goal.title}"`,
      eventIds: [],
      immediate: true,
    });
    return { triggered: true };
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
