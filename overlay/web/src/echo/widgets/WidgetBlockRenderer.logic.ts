import type {
  WidgetAudioNode,
  WidgetAudioStation,
  WidgetTone,
  WidgetUiNode,
} from "@echo/contracts";

export interface KeyedItem<T> {
  readonly key: string;
  readonly item: T;
}

/**
 * Assigns deterministic, unique React keys derived strictly from item content (never array index),
 * disambiguating duplicate content keys with a `#2`, `#3`, ... suffix.
 */
export function assignStableKeys<T>(
  items: ReadonlyArray<T>,
  getBaseKey: (item: T) => string,
): ReadonlyArray<KeyedItem<T>> {
  const counts = new Map<string, number>();
  return items.map((item) => {
    const base = getBaseKey(item);
    const seen = (counts.get(base) ?? 0) + 1;
    counts.set(base, seen);
    return {
      key: seen === 1 ? base : `${base}#${seen}`,
      item,
    };
  });
}

export function widgetNodeKeySignature(node: WidgetUiNode): string {
  switch (node.type) {
    case "stack":
      return `stack:${node.direction}:${node.gap ?? "sm"}:${node.children.length}`;
    case "stat":
      return `stat:${node.label}`;
    case "kv":
      return `kv:${node.items[0]?.key ?? ""}:${node.items.length}`;
    case "list":
      return `list:${node.items[0]?.title ?? ""}:${node.items.length}`;
    case "timeline":
      return `timeline:${node.items[0]?.time ?? ""}:${node.items[0]?.title ?? ""}:${node.items.length}`;
    case "progress":
      return `progress:${node.label}`;
    case "chart":
      return `chart:${node.variant}:${node.unit ?? ""}:${node.values.length}`;
    case "audio":
      return `audio:${node.title}:${node.streamUrl}`;
    case "badge":
      return `badge:${node.label}:${node.tone}`;
    case "alert":
      return `alert:${node.tone}:${node.title}`;
    case "empty":
      return `empty:${node.message}`;
    case "button":
      return `button:${node.label}:${node.onPress.kind}`;
    case "table":
      return `table:${node.columns.join(",")}:${node.rows.length}`;
  }
}

/**
 * Validates that a URL uses strictly `http:` or `https:`.
 * Rejects `javascript:`, `data:`, `vbscript:`, `file:`, `ftp:`, and malformed URLs.
 */
export function parseSafeHttpUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

export function isSafeHttpUrl(rawUrl: string): boolean {
  return parseSafeHttpUrl(rawUrl) !== null;
}

/**
 * Validates that an audio stream URL uses strictly `https:` or `http:`.
 * Rejects `javascript:`, `data:`, `blob:`, `file:`, `ftp:`, and malformed URLs.
 */
export function parseSafeAudioUrl(rawUrl: string): string | null {
  return parseSafeHttpUrl(rawUrl);
}

export function isSafeAudioUrl(rawUrl: string): boolean {
  return parseSafeAudioUrl(rawUrl) !== null;
}

export interface ResolvedAudioStations {
  readonly defaultStreamUrl: string | null;
  readonly stations: ReadonlyArray<WidgetAudioStation>;
}

/**
 * Normalizes and sanitizes stations for an audio block, keeping only valid `http:`/`https:` URLs
 * and deduplicating by normalized stream URL.
 */
export function resolveAudioStations(node: WidgetAudioNode): ResolvedAudioStations {
  const safePrimary = parseSafeAudioUrl(node.streamUrl);
  const rawStations = node.stations ?? [];
  const seen = new Set<string>();
  const stations: Array<WidgetAudioStation> = [];

  for (const station of rawStations) {
    const safeUrl = parseSafeAudioUrl(station.streamUrl);
    const label = station.label.trim();
    if (!safeUrl || !label || seen.has(safeUrl)) continue;
    seen.add(safeUrl);
    stations.push({ label, streamUrl: safeUrl });
  }

  // Ensure the primary stream is selectable if multiple stations are provided and primary is distinct
  if (safePrimary && stations.length > 0 && !seen.has(safePrimary)) {
    stations.unshift({ label: node.title.trim() || "Default", streamUrl: safePrimary });
  }

  return {
    defaultStreamUrl: safePrimary ?? stations[0]?.streamUrl ?? null,
    stations,
  };
}

export function mapToneToAlertVariant(
  tone: WidgetTone,
): "default" | "info" | "success" | "warning" | "error" {
  switch (tone) {
    case "ok":
      return "success";
    case "warn":
      return "warning";
    case "bad":
      return "error";
    case "run":
      return "info";
    default:
      return "default";
  }
}

export function mapToneToBadgeVariant(
  tone: WidgetTone,
): "secondary" | "success" | "info" | "warning" | "error" {
  switch (tone) {
    case "ok":
      return "success";
    case "warn":
      return "warning";
    case "bad":
      return "error";
    case "run":
      return "info";
    default:
      return "secondary";
  }
}

export function statToneClass(tone: WidgetTone | undefined): string {
  switch (tone) {
    case "ok":
      return "text-success-foreground";
    case "warn":
      return "text-warning-foreground";
    case "bad":
      return "text-destructive-foreground";
    case "run":
      return "text-info-foreground";
    case "muted":
      return "text-muted-foreground";
    default:
      return "text-foreground";
  }
}

/**
 * Styles a stat delta pill strictly from explicit semantic `tone` (never guessing red from `-`,
 * since negative deltas like `-24ms` latency or `-3 errors` are often positive improvements).
 */
export function statDeltaToneClass(tone: WidgetTone | undefined): string {
  switch (tone) {
    case "ok":
      return "bg-success/12 text-success-foreground";
    case "warn":
      return "bg-warning/12 text-warning-foreground";
    case "bad":
      return "bg-destructive/12 text-destructive-foreground";
    case "run":
      return "bg-info/12 text-info-foreground";
    default:
      return "bg-secondary text-muted-foreground";
  }
}

export function formatChartValue(value: number, unit: string | undefined): string {
  const formatted = Number.isInteger(value)
    ? value.toLocaleString("en-US")
    : value.toLocaleString("en-US", { maximumFractionDigits: 2 });
  if (!unit) return formatted;
  if (unit === "$" || unit === "€" || unit === "£") {
    return `${unit}${formatted}`;
  }
  return `${formatted} ${unit}`;
}

export interface ChartBarRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly value: number;
  readonly isNegative: boolean;
}

export interface ChartBarGeometry {
  readonly zeroY: number;
  readonly hasNegative: boolean;
  readonly bars: ReadonlyArray<ChartBarRect>;
}

/**
 * Computes bar geometry anchored to the true zero baseline so negative bars extend downward
 * from `zeroY` and positive bars extend upward from `zeroY`.
 */
export function computeBarGeometry(
  values: ReadonlyArray<number>,
  width: number,
  height: number,
  padY: number,
): ChartBarGeometry {
  if (values.length === 0) {
    return { zeroY: height - padY, hasNegative: false, bars: [] };
  }

  const count = values.length;
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const hasNegative = minVal < 0;
  const domainMin = Math.min(0, minVal);
  const domainMax = Math.max(0, maxVal);
  const domainSpan = domainMax - domainMin;
  const usableHeight = Math.max(1, height - padY * 2);

  const zeroY =
    domainSpan === 0
      ? height - padY
      : padY + ((domainMax - 0) / domainSpan) * usableHeight;

  const gap = count > 20 ? 2 : 4;
  const barWidth = Math.max(3, (width - gap * (count - 1)) / count);

  const bars: Array<ChartBarRect> = values.map((val, idx) => {
    const x = idx * (barWidth + gap);
    if (domainSpan === 0 || val === 0) {
      return {
        x,
        y: Math.max(padY, zeroY - 2),
        width: barWidth,
        height: 2,
        value: val,
        isNegative: false,
      };
    }

    const rawHeight = (Math.abs(val) / domainSpan) * usableHeight;
    const barHeight = Math.max(2, rawHeight);
    if (val > 0) {
      return {
        x,
        y: zeroY - barHeight,
        width: barWidth,
        height: barHeight,
        value: val,
        isNegative: false,
      };
    }
    return {
      x,
      y: zeroY,
      width: barWidth,
      height: barHeight,
      value: val,
      isNegative: true,
    };
  });

  return { zeroY, hasNegative, bars };
}
