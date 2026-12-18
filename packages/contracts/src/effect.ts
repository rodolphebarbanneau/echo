import { ThreadGroup } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { WORKER_REPORT_SCHEMA_TAG } from "./workerReport.ts";
import {
  ActionId,
  ActivityId,
  SpaceId,
  EffectId,
  EnvironmentId,
  GoalCheckId,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  RunId,
  RuntimeMode,
  ThreadId,
  TrimmedNonEmptyString,
  WakeId,
} from "./ids.ts";

export const EffectClass = Schema.Literals(["steer", "publish", "land"]);
export type EffectClass = typeof EffectClass.Type;

export const EffectKind = Schema.Literals([
  "launch_thread",
  "send_message",
  "settle_thread",
  "answer_request",
  "publish_branch",
  "open_pr",
  "merge_pr",
]);
export type EffectKind = typeof EffectKind.Type;

export const EffectPayload = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("launch_thread"),
    environmentId: EnvironmentId,
    projectId: ProjectId,
    /** Server-derived identity and display text of the checkout verified at dispatch. */
    checkoutDigest: Schema.optionalKey(TrimmedNonEmptyString),
    checkoutLabel: Schema.optionalKey(TrimmedNonEmptyString),
    group: Schema.optionalKey(ThreadGroup),
    prompt: TrimmedNonEmptyString,
    title: Schema.optionalKey(Schema.String),
    purpose: Schema.Literals(["work", "review", "helper"]),
    workerReport: Schema.optionalKey(Schema.Literal(WORKER_REPORT_SCHEMA_TAG)),
    supervisedAssistance: Schema.optionalKey(Schema.Literal(true)),
    checkId: Schema.optionalKey(GoalCheckId),
    provider: Schema.optionalKey(Schema.String),
    model: Schema.optionalKey(Schema.String),
    runtimeMode: Schema.optionalKey(RuntimeMode),
    baseBranch: Schema.optionalKey(Schema.String),
    useWorktree: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    kind: Schema.Literal("send_message"),
    environmentId: EnvironmentId,
    threadId: ThreadId,
    message: TrimmedNonEmptyString,
    workerReport: Schema.optionalKey(Schema.Literal(WORKER_REPORT_SCHEMA_TAG)),
  }),
  Schema.Struct({
    kind: Schema.Literal("settle_thread"),
    environmentId: EnvironmentId,
    threadId: ThreadId,
    expectedLatestRunId: RunId,
  }),
  Schema.Struct({
    kind: Schema.Literal("answer_request"),
    environmentId: EnvironmentId,
    threadId: ThreadId,
    requestId: TrimmedNonEmptyString,
    source: Schema.Literals(["t3_request", "t3_workflow"]),
    decision: Schema.optionalKey(
      Schema.Literals(["approve", "reject", "cancel", "acceptForSession", "acceptAlways"]),
    ),
    answers: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    text: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("publish_branch"),
    environmentId: EnvironmentId,
    projectId: ProjectId,
    threadId: ThreadId,
    branch: TrimmedNonEmptyString,
    force: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("open_pr"),
    environmentId: EnvironmentId,
    projectId: ProjectId,
    threadId: ThreadId,
    branch: TrimmedNonEmptyString,
    baseBranch: TrimmedNonEmptyString,
    title: TrimmedNonEmptyString,
    body: Schema.String,
    draft: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    kind: Schema.Literal("merge_pr"),
    environmentId: EnvironmentId,
    projectId: ProjectId,
    threadId: Schema.optionalKey(ThreadId),
    pullRequestNumber: Schema.Int,
    targetBranch: TrimmedNonEmptyString,
    expectedHeadSha: TrimmedNonEmptyString,
    method: Schema.Literals(["merge", "squash", "rebase"]),
  }),
]);
export type EffectPayload = typeof EffectPayload.Type;

/** Older saved launches omit the mode. Display and validate the same fallback T3 receives. */
export function workerLaunchMode(
  launch: Extract<EffectPayload, { kind: "launch_thread" }>,
): RuntimeMode {
  return launch.runtimeMode ?? "auto-accept-edits";
}

export const GateVerdict = Schema.Literals(["allow", "ask", "refuse"]);
export type GateVerdict = typeof GateVerdict.Type;

export const EffectStatus = Schema.Literals(["planned", "executing", "done", "failed"]);
export type EffectStatus = typeof EffectStatus.Type;

export const EffectRecord = Schema.Struct({
  id: EffectId,
  actionId: Schema.NullOr(ActionId),
  wakeId: Schema.NullOr(WakeId),
  effectClass: EffectClass,
  kind: EffectKind,
  payload: EffectPayload,
  payloadDigest: Schema.String,
  gateVerdict: GateVerdict,
  gateReason: Schema.String,
  status: EffectStatus,
  t3CommandId: Schema.String,
  attempts: NonNegativeInt,
  createdAt: IsoDateTime,
  finishedAt: Schema.NullOr(IsoDateTime),
});
export type EffectRecord = typeof EffectRecord.Type;

export const WakeStatus = Schema.Literals([
  "queued",
  "delivered",
  "settled",
  "failed",
  "cancelled",
  "skipped",
]);
export type WakeStatus = typeof WakeStatus.Type;

export const WakeRecord = Schema.Struct({
  id: WakeId,
  spaceId: Schema.NullOr(SpaceId),
  reason: Schema.String,
  eventIds: Schema.Array(Schema.String),
  status: WakeStatus,
  orchestratorThreadId: Schema.NullOr(ThreadId),
  runId: Schema.NullOr(RunId),
  toolCalls: NonNegativeInt,
  createdAt: IsoDateTime,
  settledAt: Schema.NullOr(IsoDateTime),
});
export type WakeRecord = typeof WakeRecord.Type;

export const ActivityEntry = Schema.Struct({
  id: ActivityId,
  at: IsoDateTime,
  actor: Schema.String,
  verb: Schema.String,
  subjectType: Schema.String,
  subjectId: Schema.String,
  detail: Schema.Record(Schema.String, Schema.Unknown),
});
export type ActivityEntry = typeof ActivityEntry.Type;

export function effectClassOf(kind: EffectKind): EffectClass {
  switch (kind) {
    case "launch_thread":
    case "send_message":
    case "settle_thread":
    case "answer_request":
      return "steer";
    case "publish_branch":
    case "open_pr":
      return "publish";
    case "merge_pr":
      return "land";
  }
}
