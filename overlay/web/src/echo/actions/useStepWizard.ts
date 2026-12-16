import { collapseActionWhitespace, isPublicActionStep, type Action } from "@echo/contracts";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type { useActionDrafts } from "./ActionReply";
import { acceptsStepText, isStepDone, nextUnanswered } from "./actionSteps";

/** The question panel and the docked composer advance the same step and submit
 * the same answer map, including when a user switches between layouts. */
export function useStepWizard(
  action: Action | null,
  drafts: ReturnType<typeof useActionDrafts>,
  navigationDisabled: boolean,
  onSubmit: (action: Action, answers: Record<string, string>) => Promise<void>,
  waitingForFacts = false,
) {
  const disabled = navigationDisabled || waitingForFacts;
  const steps = action?.steps ?? [];
  const { setStepIndex, steps: answers, stepDrafts, setStepDrafts } = drafts;
  // Enrichment can replace a multi-step request with a shorter form.
  const stepIndex = Math.min(drafts.stepIndex, Math.max(0, steps.length - 1));
  const [secretConfirmed, setSecretConfirmed] = useState<ReadonlySet<string>>(() => new Set());
  const [pickingChoice, setPickingChoice] = useState<string | null>(null);
  const current = steps[stepIndex];
  const questionId = useId();
  const questionRef = useRef<HTMLHeadingElement>(null);
  const previousStep = useRef(stepIndex);
  useEffect(() => {
    if (previousStep.current === stepIndex) return;
    previousStep.current = stepIndex;
    // The composer stays focused between questions. Keep the new question,
    // rather than the previous answer, above the dock on narrow screens.
    questionRef.current?.scrollIntoView({ block: "nearest" });
  }, [stepIndex]);
  const currentDone = current !== undefined && isStepDone(current, answers, secretConfirmed);
  const next = nextUnanswered(steps, stepIndex, answers, secretConfirmed);
  const allStepsComplete = currentDone && next === null;
  const isLast = stepIndex === steps.length - 1;
  const canContinue = !disabled && currentDone && pickingChoice === null;
  const goToStep = (index: number) => {
    setPickingChoice(null);
    setStepIndex(index);
  };
  const pickWithFeedback = (selected: string) => {
    if (!current || disabled || pickingChoice !== null) return;
    setStepDrafts((prev) => ({ ...prev, [current.id]: { text: "", selected } }));
    setPickingChoice(selected);
  };

  const advanceAfterPick = useEffectEvent((index: number) => setStepIndex(index));
  // Give an explicit pick a short visual beat. A pick may advance, never submit.
  // Typing, switching to Ask, navigating or unmounting cancels the advance.
  useEffect(() => {
    if (pickingChoice === null) return;
    const timer = setTimeout(() => {
      setPickingChoice(null);
      if (disabled) return;
      if (next !== null) advanceAfterPick(next);
      else if (!isLast) advanceAfterPick(stepIndex + 1);
    }, 180);
    return () => clearTimeout(timer);
  }, [pickingChoice, disabled, next, isLast, stepIndex]);

  const advance = async () => {
    if (!action || !canContinue) return;
    if (next !== null) goToStep(next);
    else await onSubmit(action, answers);
  };
  const draft =
    current && Object.hasOwn(stepDrafts, current.id) ? stepDrafts[current.id] : undefined;
  const editor =
    current && acceptsStepText(current)
      ? {
          id: current.id,
          waitingForFacts,
          questionId,
          text: draft?.text ?? "",
          placeholder:
            current.placeholder ??
            (current.kind === "choice"
              ? draft?.selected !== undefined
                ? "Type your own answer, or leave this blank to use the selected option"
                : "Choose an option or type your own answer…"
              : current.kind === "value"
                ? "Enter a value…"
                : "Write your answer…"),
          edit: (text: string) => {
            setPickingChoice(null);
            setStepDrafts((prev) => ({ ...prev, [current.id]: { ...prev[current.id], text } }));
          },
          onFocus: () => {
            setPickingChoice(null);
            questionRef.current?.scrollIntoView({ block: "nearest" });
          },
          back: stepIndex > 0 ? () => goToStep(stepIndex - 1) : null,
          canContinue,
          advance,
          allStepsComplete,
        }
      : null;
  return {
    steps,
    questionId,
    questionRef,
    questionIsTitle:
      steps.length === 1 &&
      current !== undefined &&
      isPublicActionStep(current) &&
      (collapseActionWhitespace(current.question) === collapseActionWhitespace(action?.ask ?? "") ||
        ((action?.source === "t3_request" || action?.source === "t3_workflow") &&
          collapseActionWhitespace(action.ask).endsWith(
            ` · ${collapseActionWhitespace(current.question)}`,
          ))),
    stepIndex,
    current,
    answers,
    currentDone,
    isLast,
    allStepsComplete,
    disabled,
    navigationDisabled,
    secretConfirmed,
    setSecretConfirmed,
    pickWithFeedback,
    pickingChoice,
    goToStep,
    advance,
    canContinue,
    editor,
    cancelPick: () => setPickingChoice(null),
  };
}
