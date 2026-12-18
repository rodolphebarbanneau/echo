import { localizeSystemOptionLabel, type Action, type ActionLocale } from "@echo/contracts";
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
import { decisionOptionHint, decisionPanelCopy } from "./actionLocale";
import { useActionDecisionLocale } from "./useActionDecisionLocale";
import { ProjectLaunchPanel } from "./ProjectLaunchPanel";
import { IssueDraftPanel } from "./IssueDraftPanel";

export function ActionDecisionPanel({
  action,
  disabled,
  automation = "running",
  canSavePermission = false,
  decisionLocale,
  onChoose,
  onOpenThread,
}: {
  readonly action: Action;
  readonly disabled: boolean;
  readonly automation?: ActionAutomation;
  readonly canSavePermission?: boolean;
  readonly decisionLocale?: ActionLocale | undefined;
  readonly onChoose: (optionId: string) => void;
  readonly onOpenThread: () => void;
}) {
  const decision = actionDecision(action);
  const { locale, confirmedConversationLocale } = useActionDecisionLocale(action, {
    overrideLocale: decisionLocale,
  });
  const copy = decisionPanelCopy(locale);
  const heading = copy.heading;
  const id = useId();
  const [confirming, setConfirming] = useState<string | null>(null);
  if (!decision) return null;
  if (decision === "project")
    return (
      <ProjectLaunchPanel
        key={action.id}
        action={action}
        disabled={disabled}
        held={automation !== "running"}
        fr={locale === "fr"}
        onChoose={onChoose}
      />
    );
  if (decision === "issue_draft")
    return (
      <IssueDraftPanel
        key={action.id}
        action={action}
        disabled={disabled}
        locale={locale}
        onChoose={onChoose}
      />
    );
  if (decision === "guidance")
    return (
      <Button size="sm" variant="outline" disabled={disabled} onClick={() => onChoose("dismiss")}>
        {copy.closeWithoutRetrying}
      </Button>
    );

  if (isThreadDecision(decision)) {
    const linked = Boolean(action.environmentId && action.threadId);
    const privateStep = decision === "private";
    const Icon = privateStep ? LockKeyholeIcon : ListChecksIcon;
    return (
      <section
        className="space-y-3 rounded-xl border border-border bg-card p-4"
        aria-label={privateStep ? copy.privateStepLabel : copy.workerQuestionLabel}
      >
        <p className="flex items-start gap-2 text-sm text-muted-foreground">
          <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {privateStep
            ? linked
              ? copy.privateLinked
              : copy.privateUnlinked
            : linked
              ? copy.nativeLinked
              : copy.nativeUnlinked}
        </p>
        <Button size="sm" disabled={disabled || !linked} onClick={onOpenThread}>
          <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
          {copy.openWorkerThread}
        </Button>
      </section>
    );
  }
  const panelDecision = decision;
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
  function optionHint(optionId: string) {
    return decisionOptionHint(action, panelDecision, optionId, locale);
  }

  return (
    <div role="group" aria-label={heading} className="grid gap-2">
      <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <ShieldCheckIcon className="size-4" aria-hidden="true" /> {heading}
      </div>
      {action.options.map((option, index) => {
        if (!acceptsActionReply(action, { optionId: option.id })) return null;
        const label =
          decision === "permission"
            ? option.label
            : localizeSystemOptionLabel(action, option, locale, { confirmedConversationLocale });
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
                  ? copy.deniedChangeRules
                  : copy.deniedSavePermission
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
                <AlertDialogTitle>{copy.alwaysAllowTitle}</AlertDialogTitle>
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
                <p className="text-sm text-muted-foreground">{copy.alwaysAllowNote}</p>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogClose render={<Button variant="outline">{copy.goBack}</Button>} />
                <Button
                  disabled={disabled || optionOnHold(action, persistentOption, automation)}
                  onClick={() => {
                    setConfirming(null);
                    onChoose("acceptAlways");
                  }}
                >
                  {copy.alwaysAllowConfirm}
                </Button>
              </AlertDialogFooter>
            </AlertDialogPopup>
          </AlertDialog>
        )}
    </div>
  );
}
