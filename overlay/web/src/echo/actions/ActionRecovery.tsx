import { ECHO_RPC_METHODS, presentSystemActionCopy, type Action } from "@echo/contracts";
import { RotateCcwIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useEcho } from "../EchoProvider";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  Button,
  toastManager,
} from "../t3";
import { canReopenAction, workerCorrection } from "./ActionView.logic";
import { actionRecoveryCopy } from "./actionLocale";
import { useActionDecisionLocale } from "./useActionDecisionLocale";
import { useActionPermissions } from "./useActionPermissions";

/** Reopening is local. Sending a correction starts a worker turn and always
 * requires confirmation of the instruction shown to the user. */
export function ActionRecovery({
  action,
  disabled = false,
  compact = false,
}: {
  readonly action: Action;
  readonly disabled?: boolean;
  readonly compact?: boolean;
}) {
  const { activeHostEnvironmentId, state, mutate } = useEcho();
  const { canSavePermission, automation } = useActionPermissions(action);
  const { locale, confirmedConversationLocale } = useActionDecisionLocale(action);
  const copy = actionRecoveryCopy(locale);
  const presented = presentSystemActionCopy(action, locale, { confirmedConversationLocale });
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  if (!canReopenAction(action)) return null;
  const automated = action.status === "resolved" && action.resolvedBy === "echo";
  const correction = workerCorrection(action);
  const confirmationKey = JSON.stringify([
    activeHostEnvironmentId,
    action.id,
    action.resolvedAt,
    action.environmentId,
    action.threadId,
    correction,
  ]);
  const space = action.spaceId ? state.spaces.get(action.spaceId) : null;
  const savePreference = !compact && automated && canSavePermission && space?.status === "active";
  const apply = async (choice: "reopen" | "correct" | "preference") => {
    if (pending.current || disabled) return;
    pending.current = true;
    setBusy(true);
    try {
      if (choice === "preference") {
        if (!savePreference || !space) return;
        await mutate(ECHO_RPC_METHODS.rulesCreate, {
          spaceId: space.id,
          text: `${copy.preferencePrefix}${presented.ask}`,
        });
        toastManager.add({
          title: copy.preferenceSavedTitle,
          description: copy.preferenceSavedDescription(space.name),
        });
      } else {
        if (choice === "correct" && (!correction || automation !== "running")) return;
        await mutate(ECHO_RPC_METHODS.actionsReopen, {
          actionId: action.id,
          sendUndoToThread: choice === "correct",
          ...(choice === "correct" && correction && action.environmentId && action.threadId
            ? {
                expectedUndo: {
                  environmentId: action.environmentId,
                  threadId: action.threadId,
                  resolvedAt: action.resolvedAt,
                  instruction: correction,
                },
              }
            : {}),
        });
        toastManager.add({
          title: copy.reopenedTitle,
          description: choice === "correct" ? copy.correctionSentDescription : presented.ask,
        });
      }
      setConfirming(null);
    } catch (error) {
      toastManager.add({
        title: choice === "preference" ? copy.savePreferenceErrorTitle : copy.reopenErrorTitle,
        description: error instanceof Error ? error.message : String(error),
        type: "error",
      });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return (
    <>
      <Button
        variant="outline"
        size="xs"
        disabled={disabled || busy}
        onClick={(event) => {
          event.stopPropagation();
          if (correction) setConfirming(confirmationKey);
          else void apply("reopen");
        }}
      >
        <RotateCcwIcon className="size-3" />
        {correction ? copy.undoButton : copy.reopenButton}
      </Button>
      {savePreference && (
        <Button
          variant="ghost-muted"
          size="xs"
          disabled={disabled || busy}
          onClick={() => void apply("preference")}
        >
          {copy.askNextTime}
        </Button>
      )}
      {correction && confirming === confirmationKey && (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open) setConfirming(null);
          }}
        >
          <AlertDialogPopup>
            <AlertDialogHeader>
              <AlertDialogTitle>{copy.dialogTitle}</AlertDialogTitle>
              <AlertDialogDescription>{copy.dialogDescription}</AlertDialogDescription>
              <p className="max-h-[35dvh] overflow-y-auto text-sm whitespace-pre-wrap wrap-anywhere">
                {correction}
              </p>
              {automation !== "running" && (
                <p className="text-sm text-muted-foreground">{copy.pausedNote}</p>
              )}
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="outline">{copy.cancel}</Button>} />
              <Button
                variant="outline"
                disabled={busy || disabled}
                onClick={() => void apply("reopen")}
              >
                {copy.reopenOnly}
              </Button>
              <Button
                disabled={busy || disabled || automation !== "running"}
                onClick={() => void apply("correct")}
              >
                {copy.reopenAndSend}
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      )}
    </>
  );
}
