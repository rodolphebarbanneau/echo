import { ECHO_RPC_METHODS, type GoalCheck } from "@echo/contracts";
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
  goalTitleDraft,
  setEditingGoalTitleId,
  newCheckText,
  clearSubmittedCheck,
}: SpaceSelection) {
  const {
    mutate,
    isPending,
    runWithPending,
    runMutation: runGoalMutation,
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
          await mutate(ECHO_RPC_METHODS.checksMarkMet, { checkId: check.id });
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

  const handleRunLoopNow = async (targetGoal: OrbitGoalModel) => {
    const key = `loop:${targetGoal.id}`;
    await runWithPending(key, async () => {
      try {
        const res = await mutate<{ readonly triggered: boolean }>(
          ECHO_RPC_METHODS.goalsRunLoopNow,
          {
            goalId: targetGoal.id,
          },
        );
        toastManager.add({
          title: res.triggered ? "Loop run triggered" : "Loop checked",
          description: res.triggered
            ? "Echo is evaluating unmet checks now."
            : "All unmet checks already have active work or are held open.",
          type: res.triggered ? "success" : "info",
        });
      } catch (err) {
        toastManager.add({
          title: "Couldn't run loop",
          description: err instanceof Error ? err.message : String(err),
          type: "error",
        });
      }
    });
  };

  const handleSaveGoalTitle = async (targetGoal: OrbitGoalModel) => {
    const trimmed = goalTitleDraft.trim();
    setEditingGoalTitleId(null);
    if (!trimmed || trimmed === targetGoal.title) return;
    await runGoalMutation(`goal:title:${targetGoal.id}`, "Goal renamed", () =>
      mutate(ECHO_RPC_METHODS.goalsUpdate, {
        goalId: targetGoal.id,
        title: trimmed,
      }),
    );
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
    handleRunLoopNow,
    handleSaveGoalTitle,
    handleCreateCheck,
    handleToggleCheckMet,
    optimisticCheckMet,
  };
}
export type SpaceMutations = ReturnType<typeof useSpaceMutations>;
