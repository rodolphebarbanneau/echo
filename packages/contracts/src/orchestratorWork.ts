import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  ActionId,
  EffectId,
  EnvironmentId,
  GoalCheckId,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  RunId,
  RuntimeMode,
  SpaceId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./ids.ts";

/** Exclusive boundary in the order reports were received, independent of later edits. */
export const PendingReportCursor = Schema.Struct({
  spaceId: SpaceId,
  actionId: ActionId,
  receivedAt: IsoDateTime.check(
    Schema.makeFilter((value: string) =>
      Option.exists(DateTime.make(value), (date) => DateTime.formatIso(date) === value),
    ),
  ),
  resultId: TrimmedNonEmptyString,
});
export type PendingReportCursor = typeof PendingReportCursor.Type;
export const PENDING_REPORT_PAGE_SIZE = 80;

export const ReportItemRunWait = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  runId: Schema.optionalKey(RunId),
  effectId: Schema.optionalKey(EffectId),
});
export type ReportItemRunWait = typeof ReportItemRunWait.Type;

export const ReportItemDecisionPhase = Schema.Literals(["initial", "later"]);
export type ReportItemDecisionPhase = typeof ReportItemDecisionPhase.Type;

export const ReportItemDecision = Schema.Struct({
  actionId: ActionId,
  optionId: Schema.String,
  label: Schema.String,
  operation: Schema.Literals(["stop", "restart"]),
  /** Server-only origin: `initial` when applied with the answer, `later` from report history. Absent on older records. */
  phase: Schema.optionalKey(ReportItemDecisionPhase),
  at: Schema.String,
});
export type ReportItemDecision = typeof ReportItemDecision.Type;

/** Only the owner of the current, single report item may confirm a correction. */
export const DismissExtraction = Schema.Struct({
  spaceId: SpaceId,
  resultId: TrimmedNonEmptyString,
  revision: NonNegativeInt,
  assignmentRevision: NonNegativeInt,
  itemId: TrimmedNonEmptyString,
  reason: TrimmedNonEmptyString.check(Schema.isMinLength(12), Schema.isMaxLength(500)),
  confirmed: Schema.Literal(true),
});
export type DismissExtraction = typeof DismissExtraction.Type;

/** One confirmed selection from the visible, versioned recovery review. */
export const DismissExtractions = Schema.Struct({
  spaceId: SpaceId,
  actionId: ActionId,
  recoveryVersion: TrimmedNonEmptyString,
  confirmed: Schema.Literal(true),
  items: Schema.Array(
    Schema.Struct({
      resultId: TrimmedNonEmptyString,
      revision: NonNegativeInt,
      assignmentRevision: NonNegativeInt,
      itemId: TrimmedNonEmptyString,
      reason: DismissExtraction.fields.reason,
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(64)),
});
export type DismissExtractions = typeof DismissExtractions.Type;

const ExtractionReview = Schema.Struct({
  excerpt: Schema.String,
  operationActionId: Schema.optionalKey(ActionId),
  blockedBy: Schema.optionalKey(
    Schema.Literals(["operation", "decision", "run", "dependency", "ambiguous"]),
  ),
});
export type ExtractionReview = typeof ExtractionReview.Type;

export const ReportItemPrerequisiteStatus = Schema.Literals([
  "ready",
  "stopped",
  "waiting",
  "review",
]);
export type ReportItemPrerequisiteStatus = typeof ReportItemPrerequisiteStatus.Type;

export const ReportItemPrerequisiteState = Schema.Struct({
  status: ReportItemPrerequisiteStatus,
  stoppedIds: Schema.Array(Schema.String),
  hasWaiting: Schema.Boolean,
  hasReview: Schema.Boolean,
});
export type ReportItemPrerequisiteState = typeof ReportItemPrerequisiteState.Type;

const ReportItem = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["review", "task", "decision", "blocker"]),
  text: Schema.String,
  canStop: Schema.optionalKey(Schema.Boolean),
  extractionReview: Schema.optionalKey(ExtractionReview),
  /** Previously blocked on the saved decision being viewed, including after later progress. */
  linkedToDecision: Schema.optionalKey(Schema.Boolean),
  userDecisions: Schema.optionalKey(Schema.Array(ReportItemDecision)),
  origin: Schema.optionalKey(Schema.String),
  suggestedKind: Schema.optionalKey(Schema.Literals(["task", "decision", "blocker"])),
  dependsOn: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Server-derived transitive prerequisite summary, computed before any item filtering. */
  prerequisiteState: Schema.optionalKey(ReportItemPrerequisiteState),
  delivery: Schema.optionalKey(
    Schema.Literals(["saved", "sending", "waiting", "completed", "stopped", "needs_attention"]),
  ),
  execution: Schema.optionalKey(
    Schema.Struct({
      environmentId: EnvironmentId,
      threadId: ThreadId,
      runId: RunId,
    }),
  ),
  disposition: Schema.optionalKey(
    Schema.Struct({
      kind: Schema.String,
      reason: Schema.String,
      reference: Schema.optionalKey(Schema.String),
      stepId: Schema.optionalKey(Schema.String),
      at: Schema.String,
      until: Schema.optionalKey(Schema.String),
      wait: Schema.optionalKey(ReportItemRunWait),
    }),
  ),
});
export const WorkerResult = Schema.Struct({
  id: Schema.String,
  spaceId: SpaceId,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  runId: RunId,
  title: Schema.String,
  summary: Schema.String,
  completedAt: Schema.String,
  handledAt: Schema.NullOr(Schema.String),
  attempts: Schema.Int,
  outcome: Schema.String,
  nativeStatus: Schema.optionalKey(Schema.String),
  coverage: Schema.optionalKey(Schema.String),
  analysis: Schema.optionalKey(Schema.String),
  analysisJob: Schema.optionalKey(
    Schema.Struct({
      attempts: Schema.Int,
      reason: Schema.NullOr(Schema.String),
      retryAt: Schema.NullOr(Schema.String),
      method: Schema.Literals(["local", "isolated"]),
      reviewedExcerpts: Schema.Int,
      submittedExcerpts: Schema.Int,
    }),
  ),
  outstanding: Schema.optionalKey(Schema.Int),
  waiting: Schema.optionalKey(Schema.Int),
  assignmentRevision: Schema.optionalKey(Schema.Int),
  revision: Schema.optionalKey(Schema.Int),
  sourceExcerpt: Schema.optionalKey(Schema.String),
  truncated: Schema.Boolean,
  checkIds: Schema.Array(GoalCheckId),
  itemCount: Schema.optionalKey(Schema.Int),
  items: Schema.Array(ReportItem),
  changes: Schema.Array(Schema.String),
  verification: Schema.Array(Schema.String),
  evidence: Schema.Array(Schema.String),
});
export type WorkerResult = typeof WorkerResult.Type;
export const OrchestratorWork = Schema.Struct({
  workers: Schema.Array(
    Schema.Struct({
      environmentId: EnvironmentId,
      threadId: ThreadId,
      spaceId: SpaceId,
      assignmentRevision: Schema.optionalKey(Schema.Int),
      captureHealth: Schema.optionalKey(
        Schema.Struct({
          gaps: Schema.Int,
          quarantined: Schema.Boolean,
          since: Schema.String,
        }),
      ),
      projectId: Schema.NullOr(ProjectId),
      title: Schema.String,
      status: Schema.Literals([
        "idle",
        "working",
        "waiting",
        "completed",
        "failed",
        "cancelled",
        "offline",
      ]),
      latestRunId: Schema.NullOr(RunId),
      startedAt: Schema.NullOr(Schema.String),
      updatedAt: Schema.String,
      runningSubagentCount: Schema.Int,
      hasPendingWork: Schema.Boolean,
      settled: Schema.Boolean,
      managed: Schema.Boolean,
      launchedByEcho: Schema.Boolean,
      runtimeMode: Schema.optionalKey(RuntimeMode),
      canChangeRuntimeMode: Schema.optionalKey(Schema.Boolean),
      remoteControls: Schema.Array(Schema.Literals(["guidance", "stop", "archive"])),
    }),
  ),
  results: Schema.Array(WorkerResult),
  /** Present for other pending reports. Null marks the last page. */
  nextPendingCursor: Schema.optionalKey(Schema.NullOr(PendingReportCursor)),
  /** One selected report that moved off this page, rechecked with the same pending filters. */
  selectedPendingReport: Schema.optionalKey(Schema.NullOr(WorkerResult)),
  /** Present for an open report decision, including one with no linked items. */
  reportVersion: Schema.optionalKey(TrimmedNonEmptyString),
  reportItemCount: Schema.optionalKey(NonNegativeInt),
  budget: Schema.NullOr(
    Schema.Struct({
      orchestratorRunsRemainingThisHour: Schema.NullOr(Schema.Int),
      orchestratorRunsRemainingToday: Schema.NullOr(Schema.Int),
      maxAutoFollowUpsWithoutProgress: Schema.NullOr(Schema.Int),
      maxToolCallsPerRun: Schema.NullOr(Schema.Int),
    }),
  ),
  wakeUsage: Schema.optionalKey(
    Schema.Struct({
      hourCount: Schema.Int,
      dayCount: Schema.Int,
      hourLimit: Schema.NullOr(Schema.Int),
      dayLimit: Schema.NullOr(Schema.Int),
      nextSlot: Schema.NullOr(
        Schema.Struct({
          limitKind: Schema.Literals(["hourly", "daily"]),
          retryAt: Schema.Number,
        }),
      ),
    }),
  ),
  pendingOperations: Schema.Int,
  pendingReports: Schema.Int,
  pendingReviews: Schema.Int,
});
export type OrchestratorWork = typeof OrchestratorWork.Type;
