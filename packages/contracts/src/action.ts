import * as Schema from "effect/Schema";
import { EffectPayload } from "./effect.ts";
import { EvidenceBlock } from "./evidence.ts";
import {
  ActionId,
  SpaceId,
  EnvironmentId,
  GoalCheckId,
  GoalId,
  IsoDateTime,
  ThreadId,
  TrimmedNonEmptyString,
} from "./ids.ts";

export const ActionSource = Schema.Literals([
  "t3_request",
  "t3_workflow",
  "orchestrator",
  "engine",
]);
export type ActionSource = typeof ActionSource.Type;

export const ActionKind = Schema.Literals(["approval", "input", "review", "failed"]);
export type ActionKind = typeof ActionKind.Type;

export const ActionStatus = Schema.Literals([
  "open",
  "snoozed",
  "resolved",
  "dismissed",
  "expired",
]);
export type ActionStatus = typeof ActionStatus.Type;

export const ActionResolver = Schema.Literals(["user", "echo", "external"]);
export type ActionResolver = typeof ActionResolver.Type;

export const ActionOption = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  hint: Schema.optionalKey(Schema.String),
  recommended: Schema.optionalKey(Schema.Boolean),
  effect: Schema.optionalKey(EffectPayload),
  replyTemplate: Schema.optionalKey(Schema.String),
});
export type ActionOption = typeof ActionOption.Type;

// Native steps refer to a T3 form that cannot be represented by a scalar answer.
export const ActionStepKind = Schema.Literals([
  "value",
  "choice",
  "text",
  "confirm",
  "secret",
  "native",
]);
export type ActionStepKind = typeof ActionStepKind.Type;

export const ActionStepChoice = Schema.Struct({
  label: TrimmedNonEmptyString,
  /** Opaque provider value. Only use the label if the value is absent. */
  value: Schema.optionalKey(Schema.String),
  hint: Schema.optionalKey(Schema.String),
  recommended: Schema.optionalKey(Schema.Boolean),
});
export type ActionStepChoice = typeof ActionStepChoice.Type;

export const ActionStep = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: ActionStepKind,
  heading: TrimmedNonEmptyString,
  question: TrimmedNonEmptyString,
  help: Schema.optionalKey(Schema.String),
  placeholder: Schema.optionalKey(Schema.String),
  draft: Schema.optionalKey(Schema.String),
  choices: Schema.optionalKey(Schema.Array(ActionStepChoice)),
  /** Choice steps accept a typed alternative by default, just like T3 questions. */
  allowCustomAnswer: Schema.optionalKey(Schema.Boolean),
  /** For `secret` steps: links to T3 Code's native secret request on the worker; Echo never holds the value (I9). */
  secretRequestId: Schema.optionalKey(Schema.String),
  secretLabel: Schema.optionalKey(Schema.String),
});
export type ActionStep = typeof ActionStep.Type;

export function acceptsStepAnswer(step: ActionStep, answer: string): boolean {
  if (step.kind === "secret" || step.kind === "native") return false;
  if (step.kind === "confirm") return answer === "yes" || answer === "no";
  if (step.kind === "choice") {
    if (step.choices?.some((choice) => (choice.value ?? choice.label) === answer)) return true;
    if (step.allowCustomAnswer === false) return false;
  }
  return answer.trim().length > 0;
}

export const ActionRecommendation = Schema.Struct({
  optionId: Schema.optionalKey(Schema.String),
  rationale: Schema.String,
  suggestedRule: Schema.optionalKey(TrimmedNonEmptyString),
});
export type ActionRecommendation = typeof ActionRecommendation.Type;

export const ActionResolution = Schema.Struct({
  optionId: Schema.optionalKey(Schema.String),
  answers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  note: Schema.optionalKey(Schema.String),
  rationale: Schema.optionalKey(Schema.String),
  savedRule: Schema.optionalKey(Schema.String),
  sideChatNote: Schema.optionalKey(Schema.String),
});
export type ActionResolution = typeof ActionResolution.Type;

export const ActionUndo = Schema.Struct({
  description: Schema.String,
  instruction: Schema.optionalKey(Schema.String),
  undoneAt: Schema.optionalKey(IsoDateTime),
});
export type ActionUndo = typeof ActionUndo.Type;

export const ActionAskExchange = Schema.Struct({
  id: TrimmedNonEmptyString,
  question: TrimmedNonEmptyString,
  answer: Schema.String,
  createdAt: IsoDateTime,
});
export type ActionAskExchange = typeof ActionAskExchange.Type;

export const ActionProposal = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("check"),
    checkId: GoalCheckId,
    expectedDigest: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("goal"),
    goalId: GoalId,
    operation: Schema.Literals(["pause", "resume", "delete"]),
    expectedDigest: TrimmedNonEmptyString,
  }),
  Schema.Struct({ kind: Schema.Literal("preference"), text: TrimmedNonEmptyString }),
  Schema.Struct({ kind: Schema.Literals(["ask_before_steering", "ask_before_merging"]) }),
  Schema.Struct({ kind: Schema.Literal("protect_branch"), branch: TrimmedNonEmptyString }),
]);
export type ActionProposal = typeof ActionProposal.Type;

export const Action = Schema.Struct({
  deliveryId: Schema.optionalKey(Schema.String),
  proposal: Schema.optionalKey(ActionProposal),
  id: ActionId,
  spaceId: Schema.NullOr(SpaceId),
  checkId: Schema.NullOr(GoalCheckId),
  environmentId: Schema.NullOr(EnvironmentId),
  threadId: Schema.NullOr(ThreadId),
  source: ActionSource,
  sourceRef: Schema.NullOr(Schema.String),
  dedupeKey: TrimmedNonEmptyString,
  kind: ActionKind,
  rank: Schema.Int,
  ask: TrimmedNonEmptyString,
  summary: Schema.String,
  options: Schema.Array(ActionOption),
  steps: Schema.Array(ActionStep),
  recommendation: Schema.NullOr(ActionRecommendation),
  evidence: Schema.Array(EvidenceBlock),
  effect: Schema.NullOr(EffectPayload),
  payloadDigest: Schema.NullOr(Schema.String),
  status: ActionStatus,
  snoozedUntil: Schema.NullOr(IsoDateTime),
  resolvedBy: Schema.NullOr(ActionResolver),
  resolution: Schema.NullOr(ActionResolution),
  undo: Schema.NullOr(ActionUndo),
  sideChatThreadId: Schema.optionalKey(Schema.NullOr(ThreadId)),
  askHistory: Schema.optionalKey(Schema.Array(ActionAskExchange)),
  createdAt: IsoDateTime,
  resolvedAt: Schema.NullOr(IsoDateTime),
});
export type Action = typeof Action.Type;
