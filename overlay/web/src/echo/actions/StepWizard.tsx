import type { ActionStep, EnvironmentId, ThreadId } from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  CheckIcon,
  ExternalLinkIcon,
  KeyRoundIcon,
  SparklesIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { isEditableOrModalActive } from "../echoKeys";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Checkbox,
  Input,
  Kbd,
  Textarea,
  cn,
} from "../t3";

const INTERACTIVE_ENTER_SELECTOR =
  'button, a[href], [role="button"], [role="menuitem"], [role="checkbox"], [role="option"], [role="tab"]';

function isStepDone(
  step: ActionStep,
  answers: Record<string, string>,
  secretConfirmed: Record<string, boolean>,
): boolean {
  if (step.kind === "secret") {
    return Boolean(secretConfirmed[step.id]);
  }
  return (answers[step.id] ?? "").trim().length > 0;
}

function isStepDeclined(step: ActionStep, answers: Record<string, string>): boolean {
  return step.kind === "confirm" && (answers[step.id] ?? "").trim() === "no";
}

function stepPreviewText(
  step: ActionStep,
  answers: Record<string, string>,
  secretConfirmed: Record<string, boolean>,
): string {
  if (step.kind === "secret") {
    return secretConfirmed[step.id] ? "Confirmed in thread" : "Enter directly in thread";
  }
  const value = (answers[step.id] ?? "").trim();
  if (!value) {
    switch (step.kind) {
      case "choice":
        return "Choose an option";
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

/**
 * Multi-step input wizard for Actions with `steps.length > 0`.
 * Synchronizes a segmented progress bar, freely jumpable step list, and active step panel.
 * Secret steps direct the user to enter the value directly in the worker thread's native prompt.
 */
export function StepWizard({
  steps,
  environmentId,
  threadId,
  onSubmit,
  disabled,
  variant = "default",
}: {
  readonly steps: ReadonlyArray<ActionStep>;
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
  readonly onSubmit: (answers: Record<string, string>) => Promise<void>;
  readonly disabled?: boolean | undefined;
  readonly variant?: "default" | "orbit" | undefined;
}) {
  const navigate = useNavigate();
  const [stepIndex, setStepIndex] = useState(0);
  const [pickingChoice, setPickingChoice] = useState<string | null>(null);
  const [secretConfirmed, setSecretConfirmed] = useState<Record<string, boolean>>({});
  const [answers, setAnswers] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const s of steps) {
      if (s.kind !== "secret" && s.draft) {
        initial[s.id] = s.draft;
      }
    }
    return initial;
  });
  const advanceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (advanceTimerRef.current !== null) {
        clearTimeout(advanceTimerRef.current);
      }
    };
  }, []);

  const current = steps[stepIndex];
  const currentKind = current?.kind ?? null;
  const currentChoices = current?.kind === "choice" ? current.choices : undefined;

  const currentAnswer = current ? (answers[current.id] ?? "") : "";
  const isLast = stepIndex === steps.length - 1;
  const completedCount = steps.filter((s) => isStepDone(s, answers, secretConfirmed)).length;
  const allStepsComplete = steps.every((s) => isStepDone(s, answers, secretConfirmed));
  const hasUnconfirmedSecret = steps.some(
    (s) => s.kind === "secret" && !secretConfirmed[s.id],
  );
  const currentDone = current ? isStepDone(current, answers, secretConfirmed) : false;

  const goToStep = (nextIdx: number) => {
    if (advanceTimerRef.current !== null) {
      clearTimeout(advanceTimerRef.current);
      advanceTimerRef.current = null;
    }
    setPickingChoice(null);
    const clamped = Math.max(0, Math.min(steps.length - 1, nextIdx));
    setStepIndex(clamped);
  };

  const setAnswer = (stepId: string, val: string) => {
    setAnswers((prev) => ({ ...prev, [stepId]: val }));
  };

  const findNextUnansweredIndex = (
    nextAnswers: Record<string, string>,
    nextSecrets: Record<string, boolean>,
    fromIdx: number,
  ): number | null => {
    for (let i = fromIdx + 1; i < steps.length; i++) {
      const candidate = steps[i];
      if (candidate && !isStepDone(candidate, nextAnswers, nextSecrets)) {
        return i;
      }
    }
    for (let i = 0; i < fromIdx; i++) {
      const candidate = steps[i];
      if (candidate && !isStepDone(candidate, nextAnswers, nextSecrets)) {
        return i;
      }
    }
    return null;
  };

  const nextUnansweredIndex = findNextUnansweredIndex(answers, secretConfirmed, stepIndex);

  const pickWithFeedback = (value: string) => {
    if (!current || disabled || pickingChoice !== null) return;
    const nextAnswers = { ...answers, [current.id]: value };
    setAnswers(nextAnswers);
    setPickingChoice(value);

    const nextUnanswered = findNextUnansweredIndex(nextAnswers, secretConfirmed, stepIndex);
    advanceTimerRef.current = setTimeout(() => {
      advanceTimerRef.current = null;
      setPickingChoice(null);
      if (nextUnanswered !== null) {
        setStepIndex(nextUnanswered);
      } else if (stepIndex < steps.length - 1) {
        setStepIndex(stepIndex + 1);
      }
    }, 180);
  };

  const handleSubmitAll = async () => {
    if (disabled || !allStepsComplete) return;
    // Strip any secret step keys defensively so Echo never submits secret values.
    const sanitized: Record<string, string> = {};
    for (const s of steps) {
      if (s.kind === "secret") continue;
      const val = answers[s.id];
      if (val !== undefined) {
        sanitized[s.id] = val;
      }
    }
    await onSubmit(sanitized);
  };

  const handleContinueOrSubmit = () => {
    if (disabled) return;
    if (allStepsComplete && (isLast || nextUnansweredIndex === null)) {
      void handleSubmitAll();
      return;
    }
    if (currentDone && nextUnansweredIndex !== null) {
      goToStep(nextUnansweredIndex);
      return;
    }
    if (currentDone && stepIndex < steps.length - 1) {
      goToStep(stepIndex + 1);
    }
  };

  // Keyboard 1-9 selection for choice/confirm, plus Enter and Cmd/Ctrl+Enter to advance or submit
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || disabled) return;

      // Cmd/Ctrl+Enter advances or submits from anywhere in the wizard (outside open dialogs)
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
          handleContinueOrSubmit();
        }
        return;
      }

      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableOrModalActive(event.target)) return;

      if (event.key === "Enter") {
        if (event.target instanceof Element && event.target.closest(INTERACTIVE_ENTER_SELECTOR)) {
          return;
        }
        if (currentKind === "choice" && currentChoices && !currentDone) {
          const recommended = currentChoices.find((c) => c.recommended);
          if (recommended) {
            event.preventDefault();
            pickWithFeedback(recommended.label);
            return;
          }
        }
        if (currentDone || allStepsComplete) {
          event.preventDefault();
          handleContinueOrSubmit();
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
          pickWithFeedback(choice.label);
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
    handleContinueOrSubmit,
  ]);

  if (!current) return null;

  if (variant === "orbit") {
    const submitLabel =
      allStepsComplete && (isLast || nextUnansweredIndex === null)
        ? "Send"
        : isLast && currentDone && nextUnansweredIndex !== null
          ? "Next unanswered"
          : isLast
            ? "Send"
            : "Next";
    const submitDisabled =
      disabled ||
      (allStepsComplete && (isLast || nextUnansweredIndex === null)
        ? !allStepsComplete
        : isLast && currentDone && nextUnansweredIndex !== null
          ? false
          : isLast
            ? !allStepsComplete
            : !currentDone);

    return (
      <div className="flex flex-col gap-3" data-step-wizard-orbit="">
        {/* Compact clickable segmented progress bar */}
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
          <div className="flex items-center gap-1.5" role="tablist" aria-label="Wizard steps">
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
                  aria-label={`Step ${idx + 1}: ${step.heading}`}
                  title={`${idx + 1}. ${step.heading}`}
                  disabled={disabled}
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
            {current.heading ? (
              <>
                <span aria-hidden="true" className="mx-1.5 opacity-45">
                  ·
                </span>
                <strong className="font-medium text-foreground">{current.heading}</strong>
              </>
            ) : null}
          </span>
        </div>

        {/* Step question & muted help line */}
        <div className="space-y-1">
          <h3
            className="font-semibold tracking-[-0.018em] text-balance text-foreground"
            style={{
              fontSize: "clamp(1.02rem, calc(var(--u, 10px) * 2.2), 1.45rem)",
              lineHeight: 1.2,
            }}
          >
            {current.question}
          </h3>
          {current.help ? (
            <p
              className="leading-relaxed text-pretty text-muted-foreground"
              style={{ fontSize: "clamp(0.76rem, calc(var(--u, 10px) * 1.42), 0.92rem)" }}
            >
              {current.help}
            </p>
          ) : null}
        </div>

        {/* Step body */}
        {current.kind === "choice" && current.choices ? (
          <div className="flex flex-col gap-2" role="radiogroup" aria-label={current.question}>
            {current.choices.map((choice, idx) => {
              const isSelected = currentAnswer === choice.label;
              const isPicking = pickingChoice === choice.label;
              const isChecked = isPicking || isSelected;
              const showEnterHint = !currentDone && Boolean(choice.recommended);
              return (
                <button
                  key={choice.label}
                  type="button"
                  role="radio"
                  aria-checked={isChecked}
                  disabled={disabled}
                  onClick={() => pickWithFeedback(choice.label)}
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

                    {choice.hint && choice.hint !== choice.label ? (
                      <span className="block text-xs leading-relaxed text-muted-foreground">
                        {choice.hint}
                      </span>
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>
        ) : current.kind === "confirm" ? (
          <div className="flex flex-col gap-2" role="radiogroup" aria-label={current.question}>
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
              <AlertTitle>{current.secretLabel ?? "Secret required in thread"}</AlertTitle>
              <AlertDescription className="space-y-2.5">
                <p>
                  Echo never reads or stores secrets. Enter this value directly in the worker
                  thread, then confirm below.
                </p>
                {environmentId && threadId ? (
                  <div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        void navigate({
                          to: "/$environmentId/$threadId",
                          params: { environmentId, threadId },
                        })
                      }
                    >
                      <ExternalLinkIcon className="size-3.5" />
                      <span>Open thread to enter secret</span>
                    </Button>
                  </div>
                ) : null}
              </AlertDescription>
            </Alert>

            <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-border/70 bg-card px-3 py-2 text-xs text-foreground transition-colors hover:bg-accent/50">
              <Checkbox
                checked={Boolean(secretConfirmed[current.id])}
                onCheckedChange={(checked) =>
                  setSecretConfirmed((prev) => ({ ...prev, [current.id]: Boolean(checked) }))
                }
              />
              <span>I&apos;ve entered this secret in the thread</span>
            </label>
          </div>
        ) : current.kind === "text" ? (
          <div className="space-y-1.5">
            <Textarea
              rows={3}
              disabled={disabled}
              placeholder={current.placeholder ?? "Write your answer…"}
              value={currentAnswer}
              onChange={(e) => setAnswer(current.id, e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && (currentDone || allStepsComplete)) {
                  e.preventDefault();
                  handleContinueOrSubmit();
                }
              }}
            />
            {current.draft ? (
              <p className="text-2xs text-muted-foreground">
                Prefilled from draft. Edit as needed before continuing.
              </p>
            ) : null}
          </div>
        ) : (
          <div>
            <Input
              disabled={disabled}
              placeholder={current.placeholder ?? "Enter value…"}
              value={currentAnswer}
              onChange={(e) => setAnswer(current.id, e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (currentDone || allStepsComplete)) {
                  e.preventDefault();
                  handleContinueOrSubmit();
                }
              }}
            />
          </div>
        )}

        {/* Compact Orbit step controls */}
        <div className="flex items-center justify-between gap-2 pt-0.5">
          <div>
            {stepIndex > 0 ? (
              <Button
                variant="ghost-muted"
                size="sm"
                disabled={Boolean(disabled)}
                onClick={() => goToStep(stepIndex - 1)}
              >
                <ArrowLeftIcon className="size-3.5" />
                <span>Back</span>
              </Button>
            ) : isLast && !allStepsComplete && hasUnconfirmedSecret ? (
              <span className="text-2xs text-muted-foreground">Confirm secret step first</span>
            ) : null}
          </div>

          <Button size="sm" disabled={Boolean(submitDisabled)} onClick={handleContinueOrSubmit}>
            <span>{submitLabel}</span>
            {!submitDisabled ? (
              <Kbd
                variant="outline"
                className="border-current/25 bg-current/10 text-[10px] text-current"
              >
                Enter
              </Kbd>
            ) : null}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
      {/* Compact segmented progress bar + single progress counter */}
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
                disabled={disabled}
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
                        "truncate text-xs font-medium",
                        isNow || done ? "text-foreground" : "text-muted-foreground",
                      )}
                    >
                      {step.heading}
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

      {/* Active Step panel */}
      <div className="space-y-3.5 p-4 sm:p-5">
        <div className="space-y-1">
          <h3 className="text-base leading-snug font-semibold tracking-[-0.012em] text-balance text-foreground">
            {current.question}
          </h3>
          {current.help ? (
            <p className="text-xs leading-relaxed text-pretty text-muted-foreground">
              {current.help}
            </p>
          ) : null}
        </div>

        {current.kind === "choice" && current.choices ? (
          <div className="space-y-1.5 pt-0.5" role="radiogroup" aria-label={current.question}>
            {current.choices.map((choice, idx) => {
              const isSelected = currentAnswer === choice.label;
              const isPicking = pickingChoice === choice.label;
              const isChecked = isPicking || isSelected;
              return (
                <button
                  key={choice.label}
                  type="button"
                  role="radio"
                  aria-checked={isChecked}
                  disabled={disabled}
                  onClick={() => pickWithFeedback(choice.label)}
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
                    {choice.hint && choice.hint !== choice.label ? (
                      <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                        {choice.hint}
                      </span>
                    ) : null}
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
          <div className="space-y-1.5 pt-0.5" role="radiogroup" aria-label={current.question}>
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
              <AlertTitle>{current.secretLabel ?? "Secret required in thread"}</AlertTitle>
              <AlertDescription className="space-y-2.5">
                <p>
                  Echo never reads, collects, or stores secrets. Enter this value directly in the
                  worker thread&apos;s secret prompt, then confirm below.
                </p>
                {environmentId && threadId ? (
                  <div>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        void navigate({
                          to: "/$environmentId/$threadId",
                          params: { environmentId, threadId },
                        })
                      }
                    >
                      <ExternalLinkIcon className="size-3.5" />
                      <span>Open thread to enter secret</span>
                    </Button>
                  </div>
                ) : null}
              </AlertDescription>
            </Alert>

            <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-border/70 bg-card px-3 py-2.5 text-xs text-foreground transition-colors hover:bg-accent/50">
              <Checkbox
                checked={Boolean(secretConfirmed[current.id])}
                onCheckedChange={(checked) =>
                  setSecretConfirmed((prev) => ({ ...prev, [current.id]: Boolean(checked) }))
                }
              />
              <span>I&apos;ve entered this secret in the thread</span>
            </label>
          </div>
        ) : current.kind === "text" ? (
          <div className="space-y-1.5 pt-0.5">
            <Textarea
              rows={4}
              placeholder={current.placeholder ?? "Write your answer…"}
              value={currentAnswer}
              onChange={(e) => setAnswer(current.id, e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && (currentDone || allStepsComplete)) {
                  e.preventDefault();
                  handleContinueOrSubmit();
                }
              }}
            />
            {current.draft ? (
              <p className="text-2xs text-muted-foreground">
                Prefilled from draft. Edit as needed before continuing.
              </p>
            ) : null}
          </div>
        ) : (
          <div className="pt-0.5">
            <Input
              placeholder={current.placeholder ?? "Enter value…"}
              value={currentAnswer}
              onChange={(e) => setAnswer(current.id, e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (currentDone || allStepsComplete)) {
                  e.preventDefault();
                  handleContinueOrSubmit();
                }
              }}
            />
          </div>
        )}
      </div>

      {/* Consistent aligned footer bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-muted px-4 py-3">
        <div className="flex items-center gap-3">
          <Button
            variant="outline"
            size="sm"
            disabled={stepIndex === 0 || disabled}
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

        <div className="flex items-center gap-2">
          {allStepsComplete && (isLast || nextUnansweredIndex === null) ? (
            <Button
              size="sm"
              disabled={!allStepsComplete || disabled}
              onClick={() => void handleSubmitAll()}
            >
              {steps.length === 1 ? "Submit answer" : `Submit all ${steps.length} answers`}
            </Button>
          ) : isLast && currentDone && nextUnansweredIndex !== null ? (
            <Button size="sm" disabled={disabled} onClick={handleContinueOrSubmit}>
              Next unanswered
            </Button>
          ) : isLast ? (
            <Button
              size="sm"
              disabled={!allStepsComplete || disabled}
              onClick={() => void handleSubmitAll()}
            >
              {steps.length === 1 ? "Submit answer" : `Submit all ${steps.length} answers`}
            </Button>
          ) : (
            <Button
              size="sm"
              disabled={!currentDone || disabled}
              onClick={handleContinueOrSubmit}
            >
              Continue
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
