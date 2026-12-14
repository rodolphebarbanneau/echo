import {
  OrchestratorMcpFailure,
  type EnvironmentId,
  type ModelSelection,
  type OrchestrationV2ThreadLaunchWorkspaceStrategy,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type OrchestratorMcpScheduleTaskInput,
  type OrchestratorMcpScheduledTask,
  type OrchestratorMcpTarget,
  type OrchestratorMcpUpdateScheduledTaskInput,
  type ProjectId,
  type ProviderInteractionMode,
  type RuntimeMode,
  type ScheduledTask,
  type ScheduledTaskId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { resolveRuntimeMode } from "../../mcp/delegatedTaskModes.ts";
import type { McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import type { ThreadManagementServiceShape } from "../../orchestration-v2/ThreadManagementService.ts";
import type { GitVcsDriver } from "../../vcs/GitVcsDriver.ts";
import { projectCheckout, scheduleDestination, scheduleExecution } from "../scheduledTaskLaunch.ts";

export type ScheduledTaskExecutionSummary = ReturnType<typeof scheduleExecution> & {
  readonly environmentId: EnvironmentId;
};

interface ScheduledTaskModeLimits {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
}

interface ScheduledTaskResolvedTarget {
  readonly modelSelection: ModelSelection;
  readonly supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined;
}

export interface ScheduledTaskMcpDeps<TProject extends { readonly workspaceRoot: string }> {
  readonly gitDriver: Pick<GitVcsDriver["Service"], "listWorktreePaths">;
  readonly threadManagement: Pick<
    ThreadManagementServiceShape,
    "getThreadShell" | "isProviderInstanceEnabledForProject"
  >;
  readonly requireProject: (
    projectId: ProjectId,
  ) => Effect.Effect<TProject, OrchestratorMcpFailure>;
  readonly scheduledTaskWorkspaceStrategy: (
    boundToThread: boolean,
    projectId: ProjectId,
  ) => Effect.Effect<OrchestrationV2ThreadLaunchWorkspaceStrategy, OrchestratorMcpFailure>;
  readonly projectDefaultModelSelection: (
    project: TProject,
  ) => Effect.Effect<ModelSelection, OrchestratorMcpFailure>;
  readonly resolveTargetRechecking: (input: {
    readonly parent: {
      readonly thread: Pick<
        OrchestrationV2ThreadProjection["thread"],
        "modelSelection" | "runtimeMode" | "projectId"
      >;
    };
    readonly target: OrchestratorMcpTarget | undefined;
    readonly providers: ReadonlyArray<ServerProvider>;
    readonly cwd: string | undefined;
  }) => Effect.Effect<ScheduledTaskResolvedTarget, OrchestratorMcpFailure>;
  readonly loadProviders: Effect.Effect<ReadonlyArray<ServerProvider>>;
  readonly withinLimits: (
    limits: ScheduledTaskModeLimits,
    modes: ScheduledTaskModeLimits,
  ) => boolean;
  readonly buildSummary: (
    task: ScheduledTask,
    mayRun: boolean,
    execution: ScheduledTaskExecutionSummary,
  ) => OrchestratorMcpScheduledTask;
}

const failure = (code: OrchestratorMcpFailure["code"], message: string) =>
  new OrchestratorMcpFailure({ code, message });

export function scheduledTaskAccess<
  TThread extends Pick<OrchestrationV2ThreadShell, "runtimeMode" | "interactionMode" | "deletedAt">,
>(
  task: Pick<ScheduledTask, "threadId" | "runtimeMode" | "interactionMode">,
  bound: TThread | null,
  limits: ScheduledTaskModeLimits | undefined,
  withinLimits: (limits: ScheduledTaskModeLimits, modes: ScheduledTaskModeLimits) => boolean,
) {
  const thread = bound?.deletedAt === null ? bound : null;
  // A bound task inherits its thread's permission limits. If the thread is
  // missing, deleted or unreadable, withhold the run URL until we can check them.
  const mayRun =
    limits !== undefined &&
    withinLimits(limits, task) &&
    (task.threadId === null || (thread !== null && withinLimits(limits, thread)));
  return { thread, mayRun };
}

export function createScheduledTaskMcpIntegration<
  TProject extends { readonly workspaceRoot: string },
>(deps: ScheduledTaskMcpDeps<TProject>) {
  const summarize = Effect.fn("Echo.scheduledTaskMcp.summarize")(function* (
    scope: McpInvocationScope,
    task: ScheduledTask,
    live = false,
    limits?: ScheduledTaskModeLimits,
  ): Effect.fn.Return<OrchestratorMcpScheduledTask> {
    const bound =
      task.threadId === null
        ? null
        : yield* deps.threadManagement
            .getThreadShell(task.threadId)
            .pipe(Effect.orElseSucceed(() => null));
    const { thread, mayRun } = scheduledTaskAccess(
      task,
      bound,
      live ? limits : undefined,
      deps.withinLimits,
    );
    return deps.buildSummary(task, mayRun, {
      environmentId: scope.environmentId,
      ...scheduleExecution(task, thread),
    });
  });

  const list = Effect.fn("Echo.scheduledTaskMcp.list")(function* (
    scope: McpInvocationScope,
    tasks: ReadonlyArray<ScheduledTask>,
    projectId: ProjectId | undefined,
    scheduledTaskId: ScheduledTaskId | undefined,
  ): Effect.fn.Return<Array<OrchestratorMcpScheduledTask>> {
    const matching = tasks.filter(
      (task) =>
        (projectId === undefined || task.projectId === projectId) &&
        (scheduledTaskId === undefined || task.id === scheduledTaskId),
    );
    return yield* Effect.forEach(
      matching,
      (task) =>
        Effect.gen(function* () {
          const summary = yield* summarize(scope, task);
          if (scheduledTaskId !== undefined) return summary;
          const { prompt: _prompt, ...row } = summary;
          return row;
        }),
      { concurrency: 8 },
    );
  });

  const resolveLaunch = Effect.fn("Echo.scheduledTaskMcp.resolveLaunch")(function* (
    input: OrchestratorMcpScheduleTaskInput | OrchestratorMcpUpdateScheduledTaskInput,
    parent: Pick<OrchestrationV2ThreadProjection, "thread"> | undefined,
    ceiling: RuntimeMode,
    projectId: ProjectId,
    existing?: ScheduledTask,
  ) {
    if (
      existing !== undefined &&
      input.projectId !== undefined &&
      input.projectId !== existing.projectId
    ) {
      return yield* failure(
        "invalid_request",
        "Move a task between projects in Settings so you can review its checkout and credentials.",
      );
    }
    const current = parent?.thread.projectId === projectId ? parent.thread.id : null;
    const destination = yield* scheduleDestination(input, current, existing);
    const bound = destination.threadId !== null;
    let workspaceStrategy =
      input.workspaceStrategy ??
      (existing !== undefined && bound === (existing.threadId !== null)
        ? existing.workspaceStrategy
        : yield* deps.scheduledTaskWorkspaceStrategy(bound, projectId));
    if (input.workspaceStrategy?.type === "existing_worktree") {
      const project = yield* deps.requireProject(projectId);
      const paths = yield* deps.gitDriver
        .listWorktreePaths(project.workspaceRoot)
        .pipe(
          Effect.mapError(() =>
            failure("invalid_request", "Could not verify this project's worktrees."),
          ),
        );
      const worktreePath = yield* projectCheckout(input.workspaceStrategy.worktreePath, paths);
      if (!worktreePath) {
        return yield* failure("invalid_request", "Choose a checkout belonging to this project.");
      }
      workspaceStrategy = { ...input.workspaceStrategy, worktreePath };
    }
    const modelSelection =
      input.modelSelection ??
      existing?.modelSelection ??
      parent?.thread.modelSelection ??
      (yield* deps.projectDefaultModelSelection(yield* deps.requireProject(projectId)));
    const runtimeMode = input.runtimeMode ?? existing?.runtimeMode ?? ceiling;
    if (input.modelSelection === undefined && input.runtimeMode === undefined) {
      return { ...destination, workspaceStrategy, modelSelection, runtimeMode };
    }
    // Reject permission escalation before any provider scan. Reuse delegated target validation
    // for model availability, options (including effort) and provider-specific runtime support.
    yield* resolveRuntimeMode(ceiling, runtimeMode);
    const instanceId = modelSelection.instanceId;
    if (
      !(yield* deps.threadManagement.isProviderInstanceEnabledForProject({
        projectId,
        instanceId,
      }))
    ) {
      return yield* failure(
        "provider_unavailable",
        "This provider is disabled in the target project.",
      );
    }
    const project = yield* deps.requireProject(projectId);
    const target = yield* deps.resolveTargetRechecking({
      parent: {
        thread: {
          projectId,
          runtimeMode: ceiling,
          modelSelection: parent?.thread.modelSelection ?? {
            instanceId,
            model: modelSelection.model,
          },
        },
      },
      target: {
        providerInstanceId: instanceId,
        model: modelSelection.model,
        options: modelSelection.options ?? [],
      },
      providers: yield* deps.loadProviders,
      cwd:
        workspaceStrategy.type === "existing_worktree"
          ? workspaceStrategy.worktreePath
          : project.workspaceRoot,
    });
    return {
      ...destination,
      workspaceStrategy,
      modelSelection: target.modelSelection,
      runtimeMode: yield* resolveRuntimeMode(ceiling, runtimeMode, target),
    };
  });

  return {
    list,
    resolveLaunch,
    summarize,
  } as const;
}
