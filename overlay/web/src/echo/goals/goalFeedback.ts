import type { CheckVerification, Goal, GoalCheck, GoalRunResult } from "@echo/contracts";

export function runFeedback(result: GoalRunResult) {
  switch (result.outcome) {
    case "queued_behind_turn":
      return {
        title: "Run requested",
        description: "Queued behind another turn. See recent Goal activity for updates.",
      };
    case "already_achieved":
      return { title: "Goal already achieved", description: "No additional run requested." };
    case "achieved_during_verification":
      return {
        title: "Goal achieved",
        description: "The Goal closed during verification. No additional run requested.",
      };
    case "automation_paused":
      return {
        title: "Automation paused",
        description: "No run requested. Resume workspace automation first.",
      };
    case "loop_disabled":
      return {
        title: "Loop is off",
        description: "No run requested. Enable the loop to run a review.",
      };
    case "space_inactive":
      return {
        title: "Space unavailable",
        description: "No run requested. The Space must be active.",
      };
    case "goal_deleted":
      return { title: "Goal no longer available", description: "No run requested." };
  }
  if (result.triggered) {
    return {
      title: "Run requested",
      description: "See recent Goal activity for updates. Other work may still be running.",
    };
  }
  return {
    title:
      result.goalStatus === "achieved"
        ? "Goal achieved"
        : result.goalStatus === "paused"
          ? "Goal paused"
          : "No additional run requested",
    description:
      result.goalStatus && result.goalStatus !== "active"
        ? "No additional run requested."
        : "Check the current Goal and Space status in Echo.",
  };
}

export function statusFeedback(goal: Goal) {
  if (goal.status === "achieved") return "Goal achieved";
  if (goal.status === "paused") return "Goal paused";
  return goal.loopEnabled ? "Goal resumed · Echo may review it now" : "Goal resumed · Loop off";
}

export function verificationRestriction(goal: Goal, paused: boolean, activeSpace: boolean) {
  if (goal.status === "paused") return "Goal paused. Resume this Goal to verify checks.";
  if (paused) return "Automation paused. Resume workspace automation to verify checks.";
  if (!activeSpace) return "The Space must be active to verify checks.";
  return null;
}

type Outcome = CheckVerification["outcome"] | "unconfirmed" | "unattempted";

export interface VerificationNotice {
  readonly outcome: Outcome;
  readonly text: string;
}

export function verificationNotice(
  check: GoalCheck & { readonly verification?: CheckVerification },
): VerificationNotice {
  const outcome = check.verification?.outcome ?? "unconfirmed";
  const evidence = check.verification?.evidenceChanged
    ? "Evidence updated."
    : "Recorded proof unchanged.";
  switch (outcome) {
    case "passed":
      return {
        outcome,
        text: check.heldOpen
          ? "Passed · Still held open."
          : !check.met && check.decider === "human"
            ? "Passed · You still decide whether this check is met."
            : "Passed · " + (check.met ? "Check met. " : "Check unmet. ") + evidence,
      };
    case "failed":
      return {
        outcome,
        text:
          (check.met ? "Failed · Your attestation still stands. " : "Failed · Check unmet. ") +
          evidence,
      };
    case "unavailable":
      return { outcome, text: "Verifier unavailable. Recorded proof unchanged." };
    case "inconclusive":
      return { outcome, text: "Inconclusive · No exit code. Recorded proof unchanged." };
    case "stale":
      return { outcome, text: "Check changed · Result discarded. Review before retrying." };
    case "paused":
      return { outcome, text: "Skipped · Automation paused." };
    case "goal_paused":
      return { outcome, text: "Skipped · Goal paused." };
    case "space_inactive":
      return { outcome, text: "Skipped · Space unavailable." };
    case "busy":
      return { outcome, text: "Skipped · Verification already in progress." };
    case "unapproved":
      return { outcome, text: "Skipped · Review and approve the command first." };
    case "skipped":
      return { outcome, text: "Skipped · Check the Goal, Space and verifier settings." };
    case "unconfirmed":
      return { outcome, text: "Result unavailable. Refresh before retrying." };
  }
}

export function verificationSummary(results: readonly VerificationNotice[]) {
  const labels: Record<Outcome, string> = {
    passed: "passed",
    failed: "failed",
    unavailable: "unavailable",
    inconclusive: "inconclusive",
    stale: "changed",
    paused: "skipped",
    goal_paused: "skipped",
    space_inactive: "skipped",
    busy: "skipped",
    skipped: "skipped",
    unapproved: "skipped",
    unconfirmed: "unconfirmed",
    unattempted: "not attempted",
  };
  const counts = new Map<string, number>();
  for (const result of results) {
    const label = labels[result.outcome];
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return Array.from(counts, ([label, count]) => count + " " + label).join(" · ");
}
