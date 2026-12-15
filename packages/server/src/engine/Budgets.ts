import { epochMillis, isoAt } from "../time.ts";
import type {
  OrchestratorWork,
  SpaceId,
  EnvironmentId,
  RootBudgets,
  SpaceBudgets,
  SpacePolicy,
  ThreadId,
} from "@echo/contracts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";

export interface BudgetCheckResult {
  readonly ok: boolean;
  readonly reason?: string;
  readonly limitKind?: "hourly" | "daily" | "follow_up" | "tool_calls";
}

export interface RemainingBudgets {
  readonly orchestratorRunsRemainingThisHour: number | null;
  readonly orchestratorRunsRemainingToday: number | null;
  readonly maxAutoFollowUpsWithoutProgress: number | null;
  readonly maxToolCallsPerRun: number | null;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
type WakeUsage = NonNullable<OrchestratorWork["wakeUsage"]>;
type BudgetSource = { readonly budgets: SpaceBudgets | RootBudgets };

type WakeBudgetResult =
  | { readonly ok: true; readonly reason?: never }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly retryAt: number;
      readonly limitKind: "hourly" | "daily";
    };

/**
 * Per-space and Root opt-in circuit breakers & budgets.
 * All configurable limits default to off (`null`) unless explicitly opted in.
 */
export class Budgets {
  private readonly store: OrchestrationStore;
  private readonly pendingFollowUps = new Map<string, number>();

  constructor(store: OrchestrationStore) {
    this.store = store;
  }

  private wakeCounts(spaceId: SpaceId | null, now: number, limits?: BudgetSource["budgets"]) {
    return {
      hourCount:
        limits?.orchestratorRunsPerHour === null
          ? 0
          : this.store.countWakesSince(spaceId, isoAt(now - HOUR_MS)),
      dayCount:
        limits?.orchestratorRunsPerDay === null
          ? 0
          : this.store.countWakesSince(spaceId, isoAt(now - DAY_MS)),
    };
  }

  getRemainingBudgets(
    spaceId: SpaceId | null,
    policy: BudgetSource,
    now = epochMillis(),
  ): RemainingBudgets {
    return this.remaining(policy.budgets, this.wakeCounts(spaceId, now, policy.budgets));
  }

  private remaining(
    budgets: BudgetSource["budgets"],
    counts: Pick<WakeUsage, "hourCount" | "dayCount">,
  ): RemainingBudgets {
    return {
      orchestratorRunsRemainingThisHour:
        budgets.orchestratorRunsPerHour === null
          ? null
          : Math.max(0, budgets.orchestratorRunsPerHour - counts.hourCount),
      orchestratorRunsRemainingToday:
        budgets.orchestratorRunsPerDay === null
          ? null
          : Math.max(0, budgets.orchestratorRunsPerDay - counts.dayCount),
      maxAutoFollowUpsWithoutProgress:
        "maxAutoFollowUpsWithoutProgress" in budgets
          ? budgets.maxAutoFollowUpsWithoutProgress
          : null,
      maxToolCallsPerRun: budgets.maxToolCallsPerRun,
    };
  }

  // Details include actual activity even with both limits off. Dispatch and MCP
  // skip counting disabled windows, including all default-policy Spaces.
  workSummary(spaceId: SpaceId | null, policy: BudgetSource, now = epochMillis()) {
    const counts = this.wakeCounts(spaceId, now);
    const wakeUsage: WakeUsage = {
      ...counts,
      hourLimit: policy.budgets.orchestratorRunsPerHour,
      dayLimit: policy.budgets.orchestratorRunsPerDay,
      nextSlot: this.nextSlot(spaceId, policy.budgets, counts),
    };
    return { budget: this.remaining(policy.budgets, counts), wakeUsage };
  }

  private nextSlot(
    spaceId: SpaceId | null,
    limits: BudgetSource["budgets"],
    counts: Pick<WakeUsage, "hourCount" | "dayCount">,
  ): WakeUsage["nextSlot"] {
    const { orchestratorRunsPerDay: day, orchestratorRunsPerHour: hour } = limits;
    const daily =
      day !== null && counts.dayCount >= day
        ? this.store.wakeBudgetRetryAt(spaceId, day, DAY_MS)
        : null;
    const hourly =
      hour !== null && counts.hourCount >= hour
        ? this.store.wakeBudgetRetryAt(spaceId, hour, HOUR_MS)
        : null;
    // A wake needs room in BOTH rolling windows.
    if (hourly !== null && (daily === null || hourly > daily))
      return { limitKind: "hourly", retryAt: hourly };
    return daily === null ? null : { limitKind: "daily", retryAt: daily };
  }

  checkWakeBudget(
    spaceId: SpaceId | null,
    policy: BudgetSource,
    now = epochMillis(),
  ): WakeBudgetResult {
    const counts = this.wakeCounts(spaceId, now, policy.budgets);
    const slot = this.nextSlot(spaceId, policy.budgets, counts);
    if (!slot) return { ok: true };
    const reason =
      slot.limitKind === "daily"
        ? `Daily wake limit reached (${counts.dayCount}/${policy.budgets.orchestratorRunsPerDay}).`
        : `Hourly wake limit reached (${counts.hourCount}/${policy.budgets.orchestratorRunsPerHour}).`;
    return { ok: false, ...slot, reason };
  }

  // The committed counter advances only after native acceptance. Reserve a
  // slot across that await so parallel calls cannot both spend the last one.
  private followUpKey(environmentId: EnvironmentId, threadId: ThreadId) {
    const owner = this.store.getThreadAssignment(environmentId, threadId);
    return JSON.stringify([environmentId, threadId, owner?.revision]);
  }

  reserveFollowUp(environmentId: EnvironmentId, threadId: ThreadId) {
    const key = this.followUpKey(environmentId, threadId);
    this.pendingFollowUps.set(key, (this.pendingFollowUps.get(key) ?? 0) + 1);
    return () => {
      const count = this.pendingFollowUps.get(key) ?? 0;
      if (count <= 1) this.pendingFollowUps.delete(key);
      else this.pendingFollowUps.set(key, count - 1);
    };
  }

  checkFollowUpBudget(
    environmentId: EnvironmentId,
    threadId: ThreadId,
    policy: Pick<SpacePolicy, "budgets">,
  ): BudgetCheckResult {
    const cap = policy.budgets.maxAutoFollowUpsWithoutProgress;
    if (cap === null) return { ok: true };
    const managed = this.store.getManagedThread(environmentId, threadId);
    if (!managed) return { ok: true };
    const pending = this.pendingFollowUps.get(this.followUpKey(environmentId, threadId)) ?? 0;
    const used = managed.autoFollowUps + pending;
    if (used >= cap) {
      return {
        ok: false,
        limitKind: "follow_up",
        reason: `Thread reached ${used}/${cap} automatic follow-ups without progress.`,
      };
    }
    return { ok: true };
  }

  checkToolCallBudget(toolCallsUsed: number, policy: BudgetSource): BudgetCheckResult {
    const cap = policy.budgets.maxToolCallsPerRun;
    if (cap === null) return { ok: true };
    if (toolCallsUsed >= cap) {
      return {
        ok: false,
        limitKind: "tool_calls",
        reason: `Wake tool call cap reached (${toolCallsUsed}/${cap}).`,
      };
    }
    return { ok: true };
  }
}
