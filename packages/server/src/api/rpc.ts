import {
  ECHO_RPC_METHODS,
  EchoRpcError,
  OrchestratorProfile,
  type SpaceId,
  type EchoRpcMethod,
  type EnvironmentId,
  type GoalCheckId,
  type GoalId,
  type ThreadId,
} from "@echo/contracts";
import type { EchoAuthenticatedUser } from "../host/EchoHost.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";

export interface RpcRequest {
  /** Persist a synchronous SQLite change together with its replay receipt.
   * Run network calls, timers and notifications outside this callback. */
  readonly commit: <T>(write: () => T) => T;
  readonly actor: string;
  readonly method: EchoRpcMethod;
  readonly payload: Record<string, unknown>;
  readonly user: EchoAuthenticatedUser;
}

// The host transports subscriptions as a stream. Every unary method must have a handler.
export type RpcHandlers = Record<
  Exclude<EchoRpcMethod, typeof ECHO_RPC_METHODS.syncSubscribe>,
  (request: RpcRequest) => unknown
>;

export type EnsureOrchestratorThread = (
  actor: string,
  spaceId: SpaceId | null,
) => Promise<{
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly workspacePath: string;
  readonly title: string;
  readonly provider: string;
  readonly model: string;
  readonly effort?: string;
  readonly options?: OrchestratorProfile["options"];
}>;

export type ApplyOrchestratorProfile = (
  spaceId: SpaceId | null,
  input: OrchestratorProfile,
) => Promise<OrchestratorProfile>;

export function requireRpcString(payload: Record<string, unknown>, key: string): string {
  const val = payload[key];
  if (typeof val !== "string" || val.trim().length === 0) {
    throw new EchoRpcError({
      code: "invalid_input",
      reason: `Missing or invalid required field "${key}".`,
    });
  }
  return val.trim();
}

export function requireRpcBoolean(payload: Record<string, unknown>, key: string): boolean {
  const value = payload[key];
  if (typeof value !== "boolean") {
    throw new EchoRpcError({ code: "invalid_input", reason: `Expected a boolean for "${key}".` });
  }
  return value;
}

export function requireScope(payload: Record<string, unknown>): SpaceId | null {
  // Only an explicit null targets Root. A missing or misspelled field must never broaden scope.
  return payload.spaceId === null ? null : (requireRpcString(payload, "spaceId") as SpaceId);
}

export function requireActiveSpace(store: OrchestrationStore, spaceId: SpaceId) {
  const space = requireSpace(store, spaceId);
  if (space.status !== "active") {
    throw new EchoRpcError({ code: "conflict", reason: "Restore this Space before using it." });
  }
  return space;
}

export function requireSpace(store: OrchestrationStore, spaceId: SpaceId) {
  const space = store.getSpace(spaceId);
  if (!space) {
    throw new EchoRpcError({ code: "not_found", reason: `Space not found: ${spaceId}` });
  }
  return space;
}

export function requireGoal(store: OrchestrationStore, goalId: GoalId) {
  const goal = store.goals.getGoal(goalId);
  if (!goal) {
    throw new EchoRpcError({ code: "not_found", reason: `Goal not found: ${goalId}` });
  }
  return goal;
}

export function requireCheck(
  store: OrchestrationStore,
  checkId: GoalCheckId,
  status?: "active" | "proposed",
) {
  const check = store.goals.getCheck(checkId);
  if (!check) {
    throw new EchoRpcError({ code: "not_found", reason: `Check not found: ${checkId}` });
  }
  if (status && check.status !== status)
    throw new EchoRpcError({
      code: "conflict",
      reason: "The check changed. Refresh before deciding.",
    });
  return check;
}
