import {
  ECHO_RPC_METHODS,
  verificationTarget,
  type CheckDecider,
  type EnvironmentId,
  type Goal,
  type GoalId,
  type GoalCheck,
  type GoalCheckId,
  type ThreadId,
  type ThreadLinkRole,
} from "@echo/contracts";
import type { SetStateAction } from "react";
import { createStore, useStore } from "zustand";
import { useEcho } from "../EchoProvider";
import { toastManager } from "../t3";
import { checkDraft, saveCheckDraft, type CheckContext } from "./checkContext";
import type { GoalMutations } from "./useGoalMutations";

interface ProofNote {
  readonly check: GoalCheck;
  readonly text: string;
  readonly failed: boolean;
}

type CheckForm = ReturnType<typeof checkDraft>;
const freshDrafts = () => ({
  adding: checkDraft(),
  editing: checkDraft(),
  proofNotes: new Map<GoalId, ProofNote>(),
});
const createDrafts = () => createStore(freshDrafts);
const draftConnections = new WeakMap<object, Map<string, ReturnType<typeof createDrafts>>>();

/** One in-memory editor per connection, host and Goal. A late save closes
 * only the exact draft it submitted, even after switching Goals or routes. */
export function useCheckDrafts(goalId: GoalId) {
  const { mutate, activeHostEnvironmentId } = useEcho();
  const key = JSON.stringify([activeHostEnvironmentId, goalId]);
  let entries = draftConnections.get(mutate);
  if (!entries) {
    entries = new Map();
    draftConnections.set(mutate, entries);
  }
  const store = entries.get(key) ?? createDrafts();
  entries.set(key, store);
  const drafts = useStore(store);
  const updateForm = (field: "adding" | "editing") => (next: SetStateAction<CheckForm>) => {
    const current = store.getState();
    const value = typeof next === "function" ? next(current[field]) : next;
    if (value !== current[field]) store.setState({ [field]: value });
  };
  const updateProofNote = (
    id: GoalId,
    apply: (draft: ProofNote | undefined) => ProofNote | null,
  ) => {
    const current = store.getState().proofNotes;
    const updated = apply(current.get(id));
    const next = new Map(current);
    if (updated) next.set(id, updated);
    else next.delete(id);
    store.setState({ proofNotes: next });
  };
  return {
    ...drafts,
    setAdding: updateForm("adding"),
    setEditing: updateForm("editing"),
    updateProofNote,
    discard: () => store.setState(freshDrafts()),
  };
}

export function createCheckEditor(
  goal: Goal,
  drafts: ReturnType<typeof useCheckDrafts>,
  { resolveVerifierDraft, targetOptions, state }: CheckContext,
  { mutate, runMutation, runWithPending, isPending }: GoalMutations,
) {
  const { adding, setAdding, editing, setEditing, proofNotes, updateProofNote } = drafts;
  const { text: newCheckText, fields: addFields } = adding;
  const { check: editingCheck, text: editCheckText, fields: editFields } = editing;
  const addVerifierDraftResult = resolveVerifierDraft(addFields);
  const canSubmitNewCheck = Boolean(newCheckText.trim()) && addVerifierDraftResult.ok;

  const editVerifierDraftResult = resolveVerifierDraft(editFields);
  const canSaveEditCheck = Boolean(editCheckText.trim()) && editVerifierDraftResult.ok;

  const handleAddCheck = async () => {
    const trimmed = newCheckText.trim();
    if (!trimmed || isPending("check:create:" + goal.id)) return;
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

    await runMutation("check:create:" + goal.id, "Check added", () =>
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

  const proofNote = proofNotes.get(goal.id);
  const markMetTarget = proofNote?.check ?? null;
  const latest = markMetTarget && state.checks.get(markMetTarget.id);
  const proofConflict = !markMetTarget
    ? null
    : !latest || latest.status !== "active" || latest.goalId !== goal.id
      ? "This check is no longer available. You can copy your draft before closing."
      : latest.met
        ? "This check is already met. Review its saved proof before making another change."
        : JSON.stringify(verificationTarget(latest)) !==
            JSON.stringify(verificationTarget(markMetTarget))
          ? "This check changed. Copy your draft and reopen the check to review its current requirements."
          : null;
  const openProofNote = (check: GoalCheck) =>
    updateProofNote(goal.id, () => ({ check, text: "", failed: false }));
  const closeProofNote = () =>
    updateProofNote(goal.id, (current) => (current === proofNote ? null : (current ?? null)));
  const setMarkMetNote = (text: string) =>
    updateProofNote(goal.id, (current) =>
      current?.check === markMetTarget ? { ...current, text, failed: false } : (current ?? null),
    );

  const handleConfirmMarkMetWithNote = async () => {
    if (!proofNote || proofConflict || isPending(`check:${proofNote.check.id}`)) return;
    const note = proofNote.text.trim();
    await runMutation(`check:${proofNote.check.id}`, "Check marked met", async () => {
      try {
        await mutate(ECHO_RPC_METHODS.checksMarkMet, {
          checkId: proofNote.check.id,
          expectedTarget: verificationTarget(proofNote.check),
          ...(note ? { proofText: note } : {}),
        });
        closeProofNote();
      } catch (error) {
        updateProofNote(goal.id, (current) =>
          current?.check === proofNote.check ? { ...current, failed: true } : (current ?? null),
        );
        throw error;
      }
    });
  };

  const handleRemoveCheck = async (check: GoalCheck) => {
    await runWithPending(`check:${check.id}`, async () => {
      try {
        const removed = await mutate<GoalCheck & { restoreVersion?: string }>(
          ECHO_RPC_METHODS.checksRemove,
          { checkId: check.id },
        );
        const version = removed.restoreVersion;
        let requested = false;
        const toastId = toastManager.add({
          title: "Check removed",
          description: removed.text,
          ...(version && {
            actionProps: {
              children: "Undo",
              onClick: () => {
                if (requested) return;
                requested = true;
                toastManager.close(toastId);
                void runMutation(`restore:${check.id}`, "Check restored", () =>
                  mutate<GoalCheck>(ECHO_RPC_METHODS.checksRestore, {
                    checkId: check.id,
                    restoreVersion: version,
                  }),
                );
              },
            },
          }),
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
    return runMutation(`link:${input.checkId}`, "Thread linked", () =>
      mutate(ECHO_RPC_METHODS.linksCreate, input),
    ).then(Boolean);
  };

  return {
    ...drafts,
    addKey: "check:create:" + goal.id,
    openProofNote,
    closeProofNote,
    markMetTarget,
    markMetNote: proofNote?.text ?? "",
    setMarkMetNote,
    proofConflict,
    proofFailed: proofNote?.failed ?? false,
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
