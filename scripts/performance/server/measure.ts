import { performance } from "node:perf_hooks";

export interface TimingStats {
  readonly samples: number;
  readonly medianMs: number;
  readonly p95Ms: number;
  readonly minMs: number;
  readonly maxMs: number;
  readonly meanMs: number;
  readonly extra?: Record<string, number | string | boolean>;
}

// Preserve the server baseline's nearest-rank p95 and three decimal places.
function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function summarize(
  rawSamples: ReadonlyArray<number>,
  extra?: Record<string, number | string | boolean>,
): TimingStats {
  const sorted = [...rawSamples].sort((a, b) => a - b);
  const n = sorted.length;
  const mid = Math.floor(n / 2);
  const median = n % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  const p95Idx = Math.min(n - 1, Math.max(0, Math.ceil(n * 0.95) - 1));
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    samples: n,
    medianMs: round3(median),
    p95Ms: round3(sorted[p95Idx]!),
    minMs: round3(sorted[0]!),
    maxMs: round3(sorted[n - 1]!),
    meanMs: round3(sum / n),
    ...(extra ? { extra } : {}),
  };
}

export function measureSync(
  fn: () => void,
  samples: number,
  warmup: number,
  extra?: Record<string, number | string | boolean>,
): TimingStats {
  for (let i = 0; i < warmup; i++) fn();
  const times: number[] = [];
  for (let i = 0; i < samples; i++) {
    const start = performance.now();
    fn();
    times.push(performance.now() - start);
  }
  return summarize(times, extra);
}

export async function measureAsyncWithSetup<T>(
  setup: () => Promise<T> | T,
  fn: (ctx: T) => Promise<void>,
  teardown: (ctx: T) => Promise<void> | void,
  samples: number,
  warmup: number,
  extra?: Record<string, number | string | boolean>,
): Promise<TimingStats> {
  for (let i = 0; i < warmup; i++) {
    const ctx = await setup();
    try {
      await fn(ctx);
    } finally {
      await teardown(ctx);
    }
  }
  const times: number[] = [];
  for (let i = 0; i < samples; i++) {
    const ctx = await setup();
    try {
      const start = performance.now();
      await fn(ctx);
      times.push(performance.now() - start);
    } finally {
      await teardown(ctx);
    }
  }
  return summarize(times, extra);
}

export async function measureAsync(
  fn: () => Promise<void>,
  samples: number,
  warmup: number,
  extra?: Record<string, number | string | boolean>,
): Promise<TimingStats> {
  for (let i = 0; i < warmup; i++) await fn();
  const times: number[] = [];
  for (let i = 0; i < samples; i++) {
    const start = performance.now();
    await fn();
    times.push(performance.now() - start);
  }
  return summarize(times, extra);
}
