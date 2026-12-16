import { PlusIcon, SlidersHorizontalIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import {
  Button,
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Input,
  Label,
  Textarea,
} from "../t3";
import { VerifierFieldsForm } from "./VerifierFieldsForm";
import type { CheckEditor } from "./checkEditor";
import type { GoalMutations } from "./useGoalMutations";

type CheckFormProps = {
  readonly editor: CheckEditor;
  readonly isPending: GoalMutations["isPending"];
};
export function AddCheckForm({ editor, isPending }: CheckFormProps) {
  const {
    adding,
    setAdding,
    canSubmitNewCheck,
    handleAddCheck,
    targetOptions,
    addVerifierDraftResult,
  } = editor;
  const { text: newCheckText, fields: addFields, expanded: showAddConfig } = adding;
  return (
    <div className="space-y-3 px-4 py-3">
      <div className="flex items-center gap-2">
        <Input
          size="compact"
          aria-label="Add a check"
          placeholder="Add a check…"
          value={newCheckText}
          onChange={(e) => setAdding({ ...adding, text: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Enter" && canSubmitNewCheck && !isPending(editor.addKey)) {
              e.preventDefault();
              void handleAddCheck();
            }
          }}
        />
        <Button
          variant={showAddConfig ? "secondary" : "ghost-muted"}
          size="icon-sm"
          aria-label="Configure automated verifier"
          aria-expanded={showAddConfig}
          onClick={() => setAdding({ ...adding, expanded: !showAddConfig })}
        >
          <SlidersHorizontalIcon className="size-3.5" />
        </Button>
        <Button
          size="compact"
          disabled={!canSubmitNewCheck || isPending(editor.addKey)}
          onClick={() => void handleAddCheck()}
        >
          <PlusIcon className="size-3.5" />
          <span>Add</span>
        </Button>
      </div>

      {showAddConfig ? (
        <div className="rounded-lg border border-border bg-muted p-3">
          <VerifierFieldsForm
            idPrefix="echo-add-check"
            value={addFields}
            targetOptions={targetOptions}
            validationError={
              !addVerifierDraftResult.ok && newCheckText.trim().length > 0
                ? addVerifierDraftResult.error
                : null
            }
            onChange={(fields) => setAdding({ ...adding, fields })}
          />
        </div>
      ) : null}
    </div>
  );
}
export function CheckDialogs({ editor, isPending }: CheckFormProps) {
  const proofInput = useRef<HTMLTextAreaElement>(null);
  const {
    editing,
    setEditing,
    handleSaveEditCheck,
    targetOptions,
    editVerifierDraftResult,
    canSaveEditCheck,
    markMetTarget,
    closeProofNote,
    proofFailed,
    proofConflict,
    setMarkMetNote,
    handleConfirmMarkMetWithNote,
    markMetNote,
  } = editor;
  const { check: editingCheck, text: editCheckText, fields: editFields } = editing;
  const savingProof = markMetTarget !== null && isPending(`check:${markMetTarget.id}`);
  useEffect(() => {
    if (proofFailed && !savingProof) proofInput.current?.focus();
  }, [proofFailed, savingProof]);

  return (
    <>
      {/* Edit Check Dialog */}
      <Dialog
        open={editingCheck !== null}
        onOpenChange={(open) => {
          if (!open) setEditing({ ...editing, check: null });
        }}
      >
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Edit check</DialogTitle>
            <DialogDescription>
              Update what must be true and how this check is verified.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <form
              id="echo-edit-check-form"
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                void handleSaveEditCheck();
              }}
            >
              <div className="space-y-1.5">
                <Label htmlFor="echo-edit-check-text">Check</Label>
                <Input
                  id="echo-edit-check-text"
                  autoFocus
                  value={editCheckText}
                  onChange={(e) => setEditing({ ...editing, text: e.target.value })}
                />
              </div>

              <VerifierFieldsForm
                idPrefix="echo-edit-check"
                value={editFields}
                targetOptions={targetOptions}
                validationError={!editVerifierDraftResult.ok ? editVerifierDraftResult.error : null}
                onChange={(fields) => setEditing({ ...editing, fields })}
              />
            </form>
          </DialogPanel>
          <DialogFooter>
            <DialogClose
              render={
                <Button type="button" variant="outline">
                  Cancel
                </Button>
              }
            />
            <Button
              type="submit"
              form="echo-edit-check-form"
              disabled={
                !canSaveEditCheck ||
                (editingCheck !== null && isPending(`check:${editingCheck.id}`))
              }
            >
              Save check
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      {/* Mark Met with Proof Note Dialog */}
      <Dialog
        open={markMetTarget !== null}
        disablePointerDismissal={savingProof || markMetNote.length > 0}
        onOpenChange={(open) => {
          if (!open && !savingProof) closeProofNote();
        }}
      >
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>Mark check as met</DialogTitle>
            <DialogDescription>{markMetTarget?.text}</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <form
              id="echo-mark-met-form"
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                proofInput.current?.focus();
                void handleConfirmMarkMetWithNote();
              }}
            >
              <div className="space-y-1.5">
                <Label htmlFor="echo-mark-met-note">Proof note (optional)</Label>
                <Textarea
                  id="echo-mark-met-note"
                  ref={proofInput}
                  readOnly={savingProof}
                  autoFocus
                  rows={3}
                  placeholder={
                    markMetTarget?.expectedProof
                      ? `Expected proof: ${markMetTarget.expectedProof}`
                      : "Record what verified this check (link, commit, test result)…"
                  }
                  value={markMetNote}
                  onChange={(e) => setMarkMetNote(e.target.value)}
                />
                {(proofConflict || proofFailed) && (
                  <p role="alert" className="text-xs text-warning-foreground">
                    {proofConflict ?? "Couldn’t confirm the save. Your draft is still here."}
                  </p>
                )}
              </div>
            </form>
          </DialogPanel>
          <DialogFooter>
            <DialogClose
              render={
                <Button type="button" variant="outline" disabled={savingProof}>
                  {proofFailed || proofConflict ? "Discard draft" : "Cancel"}
                </Button>
              }
            />
            <Button
              type="submit"
              form="echo-mark-met-form"
              disabled={savingProof || !!proofConflict}
            >
              {savingProof ? "Saving…" : proofFailed ? "Retry" : "Mark met"}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
