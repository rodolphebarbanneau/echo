import * as Schema from "effect/Schema";
import { ActionKind, ActionOption, ActionRecommendation, ActionStep } from "./action.ts";
import { EvidenceReference } from "./evidence.ts";
import { VerifierConfig } from "./goal.ts";
import {
  ActionId,
  BoardId,
  EchoProjectId,
  EnvironmentId,
  GoalCheckId,
  GoalId,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  WidgetSlug,
} from "./ids.ts";

const IdempotencyKey = Schema.optionalKey(TrimmedNonEmptyString);

export const EchoMcpContextSection = Schema.Literals([
  "projects",
  "policy",
  "rules",
  "goals",
  "checks",
  "openActions",
  "recentlyHandledActions",
  "managedThreads",
  "remainingBudgets",
  "members",
  "environments",
  "widgets",
  "boards",
]);
export type EchoMcpContextSection = typeof EchoMcpContextSection.Type;

export const EchoMcpGetContextInput = Schema.Struct({
  sections: Schema.optionalKey(Schema.Array(EchoMcpContextSection)),
  projectId: Schema.optionalKey(EchoProjectId),
  includeCompletedChecks: Schema.optionalKey(Schema.Boolean),
  includeAchievedGoals: Schema.optionalKey(Schema.Boolean),
  openActionsLimit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 50 }))),
  recentlyHandledLimit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 25 })),
  ),
  checksLimit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }))),
  managedThreadsLimit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 50 })),
  ),
  idempotencyKey: IdempotencyKey,
});

export const EchoMcpReadActionInput = Schema.Struct({
  actionId: ActionId,
  includeEvidence: Schema.optionalKey(Schema.Boolean),
  evidenceIndex: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 64 }))),
  textOffset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  maxChars: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 500, maximum: 16_000 }))),
  idempotencyKey: IdempotencyKey,
});

export const EchoMcpReadThreadInput = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  maxChars: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 500, maximum: 16_000 }))),
  idempotencyKey: IdempotencyKey,
});

export const EchoMcpCreateActionInput = Schema.Struct({
  kind: ActionKind,
  ask: TrimmedNonEmptyString,
  summary: Schema.String,
  checkId: Schema.optionalKey(GoalCheckId),
  environmentId: Schema.optionalKey(EnvironmentId),
  threadId: Schema.optionalKey(ThreadId),
  options: Schema.optionalKey(Schema.Array(ActionOption)),
  steps: Schema.optionalKey(Schema.Array(ActionStep)),
  recommendation: Schema.optionalKey(ActionRecommendation),
  evidenceRefs: Schema.optionalKey(Schema.Array(EvidenceReference)),
  dedupeKey: Schema.optionalKey(TrimmedNonEmptyString),
  idempotencyKey: IdempotencyKey,
});

export const EchoMcpUpdateActionInput = Schema.Struct({
  actionId: ActionId,
  summary: Schema.optionalKey(Schema.String),
  options: Schema.optionalKey(Schema.Array(ActionOption)),
  steps: Schema.optionalKey(Schema.Array(ActionStep)),
  recommendation: Schema.optionalKey(ActionRecommendation),
  evidenceRefs: Schema.optionalKey(Schema.Array(EvidenceReference)),
  idempotencyKey: IdempotencyKey,
});

export const EchoMcpNoteInput = Schema.Struct({
  text: TrimmedNonEmptyString,
  checkId: Schema.optionalKey(GoalCheckId),
  environmentId: Schema.optionalKey(EnvironmentId),
  threadId: Schema.optionalKey(ThreadId),
  idempotencyKey: IdempotencyKey,
});

export const EchoMcpProposeGoalInput = Schema.Struct({
  title: TrimmedNonEmptyString,
  checks: Schema.Array(
    Schema.Struct({
      text: TrimmedNonEmptyString,
      decider: Schema.Literals(["echo", "human"]),
      verifierConfig: Schema.optionalKey(VerifierConfig),
      expectedProof: Schema.optionalKey(Schema.String),
    }),
  ),
  idempotencyKey: IdempotencyKey,
});

export const EchoMcpProposeCheckInput = Schema.Struct({
  goalId: GoalId,
  text: TrimmedNonEmptyString,
  decider: Schema.Literals(["echo", "human"]),
  verifierConfig: Schema.optionalKey(VerifierConfig),
  expectedProof: Schema.optionalKey(Schema.String),
  idempotencyKey: IdempotencyKey,
});

export const EchoMcpSuggestLinkInput = Schema.Struct({
  checkId: GoalCheckId,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  role: Schema.Literals(["works_for", "proof"]),
  idempotencyKey: IdempotencyKey,
});

export const EchoMcpLaunchThreadInput = Schema.Struct({
  environmentId: EnvironmentId,
  projectId: ProjectId,
  prompt: TrimmedNonEmptyString,
  title: Schema.optionalKey(Schema.String),
  purpose: Schema.Literals(["work", "review", "helper"]),
  checkId: Schema.optionalKey(GoalCheckId),
  baseBranch: Schema.optionalKey(Schema.String),
  useWorktree: Schema.optionalKey(Schema.Boolean),
  idempotencyKey: IdempotencyKey,
});

export const EchoMcpSendMessageInput = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  message: TrimmedNonEmptyString,
  idempotencyKey: IdempotencyKey,
});

export const EchoMcpAnswerInputInput = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  requestId: TrimmedNonEmptyString,
  answer: TrimmedNonEmptyString,
  rationale: TrimmedNonEmptyString,
  undoInstruction: TrimmedNonEmptyString,
  idempotencyKey: IdempotencyKey,
});

export const EchoMcpPublishBranchInput = Schema.Struct({
  environmentId: EnvironmentId,
  projectId: ProjectId,
  threadId: ThreadId,
  branch: TrimmedNonEmptyString,
  force: Schema.optionalKey(Schema.Boolean),
  idempotencyKey: IdempotencyKey,
});

export const EchoMcpOpenPrInput = Schema.Struct({
  environmentId: EnvironmentId,
  projectId: ProjectId,
  threadId: ThreadId,
  branch: TrimmedNonEmptyString,
  baseBranch: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  body: Schema.String,
  draft: Schema.optionalKey(Schema.Boolean),
  idempotencyKey: IdempotencyKey,
});

export const EchoMcpMergePrInput = Schema.Struct({
  environmentId: EnvironmentId,
  projectId: ProjectId,
  threadId: Schema.optionalKey(ThreadId),
  pullRequestNumber: Schema.Int,
  targetBranch: TrimmedNonEmptyString,
  expectedHeadSha: TrimmedNonEmptyString,
  method: Schema.Literals(["merge", "squash", "rebase"]),
  idempotencyKey: IdempotencyKey,
});

export const EchoMcpBuildWidgetInput = Schema.Struct({
  prompt: TrimmedNonEmptyString,
  slug: Schema.optionalKey(WidgetSlug),
  targetBoardId: Schema.optionalKey(BoardId),
  placeOnHomeBoard: Schema.optionalKey(Schema.Boolean),
  idempotencyKey: IdempotencyKey,
});

export const EchoMcpReadWidgetInput = Schema.Struct({
  slug: WidgetSlug,
  file: Schema.optionalKey(TrimmedNonEmptyString),
  textOffset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  maxChars: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 500, maximum: 16_000 }))),
  idempotencyKey: IdempotencyKey,
});

export const EchoMcpUpsertWidgetInput = Schema.Struct({
  slug: WidgetSlug,
  files: Schema.Record(Schema.String, Schema.String),
  commitMessage: TrimmedNonEmptyString,
  placeOnBoardId: Schema.optionalKey(BoardId),
  placeOnHomeBoard: Schema.optionalKey(Schema.Boolean),
  idempotencyKey: IdempotencyKey,
});

export const EchoMcpCheckWidgetInput = Schema.Struct({
  slug: WidgetSlug,
  idempotencyKey: IdempotencyKey,
});

export const EchoMcpRouteInput = Schema.Struct({
  targetProjectId: EchoProjectId,
  message: TrimmedNonEmptyString,
  idempotencyKey: IdempotencyKey,
});

export const EchoMcpEffectResult = Schema.Struct({
  outcome: Schema.Literals(["executed", "needs_approval", "refused"]),
  effectId: Schema.optionalKey(Schema.String),
  actionId: Schema.optionalKey(ActionId),
  reason: Schema.optionalKey(Schema.String),
  threadId: Schema.optionalKey(ThreadId),
});
export type EchoMcpEffectResult = typeof EchoMcpEffectResult.Type;

export const ECHO_MCP_TOOL_NAMES = [
  "echo_get_context",
  "echo_read_thread",
  "echo_read_action",
  "echo_create_action",
  "echo_update_action",
  "echo_note",
  "echo_propose_goal",
  "echo_propose_check",
  "echo_suggest_link",
  "echo_launch_thread",
  "echo_send_message",
  "echo_answer_input",
  "echo_publish_branch",
  "echo_open_pr",
  "echo_merge_pr",
  "echo_build_widget",
  "echo_read_widget",
  "echo_upsert_widget",
  "echo_check_widget",
  "echo_route",
] as const;
export type EchoMcpToolName = (typeof ECHO_MCP_TOOL_NAMES)[number];
