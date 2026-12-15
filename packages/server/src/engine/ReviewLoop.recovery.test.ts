// oxlint-disable effecttsgo/node-builtin-import -- Recovery tests reopen an isolated on-disk database.
import { AutomationPausedError } from "../AutomationDispatches.ts";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type {
  EnvironmentId,
  FleetEvent,
  FleetEventId,
  ProjectId,
  RunId,
  ThreadId,
} from "@echo/contracts";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import { nowIso } from "../time.ts";
import { CheckVerifier } from "../proof/CheckVerifier.ts";
import { WorkerInbox } from "./WorkerInbox.ts";
import { WorkerJobs, isWorkerJobPausedError, type WorkerJob } from "./WorkerJobs.ts";
import type { WakeDispatcher } from "./WakeDispatcher.ts";
import type { GatewayThreadDigest, T3Gateway } from "../fleet/T3Gateway.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { Budgets } from "./Budgets.ts";
import { EffectExecutor } from "./EffectExecutor.ts";
import { ReviewLoop } from "./ReviewLoop.ts";

const environmentId = "worker" as EnvironmentId;
const projectId = "project" as ProjectId;
const parent = {
  environmentId,
  projectId,
  threadId: "work" as ThreadId,
  status: "completed",
  runId: "work-1" as RunId,
} as const;
const child = { ...parent, threadId: "review" as ThreadId, runId: "review-1" as RunId };
const diff = {
  repository: "repo",
  fromBranch: "feature",
  toBranch: "main",
  additions: 1,
  deletions: 1,
  files: [{ path: "a.ts", additions: 1, deletions: 1 }],
  patch: "+ok",
  truncated: false,
};
function digest(latestReply: string): GatewayThreadDigest {
  return {
    ...child,
    latestReply,
    title: "Review",
    pendingRequests: [],
    changedFiles: [],
    pullRequests: [],
  };
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanups.splice(0)) close();
});

function fixture() {
  const dir = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-review-"));
  const path = Path.join(dir, "echo.sqlite");
  let database = new OrchestrationDatabase(path);
  cleanups.push(() => {
    database.close();
    Fs.rmSync(dir, { recursive: true, force: true });
  });
  let store = new OrchestrationStore(database, new ChangeFeed());
  const space = store.createSpace({ actor: "user", name: "One", color: "#123" });
  store.fleet.saveEnvironment("test", {
    environmentId,
    role: "worker",
    name: "Worker",
    status: "connected",
    endpointUrl: "http://localhost",
    sessionSecretRef: "test",
    scopes: ["orchestration:read", "orchestration:operate"],
    t3Version: null,
    capabilities: [],
    versionWarning: null,
    lastSeenAt: null,
  });
  store.addSpaceProject("test", space.id, environmentId, projectId);
  store.updatePolicy("user", space.id, {
    reviewEnabled: true,
    reviewMaxRounds: 2,
    handleSmallThings: true,
  });
  store.upsertManagedThread("test", {
    environmentId,
    threadId: parent.threadId,
    spaceId: space.id,
    managed: true,
    launchedByEcho: true,
    purpose: "work",
    autoFollowUps: 0,
    reviewRound: 0,
  });

  const readThreadDigest = vi.fn(async () => digest("REVIEW_FINDINGS: Missing test."));
  const readThreadDiff = vi.fn(async () => diff);
  const executeEffect = vi.fn<T3Gateway["executeEffect"]>(async (effect) =>
    effect.kind === "launch_thread"
      ? { threadId: child.threadId, runId: child.runId }
      : { threadId: parent.threadId, runId: "work-2" as RunId },
  );
  const gateway = { readThreadDigest, readThreadDiff, executeEffect } as unknown as T3Gateway;
  const connect = () => {
    const executor = new EffectExecutor(
      store,
      gateway,
      new Budgets(store),
      (_, env, thread, effect) => loop.register(env, thread, effect),
    );
    const loop = new ReviewLoop(store, gateway, executor);
    return { executor, loop };
  };
  let services = connect();
  return {
    space,
    readThreadDigest,
    readThreadDiff,
    executeEffect,
    get db() {
      return database.db;
    },
    get store() {
      return store;
    },
    get loop() {
      return services.loop;
    },
    get executor() {
      return services.executor;
    },
    open: () => store.getSnapshot().actions.filter((a) => a.status === "open"),
    outcome: () =>
      database.db
        .prepare("SELECT json_extract(data,'$.outcome') AS outcome FROM active_review")
        .get()?.outcome,
    async restart() {
      database.close();
      database = new OrchestrationDatabase(path);
      store = new OrchestrationStore(database, new ChangeFeed());
      services = connect();
      await services.executor.recoverInFlightEffects();
      services.loop.expire();
    },
    revoke(threadId = parent.threadId) {
      const current = store.getManagedThread(environmentId, threadId)!;
      store.upsertManagedThread("user", { ...current, managed: false });
      store.upsertManagedThread("user", current);
    },
  };
}

describe("Review handoffs", () => {
  it("retries before dispatch, survives restart after registration and forwards concurrent callbacks once", async () => {
    const h = fixture();
    vi.spyOn(h.executor, "proposeAutomatedEffect").mockRejectedValueOnce(
      new Error("before dispatch"),
    );
    await expect(h.loop.onThreadSettled(parent)).rejects.toThrow("before dispatch");
    await h.restart();
    expect((await h.loop.onThreadSettled(parent)).state).toBe("launched_review");
    expect(h.readThreadDiff).toHaveBeenLastCalledWith(environmentId, parent.threadId, parent.runId);
    await h.restart();
    expect((await h.loop.onThreadSettled(parent)).state).toBe("skipped");
    expect((await h.loop.onThreadSettled({ ...child, runId: "another" as RunId })).state).toBe(
      "skipped",
    );
    expect(h.readThreadDigest).not.toHaveBeenCalled();
    await Promise.all([h.loop.onThreadSettled(child), h.loop.onThreadSettled(child)]);
    expect(h.outcome()).toBe("sent_findings");
    await h.restart();
    expect((await h.loop.onThreadSettled(child)).state).toBe("skipped");
    expect(h.executeEffect.mock.calls.map(([p]) => p.kind)).toEqual([
      "launch_thread",
      "send_message",
    ]);
    expect(h.open()).toHaveLength(0);
  });

  it.each(["launch", "findings"])(
    "surfaces unconfirmed %s instead of replaying after losing a receipt",
    async (step) => {
      const h = fixture();
      if (step === "findings") await h.loop.onThreadSettled(parent);
      h.db.exec(
        "CREATE TEMP TRIGGER lose_receipt BEFORE INSERT ON worker_command_receipt BEGIN SELECT RAISE(ABORT,'cut'); END",
      );
      const settlement = step === "launch" ? parent : child;
      await expect(h.loop.onThreadSettled(settlement)).rejects.toThrow("cut");
      expect(h.loop.ownsReview(environmentId, child.threadId)).toBe(step === "findings");
      await h.restart();
      await h.loop.onThreadSettled(settlement);
      await h.restart();
      expect(h.executeEffect).toHaveBeenCalledTimes(step === "launch" ? 1 : 2);
      expect(h.open()).toHaveLength(1);
      expect(h.open()[0]).toMatchObject({
        threadId: parent.threadId,
        kind: "review",
        recommendation: null,
      });
      expect(h.open()[0]?.summary).toContain("couldn't confirm");
    },
  );

  it("recovers accepted findings before finalization without reading or sending twice", async () => {
    const h = fixture();
    await h.loop.onThreadSettled(parent);
    h.db.exec(
      "CREATE TEMP TRIGGER lose_finish BEFORE UPDATE ON active_review BEGIN SELECT RAISE(ABORT,'cut'); END",
    );
    await expect(h.loop.onThreadSettled(child)).rejects.toThrow("cut");
    await h.restart();
    expect(h.outcome()).toBe("sent_findings");
    await h.loop.onThreadSettled(child);
    expect(h.executeEffect).toHaveBeenCalledTimes(2);
    expect(h.readThreadDigest).toHaveBeenCalledTimes(1);
    expect(h.open()).toHaveLength(0);
  });

  it("atomically commits a capped review and its human action even after the policy limit is removed", async () => {
    const h = fixture();
    h.store.updatePolicy("user", h.space.id, { reviewMaxRounds: 1 });
    await h.loop.onThreadSettled(parent);
    h.store.updatePolicy("user", h.space.id, { reviewMaxRounds: null });
    h.db.exec(
      "CREATE TEMP TRIGGER lose_finish BEFORE UPDATE ON active_review BEGIN SELECT RAISE(ABORT,'cut'); END",
    );
    await expect(h.loop.onThreadSettled(child)).rejects.toThrow("cut");
    expect(h.open()).toHaveLength(0);
    await h.restart();
    const result = await h.loop.onThreadSettled(child);
    expect(result.action).toMatchObject({
      threadId: parent.threadId,
      kind: "review",
      recommendation: null,
    });
    expect(result.action?.evidence[0]?.provenance).toMatchObject({ runId: parent.runId });
    await h.restart();
    await h.loop.onThreadSettled(child);
    expect(h.open()).toHaveLength(1);
    expect(h.executeEffect).toHaveBeenCalledTimes(1);
  });

  it("keeps a tighter limit set while reading the worker diff through launch and restart", async () => {
    const h = fixture();
    h.store.updatePolicy("user", h.space.id, { reviewMaxRounds: null });
    const pending = Promise.withResolvers<typeof diff>();
    h.readThreadDiff.mockReturnValueOnce(pending.promise);
    const launch = h.loop.onThreadSettled(parent);
    expect(h.readThreadDiff).toHaveBeenCalledOnce();
    h.store.updatePolicy("user", h.space.id, { reviewMaxRounds: 1 });
    pending.resolve(diff);
    expect((await launch).state).toBe("launched_review");
    expect(h.executeEffect.mock.calls[0]?.[0]).toMatchObject({
      kind: "launch_thread",
      prompt: expect.stringContaining("(round 1/1)"),
    });

    h.store.updatePolicy("user", h.space.id, { reviewMaxRounds: null });
    await h.restart();
    expect((await h.loop.onThreadSettled(child)).state).toBe("ready_for_human");
    expect(h.executeEffect).toHaveBeenCalledOnce();
  });

  it("carries a tightened limit into later rounds when sending findings", async () => {
    const h = fixture();
    h.store.updatePolicy("user", h.space.id, { reviewMaxRounds: null });
    await h.loop.onThreadSettled(parent);
    h.store.updatePolicy("user", h.space.id, { reviewMaxRounds: 2 });
    expect((await h.loop.onThreadSettled(child)).state).toBe("sent_findings");
    h.store.updatePolicy("user", h.space.id, { reviewMaxRounds: null });
    await h.restart();
    h.executeEffect.mockResolvedValueOnce({
      threadId: "round-two" as ThreadId,
      runId: "review-2" as RunId,
    });
    const next = await h.loop.onThreadSettled({ ...parent, runId: "work-2" as RunId });
    expect(next.state).toBe("launched_review");
    expect(h.executeEffect.mock.calls.at(-1)?.[0]).toMatchObject({
      kind: "launch_thread",
      prompt: expect.stringContaining("(round 2/2)"),
    });
  });

  it("does not revive a cleared limit for new work after a final verdict on the same thread", async () => {
    const h = fixture();
    h.store.updatePolicy("user", h.space.id, { reviewMaxRounds: 1 });
    await h.loop.onThreadSettled(parent);
    expect((await h.loop.onThreadSettled(child)).state).toBe("ready_for_human");
    h.store.updatePolicy("user", h.space.id, { reviewMaxRounds: null });
    await h.restart();
    h.executeEffect.mockResolvedValueOnce({
      threadId: "next-review" as ThreadId,
      runId: "review-2" as RunId,
    });
    const next = await h.loop.onThreadSettled({ ...parent, runId: "work-2" as RunId });
    expect(next.state).toBe("launched_review");
    expect(h.executeEffect.mock.calls.at(-1)?.[0]).toMatchObject({
      kind: "launch_thread",
      prompt: expect.stringContaining("(round 2)"),
    });
  });

  it("allows unlimited review rounds when reviewMaxRounds is null and respects tightening mid-review", async () => {
    const h = fixture();
    h.store.updatePolicy("user", h.space.id, { reviewMaxRounds: null });
    h.store.upsertManagedThread("test", {
      environmentId,
      threadId: parent.threadId,
      spaceId: h.space.id,
      managed: true,
      launchedByEcho: true,
      purpose: "work",
      autoFollowUps: 0,
      reviewRound: 12,
    });
    const launched = await h.loop.onThreadSettled(parent);
    expect(launched.state).toBe("launched_review");
    expect(launched.round).toBe(13);

    // Lowering reviewMaxRounds to 13 mid-review surfaces a human Review Action on findings.
    h.store.updatePolicy("user", h.space.id, { reviewMaxRounds: 13 });
    const settled = await h.loop.onThreadSettled(child);
    expect(settled.state).toBe("ready_for_human");
    expect(settled.action?.kind).toBe("review");
  });

  it.each(["abort", "timeout", "revoke parent", "revoke reviewer", "lease takeover"])(
    "fences a delayed verdict after %s",
    async (cause) => {
      const h = fixture();
      await h.loop.onThreadSettled(parent);
      const signal = new AbortController();
      const pending = Promise.withResolvers<GatewayThreadDigest>();
      h.readThreadDigest.mockReturnValueOnce(pending.promise);
      let authorized = true;
      const flight = h.loop.onThreadSettled({
        ...child,
        signal: signal.signal,
        authorized: () => authorized,
      });
      if (cause === "abort") signal.abort();
      if (cause === "lease takeover") authorized = false;
      if (cause === "timeout") {
        h.db.exec("UPDATE active_review SET deadline='2000-01-01T00:00:00Z'");
        h.loop.expire();
      }
      if (cause === "revoke parent") h.revoke();
      if (cause === "revoke reviewer") h.revoke(child.threadId);
      pending.resolve(digest("REVIEW_FINDINGS: Fix this."));
      expect((await flight).state).toBe("skipped");
      expect(h.executeEffect).toHaveBeenCalledTimes(1);
      expect(h.open()).toHaveLength(cause === "timeout" ? 1 : 0);
      if (cause.startsWith("revoke")) {
        h.loop.expire();
        expect(h.loop.ownsReview(environmentId, child.threadId)).toBe(false);
      }
      if (cause === "abort" || cause === "lease takeover") {
        await h.restart();
        expect((await h.loop.onThreadSettled(child)).state).toBe("sent_findings");
      }
    },
  );

  it("blocks a stale approved launch after an ownership round trip", async () => {
    const h = fixture();
    h.store.updatePolicy("user", h.space.id, { handleSmallThings: false });
    await h.loop.onThreadSettled(parent);
    const action = h.open()[0]!;
    h.revoke();
    const result = await h.executor.executeUserApprovedEffect({
      actor: "user",
      action,
      payload: action.effect!,
    });
    expect(result.error).toContain("review target");
    expect(h.executeEffect).not.toHaveBeenCalled();
  });

  it("binds an approved launch to its run and reconciles its accepted findings", async () => {
    const h = fixture();
    h.store.updatePolicy("user", h.space.id, { handleSmallThings: false });
    await h.loop.onThreadSettled(parent);
    await h.restart();
    const action = h.open()[0]!;
    const response = await h.executor.executeUserApprovedEffect({
      actor: "user",
      action,
      payload: action.effect!,
    });
    expect(response.effect.status).toBe("done");
    expect(h.loop.ownsReview(environmentId, child.threadId)).toBe(true);
    h.store.updatePolicy("user", h.space.id, { handleSmallThings: true });
    h.db.exec(
      "CREATE TEMP TRIGGER lose_finish BEFORE UPDATE ON active_review BEGIN SELECT RAISE(ABORT,'cut'); END",
    );
    await expect(h.loop.onThreadSettled(child)).rejects.toThrow("cut");
    await h.restart();
    expect(h.outcome()).toBe("sent_findings");
    expect(h.executeEffect).toHaveBeenCalledTimes(2);
  });

  it("rejects a verdict for another run, then accepts the exact final result", async () => {
    const h = fixture();
    await h.loop.onThreadSettled(parent);
    h.readThreadDigest.mockResolvedValueOnce({
      ...digest("REVIEW_CLEAN"),
      runId: "different" as RunId,
    });
    await expect(h.loop.onThreadSettled(child)).rejects.toThrow("reviewer execution");
    expect(h.open()).toHaveLength(0);
    await h.restart();
    h.readThreadDigest.mockResolvedValueOnce(digest("REVIEW_CLEAN"));
    expect((await h.loop.onThreadSettled(child)).action?.recommendation?.optionId).toBe(
      "approve_review",
    );
    expect(h.executeEffect).toHaveBeenCalledTimes(1);
  });

  it("uses a late native launch receipt to reject an unrelated reviewer run", async () => {
    const h = fixture();
    h.executeEffect.mockResolvedValueOnce({ threadId: child.threadId });
    await h.loop.onThreadSettled(parent);
    h.db
      .prepare("UPDATE worker_command_receipt SET run_id=? WHERE thread_id=?")
      .run(child.runId, child.threadId);
    await h.restart();
    expect((await h.loop.onThreadSettled({ ...child, runId: "other" as RunId })).state).toBe(
      "skipped",
    );
    expect(h.readThreadDigest).not.toHaveBeenCalled();
    expect((await h.loop.onThreadSettled(child)).state).toBe("sent_findings");
  });

  it("will not send findings to a newer worker run whose output has not arrived", async () => {
    const h = fixture();
    const revision = h.store.getThreadAssignment(environmentId, parent.threadId)!.revision;
    const insert = h.db
      .prepare(`INSERT INTO worker_capture (environment_id,thread_id,run_id,space_id,
      assignment_revision,role,project_id,ordinal,observed_at,capture_state,dispatch_json)
      VALUES(?,?,?,?,?,'work',?,?,?,'complete','{}')`);
    const add = (runId: RunId, ordinal: number | null) =>
      insert.run(
        environmentId,
        parent.threadId,
        runId,
        h.space.id,
        revision,
        projectId,
        ordinal,
        nowIso(),
      );
    add(parent.runId, 1);
    await h.loop.onThreadSettled(parent);
    const delayed = Promise.withResolvers<GatewayThreadDigest>();
    h.readThreadDigest.mockReturnValueOnce(delayed.promise);
    const pending = h.loop.onThreadSettled(child);
    add("changed" as RunId, null);
    delayed.resolve(digest("REVIEW_FINDINGS: Fix this."));
    expect((await pending).state).toBe("skipped");
    expect(h.executeEffect).toHaveBeenCalledTimes(1);
    await h.restart();
    expect(h.outcome()).toBe("superseded");
  });

  it("keeps gated findings as one approval and never treats them as a clean verdict", async () => {
    const h = fixture();
    await h.loop.onThreadSettled(parent);
    h.store.updatePolicy("user", h.space.id, { handleSmallThings: false });
    await h.loop.onThreadSettled(child);
    await h.restart();
    expect(h.open().map((a) => a.kind)).toEqual(["approval"]);
    expect(h.outcome()).toBe("needs_approval");
    expect(h.executeEffect).toHaveBeenCalledTimes(1);
  });

  it.each(["changed", "failed", "truncated", "malformed"])(
    "does not grant automated approval for a %s verdict",
    async (cause) => {
      const h = fixture();
      await h.loop.onThreadSettled(parent);
      if (cause === "changed")
        h.readThreadDiff.mockResolvedValueOnce({ ...diff, patch: "+changed" });
      h.readThreadDigest.mockResolvedValueOnce({
        ...digest(cause === "malformed" ? "No formal verdict." : "REVIEW_CLEAN"),
        truncated: cause === "truncated",
      });
      const result = await h.loop.onThreadSettled({
        ...child,
        status: cause === "failed" ? "failed" : "completed",
      });
      expect(result.action).toMatchObject({ kind: "review", recommendation: null });
      expect(h.executeEffect).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["launch", "findings"] as const)(
    "defers %s when pause arrives during read without stranding the review or creating false alerts",
    async (step) => {
      const h = fixture();
      if (step === "findings") await h.loop.onThreadSettled(parent);
      const pendingDiff = Promise.withResolvers<typeof diff>();
      const pendingDigest = Promise.withResolvers<GatewayThreadDigest>();
      if (step === "launch") h.readThreadDiff.mockReturnValueOnce(pendingDiff.promise);
      else h.readThreadDigest.mockReturnValueOnce(pendingDigest.promise);

      const settlement = step === "launch" ? parent : child;
      const flight = h.loop.onThreadSettled(settlement);
      h.store.setAutomationPause("user", "pause_read");
      pendingDiff.resolve(diff);
      pendingDigest.resolve(digest("REVIEW_FINDINGS: Missing test."));

      const error = await flight.catch((err: unknown) => err);
      expect(isWorkerJobPausedError(error)).toBe(true);
      expect(h.executeEffect).toHaveBeenCalledTimes(step === "launch" ? 0 : 1);
      expect(h.open()).toHaveLength(0);
      expect(h.loop.ownsReview(environmentId, child.threadId)).toBe(step === "findings");

      // Resume runs the deferred step cleanly on the exact same operation ID.
      h.store.setAutomationPause("user", null);
      h.loop.expire();
      const resumed = await h.loop.onThreadSettled(settlement);
      expect(resumed.state).toBe(step === "launch" ? "launched_review" : "sent_findings");
      expect(h.open()).toHaveLength(0);
    },
  );

  it.each([
    { step: "launch", stopAll: false },
    { step: "launch", stopAll: true },
    { step: "findings", stopAll: false },
    { step: "findings", stopAll: true },
  ] as const)(
    "cleans up a pre-dispatch paused $step effect (stopAll=$stopAll) so resume never turns it unconfirmed",
    async ({ step, stopAll }) => {
      const h = fixture();
      if (step === "findings") await h.loop.onThreadSettled(parent);
      const signal = new AbortController();
      let authorized = true;
      // Simulate gateway hitting automationPause before dispatching over the wire.
      h.executeEffect.mockImplementationOnce(async () => {
        h.store.setAutomationPause("user", stopAll ? "stop_all" : "pause_only");
        if (stopAll) {
          authorized = false;
          signal.abort();
        }
        throw new AutomationPausedError({ message: "Automation is paused." });
      });

      const settlement = {
        ...(step === "launch" ? parent : child),
        signal: signal.signal,
        authorized: () => authorized,
      };
      if (stopAll) {
        expect((await h.loop.onThreadSettled(settlement)).state).toBe("skipped");
      } else {
        const error = await h.loop.onThreadSettled(settlement).catch((err: unknown) => err);
        expect(isWorkerJobPausedError(error)).toBe(true);
      }
      expect(h.open()).toHaveLength(0);
      expect(h.loop.ownsReview(environmentId, child.threadId)).toBe(step === "findings");

      // Resume runs expire() before the job retries; neither may poison the review.
      h.store.setAutomationPause("user", null);
      h.loop.expire();
      expect(h.open()).toHaveLength(0);
      expect(h.loop.ownsReview(environmentId, child.threadId)).toBe(step === "findings");

      const resumed = await h.loop.onThreadSettled(step === "launch" ? parent : child);
      expect(resumed.state).toBe(step === "launch" ? "launched_review" : "sent_findings");
      expect(h.open()).toHaveLength(0);
    },
  );

  it("never replays a remote failure that sounds like a local pause", async () => {
    const h = fixture();
    h.executeEffect.mockImplementationOnce(async () => {
      h.store.setAutomationPause("user", "during_send");
      throw new Error("Automation is paused.");
    });
    expect((await h.loop.onThreadSettled(parent)).state).toBe("ready_for_human");
    h.store.setAutomationPause("user", null);
    await h.restart();
    await h.loop.onThreadSettled(parent);
    expect(h.executeEffect).toHaveBeenCalledTimes(1);
    expect(h.open()).toHaveLength(1);
  });

  it("keeps a scheduled review job pending across a pause race and finishes it on resume without spending an attempt", async () => {
    const h = fixture();
    const owner = h.store.getThreadAssignment(environmentId, parent.threadId)!;
    const event: FleetEvent = {
      id: "rev_pause_event" as FleetEventId,
      type: "run_settled",
      environmentId,
      threadId: parent.threadId,
      runId: parent.runId,
      dedupeKey: "rev_pause_event",
      observedAt: nowIso(),
      processedAt: null,
      payload: { status: "completed", projectId },
    };
    h.store.recordFleetEvent(event);
    const pendingDiff = Promise.withResolvers<typeof diff>();
    h.readThreadDiff.mockReturnValueOnce(pendingDiff.promise);

    const blocked = vi.fn();
    const jobs = new WorkerJobs(
      h.store,
      async (job, ev, signal) => {
        await h.loop.onThreadSettled({
          signal,
          authorized: () => jobs.authorized(job, ev),
          ownerRevision: job.owner_revision,
          sourceEventId: job.source_id,
          environmentId: ev.environmentId,
          threadId: ev.threadId!,
          projectId,
          runId: ev.runId,
          status: "completed",
        });
        return () => {};
      },
      blocked,
    );
    cleanups.push(() => jobs.stop());
    jobs.enqueue("review", event, h.space.id, owner.revision);
    jobs.pump();

    await expect.poll(() => h.readThreadDiff.mock.calls.length).toBe(1);
    h.store.setAutomationPause("user", "pause_mid_review");
    pendingDiff.resolve(diff);

    const jobRow = () =>
      h.db
        .prepare(
          "SELECT state, attempts, error FROM worker_job WHERE kind='review' AND source_id=?",
        )
        .get(event.id) as { state: string; attempts: number; error: string | null };
    await expect.poll(() => jobRow().state).toBe("pending");
    expect(jobRow()).toEqual({ state: "pending", attempts: 0, error: null });
    expect(h.executeEffect).not.toHaveBeenCalled();
    expect(blocked).not.toHaveBeenCalled();

    h.store.setAutomationPause("user", null);
    h.loop.expire();
    jobs.pump();

    await expect.poll(() => jobRow().state).toBe("finished");
    expect(jobRow()).toEqual({ state: "finished", attempts: 1, error: null });
    expect(h.loop.ownsReview(environmentId, child.threadId)).toBe(true);
    expect(h.open()).toHaveLength(0);
  });

  it("does not expire a timely reviewer settlement held past its deadline by a pause", async () => {
    const h = fixture();
    await h.loop.onThreadSettled(parent);
    // Simulate a reviewer that settled before the deadline while automation was paused,
    // and a resume that occurs after the 1-hour deadline has passed.
    h.db.exec("UPDATE active_review SET deadline='2020-01-01T01:00:00.000Z'");
    const childOwner = h.store.getThreadAssignment(environmentId, child.threadId)!;
    const settledEvent: FleetEvent = {
      id: "rev_child_timely" as FleetEventId,
      type: "run_settled",
      environmentId,
      threadId: child.threadId,
      runId: child.runId,
      dedupeKey: "rev_child_timely",
      observedAt: "2020-01-01T00:05:00.000Z",
      processedAt: null,
      payload: { status: "completed", projectId },
    };
    h.store.recordFleetEvent(settledEvent);
    h.db
      .prepare(
        "INSERT INTO worker_job(kind,source_id,space_id,owner_revision,state,due_at) VALUES('review',?,?,?,'pending',?)",
      )
      .run(settledEvent.id, h.space.id, childOwner.revision, nowIso());

    // While paused, expire() is a no-op.
    h.store.setAutomationPause("user", "long_pause");
    h.loop.expire();
    expect(h.loop.ownsReview(environmentId, child.threadId)).toBe(true);
    expect(h.open()).toHaveLength(0);

    // On resume, expire() runs before WorkerJobs.pump() and preserves the timely settlement.
    h.store.setAutomationPause("user", null);
    h.loop.expire();
    expect(h.loop.ownsReview(environmentId, child.threadId)).toBe(true);
    expect(h.open()).toHaveLength(0);

    const res = await h.loop.onThreadSettled({ ...child, sourceEventId: settledEvent.id });
    expect(res.state).toBe("sent_findings");
    expect(h.outcome()).toBe("sent_findings");
    expect(h.open()).toHaveLength(0);
  });
});

function proofFixture() {
  const h = fixture();
  const goal = h.store.goals.createGoal({ actor: "user", spaceId: h.space.id, title: "Verify" });
  const check = h.store.goals.createCheck({
    actor: "user",
    goalId: goal.id,
    text: "Confirm result",
    decider: "echo",
    verifierConfig: { environmentId, projectId, kind: "file_exists", relativePath: "test.md" },
  });
  const link = h.store.goals.upsertThreadLink({
    actor: "user",
    environmentId,
    threadId: parent.threadId,
    checkId: check.id,
    role: "works_for",
    status: "linked",
    createdBy: "echo",
  })!;
  const event: FleetEvent = {
    id: "event" as FleetEventId,
    type: "run_settled",
    environmentId,
    threadId: parent.threadId,
    runId: parent.runId,
    dedupeKey: "event",
    observedAt: nowIso(),
    processedAt: nowIso(),
    payload: { status: "completed", latestReply: "Tests done.", projectId },
  };
  h.store.recordFleetEvent(event);
  const job: WorkerJob = {
    kind: "verification",
    source_id: event.id,
    space_id: h.space.id,
    owner_revision: h.store.getThreadAssignment(environmentId, parent.threadId)!.revision,
    attempts: 1,
    generation: 1,
  };
  const checkFileExists = vi.fn(async () => true);
  const connect = () => {
    const inbox = new WorkerInbox(h.store, { hasEvent: () => true } as unknown as WakeDispatcher);
    const verifier = new CheckVerifier(h.store, { checkFileExists } as unknown as T3Gateway);
    const verify = () =>
      verifier.verifyChecksForThread(
        environmentId,
        parent.threadId,
        (c) => inbox.verificationCurrent(job, c.id),
        (result) => inbox.verificationResult(job, [result]),
      );
    return { verify, verifier, inbox };
  };
  const services = connect();
  services.inbox.capture(h.space.id, event, "Work");
  return { h, goal, check, link, checkFileExists, connect, ...services };
}

describe("Worker proof commits", () => {
  it("counts a newly satisfied Goal check as progress once, even without a useful report", async () => {
    const { h, goal, verify, checkFileExists } = proofFixture();
    // Keep the Goal open so the same check can be verified again.
    h.store.goals.createCheck({
      actor: "user",
      goalId: goal.id,
      text: "Confirm the schedule",
      decider: "human",
      verifierConfig: { kind: "none" },
    });
    const managed = () => h.store.getManagedThread(environmentId, parent.threadId)!;
    for (const expected of [0, 2]) {
      h.store.upsertManagedThread("test", { ...managed(), autoFollowUps: 2 });
      expect((await verify())[0]?.verified).toBe(true);
      expect(managed().autoFollowUps).toBe(expected);
    }
    expect(checkFileExists).toHaveBeenCalledTimes(2);
  });

  it("rolls back the final Goal check if its proof fails and saves both after restart", async () => {
    const { h, goal, check, verify, connect } = proofFixture();
    h.db.exec(
      "CREATE TEMP TRIGGER lose_proof BEFORE INSERT ON worker_check_proof BEGIN SELECT RAISE(ABORT,'cut'); END",
    );
    expect((await verify())[0]?.skippedReason).toBe("error");
    expect(h.store.goals.getCheck(check.id)?.met).toBe(false);
    expect(h.store.goals.getGoal(goal.id)?.status).toBe("active");
    await h.restart();
    expect((await connect().verify())[0]?.verified).toBe(true);
    await h.restart();
    const proven = h.store.goals.getCheck(check.id)!;
    expect(proven.met).toBe(true);
    expect(h.store.goals.getGoal(goal.id)?.status).toBe("achieved");
    expect(
      h.db.prepare("SELECT source_id,check_id,proof_at FROM worker_check_proof").all(),
    ).toEqual([{ source_id: "event", check_id: check.id, proof_at: proven.proofAt }]);
  });

  it.each(["unlink", "revoke", "edit", "stop", "pause"])(
    "drops a stale worker proof after %s",
    async (cause) => {
      const { h, check, goal, link, verify, verifier, checkFileExists } = proofFixture();
      const delayed = Promise.withResolvers<boolean>();
      checkFileExists.mockReturnValueOnce(delayed.promise);
      const flight = verify();
      if (cause === "unlink") h.store.goals.removeThreadLink("user", link.id);
      if (cause === "revoke") h.revoke();
      if (cause === "edit")
        h.store.goals.updateCheck("user", "user", check.id, { text: "A different check" });
      if (cause === "stop") verifier.stop();
      if (cause === "pause") h.store.goals.updateGoal("user", goal.id, { status: "paused" });
      delayed.resolve(true);
      expect((await flight)[0]?.skippedReason).toBe("stale");
      expect(h.store.goals.getCheck(check.id)?.met).toBe(false);
      expect(h.db.prepare("SELECT * FROM worker_check_proof").all()).toHaveLength(0);
    },
  );

  it.each([{ number: 2 }, { repository: "someone/else" }, { headSha: "" }])(
    "cannot attest the wrong pull request revision (%j)",
    async (override) => {
      const { h, check } = proofFixture();
      h.store.goals.updateCheck("user", "user", check.id, {
        verifierConfig: {
          kind: "pr_merged",
          projectId,
          environmentId,
          repository: "us/repo",
          pullRequestNumber: 1,
        },
      });
      const verifier = new CheckVerifier(h.store, {
        readPullRequest: async () => ({
          number: 1,
          headSha: "abc1234",
          repository: "us/repo",
          state: "merged",
          ...override,
        }),
      } as unknown as T3Gateway);
      expect((await verifier.verifyCheck(check.id)).verified).toBe(false);
      expect(h.store.goals.getCheck(check.id)?.met).toBe(false);
    },
  );
});
