import * as Schema from "effect/Schema";
import {
  EchoProjectId,
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./ids.ts";

export const EchoProjectStatus = Schema.Literals(["active", "archived"]);
export type EchoProjectStatus = typeof EchoProjectStatus.Type;

export const EchoProject = Schema.Struct({
  id: EchoProjectId,
  name: TrimmedNonEmptyString,
  color: Schema.String,
  status: EchoProjectStatus,
  orchestratorThreadId: Schema.NullOr(ThreadId),
  createdAt: IsoDateTime,
});
export type EchoProject = typeof EchoProject.Type;

export const ProjectMember = Schema.Struct({
  echoProjectId: EchoProjectId,
  environmentId: EnvironmentId,
  t3ProjectId: ProjectId,
  addedAt: IsoDateTime,
});
export type ProjectMember = typeof ProjectMember.Type;

export const ManagedThreadPurpose = Schema.Literals(["work", "review", "helper"]);
export type ManagedThreadPurpose = typeof ManagedThreadPurpose.Type;

export const ManagedThread = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  echoProjectId: Schema.NullOr(EchoProjectId),
  launchedByEcho: Schema.Boolean,
  managed: Schema.Boolean,
  purpose: ManagedThreadPurpose,
  autoFollowUps: NonNegativeInt,
  reviewRound: NonNegativeInt,
});
export type ManagedThread = typeof ManagedThread.Type;
