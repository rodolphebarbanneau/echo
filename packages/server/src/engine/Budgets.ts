import { epochMillis, isoAt } from "../time.ts";
import type { SpaceId, EnvironmentId, SpacePolicy, ThreadId } from "@echo/contracts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";

export interface BudgetCheckResult {
  readonly ok: boolean;
  readonly reason?: string;
  readonly limitKind?: "hourly" | "daily" | "follow_up" | "tool_calls";
}

export interface RemainingBudgets {
  readonly orchestratorRunsRemainingThisHour: number;
  readonly orchestratorRunsRemainingToday: number;
  readonly maxAutoFollowUpsWithoutProgress: number;
  readonly maxToolCallsPerRun: number;
}

/**
 * Per-space circuit breakers & budgets (Spec 5.7, 9.2).
 * Defaults: 12 orchestrator wakes/hour, 150/day, 3 auto-follow-ups without progress, 40 tool calls/wake.
 */
export class Budgets {
  private readonly store: OrchestrationStore;

  constructor(store: OrchestrationStore) {
    this.store = store;
  }

  getRemainingBudgets(
    spaceId: SpaceId,
    policy: SpacePolicy,
    now = epochMillis(),
  ): RemainingBudgets {
    const oneHourAgo = isoAt(now - 60 * 60 * 1000);
    const oneDayAgo = isoAt(now - 24 * 60 * 60 * 1000);
    const hourCount = this.store.countWakesSince(spaceId, oneHourAgo);
    const dayCount = this.store.countWakesSince(spaceId, oneDayAgo);
    return {
      orchestratorRunsRemainingThisHour: Math.max(
        0,
        policy.budgets.orchestratorRunsPerHour - hourCount,
      ),
      orchestratorRunsRemainingToday: Math.max(0, policy.budgets.orchestratorRunsPerDay - dayCount),
      maxAutoFollowUpsWithoutProgress: policy.budgets.maxAutoFollowUpsWithoutProgress,
      maxToolCallsPerRun: policy.budgets.maxToolCallsPerRun,
    };
  }

  checkWakeBudget(
    spaceId: SpaceId | null,
    policy: Pick<SpacePolicy, "budgets">,
    now = epochMillis(),
  ): BudgetCheckResult {
    const oneDayAgo = isoAt(now - 24 * 60 * 60 * 1000);
    const dayCount = this.store.countWakesSince(spaceId, oneDayAgo);
    if (dayCount >= policy.budgets.orchestratorRunsPerDay) {
      return {
        ok: false,
        limitKind: "daily",
        reason: `Daily orchestrator wake budget reached (${dayCount}/${policy.budgets.orchestratorRunsPerDay}).`,
      };
    }

    const oneHourAgo = isoAt(now - 60 * 60 * 1000);
    const hourCount = this.store.countWakesSince(spaceId, oneHourAgo);
    if (hourCount >= policy.budgets.orchestratorRunsPerHour) {
      return {
        ok: false,
        limitKind: "hourly",
        reason: `Hourly orchestrator wake budget reached (${hourCount}/${policy.budgets.orchestratorRunsPerHour}).`,
      };
    }

    return { ok: true };
  }

  checkFollowUpBudget(
    environmentId: EnvironmentId,
    threadId: ThreadId,
    policy: SpacePolicy,
  ): BudgetCheckResult {
    const managed = this.store.getManagedThread(environmentId, threadId);
    if (!managed) return { ok: true };
    if (managed.autoFollowUps >= policy.budgets.maxAutoFollowUpsWithoutProgress) {
      return {
        ok: false,
        limitKind: "follow_up",
        reason: `Thread reached ${managed.autoFollowUps}/${policy.budgets.maxAutoFollowUpsWithoutProgress} automatic follow-ups without progress.`,
      };
    }
    return { ok: true };
  }

  checkToolCallBudget(
    toolCallsUsed: number,
    policy: Pick<SpacePolicy, "budgets">,
  ): BudgetCheckResult {
    if (toolCallsUsed >= policy.budgets.maxToolCallsPerRun) {
      return {
        ok: false,
        limitKind: "tool_calls",
        reason: `Wake tool call cap reached (${toolCallsUsed}/${policy.budgets.maxToolCallsPerRun}).`,
      };
    }
    return { ok: true };
  }
}
