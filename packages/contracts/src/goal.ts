import * as Schema from "effect/Schema";
import {
  SpaceId,
  EnvironmentId,
  GoalCheckId,
  GoalId,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  ThreadLinkId,
  TrimmedNonEmptyString,
} from "./ids.ts";

export const GoalCloseMode = Schema.Literals(["all_checks", "manual", "standing"]);
export type GoalCloseMode = typeof GoalCloseMode.Type;

export const GoalStatus = Schema.Literals(["active", "achieved", "paused"]);
export type GoalStatus = typeof GoalStatus.Type;

export const Goal = Schema.Struct({
  id: GoalId,
  spaceId: SpaceId,
  title: TrimmedNonEmptyString,
  dueAt: Schema.NullOr(IsoDateTime),
  closeMode: GoalCloseMode,
  status: GoalStatus,
  loopEnabled: Schema.Boolean,
  loopSchedule: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  achievedAt: Schema.NullOr(IsoDateTime),
});
export type Goal = typeof Goal.Type;

export const GoalCheckStatus = Schema.Literals(["proposed", "active", "removed"]);
export type GoalCheckStatus = typeof GoalCheckStatus.Type;

export const CheckDecider = Schema.Literals(["echo", "human"]);
export type CheckDecider = typeof CheckDecider.Type;

export const VerifierKind = Schema.Literals([
  "none",
  "pr_merged",
  "ci_green",
  "file_exists",
  "command",
]);
export type VerifierKind = typeof VerifierKind.Type;

const commandTarget = {
  kind: Schema.Literal("command"),
  environmentId: EnvironmentId,
  projectId: ProjectId,
  timeoutMs: Schema.Int.check(Schema.isBetween({ minimum: 1000, maximum: 300_000 })),
};

// Arguments are opaque strings. Empty arguments and surrounding whitespace matter.
export const CommandVerifierConfig = Schema.Union([
  Schema.Struct({
    ...commandTarget,
    mode: Schema.Literal("exec"),
    executable: TrimmedNonEmptyString.check(Schema.isPattern(/^[^\0\r\n]+$/u)),
    args: Schema.Array(Schema.String.check(Schema.isPattern(/^[^\0]*$/u))),
  }),
  Schema.Struct({
    ...commandTarget,
    mode: Schema.Literal("shell"),
    command: TrimmedNonEmptyString.check(Schema.isPattern(/^[^\0]+$/u)),
  }),
]);
export type CommandVerifierConfig = typeof CommandVerifierConfig.Type;

export const CommandVerificationResult = Schema.Struct({
  exitCode: Schema.NullOr(Schema.Int),
  stdout: Schema.String,
  stderr: Schema.String,
  cwd: Schema.NullOr(Schema.String),
  durationMs: NonNegativeInt,
  error: Schema.NullOr(Schema.String),
});
export type CommandVerificationResult = typeof CommandVerificationResult.Type;

export const VerifierConfig = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("none"),
  }),
  Schema.Struct({
    kind: Schema.Literal("pr_merged"),
    environmentId: EnvironmentId,
    projectId: ProjectId,
    pullRequestNumber: Schema.Int,
    repository: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("ci_green"),
    environmentId: EnvironmentId,
    projectId: ProjectId,
    pullRequestNumber: Schema.optionalKey(Schema.Int),
    branch: Schema.optionalKey(Schema.String),
    repository: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("file_exists"),
    environmentId: EnvironmentId,
    projectId: ProjectId,
    relativePath: TrimmedNonEmptyString,
  }),
  CommandVerifierConfig,
]);
export type VerifierConfig = typeof VerifierConfig.Type;

export const CheckProofKind = Schema.Literals(["verifier", "attestation"]);
export type CheckProofKind = typeof CheckProofKind.Type;

export const GoalCheck = Schema.Struct({
  id: GoalCheckId,
  goalId: GoalId,
  text: TrimmedNonEmptyString,
  position: NonNegativeInt,
  status: GoalCheckStatus,
  decider: CheckDecider,
  verifierKind: VerifierKind,
  verifierConfig: VerifierConfig,
  verifierApprovalDigest: Schema.NullOr(Schema.String),
  expectedProof: Schema.NullOr(Schema.String),
  met: Schema.Boolean,
  heldOpen: Schema.Boolean,
  proofKind: Schema.NullOr(CheckProofKind),
  proofText: Schema.NullOr(Schema.String),
  proofBy: Schema.NullOr(Schema.String),
  proofAt: Schema.NullOr(IsoDateTime),
  lastVerifiedAt: Schema.NullOr(IsoDateTime),
  lastCommandResult: Schema.NullOr(CommandVerificationResult),
});
export type GoalCheck = typeof GoalCheck.Type;

export const ThreadLinkRole = Schema.Literals(["works_for", "proof"]);
export type ThreadLinkRole = typeof ThreadLinkRole.Type;

export const ThreadLinkStatus = Schema.Literals(["linked", "suggested", "dismissed"]);
export type ThreadLinkStatus = typeof ThreadLinkStatus.Type;

export const ThreadLinkCreator = Schema.Literals(["user", "echo"]);
export type ThreadLinkCreator = typeof ThreadLinkCreator.Type;

export const ThreadLink = Schema.Struct({
  id: ThreadLinkId,
  checkId: GoalCheckId,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  role: ThreadLinkRole,
  status: ThreadLinkStatus,
  createdBy: ThreadLinkCreator,
  createdAt: IsoDateTime,
});
export type ThreadLink = typeof ThreadLink.Type;

/** Snapshot exactly what a reviewer can lose. Never send command output or configuration. */
export const LinkRemovalReview = Schema.Struct({
  role: ThreadLinkRole,
  checkId: GoalCheckId,
  checkText: Schema.String,
  met: Schema.Boolean,
  proofAt: Schema.NullOr(IsoDateTime),
  proofBy: Schema.NullOr(Schema.String),
  proofKind: Schema.NullOr(CheckProofKind),
  proofText: Schema.NullOr(Schema.String),
  goalId: GoalId,
  goalTitle: Schema.String,
  goalStatus: GoalStatus,
  closeMode: GoalCloseMode,
  achievedAt: Schema.NullOr(IsoDateTime),
});
export type LinkRemovalReview = typeof LinkRemovalReview.Type;

export function linkRemovalReview(
  link: ThreadLink,
  check: GoalCheck,
  goal: Goal,
): LinkRemovalReview {
  return {
    role: link.role,
    checkId: check.id,
    checkText: check.text,
    met: check.met,
    proofAt: check.proofAt,
    proofBy: check.proofBy,
    proofKind: check.proofKind,
    proofText: check.proofText,
    goalId: goal.id,
    goalTitle: goal.title,
    goalStatus: goal.status,
    closeMode: goal.closeMode,
    achievedAt: goal.achievedAt,
  };
}

export const DerivedCheckActivity = Schema.Literals([
  "met",
  "working",
  "waiting_you",
  "finished_unproven",
  "stopped",
  "open",
]);
export type DerivedCheckActivity = typeof DerivedCheckActivity.Type;

// A reviewer confirms the exact set of active checks shown in the completion preview.
export const GoalReview = Schema.Struct({
  id: GoalId,
  title: TrimmedNonEmptyString,
  closeMode: GoalCloseMode,
  status: GoalStatus,
  checks: Schema.Array(
    Schema.Struct({ id: GoalCheckId, text: TrimmedNonEmptyString, met: Schema.Boolean }),
  ),
});
export type GoalReview = typeof GoalReview.Type;

export function goalReview(goal: Goal, checks: readonly GoalCheck[]): GoalReview {
  return {
    id: goal.id,
    title: goal.title,
    closeMode: goal.closeMode,
    status: goal.status,
    checks: checks
      .filter((check) => check.status === "active" && check.goalId === goal.id)
      .map(({ id, text, met }) => ({ id, text, met }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  };
}

export const CheckVerification = Schema.Struct({
  outcome: Schema.Literals([
    "passed",
    "failed",
    "unavailable",
    "inconclusive",
    "stale",
    "paused",
    "goal_paused",
    "space_inactive",
    "busy",
    "unapproved",
    "skipped",
  ]),
  evidenceChanged: Schema.Boolean,
});
export type CheckVerification = typeof CheckVerification.Type;

export const GoalRunResult = Schema.Struct({
  triggered: Schema.Boolean,
  goalStatus: Schema.optionalKey(GoalStatus),
  outcome: Schema.optionalKey(
    Schema.Literals([
      "requested",
      "queued_behind_turn",
      "achieved_during_verification",
      "already_achieved",
      "goal_paused",
      "automation_paused",
      "loop_disabled",
      "space_inactive",
      "goal_deleted",
    ]),
  ),
});
export type GoalRunResult = typeof GoalRunResult.Type;

export const VerificationTarget = Schema.Struct({
  expectedProof: Schema.NullOr(Schema.String),
  text: TrimmedNonEmptyString,
  decider: CheckDecider,
  verifierConfig: VerifierConfig,
  verifierApprovalDigest: Schema.NullOr(Schema.String),
  heldOpen: Schema.Boolean,
  met: Schema.Boolean,
  proofAt: Schema.NullOr(IsoDateTime),
});
export function verificationTarget({
  text,
  decider,
  verifierConfig,
  verifierApprovalDigest,
  heldOpen,
  met,
  proofAt,
  expectedProof,
}: GoalCheck): typeof VerificationTarget.Type {
  return {
    text,
    decider,
    verifierConfig,
    verifierApprovalDigest,
    heldOpen,
    met,
    proofAt,
    expectedProof,
  };
}
