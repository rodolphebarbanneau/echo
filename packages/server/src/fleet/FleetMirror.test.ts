import { describe, expect, it, vi } from "vite-plus/test";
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
  store.saveEnvironment("test", environment);
  const pollShellDelta = vi.fn<T3Gateway["pollShellDelta"]>();
  const mirror = new FleetMirror(store, { pollShellDelta } as unknown as T3Gateway);
  return { db, store, environment, pollShellDelta, mirror };
}

describe("FleetMirror polling", () => {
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
      expect(store.listActions({ status: "open" })).toHaveLength(2);
      const resumed = new FleetMirror(store, { pollShellDelta } as unknown as T3Gateway);
      connect(resumed);
      respond(["b"], false);
      await resumed.pollEnvironment(environmentId);
      expect(store.listActions({ status: "open" })).toHaveLength(2);
      respond(["b"], true);
      await resumed.pollEnvironment(environmentId);
      expect(store.listActions({ status: "open" })).toMatchObject([{ sourceRef: "b" }]);
      expect(store.listActions({ status: "resolved" })).toMatchObject([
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
      store.saveEnvironment("user", { ...environment, status: "removed" });
      await Promise.all([first, second]);
      expect(store.getEnvironment(environmentId)?.status).toBe("removed");

      store.saveEnvironment("user", environment);
      pollShellDelta.mockRejectedValueOnce(new Error("401"));
      const failed = mirror.pollEnvironment(environmentId);
      store.saveEnvironment("user", { ...environment, status: "removed" });
      await failed;
      expect(store.getEnvironment(environmentId)?.status).toBe("removed");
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
      const goal = store.createGoal({ actor: "user", spaceId: first.id, title: "Verify" });
      const proof = store.createCheck({
        actor: "user",
        goalId: goal.id,
        text: "Approved",
        decider: "human",
        verifierConfig: { kind: "none" },
      });
      const tests = store.createCheck({
        actor: "user",
        goalId: goal.id,
        text: "Green",
        decider: "echo",
        verifierConfig: { kind: "file_exists", relativePath: "green", environmentId, projectId },
      });
      store.updateCheck("user", "user", proof.id, { met: true, proofKind: "attestation" });
      store.updateCheck("system", "verifier", tests.id, { met: true, proofKind: "verifier" });
      store.upsertThreadLink({
        checkId: proof.id,
        actor: "user",
        environmentId,
        threadId,
        role: "proof",
        createdBy: "user",
        status: "linked",
      });
      const action = store.upsertAction("user", {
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
      expect(store.getGoal(goal.id)?.status).toBe("achieved");
      expect(store.getAction(action.id)?.status).toBe("snoozed");
      const revision = store.getSnapshot().revision;
      const deletions = { projectIds: [projectId], threadIds: [threadId] };
      pollShellDelta.mockResolvedValue({ ...empty, deletions });
      await mirror.pollEnvironment(environmentId);
      expect(store.getSnapshot().revision).toBe(revision + 1);
      expect(store.getManagedThread(environmentId, threadId)).toBeNull();
      expect(store.getThreadAssignment(environmentId, threadId)).toBeNull();
      expect(store.resolveThreadSpace(sibling, threadId)).toBe(first.id);
      expect(store.listLinksForThread(environmentId, threadId)).toEqual([]);
      expect(store.getManagedThread(sibling, threadId)).not.toBeNull();
      expect(store.getCheck(proof.id)).toMatchObject({ met: false, proofKind: null });
      expect(store.getCheck(tests.id)).toMatchObject({
        met: false,
        decider: "human",
        verifierConfig: { kind: "none" },
        proofKind: null,
      });
      expect(store.getGoal(goal.id)?.status).toBe("active");
      expect(store.getAction(action.id)?.status).toBe("expired");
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
});
