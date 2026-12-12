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
  it("matchesCron evaluates 5-field cron expressions accurately", () => {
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
    expect(matchesCron("0 0 * * 0", sun0000)).toBe(true);
    expect(matchesCron("0 0 * * 1-5", sun0000)).toBe(false);

    // Invalid expressions fail closed
    expect(matchesCron("", wed0930)).toBe(false);
    expect(matchesCron("bad cron", wed0930)).toBe(false);
    expect(matchesCron("*/0 * * * *", wed0930)).toBe(false);
    expect(matchesCron("60 * * * *", wed0930)).toBe(false);
  });

  it("does NOT fire goals with loopSchedule=null on periodic schedule, fires matching cron once per minute, and supports runGoalNow", () => {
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

    const proj = store.createSpace({ actor: "test", name: "Alpha", color: "#6366f1" });

    // Goal 1: events-only (loopSchedule = null)
    const eventsOnlyGoal = store.createGoal({
      actor: "test",
      spaceId: proj.id,
      title: "Events Only Goal",
      loopEnabled: true,
      loopSchedule: null,
    });
    store.createCheck({
      actor: "test",
      goalId: eventsOnlyGoal.id,
      text: "Check A",
      decider: "human",
      verifierConfig: { kind: "none" },
    });

    // Goal 2: cron scheduled at :30 past 09:00
    const cronGoal = store.createGoal({
      actor: "test",
      spaceId: proj.id,
      title: "Morning Cron Goal",
      loopEnabled: true,
      loopSchedule: "30 9 * * *",
    });
    store.createCheck({
      actor: "test",
      goalId: cronGoal.id,
      text: "Check B",
      decider: "human",
      verifierConfig: { kind: "none" },
    });

    // Non-matching minute (09:29): neither goal fires!
    expect(goalLoop.evaluateScheduledGoals(new Date(2026, 3, 15, 9, 29, 0))).toBe(0);
    expect(enqueued).toHaveLength(0);

    // Matching minute (09:30): ONLY cronGoal fires (NOT eventsOnlyGoal)!
    expect(goalLoop.evaluateScheduledGoals(new Date(2026, 3, 15, 9, 30, 10))).toBe(1);
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]?.reason).toContain("Morning Cron Goal");

    // Same minute window (09:30:45): MUST NOT double-fire!
    expect(goalLoop.evaluateScheduledGoals(new Date(2026, 3, 15, 9, 30, 45))).toBe(0);
    expect(enqueued).toHaveLength(1);

    // Next day 09:30: fires again!
    expect(goalLoop.evaluateScheduledGoals(new Date(2026, 3, 16, 9, 30, 0))).toBe(1);
    expect(enqueued).toHaveLength(2);

    // Manual runGoalNow triggers immediate wake even for events-only goal!
    const manualRes = goalLoop.runGoalNow(eventsOnlyGoal.id);
    expect(manualRes.triggered).toBe(true);
    expect(enqueued).toHaveLength(3);
    expect(enqueued[2]?.immediate).toBe(true);
    expect(enqueued[2]?.reason).toContain("Events Only Goal");

    db.close();
  });
});
