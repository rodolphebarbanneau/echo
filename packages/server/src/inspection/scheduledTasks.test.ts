import { EnvironmentId, ProjectId, SpaceId } from "@echo/contracts";
import { WS_METHODS } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { jsonUtf8ByteLength } from "../mcp/mcpResponseBudget.ts";
import { inspectScheduledTasks } from "./scheduledTasks.ts";
import type { InspectionContext } from "./types.ts";

const projectId = ProjectId.make("project-a");
const createdAt = "2026-03-16T08:00:00.000Z";
const task = {
  id: "task-a",
  title: "Check staging",
  projectId,
  threadId: null,
  schedule: { type: "interval", everyMs: 180_000 },
  enabled: true,
  prompt: "private-prompt",
  gateScript: "echo private-gate",
  runtimeMode: "full-access",
  interactionMode: "default",
  modelSelection: { instanceId: "codex", model: "stored-model" },
  workspaceStrategy: { type: "root" },
  createdBy: "user",
  creationSource: "web",
  createdAt,
  updatedAt: createdAt,
  lastRunStatus: "failed",
  lastRunError: "private-error",
  runCount: 1,
  nextRunAt: "2026-03-16T08:03:00.000Z",
  lastRunAt: createdAt,
};

const thread = {
  id: "thread-a",
  projectId,
  deletedAt: null,
  runtimeMode: "approval-required",
  interactionMode: "plan",
  modelSelection: { instanceId: "claude", model: "live-model" },
  worktreePath: "/checkout/review",
};
const bound = { ...task, threadId: thread.id };

function context(
  inventory: unknown,
  overrides: Partial<InspectionContext> = {},
): InspectionContext {
  return {
    spaceId: SpaceId.make("space-a"),
    environmentId: EnvironmentId.make("environment-a"),
    projectId,
    project: { name: "Staging", workspaceRoot: "/checkout", repositoryIdentity: null },
    limit: 10,
    shared: false,
    canReadThread: (id) => id === thread.id,
    readThread: async (id) => {
      expect(id).toBe(thread.id);
      return thread;
    },
    rpc: async <T>(...request: Parameters<InspectionContext["rpc"]>) => {
      expect(request).toEqual([
        WS_METHODS.scheduledTasksSubscribe,
        {},
        { stream: true, firstChunkOnly: true },
      ]);
      return inventory as T;
    },
    ...overrides,
  };
}

describe("scheduled task inspection", () => {
  it("reads each destination once per page and never fetches a later page's shell", async () => {
    const calls: string[] = [];
    const page = await inspectScheduledTasks(
      context(
        {
          tasks: [
            bound,
            { ...bound, id: "task-b" },
            { ...bound, id: "task-c", threadId: "thread-c" },
          ],
        },
        {
          limit: 2,
          canReadThread: () => true,
          readThread: async (id) => {
            calls.push(id);
            return thread;
          },
        },
      ),
    );
    expect(page.items).toHaveLength(2);
    expect(page.nextCursor).toBeDefined();
    expect(calls).toEqual([thread.id]);
  });

  it("uses a bound thread's live permissions, checkout and model, including legacy tasks", async () => {
    const page = await inspectScheduledTasks(context({ tasks: [bound] }));
    expect(page).toMatchObject({
      status: "available",
      items: [
        {
          id: task.id,
          title: task.title,
          enabled: true,
          lastRunStatus: "failed",
          gateScriptConfigured: true,
          nextRunAt: task.nextRunAt,
          schedule: task.schedule,
          threadMode: "continue",
          reportDestination: { type: "bound_thread", threadId: thread.id },
          settingsSource: "thread",
          effectiveSettings: {
            status: "available",
            runtimeMode: "approval-required",
            interactionMode: "plan",
            modelSelection: thread.modelSelection,
            workspaceStrategy: { type: "existing_worktree", worktreePath: thread.worktreePath },
          },
        },
      ],
    });
    expect(JSON.stringify(page)).not.toMatch(/stored-model|full-access|private-/);
  });

  it("distinguishes first-run binding, fresh sessions, and a new thread on every run", async () => {
    const page = await inspectScheduledTasks(
      context({
        tasks: [
          task,
          { ...task, id: "task-b", threadMode: "continue" },
          { ...task, id: "task-c", threadMode: "fresh_session" },
          { ...bound, id: "task-d", threadMode: "fresh_session" },
        ],
      }),
    );
    expect(page.items).toMatchObject([
      {
        settingsSource: "task",
        threadMode: "new_thread",
        reportDestination: { type: "new_thread_each_run" },
        effectiveSettings: {
          runtimeMode: task.runtimeMode,
          modelSelection: task.modelSelection,
          workspaceStrategy: { type: "root" },
        },
      },
      { threadMode: "continue", reportDestination: { type: "thread_on_first_run" } },
      { threadMode: "fresh_session", reportDestination: { type: "thread_on_first_run" } },
      {
        threadMode: "fresh_session",
        reportDestination: { type: "bound_thread", threadId: thread.id },
      },
    ]);
  });

  it("reports the server zone, daily default, legacy interval clamp and one-shot instant", async () => {
    const fixed = { ...task, schedule: { type: "fixed_time", timeOfDay: "08:00", weekdays: [] } };
    const page = await inspectScheduledTasks(
      context({
        timeZone: "Europe/Paris",
        tasks: [
          fixed,
          { ...task, id: "task-b", schedule: { type: "interval", everyMs: 5_000 } },
          { ...task, id: "task-c", schedule: { type: "once", runAt: createdAt } },
        ],
      }),
    );
    expect(page.items).toMatchObject([
      {
        schedule: { timeZone: "Europe/Paris", weekdays: [0, 1, 2, 3, 4, 5, 6], timeOfDay: "08:00" },
      },
      { schedule: { everyMs: 60_000, configuredEveryMs: 5_000 } },
      { schedule: { type: "once", runAt: createdAt } },
    ]);
    const legacy = await inspectScheduledTasks(context({ tasks: [fixed] }));
    expect(legacy.items).toMatchObject([
      { schedule: { timeZone: null, timeZoneStatus: "unverifiable" } },
    ]);
  });

  it("projects webhook controls without URLs, secrets, filters, scripts or error text", async () => {
    const page = await inspectScheduledTasks(
      context({
        tasks: [
          {
            ...task,
            title: "Rollout token=private-key",
            webhook: {
              url: "https://example.com/private-token",
              path: "/private-path",
              hasSecret: true,
            },
            schedule: {
              type: "webhook",
              signature: { header: "private-header", encoding: "hex", prefix: "private-prefix" },
              dedupe: { coalesceKey: "{{body.private-key}}" },
              filters: [{ path: "body.event", op: "equals", value: "private-filter" }],
              maxDeliveryAgeMinutes: 45,
            },
            blockedByPolicy: "private-organization",
          },
        ],
      }),
    );
    expect(page.items).toMatchObject([
      {
        blockedByPolicy: true,
        schedule: {
          type: "webhook",
          signatureRequired: true,
          filterCount: 1,
          maxDeliveryAgeMinutes: 45,
          coalesceWindowSeconds: 120,
        },
      },
    ]);
    expect(JSON.stringify(page)).not.toContain("private-");
  });

  it("never fetches or names other projects' or Spaces' threads or ambiguous shared tasks", async () => {
    const hidden = [
      { ...bound, id: "private-task", threadId: "private-thread" },
      { ...task, id: "private-shared" },
      { ...task, id: "private-project", projectId: "other-project" },
    ];
    const ctx = context(
      { tasks: hidden },
      {
        shared: true,
        readThread: async () => {
          throw new Error("unexpected lookup");
        },
      },
    );
    const denied = await inspectScheduledTasks(ctx);
    expect(denied).toMatchObject({ status: "inaccessible", items: [] });
    expect(JSON.stringify(denied)).not.toContain("private-");
    const page = await inspectScheduledTasks(
      context({ tasks: [...hidden, bound] }, { shared: true }),
    );
    expect(page).toMatchObject({
      status: "available",
      items: [{ id: bound.id }],
      reason: expect.stringContaining("Partial"),
    });
    expect(JSON.stringify(page)).not.toContain("private-");
    expect(page.nextCursor).toBeUndefined();
  });

  it("discards results after ownership changes during a read or a thread moves projects", async () => {
    let allowed = true;
    const ctx = context(
      { tasks: [bound] },
      {
        canReadThread: () => allowed,
        readThread: async () => {
          allowed = false;
          return thread;
        },
      },
    );
    expect(await inspectScheduledTasks(ctx)).toMatchObject({ status: "inaccessible", items: [] });
    const moved = context(
      { tasks: [bound] },
      {
        readThread: async () => ({ ...thread, projectId: "other-project" }),
      },
    );
    expect(await inspectScheduledTasks(moved)).toMatchObject({ status: "unverifiable", items: [] });
  });

  it("does not present stored launch defaults as effective for deleted, unreadable or malformed threads", async () => {
    for (const value of [
      null,
      { ...thread, deletedAt: createdAt },
      { ...thread, runtimeMode: "unknown" },
    ]) {
      const page = await inspectScheduledTasks(
        context({ tasks: [bound] }, { readThread: async () => value }),
      );
      expect(page.items).toMatchObject([
        {
          settingsSource: "unavailable",
          effectiveSettings: { status: "unverifiable" },
        },
      ]);
      expect(JSON.stringify(page)).not.toMatch(/stored-model|live-model|full-access/);
    }
  });

  it("treats a verified empty inventory differently from unsupported or corrupted data", async () => {
    const other = { ...bound, projectId: "other-project" };
    expect(await inspectScheduledTasks(context({ tasks: [other] }))).toEqual({
      status: "absent",
      items: [],
    });
    for (const data of [
      null,
      {},
      { tasks: [{ ...task, schedule: { type: "future" } }] },
      { tasks: [task, task] },
    ]) {
      expect(await inspectScheduledTasks(context(data))).toMatchObject({
        status: "unverifiable",
        items: [],
      });
    }
  });

  it("paginates in stable order, stops before the byte budget and rejects stale continuations", async () => {
    const tasks = Array.from({ length: 60 }, (_, i) => ({
      ...task,
      id: `task-${i}`,
      title: "🌊".repeat(300),
    }));
    const first = await inspectScheduledTasks(context({ tasks }, { limit: 60 }));
    expect(first.items.length).toBeGreaterThan(0);
    expect(first.items.length).toBeLessThan(60);
    expect(jsonUtf8ByteLength(first)).toBeLessThan(13_000);
    const cursor = first.nextCursor!;
    const second = await inspectScheduledTasks(
      context({ tasks: tasks.toReversed() }, { cursor, limit: 1 }),
    );
    expect(second.items).toMatchObject([
      { id: tasks.map((entry) => entry.id).sort()[first.items.length] },
    ]);
    const stale = await inspectScheduledTasks(context({ tasks: tasks.slice(1) }, { cursor }));
    expect(stale).toMatchObject({ status: "unverifiable", items: [] });
  });
});
