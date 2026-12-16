import type { Goal, GoalCheck, GoalCheckId, GoalId, GoalReview } from "@echo/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  describeGoalLoop,
  formatLoopScheduleLabel,
  validateCronExpression,
  formatActivityBreakdown,
} from "./GoalView.logic";
import { createGoalDraftStore } from "./goalDraftStore";
import { completionDescription, nextGoalStatus } from "./goalCompletionLogic";
import {
  runFeedback,
  statusFeedback,
  verificationNotice,
  verificationRestriction,
  verificationSummary,
} from "./goalFeedback";

const review: GoalReview = {
  id: "guide" as GoalId,
  title: "Review",
  status: "active",
  closeMode: "manual",
  checks: [],
};
const check = { id: "check" as GoalCheckId, text: "Guide", met: true };

describe("Goal presentation", () => {
  it("uses clock slots when a step does not divide the field", () => {
    for (const [expression, expected] of [
      ["*/45 * * * *", "At :00 and :45 each hour"],
      ["*/61 * * * *", "At :00 each hour"],
      ["0 */5 * * *", "At 00:00, 05:00, 10:00, 15:00 and 20:00 each day"],
      ["7 */13 * * *", "At 00:07 and 13:07 each day"],
      ["7 */32 * * *", "At 00:07 each day"],
      ["7 */4 * * *", "Every 4 hours at :07"],
      ["0 1-3,6 * * *", "Cron: 0 1-3,6 * * *"],
      ["*/15 * * * *", "Every 15 minutes"],
    ] as const) {
      expect(validateCronExpression(expression)).toMatchObject({ ok: true, summary: expected });
      expect(formatLoopScheduleLabel(expression)).toBe(expected);
    }
    expect(validateCronExpression("*/0 * * * *").ok).toBe(false);
  });

  it("predicts immediate changes without treating manual or paused Goals as automatically achieved", () => {
    expect(nextGoalStatus(review, "all_checks")).toBe("active");
    const complete = { ...review, checks: [check] };
    expect(nextGoalStatus(complete, "all_checks")).toBe("achieved");
    expect(nextGoalStatus({ ...complete, status: "paused" }, "all_checks")).toBe("paused");
    expect(nextGoalStatus({ ...complete, status: "achieved" }, "standing")).toBe("active");
    expect(nextGoalStatus({ ...review, status: "achieved" }, "all_checks")).toBe("active");
    expect(nextGoalStatus({ ...complete, closeMode: "all_checks" }, "manual")).toBe("active");
    expect(
      completionDescription({ ...review, status: "paused", closeMode: "all_checks" }),
    ).toContain("resume");
  });

  it("keeps schedule preferences separate from eligibility", () => {
    for (const status of ["active", "paused", "achieved"] as const) {
      for (const loopEnabled of [true, false]) {
        const settings = { status, loopEnabled, loopSchedule: null };
        expect(describeGoalLoop(settings).active).toBe(status === "active" && loopEnabled);
        expect(describeGoalLoop(settings, true).active).toBe(false);
        if (status === "paused")
          expect(describeGoalLoop(settings).description).toContain("Running threads may continue");
      }
    }
    expect(statusFeedback({ status: "achieved" } as Goal)).toBe("Goal achieved");
    expect(runFeedback({ triggered: true }).title).toBe("Run requested");
    expect(runFeedback({ triggered: false, goalStatus: "achieved" }).title).toBe("Goal achieved");
    expect(runFeedback({ triggered: false }).title).toBe("No additional run requested");
    expect(runFeedback({ triggered: false, goalStatus: "paused" }).title).toBe("Goal paused");
  });

  it("keeps verification outcomes distinct from verdicts", () => {
    const human = { met: false, heldOpen: false, decider: "human" } as GoalCheck;
    const passed = { outcome: "passed", evidenceChanged: false } as const;
    expect(verificationRestriction({ status: "paused" } as Goal, false, true)).toContain(
      "Goal paused",
    );
    expect(verificationNotice({ ...human, verification: passed }).text).toContain(
      "You still decide",
    );
    expect(verificationNotice({ ...human, heldOpen: true, verification: passed }).text).toContain(
      "held open",
    );
    expect(verificationNotice(human).outcome).toBe("unconfirmed");
    const outcomes = [
      "passed",
      "failed",
      "unapproved",
      "stale",
      "inconclusive",
      "unavailable",
      "unattempted",
    ] as const;
    expect(verificationSummary(outcomes.map((outcome) => ({ outcome, text: "" })))).toBe(
      "1 passed · 1 failed · 1 skipped · 1 changed · 1 inconclusive · 1 unavailable · 1 not attempted",
    );
    expect(
      formatActivityBreakdown(
        ["finished_unproven", "open", "working", "stopped"],
        [human, human, human, human],
      ).label,
    ).toBe("1 under way · 1 stopped · 2 for your review");
  });

  it("keeps failed drafts keyed by field and Goal, including retyping the original value during a save", () => {
    const store = createGoalDraftStore();
    store.edit("a:title", "Draft");
    const first = store.read("a:title");
    store.finish("a:title", first, false);
    expect(store.read("a:title")?.error).toBeTruthy();
    store.edit("a:title", "Draft");
    store.edit("b:title", "Other");
    store.finish("a:title", first, true);
    expect(store.read("a:title")?.value).toBe("Draft");
    store.finish("a:title", store.read("a:title"), true);
    expect(store.read("a:title")).toBeUndefined();
    expect(store.read("b:title")?.value).toBe("Other");
  });
});
