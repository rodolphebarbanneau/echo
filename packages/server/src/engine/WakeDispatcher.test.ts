import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { RunId, SpaceId, ThreadId, WakeId } from "@echo/contracts";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import type { FleetMirror } from "../fleet/FleetMirror.ts";
import { WakeNotDeliveredError, type T3Gateway } from "../fleet/T3Gateway.ts";
import type { EchoHost } from "../host/EchoHost.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { epochMillis, isoAt } from "../time.ts";
import { Budgets } from "./Budgets.ts";
import { GoalLoop } from "./GoalLoop.ts";
import { OrchestratorThreads } from "./OrchestratorThreads.ts";
import { WakeDispatcher } from "./WakeDispatcher.ts";

const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
  vi.useRealTimers();
});

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

function fixture() {
  vi.useFakeTimers();
  const database = new OrchestrationDatabase(":memory:");
  const store = new OrchestrationStore(database, new ChangeFeed());
  const threads = new OrchestratorThreads(
    { echoHome: "fixture/unregistered/wake-delivery" } as EchoHost,
    store,
  );
  const workspace = vi
    .spyOn(threads, "ensureOrchestratorWorkspace")
    .mockImplementation(async (spaceId) => ({
      token: "test",
      scope: spaceId ? "space" : "root",
      spaceId,
      workspacePath: "fixture",
    }));
  let sends = 0;
  const send = vi.fn<T3Gateway["sendMasterOrchestratorWake"]>(async (input) => {
    sends += 1;
    return {
      threadId: input.orchestratorThreadId ?? (("thread-" + sends) as ThreadId),
      runId: ("run-" + sends) as RunId,
    };
  });
  const connect = () => {
    const dispatcher = new WakeDispatcher(
      store,
      {} as FleetMirror,
      { sendMasterOrchestratorWake: send } as unknown as T3Gateway,
      new Budgets(store),
      threads,
      { coalesceMs: SECOND },
    );
    cleanup.push(() => dispatcher.stop());
    return dispatcher;
  };
  const dispatcher = connect();
  cleanup.push(() => {
    threads.close();
    database.close();
  });
  const space = store.createSpace({ actor: "test", name: "One", color: "#111111" }).id;
  return {
    store,
    db: database.db,
    threads,
    workspace,
    send,
    connect,
    dispatcher,
    space,
    wakes: (spaceId: SpaceId | null = space) =>
      database.db
        .prepare("SELECT status,reason FROM wake WHERE space_id IS ? ORDER BY rowid")
        .all(spaceId) as Array<{ status: string; reason: string }>,
    alerts: () =>
      [
        ...store.actions.listActions({ status: "open" }),
        ...store.actions.listActions({ status: "expired" }),
      ].filter((action) => action.dedupeKey.startsWith("wake_delivery:")),
    /** Wakes charged to the Space's hourly and daily budgets. */
    charged: () => store.countWakesSince(space, isoAt(0)),
  };
}

describe("Wake delivery failures", () => {
  it("bounds recovery of failed native turns separately from successful route reviews", async () => {
    const h = fixture();
    h.dispatcher.inbox.route(h.space, "Review the outstanding work");
    await vi.advanceTimersByTimeAsync(1);
    const fail = () => {
      const active = h.dispatcher.getActiveWake(h.space)!;
      expect(active.status).toBe("delivered");
      h.dispatcher.markWakeSettled(h.space, "failed", active.runId);
    };
    const attempts = () => h.db.prepare("SELECT attempts FROM root_route").get()?.attempts;

    fail();
    await vi.advanceTimersByTimeAsync(1);
    expect(h.send).toHaveBeenCalledTimes(2);
    for (const [index, delay] of [MINUTE, 2 * MINUTE, 4 * MINUTE].entries()) {
      fail();
      h.dispatcher.inbox.recover();
      await h.dispatcher.flushScope(h.space);
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(h.send).toHaveBeenCalledTimes(index + 2);
      await vi.advanceTimersByTimeAsync(1);
      expect(h.send).toHaveBeenCalledTimes(index + 3);
    }
    fail();
    await vi.advanceTimersByTimeAsync(30 * MINUTE);
    h.dispatcher.inbox.recover();
    await h.dispatcher.flushScope(h.space);
    expect(h.send).toHaveBeenCalledTimes(5);
    expect(h.charged()).toBe(5);
    expect(attempts()).toBe(0);
    expect(h.store.pendingWakes()).toHaveLength(1);
    expect(h.alerts()).toMatchObject([{ status: "open", ask: expect.stringContaining("turns") }]);

    h.dispatcher.retryDelivery(h.space);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.send).toHaveBeenCalledTimes(6);
    h.dispatcher.markWakeSettled(h.space, "settled");
    await vi.advanceTimersByTimeAsync(1);
    expect(attempts()).toBe(1);
    expect(h.send).toHaveBeenCalledTimes(7);
    expect(h.alerts()).toMatchObject([{ status: "expired" }]);
  });

  it("only releases a cancelled queued wake when its own thread confirms stop", async () => {
    const h = fixture();
    h.dispatcher.enqueueWake({ spaceId: h.space, reason: "First" });
    const first = await h.dispatcher.flushScope(h.space);
    expect(first?.status).toBe("delivered");
    h.store.setAutomationPause("user", "hold");
    h.dispatcher.enqueueWake({ spaceId: h.space, reason: "After restart" });
    h.dispatcher.threadStopped("other" as ThreadId);
    expect(h.dispatcher.getActiveWake(h.space)?.runId).toBe(first?.runId);
    h.dispatcher.threadStopped(first!.orchestratorThreadId!);
    expect(h.dispatcher.getActiveWake(h.space)).toBeNull();
    expect(h.wakes().map((w) => w.status)).toEqual(["cancelled"]);
    expect(h.send).toHaveBeenCalledTimes(1);
    h.store.setAutomationPause("user", null);
    h.dispatcher.resume();
    await vi.advanceTimersByTimeAsync(1);
    expect(h.send).toHaveBeenCalledTimes(2);
  });

  it("holds a busy queue once and dispatches at the first free rolling slot", async () => {
    const h = fixture();
    const { budgets } = h.store.getPolicy(h.space)!;
    h.store.updatePolicy("user", h.space, { budgets: { ...budgets, orchestratorRunsPerHour: 1 } });
    h.dispatcher.enqueueWake({ spaceId: h.space, reason: "First" });
    const first = await h.dispatcher.flushScope(h.space);
    h.dispatcher.markWakeSettled(h.space, "settled", first?.runId);
    await vi.advanceTimersByTimeAsync(17 * MINUTE);
    h.dispatcher.enqueueWake({ spaceId: h.space, reason: "Worker finished" });
    expect((await h.dispatcher.flushScope(h.space))?.status).toBe("skipped");
    h.dispatcher.enqueueWake({ spaceId: h.space, reason: "Another update" });
    await vi.advanceTimersByTimeAsync(43 * MINUTE);
    expect(h.wakes().map((w) => w.status)).toEqual(["settled", "skipped"]);
    expect(h.store.pendingWakes()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.send).toHaveBeenCalledTimes(2);
    expect(h.store.pendingWakes()).toHaveLength(0);
    expect(h.charged()).toBe(2);
    expect(h.store.countWakesSince(h.space, isoAt(epochMillis() - 60 * MINUTE))).toBe(1);
  });

  it("does not requeue an event-only Goal already delivered before a paused restart", async () => {
    const h = fixture();
    const goal = h.store.goals.createGoal({
      actor: "test",
      spaceId: h.space,
      title: "Roll out",
      loopEnabled: true,
      loopSchedule: null,
    });
    h.store.goals.createCheck({
      actor: "test",
      goalId: goal.id,
      text: "Confirm rollout",
      decider: "human",
      verifierConfig: { kind: "none" },
    });
    h.dispatcher.enqueueWake({ spaceId: h.space, reason: `New Goal [${goal.id}]` });
    const accepted = await h.dispatcher.flushScope(h.space);
    expect(accepted?.status).toBe("delivered");
    h.store.setAutomationPause("user", "hold");
    h.dispatcher.stop();
    const restarted = h.connect();
    const goals = new GoalLoop(h.store, {} as FleetMirror, restarted);
    restarted.restorePending();
    expect(restarted.getActiveWake(h.space)?.id).toBe(accepted?.id);
    h.store.setAutomationPause("user", null);
    restarted.resume();
    expect(goals.resume()).toBe(0);
    expect(h.store.pendingWakes()).toHaveLength(0);
    restarted.markWakeSettled(h.space, "settled", accepted?.runId);
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it("updates the existing daily notice when a lower limit moves the next slot", async () => {
    const h = fixture();
    vi.setSystemTime(Date.parse("2026-03-01T10:00:00Z"));
    const { budgets } = h.store.getPolicy(h.space)!;
    h.store.updatePolicy("user", h.space, { budgets: { ...budgets, orchestratorRunsPerDay: 2 } });
    for (const reason of ["First", "Second"]) {
      h.dispatcher.enqueueWake({ spaceId: h.space, reason });
      const wake = await h.dispatcher.flushScope(h.space);
      h.dispatcher.markWakeSettled(h.space, "settled", wake?.runId);
      await vi.advanceTimersByTimeAsync(60 * MINUTE);
    }
    h.dispatcher.enqueueWake({ spaceId: h.space, reason: "Held" });
    await h.dispatcher.flushScope(h.space);
    const [notice] = h.store.actions.pendingBudgetNotices();
    const action = () => h.store.actions.findActionByDedupeKey(notice!.dedupeKey)!;
    expect(action().summary).toContain("2026-03-02 10:00:00 UTC");
    const id = action().id;
    h.store.updatePolicy("user", h.space, { budgets: { ...budgets, orchestratorRunsPerDay: 1 } });
    h.dispatcher.budgetsChanged(h.space);
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(h.store.actions.pendingBudgetNotices()).toHaveLength(1);
    expect(action().id).toBe(id);
    expect(action().summary).toContain("2026-03-02 11:00:00 UTC");
    expect(h.send).toHaveBeenCalledTimes(2);
  });

  it("rechecks a changed daily cap after restart without bypassing a workspace pause", async () => {
    const h = fixture();
    const { budgets } = h.store.getPolicy(h.space)!;
    h.store.updatePolicy("user", h.space, { budgets: { ...budgets, orchestratorRunsPerDay: 1 } });
    h.dispatcher.enqueueWake({ spaceId: h.space, reason: "First" });
    const first = await h.dispatcher.flushScope(h.space);
    h.dispatcher.markWakeSettled(h.space, "settled", first?.runId);
    h.dispatcher.enqueueWake({ spaceId: h.space, reason: "Held" });
    await h.dispatcher.flushScope(h.space);
    expect(h.store.actions.pendingBudgetNotices()).toHaveLength(1);
    h.dispatcher.stop();
    const restarted = h.connect();
    restarted.restorePending();
    await vi.advanceTimersByTimeAsync(SECOND);
    h.store.setAutomationPause("user", "hold");
    h.store.updatePolicy("user", h.space, { budgets });
    restarted.budgetsChanged(h.space);
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(h.send).toHaveBeenCalledTimes(1);
    h.store.setAutomationPause("user", null);
    restarted.resume();
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(h.send).toHaveBeenCalledTimes(2);
    expect(h.store.actions.pendingBudgetNotices()).toHaveLength(0);
  });

  it("resumes immediately when a pause wins the race with a pending dispatch", async () => {
    const h = fixture();
    h.send.mockImplementationOnce(async () => {
      h.store.setAutomationPause("user", "hold");
      throw new WakeNotDeliveredError({ message: "Automation is paused." });
    });
    h.dispatcher.enqueueWake({ spaceId: h.space, reason: "Worker finished" });
    expect(await h.dispatcher.flushScope(h.space)).toBeNull();
    expect(h.charged()).toBe(0);
    expect(h.alerts()).toHaveLength(0);
    h.store.setAutomationPause("user", null);
    h.dispatcher.resume();
    await vi.advanceTimersByTimeAsync(1);
    expect(h.send).toHaveBeenCalledTimes(2);
    expect(h.wakes().map((w) => w.status)).toEqual(["skipped", "delivered"]);
  });

  it("backs off a confirmed non-delivery, stops after bounded attempts with one Action and spends no budget", async () => {
    const h = fixture();
    h.send.mockRejectedValue(
      new WakeNotDeliveredError({ message: "Provider signed out token=abc" }),
    );
    h.dispatcher.enqueueWake({ spaceId: h.space, reason: "Worker finished" });

    // 30 s, 1 min, 2 min, 4 min: each failure doubles the wait.
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(h.send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30 * SECOND - 1);
    expect(h.send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.send).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(h.send).toHaveBeenCalledTimes(3);
    expect(h.alerts()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    expect(h.send).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(4 * MINUTE);
    expect(h.send).toHaveBeenCalledTimes(5);

    // The fifth failure ends the timer-driven loop for good.
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(h.send).toHaveBeenCalledTimes(5);
    expect(h.dispatcher.getActiveWake(h.space)).toBeNull();
    expect(h.alerts()).toMatchObject([
      { status: "open", kind: "failed", spaceId: h.space, source: "engine" },
    ]);
    expect(h.alerts()[0]!.summary).toContain("no wake budget was used");
    // Nothing reached the Orchestrator: no budget spent, nothing lost, no secret stored.
    expect(h.wakes()).toHaveLength(5);
    for (const wake of h.wakes()) {
      expect(wake.status).toBe("skipped");
      expect(wake.reason).toContain("Worker finished [NOT DELIVERED: Provider signed out");
      expect(wake.reason).not.toContain("abc");
    }
    expect(h.charged()).toBe(0);
    expect(new Budgets(h.store).checkWakeBudget(h.space, h.store.getPolicy(h.space)!).ok).toBe(
      true,
    );
    expect(h.store.pendingWakes().map((wake) => wake.reason)).toEqual(["Worker finished"]);

    // New work earns one attempt, never a new loop.
    h.dispatcher.enqueueWake({ spaceId: h.space, reason: "More work" });
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(h.send).toHaveBeenCalledTimes(6);
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(h.send).toHaveBeenCalledTimes(6);

    // A burst of events, a settlement and a stray flush all wait out the backoff.
    h.dispatcher.enqueueWake({ spaceId: h.space, reason: "Burst 0" });
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(h.send).toHaveBeenCalledTimes(7);
    for (let i = 1; i <= 5; i++) {
      h.dispatcher.enqueueWake({ spaceId: h.space, reason: `Burst ${i}` });
      h.dispatcher.markWakeSettled(h.space, "settled");
      await h.dispatcher.flushScope(h.space);
      await vi.advanceTimersByTimeAsync(10 * SECOND);
    }
    expect(h.send).toHaveBeenCalledTimes(7);
    await vi.advanceTimersByTimeAsync(15 * MINUTE);
    expect(h.send).toHaveBeenCalledTimes(8);
    expect(h.alerts()).toHaveLength(1);
    expect(h.charged()).toBe(0);

    // Once the Master is fixed, every queued update leaves in order and the Action closes.
    h.send.mockImplementation(async () => ({
      threadId: "thread" as ThreadId,
      runId: "run" as RunId,
    }));
    h.dispatcher.retryDelivery(h.space);
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(h.send).toHaveBeenCalledTimes(9);
    const delivered = h.dispatcher.getActiveWake(h.space)!;
    expect(delivered.status).toBe("delivered");
    expect(delivered.reason).toContain("Worker finished; More work; Burst 0");
    expect(h.store.pendingWakes()).toHaveLength(0);
    expect(h.alerts()).toMatchObject([{ status: "expired" }]);
    expect(h.charged()).toBe(1);
  });

  it("never sends a wake again when its delivery is unknown", async () => {
    const h = fixture();
    // The provider may have accepted the prompt before the connection broke.
    h.send.mockRejectedValueOnce(new Error("socket hang up token=abc"));
    h.dispatcher.enqueueWake({ spaceId: h.space, reason: "Review result R1" });
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.wakes()).toMatchObject([{ status: "failed" }]);
    expect(h.wakes()[0]!.reason).toContain(
      "Review result R1 [DELIVERY UNCONFIRMED: socket hang up",
    );
    expect(h.wakes()[0]!.reason).not.toContain("abc");
    // It may have run, so it counts. Its receipt is on hold for manual review.
    expect(h.charged()).toBe(1);
    expect(h.store.pendingWakes()).toHaveLength(1);
    expect(h.store.wakeAttempts()).toHaveLength(1);
    expect(h.alerts()).toMatchObject([{ status: "open", kind: "failed" }]);
    expect(h.alerts()[0]!.ask).toContain("may not have arrived");

    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(h.send).toHaveBeenCalledTimes(1);
    // Not after a restart either.
    h.dispatcher.stop();
    const restarted = h.connect();
    restarted.restorePending();
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(h.send).toHaveBeenCalledTimes(1);

    // A later, different update is delivered on its own. The earlier one is not attached.
    restarted.enqueueWake({ spaceId: h.space, reason: "Second update" });
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(h.send).toHaveBeenCalledTimes(2);
    const delivered = restarted.getActiveWake(h.space)!;
    expect(delivered).toMatchObject({ status: "delivered", reason: "Second update" });
    expect(h.send.mock.calls[1]![0].prompt).not.toContain("Review result R1");
    // Only a person can tell whether the first turn ran: the Action stays.
    expect(h.alerts()).toMatchObject([{ status: "open" }]);
    expect(h.alerts()).toHaveLength(1);
  });

  it.each(["space", "root"])("parks only the attempted %s batch after a crash", async (scope) => {
    const h = fixture();
    const spaceId = scope === "space" ? h.space : null;
    let confirm!: () => void;
    h.send.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        confirm = resolve;
      });
      return { threadId: "old-thread" as ThreadId, runId: "old-run" as RunId };
    });
    h.dispatcher.enqueueWake({ spaceId, reason: "In transit" });
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(h.send).toHaveBeenCalledTimes(1);
    const [request] = h.store.pendingWakes();
    expect(h.store.wakeAttempts()).toMatchObject([{ spaceId, receipts: [request!.receipt] }]);
    h.dispatcher.enqueueWake({ spaceId, reason: "Queued later" });
    h.dispatcher.stop();
    const afterCrash = h.connect();
    afterCrash.restorePending();
    afterCrash.restorePending();
    expect(h.alerts()).toHaveLength(1);
    expect(h.alerts()[0]?.summary).toContain("In transit");
    expect(afterCrash.hasReason(spaceId, "In transit")).toBe(true);
    confirm();
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(h.send).toHaveBeenCalledTimes(2);
    expect(afterCrash.getActiveWake(spaceId)?.reason).toBe("Queued later");
    expect(h.store.pendingWakes()).toEqual([request]);
    expect(h.store.wakeAttempts()).toHaveLength(1);
    afterCrash.retryDelivery(spaceId);
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(h.send).toHaveBeenCalledTimes(2);
  });

  it("parks a queued delivery on timeout even if the gateway returns late", async () => {
    const h = fixture();
    let confirm!: () => void;
    h.send.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        confirm = resolve;
      });
      return { threadId: "late" as ThreadId, runId: "late" as RunId };
    });
    h.dispatcher.enqueueWake({ spaceId: h.space, reason: "Waiting for a receipt" });
    await vi.advanceTimersByTimeAsync(SECOND);
    const queued = h.dispatcher.getActiveWake(h.space)!;
    h.dispatcher.expireDeliveredWakes(Date.parse(queued.createdAt) + 16 * MINUTE);
    confirm();
    expect(await h.dispatcher.flushScope(h.space, true)).toBeNull();
    expect(h.store.getWake(queued.id)?.status).toBe("failed");
    expect(h.store.wakeAttempts()).toHaveLength(1);
    expect(h.alerts()).toHaveLength(1);
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it("holds the original head of a queue left without a dispatch journal", async () => {
    const h = fixture();
    h.store.queueWake(h.space, "Interrupted decision", []);
    h.store.saveWake("test", {
      id: "wake_interrupted" as WakeId,
      spaceId: h.space,
      reason: "Interrupted decision",
      eventIds: [],
      status: "queued",
      orchestratorThreadId: null,
      runId: null,
      toolCalls: 0,
      createdAt: isoAt(0),
      settledAt: null,
    });
    h.dispatcher.restorePending();
    await vi.advanceTimersByTimeAsync(30 * MINUTE);
    expect(h.send).not.toHaveBeenCalled();
    expect(h.store.pendingWakes()).toHaveLength(1);
    expect(h.store.wakeAttempts()).toHaveLength(1);
    expect(h.alerts()).toHaveLength(1);
  });

  it("paces the updates that follow an unconfirmed wake", async () => {
    const h = fixture();
    h.send.mockRejectedValue(new Error("socket hang up"));
    h.dispatcher.enqueueWake({ spaceId: h.space, reason: "First" });
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(h.send).toHaveBeenCalledTimes(1);
    // The inbox recovery offers unhandled work again every thirty seconds.
    for (let tick = 0; tick < 6; tick++) {
      h.dispatcher.enqueueWake({ spaceId: h.space, reason: `Recovered ${tick}` });
      await vi.advanceTimersByTimeAsync(4 * SECOND);
    }
    expect(h.send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(6 * SECOND);
    expect(h.send).toHaveBeenCalledTimes(2);
    // Each unconfirmed batch needs its own decision.
    expect(h.store.pendingWakes()).toHaveLength(7);
    expect(h.store.wakeAttempts()).toHaveLength(2);
    expect(h.wakes().map((wake) => wake.status)).toEqual(["failed", "failed"]);
    expect(h.alerts()).toHaveLength(2);
  });

  it("knows a wake is undelivered before the gateway call and delivered after it", async () => {
    const h = fixture();
    h.workspace.mockRejectedValueOnce(new Error("Workspace is locked"));
    h.dispatcher.enqueueWake({ spaceId: null, reason: "Root update" });
    await vi.advanceTimersByTimeAsync(SECOND);
    // The gateway was never reached, so a retry cannot duplicate anything.
    expect(h.send).not.toHaveBeenCalled();
    expect(h.wakes(null)).toMatchObject([{ status: "skipped" }]);
    await vi.advanceTimersByTimeAsync(30 * SECOND);
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.dispatcher.getActiveWake(null)).toMatchObject({ status: "delivered" });
    expect(h.alerts()).toHaveLength(0);

    // Sent, but the receipt could not be saved: the turn is running. Do not send again.
    vi.spyOn(h.threads, "recordWakeDelivered").mockImplementationOnce(() => {
      throw new Error("database is locked");
    });
    h.dispatcher.enqueueWake({ spaceId: h.space, reason: "Space update" });
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(h.send).toHaveBeenCalledTimes(2);
    expect(h.wakes()).toMatchObject([{ status: "failed" }]);
    expect(h.wakes()[0]!.reason).toContain("[DELIVERY UNCONFIRMED: database is locked]");
    expect(h.store.pendingWakes()).toHaveLength(1);
    expect(h.store.wakeAttempts()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(h.send).toHaveBeenCalledTimes(2);
    expect(h.alerts()).toMatchObject([{ status: "open", spaceId: h.space }]);
  });
});
