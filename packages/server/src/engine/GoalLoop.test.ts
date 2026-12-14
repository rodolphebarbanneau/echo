// oxlint-disable effecttsgo/global-date -- Cron fixtures use explicit local calendar dates to exercise weekday rules in any time zone.
import { describe, expect, it } from "vite-plus/test";
import type { SpaceId, EnvironmentId, RunId, ThreadId } from "@echo/contracts";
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
});
