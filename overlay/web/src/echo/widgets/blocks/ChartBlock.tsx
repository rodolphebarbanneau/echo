import type { WidgetChartNode } from "@echo/contracts";
import { useState, type KeyboardEvent } from "react";
import { cn } from "../../t3";
import {
  assignStableKeys,
  computeBarGeometry,
  formatChartValue,
} from "../WidgetBlockRenderer.logic";

export function ChartBlock({ node }: { readonly node: WidgetChartNode }) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  if (node.values.length === 0) {
    return (
      <p className="border-t border-border py-3 text-xs text-muted-foreground">No chart data.</p>
    );
  }

  const values = node.values;
  const labels = node.labels ?? [];
  const count = values.length;
  const keyedPoints = assignStableKeys(
    values.map((value, pos) => ({ value, label: labels[pos] ?? "" })),
    (point) => `${point.label}\0${point.value}`,
  );
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const range = maxVal - minVal;
  const isFlat = range === 0;

  const width = 320;
  const height = node.variant === "sparkline" ? 56 : 120;
  const padY = node.variant === "sparkline" ? 6 : 12;

  const activeIdx = hoveredIdx !== null && hoveredIdx < count ? hoveredIdx : null;
  const activeVal = activeIdx !== null ? values[activeIdx]! : null;
  const activeLabel = activeIdx !== null ? labels[activeIdx] : undefined;

  const startAxisLabel = labels[0];
  const midAxisLabel =
    count >= 5 && labels[Math.floor(count / 2)] ? labels[Math.floor(count / 2)] : undefined;
  const endAxisLabel = count > 1 ? labels[count - 1] : undefined;
  const hasAxisLabels = Boolean(startAxisLabel || endAxisLabel);

  const handleChartKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      setHoveredIdx((prev) => (prev === null ? count - 1 : Math.max(0, prev - 1)));
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      setHoveredIdx((prev) => (prev === null ? 0 : Math.min(count - 1, prev + 1)));
    } else if (event.key === "Home") {
      event.preventDefault();
      setHoveredIdx(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setHoveredIdx(count - 1);
    } else if (event.key === "Escape") {
      setHoveredIdx(null);
    }
  };

  const readoutBadge =
    activeIdx !== null && activeVal !== null ? (
      <div className="pointer-events-none absolute top-1 right-1 z-20 rounded-md border border-border bg-popover px-2 py-0.5 text-2xs font-medium whitespace-nowrap text-popover-foreground shadow-sm tabular-nums">
        {activeLabel ? (
          <span className="mr-1.5 text-muted-foreground">{activeLabel}</span>
        ) : null}
        <span>{formatChartValue(activeVal, node.unit)}</span>
      </div>
    ) : null;

  if (node.variant === "bar") {
    const geometry = computeBarGeometry(values, width, height, padY);
    const keyedBars = geometry.bars.map((bar, pos) => ({
      bar,
      key: `bar-${keyedPoints[pos]?.key ?? bar.x}`,
    }));

    return (
      <div className="space-y-1.5">
        <div
          tabIndex={0}
          role="img"
          aria-label={
            activeIdx !== null && activeVal !== null
              ? `${activeLabel ? `${activeLabel}: ` : ""}${formatChartValue(activeVal, node.unit)}`
              : node.unit
                ? `Bar chart (${node.unit})`
                : "Bar chart"
          }
          className="relative w-full rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          style={{ height: `${height}px` }}
          onFocus={() => setHoveredIdx((prev) => prev ?? count - 1)}
          onBlur={() => setHoveredIdx(null)}
          onMouseLeave={() => setHoveredIdx(null)}
          onKeyDown={handleChartKeyDown}
        >
          {/* Hover/focus value readout stays strictly inside the chart's top-right bounds */}
          {readoutBadge}

          {/* True zero baseline when negative values exist */}
          {geometry.hasNegative ? (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 h-px bg-border"
              style={{ top: `${(geometry.zeroY / height) * 100}%` }}
            />
          ) : null}

          {/* CSS-positioned bars keep crisp 2px corner radii at every container width (s / l / xl) */}
          <div aria-hidden="true" className="pointer-events-none absolute inset-0">
            {keyedBars.map(({ bar, key }, idx) => {
              const isHovered = activeIdx === idx;
              return (
                <span
                  key={key}
                  className={cn(
                    "absolute transition-opacity duration-100",
                    bar.isNegative ? "rounded-b-[2px]" : "rounded-t-[2px]",
                    isHovered
                      ? bar.isNegative
                        ? "bg-destructive"
                        : "bg-primary"
                      : activeIdx !== null
                        ? bar.isNegative
                          ? "bg-destructive/30"
                          : "bg-foreground/25"
                        : bar.isNegative
                          ? "bg-destructive/70"
                          : "bg-foreground/65",
                  )}
                  style={{
                    left: `${(bar.x / width) * 100}%`,
                    width: `${(bar.width / width) * 100}%`,
                    top: `${(bar.y / height) * 100}%`,
                    height: `${(bar.height / height) * 100}%`,
                  }}
                />
              );
            })}
          </div>

          {/* Invisible column hit targets for smooth hover scrubbing */}
          <div className="absolute inset-0 flex">
            {keyedPoints.map(({ key }, idx) => (
              <div
                key={`hit-${key}`}
                className="h-full flex-1 cursor-crosshair"
                onMouseEnter={() => setHoveredIdx(idx)}
              />
            ))}
          </div>
        </div>

        {hasAxisLabels ? (
          <div className="flex items-center justify-between text-2xs text-muted-foreground tabular-nums">
            <span>{startAxisLabel ?? ""}</span>
            {midAxisLabel ? <span>{midAxisLabel}</span> : null}
            <span>{endAxisLabel ?? ""}</span>
          </div>
        ) : node.unit ? (
          <div className="flex items-center justify-between text-2xs text-muted-foreground tabular-nums">
            <span>{formatChartValue(minVal, node.unit)}</span>
            <span>{formatChartValue(maxVal, node.unit)}</span>
          </div>
        ) : null}
      </div>
    );
  }

  const xAt = (idx: number) => (count === 1 ? width / 2 : (idx / (count - 1)) * width);
  const yAt = (val: number) =>
    isFlat ? height / 2 : padY + (1 - (val - minVal) / range) * (height - padY * 2);

  const linePath = values
    .map((val, idx) => `${idx === 0 ? "M" : "L"}${xAt(idx).toFixed(2)} ${yAt(val).toFixed(2)}`)
    .join(" ");
  const areaPath = count === 1 ? "" : `${linePath} L${width} ${height} L0 ${height} Z`;

  const lastIdx = count - 1;
  const lastY = yAt(values[lastIdx]!);
  const focusIdx = activeIdx ?? lastIdx;
  const focusXPct = count === 1 ? 50 : (focusIdx / (count - 1)) * 100;
  const focusYPct = (yAt(values[focusIdx]!) / height) * 100;

  return (
    <div className="space-y-1.5">
      <div
        tabIndex={0}
        role="img"
        aria-label={
          activeIdx !== null && activeVal !== null
            ? `${activeLabel ? `${activeLabel}: ` : ""}${formatChartValue(activeVal, node.unit)}`
            : node.unit
              ? `Line chart (${node.unit})`
              : "Line chart"
        }
        className="relative w-full rounded-md px-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        style={{ height: `${height}px` }}
        onFocus={() => setHoveredIdx((prev) => prev ?? lastIdx)}
        onBlur={() => setHoveredIdx(null)}
        onMouseLeave={() => setHoveredIdx(null)}
        onKeyDown={handleChartKeyDown}
      >
        {/* Hover/focus value readout stays strictly inside the chart's top-right bounds */}
        {readoutBadge}

        <div className="relative size-full">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            preserveAspectRatio="none"
            aria-hidden="true"
            className="block size-full overflow-visible text-foreground"
          >
            {areaPath ? <path d={areaPath} fill="currentColor" opacity={0.08} /> : null}
            <path
              d={linePath}
              fill="none"
              stroke="currentColor"
              strokeWidth={1.75}
              vectorEffect="non-scaling-stroke"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>

          {/* Interactive crosshair vertical guide */}
          {activeIdx !== null ? (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-0 bottom-0 w-px bg-border"
              style={{ left: `${focusXPct}%` }}
            />
          ) : null}

          {/* Trailing endpoint dot or hovered point highlight */}
          <span
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-card transition-transform",
              activeIdx !== null ? "size-2.5 bg-primary" : "size-2 bg-foreground",
            )}
            style={{
              left: `${activeIdx !== null ? focusXPct : count === 1 ? 50 : 100}%`,
              top: `${activeIdx !== null ? focusYPct : (lastY / height) * 100}%`,
            }}
          />

          {/* Scrub hit zones */}
          <div className="absolute inset-0 flex">
            {keyedPoints.map(({ key }, idx) => (
              <div
                key={`scrub-${key}`}
                className="h-full flex-1 cursor-crosshair"
                onMouseEnter={() => setHoveredIdx(idx)}
              />
            ))}
          </div>
        </div>
      </div>

      {hasAxisLabels ? (
        <div className="flex items-center justify-between text-2xs text-muted-foreground tabular-nums">
          <span>{startAxisLabel ?? ""}</span>
          {midAxisLabel ? <span>{midAxisLabel}</span> : null}
          <span>{endAxisLabel ?? ""}</span>
        </div>
      ) : node.variant !== "sparkline" ? (
        <div className="flex items-center justify-between text-2xs text-muted-foreground tabular-nums">
          <span>{formatChartValue(minVal, node.unit)}</span>
          <span>{formatChartValue(maxVal, node.unit)}</span>
        </div>
      ) : null}
    </div>
  );
}
