import type { EchoProjectId, EnvironmentId, ProjectPolicy, ThreadId } from "@echo/contracts";
import type { EchoStore } from "../persistence/EchoStore.ts";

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
 * Per-project circuit breakers & budgets (Spec 5.7, 9.2).
 * Defaults: 12 orchestrator wakes/hour, 150/day, 3 auto-follow-ups without progress, 40 tool calls/wake.
 */
export class Budgets {
  private readonly store: EchoStore;

  constructor(store: EchoStore) {
    this.store = store;
  }

  getRemainingBudgets(
    echoProjectId: EchoProjectId,
    policy: ProjectPolicy,
    now = Date.now(),
  ): RemainingBudgets {
    const oneHourAgo = new Date(now - 60 * 60 * 1000).toISOString();
    const oneDayAgo = new Date(now - 24 * 60 * 60 * 1000).toISOString();
    const hourCount = this.store.countWakesSince(echoProjectId, oneHourAgo);
    const dayCount = this.store.countWakesSince(echoProjectId, oneDayAgo);
    return {
      orchestratorRunsRemainingThisHour: Math.max(
        0,
        policy.budgets.orchestratorRunsPerHour - hourCount,
      ),
      orchestratorRunsRemainingToday: Math.max(
        0,
        policy.budgets.orchestratorRunsPerDay - dayCount,
      ),
      maxAutoFollowUpsWithoutProgress: policy.budgets.maxAutoFollowUpsWithoutProgress,
      maxToolCallsPerRun: policy.budgets.maxToolCallsPerRun,
    };
  }

  checkWakeBudget(echoProjectId: EchoProjectId, policy: ProjectPolicy, now = Date.now()): BudgetCheckResult {
    const oneDayAgo = new Date(now - 24 * 60 * 60 * 1000).toISOString();
    const dayCount = this.store.countWakesSince(echoProjectId, oneDayAgo);
    if (dayCount >= policy.budgets.orchestratorRunsPerDay) {
      return {
        ok: false,
        limitKind: "daily",
        reason: `Daily orchestrator wake budget reached (${dayCount}/${policy.budgets.orchestratorRunsPerDay}).`,
      };
    }

    const oneHourAgo = new Date(now - 60 * 60 * 1000).toISOString();
    const hourCount = this.store.countWakesSince(echoProjectId, oneHourAgo);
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
    policy: ProjectPolicy,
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

  checkToolCallBudget(toolCallsUsed: number, policy: ProjectPolicy): BudgetCheckResult {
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
