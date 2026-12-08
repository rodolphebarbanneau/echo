import * as Schema from "effect/Schema";
import {
  EchoProjectId,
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
  echoProjectId: EchoProjectId,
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
  Schema.Struct({
    kind: Schema.Literal("command"),
    environmentId: EnvironmentId,
    projectId: ProjectId,
    command: TrimmedNonEmptyString,
    timeoutMs: Schema.Int.check(Schema.isBetween({ minimum: 1000, maximum: 300_000 })),
  }),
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

export const DerivedCheckActivity = Schema.Literals([
  "met",
  "working",
  "waiting_you",
  "finished_unproven",
  "stopped",
  "open",
]);
export type DerivedCheckActivity = typeof DerivedCheckActivity.Type;
