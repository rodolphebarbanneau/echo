import { describe, expect, it } from "vite-plus/test";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
  ORCHESTRATION_V2_WS_METHODS,
  WS_METHODS,
} from "@t3tools/contracts";
import type { EnvironmentId, ProjectId, ThreadId } from "@echo/contracts";
import { WORKER_REPORT_JSON_SCHEMA } from "@echo/contracts";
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
import { dropReply, startMockT3Server } from "./loopbackT3.fixture.ts";
import { T3GatewayLive } from "./T3GatewayLive.ts";

const threadId = "shared-thread" as ThreadId;
const projectId = "shared-project" as ProjectId;
const barrier = () => {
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
async function worker(name: string, version: string, identity = name) {
  const environmentId = identity as EnvironmentId;
  const commands: Record<string, unknown>[] = [];
  const token = "fixture-" + name;
  const state = {
    runs: [] as { messageId: string; text: string }[],
    pause: new Map<string, ReturnType<typeof barrier>>(),
    projectionProject: projectId,
    receipt: { sequence: 12 } as unknown,
    offline: false,
  };
  const { baseUrl } = await startMockT3Server(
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
      if (path === "/oauth/token")
        return send({
          access_token: token,
          scope: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope].join(" "),
        });
      if (path === "/.well-known/t3/environment")
        return send({ environmentId, serverVersion: version, label: name });
      if (state.offline || request.headers.authorization !== "Bearer " + token) {
        response.statusCode = state.offline ? 503 : 401;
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
          projects: [{ id: projectId }],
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
      if (tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand) {
        commands.push(payload);
        await state.pause.get("receipt")?.wait();
        return state.receipt;
      }
      return {};
    },
  );
  return { environmentId, pairingUrl: baseUrl + "/pair?token=fixture", state, commands };
}

function setup() {
  const db = new OrchestrationDatabase(":memory:");
  const store = new OrchestrationStore(db, new ChangeFeed());
  const space = store.createSpace({ actor: "test", name: "One", color: "#123" });
  const secrets = new Map<string, string>();
  const host: EchoHost = {
    echoHome: "loopback-fixture-" + space.id,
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
    const { environmentId } = await enrolment.addWorker("test", server.pairingUrl);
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
    const action = store.upsertAction("test", {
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

describe("linked T3 workers", () => {
  it("binds a delayed projection and a delayed acknowledgement on different machines with identical native IDs", async () => {
    const left = await worker("left", "0.1.14");
    const right = await worker("right", "custom");
    const ack = barrier();
    right.state.pause.set("receipt", ack);
    const h = setup();
    try {
      const a = await h.connect(left);
      const b = await h.connect(right);
      const idA = h.reserve(a);
      const idB = h.reserve(b);
      await h.deliveries.dispatch(idA);
      expect(h.receipt(idA)).toMatchObject({ state: "waiting", run_id: null });
      expect(left.commands[0]).not.toHaveProperty("outputSchema");
      const sending = h.deliveries.dispatch(idB);
      await ack.entered;
      expect(right.commands[0]?.outputSchema).toEqual(WORKER_REPORT_JSON_SCHEMA);
      const messageA = String(left.commands[0]?.messageId);
      const messageB = String(right.commands[0]?.messageId);
      // Another environment must not claim A's accepted message even when
      // both its message id and the run id appear in that history.
      right.state.runs.push(
        { messageId: messageA, text: "Other owner" },
        { messageId: messageB, text: "Right finished" },
      );
      await h.mirror.pollEnvironment(b);
      expect(h.receipt(idA)?.run_id).toBeNull();
      // Even if the post-acceptance read fails, the capture already on
      // disk must be reconciled in the same transaction as the receipt.
      right.state.offline = true;
      ack.resume();
      await sending;
      expect(h.receipt(idB)).toMatchObject({ state: "waiting", run_id: "2", observed_run_id: "2" });
      left.state.offline = true;
      await h.mirror.pollEnvironment(a);
      expect(h.store.getEnvironment(a)?.status).toBe("retrying");
      left.state.offline = false;
      left.state.runs.push(
        { messageId: messageA, text: "Left finished" },
        { messageId: "unrelated", text: "Different turn" },
      );
      await h.mirror.pollEnvironment(a);
      h.deliveries.reconcile();
      expect(h.receipt(idA)).toMatchObject({
        state: "completed",
        run_id: "1",
        observed_run_id: "1",
      });
      expect(h.receipt(idB)?.state).toBe("completed");
      expect(h.mirror.getThreadShell(a, threadId)?.latestReply).toBe("Different turn");
      expect(h.mirror.getThreadShell(b, threadId)?.latestReply).toBe("Right finished");
      expect(left.commands).toHaveLength(1);
      expect(right.commands).toHaveLength(1);
    } finally {
      ack.resume();
      h.close();
    }
  });

  it("discards a late shell from the previous pairing and prevents an A to B to A move during ticket acquisition", async () => {
    const old = await worker("old", "0.1.16");
    const replacement = await worker("replacement", "0.1.16", old.environmentId);
    const shell = barrier();
    const ticket = barrier();
    old.state.pause.set("/api/orchestration/shell", shell);
    old.state.runs.push({ messageId: "past", text: "Past connection" });
    replacement.state.runs.push({ messageId: "live", text: "Current connection" });
    const h = setup();
    try {
      const environmentId = await h.connect(old);
      const past = h.mirror.pollEnvironment(environmentId);
      await shell.entered;
      await h.enrolment.addWorker("test", replacement.pairingUrl);
      const current = await h.mirror.pollEnvironment(environmentId);
      expect(current).toHaveLength(1);
      shell.resume();
      expect(await past).toEqual([]);
      expect(h.mirror.getThreadShell(environmentId, threadId)?.latestReply).toBe(
        "Current connection",
      );
      replacement.state.pause.set("/api/auth/websocket-ticket", ticket);
      const pending = h.gateway.executeEffect(
        prepareWorkerEffect({
          kind: "send_message",
          environmentId,
          threadId,
          message: "Old authorization",
        }),
        "stale",
      );
      await ticket.entered;
      const other = h.store.createSpace({ actor: "test", name: "Other", color: "#456" });
      for (const spaceId of [other.id, h.space.id]) {
        h.store.assignThread("test", {
          environmentId,
          threadId,
          mode: "move",
          spaceId,
          expectedRevision: h.store.getThreadAssignment(environmentId, threadId)!.revision,
        });
      }
      ticket.resume();
      await expect(pending).rejects.toThrow(/assignment changed/);
      expect(replacement.commands).toEqual([]);
      expect(h.mirror.listThreadShells()[0]?.latestReply).toBeUndefined();
    } finally {
      ticket.resume();
      shell.resume();
      h.close();
    }
  });

  it("does not return an old digest across same-address re-pairing", async () => {
    const server = await worker("reconnect", "0.1.16");
    const read = barrier();
    server.state.runs.push({ messageId: "first", text: "Stale response" });
    const h = setup();
    try {
      const environmentId = await h.connect(server);
      const prior = h.store.getEnvironment(environmentId)!;
      server.state.pause.set("/api/orchestration/threads/" + threadId + "/bounded", read);
      const digest = h.gateway.readThreadDigest(environmentId, threadId, 512);
      await read.entered;
      const next = await h.enrolment.addWorker("test", server.pairingUrl);
      expect(next.endpointUrl).toBe(prior.endpointUrl);
      expect(next.sessionSecretRef).not.toBe(prior.sessionSecretRef);
      read.resume();
      await expect(digest).rejects.toThrow(/connection or assignment changed/);
      server.state.runs.push({ messageId: "next", text: "Live response" });
      await h.mirror.pollEnvironment(environmentId);
      expect(h.mirror.getThreadShell(environmentId, threadId)?.latestReply).toBe("Live response");
    } finally {
      read.resume();
      h.close();
    }
  });

  it.each([
    ["lost", dropReply],
    ["malformed", { ok: true }],
  ] as const)("marks a %s WS acknowledgement for review without redispatch", async (_, receipt) => {
    const server = await worker("ambiguous", "0.1.16");
    const h = setup();
    try {
      const environmentId = await h.connect(server);
      server.state.receipt = receipt;
      const id = h.reserve(environmentId);
      await h.deliveries.dispatch(id);
      h.deliveries.reconcile(true);
      await h.deliveries.dispatch(id);
      expect(h.receipt(id)).toMatchObject({ state: "needs_attention", observed_run_id: null });
      expect(h.store.findActionByDedupeKey("delivery:" + id)?.status).toBe("open");
      expect(server.commands).toHaveLength(1);
    } finally {
      h.close();
    }
  });

  it("rejects cross-project reads, duplicate message associations and revoked worker grants", async () => {
    const server = await worker("scope", "0.1.16");
    const h = setup();
    try {
      const environmentId = await h.connect(server);
      const id = h.reserve(environmentId);
      await h.deliveries.dispatch(id);
      const messageId = String(server.commands[0]?.messageId);
      server.state.runs.push(
        { messageId, text: "First result" },
        { messageId, text: "Second result" },
      );
      server.state.projectionProject = "other-project" as ProjectId;
      expect(await h.mirror.pollEnvironment(environmentId)).toEqual([]);
      expect(h.mirror.getThreadShell(environmentId, threadId)?.latestReply).toBeUndefined();
      const send = () =>
        h.gateway.executeEffect(
          { kind: "send_message", threadId, environmentId, message: "Proceed" },
          "wrong-scope",
        );
      await expect(send()).rejects.toThrow(/assignment changed/);
      server.state.projectionProject = projectId;
      await h.mirror.pollEnvironment(environmentId);
      expect(h.mirror.getThreadShell(environmentId, threadId)?.latestReply).toBe("Second result");
      expect(h.receipt(id)).toMatchObject({ state: "waiting", run_id: null });
      const env = h.store.getEnvironment(environmentId)!;
      h.store.saveEnvironment("test", { ...env, scopes: [] });
      expect(h.mirror.getThreadShell(environmentId, threadId)?.latestReply).toBeUndefined();
      await expect(send()).rejects.toThrow(/assignment changed/);
      expect(server.commands).toHaveLength(1);
      expect(await h.mirror.pollEnvironment(environmentId)).toEqual([]);
      expect(h.mirror.getThreadShell(environmentId, threadId)).toBeNull();
    } finally {
      h.close();
    }
  });
});
