export interface NumericSummary {
  readonly count: number;
  readonly min: number;
  readonly median: number;
  readonly p95: number;
  readonly max: number;
  readonly mean: number;
  readonly samples: readonly number[];
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const clamped = Math.max(0, Math.min(1, p));
  const index = clamped * (sorted.length - 1);
  const low = Math.floor(index);
  const high = Math.ceil(index);
  if (low === high) return sorted[low]!;
  const weight = index - low;
  return sorted[low]! * (1 - weight) + sorted[high]! * weight;
}

export function summarizeNumbers(rawSamples: readonly number[]): NumericSummary {
  const samples = rawSamples.filter((n) => Number.isFinite(n)).map(round2);
  if (samples.length === 0) {
    return { count: 0, min: 0, median: 0, p95: 0, max: 0, mean: 0, samples: [] };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, value) => acc + value, 0);
  return {
    count: sorted.length,
    min: round2(sorted[0]!),
    median: round2(percentile(sorted, 0.5)),
    p95: round2(percentile(sorted, 0.95)),
    max: round2(sorted[sorted.length - 1]!),
    mean: round2(sum / sorted.length),
    samples,
  };
}
