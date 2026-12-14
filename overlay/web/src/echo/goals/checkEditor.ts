import {
  ECHO_RPC_METHODS,
  type CheckDecider,
  type EnvironmentId,
  type Goal,
  type GoalCheck,
  type GoalCheckId,
  type ThreadId,
  type ThreadLinkRole,
} from "@echo/contracts";
import { useState } from "react";
import { toastManager } from "../t3";
import { checkDraft, saveCheckDraft, type CheckContext } from "./checkContext";
import type { GoalMutations } from "./useGoalMutations";

/** Keep the drafts at the route boundary across reconnects and loading states. */
export function useCheckDrafts() {
  const [adding, setAdding] = useState(() => checkDraft());
  const [editing, setEditing] = useState(() => checkDraft());

  // Mark met with proof note dialog state
  const [markMetTarget, setMarkMetTarget] = useState<GoalCheck | null>(null);
  const [markMetNote, setMarkMetNote] = useState("");

  return {
    adding,
    setAdding,
    editing,
    setEditing,
    markMetTarget,
    setMarkMetTarget,
    markMetNote,
    setMarkMetNote,
  };
}

export function createCheckEditor(
  goal: Goal,
  drafts: ReturnType<typeof useCheckDrafts>,
  { resolveVerifierDraft, targetOptions }: CheckContext,
  { mutate, runMutation, runWithPending, isPending }: GoalMutations,
) {
  const {
    adding,
    setAdding,
    editing,
    setEditing,
    markMetTarget,
    setMarkMetTarget,
    markMetNote,
    setMarkMetNote,
  } = drafts;
  const { text: newCheckText, fields: addFields } = adding;
  const { check: editingCheck, text: editCheckText, fields: editFields } = editing;
  const addVerifierDraftResult = resolveVerifierDraft(addFields);
  const canSubmitNewCheck = Boolean(newCheckText.trim()) && addVerifierDraftResult.ok;

  const editVerifierDraftResult = resolveVerifierDraft(editFields);
  const canSaveEditCheck = Boolean(editCheckText.trim()) && editVerifierDraftResult.ok;

  const handleAddCheck = async () => {
    const trimmed = newCheckText.trim();
    if (!trimmed || isPending("check:create")) return;
    if (!addVerifierDraftResult.ok) {
      toastManager.add({
        title: "Incomplete verifier",
        description: addVerifierDraftResult.error,
        type: "error",
      });
      return;
    }
    const effectiveDecider: CheckDecider =
      addVerifierDraftResult.config.kind === "none" ? "human" : addFields.decider;
    const expectedProof = addFields.expectedProof.trim();

    await runMutation("check:create", "Check added", () =>
      saveCheckDraft(
        adding,
        () =>
          mutate(ECHO_RPC_METHODS.checksCreate, {
            goalId: goal.id,
            text: trimmed,
            decider: effectiveDecider,
            verifierConfig: addVerifierDraftResult.config,
            ...(expectedProof ? { expectedProof } : {}),
          }),
        setAdding,
      ),
    );
  };

  const openEditCheckDialog = (check: GoalCheck) => {
    setEditing(checkDraft(check));
  };

  const handleSaveEditCheck = async () => {
    if (!editingCheck || isPending(`check:${editingCheck.id}`)) return;
    const trimmed = editCheckText.trim();
    if (!trimmed) return;
    if (!editVerifierDraftResult.ok) {
      toastManager.add({
        title: "Incomplete verifier",
        description: editVerifierDraftResult.error,
        type: "error",
      });
      return;
    }
    const effectiveDecider: CheckDecider =
      editVerifierDraftResult.config.kind === "none" ? "human" : editFields.decider;
    const expectedProof = editFields.expectedProof.trim();

    await runMutation(`check:${editingCheck.id}`, "Check updated", () =>
      saveCheckDraft(
        editing,
        () =>
          mutate(ECHO_RPC_METHODS.checksUpdate, {
            checkId: editingCheck.id,
            text: trimmed,
            decider: effectiveDecider,
            verifierConfig: editVerifierDraftResult.config,
            expectedProof: expectedProof || null,
          }),
        setEditing,
      ),
    );
  };

  const handleConfirmMarkMetWithNote = async () => {
    if (!markMetTarget) return;
    const note = markMetNote.trim();
    const target = markMetTarget;
    setMarkMetTarget(null);
    setMarkMetNote("");
    await runMutation(`check:${target.id}`, "Check marked met", () =>
      mutate(ECHO_RPC_METHODS.checksMarkMet, {
        checkId: target.id,
        ...(note ? { proofText: note } : {}),
      }),
    );
  };

  const handleRemoveCheck = async (check: GoalCheck) => {
    await runWithPending(`check:${check.id}`, async () => {
      try {
        await mutate(ECHO_RPC_METHODS.checksRemove, { checkId: check.id });
        const toastId = toastManager.add({
          title: "Check removed",
          description: check.text,
          actionProps: {
            children: "Undo",
            onClick: () => {
              toastManager.close(toastId);
              void mutate<GoalCheck>(ECHO_RPC_METHODS.checksCreate, {
                goalId: goal.id,
                text: check.text,
                decider: check.decider,
                verifierConfig: check.verifierConfig,
                ...(check.expectedProof ? { expectedProof: check.expectedProof } : {}),
              })
                .then((recreated) => {
                  if (check.met) {
                    return mutate(ECHO_RPC_METHODS.checksMarkMet, {
                      checkId: recreated.id,
                      ...(check.proofText ? { proofText: check.proofText } : {}),
                    });
                  }
                  return undefined;
                })
                .then(() => {
                  toastManager.add({ title: "Check restored" });
                })
                .catch((undoErr) => {
                  toastManager.add({
                    title: "Couldn't save change",
                    description: undoErr instanceof Error ? undoErr.message : String(undoErr),
                    type: "error",
                  });
                });
            },
          },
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

  const handleLinkThread = async (input: {
    readonly checkId: GoalCheckId;
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly role: ThreadLinkRole;
  }) => {
    await runMutation(`link:${input.checkId}`, "Thread linked", () =>
      mutate(ECHO_RPC_METHODS.linksCreate, input),
    );
  };

  return {
    ...drafts,
    targetOptions,
    addVerifierDraftResult,
    editVerifierDraftResult,
    canSubmitNewCheck,
    canSaveEditCheck,
    handleAddCheck,
    openEditCheckDialog,
    handleSaveEditCheck,
    handleConfirmMarkMetWithNote,
    handleRemoveCheck,
    handleLinkThread,
  };
}
export type CheckEditor = ReturnType<typeof createCheckEditor>;
