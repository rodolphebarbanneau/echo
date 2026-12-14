import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../../config.ts";
import type { McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import * as Mcp from "../../mcp/OrchestratorMcpService.ts";
import * as ProviderAdapters from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as Launch from "../../orchestration-v2/ThreadLaunchService.ts";
import * as Threads from "../../orchestration-v2/ThreadManagementService.ts";
import * as RemoteDelegation from "../../peer/RemoteDelegation.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as Projects from "../../project/ProjectService.ts";
import * as Providers from "../../provider/ProviderRegistry.ts";
import * as Schedules from "../../scheduledTasks/ScheduledTaskService.ts";
import * as Scheduler from "../../scheduling/Scheduler.ts";
import * as Secrets from "../../secrets/SecretRequests.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as Git from "../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import { launchFixtures, registerScheduledLaunchTests } from "../scheduledTaskLaunch.scenarios.ts";
import { scheduledTaskAccess } from "./scheduledTaskMcp.ts";

it("withholds run access when a bound thread is missing or deleted", () => {
  const limits = { runtimeMode: "approval-required", interactionMode: "default" } as const;
  const task = { ...limits, threadId: ThreadId.make("bound") };
  const live = { ...limits, deletedAt: null };
  const deleted = { ...limits, deletedAt: DateTime.makeUnsafe("2026-09-13T00:00:00.000Z") };
  const allowed = () => true;
  expect(scheduledTaskAccess(task, live, limits, allowed)).toEqual({ thread: live, mayRun: true });
  for (const bound of [null, deleted]) {
    expect(scheduledTaskAccess(task, bound, limits, allowed)).toEqual({
      thread: null,
      mayRun: false,
    });
  }
  expect(scheduledTaskAccess({ ...task, threadId: null }, null, limits, allowed).mayRun).toBe(true);
});

const platform = Layer.merge(NodeCrypto.layer, NodeServices.layer);
const git = Git.layer.pipe(
  Layer.provide(ServerConfig.layerTest("/repository", { prefix: "echo-schedule-" })),
  Layer.provide(VcsProcess.layer),
  Layer.provide(platform),
);

// Editing a schedule must never launch a thread, issue credentials or contact another host.
const unavailable = () => Effect.die("Unexpected operation while editing a scheduled task");
const threadInventory: Pick<
  Threads.ThreadManagementServiceShape,
  "isProviderInstanceEnabledForProject" | "getThreadShell"
> = {
  ...launchFixtures.threads,
  getThreadShell: () => Effect.succeed(null),
};

const dependencies = Layer.mergeAll(
  platform,
  git,
  Providers.layerEmpty,
  Sqlite.layerMemory,
  Scheduler.layer,
  ServerSettings.layerTest(),
  ManagedPolicy.layerTest(),
  Layer.succeed(ManagedProjectFolders.ManagedProjectFolders, {
    namedProjectsRoot: "/projects",
    isScratchProject: () => Effect.succeed(false),
    scratchRoot: Effect.succeedNone,
    settledScratchRoot: Effect.succeedNone,
    ensureScratchProject: unavailable(),
    folderForThread: unavailable,
    createNamedProject: unavailable,
  }),
  Layer.succeed(Projects.ProjectService, {
    ...launchFixtures.project,
    create: unavailable,
    bootstrap: unavailable,
    update: unavailable,
    finishClone: unavailable,
    delete: unavailable,
    getByWorkspaceRoot: () => Effect.succeedNone,
    workspaceScanDirectory: (cwd) => Effect.succeed(cwd),
    snapshot: unavailable(),
    listPage: unavailable,
    getShell: () => Effect.succeedNone,
    listShells: unavailable,
    topologyRevision: Effect.succeed(0),
  }),
  Layer.succeed(ProviderAdapters.ProviderAdapterRegistryV2, {
    ...launchFixtures.adapters,
    get: unavailable,
  }),
  Layer.succeed(
    Threads.ThreadManagementService,
    threadInventory as Threads.ThreadManagementServiceShape,
  ),
  Layer.succeed(Launch.ThreadLaunchService, {
    launch: unavailable,
    checkWorktreeBase: unavailable,
    isNonGitProject: () => Effect.succeed(false),
    childWorktreeRepositories: unavailable,
    resolveClientWorkspaceStrategy: unavailable,
    retryPreparation: unavailable,
    prepareRun: unavailable,
  }),
  Layer.succeed(Secrets.SecretRequests, {
    answer: unavailable,
    savedRef: () => Effect.succeedNone,
    consume: unavailable,
    saveToFile: unavailable,
    savePasted: unavailable,
  }),
  Layer.succeed(RemoteDelegation.RemoteDelegation, {
    delegate: unavailable,
    followUp: unavailable,
    cancel: unavailable,
    runStatus: unavailable,
    start: unavailable,
  }),
);

const client: McpInvocationScope = {
  environmentId: EnvironmentId.make("schedule-test"),
  requestNamespace: "client",
  thread: undefined,
  client: { sessionId: "client", label: "Test", access: "full-access" },
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const layer = Schedules.layer.pipe(Layer.provideMerge(dependencies));

registerScheduledLaunchTests(
  Mcp.layer.pipe(
    Layer.updateService(Providers.ProviderRegistry, (registry) => ({
      ...registry,
      ...launchFixtures.registry,
    })),
    Layer.updateService(Git.GitVcsDriver, (driver) => ({ ...driver, ...launchFixtures.git })),
    Layer.provide(layer),
  ),
  client,
);
