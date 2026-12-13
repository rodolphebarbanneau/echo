import type { Action } from "@echo/contracts";
import { ExternalLinkIcon, ListChecksIcon, LockKeyholeIcon, ShieldCheckIcon } from "lucide-react";
import { Button, cn } from "../t3";
import { acceptsActionReply, actionDecision, isThreadDecision } from "./ActionView.logic";

function decisionSummary(action: Action): string {
  const proposal = action.proposal;
  switch (proposal?.kind) {
    case "check":
      return "Include this check in the Goal. This does not mark it met or authorize any command.";
    case "goal":
      return {
        delete: "Delete the Goal and its checks permanently. Worker threads stay available.",
        pause: "Stop scheduling new work for this Goal. Existing threads remain available.",
        resume: "Allow Echo to continue work on the remaining checks.",
      }[proposal.operation];
    case "preference":
      return "Guide future work in this Space without changing permissions.";
    case "ask_before_steering":
      return "Require your approval each time Echo starts or steers a worker in this Space.";
    case "ask_before_merging":
      return "Require your approval before Echo merges a pull request in this Space.";
    case "protect_branch":
      return `Apply branch protection to “${proposal.branch}” in this Space.`;
    default:
      return "Start a supervised worker for this task. You handle sign-in, tokens and verification codes in the browser.";
  }
}

export function ActionDecisionPanel({
  action,
  disabled,
  onChoose,
  onOpenThread,
}: {
  readonly action: Action;
  readonly disabled: boolean;
  readonly onChoose: (optionId: string) => void;
  readonly onOpenThread: () => void;
}) {
  const decision = actionDecision(action);
  if (!decision) return null;

  if (isThreadDecision(decision)) {
    const linked = Boolean(action.environmentId && action.threadId);
    const privateStep = decision === "private";
    const Icon = privateStep ? LockKeyholeIcon : ListChecksIcon;
    return (
      <section
        className="space-y-3 rounded-xl border border-border bg-card p-4"
        aria-label={privateStep ? "Private step" : "Worker question"}
      >
        <p className="flex items-start gap-2 text-sm text-muted-foreground">
          <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {privateStep
            ? linked
              ? "Enter private information only in the worker’s secure prompt. This Action updates automatically."
              : "The worker thread is unavailable. Keep private information out of chat."
            : linked
              ? "Complete this question in the worker thread. This Action updates automatically."
              : "The worker thread is unavailable."}
        </p>
        <Button size="sm" disabled={disabled || !linked} onClick={onOpenThread}>
          <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
          Open worker thread
        </Button>
      </section>
    );
  }
  const destructive = action.proposal?.kind === "goal" && action.proposal.operation === "delete";
  function optionHint(id: string) {
    if (decision === "manual") {
      if (id === "ready")
        return "Confirm you finished setup privately. Keep credentials out of chat.";
      if (id === "blocked") return "Let Echo know setup is still blocked.";
      return "Stop without confirming access.";
    }
    if (decision === "permission") {
      return id === "approve"
        ? "Allow the worker to proceed with this request."
        : "Deny this request and notify the worker.";
    }
    if (id === "approve") return decisionSummary(action);
    if (id === "manual") return "Keep control of this task. Echo will wait for your update.";
    if (action.proposal?.kind === "check") return "Remove this proposed check.";
    if (decision === "assistance") return "Do not start a worker for this task.";
    if (action.proposal?.kind === "goal") return "Keep the Goal and its checks as they are.";
    return "Keep the current Space settings.";
  }

  return (
    <div role="group" aria-label="Your decision" className="grid gap-2">
      <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <ShieldCheckIcon className="size-4" aria-hidden="true" /> Your decision
      </div>
      {action.options.map((option) => {
        if (!acceptsActionReply(action, { optionId: option.id })) return null;
        return (
          <button
            type="button"
            key={option.id}
            disabled={disabled}
            onClick={() => onChoose(option.id)}
            className={cn(
              "grid min-w-0 cursor-pointer gap-1 rounded-xl border border-border bg-card px-4 py-3 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none disabled:cursor-default disabled:opacity-50",
              destructive && option.id === "approve" && "border-destructive/35",
            )}
          >
            <span
              className={cn(
                "text-sm font-semibold wrap-anywhere",
                destructive && option.id === "approve" && "text-destructive-foreground",
              )}
            >
              {option.label}
            </span>
            <span className="text-xs leading-relaxed wrap-anywhere text-muted-foreground">
              {optionHint(option.id)}
            </span>
          </button>
        );
      })}
    </div>
  );
}
