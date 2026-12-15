import type { ActionStep } from "@echo/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  acceptsStepText,
  initialStepDrafts,
  nextUnanswered,
  stepAnswers,
  stepTitle,
} from "./actionSteps";

const split: ActionStep = {
  id: "split",
  kind: "choice",
  heading: "Traffic",
  question: "How much traffic?",
  choices: [{ label: "10%" }, { label: "25%", value: " p25 " }],
};

describe("Action input steps", () => {
  it("keeps grouped worker questions identifiable and maps every answer to its own id", () => {
    const steps = Array.from({ length: 4 }, (_, n): ActionStep => ({
      id: `item_abc${n}`,
      kind: "text",
      heading: `Question ${n + 1}`,
      question: `Quel sujet voulez-vous aborder le jour ${n + 1} ?`,
    }));
    expect(steps.map(stepTitle)).toEqual(steps.map((step) => step.question));
    expect(stepTitle(split)).toBe(split.heading);
    const answers = stepAnswers(steps, {
      item_abc0: { text: "Planning" },
      item_abc2: { text: "Pitch" },
      item_abc3: { text: "Revue" },
    });
    expect(answers).toEqual({ item_abc0: "Planning", item_abc2: "Pitch", item_abc3: "Revue" });
    expect(nextUnanswered(steps, 3, answers, new Set())).toBe(1);
  });
  it("uses a typed override and falls back to the exact selected value when cleared", () => {
    const steps = [split];
    expect(acceptsStepText(split)).toBe(true);
    expect(stepAnswers(steps, { split: { text: " 15% ", selected: " p25 " } })).toEqual({
      split: "15%",
    });
    expect(stepAnswers(steps, { split: { text: "  ", selected: " p25 " } })).toEqual({
      split: " p25 ",
    });
    expect(stepAnswers(steps, { split: { text: "" } })).toEqual({});
    expect(stepAnswers(steps, { split: { text: "", selected: "10%" } })).toEqual({ split: "10%" });
  });

  it("does not allow a draft to bypass a fixed list or make a confirmation", () => {
    const fixed = { ...split, allowCustomAnswer: false, draft: "15%" };
    const confirm: ActionStep = { ...split, id: "publish", kind: "confirm", draft: "yes" };
    expect(acceptsStepText(fixed)).toBe(false);
    expect(acceptsStepText(confirm)).toBe(false);
    expect(initialStepDrafts([fixed, confirm])).toEqual({});
    expect(
      stepAnswers([fixed, confirm], {
        split: { text: "15%", selected: "unknown" },
        publish: { text: "yes" },
      }),
    ).toEqual({});
    expect(
      stepAnswers([fixed, confirm], {
        split: { text: "15%", selected: " p25 " },
        publish: { text: "", selected: "no" },
      }),
    ).toEqual({ split: " p25 ", publish: "no" });
  });

  it("skips answered steps, wraps to remaining questions and never submits a secret", () => {
    const value: ActionStep = { ...split, id: "minutes", kind: "value", draft: "20m" };
    const secret: ActionStep = { ...split, id: "token", kind: "secret", draft: "private" };
    const steps = [split, value, secret];
    const drafts = initialStepDrafts(steps);
    expect(drafts).toEqual({ minutes: { text: "20m" } });
    const answers = stepAnswers(steps, { ...drafts, token: { text: "private" } });
    expect(answers).toEqual({ minutes: "20m" });
    expect(nextUnanswered(steps, 0, answers, new Set())).toBe(2);
    expect(nextUnanswered(steps, 2, answers, new Set())).toBe(0);
    expect(nextUnanswered(steps, 0, answers, new Set(["token"]))).toBeNull();
  });

  it("preserves multiline text and opaque question IDs", () => {
    const text: ActionStep = { ...split, kind: "text", id: "__proto__", draft: "A\n  B" };
    const answers = stepAnswers([text], initialStepDrafts([text]));
    expect(Object.entries(answers)).toEqual([["__proto__", "A\n  B"]]);
  });
});
