// oxlint-disable effecttsgo/node-builtin-import -- isolated temporary directory for EchoHostLive answer_request tests.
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
} from "@t3tools/contracts";
import type { EnvironmentId, ThreadId } from "@echo/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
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

describe("EchoHostLive executeMasterEffect answer_request", () => {
  it("prefers run.created payload ID for message-mode replies, avoids old-run fallback on steered or declined replies, and preserves live run IDs", async () => {
    const tmpRoot = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-answer-master-test-"));
    const baseDir = Path.join(tmpRoot, "base");
    Fs.mkdirSync(baseDir, { recursive: true });

    const workerProject = T3ProjectId.make("proj_worker");
    const workerThread = T3ThreadId.make("thr_worker");
    let nextStoredEvents: Array<{ readonly event: Record<string, unknown> }> = [];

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
          environmentId: T3EnvironmentId.make("env_master_answer"),
          label: "Master",
          serverVersion: "0.1.16",
        }),
      } as unknown as ServerEnvironment.ServerEnvironment["Service"]),
      Layer.succeed(EnvironmentAuth.EnvironmentAuth, unusedService()),
      Layer.succeed(ProjectionStoreV2.ProjectionStoreV2, {
        getThread: (id: T3ThreadId) =>
          Effect.succeed({
            id,
            projectId: workerProject,
            runtimeMode: "approval-required",
            worktreePath: null,
            deletedAt: null,
          }),
        getThreadRecords: () => Effect.succeed({ turnItems: [] }),
      } as unknown as ProjectionStoreV2.ProjectionStoreV2["Service"]),
      Layer.succeed(Orchestrator.OrchestratorV2, {
        dispatch: () => Effect.sync(() => ({ storedEvents: nextStoredEvents })),
      } as unknown as Orchestrator.OrchestratorV2["Service"]),
      Layer.succeed(ThreadLaunchService.ThreadLaunchService, unusedService()),
      Layer.succeed(ProjectService.ProjectService, unusedService()),
      Layer.succeed(ProviderRegistry.ProviderRegistry, unusedService()),
      Layer.succeed(PullRequestService.PullRequestService, unusedService()),
      Layer.succeed(CheckpointDiffQuery.CheckpointDiffQuery, unusedService()),
      Layer.succeed(GitWorkflowService.GitWorkflowService, unusedService()),
    ).pipe(Layer.provideMerge(NodeCrypto.layer), Layer.provideMerge(NodeServices.layer));

    try {
      const program = Effect.gen(function* () {
        const host = yield* makeEchoHostLive;
        const envId = host.masterEnvironmentId as EnvironmentId;
        const tid = workerThread as unknown as ThreadId;

        // 1. Message-mode reply creating a new run: prior run ID appears earlier in storedEvents.
        nextStoredEvents = [
          {
            event: {
              type: "runtime-request.updated",
              runId: "run_prior",
              payload: { id: "req_msg_new", responseCapability: { type: "message" } },
            },
          },
          { event: { type: "node.updated", runId: "run_prior", payload: {} } },
          { event: { type: "run.created", runId: "run_new", payload: { id: "run_new" } } },
        ];
        const created = yield* Effect.promise(() =>
          host.executeMasterEffect!(
            {
              kind: "answer_request",
              environmentId: envId,
              threadId: tid,
              requestId: "req_msg_new",
              source: "t3_request",
              answers: { q: "EU" },
            },
            "cmd_msg_new",
          ),
        );
        expect(created).toEqual({ threadId: tid, runId: "run_new" });

        // 2. Message-mode reply steered into an active run (no run.created): must NOT fall back to run_prior.
        nextStoredEvents = [
          {
            event: {
              type: "runtime-request.updated",
              runId: "run_prior",
              payload: { id: "req_msg_steer", responseCapability: { type: "message" } },
            },
          },
          {
            event: {
              type: "message.updated",
              runId: "run_active",
              payload: { id: "async-answer:req_msg_steer", runId: "run_active" },
            },
          },
          {
            event: {
              type: "turn-item.updated",
              runId: "run_active",
              payload: {
                type: "user_message",
                messageId: "async-answer:req_msg_steer",
                inputIntent: "steer",
              },
            },
          },
        ];
        const steered = yield* Effect.promise(() =>
          host.executeMasterEffect!(
            {
              kind: "answer_request",
              environmentId: envId,
              threadId: tid,
              requestId: "req_msg_steer",
              source: "t3_request",
              answers: { q: "EU" },
            },
            "cmd_msg_steer",
          ),
        );
        expect(steered).toEqual({ threadId: tid });

        // 3. Steered async-answer without responseCapability metadata still avoids prior run fallback.
        nextStoredEvents = [
          { event: { type: "runtime-request.updated", runId: "run_prior", payload: {} } },
          {
            event: {
              type: "message.updated",
              runId: "run_active",
              payload: { id: "async-answer:req_steer_minimal" },
            },
          },
        ];
        const steeredMinimal = yield* Effect.promise(() =>
          host.executeMasterEffect!(
            {
              kind: "answer_request",
              environmentId: envId,
              threadId: tid,
              requestId: "req_steer_minimal",
              source: "t3_request",
              answers: { q: "US" },
            },
            "cmd_steer_minimal",
          ),
        );
        expect(steeredMinimal).toEqual({ threadId: tid });

        // 4. Live approval / user_input keeps the resumed live run ID.
        nextStoredEvents = [
          {
            event: {
              type: "runtime-request.updated",
              runId: "run_live",
              payload: {
                id: "req_live_ok",
                responseCapability: { type: "live", providerSessionId: "ps_1" },
              },
            },
          },
        ];
        const liveApproved = yield* Effect.promise(() =>
          host.executeMasterEffect!(
            {
              kind: "answer_request",
              environmentId: envId,
              threadId: tid,
              requestId: "req_live_ok",
              source: "t3_request",
              decision: "approve",
            },
            "cmd_live_ok",
          ),
        );
        expect(liveApproved).toEqual({ threadId: tid, runId: "run_live" });

        // 5. Declined or cancelled live/message requests omit runId.
        const liveDeclined = yield* Effect.promise(() =>
          host.executeMasterEffect!(
            {
              kind: "answer_request",
              environmentId: envId,
              threadId: tid,
              requestId: "req_live_ok",
              source: "t3_request",
              decision: "reject",
            },
            "cmd_live_decline",
          ),
        );
        expect(liveDeclined).toEqual({ threadId: tid });
      }).pipe(Effect.scoped, Effect.provide(runtimeLayer));

      await Effect.runPromise(program);
    } finally {
      Fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
