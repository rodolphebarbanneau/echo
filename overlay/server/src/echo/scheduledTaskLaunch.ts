import {
  OrchestratorMcpFailure,
  scheduledTaskThreadMode,
  type OrchestrationV2ThreadShell,
  type OrchestratorMcpScheduleTaskInput,
  type OrchestratorMcpUpdateScheduledTaskInput,
  type ScheduledTask,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as NodePath from "@effect/platform-node/NodePath";
import * as Path from "effect/Path";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

/** A bound run always uses the destination thread's live permissions, checkout and model.
 * Never accept launch options that would silently be ignored, or silently detach an edit. */
export const scheduleDestination = Effect.fn("Echo.scheduleDestination")(function* (
  input: OrchestratorMcpScheduleTaskInput | OrchestratorMcpUpdateScheduledTaskInput,
  current: ThreadId | null,
  existing?: Pick<ScheduledTask, "threadId" | "threadMode">,
) {
  const hasLaunchOptions =
    input.runtimeMode !== undefined ||
    input.modelSelection !== undefined ||
    input.workspaceStrategy !== undefined;
  const mode = input.threadMode;
  if (
    mode &&
    input.freshSession !== undefined &&
    (mode === "fresh_session") !== input.freshSession
  ) {
    return yield* invalid("threadMode and freshSession disagree. Specify only threadMode.");
  }
  if (input.bindToCurrentThread && (!current || mode === "new_thread")) {
    return yield* invalid(
      "Binding requires a current thread in this project and a single-thread destination.",
    );
  }
  const previous = existing ? scheduledTaskThreadMode(existing) : undefined;
  const detached = input.bindToCurrentThread === false || mode === "new_thread";
  const threadId = detached
    ? null
    : input.bindToCurrentThread
      ? current
      : existing
        ? existing.threadId
        : hasLaunchOptions || mode !== undefined
          ? null
          : current;
  if (threadId && hasLaunchOptions) {
    return yield* invalid(
      "A bound task follows its thread. Set bindToCurrentThread=false to change its runtime mode, model or workspace.",
    );
  }
  const threadMode =
    mode ??
    (input.freshSession === true
      ? "fresh_session"
      : detached
        ? "new_thread"
        : input.freshSession === undefined && previous === "fresh_session"
          ? "fresh_session"
          : threadId || previous === "continue" || previous === "fresh_session"
            ? "continue"
            : "new_thread");
  return {
    threadId,
    threadMode,
    ...(detached ? { unbindThread: true } : {}),
  } as const;
});

export function scheduleExecution(
  task: Pick<
    ScheduledTask,
    | "threadId"
    | "threadMode"
    | "runtimeMode"
    | "interactionMode"
    | "modelSelection"
    | "workspaceStrategy"
  >,
  thread: Pick<
    OrchestrationV2ThreadShell,
    "runtimeMode" | "interactionMode" | "modelSelection" | "worktreePath"
  > | null,
) {
  return {
    threadMode: scheduledTaskThreadMode(task),
    runtimeMode: thread?.runtimeMode ?? task.runtimeMode,
    interactionMode: thread?.interactionMode ?? task.interactionMode,
    modelSelection: thread?.modelSelection ?? task.modelSelection,
    workspaceStrategy: !thread
      ? task.workspaceStrategy
      : thread.worktreePath
        ? { type: "existing_worktree" as const, worktreePath: thread.worktreePath }
        : { type: "root" as const },
    settingsSource: thread
      ? ("thread" as const)
      : task.threadId
        ? ("unavailable" as const)
        : ("task" as const),
  };
}

/** A caller cannot turn a scheduled checkout into a new arbitrary working directory. */
export function projectCheckout(requested: string, paths: readonly string[]) {
  return Effect.map(Path.Path, (path) => {
    if (!path.isAbsolute(requested)) return null;
    return (
      paths.find(
        (candidate) => path.isAbsolute(candidate) && path.relative(candidate, requested) === "",
      ) ?? null
    );
  }).pipe(Effect.provide(NodePath.layer));
}
