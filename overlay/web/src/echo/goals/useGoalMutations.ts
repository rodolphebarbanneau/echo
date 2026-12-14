import { useEcho } from "../EchoProvider";
import { toastManager } from "../t3";
import { usePendingMutations } from "./usePendingMutations";

export function useGoalMutations(successType?: "success") {
  const { mutate } = useEcho();
  const { runWithPending, isPending } = usePendingMutations();
  const runMutation = async (
    key: string,
    label: string,
    fn: () => Promise<unknown>,
    successDescription?: string,
  ) => {
    await runWithPending(key, async () => {
      try {
        await fn();
        toastManager.add({
          title: label,
          ...(successDescription ? { description: successDescription } : {}),
          ...(successType ? { type: successType } : {}),
        });
      } catch (err) {
        toastManager.add({
          title: "Couldn't save change",
          description: err instanceof Error ? err.message : String(err),
          type: "error",
        });
      }
    });
  };

  return { mutate, isPending, runMutation, runWithPending };
}
export type GoalMutations = ReturnType<typeof useGoalMutations>;
