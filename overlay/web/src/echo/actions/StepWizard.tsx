import {
  ChoiceDetails,
  WorkerQuestionFacts,
  workerStepTitle,
  type QuestionFacts,
} from "./WorkerQuestionFacts";
import { choiceValue, isStepDone, stepTitle } from "./actionSteps";
import type { useStepWizard } from "./useStepWizard";
import { threadRouteState } from "../sidebar/threadRouteState";
import { useEffectiveSpaceId } from "../sidebar/useEffectiveSpaceId";
import {
  collapseActionWhitespace,
  containsSensitiveCredential,
  isPlaceholderStepHeading,
  type ActionStep,
  type EnvironmentId,
  type ThreadId,
} from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  CheckIcon,
  ExternalLinkIcon,
  KeyRoundIcon,
  SparklesIcon,
  XIcon,
} from "lucide-react";
import { useEffect } from "react";
import {
  isEditableOrModalActive,
  isInteractiveEnterTarget,
  shouldIgnoreEchoKey,
} from "../echoKeys";
import { Alert, AlertDescription, AlertTitle, Button, Checkbox, Kbd, cn } from "../t3";

function isStepDeclined(step: ActionStep, answers: Record<string, string>): boolean {
  return step.kind === "confirm" && (answers[step.id] ?? "").trim() === "no";
}

function stepPreviewText(
  step: ActionStep,
  answers: Record<string, string>,
  secretConfirmed: ReadonlySet<string>,
): string {
  if (step.kind === "secret") {
    return secretConfirmed.has(step.id) ? "Confirmed in thread" : "Enter directly in thread";
  }
  if (step.kind === "native") return "Open worker thread";
  const value = answers[step.id] ?? "";
  if (containsSensitiveCredential(value)) return "Private answer";
  if (step.kind === "choice" && Object.hasOwn(answers, step.id)) {
    return step.choices?.find((choice) => choiceValue(choice) === value)?.label ?? value;
  }
  if (!value) {
    switch (step.kind) {
      case "choice":
        return step.allowCustomAnswer === false ? "Choose an option" : "Choose or type an answer";
      case "confirm":
        return "Confirm or decline";
      case "value":
        return "Enter a value";
      case "text":
        return "Write or review text";
    }
  }
  if (step.kind === "confirm") {
    return value === "yes" ? "Confirmed" : "Declined";
  }
  return value;
}

function OpenSecretThreadButton({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const navigate = useNavigate();
  const originSpaceId = useEffectiveSpaceId();
  return (
    <div>
      <Button
        variant="outline"
        size="sm"
        onClick={() =>
          void navigate({
            to: "/$environmentId/$threadId",
            state: threadRouteState(originSpaceId),
            params: { environmentId, threadId },
          })
        }
      >
        <ExternalLinkIcon className="size-3.5" />
        <span>Open thread to enter secret</span>
      </Button>
    </div>
  );
}

/**
 * Multi-step input wizard for Actions with `steps.length > 0`.
 * Synchronizes a segmented progress bar, freely jumpable step list, and active step panel.
 * Secret steps direct the user to enter the value directly in the worker thread's native prompt.
 */
export function StepWizard({
  wizard,
  environmentId,
  threadId,
  variant = "default",
  facts,
}: {
  readonly wizard: ReturnType<typeof useStepWizard>;
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
  readonly variant?: "default" | "orbit";
  readonly facts?: QuestionFacts | undefined;
}) {
  const {
    steps,
    stepIndex,
    current,
    answers,
    currentDone,
    isLast,
    allStepsComplete,
    disabled,
    navigationDisabled,
    editor,
    secretConfirmed,
    setSecretConfirmed,
    pickWithFeedback,
    pickingChoice,
    goToStep,
    advance,
    canContinue,
  } = wizard;
  const currentKind = current?.kind;
  const currentChoices = current?.kind === "choice" ? current.choices : undefined;
  const currentAnswer = current ? answers[current.id] : undefined;
  const completedCount = steps.filter((s) => isStepDone(s, answers, secretConfirmed)).length;
  const hasUnconfirmedSecret = steps.some((s) => s.kind === "secret" && !secretConfirmed.has(s.id));
  const confirmSecret = (id: string, checked: boolean) => {
    setSecretConfirmed((prev) => {
      const confirmed = new Set(prev);
      if (checked) confirmed.add(id);
      else confirmed.delete(id);
      return confirmed;
    });
  };

  // Keyboard 1-9 selection for choice/confirm, plus Enter and Cmd/Ctrl+Enter to advance or submit
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (shouldIgnoreEchoKey(event) || disabled || isEditableOrModalActive(event.target)) return;

      // The wizard's own fields handle Cmd/Ctrl+Enter locally. Never submit while
      // the user is typing in another field, e.g. a rule or side-chat question.
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.altKey) {
        if (
          document.querySelector(
            '[role="dialog"]:not([aria-modal="false"]):not([data-slot="toast-popup"]):not([data-closed]):not([hidden]), [role="alertdialog"]:not([data-closed]):not([hidden])',
          )
        ) {
          return;
        }
        if (currentDone || allStepsComplete) {
          event.preventDefault();
          void advance();
        }
        return;
      }

      if (event.metaKey || event.ctrlKey || event.altKey) return;

      if (event.key === "Enter") {
        if (isInteractiveEnterTarget(event.target)) {
          return;
        }
        if (currentKind === "choice" && currentChoices && !currentDone) {
          const recommended = currentChoices.find((c) => c.recommended);
          if (recommended) {
            event.preventDefault();
            pickWithFeedback(choiceValue(recommended));
            return;
          }
        }
        if (currentDone || allStepsComplete) {
          event.preventDefault();
          void advance();
        }
        return;
      }

      if (currentKind !== "choice" && currentKind !== "confirm") return;
      const num = Number.parseInt(event.key, 10);
      if (Number.isNaN(num) || num < 1 || num > 9) return;

      if (currentKind === "choice" && currentChoices) {
        const choice = currentChoices[num - 1];
        if (choice) {
          event.preventDefault();
          pickWithFeedback(choiceValue(choice));
        }
      } else if (currentKind === "confirm") {
        if (num === 1) {
          event.preventDefault();
          pickWithFeedback("yes");
        } else if (num === 2) {
          event.preventDefault();
          pickWithFeedback("no");
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    disabled,
    currentKind,
    currentChoices,
    currentDone,
    allStepsComplete,
    pickWithFeedback,
    advance,
  ]);

  if (!current) return null;
  const context = facts?.byStep.get(current.id);
  const descriptionId = context ? wizard.questionId + "-evidence" : undefined;
  const detail = current.workerContext ? (
    <WorkerQuestionFacts
      stepId={current.id}
      facts={facts}
      {...(descriptionId ? { id: descriptionId } : {})}
    />
  ) : null;
  const handoff = current.kind === "secret" || current.kind === "native";
  const question = handoff
    ? "Complete this step in the worker thread."
    : containsSensitiveCredential(current.question)
      ? "Review this question in the worker thread."
      : current.question;
  const showHelp = Boolean(
    !handoff &&
    current.help &&
    current.help !== current.question &&
    !containsSensitiveCredential(current.help),
  );

  if (variant === "orbit") {
    const submitLabel = allStepsComplete
      ? "Send"
      : isLast && currentDone
        ? "Next unanswered"
        : "Next";
    return (
      <div className="flex min-w-0 flex-col gap-3 wrap-anywhere" data-step-wizard-orbit="">
        {/* Compact clickable segmented progress bar */}
        {steps.length > 1 && (
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
            <div
              className="flex flex-wrap items-center gap-1.5"
              role="tablist"
              aria-label="Wizard steps"
            >
              {steps.map((step, idx) => {
                const done = isStepDone(step, answers, secretConfirmed);
                const declined = isStepDeclined(step, answers);
                const isNow = idx === stepIndex;
                return (
                  <button
                    key={step.id}
                    type="button"
                    role="tab"
                    aria-selected={isNow}
                    aria-current={isNow ? "step" : undefined}
                    aria-label={`Step ${idx + 1}: ${workerStepTitle(step, facts, stepTitle(step))}`}
                    title={`${idx + 1}. ${workerStepTitle(step, facts, stepTitle(step))}`}
                    disabled={navigationDisabled}
                    onClick={() => goToStep(idx)}
                    className={cn(
                      "h-1.5 cursor-pointer rounded-full transition-colors duration-200 disabled:pointer-events-none disabled:opacity-50",
                      steps.length <= 4 ? "w-8" : "w-5",
                      isNow
                        ? "bg-primary"
                        : declined
                          ? "bg-warning"
                          : done
                            ? "bg-foreground/70"
                            : "bg-foreground/15 hover:bg-foreground/30",
                    )}
                  />
                );
              })}
            </div>
            <span
              className="min-w-0 truncate text-muted-foreground tabular-nums"
              style={{ fontSize: "clamp(0.75rem, calc(var(--u, 10px) * 1.35), 0.88rem)" }}
            >
              <span>
                Step {stepIndex + 1} / {steps.length}
              </span>
              {!handoff &&
              current.heading &&
              !containsSensitiveCredential(current.heading) &&
              !isPlaceholderStepHeading(current.heading) &&
              collapseActionWhitespace(current.heading) !==
                collapseActionWhitespace(current.question) ? (
                <>
                  <span aria-hidden="true" className="mx-1.5 opacity-45">
                    ·
                  </span>
                  <strong className="font-medium text-foreground">{current.heading}</strong>
                </>
              ) : null}
            </span>
          </div>
        )}

        {/* Step question & muted help line */}
        <div className={cn("space-y-1", wizard.questionIsTitle && !showHelp && "sr-only")}>
          <h3
            ref={wizard.questionRef}
            id={wizard.questionId}
            className={cn(
              "scroll-mt-12 font-semibold tracking-[-0.018em] text-balance wrap-anywhere text-foreground",
              wizard.questionIsTitle && "sr-only",
            )}
            style={
              wizard.questionIsTitle
                ? undefined
                : {
                    fontSize: "clamp(1.02rem, calc(var(--u, 10px) * 2.2), 1.45rem)",
                    lineHeight: 1.2,
                  }
            }
          >
            {question}
          </h3>
          {showHelp ? (
            <p
              className="leading-relaxed text-pretty text-muted-foreground"
              style={{ fontSize: "clamp(0.76rem, calc(var(--u, 10px) * 1.42), 0.92rem)" }}
            >
              {current.help}
            </p>
          ) : null}
        </div>

        {/* Step body */}
        {detail}
        {current.kind === "choice" && current.choices ? (
          <div
            className="flex flex-col gap-2"
            role="radiogroup"
            aria-label={question}
            aria-describedby={descriptionId}
          >
            {current.choices.map((choice, idx) => {
              const isSelected = currentAnswer === choiceValue(choice);
              const isPicking = pickingChoice === choiceValue(choice);
              const isChecked = isPicking || isSelected;
              const showEnterHint = !currentDone && Boolean(choice.recommended);
              return (
                <button
                  key={choiceValue(choice)}
                  type="button"
                  role="radio"
                  aria-checked={isChecked}
                  disabled={disabled}
                  onClick={() => pickWithFeedback(choiceValue(choice))}
                  className={cn(
                    "ob-choice",
                    isChecked && "is-selected on",
                    choice.recommended && "is-rec",
                    disabled && "pointer-events-none opacity-60",
                  )}
                  style={{
                    padding: "calc(var(--u, 10px) * 1.15) calc(var(--u, 10px) * 1.45)",
                  }}
                >
                  {idx < 9 ? (
                    <Kbd variant="outline" className="mt-0.5 shrink-0">
                      {idx + 1}
                    </Kbd>
                  ) : null}

                  <span className="min-w-0 flex-1 space-y-0.5">
                    <span className="flex items-center justify-between gap-2">
                      <span
                        className="font-semibold tracking-[-0.012em] text-foreground"
                        style={{
                          fontSize: "clamp(0.88rem, calc(var(--u, 10px) * 1.72), 1.08rem)",
                          lineHeight: 1.22,
                        }}
                      >
                        {choice.label}
                      </span>
                      {showEnterHint ? (
                        <Kbd variant="outline" className="shrink-0 text-[10px]">
                          Enter
                        </Kbd>
                      ) : null}
                    </span>

                    {choice.recommended ? (
                      <span
                        className="inline-flex items-center gap-1 text-xs font-medium"
                        style={{ color: "var(--ob-green-ink, var(--ob-green, #10b981))" }}
                      >
                        <SparklesIcon className="size-3" />
                        <span>Recommended</span>
                      </span>
                    ) : null}

                    <ChoiceDetails choice={choice} context={context} />
                  </span>
                </button>
              );
            })}
          </div>
        ) : current.kind === "confirm" ? (
          <div
            className="flex flex-col gap-2"
            role="radiogroup"
            aria-label={question}
            aria-describedby={descriptionId}
          >
            {(
              [
                {
                  value: "yes",
                  label: "Confirm",
                  hint: "Approve this step and proceed",
                  keyNum: 1,
                },
                {
                  value: "no",
                  label: "Decline",
                  hint: "Do not proceed with this step",
                  keyNum: 2,
                },
              ] as const
            ).map((item) => {
              const isSelected = currentAnswer === item.value;
              const isPicking = pickingChoice === item.value;
              const isChecked = isPicking || isSelected;
              return (
                <button
                  key={item.value}
                  type="button"
                  role="radio"
                  aria-checked={isChecked}
                  disabled={disabled}
                  onClick={() => pickWithFeedback(item.value)}
                  className={cn(
                    "ob-choice",
                    isChecked && "is-selected on",
                    disabled && "pointer-events-none opacity-60",
                  )}
                  style={{
                    padding: "calc(var(--u, 10px) * 1.15) calc(var(--u, 10px) * 1.45)",
                  }}
                >
                  <Kbd variant="outline" className="mt-0.5 shrink-0">
                    {item.keyNum}
                  </Kbd>
                  <span className="min-w-0 flex-1 space-y-0.5">
                    <span
                      className="block font-semibold tracking-[-0.012em] text-foreground"
                      style={{
                        fontSize: "clamp(0.88rem, calc(var(--u, 10px) * 1.72), 1.08rem)",
                        lineHeight: 1.22,
                      }}
                    >
                      {item.label}
                    </span>
                    <span className="block text-xs leading-relaxed text-muted-foreground">
                      {item.hint}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        ) : current.kind === "secret" ? (
          <div className="space-y-2.5">
            <Alert variant="warning" controlAlignment="first-line">
              <KeyRoundIcon className="size-4" />
              <AlertTitle>Secret required in thread</AlertTitle>
              <AlertDescription className="space-y-2.5">
                <p>
                  Echo never reads or stores secrets. Enter this value directly in the worker
                  thread, then confirm below.
                </p>
                {environmentId && threadId ? (
                  <OpenSecretThreadButton environmentId={environmentId} threadId={threadId} />
                ) : null}
              </AlertDescription>
            </Alert>

            <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-border/70 bg-card px-3 py-2 text-xs text-foreground transition-colors hover:bg-accent/50">
              <Checkbox
                checked={secretConfirmed.has(current.id)}
                onCheckedChange={(checked) => confirmSecret(current.id, Boolean(checked))}
              />
              <span>I&apos;ve entered this secret in the thread</span>
            </label>
          </div>
        ) : null}

        {!editor && (
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <div>
              {stepIndex > 0 ? (
                <Button
                  variant="ghost-muted"
                  size="sm"
                  disabled={navigationDisabled}
                  onClick={() => goToStep(stepIndex - 1)}
                >
                  <ArrowLeftIcon className="size-3.5" />
                  <span>Back</span>
                </Button>
              ) : isLast && !allStepsComplete && hasUnconfirmedSecret ? (
                <span className="text-2xs text-muted-foreground">Confirm secret step first</span>
              ) : null}
            </div>

            <Button size="sm" disabled={!canContinue} onClick={() => void advance()}>
              <span>{submitLabel}</span>
              {canContinue ? (
                <Kbd
                  variant="outline"
                  className="border-current/25 bg-current/10 text-[10px] text-current"
                >
                  Enter
                </Kbd>
              ) : null}
            </Button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="min-w-0 overflow-hidden rounded-xl border border-border bg-card wrap-anywhere shadow-xs">
      {/* Compact segmented progress bar + single progress counter */}
      {steps.length > 1 && (
        <>
          <div className="space-y-2 border-b border-border/70 px-4 pt-3.5 pb-3">
            <div className="flex gap-1" aria-hidden="true">
              {steps.map((step, idx) => {
                const done = isStepDone(step, answers, secretConfirmed);
                const declined = isStepDeclined(step, answers);
                const isNow = idx === stepIndex;
                return (
                  <span
                    key={step.id}
                    className={cn(
                      "h-1 flex-1 rounded-full transition-colors duration-200",
                      isNow
                        ? "bg-primary"
                        : declined
                          ? "bg-warning"
                          : done
                            ? "bg-success"
                            : "bg-border",
                    )}
                  />
                );
              })}
            </div>
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
              <span>
                Step <strong className="font-medium text-foreground">{stepIndex + 1}</strong> of{" "}
                {steps.length}
              </span>
              <span>
                {completedCount}/{steps.length} completed
              </span>
            </div>
          </div>

          {/* Freely jumpable Step Overview list */}
          <ol className="divide-y divide-border/60 border-b border-border/70 bg-muted">
            {steps.map((step, idx) => {
              const done = isStepDone(step, answers, secretConfirmed);
              const declined = isStepDeclined(step, answers);
              const isNow = idx === stepIndex;
              const preview = stepPreviewText(step, answers, secretConfirmed);

              return (
                <li key={step.id}>
                  <button
                    type="button"
                    disabled={navigationDisabled}
                    aria-current={isNow ? "step" : undefined}
                    onClick={() => goToStep(idx)}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-3 px-4 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-60",
                      isNow ? "bg-accent" : "hover:bg-accent",
                    )}
                  >
                    <span
                      className={cn(
                        "inline-flex size-5 shrink-0 items-center justify-center rounded-full text-2xs font-medium tabular-nums transition-colors",
                        declined
                          ? "bg-warning/15 text-warning-foreground"
                          : done
                            ? "bg-success/15 text-success-foreground"
                            : isNow
                              ? "border-2 border-primary bg-primary/10 font-semibold text-primary"
                              : "border border-border bg-card text-muted-foreground",
                      )}
                    >
                      {declined ? (
                        <XIcon className="size-3 stroke-[2.5]" />
                      ) : done ? (
                        <CheckIcon className="size-3 stroke-[2.5]" />
                      ) : (
                        idx + 1
                      )}
                    </span>

                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2">
                        <span
                          className={cn(
                            "min-w-0 max-w-[65%] truncate text-xs font-medium",
                            isNow || done ? "text-foreground" : "text-muted-foreground",
                          )}
                        >
                          {workerStepTitle(step, facts, stepTitle(step))}
                        </span>
                        <span
                          className={cn(
                            "min-w-0 flex-1 truncate text-xs",
                            declined
                              ? "text-warning-foreground"
                              : done
                                ? "text-muted-foreground"
                                : "text-muted-foreground/65",
                            step.kind === "value" && done && "font-mono text-2xs",
                          )}
                        >
                          {preview}
                        </span>
                      </span>
                    </span>

                    {isNow ? (
                      <span className="shrink-0 text-2xs font-medium text-primary">Active</span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ol>
        </>
      )}

      {/* Active Step panel */}
      <div className="space-y-3.5 p-4 sm:p-5">
        <div className={cn("space-y-1", wizard.questionIsTitle && !showHelp && "sr-only")}>
          <h3
            ref={wizard.questionRef}
            id={wizard.questionId}
            className={cn(
              "scroll-mt-12 text-base leading-snug font-semibold tracking-[-0.012em] text-balance wrap-anywhere text-foreground",
              wizard.questionIsTitle && "sr-only",
            )}
          >
            {question}
          </h3>
          {showHelp ? (
            <p className="text-xs leading-relaxed text-pretty text-muted-foreground">
              {current.help}
            </p>
          ) : null}
        </div>

        {detail}
        {current.kind === "choice" && current.choices ? (
          <div
            className="space-y-1.5 pt-0.5"
            role="radiogroup"
            aria-label={question}
            aria-describedby={descriptionId}
          >
            {current.choices.map((choice, idx) => {
              const isSelected = currentAnswer === choiceValue(choice);
              const isPicking = pickingChoice === choiceValue(choice);
              const isChecked = isPicking || isSelected;
              return (
                <button
                  key={choiceValue(choice)}
                  type="button"
                  role="radio"
                  aria-checked={isChecked}
                  disabled={disabled}
                  onClick={() => pickWithFeedback(choiceValue(choice))}
                  className={cn(
                    "group flex w-full cursor-pointer items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-60",
                    isPicking
                      ? "border-primary bg-primary/[0.08] ring-1 ring-primary/25"
                      : isSelected
                        ? "border-primary/45 bg-primary/[0.04] hover:bg-primary/[0.07]"
                        : "border-border/70 bg-card hover:border-border hover:bg-accent/50",
                  )}
                >
                  <span className="pointer-events-none flex h-5 shrink-0 items-center">
                    <span
                      aria-hidden="true"
                      className={cn(
                        "relative inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-foreground/55 bg-background not-dark:bg-clip-padding dark:bg-input/32",
                        isChecked ? "shadow-none" : "shadow-xs/5",
                      )}
                    >
                      {isChecked ? (
                        <span className="absolute -inset-px flex items-center justify-center rounded-full bg-primary before:size-1.5 before:rounded-full before:bg-primary-foreground" />
                      ) : null}
                    </span>
                  </span>

                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-foreground">{choice.label}</span>
                      {choice.recommended ? (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-success-foreground">
                          <SparklesIcon className="size-3" />
                          <span>Recommended</span>
                        </span>
                      ) : null}
                    </span>
                    <ChoiceDetails choice={choice} context={context} />
                  </span>

                  {idx < 9 ? (
                    <span className="flex h-5 shrink-0 items-center">
                      <Kbd>{idx + 1}</Kbd>
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : current.kind === "confirm" ? (
          <div
            className="space-y-1.5 pt-0.5"
            role="radiogroup"
            aria-label={question}
            aria-describedby={descriptionId}
          >
            {(
              [
                {
                  value: "yes",
                  label: "Confirm",
                  hint: "Approve this step and proceed",
                  keyNum: 1,
                },
                {
                  value: "no",
                  label: "Decline",
                  hint: "Do not proceed with this step",
                  keyNum: 2,
                },
              ] as const
            ).map((item) => {
              const isSelected = currentAnswer === item.value;
              const isPicking = pickingChoice === item.value;
              const isChecked = isPicking || isSelected;
              return (
                <button
                  key={item.value}
                  type="button"
                  role="radio"
                  aria-checked={isChecked}
                  disabled={disabled}
                  onClick={() => pickWithFeedback(item.value)}
                  className={cn(
                    "group flex w-full cursor-pointer items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-60",
                    isPicking
                      ? "border-primary bg-primary/[0.08] ring-1 ring-primary/25"
                      : isSelected
                        ? "border-primary/45 bg-primary/[0.04] hover:bg-primary/[0.07]"
                        : "border-border/70 bg-card hover:border-border hover:bg-accent/50",
                  )}
                >
                  <span className="pointer-events-none flex h-5 shrink-0 items-center">
                    <span
                      aria-hidden="true"
                      className={cn(
                        "relative inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-foreground/55 bg-background not-dark:bg-clip-padding dark:bg-input/32",
                        isChecked ? "shadow-none" : "shadow-xs/5",
                      )}
                    >
                      {isChecked ? (
                        <span className="absolute -inset-px flex items-center justify-center rounded-full bg-primary before:size-1.5 before:rounded-full before:bg-primary-foreground" />
                      ) : null}
                    </span>
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-foreground">{item.label}</span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">{item.hint}</span>
                  </span>
                  <span className="flex h-5 shrink-0 items-center">
                    <Kbd>{item.keyNum}</Kbd>
                  </span>
                </button>
              );
            })}
          </div>
        ) : current.kind === "secret" ? (
          <div className="space-y-3 pt-0.5">
            <Alert variant="warning" controlAlignment="first-line">
              <KeyRoundIcon className="size-4" />
              <AlertTitle>Secret required in thread</AlertTitle>
              <AlertDescription className="space-y-2.5">
                <p>
                  Echo never reads, collects, or stores secrets. Enter this value directly in the
                  worker thread&apos;s secret prompt, then confirm below.
                </p>
                {environmentId && threadId ? (
                  <OpenSecretThreadButton environmentId={environmentId} threadId={threadId} />
                ) : null}
              </AlertDescription>
            </Alert>

            <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-border/70 bg-card px-3 py-2.5 text-xs text-foreground transition-colors hover:bg-accent/50">
              <Checkbox
                checked={secretConfirmed.has(current.id)}
                onCheckedChange={(checked) => confirmSecret(current.id, Boolean(checked))}
              />
              <span>I&apos;ve entered this secret in the thread</span>
            </label>
          </div>
        ) : null}
      </div>

      {!editor && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-muted px-4 py-3">
          <div className="flex items-center gap-3">
            <Button
              variant="outline"
              size="sm"
              disabled={stepIndex === 0 || navigationDisabled}
              onClick={() => goToStep(stepIndex - 1)}
            >
              Back
            </Button>
            {isLast && !allStepsComplete ? (
              <span className="text-xs text-muted-foreground">
                {hasUnconfirmedSecret
                  ? "Confirm each secret step before submitting"
                  : "Complete remaining steps to submit"}
              </span>
            ) : null}
          </div>

          <Button size="sm" disabled={!canContinue} onClick={() => void advance()}>
            {allStepsComplete || (isLast && !currentDone)
              ? steps.length === 1
                ? "Submit answer"
                : `Submit all ${steps.length} answers`
              : isLast
                ? "Next unanswered"
                : "Continue"}
          </Button>
        </div>
      )}
    </div>
  );
}
