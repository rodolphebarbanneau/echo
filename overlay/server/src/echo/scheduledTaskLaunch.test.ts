import { expect, it } from "@effect/vitest";
import { ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { projectCheckout, scheduleDestination, scheduleExecution } from "./scheduledTaskLaunch.ts";

const projectId = ProjectId.make("project");
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "test" };
const checkout = "/repository/checkout";
const request = {
  projectId,
  prompt: "Check changes",
  schedule: { type: "interval", everyMs: 60_000 },
  workspaceStrategy: { type: "existing_worktree", worktreePath: checkout },
  threadMode: "fresh_session",
} as const;

it.effect(
  "launch options start a new destination, but never silently override bound settings",
  () =>
    Effect.gen(function* () {
      const task = {
        threadId: ThreadId.make("bound"),
        threadMode: "continue",
        runtimeMode: "full-access",
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        modelSelection,
      } as const;
      const inherited = { projectId, prompt: request.prompt, schedule: request.schedule };
      expect(yield* scheduleDestination(inherited, task.threadId)).toEqual({
        threadId: task.threadId,
        threadMode: "continue",
      });
      const invalid = { ...inherited, freshSession: true, threadMode: "new_thread" as const };
      expect((yield* Effect.result(scheduleDestination(invalid, task.threadId)))._tag).toBe(
        "Failure",
      );
      expect((yield* scheduleDestination(request, task.threadId)).threadId).toBeNull();
      expect((yield* Effect.result(scheduleDestination(request, task.threadId, task)))._tag).toBe(
        "Failure",
      );
      expect(
        yield* scheduleDestination({ ...request, bindToCurrentThread: false }, task.threadId, task),
      ).toEqual({ threadId: null, threadMode: "fresh_session", unbindThread: true });
      const settings = scheduleExecution(task, {
        runtimeMode: "approval-required",
        interactionMode: "default",
        modelSelection: { ...modelSelection, model: "live" },
        worktreePath: checkout,
      });
      expect(settings).toMatchObject({
        runtimeMode: "approval-required",
        modelSelection: { model: "live" },
        settingsSource: "thread",
        workspaceStrategy: request.workspaceStrategy,
      });
      expect(scheduleExecution(task, null).settingsSource).toBe("unavailable");
      expect(yield* projectCheckout("checkout", [checkout])).toBeNull();
    }),
);
