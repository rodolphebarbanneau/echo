import { isWorkerRecovery, type Action } from "@echo/contracts";
import { ExternalLinkIcon, ListChecksIcon, LockKeyholeIcon, ShieldCheckIcon } from "lucide-react";
import { useId, useState } from "react";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  Button,
  cn,
} from "../t3";
import {
  type ActionAutomation,
  optionOnHold,
  acceptsActionReply,
  actionDecision,
  isThreadDecision,
} from "./ActionView.logic";
import { useRecoveryLanguage } from "./recoverySubjects";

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
  automation = "running",
  canSavePermission = false,
  onChoose,
  onOpenThread,
}: {
  readonly action: Action;
  readonly disabled: boolean;
  readonly automation?: ActionAutomation;
  readonly canSavePermission?: boolean;
  readonly onChoose: (optionId: string) => void;
  readonly onOpenThread: () => void;
}) {
  const decision = actionDecision(action);
  const fr = useRecoveryLanguage() === "fr" && decision === "recovery" && isWorkerRecovery(action);
  const heading = fr ? "Votre décision" : "Your decision";
  const id = useId();
  const [confirming, setConfirming] = useState<string | null>(null);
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
  const persistentOption = action.options.find((option) => option.id === "acceptAlways");
  const command = action.evidence.find((block) => block.kind === "command")?.command;
  // The effect digest identifies the request, but the provider's warning and command
  // can arrive separately. A changed request needs a fresh confirmation.
  const confirmationKey = JSON.stringify([
    action.id,
    action.createdAt,
    action.payloadDigest,
    action.ask,
    action.summary,
    command,
    persistentOption,
  ]);
  function optionHint(id: string) {
    if (decision === "recovery") {
      if (fr)
        return id === "retry"
          ? "L’orchestrateur examinera ces rapports pour planifier la suite. Ce choix ne relance aucune commande."
          : "Les tâches quittent la file d’examen. Aucune n’est marquée comme terminée.";
      if (action.dedupeKey.startsWith("route-recovery:"))
        return id === "retry"
          ? "Ask Root to review the saved response again. This does not repeat the Space’s work."
          : "Close the request without another review by Root.";
      return id === "retry"
        ? "Return these reports to the Orchestrator to plan the next steps. This choice repeats no commands."
        : "Leave the work out of the review queue. Nothing is marked complete.";
    }
    if (decision === "delivery") {
      return id === "inspect_delivery"
        ? "Check whether the worker received your answer without sending it again."
        : "Close this notice and leave the saved answer unchanged.";
    }
    if (decision === "manual") {
      if (id === "ready")
        return "Confirm you finished setup privately. Keep credentials out of chat.";
      if (id === "blocked") return "Let Echo know setup is still blocked.";
      return "Stop without confirming access.";
    }
    if (decision === "permission") {
      switch (id) {
        case "approve":
          return "Allow this request once.";
        case "acceptForSession":
          return "Allow matching requests during this worker session.";
        case "acceptAlways":
          return "Save permission for matching requests in future sessions.";
        case "cancel":
          return "Cancel the worker’s current task.";
        default:
          return "Deny this request and notify the worker.";
      }
    }
    if (id === "approve") return decisionSummary(action);
    if (id === "manual") return "Keep control of this task. Echo will wait for your update.";
    if (action.proposal?.kind === "check") return "Remove this proposed check.";
    if (decision === "assistance") return "Do not start a worker for this task.";
    if (action.proposal?.kind === "goal") return "Keep the Goal and its checks as they are.";
    return "Keep the current Space settings.";
  }

  return (
    <div role="group" aria-label={heading} className="grid gap-2">
      <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <ShieldCheckIcon className="size-4" aria-hidden="true" /> {heading}
      </div>
      {action.options.map((option, index) => {
        if (!acceptsActionReply(action, { optionId: option.id })) return null;
        const label = fr
          ? option.id === "retry"
            ? "Demander un nouvel examen"
            : "Clore sans nouvel examen"
          : option.label;
        const permanent = decision === "permission" && option.id === "acceptAlways";
        const changesRules =
          option.id === "approve" &&
          action.proposal &&
          action.proposal.kind !== "goal" &&
          action.proposal.kind !== "check";
        const description = id + "-" + index;
        const showHint =
          decision === "permission" && option.hint?.trim() && option.hint !== option.label;
        const denied = !canSavePermission && (permanent || changesRules);
        return (
          <button
            type="button"
            key={option.id}
            aria-label={label}
            aria-describedby={showHint ? `${description} ${description}-hint` : description}
            disabled={disabled || denied || optionOnHold(action, option, automation)}
            onClick={() => {
              if (permanent) {
                setConfirming(confirmationKey);
              } else {
                onChoose(option.id);
              }
            }}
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
              {label}
            </span>
            <span
              id={description}
              className="text-xs leading-relaxed wrap-anywhere text-muted-foreground"
            >
              {denied
                ? changesRules
                  ? "Changing Space rules requires access to workspace settings."
                  : "Saving permission requires access to workspace settings."
                : optionHint(option.id)}
            </span>
            {showHint && (
              <span
                id={description + "-hint"}
                className="text-xs leading-relaxed wrap-anywhere text-warning-foreground"
              >
                {option.hint}
              </span>
            )}
          </button>
        );
      })}
      {decision === "permission" &&
        canSavePermission &&
        confirming === confirmationKey &&
        persistentOption &&
        acceptsActionReply(action, { optionId: "acceptAlways" }) && (
          <AlertDialog
            open
            onOpenChange={(open) => {
              if (!open) setConfirming(null);
            }}
          >
            <AlertDialogPopup>
              <AlertDialogHeader>
                <AlertDialogTitle>Always allow matching requests?</AlertDialogTitle>
                <AlertDialogDescription className="max-h-[40dvh] overflow-y-auto whitespace-pre-wrap wrap-anywhere">
                  {action.ask}
                  {action.summary && action.summary !== action.ask && action.summary !== command
                    ? `\n${action.summary}`
                    : ""}
                  {command && action.ask !== command && (
                    <code className="mt-2 block text-foreground">{command}</code>
                  )}
                  <span className="mt-2 block font-medium text-foreground">
                    {persistentOption.label}
                  </span>
                  {persistentOption.hint?.trim() &&
                    persistentOption.hint !== persistentOption.label && (
                      <span className="block text-warning-foreground">{persistentOption.hint}</span>
                    )}
                </AlertDialogDescription>
                <p className="text-sm text-muted-foreground">
                  The provider can approve matching requests in future sessions without asking you
                  again.
                </p>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogClose render={<Button variant="outline">Go back</Button>} />
                <Button
                  disabled={disabled || optionOnHold(action, persistentOption, automation)}
                  onClick={() => {
                    setConfirming(null);
                    onChoose("acceptAlways");
                  }}
                >
                  Always allow
                </Button>
              </AlertDialogFooter>
            </AlertDialogPopup>
          </AlertDialog>
        )}
    </div>
  );
}
