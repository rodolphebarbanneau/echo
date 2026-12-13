// oxlint-disable effecttsgo/global-timers -- The cron loop owns an unref'ed interval coupled to start and stop.
import * as DateTime from "effect/DateTime";
import type { SpaceId, Goal, GoalId, WakeRecord } from "@echo/contracts";
import type { FleetMirror } from "../fleet/FleetMirror.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import type { WakeDispatcher } from "./WakeDispatcher.ts";

function matchesCronField(
  field: string,
  value: number,
  min: number,
  max: number,
  normalizeSevenToZero = false,
): boolean {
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
    const snapshot = this.store.getSnapshot();
    const goals = snapshot.goals.filter(
      (g) => g.spaceId === spaceId && g.status === "active" && g.loopEnabled,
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
  evaluateScheduledGoals(now = DateTime.toDateUtc(DateTime.nowUnsafe())): number {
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
   * Immediately triggers a wake for a goal's space (used by `echo.goals.runLoopNow`).
   */
  runGoalNow(goalId: GoalId): { readonly triggered: boolean } {
    const goal = this.store.getGoal(goalId);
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
    const snapshot = this.store.getSnapshot();
    const pending = snapshot.actions.filter(
      (a) => a.spaceId === spaceId && (a.status === "open" || a.status === "snoozed"),
    );
    // Each run already has a durable follow-up tracked by WorkerInbox.
    if (wake.eventIds.some((id) => this.dispatcher.inbox.summary(spaceId, id))) return;
    if (
      this.store.database.db
        .prepare("SELECT 1 FROM worker_operation WHERE wake_id=? AND finished_at IS NULL")
        .get(wake.id)
    )
      return;
    // A decision just raised by this turn is already the next step. An unrelated
    // older Action or worker must not silence another Goal in the same Space.
    if (
      pending.some(
        (a) =>
          a.sourceRef === wake.id || (a.createdAt >= wake.createdAt && !a.checkId && !a.threadId),
      )
    )
      return;
    if (
      snapshot.effects.some(
        (e) =>
          e.wakeId === wake.id &&
          e.status === "done" &&
          (e.kind === "launch_thread" || e.kind === "send_message" || e.kind === "answer_request"),
      )
    )
      return;
    const requested = snapshot.goals.filter(
      (g) => g.spaceId === spaceId && wake.reason.includes(`Goal [${g.id}]`),
    );
    const idle = (requested.length ? requested : snapshot.goals).filter((g) => {
      if (g.spaceId !== spaceId || !g.loopEnabled || g.status !== "active" || g.loopSchedule)
        return false;
      const checks = snapshot.checks.filter((c) => c.goalId === g.id && c.status !== "removed");
      const checkIds = new Set(checks.map((c) => c.id));
      const links = snapshot.links.filter(
        (l) =>
          l.status === "linked" &&
          l.role === "works_for" &&
          checkIds.has(l.checkId) &&
          this.store.resolveThreadSpace(l.environmentId, l.threadId) === g.spaceId,
      );
      if (
        pending.some(
          (a) =>
            a.sourceRef === g.id ||
            (a.checkId && checkIds.has(a.checkId)) ||
            (a.proposal?.kind === "goal" && a.proposal.goalId === g.id) ||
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
      return (
        checks.length === 0 || checks.some((c) => c.status === "active" && !c.met && !c.heldOpen)
      );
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
      this.store.upsertAction("system:goal_loop", {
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
    const snapshot = this.store.getSnapshot();
    const active = new Set(snapshot.spaces.filter((s) => s.status === "active").map((s) => s.id));
    const bySpace = new Map<SpaceId, string[]>();

    for (const goal of goals) {
      if (!active.has(goal.spaceId)) continue;
      const unmetChecks = snapshot.checks.filter(
        (c) => c.goalId === goal.id && c.status === "active" && !c.met && !c.heldOpen,
      );
      if (unmetChecks.length === 0) continue;

      const idleChecks = unmetChecks.filter((check) => {
        const links = snapshot.links.filter(
          (l) =>
            l.checkId === check.id &&
            l.status === "linked" &&
            l.role === "works_for" &&
            this.store.resolveThreadSpace(l.environmentId, l.threadId) === goal.spaceId,
        );
        if (
          snapshot.actions.some(
            (a) =>
              a.spaceId === goal.spaceId &&
              (a.status === "open" || a.status === "snoozed") &&
              (a.checkId === check.id ||
                a.sourceRef === goal.id ||
                links.some(
                  (l) => l.environmentId === a.environmentId && l.threadId === a.threadId,
                )),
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
