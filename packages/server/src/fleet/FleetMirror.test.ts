import { describe, expect, it, vi } from "vite-plus/test";
import { scopedThreadIdentityKey } from "@echo/contracts";
import type { EnvironmentId, FleetEnvironment, ProjectId, RunId, ThreadId } from "@echo/contracts";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import { ActionFactory } from "../engine/ActionFactory.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { FleetMirror } from "./FleetMirror.ts";
import type { GatewayShellDelta, T3Gateway } from "./T3Gateway.ts";

function fixture() {
  const db = new OrchestrationDatabase(":memory:");
  const store = new OrchestrationStore(db, new ChangeFeed());
  const environment: FleetEnvironment = {
    environmentId: "worker" as EnvironmentId,
    role: "worker",
    name: "Worker",
    status: "retrying",
    endpointUrl: "http://127.0.0.1:3773",
    sessionSecretRef: "test",
    scopes: ["orchestration:read", "orchestration:operate"],
    t3Version: null,
    capabilities: [],
    versionWarning: null,
    lastSeenAt: null,
  };
  store.fleet.saveEnvironment("test", environment);
  const pollShellDelta = vi.fn<T3Gateway["pollShellDelta"]>();
  const mirror = new FleetMirror(store, { pollShellDelta } as unknown as T3Gateway);
  return { db, store, environment, pollShellDelta, mirror };
}

describe("FleetMirror polling", () => {
  it("syncs fresh heartbeats without growing the activity ledger or hiding status changes", async () => {
    vi.useFakeTimers();
    const { db, store, environment, pollShellDelta, mirror } = fixture();
    const { environmentId } = environment;
    pollShellDelta.mockResolvedValue({ environmentId, cursor: 1, threads: [] });
    const activity = () =>
      db.db.prepare("SELECT id FROM activity WHERE verb='environment.saved' ORDER BY rowid").all();
    try {
      await mirror.pollEnvironment(environmentId);
      const connected = store.fleet.getEnvironment(environmentId)!;
      expect(connected.status).toBe("connected");
      const history = activity();
      const start = db.getRevision();
      for (let tick = 0; tick < 24; tick++) {
        vi.advanceTimersByTime(25_000);
        await mirror.pollEnvironment(environmentId);
      }
      const refreshed = store.fleet.getEnvironment(environmentId)!;
      expect(refreshed.lastSeenAt).not.toBe(connected.lastSeenAt);
      expect(activity()).toEqual(history);
      const changes = store.feed.getDeltasSince(start)!;
      expect(changes).toHaveLength(24);
      expect(changes.at(-1)).toEqual({
        revision: start + 24,
        changes: [{ kind: "environment", value: refreshed }],
      });
      const revision = db.getRevision();
      expect(() =>
        store.atomic(() => {
          store.fleet.recordHeartbeat(environmentId, connected.lastSeenAt!);
          throw new Error("rollback");
        }),
      ).toThrow("rollback");
      expect(db.getRevision()).toBe(revision);
      expect(store.feed.getDeltasSince(revision)).toEqual([]);
      expect(store.fleet.getEnvironment(environmentId)).toEqual(refreshed);
      pollShellDelta.mockRejectedValueOnce(new Error("offline"));
      await mirror.pollEnvironment(environmentId);
      expect(activity()).toHaveLength(history.length + 1);
      expect(store.fleet.getEnvironment(environmentId)?.status).toBe("retrying");
    } finally {
      vi.useRealTimers();
      db.close();
    }
  });

  it("reconciles multiple requests after restart without closing on a partial read", async () => {
    const { db, store, environment, pollShellDelta, mirror } = fixture();
    const { environmentId } = environment;
    const threadId = "native" as ThreadId;
    const projectId = "project" as ProjectId;
    const respond = (ids: string[], complete: boolean) =>
      pollShellDelta.mockResolvedValueOnce({
        environmentId,
        cursor: 1,
        threads: [
          {
            environmentId,
            threadId,
            projectId,
            title: "Native",
            status: "waiting",
            latestRunId: null,
            branch: null,
            updatedAt: "2026-01-01T00:00:00.000Z",
            pendingRequestsComplete: complete,
            pendingRequests: ids.map((requestId) => ({
              requestId,
              kind: "input",
              source: "t3_request",
              title: "Continue?",
              detail: "",
            })),
          },
        ],
      });
    try {
      const space = store.createSpace({ actor: "test", name: "One", color: "#123" });
      store.addSpaceProject("test", space.id, environmentId, projectId);
      const factory = new ActionFactory(store);
      const connect = (listener: FleetMirror) =>
        listener.onEvent((event) => {
          factory.handleFleetEvent(event);
          store.markFleetEventProcessed(event.id);
        });
      connect(mirror);
      respond(["a", "b"], true);
      await mirror.pollEnvironment(environmentId);
      expect(store.actions.listActions({ status: "open" })).toHaveLength(2);
      const resumed = new FleetMirror(store, { pollShellDelta } as unknown as T3Gateway);
      connect(resumed);
      respond(["b"], false);
      await resumed.pollEnvironment(environmentId);
      expect(store.actions.listActions({ status: "open" })).toHaveLength(2);
      respond(["b"], true);
      await resumed.pollEnvironment(environmentId);
      expect(store.actions.listActions({ status: "open" })).toMatchObject([{ sourceRef: "b" }]);
      expect(store.actions.listActions({ status: "resolved" })).toMatchObject([
        { sourceRef: "a", resolvedBy: "external" },
      ]);
    } finally {
      db.close();
    }
  });

  it("retries missing output, captures intermediate runs, and replays unprocessed events on restart", async () => {
    const { db, store, environment, pollShellDelta } = fixture();
    const { environmentId } = environment;
    const threadId = "work" as ThreadId;
    const latestRunId = "c" as RunId;
    const projectId = "repo" as ProjectId;
    try {
      const space = store.createSpace({ actor: "test", name: "One", color: "#123" });
      store.addSpaceProject("test", space.id, environmentId, projectId);
      store.upsertManagedThread("user", {
        environmentId,
        threadId,
        spaceId: space.id,
        launchedByEcho: true,
        managed: true,
        purpose: "work",
        autoFollowUps: 0,
        reviewRound: 0,
      });
      pollShellDelta.mockResolvedValue({
        environmentId,
        cursor: 3,
        threads: [
          {
            environmentId,
            threadId,
            projectId,
            title: "Native",
            status: "completed",
            latestRunId,
            branch: null,
            updatedAt: "2026-01-01T00:00:00.000Z",
            pendingRequests: [],
          },
        ],
      });
      const readWorkerRuns = vi
        .fn<NonNullable<T3Gateway["readWorkerRuns"]>>()
        .mockRejectedValueOnce(new Error("network"))
        .mockResolvedValueOnce(
          ["a", "b", "c"].map((id, i) => ({
            runId: id as RunId,
            ordinal: i + 1,
            status: "completed",
            latestReply: id,
            replyTruncated: false,
            resultDigest: id,
            completedAt: null,
          })),
        );
      const gateway = { pollShellDelta, readWorkerRuns } as unknown as T3Gateway;
      const mirror = new FleetMirror(store, gateway);
      await mirror.pollEnvironment(environmentId);
      expect(store.latestCapturedRun(environmentId, threadId)).toBeNull();
      await mirror.pollEnvironment(environmentId);
      expect(store.latestCapturedRun(environmentId, threadId)).toMatchObject({
        runId: "c",
        ordinal: 3,
      });
      const resumed = new FleetMirror(store, gateway);
      const reports: unknown[] = [];
      resumed.onEvent((event) => {
        reports.push(event.payload.latestReply);
        store.markFleetEventProcessed(event.id);
      });
      await resumed.pollEnvironment(environmentId);
      await resumed.pollEnvironment(environmentId);
      expect(reports).toEqual(["a", "b", "c"]);
      expect(readWorkerRuns).toHaveBeenCalledTimes(2);
      expect(store.listUnprocessedFleetEvents(environmentId, threadId)).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it("routes first observations before native requests and never infers from missing rows", async () => {
    const { db, store, environment, pollShellDelta, mirror } = fixture();
    const { environmentId } = environment;
    const projectId = "shared" as ProjectId;
    const threadId = "native" as ThreadId;
    const older = "older" as ThreadId;
    try {
      const space = store.createSpace({ actor: "test", name: "One", color: "#123" });
      store.addSpaceProject("test", space.id, environmentId, projectId);
      const factory = new ActionFactory(store);
      mirror.onEvent((event) => {
        factory.handleFleetEvent(event);
      });
      pollShellDelta.mockResolvedValueOnce({
        environmentId,
        cursor: 1,
        threads: [
          {
            environmentId,
            threadId,
            projectId,
            title: "Native",
            status: "waiting",
            latestRunId: null,
            branch: null,
            updatedAt: "2026-01-01T00:00:00.000Z",
            pendingRequests: [
              {
                requestId: "input",
                kind: "input",
                source: "t3_request",
                title: "Continue?",
                detail: "",
              },
            ],
          },
        ],
        archivedThreads: [{ environmentId, projectId, threadId: older }],
        deletions: { projectIds: [], threadIds: [older] },
      });
      await mirror.pollEnvironment(environmentId);
      expect(store.getSnapshot().actions).toMatchObject([{ spaceId: space.id, threadId }]);
      expect(store.resolveThreadSpace(environmentId, older)).toBe(space.id);
      expect(store.getManagedThread(environmentId, threadId)).toBeNull();
      store.removeSpaceProject("test", space.id, environmentId, projectId);
      const sibling = store.createSpace({ actor: "test", name: "Two", color: "#234" });
      store.addSpaceProject("test", sibling.id, environmentId, projectId);
      mirror.forgetEnvironment(environmentId);
      pollShellDelta.mockResolvedValueOnce({ environmentId, cursor: 2, threads: [] });
      await mirror.pollEnvironment(environmentId);
      expect(store.resolveThreadSpace(environmentId, threadId)).toBe(space.id);
      expect(store.resolveThreadSpace(environmentId, older)).toBe(space.id);
      expect(store.getSnapshot().threadAssignments).toHaveLength(2);
    } finally {
      db.close();
    }
  });

  it("shares pending polls per worker and ignores results after removal", async () => {
    const { db, store, environment, pollShellDelta, mirror } = fixture();
    try {
      const { environmentId } = environment;
      const delta: GatewayShellDelta = { environmentId, cursor: 1, threads: [] };
      pollShellDelta.mockResolvedValue(delta);
      const first = mirror.pollEnvironment(environmentId);
      const second = mirror.pollEnvironment(environmentId);
      expect(pollShellDelta).toHaveBeenCalledOnce();
      store.fleet.saveEnvironment("user", { ...environment, status: "removed" });
      await Promise.all([first, second]);
      expect(store.fleet.getEnvironment(environmentId)?.status).toBe("removed");

      store.fleet.saveEnvironment("user", environment);
      pollShellDelta.mockRejectedValueOnce(new Error("401"));
      const failed = mirror.pollEnvironment(environmentId);
      store.fleet.saveEnvironment("user", { ...environment, status: "removed" });
      await failed;
      expect(store.fleet.getEnvironment(environmentId)?.status).toBe("removed");
    } finally {
      db.close();
    }
  });

  it("discards late results after the database closes", async () => {
    const { db, environment, pollShellDelta, mirror } = fixture();
    const { environmentId } = environment;
    pollShellDelta.mockResolvedValue({ environmentId, cursor: 1, threads: [] });
    const pending = mirror.pollEnvironment(environmentId);
    mirror.stop();
    db.close();
    await expect(pending).resolves.toEqual([]);
  });

  it("reconciles only confirmed native deletions and invalidates dependent proof in one revision", async () => {
    const { db, store, environment, pollShellDelta, mirror } = fixture();
    const { environmentId } = environment;
    const projectId = "shared" as ProjectId;
    const threadId = "done" as ThreadId;
    const sibling = "sibling" as EnvironmentId;
    try {
      const first = store.createSpace({ actor: "user", name: "One", color: "#123" });
      const second = store.createSpace({ actor: "user", name: "Two", color: "#234" });
      for (const id of [first.id, second.id]) {
        store.addSpaceProject("user", id, environmentId, projectId);
      }
      store.addSpaceProject("user", first.id, sibling, projectId);
      for (const machine of [environmentId, sibling]) {
        store.upsertManagedThread("user", {
          environmentId: machine,
          threadId,
          spaceId: first.id,
          launchedByEcho: true,
          managed: true,
          purpose: "work",
          autoFollowUps: 3,
          reviewRound: 0,
        });
      }
      const goal = store.goals.createGoal({ actor: "user", spaceId: first.id, title: "Verify" });
      const proof = store.goals.createCheck({
        actor: "user",
        goalId: goal.id,
        text: "Approved",
        decider: "human",
        verifierConfig: { kind: "none" },
      });
      const tests = store.goals.createCheck({
        actor: "user",
        goalId: goal.id,
        text: "Green",
        decider: "echo",
        verifierConfig: { kind: "file_exists", relativePath: "green", environmentId, projectId },
      });
      store.goals.updateCheck("user", "user", proof.id, { met: true, proofKind: "attestation" });
      store.goals.updateCheck("system", "verifier", tests.id, { met: true, proofKind: "verifier" });
      store.goals.upsertThreadLink({
        checkId: proof.id,
        actor: "user",
        environmentId,
        threadId,
        role: "proof",
        createdBy: "user",
        status: "linked",
      });
      const action = store.actions.upsertAction("user", {
        spaceId: first.id,
        checkId: null,
        environmentId,
        threadId,
        source: "t3_request",
        sourceRef: null,
        dedupeKey: "input",
        kind: "input",
        rank: 1,
        ask: "Proceed?",
        summary: "",
        options: [],
        steps: [],
        recommendation: null,
        evidence: [],
        effect: null,
        status: "snoozed",
        snoozedUntil: null,
        resolvedBy: null,
        resolution: null,
        undo: null,
        resolvedAt: null,
      });
      const empty = { environmentId, cursor: 9, threads: [] };
      pollShellDelta.mockRejectedValueOnce(new Error("offline"));
      await mirror.pollEnvironment(environmentId);
      pollShellDelta.mockResolvedValueOnce(empty);
      await mirror.pollEnvironment(environmentId);
      expect(pollShellDelta.mock.calls[0]?.[2]).toMatchObject({
        threadIds: [threadId],
        projectIds: [projectId],
      });
      expect(store.getManagedThread(environmentId, threadId)).not.toBeNull();
      expect(store.hasSpaceProject(first.id, environmentId, projectId)).toBe(true);
      expect(store.goals.getGoal(goal.id)?.status).toBe("achieved");
      expect(store.actions.getAction(action.id)?.status).toBe("snoozed");
      const revision = store.getSnapshot().revision;
      const deletions = { projectIds: [projectId], threadIds: [threadId] };
      pollShellDelta.mockResolvedValue({ ...empty, deletions });
      await mirror.pollEnvironment(environmentId);
      expect(store.getSnapshot().revision).toBe(revision + 1);
      expect(store.getManagedThread(environmentId, threadId)).toBeNull();
      expect(store.getThreadAssignment(environmentId, threadId)).toBeNull();
      expect(store.resolveThreadSpace(sibling, threadId)).toBe(first.id);
      expect(store.goals.listLinksForThread(environmentId, threadId)).toEqual([]);
      expect(store.getManagedThread(sibling, threadId)).not.toBeNull();
      expect(store.goals.getCheck(proof.id)).toMatchObject({ met: false, proofKind: null });
      expect(store.goals.getCheck(tests.id)).toMatchObject({
        met: false,
        decider: "human",
        verifierConfig: { kind: "none" },
        proofKind: null,
      });
      expect(store.goals.getGoal(goal.id)?.status).toBe("active");
      expect(store.actions.getAction(action.id)?.status).toBe("expired");
      expect(store.getSnapshot().members).toMatchObject([{ project: { environmentId: sibling } }]);
      const changes = store.feed.getDeltasSince(revision)?.[0]?.changes;
      expect(changes).toContainEqual({ kind: "managed_thread_deleted", environmentId, threadId });
      expect(changes).toContainEqual({
        kind: "thread_assignments_deleted",
        environmentId,
        threadIds: [threadId],
      });
      await mirror.pollEnvironment(environmentId);
      expect(store.getSnapshot().revision).toBe(revision + 1);
    } finally {
      db.close();
    }
  });

  it("drops deleted Master pointers without detaching unrelated worker threads", () => {
    const { db, store, environment } = fixture();
    try {
      const master = {
        ...environment,
        environmentId: "master" as EnvironmentId,
        role: "master",
      } as const;
      const space = store.createSpace({ actor: "user", name: "One", color: "#123" });
      const threadId = "same" as ThreadId;
      store.updateSpace("user", space.id, { orchestratorThreadId: threadId });
      store.setRootOrchestratorThreadId("user", threadId);
      const deleted = { projectIds: [], threadIds: [threadId] };
      store.reconcileNativeDeletions(environment, deleted);
      expect(store.getSpace(space.id)?.orchestratorThreadId).toBe(threadId);
      expect(store.getRootOrchestratorThreadId()).toBe(threadId);
      store.reconcileNativeDeletions(master, deleted);
      expect(store.getSpace(space.id)?.orchestratorThreadId).toBeNull();
      expect(store.getRootOrchestratorThreadId()).toBeNull();
    } finally {
      db.close();
    }
  });

  it("isolates a failing listener to its own event and redelivers without breaking the poll", async () => {
    vi.useFakeTimers();
    const { db, store, environment, pollShellDelta, mirror } = fixture();
    const { environmentId } = environment;
    const projectId = "project" as ProjectId;
    const waiting = (threadId: string) => ({
      environmentId,
      threadId: threadId as ThreadId,
      projectId,
      title: threadId,
      status: "waiting" as const,
      latestRunId: null,
      branch: null,
      updatedAt: "2026-01-01T00:00:00.000Z",
      pendingRequestsComplete: true,
      pendingRequests: [
        {
          requestId: "request-" + threadId,
          kind: "input" as const,
          source: "t3_request" as const,
          title: "Continue?",
          detail: "",
        },
      ],
    });
    // The whole delta is served once. A poll which did not advance would see it again.
    pollShellDelta.mockImplementation(async (_environment, cursor) => ({
      environmentId,
      cursor: 7,
      threads: cursor === 0 ? [waiting("broken"), waiting("first"), waiting("second")] : [],
    }));
    const activity = (verb: string) =>
      db.db.prepare("SELECT detail_json FROM activity WHERE verb=?").all(verb) as Array<{
        detail_json: string;
      }>;
    try {
      const space = store.createSpace({ actor: "test", name: "One", color: "#123" });
      store.addSpaceProject("test", space.id, environmentId, projectId);
      let failures = 2;
      const fragile: string[] = [];
      const steady: string[] = [];
      // An error text that looks like a rejected credential must not end the session.
      mirror.onEvent((event) => {
        if (event.threadId === "broken" && failures-- > 0)
          throw new Error("403 while saving token=abc");
        fragile.push(event.threadId!);
      });
      mirror.onEvent((event) => {
        steady.push(event.threadId!);
      });

      const events = await mirror.pollEnvironment(environmentId);
      expect(events.map((event) => event.threadId)).toEqual(["broken", "first", "second"]);
      // The unrelated threads, and the other listener, are served in the same poll.
      expect(fragile).toEqual(["first", "second"]);
      expect(steady).toEqual(["broken", "first", "second"]);
      expect(mirror.getThreadShell(environmentId, "broken" as ThreadId)?.status).toBe("waiting");
      expect(store.fleet.getEnvironment(environmentId)?.status).toBe("connected");
      expect(activity("fleet_event.listener_failed")).toHaveLength(1);
      expect(activity("fleet_event.listener_failed")[0]!.detail_json).not.toContain("abc");

      // The cursor advanced, so nothing is observed twice. Too early for a retry.
      await mirror.pollEnvironment(environmentId);
      expect(pollShellDelta.mock.calls.at(-1)?.[1]).toBe(7);
      expect(fragile).toEqual(["first", "second"]);

      // The stored event is offered again, to the listener that failed and no one else.
      vi.advanceTimersByTime(2_500);
      await mirror.pollEnvironment(environmentId);
      expect(fragile).toEqual(["first", "second"]);
      vi.advanceTimersByTime(5_000);
      await mirror.pollEnvironment(environmentId);
      expect(fragile).toEqual(["first", "second", "broken"]);
      expect(steady).toEqual(["broken", "first", "second"]);
      vi.advanceTimersByTime(120_000);
      await mirror.pollEnvironment(environmentId);
      expect(fragile).toHaveLength(3);
      expect(activity("fleet_event.listener_failed")).toHaveLength(1);
      expect(activity("fleet_event.listener_abandoned")).toHaveLength(0);
      expect(store.fleet.getEnvironment(environmentId)?.status).toBe("connected");
    } finally {
      vi.useRealTimers();
      db.close();
    }
  });

  it("paces a failing listener, probes after cooldown and replays unfinished events on restart", async () => {
    vi.useFakeTimers();
    const { db, store, environment, pollShellDelta, mirror } = fixture();
    const { environmentId } = environment;
    const threadId = "stuck" as ThreadId;
    const delta: GatewayShellDelta = {
      environmentId,
      cursor: 3,
      threads: [
        {
          environmentId,
          threadId,
          projectId: "project" as ProjectId,
          title: "Stuck",
          status: "waiting",
          latestRunId: null,
          branch: null,
          updatedAt: "2026-01-01T00:00:00.000Z",
          pendingRequestsComplete: true,
          pendingRequests: [
            { requestId: "ask", kind: "input", source: "t3_request", title: "Go?", detail: "" },
          ],
        },
      ],
    };
    pollShellDelta.mockImplementation(async (_environment, cursor) =>
      cursor === 0 ? delta : { environmentId, cursor: 3, threads: [] },
    );
    try {
      const listener = vi.fn(() => {
        throw new Error("Listener defect");
      });
      mirror.onEvent(listener);
      for (let poll = 0; poll < 12; poll++) {
        await mirror.pollEnvironment(environmentId);
        vi.advanceTimersByTime(60_000);
      }
      // One first delivery and five paced retries, then a long cooldown.
      expect(listener).toHaveBeenCalledTimes(6);
      expect(store.fleet.getEnvironment(environmentId)?.status).toBe("connected");
      expect(
        db.db
          .prepare(
            "SELECT verb FROM activity WHERE verb LIKE 'fleet_event.listener_%' ORDER BY rowid",
          )
          .all()
          .map((row) => row.verb),
      ).toEqual(["fleet_event.listener_failed", "fleet_event.listener_deferred"]);
      vi.advanceTimersByTime(15 * 60_000);
      await mirror.pollEnvironment(environmentId);
      expect(listener).toHaveBeenCalledTimes(7);

      // Nothing was marked handled, so a restarted mirror delivers the same stored event.
      const stored = store.listUnprocessedFleetEvents(environmentId, threadId);
      expect(stored).toHaveLength(1);
      mirror.stop();
      const resumed = new FleetMirror(store, { pollShellDelta } as unknown as T3Gateway);
      const replayed: string[] = [];
      resumed.onEvent((event) => {
        replayed.push(event.id);
      });
      await resumed.pollEnvironment(environmentId);
      expect(replayed).toEqual([stored[0]!.id]);
    } finally {
      vi.useRealTimers();
      db.close();
    }
  });

  it("refreshes restored and subjectless multi-step input Actions in place on native updates", async () => {
    const { db, store, environment, pollShellDelta, mirror } = fixture();
    const { environmentId } = environment;
    const projectId = "project" as ProjectId;
    const threadId = "guide-thread" as ThreadId;
    const steps = [
      {
        id: "examples",
        kind: "choice" as const,
        heading: "Question",
        question: "Include guide examples?",
        choices: [
          { label: "Yes", value: "Yes" },
          { label: "No", value: "No" },
        ],
      },
      {
        id: "preview",
        kind: "choice" as const,
        heading: "Question",
        question: "Share a preview?",
        choices: [
          { label: "Yes", value: "Yes" },
          { label: "No", value: "No" },
        ],
      },
    ];
    try {
      const space = store.createSpace({ actor: "user", name: "Docs", color: "#123" });
      store.addSpaceProject("user", space.id, environmentId, projectId);
      const legacy = store.actions.upsertAction("user", {
        spaceId: space.id,
        checkId: null,
        environmentId,
        threadId,
        source: "t3_request",
        sourceRef: "req_guide",
        dedupeKey: `t3_request:${scopedThreadIdentityKey(environmentId, threadId)}:req_guide`,
        kind: "input",
        rank: 1,
        ask: "Question",
        summary: "",
        options: [],
        steps,
        recommendation: null,
        evidence: [],
        effect: null,
        status: "open",
        snoozedUntil: null,
        resolvedBy: null,
        resolution: null,
        undo: null,
        resolvedAt: null,
      });
      // Persisted read already normalizes legacy placeholder asks immediately.
      expect(store.actions.getAction(legacy.id)?.ask).toBe("Include guide examples? + 1 more");

      const events: Array<{ type: string; title: string; threadTitle?: string }> = [];
      mirror.onEvent((event) => {
        if (event.type === "needs_input") {
          const payload = event.payload as { title?: string; threadTitle?: string };
          events.push({
            type: event.type,
            title: payload.title ?? "",
            ...(payload.threadTitle ? { threadTitle: payload.threadTitle } : {}),
          });
          // Simulate ActionFactory updating the open Action when the native update arrives.
          store.actions.upsertAction("system:action_factory", {
            spaceId: space.id,
            checkId: null,
            environmentId,
            threadId,
            source: "t3_request",
            sourceRef: "req_guide",
            dedupeKey: `t3_request:${scopedThreadIdentityKey(environmentId, threadId)}:req_guide`,
            kind: "input",
            rank: 1,
            ask: payload.title ?? "Question",
            summary: "",
            options: [],
            steps,
            recommendation: null,
            evidence: [],
            effect: null,
            status: "open",
            snoozedUntil: null,
            resolvedBy: null,
            resolution: null,
            undo: null,
            resolvedAt: null,
          });
        }
      });

      const pollWith = (cursor: number, threadTitle: string, requestTitle: string) => ({
        environmentId,
        cursor,
        threads: [
          {
            environmentId,
            threadId,
            projectId,
            title: threadTitle,
            status: "waiting" as const,
            latestRunId: null,
            branch: null,
            updatedAt: "2026-06-01T10:00:00.000Z",
            pendingRequestsComplete: true,
            pendingRequests: [
              {
                requestId: "req_guide",
                kind: "input" as const,
                source: "t3_request" as const,
                title: requestTitle,
                detail: "",
                steps,
              },
            ],
          },
        ],
      });

      // Poll 1: thread is initially untitled -> no spurious duplicate refresh needed after legacy normalization.
      pollShellDelta.mockResolvedValueOnce(
        pollWith(1, "Untitled thread", "Include guide examples? + 1 more"),
      );
      await mirror.pollEnvironment(environmentId);

      // The title can change repeatedly without creating new pending requests.
      const countAfterUpgrade = events.length;
      pollShellDelta.mockResolvedValueOnce(
        pollWith(2, "Guide review", "Guide review · Include guide examples? + 1 more"),
      );
      await mirror.pollEnvironment(environmentId);

      const refreshed = store.actions.getAction(legacy.id);
      expect(refreshed?.id).toBe(legacy.id);
      expect(refreshed?.ask).toBe("Guide review · Include guide examples? + 1 more");

      // Poll 3: identical state does not re-emit.
      pollShellDelta.mockResolvedValueOnce(
        pollWith(3, "Guide review", "Guide review · Include guide examples? + 1 more"),
      );
      await mirror.pollEnvironment(environmentId);
      expect(events).toHaveLength(countAfterUpgrade);
      store.actions.updateAction("test", {
        ...refreshed!,
        status: "snoozed",
        snoozedUntil: "2099-01-01T00:00:00Z",
      });
      for (const [cursor, subject] of [
        [4, "Final draft"],
        [5, "Guide review"],
      ] as const) {
        const title = subject + " · Include guide examples? + 1 more";
        pollShellDelta.mockResolvedValueOnce(pollWith(cursor, subject, title));
        await mirror.pollEnvironment(environmentId);
        expect(store.actions.getAction(legacy.id)).toMatchObject({ ask: title, status: "snoozed" });
        expect(events).toHaveLength(countAfterUpgrade);
      }
    } finally {
      db.close();
    }
  });
});
