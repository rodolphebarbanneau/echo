// oxlint-disable effecttsgo/node-builtin-import -- Test restarts use an isolated SQLite file.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";
import type {
  EnvironmentId,
  FleetEvent,
  ProjectId,
  RunId,
  SpaceId,
  ThreadId,
} from "@echo/contracts";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import { ActionFactory } from "../engine/ActionFactory.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { FleetMirror } from "./FleetMirror.ts";
import { workerRunSelection, captureWorkerRuns, nativeThreadShell } from "./nativeProjection.ts";
import type { T3Gateway, GatewayRunQuery } from "./T3Gateway.ts";

const environmentId = "linked" as EnvironmentId;
const threadId = "same" as ThreadId;
const projectId = "project" as ProjectId;
const identity = { environmentId, threadId, projectId };
const runId = (ordinal: number) => String(ordinal) as RunId;

function fixture(path = ":memory:") {
  let db = new OrchestrationDatabase(path);
  let store = new OrchestrationStore(db, new ChangeFeed());
  const space = store.createSpace({ actor: "test", name: "One", color: "#123" });
  const machine = (id: EnvironmentId) => {
    store.fleet.saveEnvironment("test", {
      environmentId: id,
      role: "worker",
      name: "Build Mac",
      status: "connected",
      endpointUrl: "http://localhost",
      sessionSecretRef: "test",
      scopes: ["orchestration:read", "orchestration:operate"],
      t3Version: null,
      capabilities: [],
      versionWarning: null,
      lastSeenAt: null,
    });
    store.addSpaceProject("test", space.id, id, projectId);
  };
  machine(environmentId);
  const manage = (spaceId: SpaceId = space.id, id = environmentId, adoption?: RunId) =>
    store.upsertManagedThread(
      "test",
      {
        environmentId: id,
        threadId,
        spaceId,
        managed: true,
        launchedByEcho: adoption === undefined,
        purpose: "work",
        autoFollowUps: 0,
        reviewRound: 0,
      },
      adoption,
    );
  const native: Record<string, unknown> = {
    title: "Native",
    status: "completed",
    latestRunId: runId(1),
    pendingRuntimeRequest: null,
    updatedAt: "2026-01-01T00:00:00Z",
  };
  let history: Record<string, unknown> = {};
  const answers = new Map<number, string>();
  const output = new Map<number, unknown>();
  const missing = new Set<number>();
  const events: FleetEvent[] = [];
  const readWorkerRuns = vi.fn(async (id: EnvironmentId, query: GatewayRunQuery) => {
    const runs = Array.from({ length: Number(native.latestRunId) }, (_, i) => i + 1)
      .filter((n) => !missing.has(n))
      .map((n) => ({
        id: runId(n),
        ordinal: n,
        status: "completed",
        completedAt: "2026-01-01T00:00:00Z",
        ...(output.has(n) ? { output: { value: output.get(n) } } : {}),
      }));
    const turnItems = runs.flatMap(({ ordinal, id: runId }) =>
      answers.has(ordinal)
        ? [
            {
              type: "assistant_message",
              runId,
              text: answers.get(ordinal)!.replace("{env}", id),
            },
          ]
        : [],
    );
    const projection = { thread: { id: threadId }, runs, turnItems };
    return captureWorkerRuns(query, workerRunSelection(query, projection).runs, projection);
  });
  const gateway = {
    pollShellDelta: async (id: EnvironmentId) => ({
      environmentId: id,
      cursor: 1,
      threads: [
        await nativeThreadShell({ ...identity, environmentId: id }, native, async () => history),
      ],
    }),
    readWorkerRuns,
  } as unknown as T3Gateway;
  const connect = () => {
    const mirror = new FleetMirror(store, gateway);
    const factory = new ActionFactory(store);
    mirror.onEvent((event) => {
      events.push(event);
      factory.handleFleetEvent(event);
      store.markFleetEventProcessed(event.id);
    });
    return mirror;
  };
  let mirror = connect();
  return {
    get db() {
      return db.db;
    },
    get store() {
      return store;
    },
    space,
    machine,
    manage,
    native,
    events,
    answers,
    output,
    missing,
    readWorkerRuns,
    history(value: Record<string, unknown>) {
      history = value;
    },
    poll: (id = environmentId) => mirror.pollEnvironment(id),
    restart() {
      mirror.stop();
      db.close();
      db = new OrchestrationDatabase(path);
      store = new OrchestrationStore(db, new ChangeFeed());
      mirror = connect();
    },
    close() {
      mirror.stop();
      db.close();
    },
  };
}

describe("Durable native worker source capture", () => {
  it("makes a public request private in place and keeps it native after restart", async () => {
    const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-private-"));
    const h = fixture(NodePath.join(directory, "store.sqlite"));
    try {
      h.manage();
      h.native.status = "waiting";
      const request = { id: "request", kind: "command", status: "pending" };
      h.native.pendingRuntimeRequest = request;
      const project = (prompt: string) =>
        h.history({
          runtimeRequests: [request],
          turnItems: [
            {
              type: "approval_request",
              requestId: request.id,
              runId: runId(1),
              command: "pnpm test",
              prompt,
            },
          ],
        });
      project("Run the tests?");
      await h.poll();
      const [original] = h.store.actions.listActions({ status: "open" });
      expect(original?.effect).toMatchObject({ decision: "approve" });
      project("What is your OTP?");
      await h.poll();
      const expected = {
        id: original!.id,
        steps: [{ kind: "native" }],
        options: [],
        evidence: [],
        effect: null,
        ask: "Continue in the worker thread",
      };
      expect(h.store.actions.listActions({ status: "open" })).toMatchObject([expected]);
      expect(JSON.stringify(h.events)).not.toContain("OTP");
      expect(h.events.at(-1)?.payload).toMatchObject({
        userOnly: true,
        command: null,
        options: [],
        detail: "",
      });
      h.restart();
      project("Run the tests?");
      await h.poll();
      expect(h.store.actions.listActions({ status: "open" })).toMatchObject([expected]);
      expect(h.events).toHaveLength(2);
    } finally {
      h.close();
      NodeFS.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("retries unchanged cursors after restart and repairs an earlier result while later runs advance", async () => {
    const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-capture-"));
    const h = fixture(NodePath.join(directory, "store.sqlite"));
    try {
      h.manage();
      h.output.set(1, { version: 1, summary: "Provisional" });
      await h.poll();
      expect(h.events[0]?.payload).toMatchObject({
        captureState: "missing",
        sourceRevision: 1,
        nativeOutput: { version: 1 },
      });
      h.restart();
      await h.poll();
      expect(h.events).toHaveLength(1);
      expect(h.readWorkerRuns).toHaveBeenCalledTimes(2);
      h.native.latestRunId = runId(3);
      h.answers.set(1, "Which duration?");
      h.answers.set(2, "Two");
      h.answers.set(3, "Three");
      await h.poll();
      expect(h.events.map((e) => e.payload.latestReply)).toEqual([
        "",
        "Two",
        "Three",
        "Which duration?",
      ]);
      expect(h.events.at(-1)?.payload).toMatchObject({
        sourceRevision: 2,
        nativeStatus: "completed",
        captureState: "complete",
      });
      expect(h.store.latestCapturedRun(environmentId, threadId)?.ordinal).toBe(3);
      h.restart();
      await h.poll();
      expect(h.events).toHaveLength(4);
      expect(h.db.prepare("SELECT count(*) AS n FROM worker_capture").get()?.n).toBe(3);
      h.answers.set(3, "Three revised");
      h.native.updatedAt = "2026-01-02T00:00:00Z";
      await h.poll();
      await h.poll();
      expect(h.events).toHaveLength(5);
      expect(h.events.at(-1)?.payload).toMatchObject({
        latestReply: "Three revised",
        sourceRevision: 2,
      });
    } finally {
      h.close();
      NodeFS.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("drains more than ten pre-registration runs and retains missing ordinals until filled", async () => {
    const h = fixture();
    try {
      for (let i = 1; i <= 27; i++) {
        h.native.latestRunId = runId(i);
        h.answers.set(i, "Answer " + i);
        await h.poll();
      }
      h.manage();
      expect(h.store.threadSettlements(environmentId, threadId)).toHaveLength(27);
      h.missing.add(4);
      h.missing.add(5);
      await h.poll();
      expect(h.store.latestCapturedRun(environmentId, threadId)?.ordinal).toBe(22);
      expect(
        h.db.prepare("SELECT first_ordinal,last_ordinal FROM worker_capture_gap").all(),
      ).toMatchObject([{ first_ordinal: 4, last_ordinal: 5 }]);
      expect(
        h.store.workerCapture.diagnostics(environmentId, threadId, h.space.id, projectId),
      ).toMatchObject({ captureHealth: { gaps: 1, quarantined: false } });
      await h.poll();
      expect(h.store.latestCapturedRun(environmentId, threadId)?.ordinal).toBe(27);
      h.missing.clear();
      await h.poll();
      expect(h.db.prepare("SELECT * FROM worker_capture_gap").all()).toHaveLength(0);
      expect(
        h.store.workerCapture.diagnostics(environmentId, threadId, h.space.id, projectId),
      ).toEqual({});
      expect(h.store.threadSettlements(environmentId, threadId)).toHaveLength(27);
      expect(
        h.db
          .prepare("SELECT count(*) AS n FROM worker_capture WHERE capture_state='complete'")
          .get()?.n,
      ).toBe(27);
    } finally {
      h.close();
    }
  });

  it("adopts only the requested current run and rejects A to B to A replay across machines", async () => {
    const h = fixture();
    try {
      const other = "other" as EnvironmentId;
      h.machine(other);
      h.native.latestRunId = runId(22);
      h.answers.set(20, "personal history");
      for (let n = 21; n <= 23; n++) h.answers.set(n, "{env} " + n);
      h.manage(h.space.id, environmentId, runId(21));
      h.manage(h.space.id, other, runId(22));
      await Promise.all([h.poll(), h.poll(other)]);
      expect(h.events.map((e) => e.payload.latestReply).sort()).toEqual([
        "linked 21",
        "linked 22",
        "other 22",
      ]);
      const stale = h.events.find((e) => e.environmentId === environmentId)!;
      const second = h.store.createSpace({ actor: "test", name: "Two", color: "#234" });
      h.store.addSpaceProject("test", second.id, environmentId, projectId);
      for (const spaceId of [second.id, h.space.id]) {
        const owner = h.store.getThreadAssignment(environmentId, threadId)!;
        h.store.assignThread("test", {
          environmentId,
          threadId,
          spaceId,
          mode: "move",
          boundaryRunId: runId(22),
          expectedRevision: owner.revision,
        });
        h.manage(spaceId, environmentId, runId(22));
        await h.poll();
        expect(h.store.isCurrentFleetEvent(stale)).toBe(false);
        const diagnostics = h.store.workerCapture.diagnostics(
          environmentId,
          threadId,
          spaceId,
          projectId,
        );
        expect(diagnostics).toMatchObject({ captureHealth: { quarantined: true, gaps: 0 } });
        expect(Object.keys(diagnostics.captureHealth!).sort()).toEqual([
          "gaps",
          "quarantined",
          "since",
        ]);
        expect(
          h.store.workerCapture.diagnostics(environmentId, threadId, owner.spaceId!, projectId),
        ).toEqual({});
        expect(h.store.threadSettlements(environmentId, threadId)).toHaveLength(0);
      }
      expect(h.store.threadSettlements(other, threadId)).toHaveLength(1);
      h.native.latestRunId = runId(23);
      await h.poll();
      expect(
        h.store.threadSettlements(environmentId, threadId).map((e) => e.payload.latestReply),
      ).toEqual(["linked 23"]);
    } finally {
      h.close();
    }
  });

  it("rolls back a batch if a durable event cannot be saved, then recovers once", async () => {
    const h = fixture();
    try {
      h.manage();
      h.native.latestRunId = runId(3);
      h.answers.set(1, "one");
      h.answers.set(3, "three");
      h.missing.add(2);
      h.db.exec(`CREATE TRIGGER inject_fault BEFORE INSERT ON fleet_event WHEN NEW.run_id='3'
        BEGIN SELECT RAISE(ABORT,'test fault'); END`);
      await h.poll();
      expect(h.store.latestCapturedRun(environmentId, threadId)).toBeNull();
      expect(h.db.prepare("SELECT * FROM worker_capture_gap").all()).toHaveLength(0);
      expect(h.db.prepare("SELECT * FROM fleet_event").all()).toHaveLength(0);
      expect(h.events).toHaveLength(0);
      h.db.exec("DROP TRIGGER inject_fault");
      await h.poll();
      expect(h.events.map((e) => e.runId)).toEqual(["1", "3"]);
    } finally {
      h.close();
    }
  });

  it("records an unavailable source without advancing the cursor, then revises it when native history returns", async () => {
    const h = fixture();
    try {
      h.manage();
      h.missing.add(1);
      await h.poll();
      await h.poll();
      await h.poll();
      expect(h.readWorkerRuns.mock.calls[2]?.[1].fullHistory).toBe(true);
      expect(h.events.map((e) => e.payload.captureState)).toEqual(["unavailable"]);
      expect(h.store.latestCapturedRun(environmentId, threadId)).toBeNull();
      h.missing.clear();
      h.answers.set(1, "Late");
      h.native.updatedAt = "2026-02-01T00:00:00Z";
      await h.poll();
      expect(h.events.at(-1)?.payload).toMatchObject({
        captureState: "complete",
        sourceRevision: 2,
        latestReply: "Late",
      });
      expect(h.store.isCurrentFleetEvent(h.events[0]!)).toBe(false);
    } finally {
      h.close();
    }
  });

  it("blocks reads on a disconnected machine, after archive and after project access is lost", async () => {
    const h = fixture();
    try {
      h.manage();
      h.answers.set(1, "Restricted");
      await h.poll();
      const owner = h.store.getThreadAssignment(environmentId, threadId)!;
      const allowed = () =>
        h.store.canAccessWorkerResult(
          environmentId,
          threadId,
          h.space.id,
          owner.revision,
          runId(1),
        );
      expect(allowed()).toBe(true);
      const env = h.store.fleet.getEnvironment(environmentId)!;
      h.store.fleet.saveEnvironment("test", { ...env, status: "auth_failed" });
      expect(allowed()).toBe(false);
      h.store.fleet.saveEnvironment("test", env);
      h.store.workerCapture.archive(environmentId, threadId, true);
      expect(allowed()).toBe(false);
      h.store.workerCapture.archive(environmentId, threadId, false);
      expect(allowed()).toBe(true);
      h.store.removeSpaceProject("test", h.space.id, environmentId, projectId);
      expect(allowed()).toBe(false);
      expect(h.store.threadSettlements(environmentId, threadId)).toHaveLength(0);
    } finally {
      h.close();
    }
  });

  it("surfaces an unexplained wait after bounded hydration and retires it when native work resumes", async () => {
    const h = fixture();
    try {
      h.manage();
      h.native.status = "waiting";
      await h.poll();
      await h.poll();
      expect(h.store.actions.listActions({ status: "open" })).toHaveLength(0);
      await h.poll();
      expect(h.store.actions.listActions({ status: "open" })).toMatchObject([
        { ask: "Check the waiting worker in T3", effect: null },
      ]);
      h.native.status = "running";
      await h.poll();
      expect(h.store.actions.listActions({ status: "open" })).toHaveLength(0);
    } finally {
      h.close();
    }
  });

  it("hydrates a read-only request in place, closes it externally and distinguishes recurring sign-in waits", async () => {
    const h = fixture();
    try {
      h.manage();
      h.native.status = "waiting";
      h.native.pendingRuntimeRequest = { id: "req", kind: "command" };
      await h.poll();
      const loading = h.store.actions.listActions({ status: "open" })[0]!;
      expect(loading).toMatchObject({ ask: "Loading worker request", effect: null, options: [] });
      h.history({
        runtimeRequests: [{ id: "req", kind: "command", status: "pending" }],
        turnItems: [
          { type: "approval_request", runId: runId(1), requestId: "req", command: "pnpm test" },
        ],
      });
      await h.poll();
      expect(h.store.actions.listActions({ status: "open" })).toMatchObject([
        { id: loading.id, effect: { decision: "approve" } },
      ]);
      h.native.pendingRuntimeRequest = null;
      for (const time of ["2026-01-01", "2026-01-02"]) {
        h.native.pendingBackgroundTasks = [
          {
            kind: "command",
            taskId: "sign-in",
            needsUserAction: true,
            needsUserActionAt: time,
            description: "Sign in at https://private.test/?token=secret",
            awaited: true,
          },
        ];
        await h.poll();
        const active = h.store.actions.listActions({ status: "open" });
        expect(active).toHaveLength(1);
        expect(active[0]).toMatchObject({
          ask: "Complete a background step in T3",
          sourceRef: "background:sign-in:" + time,
          effect: null,
          summary: expect.stringContaining("Build Mac"),
        });
        expect(JSON.stringify(active)).not.toContain("private.test");
      }
      expect(h.store.actions.listActions({ status: "resolved" })).toHaveLength(2);
      h.native.pendingBackgroundTasks = [{ kind: "command", taskId: "dev-server" }];
      h.native.status = "completed";
      h.answers.set(1, "Done");
      await h.poll();
      expect(h.store.actions.listActions({ status: "open" })).toHaveLength(0);
      expect(h.events.at(-1)?.payload.latestReply).toBe("Done");
    } finally {
      h.close();
    }
  });

  it("holds awaited work, preserves explicit stop and suppresses success when a final reply races it", async () => {
    const h = fixture();
    try {
      h.manage();
      h.answers.set(1, "partial");
      h.native.pendingBackgroundTasks = [{ kind: "command", taskId: "build", awaited: true }];
      await h.poll();
      expect(h.events).toHaveLength(0);
      h.store.recordWorkerStop(environmentId, threadId, runId(1), "user");
      h.native.pendingBackgroundTasks = [];
      await h.poll();
      expect(h.events[0]?.payload).toMatchObject({
        status: "cancelled",
        nativeStatus: "completed",
        stopActor: "user",
        latestReply: "partial",
        resultDigest: null,
      });
    } finally {
      h.close();
    }
  });
});
