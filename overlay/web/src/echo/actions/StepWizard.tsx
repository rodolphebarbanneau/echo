import type { ActionStep, EnvironmentId, ThreadId } from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  CheckIcon,
  ExternalLinkIcon,
  KeyRoundIcon,
  SparklesIcon,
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

function stepPreviewText(
  step: ActionStep,
  answers: Record<string, string>,
  secretConfirmed: Record<string, boolean>,
): string {
  if (step.kind === "secret") {
    return secretConfirmed[step.id] ? "Entered in T3 Code" : "Enter directly in T3 Code";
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
 * Multi-step input wizard for Actions with `steps.length > 0` (Spec 6.2).
 * Synchronizes a segmented progress bar, clickable step overview, and active step panel.
 * Hands `secret` steps directly to T3 Code's native secret prompt on the worker —
 * Echo NEVER reads, collects, or stores secret values (Invariant I9).
 */
export function StepWizard({
  steps,
  environmentId,
  threadId,
  onSubmit,
  disabled,
}: {
  readonly steps: ReadonlyArray<ActionStep>;
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
  readonly onSubmit: (answers: Record<string, string>) => Promise<void>;
  readonly disabled?: boolean | undefined;
}) {
  const navigate = useNavigate();
  const [stepIndex, setStepIndex] = useState(0);
  const [highestReached, setHighestReached] = useState(0);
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
  if (!current) return null;

  const currentAnswer = answers[current.id] ?? "";
  const isLast = stepIndex === steps.length - 1;
  const completedCount = steps.filter((s) => isStepDone(s, answers, secretConfirmed)).length;
  const canAdvance = current.kind === "secret" || currentAnswer.trim().length > 0;
  const allNonSecretAnswered = steps.every(
    (s) => s.kind === "secret" || (answers[s.id] ?? "").trim().length > 0,
  );

  const goToStep = (nextIdx: number) => {
    if (advanceTimerRef.current !== null) {
      clearTimeout(advanceTimerRef.current);
      advanceTimerRef.current = null;
    }
    setPickingChoice(null);
    const clamped = Math.max(0, Math.min(steps.length - 1, nextIdx));
    setStepIndex(clamped);
    setHighestReached((prev) => Math.max(prev, clamped));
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

  const pickWithFeedback = (value: string) => {
    if (disabled || pickingChoice !== null) return;
    const nextAnswers = { ...answers, [current.id]: value };
    setAnswers(nextAnswers);
    setPickingChoice(value);

    const nextUnanswered = findNextUnansweredIndex(nextAnswers, secretConfirmed, stepIndex);
    advanceTimerRef.current = setTimeout(() => {
      advanceTimerRef.current = null;
      setPickingChoice(null);
      if (nextUnanswered !== null) {
        setStepIndex(nextUnanswered);
        setHighestReached((prev) => Math.max(prev, nextUnanswered));
      } else if (stepIndex < steps.length - 1) {
        const nextIdx = stepIndex + 1;
        setStepIndex(nextIdx);
        setHighestReached((prev) => Math.max(prev, nextIdx));
      }
    }, 180);
  };

  const handleSubmitAll = async () => {
    if (disabled || !allNonSecretAnswered) return;
    // Strip any secret step keys defensively (Invariant I9: Echo never stores secret values).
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
    if (!canAdvance || disabled) return;
    if (isLast) {
      void handleSubmitAll();
    } else {
      goToStep(stepIndex + 1);
    }
  };

  // Keyboard 1/2/3 selection for `choice` and `confirm` steps when no input/dialog has focus
  useEffect(() => {
    if (current.kind !== "choice" && current.kind !== "confirm") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableOrModalActive(event.target)) return;
      const num = Number.parseInt(event.key, 10);
      if (Number.isNaN(num) || num < 1) return;

      if (current.kind === "choice" && current.choices) {
        const choice = current.choices[num - 1];
        if (choice && num <= 3) {
          event.preventDefault();
          pickWithFeedback(choice.label);
        }
      } else if (current.kind === "confirm") {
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
  });

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
      {/* Top segmented progress bar */}
      <div className="flex gap-1 px-4 pt-3.5" aria-hidden="true">
        {steps.map((step, idx) => {
          const done = isStepDone(step, answers, secretConfirmed);
          const isNow = idx === stepIndex;
          return (
            <span
              key={step.id}
              className={cn(
                "h-1 flex-1 rounded-full transition-colors duration-200",
                isNow ? "bg-primary" : done ? "bg-muted-foreground/70" : "bg-border",
              )}
            />
          );
        })}
      </div>

      {/* Step progress summary bar */}
      <div className="flex items-center justify-between gap-2 border-b border-border/70 px-4 pt-2.5 pb-3 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 font-medium text-muted-foreground tabular-nums">
            Step <strong className="text-foreground">{stepIndex + 1}</strong> of {steps.length}
          </span>
          <span aria-hidden="true" className="text-muted-foreground/40">
            ·
          </span>
          <span className="truncate text-muted-foreground">{current.heading}</span>
        </div>
        <span className="shrink-0 text-muted-foreground tabular-nums">
          {completedCount}/{steps.length} answered
        </span>
      </div>

      {/* Compact clickable Step Overview list */}
      <ol className="divide-y divide-border/60 border-b border-border/70 bg-muted/15">
        {steps.map((step, idx) => {
          const done = isStepDone(step, answers, secretConfirmed);
          const isNow = idx === stepIndex;
          const canJump = done || isNow || idx <= highestReached;
          const preview = stepPreviewText(step, answers, secretConfirmed);

          return (
            <li key={step.id}>
              <button
                type="button"
                disabled={!canJump}
                onClick={() => goToStep(idx)}
                className={cn(
                  "flex w-full items-center gap-3 px-4 py-2 text-left transition-colors",
                  isNow && "bg-accent/50",
                  canJump && !isNow && "cursor-pointer hover:bg-accent/35",
                  !canJump && "cursor-default opacity-55",
                )}
              >
                <span
                  className={cn(
                    "inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-medium tabular-nums transition-colors",
                    done
                      ? "bg-success/15 text-success-foreground"
                      : isNow
                        ? "border-2 border-primary bg-primary/10 font-semibold text-primary"
                        : "border border-border bg-background text-muted-foreground",
                  )}
                >
                  {done ? <CheckIcon className="size-3 stroke-[2.5]" /> : idx + 1}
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
                        done ? "text-muted-foreground" : "text-muted-foreground/65",
                        step.kind === "value" && done && "font-mono text-[11px]",
                      )}
                    >
                      {preview}
                    </span>
                  </span>
                </span>

                {isNow ? (
                  <span className="shrink-0 text-[11px] font-medium text-primary">Active</span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ol>

      {/* Active Step panel */}
      <div className="space-y-3.5 p-4 sm:p-5">
        <div className="space-y-1">
          <p className="text-xs font-medium text-muted-foreground">{current.heading}</p>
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
          <div className="space-y-2 pt-0.5" role="radiogroup" aria-label={current.question}>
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
                    "group flex w-full cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-all focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-60",
                    isPicking
                      ? "border-primary bg-primary/[0.1] ring-2 ring-primary/25"
                      : isSelected || choice.recommended
                        ? "border-primary/40 bg-primary/[0.04] hover:bg-primary/[0.08]"
                        : "border-border bg-background hover:bg-accent/50",
                  )}
                >
                  <span
                    className={cn(
                      "flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors",
                      isChecked
                        ? "border-primary bg-primary"
                        : "border-foreground/35 bg-background group-hover:border-foreground/60",
                    )}
                  >
                    {isChecked ? (
                      <span className="size-1.5 rounded-full bg-primary-foreground" />
                    ) : null}
                  </span>

                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-foreground">{choice.label}</span>
                      {choice.recommended ? (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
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

                  {idx < 3 ? <Kbd variant="outline">{idx + 1}</Kbd> : null}
                </button>
              );
            })}
          </div>
        ) : current.kind === "confirm" ? (
          <div className="space-y-2 pt-0.5" role="radiogroup" aria-label={current.question}>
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
                    "group flex w-full cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-all focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-60",
                    isPicking
                      ? "border-primary bg-primary/[0.1] ring-2 ring-primary/25"
                      : isSelected
                        ? "border-primary/45 bg-primary/[0.05]"
                        : "border-border bg-background hover:bg-accent/50",
                  )}
                >
                  <span
                    className={cn(
                      "flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors",
                      isChecked
                        ? "border-primary bg-primary"
                        : "border-foreground/35 bg-background group-hover:border-foreground/60",
                    )}
                  >
                    {isChecked ? (
                      <span className="size-1.5 rounded-full bg-primary-foreground" />
                    ) : null}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-foreground">{item.label}</span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">{item.hint}</span>
                  </span>
                  <Kbd variant="outline">{item.keyNum}</Kbd>
                </button>
              );
            })}
          </div>
        ) : current.kind === "secret" ? (
          <div className="space-y-3 pt-0.5">
            <Alert variant="warning" controlAlignment="first-line">
              <KeyRoundIcon className="size-4" />
              <AlertTitle>{current.secretLabel ?? "Secret required on worker"}</AlertTitle>
              <AlertDescription className="space-y-2.5">
                <p>
                  Echo never reads, collects, or stores secrets (Invariant I9). Enter this value
                  directly in T3 Code&apos;s native secret prompt on the worker thread.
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
                      <span>Open native secret prompt in T3 Code</span>
                    </Button>
                  </div>
                ) : null}
              </AlertDescription>
            </Alert>

            <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-border bg-muted/20 px-3 py-2.5 text-xs text-foreground transition-colors hover:bg-muted/35">
              <Checkbox
                checked={Boolean(secretConfirmed[current.id])}
                onCheckedChange={(checked) =>
                  setSecretConfirmed((prev) => ({ ...prev, [current.id]: Boolean(checked) }))
                }
              />
              <span>Entered in T3 Code</span>
            </label>
          </div>
        ) : current.kind === "text" ? (
          <div className="space-y-1.5 pt-0.5">
            <Textarea
              rows={4}
              placeholder={current.placeholder ?? "Write your answer..."}
              value={currentAnswer}
              onChange={(e) => setAnswer(current.id, e.target.value)}
            />
            {current.draft ? (
              <p className="text-[11px] text-muted-foreground">
                Prefilled from draft — edit as needed before continuing.
              </p>
            ) : null}
          </div>
        ) : (
          <div className="pt-0.5">
            <Input
              placeholder={current.placeholder ?? "Enter value..."}
              value={currentAnswer}
              onChange={(e) => setAnswer(current.id, e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && canAdvance) {
                  e.preventDefault();
                  handleContinueOrSubmit();
                }
              }}
            />
          </div>
        )}
      </div>

      {/* Footer controls */}
      <div className="flex items-center justify-between gap-3 border-t border-border/70 bg-muted/20 px-4 py-3">
        <Button
          variant="outline"
          size="sm"
          disabled={stepIndex === 0 || disabled}
          onClick={() => goToStep(stepIndex - 1)}
        >
          Back
        </Button>

        <span className="text-xs text-muted-foreground tabular-nums">
          Step {stepIndex + 1} / {steps.length}
        </span>

        {isLast ? (
          <Button
            size="sm"
            disabled={!allNonSecretAnswered || disabled}
            onClick={() => void handleSubmitAll()}
          >
            {steps.length === 1 ? "Submit answer" : `Submit all ${steps.length} answers`}
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={!canAdvance || disabled}
            onClick={handleContinueOrSubmit}
          >
            Continue
          </Button>
        )}
      </div>
    </div>
  );
}
