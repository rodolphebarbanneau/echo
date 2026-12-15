// oxlint-disable effecttsgo/node-builtin-import -- isolated temporary directory for EchoHostLive stopMasterThread & queueHeld tests.
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "vite-plus/test";
import {
  EnvironmentId as T3EnvironmentId,
  ProjectId as T3ProjectId,
  ThreadId as T3ThreadId,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { WORKER_REPORT_JSON_SCHEMA, WORKER_REPORT_SCHEMA_TAG } from "@echo/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpServer } from "effect/http";
import * as NetAddress from "effect/net/NetAddress";
import * as ServerConfig from "../config.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as CheckpointDiffQuery from "../checkpointing/CheckpointDiffQuery.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { makeEchoHostLive } from "./EchoHostLive.ts";

describe("EchoHostLive stopMasterThread and queueHeld handling", () => {
  it("cancels queued Echo runs after thread.stop, preserves manual drafts, enforces checkOwner, and ignores queueHeld in hasActiveRun", async () => {
    const tmpRoot = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-stop-master-test-"));
    const baseDir = Path.join(tmpRoot, "base");
    Fs.mkdirSync(baseDir, { recursive: true });
    const orchWorkspace = Path.join(tmpRoot, "orch");
    Fs.mkdirSync(orchWorkspace, { recursive: true });

    const orchProjId = T3ProjectId.make("proj_orch");
    const workerProjId = T3ProjectId.make("proj_worker");
    const orchThreadId = T3ThreadId.make("thr_echo_orch");
    const workerThreadId = T3ThreadId.make("thr_worker_1");

    const dispatched: Array<Record<string, unknown>> = [];
    const runsByThread = new Map<string, Array<Record<string, unknown>>>([
      [
        orchThreadId,
        [
          {
            id: "run_live",
            threadId: orchThreadId,
            ordinal: 1,
            status: "running",
            userMessageId: "msg_echo_1",
          },
          {
            id: "run_echo_wake",
            threadId: orchThreadId,
            ordinal: 2,
            status: "queued",
            userMessageId: "msg_echo_wake_2",
          },
          {
            id: "run_echo_worker_msg",
            threadId: orchThreadId,
            ordinal: 3,
            status: "queued",
            userMessageId: "msg_echo:eff_3",
          },
          {
            id: "run_manual_web",
            threadId: orchThreadId,
            ordinal: 4,
            status: "queued",
            userMessageId: "user-web-draft-4",
          },
          {
            id: "run_manual_mobile",
            threadId: orchThreadId,
            ordinal: 5,
            status: "queued",
            userMessageId: "user-mobile-draft-5",
          },
          {
            id: "run_spoofed_web",
            threadId: orchThreadId,
            ordinal: 6,
            status: "queued",
            userMessageId: "msg_echo_spoof",
          },
          {
            id: "run_scheduled",
            threadId: orchThreadId,
            ordinal: 7,
            status: "queued",
            userMessageId: "msg_echo_sched",
          },
        ],
      ],
      [
        workerThreadId,
        [
          {
            id: "run_prev",
            threadId: workerThreadId,
            ordinal: 1,
            status: "interrupted",
            userMessageId: "msg_echo:prev",
          },
          {
            id: "run_held_draft",
            threadId: workerThreadId,
            ordinal: 2,
            status: "queued",
            queueHeld: true,
            userMessageId: "manual-worker-draft",
          },
        ],
      ],
    ]);

    const messagesByThread = new Map<string, Array<Record<string, unknown>>>([
      [
        orchThreadId,
        [
          { id: "msg_echo_1", threadId: orchThreadId, role: "user", creationSource: "server" },
          {
            id: "msg_echo_wake_2",
            threadId: orchThreadId,
            role: "user",
            creationSource: "server",
            notification: { source: { kind: "system" }, outcome: "updated", summary: "Wake" },
          },
          { id: "msg_echo:eff_3", threadId: orchThreadId, role: "user", creationSource: "server" },
          { id: "user-web-draft-4", threadId: orchThreadId, role: "user", creationSource: "web" },
          {
            id: "user-mobile-draft-5",
            threadId: orchThreadId,
            role: "user",
            creationSource: "mobile",
          },
          { id: "msg_echo_spoof", threadId: orchThreadId, role: "user", creationSource: "web" },
          {
            id: "msg_echo_sched",
            threadId: orchThreadId,
            role: "user",
            creationSource: "server",
            scheduledTaskId: "sched_99",
          },
        ],
      ],
      [
        workerThreadId,
        [
          { id: "msg_echo:prev", threadId: workerThreadId, role: "user", creationSource: "server" },
          {
            id: "manual-worker-draft",
            threadId: workerThreadId,
            role: "user",
            creationSource: "web",
          },
        ],
      ],
    ]);

    let failAlreadyCancelledRunId: string | null = null;

    const threadRecord = (id: T3ThreadId) => ({
      id,
      projectId: id === workerThreadId ? workerProjId : orchProjId,
      modelSelection: { instanceId: "claudeAgent", model: "claude-sonnet-4-6" },
      interactionMode: "default",
      worktreePath: null,
      runtimeMode: "approval-required",
      deletedAt: null,
      archivedAt: null,
    });

    const mockProjectService = Layer.succeed(ProjectService.ProjectService, {
      getById: (id: T3ProjectId) =>
        Effect.succeed(
          id === orchProjId
            ? Option.some({
                id: orchProjId,
                title: "Echo Orchestrator",
                workspaceRoot: orchWorkspace,
                deletedAt: null,
              })
            : id === workerProjId
              ? Option.some({
                  id: workerProjId,
                  title: "Worker Repo",
                  workspaceRoot: baseDir,
                  deletedAt: null,
                })
              : Option.none(),
        ),
      getByWorkspaceRoot: (workspaceRoot: string) =>
        Effect.succeed(
          workspaceRoot === orchWorkspace
            ? Option.some({
                id: orchProjId,
                title: "Echo Orchestrator",
                workspaceRoot: orchWorkspace,
                deletedAt: null,
              })
            : Option.none(),
        ),
    } as unknown as ProjectService.ProjectService["Service"]);

    const mockProjections = Layer.succeed(ProjectionStoreV2.ProjectionStoreV2, {
      getThread: (id: T3ThreadId) => Effect.succeed(threadRecord(id)),
      findThread: (id: T3ThreadId) => Effect.succeed(threadRecord(id)),
      getShellSnapshot: () =>
        Effect.succeed({ snapshotSequence: 1, threads: [], archivedThreads: [] }),
      getThreadRecords: (
        id: T3ThreadId,
        fields: ReadonlyArray<string>,
        filter?: {
          readonly runStatuses?: ReadonlyArray<string>;
          readonly runIds?: ReadonlyArray<string>;
          readonly messageIds?: ReadonlyArray<string>;
        },
      ) => {
        let runs = runsByThread.get(id) ?? [];
        if (filter?.runStatuses) {
          runs = runs.filter((r) => filter.runStatuses!.includes(String(r.status)));
        }
        if (filter?.runIds) {
          runs = runs.filter((r) => filter.runIds!.includes(String(r.id)));
        }
        let messages = messagesByThread.get(id) ?? [];
        if (filter?.messageIds) {
          messages = messages.filter((m) => filter.messageIds!.includes(String(m.id)));
        }
        return Effect.succeed({
          thread: threadRecord(id),
          runs: fields.includes("runs") ? runs : [],
          messages: fields.includes("messages") ? messages : [],
          turnItems: [],
          runtimeRequests: [],
          checkpoints: [],
          providerSessions: [],
        });
      },
    } as unknown as ProjectionStoreV2.ProjectionStoreV2["Service"]);

    const mockOrchestrator = Layer.succeed(Orchestrator.OrchestratorV2, {
      dispatch: (command: Record<string, unknown>) =>
        Effect.suspend(() => {
          dispatched.push(command);
          const tid = String(command.threadId);
          const runs = runsByThread.get(tid) ?? [];
          if (command.type === "thread.stop") {
            // Mirror upstream T3: thread.stop interrupts live runs and sets queueHeld: true.
            for (const run of runs) {
              if (run.status === "running") run.status = "interrupted";
              if (run.status === "queued") run.queueHeld = true;
            }
            return Effect.succeed({ storedEvents: [] });
          }
          if (command.type === "queued-run.cancel") {
            const target = runs.find((run) => run.id === command.runId);
            if (command.runId === failAlreadyCancelledRunId) {
              if (target) target.status = "cancelled";
              return Effect.fail({
                _tag: "NotQueued",
                message: `Run ${String(command.runId)} is not queued.`,
              });
            }
            if (!target || target.status !== "queued") {
              return Effect.fail({
                _tag: "NotQueued",
                message: `Run ${String(command.runId)} is not queued.`,
              });
            }
            target.status = "cancelled";
            return Effect.succeed({ storedEvents: [] });
          }
          return Effect.succeed({
            storedEvents: [
              {
                event: {
                  type: "run.created",
                  payload: { id: `run_created_${dispatched.length}` },
                },
              },
            ],
          });
        }),
    } as unknown as Orchestrator.OrchestratorV2["Service"]);

    const mockProviderRegistry = Layer.succeed(ProviderRegistry.ProviderRegistry, {
      getProviders: Effect.succeed([
        {
          instanceId: "claudeAgent" as ProviderInstanceId,
          driver: "claudeAgent",
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          status: "ready",
          models: [{ slug: "claude-sonnet-4-6", capabilities: { optionDescriptors: [] } }],
        },
      ]),
    } as unknown as ProviderRegistry.ProviderRegistry["Service"]);

    const unusedService = <T>() => ({}) as T;
    const serverConfigLayer = Layer.fresh(ServerConfig.layerTest(tmpRoot, baseDir));
    const sqliteLayer = Layer.fresh(SqlitePersistence.layerMemory);
    const settingsLayer = ServerSettings.layer.pipe(
      Layer.provideMerge(ServerSecretStore.layer),
      Layer.provide(ManagedPolicy.layerTest()),
      Layer.provideMerge(sqliteLayer),
      Layer.provideMerge(serverConfigLayer),
    );
    const runtimeLayer = Layer.mergeAll(
      settingsLayer,
      Layer.succeed(HttpServer.HttpServer, {
        address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 49124),
      } as unknown as HttpServer.HttpServer["Service"]),
      Layer.succeed(ServerEnvironment.ServerEnvironment, {
        getDescriptor: Effect.succeed({
          environmentId: T3EnvironmentId.make("env_master_stop"),
          label: "Master",
          serverVersion: "0.1.16",
        }),
      } as unknown as ServerEnvironment.ServerEnvironment["Service"]),
      Layer.succeed(EnvironmentAuth.EnvironmentAuth, unusedService()),
      mockProjections,
      mockOrchestrator,
      Layer.succeed(ThreadLaunchService.ThreadLaunchService, unusedService()),
      mockProjectService,
      mockProviderRegistry,
      Layer.succeed(PullRequestService.PullRequestService, unusedService()),
      Layer.succeed(CheckpointDiffQuery.CheckpointDiffQuery, unusedService()),
      Layer.succeed(GitWorkflowService.GitWorkflowService, unusedService()),
    ).pipe(Layer.provideMerge(NodeCrypto.layer), Layer.provideMerge(NodeServices.layer));

    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const host = yield* makeEchoHostLive;

          // 1. Pre-send checkOwner aborts before thread.stop is dispatched.
          yield* Effect.promise(async () => {
            await expect(
              host.stopMasterThread!(orchThreadId, "cmd_stop_abort", () => {
                throw new Error("Worker ownership changed.");
              }),
            ).rejects.toThrow(/ownership changed/u);
            expect(dispatched).toHaveLength(0);

            // 1b. Ownership change AFTER thread.stop prevents queued-run.cancel from being dispatched.
            let stopChecks = 0;
            await expect(
              host.stopMasterThread!(orchThreadId, "cmd_stop_mid_abort", () => {
                stopChecks += 1;
                if (stopChecks > 1) throw new Error("Worker ownership changed.");
              }),
            ).rejects.toThrow(/ownership changed/u);
            expect(dispatched).toEqual([
              { type: "thread.stop", threadId: orchThreadId, commandId: "cmd_stop_mid_abort" },
            ]);
            // Reset running status for full Stop all assertion below.
            dispatched.length = 0;
            runsByThread.get(orchThreadId)![0]!.status = "running";
            for (const run of runsByThread.get(orchThreadId)!) {
              if (run.status === "queued") delete run.queueHeld;
            }

            // 2. Normal Stop all on Master thread: thread.stop + cancel ONLY queued Echo runs.
            // Simulate concurrent cancel race on run_echo_worker_msg to confirm re-check handles it.
            failAlreadyCancelledRunId = "run_echo_worker_msg";
            await host.stopMasterThread!(orchThreadId, "cmd_stop_all_1", () => {});
            failAlreadyCancelledRunId = null;

            expect(dispatched).toEqual([
              { type: "thread.stop", threadId: orchThreadId, commandId: "cmd_stop_all_1" },
              {
                type: "queued-run.cancel",
                threadId: orchThreadId,
                runId: "run_echo_wake",
                commandId: "cmd_stop_all_1:cancel:run_echo_wake",
              },
              {
                type: "queued-run.cancel",
                threadId: orchThreadId,
                runId: "run_echo_worker_msg",
                commandId: "cmd_stop_all_1:cancel:run_echo_worker_msg",
              },
            ]);

            const orchRuns = runsByThread.get(orchThreadId)!;
            // Echo queued runs are cancelled (cannot revive on Resume).
            expect(orchRuns.find((r) => r.id === "run_echo_wake")?.status).toBe("cancelled");
            expect(orchRuns.find((r) => r.id === "run_echo_worker_msg")?.status).toBe("cancelled");
            // Retrying on a now-idle shell only removes held Echo work.
            const wake = orchRuns.find((r) => r.id === "run_echo_wake")!;
            wake.status = "queued";
            dispatched.length = 0;
            // A missing user message cannot prove ownership or a successful stop.
            const messages = messagesByThread.get(orchThreadId)!;
            messagesByThread.set(
              orchThreadId,
              messages.filter((message) => message.id !== wake.userMessageId),
            );
            await expect(
              host.stopMasterThread!(orchThreadId, "missing", () => {}, true),
            ).rejects.toThrow(/messages needed/u);
            expect(dispatched).toHaveLength(0);
            expect(wake.status).toBe("queued");
            messagesByThread.set(orchThreadId, messages);
            expect(await host.stopMasterThread!(orchThreadId, "retry", () => {}, true)).toBe(1);
            expect(await host.stopMasterThread!(orchThreadId, "again", () => {}, true)).toBe(0);
            expect(dispatched.map((command) => command.type)).toEqual(["queued-run.cancel"]);
            expect(wake.status).toBe("cancelled");
            // Manual web/mobile drafts, spoofed web message, and scheduled task remain held untouched.
            for (const keptId of [
              "run_manual_web",
              "run_manual_mobile",
              "run_spoofed_web",
              "run_scheduled",
            ]) {
              expect(orchRuns.find((r) => r.id === keptId)).toMatchObject({
                status: "queued",
                queueHeld: true,
              });
            }

            // 3. After Resume, sending a new Master Orchestrator message while only held manual drafts
            // remain must NOT treat held runs as active -> uses start_immediately.
            dispatched.length = 0;
            await host.sendMasterOrchestratorMessage!({
              threadId: orchThreadId,
              workspacePath: orchWorkspace,
              title: "Echo Orchestrator",
              provider: "claudeAgent",
              model: "claude-sonnet-4-6",
              prompt: "Fresh turn after resume",
            });
            expect(dispatched.at(-1)).toMatchObject({
              type: "message.dispatch",
              threadId: orchThreadId,
              dispatchMode: { type: "start_immediately" },
            });

            // If an UNHELD queued run is present, human orchestrator send still queues behind it.
            orchRuns.push({
              id: "run_unheld_q",
              threadId: orchThreadId,
              ordinal: 8,
              status: "queued",
              queueHeld: false,
              userMessageId: "user-unheld",
            });
            await host.sendMasterOrchestratorMessage!({
              threadId: orchThreadId,
              workspacePath: orchWorkspace,
              title: "Echo Orchestrator",
              provider: "claudeAgent",
              model: "claude-sonnet-4-6",
              prompt: "Queue behind unheld",
            });
            expect(dispatched.at(-1)).toMatchObject({
              type: "message.dispatch",
              threadId: orchThreadId,
              dispatchMode: { type: "queue_after_active" },
            });

            // 4. executeMasterEffect(send_message) ignores held queued draft (start_immediately)
            // and queues behind unheld queued run (queue_after_active + explicitQueue: true).
            await host.executeMasterEffect!(
              {
                kind: "send_message",
                environmentId: host.masterEnvironmentId,
                threadId: workerThreadId,
                message: "Proceed after resume",
                workerReport: WORKER_REPORT_SCHEMA_TAG,
              },
              "echo:master-held",
            );
            expect(dispatched.at(-1)).toMatchObject({
              type: "message.dispatch",
              threadId: workerThreadId,
              dispatchMode: { type: "start_immediately" },
              outputSchema: WORKER_REPORT_JSON_SCHEMA,
            });
            expect(dispatched.at(-1)?.explicitQueue).toBeUndefined();

            runsByThread.get(workerThreadId)!.push({
              id: "run_worker_unheld",
              threadId: workerThreadId,
              ordinal: 3,
              status: "queued",
              queueHeld: false,
              userMessageId: "msg_echo:unheld",
            });
            await host.executeMasterEffect!(
              {
                kind: "send_message",
                environmentId: host.masterEnvironmentId,
                threadId: workerThreadId,
                message: "Queue behind unheld worker run",
                workerReport: WORKER_REPORT_SCHEMA_TAG,
              },
              "echo:master-unheld",
            );
            expect(dispatched.at(-1)).toMatchObject({
              type: "message.dispatch",
              threadId: workerThreadId,
              dispatchMode: { type: "queue_after_active" },
              explicitQueue: true,
              outputSchema: WORKER_REPORT_JSON_SCHEMA,
            });
          });
        }).pipe(Effect.scoped, Effect.provide(runtimeLayer)),
      );
    } finally {
      Fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
