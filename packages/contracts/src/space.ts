import { ProjectIconOverride } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import {
  ActionId,
  SpaceId,
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  ScopedProjectRef,
  ThreadId,
  TrimmedNonEmptyString,
} from "./ids.ts";

export const SpaceStatus = Schema.Literals(["active", "archived"]);
export type SpaceStatus = typeof SpaceStatus.Type;

export const SpaceIconDefinition = Schema.Union([
  ProjectIconOverride,
  Schema.Struct({
    kind: Schema.Literal("image"),
    digest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  }),
]);
export type SpaceIconDefinition = typeof SpaceIconDefinition.Type;

export const Space = Schema.Struct({
  id: SpaceId,
  name: TrimmedNonEmptyString,
  color: Schema.String,
  description: Schema.String,
  pinned: Schema.Boolean,
  position: NonNegativeInt,
  icon: Schema.NullOr(SpaceIconDefinition),
  updatedAt: IsoDateTime,
  status: SpaceStatus,
  orchestratorThreadId: Schema.NullOr(ThreadId),
  createdAt: IsoDateTime,
});
export type Space = typeof Space.Type;

export const SpaceProject = Schema.Struct({
  spaceId: SpaceId,
  project: ScopedProjectRef,
  addedAt: IsoDateTime,
});
export type SpaceProject = typeof SpaceProject.Type;

/** A null owner is a persisted choice. No row means the native thread hasn't been observed. */
export const ThreadAssignment = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  spaceId: Schema.NullOr(SpaceId),
  source: Schema.Literals(["migration", "discovery", "worker", "bind", "move"]),
  revision: NonNegativeInt,
});
export type ThreadAssignment = typeof ThreadAssignment.Type;

export const ManagedThreadPurpose = Schema.Literals(["work", "review", "helper"]);
export type ManagedThreadPurpose = typeof ManagedThreadPurpose.Type;

export const ManagedThread = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  spaceId: Schema.NullOr(SpaceId),
  launchedByEcho: Schema.Boolean,
  managed: Schema.Boolean,
  purpose: ManagedThreadPurpose,
  assistanceActionId: Schema.optionalKey(ActionId),
  autoFollowUps: NonNegativeInt,
  reviewRound: NonNegativeInt,
});
export type ManagedThread = typeof ManagedThread.Type;
