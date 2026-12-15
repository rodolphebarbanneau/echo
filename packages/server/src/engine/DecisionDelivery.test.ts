import { describe, expect, it, vi } from "vite-plus/test";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
  ORCHESTRATION_V2_WS_METHODS,
} from "@t3tools/contracts";
import {
  WORKER_REPORT_SCHEMA_TAG,
  type Action,
  type EffectId,
  type EffectPayload,
  type EnvironmentId,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@echo/contracts";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import { FleetMirror } from "../fleet/FleetMirror.ts";
import { extractPendingRequestDetail } from "../fleet/nativeProjection.ts";
import { dropReply, startMockT3Server } from "../fleet/loopbackT3.fixture.ts";
import { T3GatewayLive } from "../fleet/T3GatewayLive.ts";
import type { GatewayThreadShell } from "../fleet/T3Gateway.ts";
import type { EchoHost } from "../host/EchoHost.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { isoAt, nowIso } from "../time.ts";
import { ActionFactory } from "./ActionFactory.ts";
import { Budgets } from "./Budgets.ts";
import { DecisionDelivery } from "./DecisionDelivery.ts";
import { EffectExecutor } from "./EffectExecutor.ts";
import { OrchestratorThreads } from "./OrchestratorThreads.ts";
import { WakeDispatcher } from "./WakeDispatcher.ts";
import { prepareWorkerEffect } from "./workerDispatch.ts";

interface MockRemoteState {
  capability: "live" | "message";
  capabilityAfterRespond?: "live" | "message";
  requestStatus: "pending" | "resolved";
  requestRunId: RunId;
  runs: Array<{
    readonly id: string;
    readonly ordinal: number;
    readonly status: string;
    readonly userMessageId?: string;
  }>;
  createRunOnRespond?: { readonly id: string; readonly ordinal: number } | null;
  postReadOffline: boolean;
  receipt: unknown;
  onBeforeWsSend?: () => void;
  onAfterWsRespond?: () => void;
  onPostRead?: () => void;
}

const projectId = "proj_delivery" as ProjectId;
const threadId = "thr_delivery" as ThreadId;
const requestId = "req_delivery_1";

async function startRemoteAnswerWorker(initial: Partial<MockRemoteState> = {}) {
  const state: MockRemoteState = {
    capability: "message",
    requestStatus: "pending",
    requestRunId: "run_old" as RunId,
    runs: [{ id: "run_old", ordinal: 1, status: "completed", userMessageId: "msg_initial" }],
    createRunOnRespond: null,
    postReadOffline: false,
    receipt: { sequence: 21 },
    ...initial,
  };
  const commands: Array<Record<string, unknown>> = [];
  let responded = false;
  let boundedReads = 0;

  const { baseUrl } = await startMockT3Server(
    (req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.method === "POST" && req.url === "/api/auth/websocket-ticket") {
        state.onBeforeWsSend?.();
        res.end(JSON.stringify({ ticket: "ticket_delivery" }));
        return;
      }
      if (
        req.headers[ORCHESTRATION_PROTOCOL_HEADER] !== ORCHESTRATION_PROTOCOL_VERSION_TEXT ||
        req.headers.authorization !== "Bearer tok_remote"
      ) {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      if (req.method === "GET" && req.url === "/api/orchestration/shell") {
        res.end(
          JSON.stringify({
            snapshotSequence: responded ? 22 : 20,
            projects: [
              {
                id: projectId,
                title: "Repo",
                workspaceRoot: "/srv/repo",
                defaultModelSelection: null,
                scripts: [],
                createdAt: "2026-01-01T00:00:00Z",
                updatedAt: "2026-01-01T00:00:00Z",
              },
            ],
            threads: [
              {
                id: threadId,
                title: "Worker",
                projectId,
                status: state.requestStatus === "pending" ? "waiting" : "working",
                latestRunId: state.runs.at(-1)?.id ?? state.requestRunId,
                pendingRuntimeRequest:
                  state.requestStatus === "pending"
                    ? {
                        id: requestId,
                        kind: "user_input",
                        responseCapability: { type: state.capability },
                      }
                    : null,
                updatedAt: "2026-01-01T00:00:05Z",
              },
            ],
          }),
        );
        return;
      }
      if (req.method === "GET" && req.url === `/api/orchestration/threads/${threadId}/bounded`) {
        boundedReads += 1;
        if (responded) {
          state.onPostRead?.();
          if (state.postReadOffline) {
            res.statusCode = 503;
            res.end(JSON.stringify({ error: "offline" }));
            return;
          }
        }
        const activeCapability =
          responded && state.capabilityAfterRespond
            ? state.capabilityAfterRespond
            : state.capability;
        res.end(
          JSON.stringify({
            snapshotSequence: responded ? 22 : 20,
            projection: {
              thread: { id: threadId, projectId, worktreePath: null },
              runs: state.runs,
              nodes: [{ id: "node_req", runId: state.requestRunId }],
              runtimeRequests: [
                {
                  id: requestId,
                  nodeId: "node_req",
                  kind: "user_input",
                  status: state.requestStatus,
                  responseCapability:
                    activeCapability === "live"
                      ? { type: "live", providerSessionId: "ps_1" }
                      : { type: "message" },
                },
              ],
              turnItems: [
                {
                  id: "item_req",
                  type: "user_input_request",
                  requestId,
                  runId: state.requestRunId,
                  questions: [
                    {
                      id: "q_region",
                      header: "Region",
                      question: "Which region?",
                      options: [{ label: "EU", description: "Europe" }],
                    },
                  ],
                },
              ],
            },
          }),
        );
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: `Unexpected ${req.method} ${req.url}` }));
    },
    (tag, payload) => {
      if (tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand) {
        commands.push(payload);
        responded = true;
        state.requestStatus = "resolved";
        if (
          payload.type === "runtime-request.respond" &&
          payload.decision !== "decline" &&
          payload.decision !== "cancel" &&
          state.createRunOnRespond
        ) {
          state.runs.push({
            id: state.createRunOnRespond.id,
            ordinal: state.createRunOnRespond.ordinal,
            status: "running",
            userMessageId: `async-answer:${requestId}`,
          });
        }
        state.onAfterWsRespond?.();
        return state.receipt;
      }
      return {};
    },
  );

  return { baseUrl, state, commands, getBoundedReads: () => boundedReads };
}

function createHarness(remoteBaseUrl?: string) {
  const db = new OrchestrationDatabase(":memory:");
  const store = new OrchestrationStore(db, new ChangeFeed());
  const space = store.createSpace({ actor: "test", name: "Delivery", color: "#0ea5e9" });
  const envId = "env_remote" as EnvironmentId;
  const secrets = new Map<string, string>([["sec_remote", "tok_remote"]]);

  const host: EchoHost = {
    echoHome: "/tmp/echo-delivery-test",
    masterEnvironmentId: "env_master" as EnvironmentId,
    masterLoopbackUrl: "http://127.0.0.1:0",
    getMasterLoopbackToken: async () => "tok_master",
    getSecret: async (k) => secrets.get(k) ?? null,
    setSecret: async (k, v) => {
      secrets.set(k, v);
    },
    deleteSecret: async (k) => {
      secrets.delete(k);
    },
    registerOrchestratorMcp: async () => undefined,
    revokeMasterSession: async () => true,
  };

  store.fleet.saveEnvironment("test", {
    environmentId: envId,
    name: "Remote",
    role: "worker",
    endpointUrl: remoteBaseUrl ?? "http://127.0.0.1:1",
    sessionSecretRef: "sec_remote",
    scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
    status: "connected",
    t3Version: "0.1.16",
    capabilities: ["threads"],
    versionWarning: null,
    lastSeenAt: nowIso(),
  });
  store.addSpaceProject("test", space.id, envId, projectId);
  store.upsertManagedThread("test", {
    environmentId: envId,
    threadId,
    spaceId: space.id,
    managed: true,
    launchedByEcho: true,
    purpose: "work",
    autoFollowUps: 0,
    reviewRound: 0,
  });

  const gateway = new T3GatewayLive(host, store);
  const mirror = new FleetMirror(store, gateway);
  const budgets = new Budgets(store);
  const executor = new EffectExecutor(store, gateway, budgets);
  const deliveries = new DecisionDelivery(store, executor, mirror, gateway);
  const threads = new OrchestratorThreads(host, store);
  const dispatcher = new WakeDispatcher(store, mirror, gateway, budgets, threads);
  dispatcher.stop();

  const readDelivery = (id: EffectId) =>
    db.db
      .prepare(
        `SELECT d.state, d.run_id, d.observed_run_id, d.worker_thread_id, d.assignment_revision, r.run_id AS receipt_run_id
         FROM action_delivery d
         LEFT JOIN worker_command_receipt r ON r.effect_id = d.id
         WHERE d.id = ?`,
      )
      .get(id) as
      | {
          state: string;
          run_id: string | null;
          observed_run_id: string | null;
          worker_thread_id: string | null;
          assignment_revision: number | null;
          receipt_run_id: string | null;
        }
      | undefined;

  const insertWorkerResult = (
    targetThreadId: ThreadId,
    runId: RunId,
    assignmentRevision: number,
    outcome = "completed",
  ) => {
    const eventId = `evt_${targetThreadId}_${runId}`;
    db.db
      .prepare(
        `INSERT INTO fleet_event (id, type, environment_id, thread_id, run_id, dedupe_key, observed_at, processed_at, payload_json)
         VALUES (?, 'run_settled', ?, ?, ?, ?, ?, NULL, '{}')`,
      )
      .run(eventId, envId, targetThreadId, runId, eventId, nowIso());
    db.db
      .prepare(
        `INSERT INTO worker_result (id, space_id, environment_id, thread_id, run_id, assignment_revision, received_at, report_json, items_json, source_event_id, handled_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, NULL)`,
      )
      .run(
        eventId,
        space.id,
        envId,
        targetThreadId,
        runId,
        assignmentRevision,
        nowIso(),
        JSON.stringify({ nativeStatus: outcome, outcome }),
        eventId,
      );
  };

  let actionSeq = 0;
  const reserveAction = (
    payload: EffectPayload,
    overrides: Partial<Parameters<typeof store.actions.upsertAction>[1]> = {},
  ): { readonly action: Action; readonly deliveryId: EffectId } => {
    actionSeq += 1;
    const action = store.actions.upsertAction("test", {
      spaceId: space.id,
      checkId: null,
      environmentId: payload.environmentId,
      threadId: "threadId" in payload ? payload.threadId : null,
      source: payload.kind === "answer_request" ? payload.source : "orchestrator",
      sourceRef: payload.kind === "answer_request" ? payload.requestId : "op_1",
      dedupeKey: `test:${payload.kind}:${actionSeq}`,
      kind: payload.kind === "answer_request" && payload.decision ? "approval" : "input",
      rank: 10,
      ask: "Confirm step",
      summary: "Summary",
      options: [],
      steps: [],
      recommendation: null,
      evidence: [],
      effect: payload,
      status: "resolved",
      snoozedUntil: null,
      resolvedBy: "user",
      resolution: { note: "Done" },
      undo: null,
      resolvedAt: nowIso(),
      ...overrides,
    });
    const deliveryId = deliveries.reserve("test", action, payload, action.payloadDigest);
    return { action, deliveryId };
  };

  const close = () => {
    mirror.stop();
    threads.close();
    db.close();
  };

  return {
    db,
    store,
    space,
    envId,
    gateway,
    mirror,
    executor,
    deliveries,
    readDelivery,
    insertWorkerResult,
    reserveAction,
    close,
  };
}

describe("DecisionDelivery and remote answer_request receipt attribution", () => {
  it.each([
    { kind: "command", prompt: "pnpm test", workflow: false },
    { kind: "permission", prompt: "Read this calendar?", workflow: true },
  ])(
    "requires fresh review of a restored legacy $kind approval exactly once",
    async ({ kind, prompt, workflow }) => {
      const h = createHarness();
      try {
        const { gateway, store, envId: environmentId } = h;
        const factory = new ActionFactory(store);
        const poll = async (mirror: FleetMirror) => {
          mirror.onEvent((event) => {
            factory.handleFleetEvent(event);
            store.markFleetEventProcessed(event.id);
          });
          return mirror.pollEnvironment(environmentId);
        };
        const live = extractPendingRequestDetail(
          "Worker",
          workflow,
          { id: requestId, kind },
          {
            turnItems: [
              {
                type: "approval_request",
                requestId,
                prompt,
                ...(workflow ? { appName: "Team Calendar" } : {}),
              },
            ],
          },
        );
        const shell: GatewayThreadShell = {
          environmentId,
          threadId,
          projectId,
          title: "Worker",
          status: "waiting",
          latestRunId: null,
          branch: null,
          pendingRequests: [live],
          pendingRequestsComplete: true,
          updatedAt: nowIso(),
        };
        const execute = vi.spyOn(gateway, "executeEffect").mockResolvedValue({});
        vi.spyOn(gateway, "pollShellDelta")
          .mockResolvedValueOnce({
            environmentId,
            cursor: 1,
            threads: [{ ...shell, pendingRequests: [{ ...live, title: prompt, detail: prompt }] }],
          })
          .mockResolvedValue({ environmentId, cursor: 2, threads: [shell] });
        await poll(new FleetMirror(store, gateway));
        // Reproduce the event saved by the previous projection.
        h.db.db.exec(
          "UPDATE fleet_event SET payload_json=json_remove(payload_json,'$.approvalContext')",
        );
        const old = store.actions.listActions({ status: "open" })[0]!;
        if (workflow)
          store.actions.updateAction("test", {
            ...old,
            status: "snoozed",
            snoozedUntil: isoAt(Date.parse("2099-01-01")),
          });

        const [refresh] = await poll(h.mirror);
        const fresh = store.actions.findActionByDedupeKey(old.dedupeKey)!;
        expect(store.actions.getAction(old.id)?.status).toBe("expired");
        expect(fresh.id).not.toBe(old.id);
        expect(fresh.status).toBe(workflow ? "snoozed" : "open");
        expect(fresh.ask).toBe(live.title);
        expect(fresh.summary).toBe(live.detail);
        // A crash between publishing the replacement and recording completion
        // of the event must not rotate the new decision ID again.
        h.db.db.prepare("UPDATE fleet_event SET processed_at=NULL WHERE id=?").run(refresh!.id);
        expect(await poll(new FleetMirror(store, gateway))).toHaveLength(0);
        expect(store.actions.listActions()).toHaveLength(2);
        expect(execute).not.toHaveBeenCalled();
        const approve = fresh.options.find((option) => option.id === "approve")!.effect!;
        expect(() => h.deliveries.reserve("test", old, approve, old.payloadDigest)).toThrow(
          /request changed/,
        );
        const chosen = store.actions.updateAction("test", {
          ...fresh,
          status: "resolved",
          snoozedUntil: null,
          resolvedBy: "user",
          resolvedAt: nowIso(),
          resolution: { optionId: "approve" },
        });
        const id = h.deliveries.reserve("test", chosen, approve, chosen.payloadDigest);
        await h.deliveries.dispatch(id);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(h.readDelivery(id)?.state).toBe("completed");
      } finally {
        h.close();
      }
    },
  );

  it.each([
    { change: "command", title: "Confirm step", detail: "Summary", command: "pnpm build" },
    { change: "permission", title: "Confirm step", detail: "Write to the entire workspace" },
    { change: "title", title: "Allow access to all folders?", detail: "Summary" },
  ])("refuses a changed $change under the same approval ID without a run ID", async (live) => {
    const h = createHarness();
    try {
      const payload = {
        kind: "answer_request",
        environmentId: h.envId,
        threadId,
        requestId,
        source: "t3_request",
        decision: "approve",
      } as const;
      const reviewed = {
        evidence: [
          {
            kind: "command",
            where: "Worker",
            command: "pnpm test",
            provenance: { source: "t3_command", readAt: nowIso() },
          },
        ],
      } as const;
      const approval = live.command ? reviewed : {};
      const { deliveryId } = h.reserveAction(payload, approval);
      expect(h.readDelivery(deliveryId)?.run_id).toBeNull();
      const execute = vi.spyOn(h.gateway, "executeEffect").mockResolvedValue({});
      vi.spyOn(h.gateway, "pollShellDelta").mockResolvedValue({
        environmentId: h.envId,
        cursor: 1,
        threads: [
          {
            environmentId: h.envId,
            threadId,
            projectId,
            title: "Worker",
            status: "waiting",
            latestRunId: null,
            branch: null,
            pendingRequests: [
              {
                requestId,
                source: "t3_request",
                kind: "approval",
                title: live.title,
                detail: live.detail,
                ...(live.command ? { command: live.command } : {}),
              },
            ],
            pendingRequestsComplete: true,
            updatedAt: nowIso(),
          },
        ],
      });
      await h.deliveries.dispatch(deliveryId, true);
      expect(execute).not.toHaveBeenCalled();
      expect(h.readDelivery(deliveryId)?.state).toBe("needs_attention");

      // When the mismatch is already visible, fail before accepting the decision.
      await h.mirror.pollEnvironment(h.envId);
      expect(() => h.reserveAction(payload, approval)).toThrow(/request changed/);
    } finally {
      h.close();
    }
  });

  it("reconciles multiple overdue runs from a history page before checking for missing reports", async () => {
    vi.useFakeTimers();
    const h = createHarness();
    try {
      const owner = h.store.getThreadAssignment(h.envId, threadId)!;
      const target = { environmentId: h.envId, threadId };
      const execute = vi.spyOn(h.gateway, "executeEffect");
      const accepted = async (runId?: RunId) => {
        execute.mockResolvedValueOnce(runId ? { threadId, runId } : { threadId });
        const { deliveryId } = h.reserveAction(
          prepareWorkerEffect({
            kind: "send_message",
            ...target,
            message: "Proceed " + (runId ?? "after the current run"),
          }),
        );
        await h.deliveries.dispatch(deliveryId);
        expect(h.readDelivery(deliveryId)?.state).toBe("waiting");
        return deliveryId;
      };
      const first = await accepted("first" as RunId);
      const second = await accepted("second" as RunId);
      const missing = await accepted();
      vi.advanceTimersByTime(16 * 60_000);

      // FleetMirror delivers settlements one at a time, even within a page.
      h.insertWorkerResult(threadId, "first" as RunId, owner.revision);
      h.deliveries.reconcile(false, target);
      expect(h.readDelivery(first)?.state).toBe("completed");
      expect(h.readDelivery(second)?.state).toBe("waiting");
      h.insertWorkerResult(threadId, "second" as RunId, owner.revision);
      h.deliveries.reconcile(false, target);
      expect(h.readDelivery(second)?.state).toBe("completed");
      expect(h.store.actions.findActionByDedupeKey("delivery:" + second)).toBeNull();

      // Give a resumed workspace time to recover, but still surface a genuine loss.
      h.deliveries.resume();
      h.deliveries.reconcile();
      expect(h.readDelivery(missing)?.state).toBe("waiting");
      vi.advanceTimersByTime(16 * 60_000);
      // A sequence-only receipt can still be queued behind a long-running turn.
      vi.spyOn(h.gateway, "pollShellDelta").mockResolvedValue({
        environmentId: h.envId,
        cursor: 1,
        threads: [
          {
            ...target,
            projectId,
            title: "Worker",
            status: "working",
            latestRunId: "active" as RunId,
            branch: null,
            pendingRequests: [],
            updatedAt: nowIso(),
          },
        ],
      });
      vi.spyOn(h.gateway, "readWorkerRuns").mockResolvedValue([]);
      await h.mirror.pollEnvironment(h.envId);
      h.deliveries.reconcile();
      expect(h.readDelivery(missing)).toMatchObject({ state: "waiting", observed_run_id: null });
      // A permanently stale busy shell must not mask a missing report forever.
      vi.advanceTimersByTime(61_000);
      h.deliveries.reconcile();
      expect(h.readDelivery(missing)?.state).toBe("needs_attention");
      expect(h.store.actions.findActionByDedupeKey("delivery:" + missing)?.status).toBe("open");
    } finally {
      h.close();
      vi.useRealTimers();
    }
  });

  it("protects queued run receipts but reports a lost reply when a different turn waits for input", async () => {
    vi.useFakeTimers();
    const h = createHarness();
    try {
      const runId = "expected" as RunId;
      const other = "other" as RunId;
      const target = { environmentId: h.envId, threadId };
      vi.spyOn(h.gateway, "executeEffect").mockResolvedValue({ threadId, runId });
      const { deliveryId } = h.reserveAction(
        prepareWorkerEffect({ kind: "send_message", ...target, message: "Proceed" }),
      );
      await h.deliveries.dispatch(deliveryId);
      vi.advanceTimersByTime(16 * 60_000);
      const poll = vi.spyOn(h.gateway, "pollShellDelta");
      vi.spyOn(h.gateway, "readWorkerRuns").mockResolvedValue([]);
      const observe = async (change: Partial<GatewayThreadShell>) => {
        poll.mockResolvedValueOnce({
          environmentId: h.envId,
          cursor: 1,
          threads: [
            {
              ...target,
              projectId,
              title: "Worker",
              branch: null,
              status: "waiting",
              hasPendingWork: true,
              latestRunId: other,
              pendingRequests: [],
              pendingRequestsComplete: true,
              updatedAt: nowIso(),
              ...change,
            },
          ],
        });
        await h.mirror.pollEnvironment(h.envId);
        h.deliveries.reconcile();
        return h.readDelivery(deliveryId)?.state;
      };
      // The expected run can sit anywhere between the active run and the queue tail.
      expect(
        await observe({
          status: "working",
          activeRunId: "active" as RunId,
          nativeStatus: "queued",
        }),
      ).toBe("waiting");
      expect(await observe({ latestRunId: runId })).toBe("waiting");
      expect(await observe({ mayHaveHeldRuns: true })).toBe("waiting");
      expect(
        await observe({
          pendingRequests: [
            {
              source: "t3_request",
              requestId,
              kind: "input",
              title: "A new question",
              detail: "",
              runId: other,
            },
          ],
        }),
      ).toBe("needs_attention");
      expect(h.store.actions.findActionByDedupeKey("delivery:" + deliveryId)?.status).toBe("open");
    } finally {
      h.close();
      vi.useRealTimers();
    }
  });

  it("tracks the newly created run for sequence-only remote message-mode answer_request instead of the old run", async () => {
    const remote = await startRemoteAnswerWorker({
      capability: "message",
      createRunOnRespond: { id: "run_new", ordinal: 2 },
    });
    const h = createHarness(remote.baseUrl);
    try {
      await h.mirror.pollEnvironment(h.envId);
      const owner = h.store.getThreadAssignment(h.envId, threadId)!;
      // The prior run that asked the question already produced a worker_result.
      h.insertWorkerResult(threadId, "run_old" as RunId, owner.revision);

      const { deliveryId } = h.reserveAction({
        kind: "answer_request",
        environmentId: h.envId,
        threadId,
        requestId,
        source: "t3_request",
        answers: { q_region: "EU" },
      });

      await h.deliveries.dispatch(deliveryId);
      expect(remote.commands).toHaveLength(1);
      expect(h.readDelivery(deliveryId)).toMatchObject({
        state: "waiting",
        run_id: "run_old",
        observed_run_id: "run_new",
        receipt_run_id: "run_new",
      });

      // Reconcile must NOT complete prematurely from run_old's worker_result.
      h.deliveries.reconcile(false, { environmentId: h.envId, threadId });
      expect(h.readDelivery(deliveryId)?.state).toBe("waiting");

      // Once run_new produces a worker_result, reconcile completes delivery.
      h.insertWorkerResult(threadId, "run_new" as RunId, owner.revision);
      h.deliveries.reconcile(false, { environmentId: h.envId, threadId });
      expect(h.readDelivery(deliveryId)?.state).toBe("completed");
    } finally {
      h.close();
    }
  });

  it("does not fall back to the old run when a remote message-mode reply steers or the post-read misses", async () => {
    for (const postReadOffline of [false, true]) {
      const remote = await startRemoteAnswerWorker({
        capability: "message",
        createRunOnRespond: null,
        postReadOffline,
      });
      const h = createHarness(remote.baseUrl);
      try {
        await h.mirror.pollEnvironment(h.envId);
        const { deliveryId } = h.reserveAction({
          kind: "answer_request",
          environmentId: h.envId,
          threadId,
          requestId,
          source: "t3_request",
          answers: { q_region: "EU" },
        });

        await h.deliveries.dispatch(deliveryId);
        expect(remote.commands).toHaveLength(1);
        expect(h.readDelivery(deliveryId)).toMatchObject({
          state: "completed",
          run_id: "run_old",
          observed_run_id: null,
          receipt_run_id: null,
        });
        expect(
          h.store.actions.listActions().filter((a) => a.dedupeKey.startsWith("delivery:")),
        ).toEqual([]);
      } finally {
        h.close();
      }
    }
  });

  it("tracks remote live answer_request on its live run and avoids stale live run if capability converts to message", async () => {
    const liveRemote = await startRemoteAnswerWorker({
      capability: "live",
      requestRunId: "run_live" as RunId,
      runs: [{ id: "run_live", ordinal: 1, status: "waiting", userMessageId: "msg_initial" }],
    });
    const h1 = createHarness(liveRemote.baseUrl);
    try {
      await h1.mirror.pollEnvironment(h1.envId);
      const owner = h1.store.getThreadAssignment(h1.envId, threadId)!;
      const { deliveryId } = h1.reserveAction({
        kind: "answer_request",
        environmentId: h1.envId,
        threadId,
        requestId,
        source: "t3_request",
        answers: { q_region: "EU" },
      });
      await h1.deliveries.dispatch(deliveryId);
      expect(h1.readDelivery(deliveryId)).toMatchObject({
        state: "waiting",
        observed_run_id: "run_live",
        receipt_run_id: "run_live",
      });
      h1.insertWorkerResult(threadId, "run_live" as RunId, owner.revision);
      h1.deliveries.reconcile(false, { environmentId: h1.envId, threadId });
      expect(h1.readDelivery(deliveryId)?.state).toBe("completed");
    } finally {
      h1.close();
    }

    // If a live user_input request converted to message-mode before dispatch and steered,
    // post-acceptance inspection must not fall back to the stale liveRunId.
    const convertedRemote = await startRemoteAnswerWorker({
      capability: "live",
      capabilityAfterRespond: "message",
      requestRunId: "run_live" as RunId,
      createRunOnRespond: null,
    });
    const h2 = createHarness(convertedRemote.baseUrl);
    try {
      await h2.mirror.pollEnvironment(h2.envId);
      const { deliveryId } = h2.reserveAction({
        kind: "answer_request",
        environmentId: h2.envId,
        threadId,
        requestId,
        source: "t3_request",
        answers: { q_region: "EU" },
      });
      await h2.deliveries.dispatch(deliveryId);
      expect(h2.readDelivery(deliveryId)).toMatchObject({
        state: "completed",
        observed_run_id: null,
        receipt_run_id: null,
      });
    } finally {
      h2.close();
    }
  });

  it("enforces session/ownership checks, pause boundaries, and uncertain delivery without double dispatch on remote answer_request", async () => {
    // 1. Re-pairing before send aborts without issuing WS command.
    const remote1 = await startRemoteAnswerWorker({
      capability: "message",
      createRunOnRespond: { id: "run_new", ordinal: 2 },
    });
    const h1 = createHarness(remote1.baseUrl);
    try {
      await h1.mirror.pollEnvironment(h1.envId);
      remote1.state.onBeforeWsSend = () => {
        const env = h1.store.fleet.getEnvironment(h1.envId)!;
        h1.store.fleet.saveEnvironment("test", { ...env, sessionSecretRef: "sec_replaced" });
      };
      const { deliveryId } = h1.reserveAction({
        kind: "answer_request",
        environmentId: h1.envId,
        threadId,
        requestId,
        source: "t3_request",
        answers: { q_region: "EU" },
      });
      await h1.deliveries.dispatch(deliveryId);
      expect(remote1.commands).toHaveLength(0);
      expect(h1.readDelivery(deliveryId)?.state).toBe("needs_attention");
    } finally {
      h1.close();
    }

    // 2. Pause before WS send refunds to saved; pause AFTER WS send still records receipt once.
    const remote2 = await startRemoteAnswerWorker({
      capability: "message",
      createRunOnRespond: { id: "run_new", ordinal: 2 },
    });
    const h2 = createHarness(remote2.baseUrl);
    try {
      await h2.mirror.pollEnvironment(h2.envId);
      let pauseBefore = true;
      remote2.state.onBeforeWsSend = () => {
        if (pauseBefore) {
          pauseBefore = false;
          h2.store.setAutomationPause("user", "pause_before_send");
        }
      };
      remote2.state.onAfterWsRespond = () => {
        h2.store.setAutomationPause("user", "pause_after_send");
      };
      const { deliveryId } = h2.reserveAction({
        kind: "answer_request",
        environmentId: h2.envId,
        threadId,
        requestId,
        source: "t3_request",
        answers: { q_region: "EU" },
      });
      await h2.deliveries.dispatch(deliveryId);
      expect(remote2.commands).toHaveLength(0);
      expect(h2.readDelivery(deliveryId)?.state).toBe("saved");

      h2.store.setAutomationPause("user", null);
      await h2.deliveries.dispatch(deliveryId, true);
      expect(remote2.commands).toHaveLength(1);
      expect(h2.store.automationPause).toBe("pause_after_send");
      expect(h2.readDelivery(deliveryId)).toMatchObject({
        state: "waiting",
        observed_run_id: "run_new",
        receipt_run_id: "run_new",
      });
    } finally {
      h2.close();
    }

    // 3. Uncertain delivery (lost WS receipt) opens needs_attention and never double-dispatches.
    const remote3 = await startRemoteAnswerWorker({
      capability: "message",
      receipt: dropReply,
    });
    const h3 = createHarness(remote3.baseUrl);
    try {
      await h3.mirror.pollEnvironment(h3.envId);
      const { deliveryId } = h3.reserveAction({
        kind: "answer_request",
        environmentId: h3.envId,
        threadId,
        requestId,
        source: "t3_request",
        answers: { q_region: "EU" },
      });
      await h3.deliveries.dispatch(deliveryId);
      h3.deliveries.reconcile(true);
      await h3.deliveries.dispatch(deliveryId, true);
      expect(remote3.commands).toHaveLength(1);
      expect(h3.readDelivery(deliveryId)?.state).toBe("needs_attention");
      expect(h3.store.actions.findActionByDedupeKey(`delivery:${deliveryId}`)?.status).toBe("open");
    } finally {
      h3.close();
    }
  });

  it("completes review launches, review workers, and steered/non-report send_message on receipt while keeping report-producing workers waiting without immediate run ID", async () => {
    const h = createHarness();
    try {
      let launchSeq = 0;
      const shells = new Map<ThreadId, GatewayThreadShell>();
      Object.assign(h.gateway, {
        pollShellDelta: async (envId: EnvironmentId, cursor: number) => ({
          environmentId: envId,
          cursor: cursor + 1,
          threads: [...shells.values()],
        }),
        executeEffect: async (payload: EffectPayload) => {
          if (payload.kind === "launch_thread") {
            launchSeq += 1;
            return { threadId: `thr_launched_${launchSeq}` as ThreadId };
          }
          if (payload.kind === "answer_request") {
            return { threadId: payload.threadId, runId: "run_live_rev" as RunId };
          }
          return { threadId: "threadId" in payload ? payload.threadId : undefined };
        },
      });

      // 1. Review launch (purpose: "review") completes immediately with thread/revision attribution.
      const reviewLaunch = h.reserveAction({
        kind: "launch_thread",
        environmentId: h.envId,
        projectId,
        purpose: "review",
        prompt: "Review diff",
        runtimeMode: "approval-required",
      });
      await h.deliveries.dispatch(reviewLaunch.deliveryId);
      expect(h.readDelivery(reviewLaunch.deliveryId)).toMatchObject({
        state: "completed",
        worker_thread_id: "thr_launched_1",
        observed_run_id: null,
      });
      expect(h.readDelivery(reviewLaunch.deliveryId)?.assignment_revision).not.toBeNull();

      // 2. Review worker (in active_review / purpose: "review") answer_request and send_message complete immediately.
      const reviewThread = "thr_launched_1" as ThreadId;
      h.db.db
        .prepare(
          "INSERT INTO active_review(environment_id, thread_id, data, deadline) VALUES(?, ?, '{}', ?)",
        )
        .run(h.envId, reviewThread, "2099-01-01T00:00:00Z");
      shells.set(reviewThread, {
        environmentId: h.envId,
        threadId: reviewThread,
        projectId,
        title: "Review",
        status: "waiting",
        latestRunId: "run_live_rev" as RunId,
        branch: null,
        pendingRequests: [
          {
            requestId: "req_rev",
            runId: "run_live_rev" as RunId,
            source: "t3_request",
            kind: "approval",
            title: "Run tests?",
            detail: "",
          },
        ],
        pendingRequestsComplete: true,
        updatedAt: nowIso(),
      });
      await h.mirror.pollEnvironment(h.envId);

      const reviewAnswer = h.reserveAction(
        {
          kind: "answer_request",
          environmentId: h.envId,
          threadId: reviewThread,
          requestId: "req_rev",
          source: "t3_request",
          decision: "approve",
        },
        { ask: "Run tests?", summary: "" },
      );
      await h.deliveries.dispatch(reviewAnswer.deliveryId);
      expect(h.readDelivery(reviewAnswer.deliveryId)?.state).toBe("completed");

      const reviewSend = h.reserveAction({
        kind: "send_message",
        environmentId: h.envId,
        threadId: reviewThread,
        message: "Focus on auth",
        workerReport: WORKER_REPORT_SCHEMA_TAG,
      });
      await h.deliveries.dispatch(reviewSend.deliveryId);
      expect(h.readDelivery(reviewSend.deliveryId)?.state).toBe("completed");

      // 3. Steered / non-report send_message (no workerReport, e.g. slash command or auto-steered) completes immediately.
      const slashSend = h.reserveAction(
        prepareWorkerEffect({
          kind: "send_message",
          environmentId: h.envId,
          threadId,
          message: "/compact",
        }),
      );
      await h.deliveries.dispatch(slashSend.deliveryId);
      expect(h.readDelivery(slashSend.deliveryId)?.state).toBe("completed");

      const nonReportSend = h.reserveAction({
        kind: "send_message",
        environmentId: h.envId,
        threadId,
        message: "Steered follow-up without workerReport",
      });
      await h.deliveries.dispatch(nonReportSend.deliveryId);
      expect(h.readDelivery(nonReportSend.deliveryId)?.state).toBe("completed");

      // 4. Ordinary report-producing launch_thread and send_message STILL wait without an immediate runId.
      const workLaunch = h.reserveAction(
        prepareWorkerEffect({
          kind: "launch_thread",
          environmentId: h.envId,
          projectId,
          purpose: "work",
          prompt: "Implement feature",
          runtimeMode: "approval-required",
        }),
      );
      await h.deliveries.dispatch(workLaunch.deliveryId);
      expect(h.readDelivery(workLaunch.deliveryId)).toMatchObject({
        state: "waiting",
        worker_thread_id: "thr_launched_2",
        observed_run_id: null,
      });

      const workSend = h.reserveAction(
        prepareWorkerEffect({
          kind: "send_message",
          environmentId: h.envId,
          threadId,
          message: "Run tests and report",
        }),
      );
      await h.deliveries.dispatch(workSend.deliveryId);
      expect(h.readDelivery(workSend.deliveryId)).toMatchObject({
        state: "waiting",
        worker_thread_id: threadId,
        observed_run_id: null,
      });

      // Simulate late correlation via WorkerCapture + worker_result -> reconcile completes.
      const workLaunchRow = h.readDelivery(workLaunch.deliveryId)!;
      h.db.db
        .prepare("UPDATE action_delivery SET observed_run_id=? WHERE id=?")
        .run("run_work_1", workLaunch.deliveryId);
      h.insertWorkerResult(
        "thr_launched_2" as ThreadId,
        "run_work_1" as RunId,
        workLaunchRow.assignment_revision!,
      );
      h.deliveries.reconcile(false, {
        environmentId: h.envId,
        threadId: "thr_launched_2" as ThreadId,
      });
      expect(h.readDelivery(workLaunch.deliveryId)?.state).toBe("completed");
    } finally {
      h.close();
    }
  });
});
