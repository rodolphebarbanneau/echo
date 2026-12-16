import type {
  ActivityEntry,
  ActivityId,
  Goal,
  GoalCheck,
  GoalCheckId,
  GoalId,
  IsoDateTime,
  SpaceId,
  WakeId,
  WakeRecord,
} from "@echo/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { GoalLoopTimeline } from "./GoalLoop";
import { deriveGoalLoopRuns } from "./GoalView.logic";

const SPACE_ID = "space_docs" as SpaceId;

function makeGoal(overrides: Partial<Goal> = {}): Goal {
  return {
    id: "goal_guide" as GoalId,
    spaceId: SPACE_ID,
    title: "Review the guide",
    dueAt: null,
    closeMode: "all_checks",
    status: "active",
    loopEnabled: true,
    loopSchedule: null,
    createdAt: "2026-05-11T09:00:00.000Z" as IsoDateTime,
    achievedAt: null,
    ...overrides,
  };
}

function makeCheck(id: string, text: string, goalId: GoalId): GoalCheck {
  return {
    id: id as GoalCheckId,
    goalId,
    text,
    position: 0,
    status: "active",
    decider: "human",
    verifierKind: "none",
    verifierConfig: { kind: "none" },
    verifierApprovalDigest: null,
    expectedProof: null,
    met: false,
    heldOpen: false,
    proofKind: null,
    proofText: null,
    proofBy: null,
    proofAt: null,
    lastVerifiedAt: null,
    lastCommandResult: null,
  };
}

it("shows explicit empty copy when no recent activity is available (#27)", async () => {
  await using screen = await render(<GoalLoopTimeline loopRuns={[]} />);
  await expect.element(screen.getByText("No recent activity available")).toBeVisible();
});

it("renders accessible result cues, keyboard disclosure for grouped retries, and View check navigation (#27)", async () => {
  const goal = makeGoal();
  const examplesCheck = makeCheck("chk_examples", "Examples", goal.id);
  const onViewCheck = vi.fn();
  const wakes: ReadonlyArray<WakeRecord> = [
    {
      id: "w_1" as WakeId,
      spaceId: SPACE_ID,
      reason:
        'Account for remaining items in the worker report.; check_changed:chk_examples: Goal [goal_guide] "Review the guide" (1 idle)',
      eventIds: [],
      status: "settled",
      orchestratorThreadId: null,
      runId: null,
      toolCalls: 1,
      createdAt: "2026-05-11T10:00:00.000Z" as IsoDateTime,
      settledAt: "2026-05-11T10:01:00.000Z" as IsoDateTime,
    },
    {
      id: "w_2" as WakeId,
      spaceId: SPACE_ID,
      reason:
        'Worker review needs attention after two attempts. Inspect the result and retry only the missing step.; check_changed:chk_examples: Goal [goal_guide] "Review the guide" (1 idle)',
      eventIds: [],
      status: "settled",
      orchestratorThreadId: null,
      runId: null,
      toolCalls: 2,
      createdAt: "2026-05-11T10:02:00.000Z" as IsoDateTime,
      settledAt: "2026-05-11T10:03:00.000Z" as IsoDateTime,
    },
    {
      id: "w_3" as WakeId,
      spaceId: SPACE_ID,
      reason:
        'check_changed:chk_examples: Goal [goal_guide] "Review the guide" (1 idle) [DELIVERY UNCONFIRMED: Bearer secret_token_12345678]',
      eventIds: [],
      status: "failed",
      orchestratorThreadId: null,
      runId: null,
      toolCalls: 0,
      createdAt: "2026-05-11T10:04:00.000Z" as IsoDateTime,
      settledAt: "2026-05-11T10:05:00.000Z" as IsoDateTime,
    },
    {
      id: "w_manual" as WakeId,
      spaceId: SPACE_ID,
      reason: 'goal_loop_manual: Goal [goal_guide] "Review the guide"',
      eventIds: [],
      status: "settled",
      orchestratorThreadId: null,
      runId: null,
      toolCalls: 1,
      createdAt: "2026-05-11T10:06:00.000Z" as IsoDateTime,
      settledAt: "2026-05-11T10:07:00.000Z" as IsoDateTime,
    },
  ];
  const recentActivity: ReadonlyArray<ActivityEntry> = [
    {
      id: "a_met" as ActivityId,
      at: "2026-05-11T10:10:00.000Z" as IsoDateTime,
      actor: "user:1",
      verb: "check.updated",
      subjectType: "check",
      subjectId: examplesCheck.id,
      detail: {
        caller: "user",
        met: true,
        previousMet: false,
        proofKind: "attestation",
        changedFields: ["met"],
      },
    },
  ];

  const loopRuns = deriveGoalLoopRuns({
    goal,
    checks: [examplesCheck],
    wakes,
    recentActivity,
  });

  await using screen = await render(
    <GoalLoopTimeline loopRuns={loopRuns} onViewCheck={onViewCheck} />,
  );

  // Visible accessible status cues: Met (success), Outcome unknown (neutral), Mixed outcomes (error).
  await expect.element(screen.getByText("Met", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Outcome unknown", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Examples · 3 updates")).toBeVisible();
  await expect.element(screen.getByText("Mixed outcomes", { exact: true })).toBeVisible();

  // Raw machine instructions and credentials stay hidden before expanding Details.
  expect(document.body.textContent).not.toContain("Account for remaining items");
  expect(document.body.textContent).not.toContain("secret_token_12345678");

  // Keyboard disclosure expands the grouped chronology and redacted diagnostics on demand.
  const detailsButton = screen.getByRole("button", { name: "Details (3)" });
  await expect.element(detailsButton).toHaveAttribute("aria-expanded", "false");
  detailsButton.element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(detailsButton).toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByText("Delivery failed", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Review blocked", { exact: true })).toBeVisible();
  expect(document.body.textContent).toContain("Bearer [REDACTED]");
  expect(document.body.textContent).not.toContain("secret_token_12345678");

  // Space collapses the disclosure again.
  await userEvent.keyboard(" ");
  await expect.element(detailsButton).toHaveAttribute("aria-expanded", "false");

  // View check targets the exact check ID.
  const viewCheckButtons = screen.getByRole("button", { name: "View check" });
  await viewCheckButtons.first().click();
  expect(onViewCheck).toHaveBeenCalledWith(examplesCheck.id);
});
