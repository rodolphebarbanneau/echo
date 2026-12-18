import type { Action } from "@echo/contracts";
import { Button } from "../t3";
import { ExternalLinkIcon } from "lucide-react";
import { useEcho } from "../EchoProvider";
import { useOpenAction, type useActionQueue } from "./useActionOrigin";
import { deliverySource } from "./ActionView.logic";
import { deliverySourceCopy, presentActionForDisplay } from "./actionLocale";
import { useRecoveryLanguage } from "./recoverySubjects";
import { useActionDecisionLocale } from "./useActionDecisionLocale";

export function DeliverySource({ action }: { readonly action: Action }) {
  const { state } = useEcho();
  const openAction = useOpenAction();
  const appLanguage = useRecoveryLanguage();
  const { locale } = useActionDecisionLocale(action);
  const copy = deliverySourceCopy(locale);
  const original = deliverySource(action, state.actions);
  if (!original) return null;
  const originalAsk = presentActionForDisplay(original, { state, appLanguage }).ask;
  return (
    <button
      type="button"
      className="mt-3 flex w-full min-w-0 cursor-pointer items-start gap-2 rounded-xl border border-border p-3 text-left text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
      onClick={() => openAction(original.id, { spaceId: original.spaceId })}
    >
      <ExternalLinkIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 space-y-1">
        <span className="block text-xs text-muted-foreground">{copy.openOriginal}</span>
        <span className="block font-medium wrap-anywhere">{originalAsk}</span>
      </span>
    </button>
  );
}

/** A feed update may settle a decision while its reader is still typing. */
export function ActionContinuation({
  action,
  queue,
  drafts,
  busy,
}: {
  readonly action: Action;
  readonly queue: Pick<
    ReturnType<typeof useActionQueue>,
    "origin" | "available" | "actions" | "advance" | "leave"
  >;
  readonly drafts: {
    readonly question: string;
    readonly answer: string;
    readonly steps: Record<string, string>;
  };
  readonly busy: boolean;
}) {
  const historical = queue.origin.collection.kind === "history";
  const stale = !historical && action.status !== "open" && !busy;
  // Direct links become history entries when an automatic resolution changes
  // the digest and remounts the detail view. Keep the local text recoverable.
  const stepAnswers = action.steps.flatMap((step) =>
    step.kind !== "secret" && drafts.steps[step.id] && drafts.steps[step.id] !== step.draft
      ? [drafts.steps[step.id]]
      : [],
  );
  const unsent =
    action.status !== "open" &&
    !busy &&
    (drafts.answer || drafts.question || stepAnswers.length > 0);
  if (queue.available && !stale && !unsent) {
    if (!historical) return null;
    return (
      <Button variant="ghost-muted" size="xs" onClick={queue.leave}>
        {queue.origin.returnTo?.panel ? "Return to Actions" : "Return"}
      </Button>
    );
  }
  return (
    <div
      role="status"
      className="my-4 space-y-2 rounded-lg border p-3 text-sm text-muted-foreground"
    >
      {!queue.available ? (
        <p>The original queue is unavailable. You can still review this Action here.</p>
      ) : stale ? (
        <p>This Action was {action.status}. Review its status before continuing.</p>
      ) : null}
      {unsent ? (
        <details>
          <summary className="cursor-pointer">Unsent drafts</summary>
          {drafts.answer ? (
            <p className="mt-2 whitespace-pre-wrap break-words">{drafts.answer}</p>
          ) : null}
          {drafts.question ? (
            <p className="mt-2 whitespace-pre-wrap break-words">{drafts.question}</p>
          ) : null}
          {stepAnswers.length ? (
            <p className="mt-2 whitespace-pre-wrap break-words">{stepAnswers.join("\n")}</p>
          ) : null}
        </details>
      ) : null}
      <Button
        variant="outline"
        size="sm"
        onClick={queue.available && stale ? queue.advance : queue.leave}
      >
        {!queue.available
          ? "Return to Root"
          : stale && queue.actions.length
            ? "Continue"
            : queue.origin.returnTo?.panel
              ? "Return to Actions"
              : "Return"}
      </Button>
    </div>
  );
}
