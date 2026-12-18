import { InspectionDiagnostic } from "./inspectionDiagnostic.ts";
import * as Schema from "effect/Schema";
import { ActionKind, ActionOption, ActionRecommendation, ActionStep } from "./action.ts";
import { EvidenceReference } from "./evidence.ts";
import { VerifierConfig } from "./goal.ts";
import {
  ActionId,
  BoardId,
  SpaceId,
  EnvironmentId,
  GoalCheckId,
  GoalId,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  WidgetSlug,
} from "./ids.ts";

const IdempotencyKey = Schema.optionalKey(TrimmedNonEmptyString);

export const McpContextSection = Schema.Literals([
  "spaces",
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
export type McpContextSection = typeof McpContextSection.Type;

export const GetContextInput = Schema.Struct({
  sections: Schema.optionalKey(Schema.Array(McpContextSection)),
  spaceId: Schema.optionalKey(SpaceId),
  includeCompletedChecks: Schema.optionalKey(Schema.Boolean),
  includeAchievedGoals: Schema.optionalKey(Schema.Boolean),
  openActionsLimit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 50 })),
  ),
  recentlyHandledLimit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 25 })),
  ),
  checksLimit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }))),
  managedThreadsLimit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 50 })),
  ),
  idempotencyKey: IdempotencyKey,
});

export const ReadActionInput = Schema.Struct({
  actionId: ActionId,
  includeEvidence: Schema.optionalKey(Schema.Boolean),
  evidenceIndex: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 64 })),
  ),
  textOffset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  maxChars: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 500, maximum: 16_000 })),
  ),
  idempotencyKey: IdempotencyKey,
});

export const ReadThreadInput = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  maxChars: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 500, maximum: 16_000 })),
  ),
  idempotencyKey: IdempotencyKey,
});

export const CreateActionInput = Schema.Struct({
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

export const UpdateActionInput = Schema.Struct({
  actionId: ActionId,
  summary: Schema.optionalKey(Schema.String),
  options: Schema.optionalKey(Schema.Array(ActionOption)),
  steps: Schema.optionalKey(Schema.Array(ActionStep)),
  recommendation: Schema.optionalKey(ActionRecommendation),
  evidenceRefs: Schema.optionalKey(Schema.Array(EvidenceReference)),
  idempotencyKey: IdempotencyKey,
});

export const NoteInput = Schema.Struct({
  text: TrimmedNonEmptyString,
  checkId: Schema.optionalKey(GoalCheckId),
  environmentId: Schema.optionalKey(EnvironmentId),
  threadId: Schema.optionalKey(ThreadId),
  idempotencyKey: IdempotencyKey,
});

export const ProposeGoalInput = Schema.Struct({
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

export const ProposeCheckInput = Schema.Struct({
  goalId: GoalId,
  text: TrimmedNonEmptyString,
  decider: Schema.Literals(["echo", "human"]),
  verifierConfig: Schema.optionalKey(VerifierConfig),
  expectedProof: Schema.optionalKey(Schema.String),
  idempotencyKey: IdempotencyKey,
});

export const SuggestLinkInput = Schema.Struct({
  checkId: GoalCheckId,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  role: Schema.Literals(["works_for", "proof"]),
  idempotencyKey: IdempotencyKey,
});

export const LaunchThreadInput = Schema.Struct({
  environmentId: Schema.optionalKey(EnvironmentId),
  projectId: Schema.optionalKey(ProjectId),
  repository: Schema.optionalKey(TrimmedNonEmptyString),
  groupWithThreadId: Schema.optionalKey(ThreadId),
  prompt: TrimmedNonEmptyString,
  title: Schema.optionalKey(Schema.String),
  purpose: Schema.Literals(["work", "review", "helper"]),
  checkId: Schema.optionalKey(GoalCheckId),
  baseBranch: Schema.optionalKey(Schema.String),
  useWorktree: Schema.optionalKey(Schema.Boolean),
  idempotencyKey: IdempotencyKey,
});

export const SendMessageInput = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  message: TrimmedNonEmptyString,
  idempotencyKey: IdempotencyKey,
});

export const AnswerInput = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  requestId: TrimmedNonEmptyString,
  answer: TrimmedNonEmptyString,
  rationale: TrimmedNonEmptyString,
  undoInstruction: TrimmedNonEmptyString,
  idempotencyKey: IdempotencyKey,
});

export const PublishBranchInput = Schema.Struct({
  environmentId: EnvironmentId,
  projectId: ProjectId,
  threadId: ThreadId,
  branch: TrimmedNonEmptyString,
  force: Schema.optionalKey(Schema.Boolean),
  idempotencyKey: IdempotencyKey,
});

export const OpenPrInput = Schema.Struct({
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

export const MergePrInput = Schema.Struct({
  environmentId: EnvironmentId,
  projectId: ProjectId,
  threadId: Schema.optionalKey(ThreadId),
  pullRequestNumber: Schema.Int,
  targetBranch: TrimmedNonEmptyString,
  expectedHeadSha: TrimmedNonEmptyString,
  method: Schema.Literals(["merge", "squash", "rebase"]),
  idempotencyKey: IdempotencyKey,
});

export const BuildWidgetInput = Schema.Struct({
  prompt: TrimmedNonEmptyString,
  slug: Schema.optionalKey(WidgetSlug),
  targetBoardId: Schema.optionalKey(BoardId),
  placeOnRootBoard: Schema.optionalKey(Schema.Boolean),
  idempotencyKey: IdempotencyKey,
});

export const ReadWidgetInput = Schema.Struct({
  slug: WidgetSlug,
  file: Schema.optionalKey(TrimmedNonEmptyString),
  textOffset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  maxChars: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 500, maximum: 16_000 })),
  ),
  idempotencyKey: IdempotencyKey,
});

export const UpsertWidgetInput = Schema.Struct({
  slug: WidgetSlug,
  files: Schema.Record(Schema.String, Schema.String),
  commitMessage: TrimmedNonEmptyString,
  placeOnBoardId: Schema.optionalKey(BoardId),
  placeOnRootBoard: Schema.optionalKey(Schema.Boolean),
  idempotencyKey: IdempotencyKey,
});

export const CheckWidgetInput = Schema.Struct({
  slug: WidgetSlug,
  idempotencyKey: IdempotencyKey,
});

export const ProposeGoalChangeInput = Schema.Struct({
  goalId: GoalId,
  operation: Schema.Literals(["pause", "resume", "delete"]),
  reason: TrimmedNonEmptyString,
  idempotencyKey: IdempotencyKey,
});
export const ProposeRuleInput = Schema.Struct({
  kind: Schema.Literals([
    "preference",
    "ask_before_steering",
    "ask_before_merging",
    "protect_branch",
  ]),
  text: TrimmedNonEmptyString,
  branch: Schema.optionalKey(TrimmedNonEmptyString),
  idempotencyKey: IdempotencyKey,
});
export const RequestAssistanceInput = Schema.Struct({
  environmentId: EnvironmentId,
  projectId: ProjectId,
  task: TrimmedNonEmptyString,
  checkId: Schema.optionalKey(GoalCheckId),
  idempotencyKey: IdempotencyKey,
});
export const ArchiveThreadInput = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  idempotencyKey: IdempotencyKey,
});

export const RouteInput = Schema.Struct({
  targetSpaceId: SpaceId,
  message: TrimmedNonEmptyString,
  idempotencyKey: IdempotencyKey,
});

export const McpEffectResult = Schema.Struct({
  outcome: Schema.Literals([
    "executed",
    "needs_approval",
    "needs_project",
    "worker_failed",
    "worker_stopped",
    "refused",
    "declined",
    "queued",
    "unknown",
  ]),
  operationId: Schema.optionalKey(Schema.String),
  blocker: Schema.optionalKey(Schema.String),
  diagnostic: Schema.optionalKey(InspectionDiagnostic),
  actionPath: Schema.optionalKey(Schema.String),
  effectId: Schema.optionalKey(Schema.String),
  actionId: Schema.optionalKey(ActionId),
  reason: Schema.optionalKey(Schema.String),
  threadId: Schema.optionalKey(ThreadId),
});
export type McpEffectResult = typeof McpEffectResult.Type;

export const ECHO_MCP_TOOL_NAMES = [
  "echo_list_projects",
  "echo_inspect_access",
  "echo_list_scheduled_tasks",
  "echo_list_repositories",
  "echo_list_pull_requests",
  "echo_read_file",
  "echo_read_public_github",
  "echo_prepare_issue",
  "echo_get_context",
  "echo_read_thread",
  "echo_read_worker_result",
  "echo_account_item",
  "echo_propose_extraction_corrections",
  "echo_read_route",
  "echo_report_route",
  "echo_acknowledge_route",
  "echo_read_operation",
  "echo_read_action",
  "echo_create_action",
  "echo_update_action",
  "echo_note",
  "echo_propose_goal_change",
  "echo_propose_rule",
  "echo_request_assistance",
  "echo_archive_thread",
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
export type McpToolName = (typeof ECHO_MCP_TOOL_NAMES)[number];
