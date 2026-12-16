// oxlint-disable effecttsgo/global-date -- Cron fixtures use explicit local calendar dates to exercise weekday rules in any time zone.
import { describe, expect, it } from "vite-plus/test";
import type { SpaceId, EnvironmentId, RunId, ThreadId, WakeId, WakeRecord } from "@echo/contracts";
import { nowIso } from "../time.ts";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import { FleetMirror } from "../fleet/FleetMirror.ts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import type { EchoHost } from "../host/EchoHost.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { Budgets } from "./Budgets.ts";
import { GoalLoop, matchesCron } from "./GoalLoop.ts";
import { OrchestratorThreads } from "./OrchestratorThreads.ts";
import { WakeDispatcher } from "./WakeDispatcher.ts";

describe("GoalLoop cron matcher & scheduling", () => {
  it("checks all terms of a five-field cron expression, including Sunday aliases", () => {
    // Wednesday, April 15, 2026 09:30 local time (dow = 3)
    const wed0930 = new Date(2026, 3, 15, 9, 30, 0);
    // Sunday, April 19, 2026 00:00 local time (dow = 0 / 7)
    const sun0000 = new Date(2026, 3, 19, 0, 0, 0);

    expect(matchesCron("* * * * *", wed0930)).toBe(true);
    expect(matchesCron("30 9 * * *", wed0930)).toBe(true);
    expect(matchesCron("31 9 * * *", wed0930)).toBe(false);
    expect(matchesCron("*/15 9-17 * 4 1-5", wed0930)).toBe(true);
    expect(matchesCron("*/20 9 * * *", wed0930)).toBe(false);
    expect(matchesCron("0,30 9 * * 3", wed0930)).toBe(true);
    expect(matchesCron("0 0 * * 7", sun0000)).toBe(true);
    expect(matchesCron("0 0 * * 5-7", sun0000)).toBe(true);
    expect(matchesCron("0 0 * * 0", sun0000)).toBe(true);
    expect(matchesCron("0 0 * * 1-5", sun0000)).toBe(false);

    // Invalid expressions fail closed
    expect(matchesCron("", wed0930)).toBe(false);
    expect(matchesCron("bad cron", wed0930)).toBe(false);
    expect(matchesCron("*/0 * * * *", wed0930)).toBe(false);
    expect(matchesCron("60 * * * *", wed0930)).toBe(false);
    expect(matchesCron("30,71 9 * * *", wed0930)).toBe(false);
    expect(matchesCron("30 *-10 * * *", wed0930)).toBe(false);
  });

  it("fires scheduled Goals once per matching minute and runs event-only Goals on demand", () => {
    const db = new OrchestrationDatabase(":memory:");
    const feed = new ChangeFeed();
    const store = new OrchestrationStore(db, feed);
    const enqueued: Array<{ spaceId: SpaceId | null; reason: string; immediate?: boolean }> = [];

    const fakeHost: EchoHost = {
      echoHome: "/tmp/echo-goalloop-test",
      masterEnvironmentId: "env_master" as EnvironmentId,
      masterLoopbackUrl: "http://127.0.0.1:3773",
      getMasterLoopbackToken: async () => "tok",
      getSecret: async () => null,
      setSecret: async () => undefined,
      deleteSecret: async () => undefined,
      registerOrchestratorMcp: async () => undefined,
      revokeMasterSession: async () => true,
    };

    const fakeGateway = {
      sendMasterOrchestratorWake: async () => ({
        threadId: "thr_orch" as ThreadId,
        runId: "run_1" as RunId,
      }),
    } as unknown as T3Gateway;

    const mirror = new FleetMirror(store, fakeGateway);
    const budgets = new Budgets(store);
    const threads = new OrchestratorThreads(fakeHost, store);
    const dispatcher = new WakeDispatcher(store, mirror, fakeGateway, budgets, threads);
    dispatcher.enqueueWake = (input) => {
      enqueued.push({
        spaceId: input.spaceId,
        reason: input.reason,
        ...(input.immediate === undefined ? {} : { immediate: input.immediate }),
      });
    };

    const goalLoop = new GoalLoop(store, mirror, dispatcher);

    const space = store.createSpace({ actor: "test", name: "Team", color: "#6366f1" });

    // Goal 1: events-only (loopSchedule = null)
    const eventsOnlyGoal = store.goals.createGoal({
      actor: "test",
      spaceId: space.id,
      title: "Events Only Goal",
      loopEnabled: true,
      loopSchedule: null,
    });
    store.goals.createCheck({
      actor: "test",
      goalId: eventsOnlyGoal.id,
      text: "Check A",
      decider: "human",
      verifierConfig: { kind: "none" },
    });

    // Goal 2: cron scheduled at :30 past 09:00
    const cronGoal = store.goals.createGoal({
      actor: "test",
      spaceId: space.id,
      title: "Morning Cron Goal",
      loopEnabled: true,
      loopSchedule: "30 9 * * *",
    });
    store.goals.createCheck({
      actor: "test",
      goalId: cronGoal.id,
      text: "Check B",
      decider: "human",
      verifierConfig: { kind: "none" },
    });

    store.getSnapshot = () => {
      throw new Error("Goal scheduling must not load a workspace snapshot.");
    };
    // Neither Goal is due at 09:29.
    expect(goalLoop.evaluateScheduledGoals(new Date(2026, 3, 15, 9, 29, 0))).toBe(0);
    expect(enqueued).toHaveLength(0);

    // Only the scheduled Goal is due at 09:30.
    expect(goalLoop.evaluateScheduledGoals(new Date(2026, 3, 15, 9, 30, 10))).toBe(1);
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]?.reason).toContain("Morning Cron Goal");

    // A second poll in the same minute cannot schedule the Goal twice.
    expect(goalLoop.evaluateScheduledGoals(new Date(2026, 3, 15, 9, 30, 45))).toBe(0);
    expect(enqueued).toHaveLength(1);

    // The following morning opens a new window.
    expect(goalLoop.evaluateScheduledGoals(new Date(2026, 3, 16, 9, 30, 0))).toBe(1);
    expect(enqueued).toHaveLength(2);

    // Manual runs can wake an event-only Goal immediately.
    const manualRes = goalLoop.runGoalNow(eventsOnlyGoal.id);
    expect(manualRes.triggered).toBe(true);
    expect(enqueued).toHaveLength(3);
    expect(enqueued[2]?.immediate).toBe(true);
    expect(enqueued[2]?.reason).toContain("Events Only Goal");

    db.close();
  });

  it("defers event-driven GoalLoop triggers across pause/stop and replays them on resume without burning cron windows", () => {
    const db = new OrchestrationDatabase(":memory:");
    const feed = new ChangeFeed();
    const store = new OrchestrationStore(db, feed);
    const enqueued: Array<{ spaceId: SpaceId | null; reason: string; immediate?: boolean }> = [];

    const fakeHost: EchoHost = {
      echoHome: "/tmp/echo-goalloop-pause-test",
      masterEnvironmentId: "env_master" as EnvironmentId,
      masterLoopbackUrl: "http://127.0.0.1:3773",
      getMasterLoopbackToken: async () => "tok",
      getSecret: async () => null,
      setSecret: async () => undefined,
      deleteSecret: async () => undefined,
      registerOrchestratorMcp: async () => undefined,
      revokeMasterSession: async () => true,
    };
    const fakeGateway = {
      sendMasterOrchestratorWake: async () => ({
        threadId: "thr_orch" as ThreadId,
        runId: "run_1" as RunId,
      }),
    } as unknown as T3Gateway;

    const mirror = new FleetMirror(store, fakeGateway);
    const budgets = new Budgets(store);
    const threads = new OrchestratorThreads(fakeHost, store);
    const dispatcher = new WakeDispatcher(store, mirror, fakeGateway, budgets, threads);
    dispatcher.enqueueWake = (input) => {
      enqueued.push({
        spaceId: input.spaceId,
        reason: input.reason,
        ...(input.immediate === undefined ? {} : { immediate: input.immediate }),
      });
    };

    const goalLoop = new GoalLoop(store, mirror, dispatcher);
    const spaceA = store.createSpace({ actor: "test", name: "Alpha", color: "#111" });
    const spaceB = store.createSpace({ actor: "test", name: "Beta", color: "#222" });

    const eventGoal = store.goals.createGoal({
      actor: "test",
      spaceId: spaceA.id,
      title: "Event Goal",
      loopEnabled: true,
      loopSchedule: null,
    });
    const resolvedWhilePausedGoal = store.goals.createGoal({
      actor: "test",
      spaceId: spaceB.id,
      title: "Resolved While Paused",
      loopEnabled: true,
      loopSchedule: null,
    });
    const resolvedCheck = store.goals.createCheck({
      actor: "test",
      goalId: resolvedWhilePausedGoal.id,
      text: "Check resolved before resume",
      decider: "human",
      verifierConfig: { kind: "none" },
    });
    const cronGoal = store.goals.createGoal({
      actor: "test",
      spaceId: spaceB.id,
      title: "Morning Cron",
      loopEnabled: true,
      loopSchedule: "30 9 * * *",
    });
    store.goals.createCheck({
      actor: "test",
      goalId: cronGoal.id,
      text: "Cron check",
      decider: "human",
      verifierConfig: { kind: "none" },
    });

    // Pause automation (like OrchestrationEngine.hold -> goalLoop.stop()).
    store.setAutomationPause("user", "pause_1");
    goalLoop.stop();

    // 1. A cron tick while paused does not wake AND does not burn the minute window.
    expect(goalLoop.evaluateScheduledGoals(new Date(2026, 3, 15, 9, 30, 10))).toBe(0);
    expect(enqueued).toHaveLength(0);

    // 2. Event-driven triggers during pause are deferred, not lost.
    const checkA = store.goals.createCheck({
      actor: "test",
      goalId: eventGoal.id,
      text: "New check while paused",
      decider: "human",
      verifierConfig: { kind: "none" },
    });
    expect(goalLoop.evaluateSpaceGoals(spaceA.id, `check_created:${checkA.id}`)).toBe(0);
    expect(goalLoop.evaluateSpaceGoals(spaceB.id, `check_created:${resolvedCheck.id}`)).toBe(0);
    // Mark Space B's event-only check met and pause cronGoal? Leave cronGoal active; spaceB's deferred trigger
    // should only evaluate Space B's active unmet checks on resume.
    store.goals.updateCheck("user", "user", resolvedCheck.id, { met: true });
    // Calling stop() again (e.g. pause -> stop all) must not clear deferred triggers.
    goalLoop.stop();
    expect(enqueued).toHaveLength(0);

    // 3. While still paused, resume() is a no-op.
    expect(goalLoop.resume()).toBe(0);
    expect(enqueued).toHaveLength(0);

    // 4. Clearing pause and calling resume() replays deferred triggers for both spaces.
    store.setAutomationPause("user", null);
    expect(goalLoop.resume()).toBe(2);
    expect(enqueued).toHaveLength(2);
    expect(enqueued.find((w) => w.spaceId === spaceA.id)?.reason).toContain(
      `check_created:${checkA.id}`,
    );
    expect(enqueued.find((w) => w.spaceId === spaceB.id)?.reason).toContain("Morning Cron");
    expect(enqueued.find((w) => w.spaceId === spaceB.id)?.reason).not.toContain(
      "Resolved While Paused",
    );

    // 5. The cron window at 09:30 was NOT burned while paused, so it still fires in that minute.
    expect(goalLoop.evaluateScheduledGoals(new Date(2026, 3, 15, 9, 30, 45))).toBe(1);

    db.close();
  });

  it("defers onOrchestratorIdle during pause and recovers idle event-only Goals after restart without waking cron Goals", () => {
    const db = new OrchestrationDatabase(":memory:");
    const feed = new ChangeFeed();
    const store = new OrchestrationStore(db, feed);
    const enqueued: Array<{ spaceId: SpaceId | null; reason: string }> = [];

    const fakeHost: EchoHost = {
      echoHome: "/tmp/echo-goalloop-idle-test",
      masterEnvironmentId: "env_master" as EnvironmentId,
      masterLoopbackUrl: "http://127.0.0.1:3773",
      getMasterLoopbackToken: async () => "tok",
      getSecret: async () => null,
      setSecret: async () => undefined,
      deleteSecret: async () => undefined,
      registerOrchestratorMcp: async () => undefined,
      revokeMasterSession: async () => true,
    };
    const fakeGateway = {
      sendMasterOrchestratorWake: async () => ({
        threadId: "thr_orch" as ThreadId,
        runId: "run_1" as RunId,
      }),
    } as unknown as T3Gateway;

    const mirror = new FleetMirror(store, fakeGateway);
    const budgets = new Budgets(store);
    const threads = new OrchestratorThreads(fakeHost, store);
    const dispatcher = new WakeDispatcher(store, mirror, fakeGateway, budgets, threads);
    dispatcher.enqueueWake = (input) => {
      enqueued.push({ spaceId: input.spaceId, reason: input.reason });
    };

    const goalLoop = new GoalLoop(store, mirror, dispatcher);
    const space = store.createSpace({ actor: "test", name: "Idle", color: "#333" });

    // Event-only goal with 0 checks whose orchestrator turn settles idle while paused.
    const zeroCheckGoal = store.goals.createGoal({
      actor: "test",
      spaceId: space.id,
      title: "Zero Check Goal",
      loopEnabled: true,
      loopSchedule: null,
    });
    const eventGoalWithCheck = store.goals.createGoal({
      actor: "test",
      spaceId: space.id,
      title: "Unmet Event Goal",
      loopEnabled: true,
      loopSchedule: null,
    });
    store.goals.createCheck({
      actor: "test",
      goalId: eventGoalWithCheck.id,
      text: "Needs worker",
      decider: "human",
      verifierConfig: { kind: "none" },
    });
    const cronGoal = store.goals.createGoal({
      actor: "test",
      spaceId: space.id,
      title: "Scheduled Only",
      loopEnabled: true,
      loopSchedule: "0 6 * * *",
    });
    store.goals.createCheck({
      actor: "test",
      goalId: cronGoal.id,
      text: "Wait for 6am",
      decider: "human",
      verifierConfig: { kind: "none" },
    });

    const wake: WakeRecord = {
      id: "wake_idle_1" as WakeId,
      spaceId: space.id,
      reason: `New Goal [${zeroCheckGoal.id}]`,
      eventIds: [],
      status: "settled",
      orchestratorThreadId: "thr_orch" as ThreadId,
      runId: "run_1" as RunId,
      toolCalls: 0,
      createdAt: nowIso(),
      settledAt: nowIso(),
    };

    store.setAutomationPause("user", "pause_idle");
    goalLoop.onOrchestratorIdle(wake, false);
    expect(enqueued).toHaveLength(0);

    // A normal resume replays only the deferred trigger.
    store.setAutomationPause("user", null);
    expect(goalLoop.resume()).toBe(1);
    expect(enqueued.map((w) => w.reason)).toEqual([
      expect.stringContaining(`follow_through: Goal [${zeroCheckGoal.id}]`),
    ]);
    expect(enqueued.some((w) => w.reason.includes(cronGoal.id))).toBe(false);

    // Simulate a restart while paused (fresh GoalLoop with empty in-memory deferred maps):
    // resume() still recovers idle event-only Goals while leaving cron Goals untouched.
    enqueued.length = 0;
    store.setAutomationPause("user", "restart");
    const restartedLoop = new GoalLoop(store, mirror, dispatcher);
    store.setAutomationPause("user", null);
    expect(restartedLoop.resume()).toBe(1);
    expect(restartedLoop.resume()).toBe(0);
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]?.reason).toContain(eventGoalWithCheck.id);
    expect(enqueued[0]?.reason).not.toContain(cronGoal.id);

    db.close();
  });

  it("emits one stable target ID per manual/batched wake and records before-and-after GoalStore transitions (#27, #30)", () => {
    const db = new OrchestrationDatabase(":memory:");
    const feed = new ChangeFeed();
    const store = new OrchestrationStore(db, feed);
    const enqueued: Array<{ spaceId: SpaceId | null; reason: string; immediate?: boolean }> = [];

    const fakeHost: EchoHost = {
      echoHome: "/tmp/echo-goalloop-attribution-test",
      masterEnvironmentId: "env_master" as EnvironmentId,
      masterLoopbackUrl: "http://127.0.0.1:3773",
      getMasterLoopbackToken: async () => "tok",
      getSecret: async () => null,
      setSecret: async () => undefined,
      deleteSecret: async () => undefined,
      registerOrchestratorMcp: async () => undefined,
      revokeMasterSession: async () => true,
    };
    const fakeGateway = {
      sendMasterOrchestratorWake: async () => ({
        threadId: "thr_orch" as ThreadId,
        runId: "run_1" as RunId,
      }),
    } as unknown as T3Gateway;

    const mirror = new FleetMirror(store, fakeGateway);
    const budgets = new Budgets(store);
    const threads = new OrchestratorThreads(fakeHost, store);
    const dispatcher = new WakeDispatcher(store, mirror, fakeGateway, budgets, threads);
    dispatcher.enqueueWake = (input) => {
      enqueued.push({
        spaceId: input.spaceId,
        reason: input.reason,
        ...(input.immediate === undefined ? {} : { immediate: input.immediate }),
      });
    };

    const goalLoop = new GoalLoop(store, mirror, dispatcher);
    const space = store.createSpace({ actor: "test", name: "Docs", color: "#0ea5e9" });

    const glossaryGoal = store.goals.createGoal({
      actor: "user:1",
      spaceId: space.id,
      title: "Review the guide",
      loopEnabled: true,
      loopSchedule: null,
    });
    const examplesGoal = store.goals.createGoal({
      actor: "user:1",
      spaceId: space.id,
      title: "Review the guide",
      loopEnabled: true,
      loopSchedule: null,
    });
    const adversarialGoal = store.goals.createGoal({
      actor: "user:1",
      spaceId: space.id,
      title: `Check "quotes" Goal [${examplesGoal.id}]; ${"a".repeat(120)}`,
      loopEnabled: true,
      loopSchedule: null,
    });

    const glossaryCheck = store.goals.createCheck({
      actor: "user:1",
      goalId: glossaryGoal.id,
      text: "Glossary",
      decider: "human",
      verifierConfig: { kind: "none" },
    });
    store.goals.createCheck({
      actor: "user:1",
      goalId: adversarialGoal.id,
      text: "Adversarial check",
      decider: "human",
      verifierConfig: { kind: "none" },
    });

    // 1. Manual run emits one canonical `Goal [<id>]` target without redundant `for goal "..."`.
    expect(goalLoop.runGoalNow(glossaryGoal.id)).toEqual({ triggered: true });
    expect(enqueued[0]?.reason).toBe(
      `goal_loop_manual: Goal [${glossaryGoal.id}] "Review the guide"`,
    );

    // 2. Adversarial title with quotes, bracketed sibling ID, semicolon, and >120 chars cannot inject another Goal ID.
    expect(goalLoop.runGoalNow(adversarialGoal.id)).toEqual({ triggered: true });
    expect(enqueued[1]?.reason).toContain(`Goal [${adversarialGoal.id}]`);
    expect(enqueued[1]?.reason).not.toContain(`Goal [${examplesGoal.id}]`);
    expect(enqueued[1]?.reason).not.toContain(";");
    expect(enqueued[1]?.reason.length).toBeLessThan(150);

    // 3. evaluateSpaceGoals also sanitizes adversarial titles in batched wakes.
    goalLoop.evaluateSpaceGoals(space.id, `goal_updated:${glossaryGoal.id}`);
    const batchReason = enqueued[2]?.reason ?? "";
    expect(batchReason).toContain(`Goal [${adversarialGoal.id}]`);
    expect(batchReason).not.toContain(`Goal [${examplesGoal.id}]`);

    // 4. Persisted GoalStore transitions record before-and-after state accurately.
    store.goals.updateGoal("user:1", glossaryGoal.id, { title: "Review the glossary" });
    store.goals.updateGoal("user:1", glossaryGoal.id, { status: "paused" });
    store.goals.updateCheck("user:1", "user", glossaryCheck.id, {
      met: true,
      proofKind: "attestation",
      proofText: "Reviewed",
      proofBy: "user:1",
      proofAt: nowIso(),
    });
    // Editing an already-met check must preserve previousMet: true, met: true.
    store.goals.updateCheck("user:1", "user", glossaryCheck.id, { text: "Glossary updated" });
    // Resuming paused Goal with all checks met reconciles directly to achieved.
    const resumed = store.goals.updateGoal("user:1", glossaryGoal.id, { status: "active" });
    expect(resumed.status).toBe("achieved");

    const activity = store.getSnapshot().recentActivity;
    const goalUpdates = activity.filter(
      (a) => a.verb === "goal.updated" && a.subjectId === glossaryGoal.id,
    );
    const renameEntry = goalUpdates.find((a) => a.detail.title === "Review the glossary");
    expect(renameEntry?.detail).toMatchObject({
      previousTitle: "Review the guide",
      title: "Review the glossary",
      changedFields: ["title"],
    });
    expect(renameEntry?.detail.status).toBeUndefined();

    const resumeAchievedEntry = goalUpdates.find(
      (a) => a.detail.previousStatus === "paused" && a.detail.status === "achieved",
    );
    expect(resumeAchievedEntry).toBeDefined();

    const checkUpdates = activity.filter(
      (a) => a.verb === "check.updated" && a.subjectId === glossaryCheck.id,
    );
    expect(checkUpdates.some((a) => a.detail.previousMet === false && a.detail.met === true)).toBe(
      true,
    );
    expect(
      checkUpdates.some(
        (a) =>
          a.detail.previousMet === true &&
          a.detail.met === true &&
          Array.isArray(a.detail.changedFields) &&
          a.detail.changedFields.includes("text"),
      ),
    ).toBe(true);

    db.close();
  });
});
