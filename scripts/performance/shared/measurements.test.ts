import assert from "node:assert/strict";
import { test } from "node:test";
import { addPickerOptions, scaleOrbit, scaleQueue } from "../client/snapshots.ts";
import { measureScenario } from "../orbit/measure.ts";
import { measureAsyncWithSetup } from "../server/measure.ts";
import { summarizeNumbers } from "./statistics.ts";

test("client summaries interpolate percentiles while preserving the original sample order", () => {
  const values = [10, 0, Number.NaN, 5, Infinity];
  assert.deepEqual(summarizeNumbers(values), {
    count: 3,
    min: 0,
    median: 5,
    p95: 9.5,
    max: 10,
    mean: 5,
    samples: [10, 0, 5],
  });
});

test("synthetic queues, Orbit and pickers scale the seeded data deterministically", () => {
  const snapshot = {
    spaces: [{ id: "s1" }],
    goals: [{ id: "g1", createdAt: "2026-01-01" }],
    actions: [{ id: "a1", status: "open" }],
  };
  scaleQueue(snapshot, 0);
  assert.equal(snapshot.actions[0]?.id, "a1");
  scaleQueue(snapshot, 50);
  assert.equal(snapshot.actions.length, 50);
  assert.equal(snapshot.actions[49]?.id, "act_perf_0049");
  scaleOrbit(snapshot, 6);
  assert.equal(snapshot.spaces.length, 6);
  assert.equal(snapshot.goals.length, 6);
  assert.equal(snapshot.actions.length, 65);
  addPickerOptions(snapshot, "s1");
  assert.equal(snapshot.spaces.length, 86);
  assert.equal(snapshot.goals.length, 86);
  assert.equal(snapshot.goals.at(-1)?.id, "goal_perf_80");
});

test("Orbit hashes the first result of each pass and clears caches outside warm samples", () => {
  let clears = 0;
  let calls = 0;
  const { metrics, paritySample } = measureScenario({
    fixture: "small",
    scenario: "sample",
    warmSamples: 3,
    coldSamples: 2,
    warmupIterations: 1,
    minInnerIterations: 2,
    maxInnerIterations: 2,
    clearCaches: () => {
      clears += 1;
    },
    runOne: (sample, inner) => {
      calls += 1;
      return [sample, inner];
    },
  });
  assert.equal(clears, 3);
  assert.equal(calls, 1 + 2 + 2 + 1 + 6);
  assert.deepEqual(paritySample, [0, 0]);
  assert.equal(metrics.samples, 3);
  assert.equal(metrics.cold.samples, 2);
  assert.equal(metrics.cacheParityOk, true);
});

test("server samples tear down their own fixture, even if a measurement rejects", async () => {
  const closed: number[] = [];
  let created = 0;
  await assert.rejects(
    measureAsyncWithSetup(
      () => ++created,
      async (id) => {
        if (id === 3) throw new Error("failed sample");
      },
      (id) => {
        closed.push(id);
      },
      3,
      1,
    ),
    /failed sample/,
  );
  assert.deepEqual(closed, [1, 2, 3]);
});
