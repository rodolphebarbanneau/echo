import {
  resolveSidebarRowLines,
  type SidebarRowLayout,
} from "@t3tools/client-runtime/thread-row-layout";
import { LINES } from "./layout";
import type { OutlineRow } from "./outline";

export const ACTION_QUEUE_VIRTUALIZE_THRESHOLD = 40;
export const ACTION_QUEUE_OVERSCAN = 12;
export const ACTION_QUEUE_HYSTERESIS = 5;
export const ACTION_QUEUE_DEFAULT_INITIAL_COUNT = 28;
const MAX_WINDOW_SLACK = 8;

export interface WindowRange {
  readonly start: number;
  readonly end: number;
}

export function shouldVirtualizeOutline(actions: boolean, count: number): boolean {
  return actions && count > ACTION_QUEUE_VIRTUALIZE_THRESHOLD;
}

export function sameWindowRange(a: WindowRange, b: WindowRange): boolean {
  return a.start === b.start && a.end === b.end;
}

export function initialOutlineWindow(
  count: number,
  anchorIndex: number | null,
  overscan = ACTION_QUEUE_OVERSCAN,
  initialCount = ACTION_QUEUE_DEFAULT_INITIAL_COUNT,
): WindowRange {
  if (count <= ACTION_QUEUE_VIRTUALIZE_THRESHOLD) {
    return { start: 0, end: count };
  }
  if (anchorIndex !== null && anchorIndex >= 0 && anchorIndex < count) {
    const start = Math.max(0, anchorIndex - overscan);
    const end = Math.min(count, anchorIndex + initialCount);
    return { start, end };
  }
  return { start: 0, end: Math.min(count, initialCount) };
}

export function clampOutlineWindow(
  current: WindowRange,
  count: number,
  anchorIndex: number | null,
  overscan = ACTION_QUEUE_OVERSCAN,
  initialCount = ACTION_QUEUE_DEFAULT_INITIAL_COUNT,
): WindowRange {
  if (count <= ACTION_QUEUE_VIRTUALIZE_THRESHOLD) {
    return { start: 0, end: count };
  }
  const start = Math.max(0, Math.min(current.start, count));
  const end = Math.max(start, Math.min(current.end, count));
  const minInitial = Math.min(count, initialCount);
  if (end - start === 0 || (start === 0 && end < minInitial)) {
    return initialOutlineWindow(count, anchorIndex, overscan, initialCount);
  }
  return start === current.start && end === current.end ? current : { start, end };
}

/** Range covering the dragged row, plus all descendants when dragging a group heading. */
export function dragBlockRange(
  rows: readonly OutlineRow[],
  activeKey: string | null,
): WindowRange | null {
  if (!activeKey) return null;
  const index = rows.findIndex((row) => row.key === activeKey);
  if (index < 0) return null;
  const row = rows[index]!;
  let end = index + 1;
  if (row.group !== null) {
    while (end < rows.length && rows[end]!.depth > row.depth) {
      end += 1;
    }
  }
  return { start: index, end };
}

export function needsImmediateHydration(
  window: WindowRange,
  visibleStart: number,
  visibleEnd: number,
): boolean {
  return visibleEnd > visibleStart && (visibleStart < window.start || visibleEnd > window.end);
}

/** O(log N) lookup of rows intersecting `[viewTop, viewBottom]` in list-relative coordinates. */
export function findVisibleRowRange(
  count: number,
  viewTop: number,
  viewBottom: number,
  readTop: (index: number) => number,
  readHeight: (index: number) => number,
): WindowRange {
  if (count <= 0 || viewBottom <= viewTop) {
    return { start: 0, end: 0 };
  }
  let low = 0;
  let high = count;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (readTop(mid) + readHeight(mid) <= viewTop) low = mid + 1;
    else high = mid;
  }
  const start = low;
  low = start;
  high = count;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (readTop(mid) < viewBottom) low = mid + 1;
    else high = mid;
  }
  return { start, end: low };
}

/**
 * Computes the contiguous hydrated & sortable slice around the visible viewport.
 * Retains the previous window unchanged while both margins stay above `hysteresis`
 * so steady wheel scrolling causes zero React re-renders between chunk shifts.
 */
export function computeOutlineWindow(input: {
  readonly rows: readonly OutlineRow[];
  readonly visibleStart: number;
  readonly visibleEnd: number;
  readonly previous: WindowRange | null;
  readonly pinnedRange: WindowRange | null;
  readonly overscan?: number;
  readonly hysteresis?: number;
}): WindowRange {
  const {
    rows,
    previous,
    pinnedRange,
    overscan = ACTION_QUEUE_OVERSCAN,
    hysteresis = ACTION_QUEUE_HYSTERESIS,
  } = input;
  const count = rows.length;
  if (count <= ACTION_QUEUE_VIRTUALIZE_THRESHOLD) {
    return { start: 0, end: count };
  }
  const visibleStart = Math.max(0, Math.min(input.visibleStart, count));
  const visibleEnd = Math.max(visibleStart, Math.min(input.visibleEnd, count));
  const visibleSpan = Math.max(1, visibleEnd - visibleStart);
  const maxKeptSpan = visibleSpan + overscan * 2 + MAX_WINDOW_SLACK;

  if (
    previous !== null &&
    pinnedRange === null &&
    previous.start >= 0 &&
    previous.end <= count &&
    previous.start < previous.end &&
    previous.end - previous.start <= maxKeptSpan
  ) {
    const topOk = previous.start === 0 || visibleStart - previous.start >= hysteresis;
    const bottomOk = previous.end >= count || previous.end - visibleEnd >= hysteresis;
    if (topOk && bottomOk) {
      return previous;
    }
  }

  let start = Math.max(0, visibleStart - overscan);
  let end = Math.min(count, Math.max(visibleEnd + overscan, start + 1));
  if (visibleStart === count && visibleEnd === count) {
    start = Math.max(0, count - overscan);
    end = count;
  }
  if (pinnedRange !== null) {
    start = Math.min(start, Math.max(0, pinnedRange.start));
    end = Math.max(end, Math.min(count, pinnedRange.end));
  }
  // Never end a contiguous sortable slice directly on a group heading whose first
  // child is one slot past the edge, so sorting strategy never treats it as empty.
  if (end > start && end < count) {
    const tail = rows[end - 1];
    const next = rows[end];
    if (tail && tail.group !== null && next?.parent === tail.key) {
      end += 1;
    }
  }
  if (previous !== null && previous.start === start && previous.end === end) {
    return previous;
  }
  return { start, end };
}

export function actionRowLayoutSignature(layout: SidebarRowLayout): string {
  const serialize = (tokens: SidebarRowLayout["top"]) =>
    tokens.map((token) => (token.form ? `${token.id}:${token.form}` : token.id)).join(",");
  return `${serialize(layout.top)}|${serialize(layout.middle)}|${serialize(layout.bottom)}|${layout.keepLines.join(",")}`;
}

export type ActionHeightBucket =
  | "group"
  | "card:due"
  | "card:plain"
  | "grouped:due"
  | "grouped:plain";

export function actionHeightBucket(
  isGroup: boolean,
  grouped: boolean,
  hasDue: boolean,
): ActionHeightBucket {
  if (isGroup) return "group";
  if (grouped) return hasDue ? "grouped:due" : "grouped:plain";
  return hasDue ? "card:due" : "card:plain";
}

/**
 * Mirrors SidebarFields / ActionFields line geometry (in rem + card border) so offscreen
 * shells reserve the rendered height on frame 0 before live DOM measurement runs.
 */
export function estimateActionCardHeightPx(
  layout: SidebarRowLayout,
  options: {
    readonly grouped: boolean;
    readonly hasDue: boolean;
    readonly rootFontSize?: number;
  },
): number {
  const rootFontSize = options.rootFontSize ?? 16;
  const titleLine =
    LINES.find((line) => layout[line].some((item) => item.id === "title")) ?? "middle";
  const resolved = resolveSidebarRowLines({
    lines: layout,
    titleLine,
    keepLines: layout.keepLines,
    hasContent: (item) => (item.id === "due" ? options.hasDue : true),
  });
  let rem = 0.75; // ROW py-1.5 (0.375rem top + 0.375rem bottom)
  let visibleLines = 0;
  for (const line of LINES) {
    const tokens = resolved[line];
    if (!tokens) continue;
    visibleLines += 1;
    if (line === titleLine) {
      const titleToken = tokens.find((token) => token.id === "title");
      rem += titleToken?.form === "wrap" && layout.keepLines.length > 0 ? 2.5 : 1.25;
    } else if (line === "top") {
      // ActionFields passes snooze=true so top line uses min-h-5.
      rem += 1.25;
    } else {
      rem += 1;
    }
  }
  if (visibleLines > 1) {
    rem += (visibleLines - 1) * 0.125; // gap-0.5
  }
  const borderPx = options.grouped ? 0 : 2;
  return Math.round(rem * rootFontSize + borderPx);
}

export function estimateGroupHeadingHeightPx(rootFontSize = 16): number {
  return Math.round(2.25 * rootFontSize); // OutlineGroup h-9
}

export interface RowHeightSnapshot {
  readonly signature: string;
  readonly width: number;
  readonly fontSize: number;
  readonly byKey: ReadonlyMap<string, number>;
  readonly defaults: ReadonlyMap<ActionHeightBucket, number>;
}

export function createRowHeightSnapshot(
  signature: string,
  width = 0,
  fontSize = 16,
): RowHeightSnapshot {
  return {
    signature,
    width,
    fontSize,
    byKey: new Map(),
    defaults: new Map(),
  };
}

export function lookupRowHeight(
  snapshot: RowHeightSnapshot,
  signature: string,
  key: string,
  bucket: ActionHeightBucket,
  fallback: number,
): number {
  if (snapshot.signature !== signature) return fallback;
  return snapshot.byKey.get(key) ?? snapshot.defaults.get(bucket) ?? fallback;
}

export function mergeMeasuredRowHeights(
  snapshot: RowHeightSnapshot,
  context: {
    readonly signature: string;
    readonly width: number;
    readonly fontSize: number;
  },
  measurements: ReadonlyArray<{
    readonly key: string;
    readonly bucket: ActionHeightBucket;
    readonly height: number;
    readonly fallback: number;
  }>,
): RowHeightSnapshot {
  const hasStoredHeights = snapshot.byKey.size > 0 || snapshot.defaults.size > 0;
  const contextChanged =
    snapshot.signature !== context.signature ||
    (snapshot.width > 0 && Math.abs(snapshot.width - context.width) > 1) ||
    Math.abs(snapshot.fontSize - context.fontSize) > 0.25;
  const baseByKey = contextChanged ? new Map<string, number>() : snapshot.byKey;
  const baseDefaults = contextChanged ? new Map<ActionHeightBucket, number>() : snapshot.defaults;

  let changed = contextChanged && hasStoredHeights;
  let nextByKey: Map<string, number> | null = null;
  let nextDefaults: Map<ActionHeightBucket, number> | null = null;

  // First settle bucket baselines using the minimum measured height per bucket in this batch
  // (matches single-line height so a wrapped row never inflates the unmeasured baseline).
  const minByBucket = new Map<ActionHeightBucket, { height: number; fallback: number }>();
  for (const item of measurements) {
    if (item.height <= 0) continue;
    const existing = minByBucket.get(item.bucket);
    if (!existing || item.height < existing.height) {
      minByBucket.set(item.bucket, { height: item.height, fallback: item.fallback });
    }
  }
  for (const [bucket, { height, fallback }] of minByBucket) {
    const currentDefault = (nextDefaults ?? baseDefaults).get(bucket);
    if (currentDefault === undefined) {
      if (height !== fallback) {
        nextDefaults ??= new Map(baseDefaults);
        nextDefaults.set(bucket, height);
        changed = true;
      }
    } else if (height < currentDefault) {
      nextDefaults ??= new Map(baseDefaults);
      nextDefaults.set(bucket, height);
      changed = true;
    }
  }

  // Only store per-key overrides when a row diverges from its bucket baseline (e.g. wrapped title).
  for (const item of measurements) {
    if (item.height <= 0) continue;
    const baseline = (nextDefaults ?? baseDefaults).get(item.bucket) ?? item.fallback;
    const byKey = nextByKey ?? baseByKey;
    const prevKey = byKey.get(item.key);
    if (item.height === baseline) {
      if (prevKey !== undefined) {
        nextByKey ??= new Map(baseByKey);
        nextByKey.delete(item.key);
        changed = true;
      }
    } else if (prevKey !== item.height) {
      nextByKey ??= new Map(baseByKey);
      nextByKey.set(item.key, item.height);
      changed = true;
    }
  }

  if (!changed) return snapshot;
  return {
    signature: context.signature,
    width: context.width,
    fontSize: context.fontSize,
    byKey: nextByKey ?? baseByKey,
    defaults: nextDefaults ?? baseDefaults,
  };
}
