// oxlint-disable effecttsgo/global-timers -- The cron loop owns an unref'ed interval coupled to start and stop.
import * as DateTime from "effect/DateTime";
import {
  stalledGoalCopy,
  type SpaceId,
  type Goal,
  type GoalId,
  type WakeRecord,
} from "@echo/contracts";
import type { FleetMirror } from "../fleet/FleetMirror.ts";
import { cutUtf16Safe } from "../mcp/mcpResponseBudget.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { resolveServerActionLocale } from "./conversationLocale.ts";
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

/** Keeps one stable Goal ID ahead of a sanitized title so quotes, brackets,
 * semicolons or long titles cannot redirect attribution or truncate Goal IDs. */
function formatGoalWakeTarget(goal: Pick<Goal, "id" | "title">, idleCount?: number): string {
  const sanitized = cutUtf16Safe(
    goal.title
      .replace(/[\r\n\t]+/gu, " ")
      .replaceAll('"', "'")
      .replaceAll("[", "(")
      .replaceAll("]", ")")
      .replaceAll(";", ",")
      .replace(/\s+/gu, " ")
      .trim(),
    45,
  ).trim();
  const titlePart = sanitized ? ` "${sanitized}"` : "";
  const idlePart = idleCount === undefined ? "" : ` (${idleCount} idle)`;
  return `Goal [${goal.id}]${titlePart}${idlePart}`;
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
  private readonly deferredSpaces = new Map<SpaceId, string>();
  private deferredAllTrigger: string | null = null;
  private recoverAfterRestart: boolean;
  private readonly deferredIdleWakes = new Map<
    WakeRecord["id"],
    { readonly wake: WakeRecord; readonly failed: boolean }
  >();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(store: OrchestrationStore, mirror: FleetMirror, dispatcher: WakeDispatcher) {
    this.store = store;
    this.mirror = mirror;
    this.dispatcher = dispatcher;
    this.recoverAfterRestart = !!store.automationPause;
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
    if (this.store.automationPause) {
      if (!this.deferredSpaces.has(spaceId)) this.deferredSpaces.set(spaceId, triggerReason);
      return 0;
    }
    return this.evaluateGoalList(this.store.goals.listLoopGoals(spaceId), triggerReason);
  }

  evaluateAllGoals(triggerReason: string): number {
    if (this.store.automationPause) {
      this.deferredAllTrigger ??= triggerReason;
      return 0;
    }
    return this.evaluateGoalList(this.store.goals.listLoopGoals(), triggerReason);
  }

  /**
   * Replays event-driven triggers deferred while paused and recovers any idle
   * event-only Goals (which never fire on the periodic cron timer).
   */
  resume(): number {
    if (this.store.automationPause) return 0;
    const recovering = this.recoverAfterRestart;
    this.recoverAfterRestart = false;
    const idleWakes = [...this.deferredIdleWakes.values()];
    this.deferredIdleWakes.clear();
    const allTrigger = this.deferredAllTrigger;
    this.deferredAllTrigger = null;
    const spaces = [...this.deferredSpaces.entries()];
    this.deferredSpaces.clear();

    let wakes = 0;
    const handledGoals = new Set<GoalId>();
    for (const { wake, failed } of idleWakes) {
      const result = this.handleOrchestratorIdle(wake, failed);
      wakes += result.wakes;
      for (const goalId of result.handledGoals) handledGoals.add(goalId);
    }

    if (allTrigger !== null) {
      const goals = this.store.goals.listLoopGoals().filter((g) => !handledGoals.has(g.id));
      wakes += this.evaluateGoalList(goals, allTrigger);
      return wakes;
    }

    const evaluatedSpaces = new Set<SpaceId>();
    for (const [spaceId, reason] of spaces) {
      evaluatedSpaces.add(spaceId);
      const goals = this.store.goals.listLoopGoals(spaceId).filter((g) => !handledGoals.has(g.id));
      wakes += this.evaluateGoalList(goals, reason);
    }

    // Only a restart can lose the in-memory triggers. An ordinary pause is
    // not a request to restart every idle Goal in the workspace.
    if (!recovering) return wakes;
    // restorePending already rebound delivered native turns. Until such a
    // turn starts a worker its checks look idle, but it still owns this Goal.
    const eventOnly = this.store.goals
      .listLoopGoals()
      .filter(
        (g) =>
          g.loopSchedule === null &&
          !evaluatedSpaces.has(g.spaceId) &&
          !handledGoals.has(g.id) &&
          !this.dispatcher.getActiveWake(g.spaceId)?.reason.includes(`Goal [${g.id}]`),
      );
    wakes += this.evaluateGoalList(eventOnly, "goal_loop_resume");
    return wakes;
  }

  /**
   * Periodic timer handler: ONLY evaluates goals with a non-null `loopSchedule` whose
   * cron expression matches `now` and has not already fired in the current minute window.
   * Goals with `loopSchedule === null` ("On events only") NEVER fire on the periodic timer.
   */
  evaluateScheduledGoals(now = DateTime.toDateUtc(DateTime.nowUnsafe())): number {
    if (this.store.automationPause) return 0;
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
      this.store.automationPause ||
      !goal?.loopEnabled ||
      goal.status !== "active" ||
      this.store.getSpace(goal.spaceId)?.status !== "active"
    ) {
      return { triggered: false };
    }
    this.dispatcher.enqueueWake({
      spaceId: goal.spaceId,
      reason: `goal_loop_manual: ${formatGoalWakeTarget(goal)}`,
      eventIds: [],
      immediate: true,
    });
    return { triggered: true };
  }

  /** A turn that ends without starting work or asking for a decision gets one bounded retry. */
  onOrchestratorIdle(wake: WakeRecord, failed: boolean): void {
    const spaceId = wake.spaceId;
    if (!spaceId) return;
    if (this.store.automationPause) {
      this.deferredIdleWakes.set(wake.id, { wake, failed });
      return;
    }
    this.handleOrchestratorIdle(wake, failed);
  }

  private handleOrchestratorIdle(
    wake: WakeRecord,
    failed: boolean,
  ): { readonly handledGoals: ReadonlyArray<GoalId>; readonly wakes: number } {
    const empty = { handledGoals: [] as ReadonlyArray<GoalId>, wakes: 0 };
    if (this.store.automationPause) return empty;
    const spaceId = wake.spaceId;
    if (!spaceId || this.store.getSpace(spaceId)?.status !== "active") return empty;
    // Each run already has a durable follow-up tracked by WorkerInbox.
    if (wake.eventIds.some((id) => this.dispatcher.inbox.summary(spaceId, id))) return empty;
    if (
      this.store.database.db
        .prepare("SELECT 1 FROM worker_operation WHERE wake_id=? AND finished_at IS NULL")
        .get(wake.id)
    )
      return empty;
    if (this.store.actions.hasWorkerEffect(wake.id)) return empty;
    const goals = this.store.goals.listGoals(spaceId);
    const requested = goals.filter(
      (g) =>
        wake.reason.includes(`Goal [${g.id}]`) && !this.dispatcher.hasQueuedGoal(spaceId, g.id),
    );
    // An answer, handoff or delivery update can be unrelated to every Goal.
    // Never treat one such turn as a failed attempt on all active Goals.
    const candidates = requested.filter(
      (g) => g.loopEnabled && g.status === "active" && !g.loopSchedule,
    );
    if (!candidates.length) return empty;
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
      return empty;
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
    const handledGoals: Array<GoalId> = [];
    let wakes = 0;
    for (const goal of idle) {
      handledGoals.push(goal.id);
      if (!wake.reason.includes(`follow_through: Goal [${goal.id}]`) && !failed) {
        this.dispatcher.enqueueWake({
          spaceId,
          reason: `follow_through: Goal [${goal.id}] still needs a next step. Start a worker or ask a concrete question through an Action. Do not stop at a plan.`,
        });
        wakes++;
        continue;
      }
      const dedupeKey = `stalled_goal:${goal.id}`;
      const locale = resolveServerActionLocale(this.store, {
        spaceId,
        primaryTexts: [goal.title],
        secondaryTexts: this.store.goals.listChecksForGoal(goal.id).map((c) => c.text),
      });
      const copy = stalledGoalCopy(goal.title, failed, locale);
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
        ask: copy.ask,
        summary: copy.summary,
        options: copy.options,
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
    return { handledGoals, wakes };
  }

  private evaluateGoalList(goals: ReadonlyArray<Goal>, triggerReason: string): number {
    if (this.store.automationPause) return 0;
    if (!goals.length) return 0;
    const work = this.store.goals.loopWork(goals);
    const bySpace = new Map<SpaceId, string[]>();

    for (const goal of goals) {
      if (this.dispatcher.hasQueuedGoal(goal.spaceId, goal.id)) continue;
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
        requests.push(formatGoalWakeTarget(goal, idleChecks.length));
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
