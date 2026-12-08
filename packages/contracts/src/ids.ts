import * as Schema from "effect/Schema";
import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  RunId,
  RuntimeMode,
  ScopedProjectRef,
  ScopedThreadRef,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "@t3tools/contracts";

export {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  RunId,
  RuntimeMode,
  ScopedProjectRef,
  ScopedThreadRef,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
};

export const EchoProjectId = TrimmedNonEmptyString.pipe(Schema.brand("EchoProjectId"));
export type EchoProjectId = typeof EchoProjectId.Type;

export const GoalId = TrimmedNonEmptyString.pipe(Schema.brand("GoalId"));
export type GoalId = typeof GoalId.Type;

export const GoalCheckId = TrimmedNonEmptyString.pipe(Schema.brand("GoalCheckId"));
export type GoalCheckId = typeof GoalCheckId.Type;

export const ThreadLinkId = TrimmedNonEmptyString.pipe(Schema.brand("ThreadLinkId"));
export type ThreadLinkId = typeof ThreadLinkId.Type;

export const ActionId = TrimmedNonEmptyString.pipe(Schema.brand("ActionId"));
export type ActionId = typeof ActionId.Type;

export const EffectId = TrimmedNonEmptyString.pipe(Schema.brand("EffectId"));
export type EffectId = typeof EffectId.Type;

export const WakeId = TrimmedNonEmptyString.pipe(Schema.brand("WakeId"));
export type WakeId = typeof WakeId.Type;

export const LearnedRuleId = TrimmedNonEmptyString.pipe(Schema.brand("LearnedRuleId"));
export type LearnedRuleId = typeof LearnedRuleId.Type;

export const DeviceId = TrimmedNonEmptyString.pipe(Schema.brand("DeviceId"));
export type DeviceId = typeof DeviceId.Type;

export const FleetEventId = TrimmedNonEmptyString.pipe(Schema.brand("FleetEventId"));
export type FleetEventId = typeof FleetEventId.Type;

export const BoardId = TrimmedNonEmptyString.pipe(Schema.brand("BoardId"));
export type BoardId = typeof BoardId.Type;

export const BoardWidgetId = TrimmedNonEmptyString.pipe(Schema.brand("BoardWidgetId"));
export type BoardWidgetId = typeof BoardWidgetId.Type;

export const WidgetId = TrimmedNonEmptyString.pipe(Schema.brand("WidgetId"));
export type WidgetId = typeof WidgetId.Type;

export const ActivityId = TrimmedNonEmptyString.pipe(Schema.brand("ActivityId"));
export type ActivityId = typeof ActivityId.Type;

export const ClientMutationId = TrimmedNonEmptyString.pipe(Schema.brand("ClientMutationId"));
export type ClientMutationId = typeof ClientMutationId.Type;

export const WidgetSlug = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,62}$/),
).pipe(Schema.brand("WidgetSlug"));
export type WidgetSlug = typeof WidgetSlug.Type;

export const BoardSlug = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,62}$/),
).pipe(Schema.brand("BoardSlug"));
export type BoardSlug = typeof BoardSlug.Type;

export const ECHO_API_VERSION = 1 as const;
export const ECHO_SERVER_VERSION = "0.1.0" as const;

export const EchoCapability = Schema.Literals([
  "actions.inbox",
  "actions.ask_first",
  "goals.core",
  "orchestration.core",
  "boards.core",
  "widgets.custom",
  "fleet.enrol",
  "verifier.command",
  "widget.exec",
]);
export type EchoCapability = typeof EchoCapability.Type;
