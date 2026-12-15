import { describe, expect, it } from "vite-plus/test";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  ORCHESTRATION_V2_WS_METHODS,
} from "@t3tools/contracts";
import {
  WORKER_REPORT_JSON_SCHEMA,
  WORKER_REPORT_SCHEMA_TAG,
  type EnvironmentId,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@echo/contracts";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import type { EchoHost } from "../host/EchoHost.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { nowIso } from "../time.ts";
import { RpcFailure, startMockT3Server } from "./loopbackT3.fixture.ts";
import type { GatewayThreadShell } from "./T3Gateway.ts";
import { T3GatewayLive } from "./T3GatewayLive.ts";
import {
  hasActiveThreadRun,
  hasUnresolvedEchoQueuedMessage,
  hasUnstoppableFallbackWork,
  isEchoQueuedMessageId,
  isTransportOrAuthStopError,
  isUnsupportedThreadStopError,
  selectQueuedEchoRunsToCancel,
} from "./threadQueue.ts";

describe("threadQueue helpers", () => {
  it("ignores held queued runs in hasActiveThreadRun while treating live and unheld queued runs as active", () => {
    expect(hasActiveThreadRun([])).toBe(false);
    expect(hasActiveThreadRun([{ status: "completed" }, { status: "cancelled" }])).toBe(false);
    expect(hasActiveThreadRun([{ status: "queued", queueHeld: true }])).toBe(false);
    expect(
      hasActiveThreadRun([
        { status: "interrupted" },
        { status: "queued", queueHeld: true },
        { status: "failed" },
      ]),
    ).toBe(false);

    expect(hasActiveThreadRun([{ status: "queued" }])).toBe(true);
    expect(hasActiveThreadRun([{ status: "queued", queueHeld: false }])).toBe(true);
    for (const status of ["preparing", "starting", "running", "waiting"] as const) {
      expect(hasActiveThreadRun([{ status }])).toBe(true);
      expect(hasActiveThreadRun([{ status }, { status: "queued", queueHeld: true }])).toBe(true);
    }
  });

  it("selects only verified Echo server queued runs and preserves manual drafts and T3-native runs", () => {
    const threadId = "thr_target";
    const runs = [
      { id: "run_active", threadId, status: "running", ordinal: 1, userMessageId: "msg_echo:act" },
      {
        id: "run_echo_worker",
        threadId,
        status: "queued",
        queueHeld: true,
        ordinal: 3,
        queuePosition: 2,
        userMessageId: "msg_echo:eff_1",
      },
      {
        id: "run_echo_wake",
        threadId,
        status: "queued",
        queueHeld: true,
        ordinal: 2,
        queuePosition: 1,
        userMessageId: "msg_echo_wake_1",
      },
      {
        id: "run_echo_guidance",
        threadId,
        status: "queued",
        ordinal: 4,
        queuePosition: 3,
        userMessageId: "msg_cmd_echo_worker_abc",
      },
      {
        id: "run_manual_web",
        threadId,
        status: "queued",
        queueHeld: true,
        ordinal: 5,
        userMessageId: "11111111-1111-4111-8111-111111111111",
      },
      {
        id: "run_manual_mobile",
        threadId,
        status: "queued",
        queueHeld: true,
        ordinal: 6,
        userMessageId: "22222222-2222-4222-8222-222222222222",
      },
      {
        id: "run_spoofed_web",
        threadId,
        status: "queued",
        queueHeld: true,
        ordinal: 7,
        userMessageId: "msg_echo:spoofed",
      },
      {
        id: "run_scheduled",
        threadId,
        status: "queued",
        queueHeld: true,
        ordinal: 8,
        userMessageId: "msg_echo_sched",
      },
      {
        id: "run_delegated",
        threadId,
        status: "queued",
        queueHeld: true,
        ordinal: 9,
        userMessageId: "msg_echo_del",
      },
      {
        id: "run_continuation",
        threadId,
        status: "queued",
        queueHeld: true,
        ordinal: 10,
        userMessageId: "msg_echo_cont",
        restartContinuationOfRunId: "run_active",
      },
      {
        id: "run_other_thread",
        threadId: "thr_other",
        status: "queued",
        queueHeld: true,
        ordinal: 11,
        userMessageId: "msg_echo:other",
      },
      {
        id: "run_missing_msg",
        threadId,
        status: "queued",
        queueHeld: true,
        ordinal: 12,
        userMessageId: "msg_echo:missing",
      },
    ];
    const messages = [
      { id: "msg_echo:eff_1", threadId, role: "user", creationSource: "server" },
      { id: "msg_echo_wake_1", threadId, role: "user", creationSource: "server" },
      { id: "msg_cmd_echo_worker_abc", threadId, role: "user", creationSource: "server" },
      {
        id: "11111111-1111-4111-8111-111111111111",
        threadId,
        role: "user",
        creationSource: "web",
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        threadId,
        role: "user",
        creationSource: "mobile",
      },
      { id: "msg_echo:spoofed", threadId, role: "user", creationSource: "web" },
      {
        id: "msg_echo_sched",
        threadId,
        role: "user",
        creationSource: "server",
        scheduledTaskId: "sched_1",
      },
      {
        id: "msg_echo_del",
        threadId,
        role: "user",
        creationSource: "server",
        delegatedCompletion: { parentRunId: "run_1", generation: 1, taskIds: ["t1"] },
      },
      { id: "msg_echo_cont", threadId, role: "user", creationSource: "server" },
      { id: "msg_echo:other", threadId: "thr_other", role: "user", creationSource: "server" },
    ];

    expect(isEchoQueuedMessageId("msg_echo:1")).toBe(true);
    expect(isEchoQueuedMessageId("msg_echo_1")).toBe(true);
    expect(isEchoQueuedMessageId("msg_cmd_echo_worker_1")).toBe(true);
    expect(isEchoQueuedMessageId("11111111-1111-4111-8111-111111111111")).toBe(false);

    expect(hasUnresolvedEchoQueuedMessage(threadId, runs, messages)).toBe(true);
    expect(selectQueuedEchoRunsToCancel(threadId, runs, messages)).toEqual([
      "run_echo_wake",
      "run_echo_worker",
      "run_echo_guidance",
    ]);
  });

  it("classifies unsupported thread.stop errors without matching auth, transport, or runtime errors", () => {
    // Effect v4 Schema union mismatch (truncated or without mentioning thread.stop)
    expect(
      isUnsupportedThreadStopError(
        new Error(
          'Expected { readonly "type": "thread.create", ... } | { readonly "type": "run.interrupt", ... }',
        ),
      ),
    ).toBe(true);
    // Effect v3/v4 structured SchemaError/ParseError cause
    expect(
      isUnsupportedThreadStopError(
        new Error("SchemaError", { cause: [{ _tag: "Fail", error: { _tag: "SchemaError" } }] }),
      ),
    ).toBe(true);
    expect(isUnsupportedThreadStopError(new Error("Unknown command type: thread.stop"))).toBe(true);
    expect(isUnsupportedThreadStopError(new Error("Command thread.stop is not supported."))).toBe(
      true,
    );

    // Must NOT match transport, auth, ownership, pause, or field-level/runtime errors
    expect(
      isUnsupportedThreadStopError(new Error('WebSocket RPC "dispatch" timed out after 30000ms')),
    ).toBe(false);
    expect(
      isUnsupportedThreadStopError(
        new Error("Forbidden", {
          cause: [{ _tag: "Fail", error: { _tag: "EnvironmentAuthorizationError" } }],
        }),
      ),
    ).toBe(false);
    expect(isUnsupportedThreadStopError(new Error("Worker ownership changed."))).toBe(false);
    expect(isUnsupportedThreadStopError(new Error("Thread thr_1 is deleted."))).toBe(false);
    expect(
      isUnsupportedThreadStopError(
        new Error('Expected { readonly "type": "thread.stop", readonly "commandId": string }', {
          cause: [{ _tag: "Fail", error: { _tag: "SchemaError" } }],
        }),
      ),
    ).toBe(false);
    expect(isTransportOrAuthStopError(new Error("Worker ownership changed."))).toBe(true);
    expect(isTransportOrAuthStopError(new Error("Run run_2 is not queued."))).toBe(false);
  });

  it("detects unstoppable fallback work (subagents, background tasks, orphaned turn items, runless active provider)", () => {
    expect(hasUnstoppableFallbackWork({}, { subagents: [], providerThreads: [] }, new Set())).toBe(
      false,
    );
    expect(hasUnstoppableFallbackWork({ runningSubagentCount: 1 }, {}, new Set())).toBe(true);
    expect(
      hasUnstoppableFallbackWork(
        {},
        { subagents: [{ id: "sub_1", status: "running" }] },
        new Set(),
      ),
    ).toBe(true);
    expect(
      hasUnstoppableFallbackWork(
        {},
        {
          providerThreads: [{ id: "pt_1", status: "idle", pendingBackgroundTasks: [{ id: "bg" }] }],
        },
        new Set(["run_1"]),
      ),
    ).toBe(true);
    expect(
      hasUnstoppableFallbackWork(
        {},
        { providerThreads: [{ id: "pt_1", status: "active" }] },
        new Set(),
      ),
    ).toBe(true);
    expect(
      hasUnstoppableFallbackWork(
        {},
        { providerThreads: [{ id: "pt_1", status: "active" }] },
        new Set(["run_1"]),
      ),
    ).toBe(false);
    expect(
      hasUnstoppableFallbackWork(
        {},
        {
          turnItems: [{ id: "ti_1", type: "command_execution", status: "running", runId: "run_1" }],
        },
        new Set(["run_1"]),
      ),
    ).toBe(false);
    expect(
      hasUnstoppableFallbackWork(
        {},
        {
          turnItems: [
            { id: "ti_2", type: "command_execution", status: "running", runId: "run_old" },
          ],
        },
        new Set(["run_1"]),
      ),
    ).toBe(true);
  });
});

function createGatewayFixture(baseUrl: string) {
  const db = new OrchestrationDatabase(":memory:");
  const store = new OrchestrationStore(db, new ChangeFeed());
  const workerEnvId = "env_remote_q" as EnvironmentId;
  const projectId = "proj_q" as ProjectId;
  const threadId = "thr_q" as ThreadId;
  store.fleet.saveEnvironment("test", {
    environmentId: workerEnvId,
    name: "Remote Worker",
    role: "worker",
    endpointUrl: baseUrl,
    sessionSecretRef: "sec_remote_q",
    scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
    status: "connected",
    t3Version: "0.1.16",
    capabilities: [],
    versionWarning: null,
    lastSeenAt: nowIso(),
  });
  const space = store.createSpace({ actor: "test", name: "Alpha", color: "#3b82f6" });
  store.addSpaceProject("test", space.id, workerEnvId, projectId);
  store.upsertManagedThread("test", {
    environmentId: workerEnvId,
    threadId,
    spaceId: space.id,
    launchedByEcho: true,
    managed: true,
    purpose: "work",
    autoFollowUps: 0,
    reviewRound: 0,
  });
  const masterStops: Array<{
    readonly threadId: ThreadId;
    readonly commandId: string;
    readonly hasCheckOwner: boolean;
  }> = [];
  const host: EchoHost = {
    echoHome: "/tmp/echo-queue-test",
    masterEnvironmentId: "env_master" as EnvironmentId,
    masterLoopbackUrl: "http://127.0.0.1:3773",
    getMasterLoopbackToken: async () => "master_tok",
    getSecret: async () => "worker_tok",
    setSecret: async () => undefined,
    deleteSecret: async () => undefined,
    registerOrchestratorMcp: async () => undefined,
    revokeMasterSession: async () => true,
    stopMasterThread: async (tid, cmdId, checkOwner) => {
      checkOwner?.();
      masterStops.push({ threadId: tid, commandId: cmdId, hasCheckOwner: Boolean(checkOwner) });
    },
  };
  const gateway = new T3GatewayLive(host, store);
  const shell: GatewayThreadShell = {
    environmentId: workerEnvId,
    threadId,
    projectId,
    title: "Worker task",
    status: "working",
    latestRunId: "run_1" as RunId,
    activeRunId: "run_1" as RunId,
    branch: null,
    pendingRequests: [],
    updatedAt: nowIso(),
  };
  return { db, store, gateway, space, workerEnvId, projectId, threadId, shell, masterStops };
}

describe("T3GatewayLive stopManagedThread and held-queue send_message", () => {
  it("cancels queued Echo runs after thread.stop while preserving manual drafts and forwards checkOwner on Master", async () => {
    const dispatched: Array<Record<string, unknown>> = [];
    const runs: Array<Record<string, unknown>> = [
      {
        id: "run_1",
        threadId: "thr_q",
        ordinal: 1,
        status: "running",
        userMessageId: "msg_echo:1",
      },
      {
        id: "run_2",
        threadId: "thr_q",
        ordinal: 2,
        status: "queued",
        userMessageId: "msg_echo:2",
      },
      {
        id: "run_3",
        threadId: "thr_q",
        ordinal: 3,
        status: "queued",
        userMessageId: "user-manual-uuid",
      },
    ];
    const messages = [
      { id: "msg_echo:1", threadId: "thr_q", role: "user", creationSource: "server" },
      { id: "msg_echo:2", threadId: "thr_q", role: "user", creationSource: "server" },
      { id: "user-manual-uuid", threadId: "thr_q", role: "user", creationSource: "web" },
    ];

    const { baseUrl } = await startMockT3Server(
      (req, res) => {
        res.setHeader("content-type", "application/json");
        if (req.url === "/api/auth/websocket-ticket") {
          res.end(JSON.stringify({ ticket: "ws_tok" }));
          return;
        }
        if (req.url === "/api/orchestration/threads/thr_q/bounded") {
          res.end(
            JSON.stringify({
              snapshotSequence: 5,
              projection: {
                thread: { id: "thr_q", projectId: "proj_q", deletedAt: null, archivedAt: null },
                runs,
                messages,
              },
            }),
          );
          return;
        }
        res.statusCode = 404;
        res.end("{}");
      },
      (tag, payload) => {
        if (tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand) {
          dispatched.push(payload);
          // Mirror upstream T3: thread.stop sets queueHeld: true instead of cancelling queued runs.
          if (payload.type === "thread.stop") {
            for (const r of runs) {
              if (r.status === "running") r.status = "interrupted";
              if (r.status === "queued") r.queueHeld = true;
            }
          } else if (payload.type === "queued-run.cancel") {
            const target = runs.find((r) => r.id === payload.runId);
            if (target) target.status = "cancelled";
          }
          return { sequence: dispatched.length };
        }
        return {};
      },
    );

    const { db, gateway, store, shell, masterStops } = createGatewayFixture(baseUrl);
    try {
      await gateway.stopManagedThread(shell, "cmd_stop_1", () => {});

      expect(dispatched).toEqual([
        { type: "thread.stop", commandId: "cmd_stop_1", threadId: "thr_q" },
        {
          type: "queued-run.cancel",
          commandId: "cmd_stop_1:cancel:run_2",
          threadId: "thr_q",
          runId: "run_2",
        },
      ]);
      // Queued Echo run is permanently cancelled (cannot revive on Resume), manual draft stays held.
      expect(runs.find((r) => r.id === "run_2")?.status).toBe("cancelled");
      expect(runs.find((r) => r.id === "run_3")).toMatchObject({
        status: "queued",
        queueHeld: true,
      });

      // Reproduce a partial stop: native work stopped but cancellation failed.
      runs[1]!.status = "queued";
      const idle = { ...shell, status: "cancelled" as const, activeRunId: null };
      const session = store.fleet.getEnvironment(shell.environmentId)!;
      store.fleet.saveEnvironment("test", { ...session, status: "retrying" });
      const options = { heldOnly: true, polledSession: session };
      await expect(gateway.stopManagedThread(idle, "retry", () => {}, options)).resolves.toBe(1);
      await expect(gateway.stopManagedThread(idle, "retry_again", () => {}, options)).resolves.toBe(
        0,
      );
      expect(dispatched.slice(2)).toEqual([
        {
          type: "queued-run.cancel",
          commandId: "retry:cancel:run_2",
          threadId: "thr_q",
          runId: "run_2",
        },
      ]);
      expect(runs[2]).toMatchObject({ status: "queued", queueHeld: true });
      store.fleet.saveEnvironment("test", { ...session, sessionSecretRef: "replacement" });
      await expect(gateway.stopManagedThread(idle, "stale", () => {}, options)).rejects.toThrow(
        /connection or assignment changed/u,
      );

      // Master path forwards checkOwner into stopMasterThread.
      await gateway.stopManagedThread(
        { ...shell, environmentId: "env_master" as EnvironmentId },
        "cmd_stop_master",
        () => {},
      );
      expect(masterStops).toEqual([
        { threadId: "thr_q", commandId: "cmd_stop_master", hasCheckOwner: true },
      ]);
    } finally {
      db.close();
    }
  });

  it("allows stopping authorized threads from archived Spaces, unlinked Projects, and archived native threads while still rejecting revoked/reassigned workers", async () => {
    const dispatched: Array<Record<string, unknown>> = [];
    const { baseUrl } = await startMockT3Server(
      (req, res) => {
        res.setHeader("content-type", "application/json");
        if (req.url === "/api/auth/websocket-ticket") {
          res.end(JSON.stringify({ ticket: "ws_tok" }));
          return;
        }
        if (req.url === "/api/orchestration/threads/thr_q/bounded") {
          res.end(
            JSON.stringify({
              snapshotSequence: 8,
              projection: {
                thread: {
                  id: "thr_q",
                  projectId: "proj_q",
                  deletedAt: null,
                  archivedAt: "2026-12-01T00:00:00.000Z",
                },
                runs: [
                  {
                    id: "run_queued_arch",
                    threadId: "thr_q",
                    ordinal: 1,
                    status: "queued",
                    queueHeld: true,
                    userMessageId: "msg_echo:arch",
                  },
                ],
                messages: [
                  {
                    id: "msg_echo:arch",
                    threadId: "thr_q",
                    role: "user",
                    creationSource: "server",
                  },
                ],
              },
            }),
          );
          return;
        }
        res.statusCode = 404;
        res.end("{}");
      },
      (tag, payload) => {
        if (tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand) {
          dispatched.push(payload);
          return { sequence: dispatched.length };
        }
        return {};
      },
    );

    const { db, store, gateway, space, workerEnvId, projectId, shell } =
      createGatewayFixture(baseUrl);
    try {
      // Unlink Project AND archive Space — broad guardTarget would reject both, but authorized stop must succeed.
      store.removeSpaceProject("test", space.id, workerEnvId, projectId);
      store.updateSpace("test", space.id, { status: "archived" });

      await gateway.stopManagedThread(shell, "cmd_stop_arch", () => {});
      expect(dispatched.map((d) => d.type)).toEqual(["thread.stop", "queued-run.cancel"]);

      // Missing operate scope must STILL be rejected before any RPC is sent.
      const env = store.fleet.getEnvironment(workerEnvId)!;
      store.fleet.saveEnvironment("test", { ...env, scopes: [AuthOrchestrationReadScope] });
      const before = dispatched.length;
      await expect(gateway.stopManagedThread(shell, "cmd_no_scope", () => {})).rejects.toThrow(
        /connection or assignment changed/u,
      );
      expect(dispatched).toHaveLength(before);

      // Unhealthy / disconnected worker must STILL be rejected.
      store.fleet.saveEnvironment("test", {
        ...env,
        scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
        status: "retrying",
      });
      await expect(gateway.stopManagedThread(shell, "cmd_disc", () => {})).rejects.toThrow(
        /connection or assignment changed/u,
      );
      expect(dispatched).toHaveLength(before);

      // Reassigned thread mid-flight (revision drift) must be rejected before ws.send.
      store.fleet.saveEnvironment("test", {
        ...env,
        scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
        status: "connected",
      });
      const space2 = store.createSpace({ actor: "test", name: "Beta", color: "#10b981" });
      let moved = false;
      const moveOnCheck = () => {
        if (!moved) return;
      };
      // Trigger reassignment during the initial authority lifecycle by changing managed status before send.
      store.upsertManagedThread("test", {
        environmentId: workerEnvId,
        threadId: shell.threadId,
        spaceId: space.id,
        launchedByEcho: true,
        managed: false,
        purpose: "work",
        autoFollowUps: 0,
        reviewRound: 0,
      });
      // Re-assign to space2 to confirm different revision/owner after capture fails.
      const priorRev = store.getThreadAssignment(workerEnvId, shell.threadId)!.revision;
      store.assignThread("test", {
        environmentId: workerEnvId,
        threadId: shell.threadId,
        spaceId: space2.id,
        mode: "move",
        expectedRevision: priorRev,
      });
      // Mutate managed flag via checkOwner callback on the 2nd check (pre-send) to simulate mid-flight drift.
      let checks = 0;
      await expect(
        gateway.stopManagedThread(shell, "cmd_drift", () => {
          checks += 1;
          if (checks === 2) {
            moved = true;
            const rev = store.getThreadAssignment(workerEnvId, shell.threadId)!.revision;
            store.assignThread("test", {
              environmentId: workerEnvId,
              threadId: shell.threadId,
              spaceId: space.id,
              mode: "move",
              expectedRevision: rev,
            });
          }
          moveOnCheck();
        }),
      ).rejects.toThrow(/connection or assignment changed/u);
      expect(moved).toBe(true);
      expect(dispatched).toHaveLength(before);
    } finally {
      db.close();
    }
  });

  it("upgrades bounded to full projection when queued Echo message is omitted and handles already-cancelled races honestly", async () => {
    const dispatched: Array<Record<string, unknown>> = [];
    let fullRequested = false;
    let omitMessage = false;
    let cancelRaceMode: "already_cancelled" | "still_queued" = "already_cancelled";
    const runs: Array<Record<string, unknown>> = [
      {
        id: "run_full_q",
        threadId: "thr_q",
        ordinal: 2,
        status: "queued",
        queueHeld: true,
        userMessageId: "msg_echo:full_1",
      },
    ];

    const { baseUrl } = await startMockT3Server(
      (req, res) => {
        res.setHeader("content-type", "application/json");
        if (req.url === "/api/auth/websocket-ticket") {
          res.end(JSON.stringify({ ticket: "ws_tok" }));
          return;
        }
        if (req.url === "/api/orchestration/threads/thr_q/bounded") {
          res.end(
            JSON.stringify({
              snapshotSequence: 11,
              hasMoreHistory: true,
              projection: {
                thread: { id: "thr_q", projectId: "proj_q", deletedAt: null },
                runs,
                messages: [],
              },
            }),
          );
          return;
        }
        if (req.url === "/api/orchestration/threads/thr_q") {
          fullRequested = true;
          res.end(
            JSON.stringify({
              snapshotSequence: 11,
              hasMoreHistory: false,
              projection: {
                thread: { id: "thr_q", projectId: "proj_q", deletedAt: null },
                runs,
                messages: omitMessage
                  ? []
                  : [
                      {
                        id: "msg_echo:full_1",
                        threadId: "thr_q",
                        role: "user",
                        creationSource: "server",
                      },
                    ],
              },
            }),
          );
          return;
        }
        res.statusCode = 404;
        res.end("{}");
      },
      (tag, payload) => {
        if (tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand) {
          dispatched.push(payload);
          if (payload.type === "queued-run.cancel") {
            if (cancelRaceMode === "already_cancelled") {
              runs[0]!.status = "cancelled";
            }
            return new RpcFailure({
              _tag: "OrchestratorDispatchError",
              message: "Run run_full_q is not queued.",
            });
          }
          return { sequence: dispatched.length };
        }
        return {};
      },
    );

    const { db, gateway, shell } = createGatewayFixture(baseUrl);
    try {
      // Bounded omits message with hasMoreHistory: true -> upgrades to full, attempts cancel,
      // and succeeds when re-read confirms status === "cancelled".
      await gateway.stopManagedThread(shell, "cmd_full_1", () => {});
      expect(fullRequested).toBe(true);
      expect(dispatched.map((d) => d.type)).toEqual(["thread.stop", "queued-run.cancel"]);

      // If cancel fails and the run is STILL queued, must NOT swallow the failure.
      runs[0]!.status = "queued";
      cancelRaceMode = "still_queued";
      await expect(gateway.stopManagedThread(shell, "cmd_full_2", () => {})).rejects.toThrow(
        /not queued/u,
      );

      // Neither claim success nor cancel an unverified draft if the full
      // snapshot also lacks the message. A retry must report the same gap.
      omitMessage = true;
      dispatched.length = 0;
      await expect(gateway.stopManagedThread(shell, "cmd_full_3", () => {})).rejects.toThrow(
        /messages needed/u,
      );
      await expect(
        gateway.stopManagedThread(shell, "cmd_full_4", () => {}, {
          heldOnly: true,
          polledSession: null,
        }),
      ).rejects.toThrow(/messages needed/u);
      expect(dispatched.map((d) => d.type)).toEqual(["thread.stop"]);
    } finally {
      db.close();
    }
  });

  it("enforces checkOwner pre-send before thread.stop and before queued-run.cancel", async () => {
    const dispatched: Array<Record<string, unknown>> = [];
    let allowOwner = true;
    let revokeOnTicket = false;
    let revokeAfterStop = false;

    const { baseUrl } = await startMockT3Server(
      (req, res) => {
        res.setHeader("content-type", "application/json");
        if (req.url === "/api/auth/websocket-ticket") {
          if (revokeOnTicket) allowOwner = false;
          res.end(JSON.stringify({ ticket: "ws_tok" }));
          return;
        }
        if (req.url === "/api/orchestration/threads/thr_q/bounded") {
          res.end(
            JSON.stringify({
              snapshotSequence: 9,
              projection: {
                thread: { id: "thr_q", projectId: "proj_q", deletedAt: null },
                runs: [
                  {
                    id: "run_q1",
                    threadId: "thr_q",
                    ordinal: 1,
                    status: "queued",
                    queueHeld: true,
                    userMessageId: "msg_echo:q1",
                  },
                ],
                messages: [
                  { id: "msg_echo:q1", threadId: "thr_q", role: "user", creationSource: "server" },
                ],
              },
            }),
          );
          return;
        }
        res.statusCode = 404;
        res.end("{}");
      },
      (tag, payload) => {
        if (tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand) {
          dispatched.push(payload);
          if (payload.type === "thread.stop" && revokeAfterStop) allowOwner = false;
          return { sequence: dispatched.length };
        }
        return {};
      },
    );

    const { db, gateway, shell } = createGatewayFixture(baseUrl);
    const checkOwner = () => {
      if (!allowOwner) throw new Error("Worker ownership changed.");
    };
    try {
      // Ownership lost while minting WS ticket -> beforeSend aborts before ws.send!
      revokeOnTicket = true;
      await expect(gateway.stopManagedThread(shell, "cmd_race_1", checkOwner)).rejects.toThrow(
        /ownership changed/u,
      );
      expect(dispatched).toHaveLength(0);

      // Ownership lost after thread.stop -> queued-run.cancel must NOT be dispatched!
      revokeOnTicket = false;
      allowOwner = true;
      revokeAfterStop = true;
      await expect(gateway.stopManagedThread(shell, "cmd_race_2", checkOwner)).rejects.toThrow(
        /ownership changed/u,
      );
      expect(dispatched.map((d) => d.type)).toEqual(["thread.stop"]);
    } finally {
      db.close();
    }
  });

  it("handles older T3 without thread.stop via safe fallback (cancel Echo queued first, then interrupt) and refuses to overclaim", async () => {
    const dispatched: Array<Record<string, unknown>> = [];
    let projectionBody: Record<string, unknown> = {};
    let stopFailure: RpcFailure = new RpcFailure({
      _tag: "SchemaError",
      message:
        'Expected { readonly "type": "thread.create", ... } | { readonly "type": "run.interrupt", ... }',
    });

    const { baseUrl } = await startMockT3Server(
      (req, res) => {
        res.setHeader("content-type", "application/json");
        if (req.url === "/api/auth/websocket-ticket") {
          res.end(JSON.stringify({ ticket: "ws_tok" }));
          return;
        }
        if (req.url === "/api/orchestration/threads/thr_q/bounded") {
          res.end(JSON.stringify({ snapshotSequence: 10, projection: projectionBody }));
          return;
        }
        res.statusCode = 404;
        res.end("{}");
      },
      (tag, payload) => {
        if (tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand) {
          dispatched.push(payload);
          if (payload.type === "thread.stop") return stopFailure;
          return { sequence: dispatched.length };
        }
        return {};
      },
    );

    const { db, gateway, shell } = createGatewayFixture(baseUrl);
    try {
      // 1. Safe fallback: 1 live run + 1 queued Echo run, no subagents/bg/non-Echo queue.
      // MUST cancel queued Echo run BEFORE calling run.interrupt.
      projectionBody = {
        thread: { id: "thr_q", projectId: "proj_q", deletedAt: null },
        runs: [
          {
            id: "run_live",
            threadId: "thr_q",
            ordinal: 1,
            status: "running",
            userMessageId: "msg_echo:1",
          },
          {
            id: "run_echo_q",
            threadId: "thr_q",
            ordinal: 2,
            status: "queued",
            userMessageId: "msg_echo:2",
          },
        ],
        messages: [
          { id: "msg_echo:1", threadId: "thr_q", role: "user", creationSource: "server" },
          { id: "msg_echo:2", threadId: "thr_q", role: "user", creationSource: "server" },
        ],
        subagents: [],
        providerThreads: [],
        turnItems: [],
      };
      await gateway.stopManagedThread(shell, "cmd_old_1", () => {});
      expect(dispatched).toEqual([
        { type: "thread.stop", commandId: "cmd_old_1", threadId: "thr_q" },
        {
          type: "queued-run.cancel",
          commandId: "cmd_old_1:cancel:run_echo_q",
          threadId: "thr_q",
          runId: "run_echo_q",
        },
        {
          type: "run.interrupt",
          commandId: "cmd_old_1:interrupt:run_live",
          threadId: "thr_q",
          runId: "run_live",
        },
      ]);

      // 2. Unheld non-Echo queued run remains -> do NOT call unguarded run.interrupt and do NOT overclaim.
      dispatched.length = 0;
      projectionBody = {
        thread: { id: "thr_q", projectId: "proj_q", deletedAt: null },
        runs: [
          {
            id: "run_live",
            threadId: "thr_q",
            ordinal: 1,
            status: "running",
            userMessageId: "msg_echo:1",
          },
          {
            id: "run_echo_q",
            threadId: "thr_q",
            ordinal: 2,
            status: "queued",
            userMessageId: "msg_echo:2",
          },
          {
            id: "run_manual_q",
            threadId: "thr_q",
            ordinal: 3,
            status: "queued",
            userMessageId: "manual-uuid",
          },
        ],
        messages: [
          { id: "msg_echo:1", threadId: "thr_q", role: "user", creationSource: "server" },
          { id: "msg_echo:2", threadId: "thr_q", role: "user", creationSource: "server" },
          { id: "manual-uuid", threadId: "thr_q", role: "user", creationSource: "web" },
        ],
      };
      await expect(gateway.stopManagedThread(shell, "cmd_old_2", () => {})).rejects.toThrow(
        /cannot hold remaining queued runs/u,
      );
      expect(dispatched.map((d) => d.type)).toEqual(["thread.stop", "queued-run.cancel"]);

      // 3. Running subagent / background task -> interrupts live run, then throws instead of overclaiming.
      dispatched.length = 0;
      projectionBody = {
        thread: { id: "thr_q", projectId: "proj_q", deletedAt: null },
        runs: [
          {
            id: "run_live",
            threadId: "thr_q",
            ordinal: 1,
            status: "running",
            userMessageId: "msg_echo:1",
          },
        ],
        messages: [{ id: "msg_echo:1", threadId: "thr_q", role: "user", creationSource: "server" }],
        subagents: [{ id: "sub_1", status: "running" }],
      };
      await expect(gateway.stopManagedThread(shell, "cmd_old_3", () => {})).rejects.toThrow(
        /background work or subagents/u,
      );
      expect(dispatched.map((d) => d.type)).toEqual(["thread.stop", "run.interrupt"]);

      // 4. Auth/runtime error on thread.stop -> MUST NOT fall back!
      dispatched.length = 0;
      stopFailure = new RpcFailure({
        _tag: "EnvironmentAuthorizationError",
        message: "Missing scope orchestration:operate",
      });
      await expect(gateway.stopManagedThread(shell, "cmd_auth_err", () => {})).rejects.toThrow(
        /Missing scope/u,
      );
      expect(dispatched.map((d) => d.type)).toEqual(["thread.stop"]);
    } finally {
      db.close();
    }
  });

  it("accounts for queueHeld in send_message hasActiveRun on remote workers", async () => {
    const dispatched: Array<Record<string, unknown>> = [];
    let runs: Array<Record<string, unknown>> = [];
    const { baseUrl } = await startMockT3Server(
      (req, res) => {
        res.setHeader("content-type", "application/json");
        if (req.url === "/api/auth/websocket-ticket") {
          res.end(JSON.stringify({ ticket: "ws_tok" }));
          return;
        }
        if (req.url === "/api/orchestration/threads/thr_q/bounded") {
          res.end(
            JSON.stringify({
              snapshotSequence: 12,
              projection: {
                thread: { id: "thr_q", projectId: "proj_q", deletedAt: null, archivedAt: null },
                runs,
              },
            }),
          );
          return;
        }
        res.statusCode = 404;
        res.end("{}");
      },
      (tag, payload) => {
        if (tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand) {
          dispatched.push(payload);
          return { sequence: dispatched.length };
        }
        return {};
      },
    );

    const { db, gateway, workerEnvId, threadId } = createGatewayFixture(baseUrl);
    try {
      // Held queued run only -> hasActiveRun is false -> start_immediately (no explicitQueue).
      runs = [
        { id: "run_prev", ordinal: 1, status: "interrupted" },
        { id: "run_held", ordinal: 2, status: "queued", queueHeld: true },
      ];
      await gateway.executeEffect(
        {
          kind: "send_message",
          environmentId: workerEnvId,
          threadId,
          message: "Resume work",
          workerReport: WORKER_REPORT_SCHEMA_TAG,
        },
        "echo:held-send",
      );
      expect(dispatched.at(-1)).toMatchObject({
        type: "message.dispatch",
        dispatchMode: { type: "start_immediately" },
        outputSchema: WORKER_REPORT_JSON_SCHEMA,
      });
      expect(dispatched.at(-1)?.explicitQueue).toBeUndefined();

      // Unheld queued run -> hasActiveRun is true -> queue_after_active + explicitQueue: true.
      runs = [{ id: "run_unheld", ordinal: 3, status: "queued", queueHeld: false }];
      await gateway.executeEffect(
        {
          kind: "send_message",
          environmentId: workerEnvId,
          threadId,
          message: "Wait behind unheld queue",
          workerReport: WORKER_REPORT_SCHEMA_TAG,
        },
        "echo:unheld-send",
      );
      expect(dispatched.at(-1)).toMatchObject({
        type: "message.dispatch",
        dispatchMode: { type: "queue_after_active" },
        explicitQueue: true,
        outputSchema: WORKER_REPORT_JSON_SCHEMA,
      });
    } finally {
      db.close();
    }
  });
});
