import * as Schema from "effect/Schema";
import { AuthEnvironmentScope } from "@t3tools/contracts";
import {
  DeviceId,
  EnvironmentId,
  FleetEventId,
  IsoDateTime,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./ids.ts";

export const EnvironmentRole = Schema.Literals(["master", "worker"]);
export type EnvironmentRole = typeof EnvironmentRole.Type;

export const FleetEnvironmentStatus = Schema.Literals([
  "connected",
  "retrying",
  "auth_failed",
  "revocation_pending",
  "removed",
]);
export type FleetEnvironmentStatus = typeof FleetEnvironmentStatus.Type;

export const FleetEnvironment = Schema.Struct({
  environmentId: EnvironmentId,
  name: TrimmedNonEmptyString,
  role: EnvironmentRole,
  endpointUrl: Schema.String,
  sessionSecretRef: Schema.String,
  scopes: Schema.Array(AuthEnvironmentScope),
  status: FleetEnvironmentStatus,
  t3Version: Schema.NullOr(Schema.String),
  capabilities: Schema.Array(Schema.String),
  versionWarning: Schema.NullOr(Schema.String),
  lastSeenAt: Schema.NullOr(IsoDateTime),
});
export type FleetEnvironment = typeof FleetEnvironment.Type;

export const Device = Schema.Struct({
  id: DeviceId,
  label: TrimmedNonEmptyString,
  masterSessionId: Schema.String,
  enrolledAt: IsoDateTime,
  lastSeenAt: Schema.NullOr(IsoDateTime),
  revokedAt: Schema.NullOr(IsoDateTime),
});
export type Device = typeof Device.Type;

export const DeviceGrant = Schema.Struct({
  deviceId: DeviceId,
  environmentId: EnvironmentId,
  workerSessionId: Schema.String,
  scopes: Schema.Array(AuthEnvironmentScope),
  issuedAt: IsoDateTime,
  revokedAt: Schema.NullOr(IsoDateTime),
});
export type DeviceGrant = typeof DeviceGrant.Type;

export const FleetEventType = Schema.Literals([
  "run_settled",
  "needs_input",
  "input_resolved",
  "pr_changed",
  "workflow_needs_input",
]);
export type FleetEventType = typeof FleetEventType.Type;

export const FleetEvent = Schema.Struct({
  id: FleetEventId,
  environmentId: EnvironmentId,
  threadId: Schema.NullOr(ThreadId),
  runId: Schema.NullOr(RunId),
  type: FleetEventType,
  payload: Schema.Record(Schema.String, Schema.Unknown),
  dedupeKey: TrimmedNonEmptyString,
  observedAt: IsoDateTime,
  processedAt: Schema.NullOr(IsoDateTime),
});
export type FleetEvent = typeof FleetEvent.Type;

export const EnrolmentCredential = Schema.Struct({
  environmentId: EnvironmentId,
  environmentName: Schema.String,
  endpointUrl: Schema.String,
  pairingUrl: Schema.String,
  expiresAt: Schema.optionalKey(Schema.String),
  scopes: Schema.Array(AuthEnvironmentScope),
});
export type EnrolmentCredential = typeof EnrolmentCredential.Type;
