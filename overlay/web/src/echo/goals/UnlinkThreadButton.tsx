import {
  ECHO_RPC_METHODS,
  linkRemovalReview,
  type Goal,
  type GoalCheck,
  type ThreadLink,
  type LinkRemovalReview,
} from "@echo/contracts";
import { createContext, useContext, useRef, useState, type ReactNode } from "react";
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
import { unlinkImpact } from "./goalThreads";
import { usePendingMutations } from "./usePendingMutations";

interface UnlinkResult {
  readonly removed: boolean;
  readonly clearedProof: boolean;
  readonly reopenedGoal: boolean;
}

interface UnlinkSelection {
  readonly link: ThreadLink;
  readonly review: LinkRemovalReview;
}
const UnlinkContext = createContext<
  ((selection: UnlinkSelection, trigger: HTMLButtonElement) => void) | null
>(null);

/** The trigger snapshots the saved role and evidence. Never silently update an open confirmation. */
export function UnlinkThreadButton({
  link,
  check,
  goal,
  fromThread = false,
  disabled = false,
}: {
  readonly link: ThreadLink;
  readonly check: GoalCheck;
  readonly goal: Goal;
  readonly fromThread?: boolean;
  readonly disabled?: boolean;
}) {
  const request = useContext(UnlinkContext);
  const open = (trigger: HTMLButtonElement) =>
    request?.({ link, review: linkRemovalReview(link, check, goal) }, trigger);
  return fromThread ? (
    <button
      type="button"
      disabled={disabled || !request}
      onClick={(event) => open(event.currentTarget)}
      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md bg-accent/50 px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
    >
      <span className="min-w-0 flex-1 truncate text-foreground" title={check.text}>
        {check.text}
      </span>
      <span className="shrink-0 text-2xs font-medium text-muted-foreground">
        {link.role === "proof" ? "Proof" : "Works for"} · Unlink
      </span>
    </button>
  ) : (
    <Button
      variant="ghost-muted"
      size="xs"
      disabled={disabled || !request}
      onClick={(event) => open(event.currentTarget)}
    >
      Unlink
    </Button>
  );
}

/** Own the dialog outside the rows. A snapshot can remove the initiating row
 * before the writer responds or while another device is editing the proof. */
export function UnlinkThreadReview({ children }: { readonly children: ReactNode }) {
  const { state, mutate, refreshSnapshot } = useEcho();
  const { runWithPending, isPending } = usePendingMutations(mutate);
  const [selection, setSelection] = useState<UnlinkSelection | null>(null);
  const returnFocus = useRef<Array<HTMLElement | null>>([]);
  const open = (next: UnlinkSelection, trigger: HTMLButtonElement) => {
    returnFocus.current = [
      trigger,
      trigger.closest<HTMLElement>("[data-goal-check-id], [data-echo-thread-details-section]"),
      trigger.closest<HTMLElement>("[data-echo-goal-checks]"),
    ];
    setSelection(next);
  };
  const review = selection?.review;
  const link = selection && state.links.get(selection.link.id);
  const check = link && state.checks.get(link.checkId);
  const goal = check && state.goals.get(check.goalId);
  const current =
    link &&
    selection &&
    link.status === "linked" &&
    link.environmentId === selection.link.environmentId &&
    link.threadId === selection.link.threadId &&
    check?.status === "active" &&
    check.id === selection.review.checkId &&
    goal &&
    goal.id === selection.review.goalId
      ? linkRemovalReview(link, check, goal)
      : null;
  const pendingKey = "unlink:" + selection?.link.id;
  const busy = !!selection && isPending(pendingKey);
  const stale = !busy && !!review && JSON.stringify(review) !== JSON.stringify(current);
  const impact = review && unlinkImpact(review);
  const confirm = () => {
    if (!selection || !current || stale || busy) return;
    const { link, review } = selection;
    void runWithPending(pendingKey, async () => {
      try {
        const result = await mutate<UnlinkResult>(ECHO_RPC_METHODS.linksRemove, {
          linkId: link.id,
          review,
        });
        if (!result.removed)
          throw new Error("This conversation is no longer linked. Review the current check.");
        toastManager.add({
          title: result.reopenedGoal
            ? "Proof unlinked · Goal reopened"
            : result.clearedProof
              ? "Proof unlinked · Check now unmet"
              : "Thread unlinked",
          description: review.checkText,
        });
      } catch (error) {
        toastManager.add({
          type: "error",
          title: "Couldn’t confirm the unlink",
          description: error instanceof Error ? error.message : String(error),
        });
        await refreshSnapshot().catch(() => undefined);
      } finally {
        setSelection(null);
      }
    });
  };
  return (
    <UnlinkContext.Provider value={open}>
      {children}
      <AlertDialog
        open={!!selection}
        onOpenChange={(open) => {
          if (!open && !busy) setSelection(null);
        }}
      >
        <AlertDialogPopup
          finalFocus={() => returnFocus.current.find((element) => element?.isConnected) ?? true}
        >
          <AlertDialogHeader className="overflow-y-auto">
            <AlertDialogTitle>
              {stale && !current
                ? "Link no longer available"
                : `Unlink ${review?.role === "proof" ? "proof" : "work thread"} from “${review?.checkText ?? ""}”?`}
            </AlertDialogTitle>
            <AlertDialogDescription className="space-y-2 wrap-anywhere">
              <span className="block font-medium text-foreground">{review?.goalTitle}</span>
              {stale ? (
                <span role="alert" className="block">
                  {current
                    ? "This link, check or Goal changed. Review the latest details before unlinking."
                    : "This link or check was removed or is no longer available. Nothing was changed here."}
                </span>
              ) : (
                <span className="block">{impact?.message}</span>
              )}
              {!stale && review?.met && review.role === "proof" && review.proofText && (
                <span className="block rounded-md bg-muted p-2 text-xs whitespace-pre-wrap">
                  {review.proofText}
                </span>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              render={
                <Button variant="outline" disabled={busy}>
                  {stale && !current ? "Close" : "Cancel"}
                </Button>
              }
            />
            {stale && current && selection && (
              <Button onClick={() => setSelection({ ...selection, review: current })}>
                Review changes
              </Button>
            )}
            {(!stale || current) && (
              <Button disabled={busy || stale} variant="destructive" onClick={confirm}>
                {impact?.action}
              </Button>
            )}
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </UnlinkContext.Provider>
  );
}
