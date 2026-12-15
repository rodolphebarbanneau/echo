import type { ActionStep, ActionStepChoice } from "@echo/contracts";

export type StepDraft = { readonly text: string; readonly selected?: string };
export type StepDrafts = Record<string, StepDraft>;

/** A generated ordinal is already visible in the step indicator. Use the
 * actual question so readers can find a particular decision in a group. */
export function stepTitle(step: ActionStep): string {
  const heading = step.heading.trim();
  return !heading || /^Question\s+\d+$/iu.test(heading) ? step.question : heading;
}

export function choiceValue(choice: ActionStepChoice) {
  return choice.value ?? choice.label;
}

export function acceptsStepText(step: ActionStep) {
  return (
    step.kind === "text" ||
    step.kind === "value" ||
    (step.kind === "choice" && step.allowCustomAnswer !== false)
  );
}

export function initialStepDrafts(steps: readonly ActionStep[]): StepDrafts {
  const drafts: StepDrafts = Object.create(null);
  for (const step of steps) {
    if (step.draft === undefined) continue;
    if (
      step.kind === "choice" &&
      step.choices?.some((choice) => choiceValue(choice) === step.draft)
    ) {
      drafts[step.id] = { text: "", selected: step.draft };
    } else if (acceptsStepText(step)) {
      drafts[step.id] = { text: step.draft };
    }
  }
  return drafts;
}

// Keep an option as a fallback while editing. Only the effective answer goes to
// the worker. Option values, unlike custom choice text, must round-trip exactly.
export function stepAnswers(
  steps: readonly ActionStep[],
  drafts: StepDrafts,
): Record<string, string> {
  const answers: Record<string, string> = Object.create(null);
  for (const step of steps) {
    if (!Object.hasOwn(drafts, step.id)) continue;
    const draft = drafts[step.id]!;
    if (acceptsStepText(step) && draft.text.trim()) {
      answers[step.id] = step.kind === "choice" ? draft.text.trim() : draft.text;
    } else if (draft.selected !== undefined) {
      if (step.kind === "confirm" && (draft.selected === "yes" || draft.selected === "no")) {
        answers[step.id] = draft.selected;
      } else if (
        step.kind === "choice" &&
        step.choices?.some((choice) => choiceValue(choice) === draft.selected)
      ) {
        answers[step.id] = draft.selected;
      }
    }
  }
  return answers;
}

export function isStepDone(
  step: ActionStep,
  answers: Record<string, string>,
  secretConfirmed: ReadonlySet<string>,
): boolean {
  return step.kind === "secret" ? secretConfirmed.has(step.id) : Object.hasOwn(answers, step.id);
}

export function nextUnanswered(
  steps: readonly ActionStep[],
  index: number,
  answers: Record<string, string>,
  secretConfirmed: ReadonlySet<string>,
): number | null {
  for (let offset = 1; offset < steps.length; offset++) {
    const next = (index + offset) % steps.length;
    if (!isStepDone(steps[next]!, answers, secretConfirmed)) return next;
  }
  return null;
}
