import * as Crypto from "node:crypto";
import * as Process from "node:process";
import { percentile } from "../shared/statistics.ts";
import type { FixtureSize } from "./fixtures.ts";

export interface TimingStats {
  readonly samples: number;
  readonly innerIterations: number;
  readonly medianMs: number;
  readonly p95Ms: number;
  readonly meanMs: number;
  readonly minMs: number;
  readonly maxMs: number;
  readonly iqrMs: number;
  readonly stddevMs: number;
  readonly opsPerSec: number;
  readonly outputHash: string;
}

export interface ScenarioMetrics extends TimingStats {
  readonly fixture: FixtureSize;
  readonly scenario: string;
  // The top-level timings are the warm steady-state results.
  readonly warmupIterations: number;
  readonly firstCallMs: number;
  readonly cold: TimingStats;
  readonly coldToWarmRatio: number;
  readonly cacheParityOk: boolean;
}

const TARGET_WARM_SAMPLE_MS = 8;

function roundMs(ms: number): number {
  return Math.round(ms * 10000) / 10000;
}

function computeTimingStats(
  timingsMs: ReadonlyArray<number>,
  innerIterations: number,
  outputHash: string,
): TimingStats {
  const sorted = [...timingsMs].sort((a, b) => a - b);
  const n = sorted.length;
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const medianMs = percentile(sorted, 0.5);
  const p25Ms = percentile(sorted, 0.25);
  const p75Ms = percentile(sorted, 0.75);
  const p95Ms = percentile(sorted, 0.95);
  const meanMs = n > 0 ? sum / n : 0;
  const minMs = sorted[0] ?? 0;
  const maxMs = sorted[n - 1] ?? 0;
  const variance =
    n > 1 ? sorted.reduce((acc, v) => acc + (v - meanMs) * (v - meanMs), 0) / (n - 1) : 0;
  const stddevMs = Math.sqrt(variance);
  return {
    samples: n,
    innerIterations,
    medianMs: roundMs(medianMs),
    p95Ms: roundMs(p95Ms),
    meanMs: roundMs(meanMs),
    minMs: roundMs(minMs),
    maxMs: roundMs(maxMs),
    iqrMs: roundMs(Math.max(0, p75Ms - p25Ms)),
    stddevMs: roundMs(stddevMs),
    opsPerSec: medianMs > 0 ? Math.round((1000 / medianMs) * 10) / 10 : 0,
    outputHash,
  };
}

export function hashValue(value: unknown): string {
  const json = JSON.stringify(value, (_key, val: unknown) => {
    if (typeof val === "number") {
      if (Object.is(val, -0)) return 0;
      if (!Number.isFinite(val)) return String(val);
    }
    return val;
  });
  return Crypto.createHash("sha256").update(json).digest("hex").slice(0, 16);
}

interface MeasureScenarioInput {
  readonly fixture: FixtureSize;
  readonly scenario: string;
  readonly warmSamples: number;
  readonly coldSamples: number;
  readonly warmupIterations: number;
  readonly minInnerIterations: number;
  readonly maxInnerIterations: number;
  readonly clearCaches: () => void;
  readonly runOne: (sampleIndex: number, innerIndex: number) => unknown;
  readonly extractParity?: ((result: unknown) => unknown) | undefined;
}

export function measureScenario(input: MeasureScenarioInput): {
  readonly metrics: ScenarioMetrics;
  readonly paritySample: unknown;
} {
  const {
    fixture,
    scenario,
    warmSamples,
    coldSamples,
    warmupIterations,
    minInnerIterations,
    maxInnerIterations,
    clearCaches,
    runOne,
    extractParity,
  } = input;

  // 1. Measure the very first un-warmed invocation with cleared caches.
  clearCaches();
  const firstStartNs = Process.hrtime.bigint();
  const firstResult = runOne(0, 0);
  const firstCallMs = Number(Process.hrtime.bigint() - firstStartNs) / 1e6;
  void firstResult;

  // 2. Warmup V8 JIT and estimate single-call latency for sub-ms batch calibration.
  let estimatedOpMs = firstCallMs;
  for (let w = 0; w < warmupIterations; w += 1) {
    const startNs = Process.hrtime.bigint();
    for (let i = 0; i < minInnerIterations; i += 1) {
      runOne(-(w + 1), i);
    }
    const elapsedMs = Number(Process.hrtime.bigint() - startNs) / 1e6;
    estimatedOpMs = elapsedMs / minInnerIterations;
  }

  const warmInnerIterations =
    maxInnerIterations <= minInnerIterations
      ? minInnerIterations
      : Math.max(
          minInnerIterations,
          Math.min(
            maxInnerIterations,
            Math.ceil(TARGET_WARM_SAMPLE_MS / Math.max(estimatedOpMs, 0.005)),
          ),
        );

  // 3. Cold-cache pass (JIT warm, module caches cleared outside the timer before each call).
  let coldParitySample: unknown = null;
  const coldTimingsMs: Array<number> = [];
  for (let c = 0; c < coldSamples; c += 1) {
    clearCaches();
    const startNs = Process.hrtime.bigint();
    const result = runOne(c, 0);
    const elapsedNs = Process.hrtime.bigint() - startNs;
    coldTimingsMs.push(Number(elapsedNs) / 1e6);
    if (c === 0) {
      coldParitySample = result;
    }
  }
  const coldOutputHash = hashValue(
    extractParity ? extractParity(coldParitySample) : coldParitySample,
  );
  const cold = computeTimingStats(coldTimingsMs, 1, coldOutputHash);

  // 4. Re-prime warm caches before measuring steady-state warm samples.
  runOne(-1, 0);

  // 5. Keep warm measurements at the top level so historical reports remain comparable.
  let warmParitySample: unknown = null;
  const warmTimingsMs: Array<number> = [];
  for (let s = 0; s < warmSamples; s += 1) {
    const startNs = Process.hrtime.bigint();
    let lastResult: unknown = null;
    for (let i = 0; i < warmInnerIterations; i += 1) {
      lastResult = runOne(s, i);
      if (s === 0 && i === 0) {
        warmParitySample = lastResult;
      }
    }
    const elapsedNs = Process.hrtime.bigint() - startNs;
    warmTimingsMs.push(Number(elapsedNs) / 1e6 / warmInnerIterations);
    void lastResult;
  }

  const outputHash = hashValue(extractParity ? extractParity(warmParitySample) : warmParitySample);
  const warm = computeTimingStats(warmTimingsMs, warmInnerIterations, outputHash);
  const coldToWarmRatio =
    warm.medianMs > 0 ? Math.round((cold.medianMs / warm.medianMs) * 100) / 100 : 0;

  return {
    metrics: {
      fixture,
      scenario,
      samples: warm.samples,
      innerIterations: warm.innerIterations,
      medianMs: warm.medianMs,
      p95Ms: warm.p95Ms,
      meanMs: warm.meanMs,
      minMs: warm.minMs,
      maxMs: warm.maxMs,
      opsPerSec: warm.opsPerSec,
      outputHash: warm.outputHash,
      warmupIterations,
      iqrMs: warm.iqrMs,
      stddevMs: warm.stddevMs,
      firstCallMs: roundMs(firstCallMs),
      cold,
      coldToWarmRatio,
      cacheParityOk: cold.outputHash === warm.outputHash,
    },
    paritySample: warmParitySample,
  };
}
