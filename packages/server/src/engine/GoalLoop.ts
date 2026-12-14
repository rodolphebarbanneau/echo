// oxlint-disable effecttsgo/global-timers -- The cron loop owns an unref'ed interval coupled to start and stop.
import * as DateTime from "effect/DateTime";
import type { SpaceId, Goal, GoalId, WakeRecord } from "@echo/contracts";
import type { FleetMirror } from "../fleet/FleetMirror.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import type { WakeDispatcher } from "./WakeDispatcher.ts";

const CRON_BOUNDS = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
] as const;

// Validate every term even when an earlier list entry already matched. This
// keeps RPC validation and execution of persisted schedules in agreement.
function checkSchedule(expr: string, date?: Date): boolean {
  const fields = expr.trim().split(/\s+/u);
  if (fields.length !== CRON_BOUNDS.length) return false;
  const values = date && [
    date.getMinutes(),
    date.getHours(),
    date.getDate(),
    date.getMonth() + 1,
    date.getDay(),
  ];
  return CRON_BOUNDS.every(([min, max], index) => {
    const value = values?.[index];
    let matched = false;
    for (const term of fields[index]!.split(",")) {
      const match = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/u.exec(term);
      if (!match) return false;
      const [, first, last, stride] = match;
      if (first === "*" && last !== undefined) return false;
      const step = stride === undefined ? 1 : Number(stride);
      const start = first === "*" ? min : Number(first);
      const end =
        last !== undefined ? Number(last) : first === "*" || stride !== undefined ? max : start;
      if (!Number.isSafeInteger(step) || step <= 0 || start < min || end > max || start > end)
        return false;
      if (value === undefined) continue;
      const includes = (candidate: number) =>
        candidate >= start && candidate <= end && (candidate - start) % step === 0;
      // Sunday can be written as either 0 or 7, including in ranges.
      if (includes(value) || (index === 4 && value === 0 && includes(7))) matched = true;
    }
    return value === undefined || matched;
  });
}

export function isValidGoalSchedule(expr: string): boolean {
  return checkSchedule(expr);
}

export function matchesCron(expr: string, date: Date): boolean {
  return checkSchedule(expr, date);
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
 * Continuous Goal loop.
 * For active goals with `loopEnabled = true`, checks whether any unmet active check
 * has no currently running linked thread, and wakes the space orchestrator on
 * check changes, thread settles, or matching cron schedule.
 */
export class GoalLoop {
  private readonly store: OrchestrationStore;
  private readonly mirror: FleetMirror;
  private readonly dispatcher: WakeDispatcher;
  private readonly lastFiredMinute = new Map<string, string>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(store: OrchestrationStore, mirror: FleetMirror, dispatcher: WakeDispatcher) {
    this.store = store;
    this.mirror = mirror;
    this.dispatcher = dispatcher;
  }

  start(intervalMs = 30_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.evaluateScheduledGoals();
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  evaluateSpaceGoals(spaceId: SpaceId, triggerReason: string): number {
    return this.evaluateGoalList(this.store.goals.listLoopGoals(spaceId), triggerReason);
  }

  evaluateAllGoals(triggerReason: string): number {
    return this.evaluateGoalList(this.store.goals.listLoopGoals(), triggerReason);
  }

  /**
   * Periodic timer handler: ONLY evaluates goals with a non-null `loopSchedule` whose
   * cron expression matches `now` and has not already fired in the current minute window.
   * Goals with `loopSchedule === null` ("On events only") NEVER fire on the periodic timer.
   */
  evaluateScheduledGoals(now = DateTime.toDateUtc(DateTime.nowUnsafe())): number {
    const key = minuteWindowKey(now);
    const dueGoals: Array<Goal> = [];

    for (const goal of this.store.goals.listLoopGoals(undefined, true)) {
      if (goal.loopSchedule === null || goal.loopSchedule.trim().length === 0) continue;
      if (this.lastFiredMinute.get(goal.id) === key) continue;
      if (!matchesCron(goal.loopSchedule, now)) continue;
      this.lastFiredMinute.set(goal.id, key);
      dueGoals.push(goal);
    }

    return this.evaluateGoalList(dueGoals, "goal_loop_schedule");
  }

  /**
   * Immediately triggers a wake for a goal's space (used by `echo.goals.runLoopNow`).
   */
  runGoalNow(goalId: GoalId): { readonly triggered: boolean } {
    const goal = this.store.goals.getGoal(goalId);
    if (
      !goal ||
      goal.status !== "active" ||
      this.store.getSpace(goal.spaceId)?.status !== "active"
    ) {
      return { triggered: false };
    }
    this.dispatcher.enqueueWake({
      spaceId: goal.spaceId,
      reason: `goal_loop_manual: Goal [${goal.id}] run requested for goal "${goal.title}"`,
      eventIds: [],
      immediate: true,
    });
    return { triggered: true };
  }

  /** A turn that ends without starting work or asking for a decision gets one bounded retry. */
  onOrchestratorIdle(wake: WakeRecord, failed: boolean): void {
    const spaceId = wake.spaceId;
    if (!spaceId || this.store.getSpace(spaceId)?.status !== "active") return;
    // Each run already has a durable follow-up tracked by WorkerInbox.
    if (wake.eventIds.some((id) => this.dispatcher.inbox.summary(spaceId, id))) return;
    if (
      this.store.database.db
        .prepare("SELECT 1 FROM worker_operation WHERE wake_id=? AND finished_at IS NULL")
        .get(wake.id)
    )
      return;
    if (this.store.actions.hasWorkerEffect(wake.id)) return;
    const goals = this.store.goals.listGoals(spaceId);
    const requested = goals.filter((g) => wake.reason.includes(`Goal [${g.id}]`));
    const candidates = (requested.length ? requested : goals).filter(
      (g) => g.loopEnabled && g.status === "active" && !g.loopSchedule,
    );
    if (!candidates.length) return;
    const work = this.store.goals.loopWork(candidates);
    const pending = work.actions.get(spaceId) ?? [];
    // A decision raised by this turn is already the next step. An unrelated
    // older Action or worker must not silence another Goal in the same Space.
    if (
      pending.some(
        (a) =>
          a.sourceRef === wake.id || (a.createdAt >= wake.createdAt && !a.checkId && !a.threadId),
      )
    )
      return;
    const idle = candidates.filter((g) => {
      const checks = work.checks.get(g.id) ?? [];
      const checkIds = new Set(checks.map((c) => c.id));
      const links = checks.flatMap((c) => work.links.get(c.id) ?? []);
      if (
        pending.some(
          (a) =>
            a.sourceRef === g.id ||
            (a.checkId && checkIds.has(a.checkId)) ||
            a.proposedGoalId === g.id ||
            links.some((l) => l.environmentId === a.environmentId && l.threadId === a.threadId),
        )
      )
        return false;
      if (
        links.some((l) => {
          const shell = this.mirror.getThreadShell(l.environmentId, l.threadId);
          return (
            shell &&
            (shell.status === "waiting" || shell.status === "working" || shell.hasPendingWork)
          );
        })
      )
        return false;
      return checks.length === 0 || checks.some((c) => c.unmet);
    });
    for (const goal of idle) {
      if (!wake.reason.includes(`follow_through: Goal [${goal.id}]`) && !failed) {
        this.dispatcher.enqueueWake({
          spaceId,
          reason: `follow_through: Goal [${goal.id}] still needs a next step. Start a worker or ask a concrete question through an Action. Do not stop at a plan.`,
        });
        continue;
      }
      const dedupeKey = `stalled_goal:${goal.id}`;
      this.store.actions.upsertAction("system:goal_loop", {
        spaceId,
        checkId: null,
        environmentId: null,
        threadId: null,
        source: "engine",
        sourceRef: goal.id,
        dedupeKey,
        kind: "failed",
        rank: 15,
        ask: `How should Echo continue “${goal.title}”?`,
        summary: failed
          ? "The orchestrator run failed before a worker could take over."
          : "Echo could not start a worker or identify the next step. You can add context to your answer.",
        options: [
          { id: "retry", label: "Plan and start the next step" },
          { id: "pause", label: "Pause Goal" },
        ],
        steps: [],
        recommendation: null,
        evidence: [],
        effect: null,
        status: "open",
        snoozedUntil: null,
        resolvedBy: null,
        resolution: null,
        undo: null,
        resolvedAt: null,
      });
    }
  }

  private evaluateGoalList(goals: ReadonlyArray<Goal>, triggerReason: string): number {
    if (!goals.length) return 0;
    const work = this.store.goals.loopWork(goals);
    const bySpace = new Map<SpaceId, string[]>();

    for (const goal of goals) {
      const unmetChecks = work.checks.get(goal.id)?.filter((c) => c.unmet);
      if (!unmetChecks) continue;
      const pending = work.actions.get(goal.spaceId) ?? [];

      const idleChecks = unmetChecks.filter((check) => {
        const links = work.links.get(check.id) ?? [];
        if (
          pending.some(
            (a) =>
              a.checkId === check.id ||
              a.sourceRef === goal.id ||
              links.some((l) => l.environmentId === a.environmentId && l.threadId === a.threadId),
          )
        )
          return false;
        const hasWorkingThread = links.some((link) => {
          const shell = this.mirror.getThreadShell(link.environmentId, link.threadId);
          return (
            shell !== null &&
            (shell.status === "working" || shell.status === "waiting" || shell.hasPendingWork)
          );
        });
        return !hasWorkingThread;
      });

      if (idleChecks.length > 0) {
        const requests = bySpace.get(goal.spaceId) ?? [];
        requests.push(`Goal [${goal.id}] "${goal.title.slice(0, 45)}" (${idleChecks.length} idle)`);
        bySpace.set(goal.spaceId, requests);
      }
    }

    let wakes = 0;
    for (const [spaceId, requests] of bySpace) {
      // The wake dispatcher coalesces up to ten requests. Keep each reason under
      // its 300 character cap so every Goal ID survives even a compact wake.
      for (let i = 0; i < requests.length; i += 2) {
        const reason = triggerReason.slice(0, 60) + ": " + requests.slice(i, i + 2).join(", ");
        if (this.dispatcher.hasReason(spaceId, reason)) continue;
        this.dispatcher.enqueueWake({ spaceId, reason });
        wakes++;
      }
    }
    return wakes;
  }
}
