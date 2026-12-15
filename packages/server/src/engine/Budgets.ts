import { epochMillis, isoAt } from "../time.ts";
import type {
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

  constructor(store: OrchestrationStore) {
    this.store = store;
  }

  getRemainingBudgets(
    spaceId: SpaceId | null,
    policy: BudgetSource,
    now = epochMillis(),
  ): RemainingBudgets {
    const { budgets } = policy;
    const orchestratorRunsRemainingThisHour =
      budgets.orchestratorRunsPerHour === null
        ? null
        : Math.max(
            0,
            budgets.orchestratorRunsPerHour -
              this.store.countWakesSince(spaceId, isoAt(now - 60 * 60 * 1000)),
          );
    const orchestratorRunsRemainingToday =
      budgets.orchestratorRunsPerDay === null
        ? null
        : Math.max(
            0,
            budgets.orchestratorRunsPerDay -
              this.store.countWakesSince(spaceId, isoAt(now - 24 * 60 * 60 * 1000)),
          );
    return {
      orchestratorRunsRemainingThisHour,
      orchestratorRunsRemainingToday,
      maxAutoFollowUpsWithoutProgress:
        "maxAutoFollowUpsWithoutProgress" in budgets
          ? budgets.maxAutoFollowUpsWithoutProgress
          : null,
      maxToolCallsPerRun: budgets.maxToolCallsPerRun,
    };
  }

  checkWakeBudget(
    spaceId: SpaceId | null,
    policy: BudgetSource,
    now = epochMillis(),
  ): WakeBudgetResult {
    const { orchestratorRunsPerDay, orchestratorRunsPerHour } = policy.budgets;
    if (orchestratorRunsPerDay !== null) {
      const oneDayAgo = isoAt(now - 24 * 60 * 60 * 1000);
      const dayCount = this.store.countWakesSince(spaceId, oneDayAgo);
      if (dayCount >= orchestratorRunsPerDay) {
        return {
          ok: false,
          limitKind: "daily",
          retryAt: this.store.wakeBudgetRetryAt(
            spaceId,
            orchestratorRunsPerDay,
            24 * 60 * 60 * 1000,
          ),
          reason: `Daily orchestrator wake budget reached (${dayCount}/${orchestratorRunsPerDay}).`,
        };
      }
    }

    if (orchestratorRunsPerHour !== null) {
      const oneHourAgo = isoAt(now - 60 * 60 * 1000);
      const hourCount = this.store.countWakesSince(spaceId, oneHourAgo);
      if (hourCount >= orchestratorRunsPerHour) {
        return {
          ok: false,
          limitKind: "hourly",
          retryAt: this.store.wakeBudgetRetryAt(spaceId, orchestratorRunsPerHour, 60 * 60 * 1000),
          reason: `Hourly orchestrator wake budget reached (${hourCount}/${orchestratorRunsPerHour}).`,
        };
      }
    }

    return { ok: true };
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
    if (managed.autoFollowUps >= cap) {
      return {
        ok: false,
        limitKind: "follow_up",
        reason: `Thread reached ${managed.autoFollowUps}/${cap} automatic follow-ups without progress.`,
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
