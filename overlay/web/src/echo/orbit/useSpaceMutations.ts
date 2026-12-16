import { ECHO_RPC_METHODS, verificationTarget, type GoalCheck } from "@echo/contracts";
import { useState } from "react";
import { toastManager } from "../t3";
import type { OrbitCheckModel, OrbitGoalModel } from "./orbitTypes";
import { useGoalMutations } from "../goals/useGoalMutations";
import type { SpaceSelection } from "./useSpaceSelection";

interface OptimisticCheckEntry {
  readonly baseCheck: GoalCheck;
  readonly targetMet: boolean;
}

export function resolveEffectiveCheckMet(
  check: OrbitCheckModel,
  overrides: Readonly<Record<string, OptimisticCheckEntry>>,
): boolean {
  const entry = overrides[check.id];
  if (!entry) return check.met;
  if (check.check !== entry.baseCheck || check.met !== entry.baseCheck.met) {
    return check.met;
  }
  return entry.targetMet;
}

export function useSpaceMutations({
  goalTitle,
  newCheckText,
  clearSubmittedCheck,
}: SpaceSelection) {
  const {
    mutate,
    isPending,
    runWithPending,
    runMutation: runGoalMutation,
    requestRun,
    toggleGoalPause,
  } = useGoalMutations("success");
  const [optimisticCheckMet, setOptimisticCheckMet] = useState<
    Readonly<Record<string, OptimisticCheckEntry>>
  >({});

  const handleToggleCheckMet = async (check: OrbitCheckModel) => {
    const currentMet = resolveEffectiveCheckMet(check, optimisticCheckMet);
    const targetMet = !currentMet;
    const key = `check:${check.id}`;
    await runWithPending(key, async () => {
      setOptimisticCheckMet((prev) => ({
        ...prev,
        [check.id]: {
          baseCheck: check.check,
          targetMet,
        },
      }));
      try {
        if (targetMet) {
          await mutate(ECHO_RPC_METHODS.checksMarkMet, {
            checkId: check.id,
            expectedTarget: verificationTarget(check.check),
          });
          toastManager.add({
            title: "Check marked as met",
            description: check.text,
            type: "success",
          });
        } else {
          await mutate(ECHO_RPC_METHODS.checksMarkUnmet, { checkId: check.id });
          toastManager.add({ title: "Check marked unmet", description: check.text });
        }
      } catch (err) {
        setOptimisticCheckMet((prev) => {
          const next = { ...prev };
          delete next[check.id];
          return next;
        });
        toastManager.add({
          title: "Couldn't save change",
          description: err instanceof Error ? err.message : String(err),
          type: "error",
        });
      }
    });
  };

  const handleSaveGoalTitle = async (targetGoal: OrbitGoalModel) => {
    const key = "goal:title:" + targetGoal.id;
    const trimmed = goalTitle.draft?.value.trim();
    if (!trimmed || isPending(key)) return;
    if (trimmed === targetGoal.title) return goalTitle.finish();
    const saved = await runGoalMutation(key, "Goal renamed", () =>
      mutate(ECHO_RPC_METHODS.goalsUpdate, { goalId: targetGoal.id, title: trimmed }),
    );
    if (saved !== undefined) goalTitle.finish(saved);
  };

  const handleCreateCheck = async (targetGoal: OrbitGoalModel) => {
    const trimmed = newCheckText.trim();
    if (!trimmed) return;
    await runGoalMutation(
      `check:create:${targetGoal.id}`,
      "Check added",
      async () => {
        await mutate(ECHO_RPC_METHODS.checksCreate, {
          goalId: targetGoal.id,
          text: trimmed,
          decider: "human",
          verifierConfig: { kind: "none" },
        });
        clearSubmittedCheck(newCheckText);
      },
      trimmed,
    );
  };

  return {
    mutate,
    isPending,
    runGoalMutation,
    requestRun,
    toggleGoalPause,
    handleSaveGoalTitle,
    handleCreateCheck,
    handleToggleCheckMet,
    optimisticCheckMet,
  };
}
export type SpaceMutations = ReturnType<typeof useSpaceMutations>;
