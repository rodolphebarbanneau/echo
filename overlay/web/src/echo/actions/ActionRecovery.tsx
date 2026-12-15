import { ECHO_RPC_METHODS, type Action } from "@echo/contracts";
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
          text: `Ask me before handling: ${action.ask}`,
        });
        toastManager.add({
          title: "Preference saved",
          description: `Added to ${space.name}’s learned rules.`,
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
          title: "Action reopened",
          description:
            choice === "correct"
              ? "Correction sent. Check the worker thread for the result."
              : action.ask,
        });
      }
      setConfirming(null);
    } catch (error) {
      toastManager.add({
        title: choice === "preference" ? "Couldn’t save preference" : "Couldn’t reopen Action",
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
        {correction ? "Undo…" : "Reopen"}
      </Button>
      {savePreference && (
        <Button
          variant="ghost-muted"
          size="xs"
          disabled={disabled || busy}
          onClick={() => void apply("preference")}
        >
          Ask me next time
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
              <AlertDialogTitle>Send a correction to the worker?</AlertDialogTitle>
              <AlertDialogDescription>
                Reopening puts this Action back in your queue. The worker can try to reverse the
                decision if you send this instruction.
              </AlertDialogDescription>
              <p className="max-h-[35dvh] overflow-y-auto text-sm whitespace-pre-wrap wrap-anywhere">
                {correction}
              </p>
              {automation !== "running" && (
                <p className="text-sm text-muted-foreground">
                  Resume automation to send a correction.
                </p>
              )}
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="outline">Cancel</Button>} />
              <Button
                variant="outline"
                disabled={busy || disabled}
                onClick={() => void apply("reopen")}
              >
                Reopen only
              </Button>
              <Button
                disabled={busy || disabled || automation !== "running"}
                onClick={() => void apply("correct")}
              >
                Reopen and send
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      )}
    </>
  );
}
