import { redactCredentials } from "../redaction.ts";
import type { WidgetBuildRequester } from "../widgets/builderScope.ts";
import type {
  BoardId,
  McpToolName,
  SpaceId,
  EnvironmentId,
  GoalCheckId,
  ProjectId,
  RunId,
  EffectId,
  ThreadId,
  WidgetRecord,
  WidgetSlug,
} from "@echo/contracts";
import type { ActionFactory } from "../engine/ActionFactory.ts";
import type { Budgets } from "../engine/Budgets.ts";
import type { EffectExecutor } from "../engine/EffectExecutor.ts";
import type {
  OrchestratorThreads,
  OrchestratorTokenBinding,
} from "../engine/OrchestratorThreads.ts";
import type { WakeDispatcher } from "../engine/WakeDispatcher.ts";
import type { EvidenceResolver } from "../evidence/EvidenceResolver.ts";
import type { FleetMirror } from "../fleet/FleetMirror.ts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import type { PublicGitHubReaderOptions } from "../inspection/publicGitHub.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import type { WidgetRepository } from "../widgets/WidgetRepository.ts";
import type { WidgetRunner } from "../widgets/WidgetRunner.ts";

export interface ToolServices {
  readonly ensureHelperProject?: import("../host/EchoHost.ts").EchoHost["ensureHelperProject"];
  readonly store: OrchestrationStore;
  readonly gateway: T3Gateway;
  readonly mirror?: FleetMirror;
  readonly budgets?: Budgets;
  readonly actionFactory: ActionFactory;
  readonly executor: EffectExecutor;
  readonly evidence: EvidenceResolver;
  readonly threads: OrchestratorThreads;
  readonly dispatcher: WakeDispatcher;
  readonly widgets: WidgetRunner;
  readonly widgetRepo?: WidgetRepository;
  readonly publicGitHub?: PublicGitHubReaderOptions;
  readonly startWidgetBuild?: (input: {
    readonly requester: WidgetBuildRequester;
    readonly actor: string;
    readonly prompt: string;
    readonly slug?: WidgetSlug;
    readonly targetBoardId?: BoardId | null;
    readonly placeOnRootBoard?: boolean;
  }) => Promise<{
    readonly widget: WidgetRecord;
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  }>;
}

export interface ToolCall {
  readonly commit: <T>(write: () => T) => T;
  readonly actor: string;
  readonly args: Record<string, unknown>;
  readonly binding: OrchestratorTokenBinding;
  readonly activeWake: ReturnType<WakeDispatcher["getActiveWake"]> | null;
  readonly operationId: EffectId | undefined;
  readonly activeRunId: RunId | undefined;
}

export type ToolHandlers = Record<McpToolName, (call: ToolCall) => unknown>;

export function redactCredentialsForJson(data: unknown) {
  return JSON.stringify(data, (_, value: unknown) =>
    typeof value === "string" ? redactCredentials(value) : value,
  );
}

export function requireNonEmptyString(args: Record<string, unknown>, key: string): string {
  const val = args[key];
  if (typeof val !== "string" || val.trim().length === 0) {
    throw new Error(`Invalid or missing required argument "${key}" (expected non-empty string).`);
  }
  return val.trim();
}

export function requireString(args: Record<string, unknown>, key: string): string {
  const val = args[key];
  if (typeof val !== "string") {
    throw new Error(`Invalid or missing required argument "${key}" (expected string).`);
  }
  return val;
}

export function requireInteger(args: Record<string, unknown>, key: string): number {
  const val = args[key];
  if (typeof val !== "number" || !Number.isInteger(val)) {
    throw new Error(`Invalid or missing required argument "${key}" (expected integer).`);
  }
  return val;
}

export function requireEnum<T extends string>(
  args: Record<string, unknown>,
  key: string,
  allowed: ReadonlyArray<T>,
): T {
  const val = args[key];
  if (typeof val !== "string" || !allowed.includes(val as T)) {
    throw new Error(
      `Invalid or missing required argument "${key}" (expected one of: ${allowed.join(", ")}).`,
    );
  }
  return val as T;
}

export function requireSpaceScope(binding: OrchestratorTokenBinding): SpaceId {
  if (binding.scope !== "space" || !binding.spaceId) {
    throw new Error("This tool requires a space-scoped orchestrator token.");
  }
  return binding.spaceId;
}

export function assertCheckInSpace(
  store: OrchestrationStore,
  spaceId: SpaceId,
  checkId: GoalCheckId,
): void {
  const check = store.goals.getCheck(checkId);
  if (!check) throw new Error(`GoalCheck not found: ${checkId}`);
  const goal = store.goals.getGoal(check.goalId);
  if (!goal || goal.spaceId !== spaceId) {
    throw new Error(
      `Scope violation: GoalCheck "${checkId}" does not belong to space "${spaceId}".`,
    );
  }
}

export function assertMemberInSpace(
  store: OrchestrationStore,
  spaceId: SpaceId,
  environmentId: EnvironmentId,
  projectId: ProjectId,
): void {
  if (
    projectId.startsWith("echo_internal_") ||
    projectId.startsWith("echo_helper_") ||
    !store.hasSpaceProject(spaceId, environmentId, projectId)
  ) {
    throw new Error(
      `Scope violation: Project "${environmentId}/${projectId}" is not a member of Space "${spaceId}".`,
    );
  }
}

/** A shared Project or a proof link cannot give an orchestrator access to another Space’s worker. */
export function assertThreadInSpace(
  store: OrchestrationStore,
  spaceId: SpaceId,
  environmentId: EnvironmentId,
  threadId: ThreadId,
): void {
  const owner = store.resolveThreadSpace(environmentId, threadId);
  if (owner === spaceId) return;
  const reason = owner
    ? `belongs to another space ("${owner}")`
    : `is not confirmed to belong to space "${spaceId}"`;
  throw new Error(`Scope violation: Thread "${environmentId}/${threadId}" ${reason}.`);
}
