import type { GoalCloseMode, GoalReview, GoalStatus } from "@echo/contracts";

// Mirrors the store's reconciliation when the user changes a completion rule.
export function nextGoalStatus(review: GoalReview, mode: GoalCloseMode): GoalStatus {
  if (review.status === "paused" || mode === review.closeMode) return review.status;
  if (mode === "standing") return "active";
  if (mode === "manual") return review.status;
  return review.checks.length && review.checks.every((check) => check.met) ? "achieved" : "active";
}

export function completionDescription(review: GoalReview) {
  switch (review.closeMode) {
    case "all_checks":
      return (
        "Echo closes this Goal when it has at least one active check and all active checks are met. Proposals don’t count." +
        (review.status === "paused" ? " Echo checks progress when you resume." : "")
      );
    case "standing":
      return "Standing Goals stay open. Switching an achieved Goal to Standing reactivates it.";
    case "manual":
      return "You decide when to close this Goal, even after every check is met.";
  }
}
