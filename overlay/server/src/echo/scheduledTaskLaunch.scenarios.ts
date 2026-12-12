import { expect, it } from "@effect/vitest";
import {
  OrchestratorMcpScheduleTaskInput,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Layer from "effect/Layer";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as Mcp from "../mcp/OrchestratorMcpService.ts";
const instanceId = ProviderInstanceId.make("codex");
const projectId = ProjectId.make("project");
const now = "2026-09-13T00:00:00.000Z";
const modelSelection = { instanceId, model: "test" };
const checkout = "/repository/checkout";
const provider: ServerProvider = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "test",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: now,
  models: [
    {
      slug: "test",
      name: "Test",
      isCustom: false,
      capabilities: {
        optionDescriptors: [
          {
            type: "select",
            id: "reasoningEffort",
            label: "Effort",
            role: "reasoning",
            options: [
              { id: "high", label: "High" },
              { id: "low", label: "Low" },
            ],
          },
        ],
      },
    },
  ],
  slashCommands: [],
  skills: [],
};

export const launchFixtures = {
  project: {
    getById: () =>
      Effect.succeedSome({
        id: projectId,
        title: "Project",
        workspaceRoot: "/repository",
        defaultModelSelection: modelSelection,
        scripts: [],
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      }),
  },
  registry: { getProviders: Effect.succeed([provider]) },
  adapters: { list: () => Effect.succeed([instanceId]) },
  threads: { isProviderInstanceEnabledForProject: () => Effect.succeed(true) },
  git: { listWorktreePaths: () => Effect.succeed([checkout]) },
};

const decodeRequest = Schema.decodeSync(OrchestratorMcpScheduleTaskInput);

export function registerScheduledLaunchTests<E>(
  layer: Layer.Layer<Mcp.OrchestratorMcpService, E>,
  client: McpInvocationScope,
) {
  const request = decodeRequest({
    prompt: "Check changes",
    projectId,
    schedule: { type: "interval", everyMs: 60_000 },
    runtimeMode: "approval-required",
    modelSelection: { ...modelSelection, options: { reasoningEffort: "high" } },
    workspaceStrategy: { type: "existing_worktree", worktreePath: checkout },
    threadMode: "fresh_session",
  });

  it.effect("MCP creates, lists and edits a scheduled launch in the native scheduler", () =>
    Effect.gen(function* () {
      const mcp = yield* Mcp.OrchestratorMcpService;
      const created = yield* mcp.scheduleTask(client, request);
      const scheduledTaskId = created.scheduledTaskId;
      expect(created).toMatchObject({
        environmentId: client.environmentId,
        projectId,
        boundThreadId: null,
        runtimeMode: "approval-required",
        modelSelection: { ...modelSelection, options: [{ id: "reasoningEffort", value: "high" }] },
        workspaceStrategy: request.workspaceStrategy,
        threadMode: "fresh_session",
        settingsSource: "task",
      });
      const listing = yield* mcp.listScheduledTasks(client, { projectId });
      expect(listing.tasks[0]).toMatchObject({
        runtimeMode: "approval-required",
        modelSelection: created.modelSelection,
      });
      expect(listing.tasks[0]).not.toHaveProperty("prompt");
      const updated = yield* mcp.updateScheduledTask(client, {
        scheduledTaskId,
        runtimeMode: "full-access",
        workspaceStrategy: { type: "root" },
        modelSelection: { ...modelSelection, options: [{ id: "reasoningEffort", value: "low" }] },
      });
      yield* mcp.updateScheduledTask(client, { scheduledTaskId, enabled: false });
      const result = yield* mcp.listScheduledTasks(client, { projectId, scheduledTaskId });
      expect(result.tasks[0]).toMatchObject({
        enabled: false,
        prompt: request.prompt,
        threadMode: "fresh_session",
        runtimeMode: "full-access",
        modelSelection: { ...modelSelection, options: [{ id: "reasoningEffort", value: "low" }] },
        workspaceStrategy: { type: "root" },
      });
      expect(updated.modelSelection).toEqual(result.tasks[0]?.modelSelection);
    }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "MCP refuses excessive permissions, unsupported effort and foreign checkouts before saving",
    () =>
      Effect.gen(function* () {
        const mcp = yield* Mcp.OrchestratorMcpService;
        const supervised: McpInvocationScope = {
          ...client,
          client: { sessionId: "supervised", label: "Supervised", access: "approval-required" },
        };
        const created = yield* mcp.scheduleTask(supervised, request);
        const scheduledTaskId = created.scheduledTaskId;
        const attempts = [
          mcp.scheduleTask(supervised, { ...request, runtimeMode: "full-access" }),
          mcp.updateScheduledTask(supervised, { scheduledTaskId, runtimeMode: "full-access" }),
          mcp.updateScheduledTask(supervised, {
            scheduledTaskId,
            modelSelection: {
              ...modelSelection,
              options: [{ id: "reasoningEffort", value: "invalid" }],
            },
          }),
          mcp.updateScheduledTask(supervised, {
            scheduledTaskId,
            workspaceStrategy: {
              type: "existing_worktree",
              worktreePath: "/another-project",
            },
          }),
        ];
        for (const attempt of attempts)
          expect((yield* Effect.result(attempt))._tag).toBe("Failure");
        const rows = yield* mcp.listScheduledTasks(supervised, { projectId });
        expect(rows.tasks).toHaveLength(1);
        expect(rows.tasks[0]?.runtimeMode).toBe("approval-required");
      }).pipe(Effect.provide(layer)),
  );
}
