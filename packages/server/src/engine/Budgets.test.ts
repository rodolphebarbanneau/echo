import {
  DEFAULT_ROOT_BUDGETS,
  DEFAULT_SPACE_BUDGETS,
  type EnvironmentId,
  type ThreadId,
  type WakeId,
} from "@echo/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { epochMillis, isoAt } from "../time.ts";
import { Budgets } from "./Budgets.ts";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function fixture() {
  const db = new OrchestrationDatabase(":memory:");
  cleanups.push(() => db.close());
  const store = new OrchestrationStore(db, new ChangeFeed());
  const budgets = new Budgets(store);
  const space = store.createSpace({ actor: "test", name: "Core", color: "#3b82f6" });
  return { store, budgets, space };
}

describe("Budgets (off by default with selective opt-in)", () => {
  it("shows actual usage and waits until both rolling windows have a slot", () => {
    const { store, budgets, space } = fixture();
    const now = epochMillis();
    const minute = 60_000;
    const policy = {
      budgets: { ...DEFAULT_SPACE_BUDGETS, orchestratorRunsPerHour: 1, orchestratorRunsPerDay: 2 },
    };
    for (const age of [1430, 5]) {
      store.saveWake("test", {
        id: `wake_${age}` as WakeId,
        spaceId: space.id,
        reason: "Update",
        eventIds: [],
        status: "settled",
        orchestratorThreadId: null,
        runId: null,
        toolCalls: 1,
        createdAt: isoAt(now - age * minute),
        settledAt: isoAt(now - age * minute),
      });
    }
    const nextSlot = { limitKind: "hourly", retryAt: now + 55 * minute + 1 };
    expect(budgets.checkWakeBudget(space.id, policy, now)).toMatchObject({
      ok: false,
      ...nextSlot,
    });
    expect(budgets.workSummary(space.id, policy, now).wakeUsage).toEqual({
      hourCount: 1,
      hourLimit: 1,
      dayCount: 2,
      dayLimit: 2,
      nextSlot,
    });
    expect(budgets.checkWakeBudget(space.id, policy, nextSlot.retryAt)).toEqual({ ok: true });
    expect(
      budgets.workSummary(space.id, { budgets: DEFAULT_SPACE_BUDGETS }, now).wakeUsage,
    ).toEqual({
      hourCount: 1,
      hourLimit: null,
      dayCount: 2,
      dayLimit: null,
      nextSlot: null,
    });
  });

  it("leaves all Space and Root budgets off by default", () => {
    const { store, budgets, space } = fixture();
    const policy = store.getPolicy(space.id)!;
    expect(policy.budgets).toEqual(DEFAULT_SPACE_BUDGETS);
    expect(policy.reviewMaxRounds).toBeNull();
    expect(store.getRootBudgets()).toEqual(DEFAULT_ROOT_BUDGETS);

    const now = epochMillis();
    for (let i = 0; i < 200; i += 1) {
      store.saveWake("test", {
        id: `wake_space_${i}` as WakeId,
        spaceId: space.id,
        reason: "burst",
        eventIds: [],
        status: "settled",
        orchestratorThreadId: null,
        runId: null,
        toolCalls: 0,
        createdAt: isoAt(now - i * 1000),
        settledAt: isoAt(now - i * 1000),
      });
      store.saveWake("test", {
        id: `wake_root_${i}` as WakeId,
        spaceId: null,
        reason: "root burst",
        eventIds: [],
        status: "settled",
        orchestratorThreadId: null,
        runId: null,
        toolCalls: 0,
        createdAt: isoAt(now - i * 1000),
        settledAt: isoAt(now - i * 1000),
      });
    }
    store.upsertManagedThread("test", {
      environmentId: "env_1" as EnvironmentId,
      threadId: "thr_1" as ThreadId,
      spaceId: space.id,
      launchedByEcho: true,
      managed: true,
      purpose: "work",
      autoFollowUps: 500,
      reviewRound: 0,
    });

    expect(budgets.checkWakeBudget(space.id, policy, now)).toEqual({ ok: true });
    expect(budgets.checkWakeBudget(null, { budgets: store.getRootBudgets() }, now)).toEqual({
      ok: true,
    });
    expect(
      budgets.checkFollowUpBudget("env_1" as EnvironmentId, "thr_1" as ThreadId, policy),
    ).toEqual({ ok: true });
    expect(budgets.checkToolCallBudget(10_000, policy)).toEqual({ ok: true });
    expect(budgets.checkToolCallBudget(10_000, { budgets: store.getRootBudgets() })).toEqual({
      ok: true,
    });

    expect(budgets.getRemainingBudgets(space.id, policy, now)).toEqual({
      orchestratorRunsRemainingThisHour: null,
      orchestratorRunsRemainingToday: null,
      maxAutoFollowUpsWithoutProgress: null,
      maxToolCallsPerRun: null,
    });
    expect(budgets.getRemainingBudgets(null, { budgets: store.getRootBudgets() }, now)).toEqual({
      orchestratorRunsRemainingThisHour: null,
      orchestratorRunsRemainingToday: null,
      maxAutoFollowUpsWithoutProgress: null,
      maxToolCallsPerRun: null,
    });
  });

  it("enforces only opted-in limits and supports arbitrary positive safe integers", () => {
    const { store, budgets, space } = fixture();
    const now = epochMillis();
    store.saveWake("test", {
      id: "wake_1" as WakeId,
      spaceId: space.id,
      reason: "one",
      eventIds: [],
      status: "settled",
      orchestratorThreadId: null,
      runId: null,
      toolCalls: 0,
      createdAt: isoAt(now - 10_000),
      settledAt: isoAt(now - 9_000),
    });
    store.upsertManagedThread("test", {
      environmentId: "env_1" as EnvironmentId,
      threadId: "thr_1" as ThreadId,
      spaceId: space.id,
      launchedByEcho: true,
      managed: true,
      purpose: "work",
      autoFollowUps: 30,
      reviewRound: 0,
    });

    const hourlyOnly = store.updatePolicy("user", space.id, {
      budgets: { ...DEFAULT_SPACE_BUDGETS, orchestratorRunsPerHour: 1 },
    });
    expect(budgets.checkWakeBudget(space.id, hourlyOnly, now)).toMatchObject({
      ok: false,
      limitKind: "hourly",
    });
    expect(budgets.getRemainingBudgets(space.id, hourlyOnly, now)).toEqual({
      orchestratorRunsRemainingThisHour: 0,
      orchestratorRunsRemainingToday: null,
      maxAutoFollowUpsWithoutProgress: null,
      maxToolCallsPerRun: null,
    });

    const highLimits = store.updatePolicy("user", space.id, {
      budgets: {
        orchestratorRunsPerHour: 10_000,
        orchestratorRunsPerDay: 500_000,
        maxAutoFollowUpsWithoutProgress: 30,
        maxToolCallsPerRun: 1000,
      },
    });
    expect(budgets.checkWakeBudget(space.id, highLimits, now)).toEqual({ ok: true });
    expect(budgets.getRemainingBudgets(space.id, highLimits, now)).toEqual({
      orchestratorRunsRemainingThisHour: 9_999,
      orchestratorRunsRemainingToday: 499_999,
      maxAutoFollowUpsWithoutProgress: 30,
      maxToolCallsPerRun: 1000,
    });
    expect(
      budgets.checkFollowUpBudget("env_1" as EnvironmentId, "thr_1" as ThreadId, highLimits),
    ).toMatchObject({ ok: false, limitKind: "follow_up" });
    expect(budgets.checkToolCallBudget(999, highLimits)).toEqual({ ok: true });
    expect(budgets.checkToolCallBudget(1000, highLimits)).toMatchObject({
      ok: false,
      limitKind: "tool_calls",
    });

    // Turning back off immediately lifts enforcement.
    const turnedOff = store.updatePolicy("user", space.id, {
      budgets: { ...DEFAULT_SPACE_BUDGETS },
    });
    expect(
      budgets.checkFollowUpBudget("env_1" as EnvironmentId, "thr_1" as ThreadId, turnedOff),
    ).toEqual({ ok: true });
    expect(budgets.checkToolCallBudget(1000, turnedOff)).toEqual({ ok: true });

    // Root opt-in budgets apply only to Root wakes/tool calls.
    store.saveWake("test", {
      id: "wake_root_1" as WakeId,
      spaceId: null,
      reason: "root",
      eventIds: [],
      status: "settled",
      orchestratorThreadId: null,
      runId: null,
      toolCalls: 0,
      createdAt: isoAt(now - 5_000),
      settledAt: isoAt(now - 4_000),
    });
    const rootBudgets = store.setRootBudgets("user", {
      orchestratorRunsPerHour: null,
      orchestratorRunsPerDay: 1,
      maxToolCallsPerRun: 500,
    });
    expect(budgets.checkWakeBudget(null, { budgets: rootBudgets }, now)).toMatchObject({
      ok: false,
      limitKind: "daily",
    });
    expect(budgets.checkToolCallBudget(500, { budgets: rootBudgets })).toMatchObject({
      ok: false,
      limitKind: "tool_calls",
    });
    expect(budgets.getRemainingBudgets(null, { budgets: rootBudgets }, now)).toEqual({
      orchestratorRunsRemainingThisHour: null,
      orchestratorRunsRemainingToday: 0,
      maxAutoFollowUpsWithoutProgress: null,
      maxToolCallsPerRun: 500,
    });

    store.setRootBudgets("user", { ...DEFAULT_ROOT_BUDGETS });
    const resetRoot = { budgets: store.getRootBudgets() };
    expect(store.getSnapshot().rootBudgets).toEqual(DEFAULT_ROOT_BUDGETS);
    expect(budgets.checkWakeBudget(null, resetRoot, now)).toEqual({ ok: true });
    expect(budgets.checkToolCallBudget(500, resetRoot)).toEqual({ ok: true });
  });
});
