import {
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
  ORCHESTRATION_V2_WS_METHODS,
  WS_METHODS,
} from "@t3tools/contracts";
import {
  MACHINE_EXECUTION_SCOPES,
  type EnvironmentId,
  type MachineOptionalScopes,
  type ProjectId,
  type ThreadId,
} from "@echo/contracts";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import { Budgets } from "../engine/Budgets.ts";
import { DecisionDelivery } from "../engine/DecisionDelivery.ts";
import { EffectExecutor } from "../engine/EffectExecutor.ts";
import { OrchestratorThreads } from "../engine/OrchestratorThreads.ts";
import { WakeDispatcher } from "../engine/WakeDispatcher.ts";
import { prepareWorkerEffect } from "../engine/workerDispatch.ts";
import type { EchoHost } from "../host/EchoHost.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { nowIso } from "../time.ts";
import { FleetEnrolment } from "./FleetEnrolment.ts";
import { FleetMirror } from "./FleetMirror.ts";
import { startMockT3Server, type temporaryLoopbackHome } from "./loopbackT3.fixture.ts";
import { T3GatewayLive } from "./T3GatewayLive.ts";

export const threadId = "shared-thread" as ThreadId;
export const projectId = "shared-project" as ProjectId;
export const barrier = () => {
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  return {
    entered: entered.promise,
    resume: resume.resolve,
    wait: () => {
      entered.resolve();
      return resume.promise;
    },
  };
};

/** Separate HTTP and WS sessions. Same native IDs, different histories and capabilities. */
export async function worker(
  name: string,
  version: string,
  {
    identity = name,
    additionalScopes = [],
  }: {
    identity?: string;
    additionalScopes?: MachineOptionalScopes;
  } = {},
) {
  const environmentId = identity as EnvironmentId;
  const commands: Record<string, unknown>[] = [];
  const token = "fixture-" + name;
  const workspaceRoot = "/studio/" + name;
  const state = {
    runs: [] as { messageId: string; text: string }[],
    pause: new Map<string, ReturnType<typeof barrier>>(),
    projectionProject: projectId,
    receipt: { sequence: 12 } as unknown,
    files: new Map<string, string>(),
    offline: false,
  };
  const { baseUrl, requests } = await startMockT3Server(
    (request, response) => {
      const path = request.url;
      const send = (payload: unknown) => {
        const body = JSON.stringify(payload);
        const pause = state.pause.get(path);
        if (pause) {
          state.pause.delete(path);
          void pause.wait().then(() => response.end(body));
        } else response.end(body);
      };
      if (path === "/oauth/token") {
        const scope = [...MACHINE_EXECUTION_SCOPES, ...additionalScopes].join(" ");
        if (new URLSearchParams(request.body).get("scope") !== scope) {
          response.statusCode = 400;
          return send({ error: "invalid_scope" });
        }
        return send({ access_token: token, scope });
      }
      if (path === "/.well-known/t3/environment")
        return send({ environmentId, serverVersion: version, label: name });
      if (state.offline || request.headers.authorization !== "Bearer " + token) {
        response.statusCode = state.offline ? 503 : 401;
        return send({});
      }
      if (path === "/api/projects") return send({ projects: [{ id: projectId, workspaceRoot }] });
      if (path === "/api/echo/project-file") {
        response.statusCode = 404;
        return send({});
      }
      if (path === "/api/auth/websocket-ticket") return send({ ticket: name });
      if (request.headers[ORCHESTRATION_PROTOCOL_HEADER] !== ORCHESTRATION_PROTOCOL_VERSION_TEXT) {
        response.statusCode = 400;
        return send({});
      }
      const count = state.runs.length;
      if (path === "/api/orchestration/shell")
        return send({
          projects: [
            {
              id: projectId,
              title: name,
              workspaceRoot,
              defaultModelSelection: null,
              scripts: [],
              createdAt: "2026-01-01T00:00:00Z",
              updatedAt: "2026-01-01T00:00:00Z",
            },
          ],
          snapshotSequence: count,
          threads: [
            {
              id: threadId,
              title: name,
              projectId,
              status: "completed",
              latestRunId: String(count),
              pendingRuntimeRequest: null,
              updatedAt: "2026-01-01T00:00:0" + count + "Z",
            },
          ],
        });
      if (path === "/api/orchestration/threads/" + threadId + "/bounded")
        return send({
          projection: {
            thread: { id: threadId, projectId: state.projectionProject, worktreePath: null },
            runs: state.runs.map(({ messageId }, i) => ({
              id: String(i + 1),
              ordinal: i + 1,
              threadId,
              status: "completed",
              userMessageId: messageId,
            })),
            turnItems: state.runs.map(({ text }, i) => ({
              type: "assistant_message",
              threadId,
              runId: String(i + 1),
              text,
            })),
          },
        });
      response.statusCode = 404;
      return send({});
    },
    async (tag, payload, url) => {
      if (!url.includes("wsTicket=" + name)) return {};
      if (tag === WS_METHODS.serverGetConfig) return { echoWorkerReportV1: version === "custom" };
      if (tag === WS_METHODS.projectsReadFile && payload.cwd === workspaceRoot) {
        const relativePath = String(payload.relativePath);
        const contents = state.files.get(relativePath);
        return { relativePath, contents: contents ?? "", exists: contents !== undefined };
      }
      if (tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand) {
        commands.push(payload);
        await state.pause.get("receipt")?.wait();
        return state.receipt;
      }
      return {};
    },
  );
  return {
    environmentId,
    pairingUrl: baseUrl + "/pair?token=fixture",
    state,
    commands,
    additionalScopes,
    requests,
  };
}

export function setup(home?: ReturnType<typeof temporaryLoopbackHome>) {
  const db = new OrchestrationDatabase(home?.databasePath ?? ":memory:");
  const store = new OrchestrationStore(db, new ChangeFeed());
  const space =
    store.listSpaces()[0] ?? store.createSpace({ actor: "test", name: "One", color: "#123" });
  const secrets = home?.secrets ?? new Map<string, string>();
  const host: EchoHost = {
    echoHome: home?.echoHome ?? "loopback-fixture-" + space.id,
    masterEnvironmentId: "master" as EnvironmentId,
    masterLoopbackUrl: "http://127.0.0.1:0",
    getMasterLoopbackToken: async () => {
      throw new Error("Unexpected master request");
    },
    setSecret: async (key, value) => {
      secrets.set(key, value);
    },
    getSecret: async (key) => secrets.get(key) ?? null,
    deleteSecret: async (key) => {
      secrets.delete(key);
    },
    registerOrchestratorMcp: async () => undefined,
    revokeMasterSession: async () => true,
  };
  const gateway = new T3GatewayLive(host, store);
  const enrolment = new FleetEnrolment(store, host, gateway);
  const mirror = new FleetMirror(store, gateway);
  const budgets = new Budgets(store);
  const executor = new EffectExecutor(store, gateway, budgets);
  const deliveries = new DecisionDelivery(store, executor, mirror, gateway);
  const threads = new OrchestratorThreads(host, store);
  const dispatcher = new WakeDispatcher(store, mirror, gateway, budgets, threads);
  dispatcher.stop();
  mirror.onEvent((event, shell) => {
    dispatcher.inbox.capture(space.id, event, shell.title);
    store.markFleetEventProcessed(event.id);
  });
  const connect = async (server: Awaited<ReturnType<typeof worker>>) => {
    const { environmentId } = await enrolment.addWorker(
      "test",
      server.pairingUrl,
      undefined,
      server.environmentId,
      undefined,
      { additionalScopes: server.additionalScopes },
    );
    store.addSpaceProject("test", space.id, environmentId, projectId);
    store.upsertManagedThread("test", {
      environmentId,
      threadId,
      spaceId: space.id,
      managed: true,
      launchedByEcho: true,
      purpose: "work",
      autoFollowUps: 0,
      reviewRound: 0,
    });
    return environmentId;
  };
  const reserve = (environmentId: EnvironmentId) => {
    const effect = prepareWorkerEffect({
      kind: "send_message",
      environmentId,
      threadId,
      message: "Proceed",
    });
    const action = store.actions.upsertAction("test", {
      spaceId: space.id,
      environmentId,
      threadId,
      checkId: null,
      source: "engine",
      sourceRef: null,
      dedupeKey: "continue:" + environmentId,
      kind: "input",
      rank: 1,
      ask: "Continue?",
      summary: "Review complete.",
      options: [],
      steps: [],
      recommendation: null,
      evidence: [],
      effect,
      status: "resolved",
      snoozedUntil: null,
      resolvedBy: "user",
      resolution: { note: "Proceed" },
      undo: null,
      resolvedAt: nowIso(),
    });
    return deliveries.reserve("test", action, effect, action.payloadDigest);
  };
  const receipt = (id: string) =>
    db.db
      .prepare(`SELECT r.run_id,d.observed_run_id,d.state FROM action_delivery d
    LEFT JOIN worker_command_receipt r ON r.effect_id=d.id WHERE d.id=?`)
      .get(id);
  const close = () => {
    mirror.stop();
    threads.close();
    db.close();
  };
  return { connect, enrolment, store, gateway, mirror, deliveries, space, reserve, receipt, close };
}
