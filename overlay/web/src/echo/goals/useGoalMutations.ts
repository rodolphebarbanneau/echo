import {
  ECHO_RPC_METHODS,
  goalReview,
  type Goal,
  type GoalId,
  type GoalRunResult,
} from "@echo/contracts";
import { selectGoalChecks } from "@echo/client/state/goals";
import { runFeedback, statusFeedback } from "./goalFeedback";
import { useEcho } from "../EchoProvider";
import { toastManager } from "../t3";
import { usePendingMutations } from "./usePendingMutations";

export function useGoalMutations(successType?: "success") {
  const { mutate, refreshSnapshot, state } = useEcho();
  const { runWithPending, isPending } = usePendingMutations(mutate);
  const runMutation = async <TResult>(
    key: string,
    label: string | ((result: TResult) => string),
    fn: () => Promise<TResult>,
    successDescription?: string,
  ) => {
    // A duplicate is not a failed save. Only the operation owner settles its draft.
    let saved: boolean | undefined;
    await runWithPending(key, async () => {
      try {
        const result = await fn();
        saved = true;
        toastManager.add({
          title: typeof label === "function" ? label(result) : label,
          ...(successDescription ? { description: successDescription } : {}),
          ...(successType ? { type: successType } : {}),
        });
      } catch (err) {
        saved = false;
        // A dropped response can follow a committed write. Re-read before enabling retry.
        await refreshSnapshot().catch(() => undefined);
        toastManager.add({
          title: "Couldn't save change",
          description: err instanceof Error ? err.message : String(err),
          type: "error",
        });
      }
    });
    return saved;
  };

  const toggleGoalPause = (goal: Goal) =>
    runMutation("goal:status:" + goal.id, statusFeedback, () =>
      mutate<Goal>(ECHO_RPC_METHODS.goalsUpdate, {
        goalId: goal.id,
        status: goal.status === "paused" ? "active" : "paused",
        expectedReview: goalReview(goal, selectGoalChecks(state, goal.id, false)),
      }),
    );

  const requestRun = (goalId: GoalId) =>
    runWithPending("loop:" + goalId, async () => {
      try {
        const result = await mutate<GoalRunResult>(ECHO_RPC_METHODS.goalsRunLoopNow, { goalId });
        toastManager.add({ ...runFeedback(result), type: "info" });
        if (!result.goalStatus) await refreshSnapshot().catch(() => undefined);
      } catch (err) {
        await refreshSnapshot().catch(() => undefined);
        toastManager.add({
          title: "Couldn’t confirm the run request",
          description: err instanceof Error ? err.message : String(err),
          type: "error",
        });
      }
    });

  return { mutate, isPending, runMutation, runWithPending, requestRun, toggleGoalPause };
}
export type GoalMutations = ReturnType<typeof useGoalMutations>;
