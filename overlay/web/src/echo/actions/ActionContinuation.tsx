import type { Action } from "@echo/contracts";
import { Button } from "../t3";
import type { useActionQueue } from "./useActionOrigin";

/** A feed update may settle a decision while its reader is still typing. */
export function ActionContinuation({
  action,
  queue,
  drafts,
  busy,
}: {
  readonly action: Action;
  readonly queue: ReturnType<typeof useActionQueue>;
  readonly drafts: {
    readonly question: string;
    readonly answer: string;
    readonly steps: Record<string, string>;
  };
  readonly busy: boolean;
}) {
  const historical = queue.origin.collection.kind === "history";
  const stale = !historical && action.status !== "open" && !busy;
  if (queue.available && !stale) {
    if (!historical) return null;
    return (
      <Button variant="ghost-muted" size="xs" onClick={queue.leave}>
        {queue.origin.returnTo?.panel ? "Return to Actions" : "Return"}
      </Button>
    );
  }
  const stepAnswers = action.steps.flatMap((step) =>
    step.kind !== "secret" && drafts.steps[step.id] && drafts.steps[step.id] !== step.draft
      ? [drafts.steps[step.id]]
      : [],
  );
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
      {stale && (drafts.answer || drafts.question || stepAnswers.length > 0) ? (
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
            : "Return"}
      </Button>
    </div>
  );
}
