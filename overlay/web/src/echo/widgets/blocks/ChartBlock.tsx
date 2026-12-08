import type { WidgetChartNode } from "@echo/contracts";
import { useState } from "react";
import { cn } from "../../t3";

function formatChartValue(value: number, unit: string | undefined): string {
  const formatted = Number.isInteger(value)
    ? value.toLocaleString()
    : value.toLocaleString(undefined, { maximumFractionDigits: 2 });
  if (!unit) return formatted;
  if (unit === "$" || unit === "€" || unit === "£") {
    return `${unit}${formatted}`;
  }
  return `${formatted} ${unit}`;
}

export function ChartBlock({ node }: { readonly node: WidgetChartNode }) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  if (node.values.length === 0) {
    return <p className="py-2 text-xs text-muted-foreground">No chart data.</p>;
  }

  const values = node.values;
  const labels = node.labels ?? [];
  const count = values.length;
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const range = maxVal - minVal;
  const isFlat = range === 0;

  const width = 320;
  const height = node.variant === "sparkline" ? 56 : 120;
  const padY = node.variant === "sparkline" ? 6 : 10;

  const activeIdx = hoveredIdx !== null && hoveredIdx < count ? hoveredIdx : null;
  const activeVal = activeIdx !== null ? values[activeIdx]! : null;
  const activeLabel = activeIdx !== null ? labels[activeIdx] : undefined;

  const startAxisLabel = labels[0];
  const midAxisLabel = count >= 5 && labels[Math.floor(count / 2)] ? labels[Math.floor(count / 2)] : undefined;
  const endAxisLabel = count > 1 ? labels[count - 1] : undefined;
  const hasAxisLabels = Boolean(startAxisLabel || endAxisLabel);

  if (node.variant === "bar") {
    const barMin = Math.min(0, minVal);
    const barSpan = Math.max(1e-6, maxVal - barMin);
    const gap = count > 20 ? 2 : 4;
    const barW = Math.max(3, (width - gap * (count - 1)) / count);
    const tooltipLeftPct =
      activeIdx !== null ? Math.min(86, Math.max(14, ((activeIdx + 0.5) / count) * 100)) : 50;

    return (
      <div className="space-y-1.5">
        <div
          className="relative w-full"
          style={{ height: `${height}px` }}
          onMouseLeave={() => setHoveredIdx(null)}
        >
          <svg
            viewBox={`0 0 ${width} ${height}`}
            preserveAspectRatio="none"
            role="img"
            aria-label={node.unit ? `Bar chart (${node.unit})` : "Bar chart"}
            className="block size-full overflow-visible"
          >
            {values.map((val, idx) => {
              const norm = (val - barMin) / barSpan;
              const barH = Math.max(3, norm * (height - padY));
              const x = idx * (barW + gap);
              const isHovered = activeIdx === idx;
              return (
                <rect
                  key={idx}
                  x={x}
                  y={height - barH}
                  width={barW}
                  height={barH}
                  rx={2}
                  className={cn(
                    "transition-opacity duration-100",
                    isHovered
                      ? "fill-primary"
                      : activeIdx !== null
                        ? "fill-foreground/25"
                        : "fill-foreground/65",
                  )}
                />
              );
            })}
          </svg>

          {/* Invisible column hit targets for smooth hover scrubbing */}
          <div className="absolute inset-0 flex">
            {values.map((_, idx) => (
              <div
                key={idx}
                className="h-full flex-1 cursor-crosshair"
                onMouseEnter={() => setHoveredIdx(idx)}
              />
            ))}
          </div>

          {activeIdx !== null && activeVal !== null ? (
            <div
              className="pointer-events-none absolute top-0 z-10 -translate-x-1/2 rounded-md border border-border bg-popover px-2 py-0.5 text-2xs font-medium whitespace-nowrap text-popover-foreground shadow-sm tabular-nums"
              style={{ left: `${tooltipLeftPct}%` }}
            >
              {activeLabel ? (
                <span className="mr-1.5 text-muted-foreground">{activeLabel}</span>
              ) : null}
              <span>{formatChartValue(activeVal, node.unit)}</span>
            </div>
          ) : null}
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
    isFlat
      ? height / 2
      : padY + (1 - (val - minVal) / range) * (height - padY * 2);

  const linePath = values
    .map((val, idx) => `${idx === 0 ? "M" : "L"}${xAt(idx).toFixed(2)} ${yAt(val).toFixed(2)}`)
    .join(" ");
  const areaPath =
    count === 1
      ? ""
      : `${linePath} L${width} ${height} L0 ${height} Z`;

  const lastIdx = count - 1;
  const lastY = yAt(values[lastIdx]!);
  const focusIdx = activeIdx ?? lastIdx;
  const focusXPct = count === 1 ? 50 : (focusIdx / (count - 1)) * 100;
  const focusYPct = (yAt(values[focusIdx]!) / height) * 100;
  const tooltipLeftPct = Math.min(84, Math.max(16, focusXPct));

  return (
    <div className="space-y-1.5">
      <div
        className="relative w-full"
        style={{ height: `${height}px` }}
        onMouseLeave={() => setHoveredIdx(null)}
      >
        <svg
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={node.unit ? `Line chart (${node.unit})` : "Line chart"}
          className="block size-full overflow-visible text-foreground"
        >
          {areaPath ? (
            <path d={areaPath} fill="currentColor" opacity={0.08} />
          ) : null}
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
            "pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-background transition-transform",
            activeIdx !== null
              ? "size-2.5 bg-primary"
              : "size-2 bg-foreground",
          )}
          style={{
            left: `${activeIdx !== null ? focusXPct : count === 1 ? 50 : 100}%`,
            top: `${activeIdx !== null ? focusYPct : (lastY / height) * 100}%`,
          }}
        />

        {/* Floating hover tooltip */}
        {activeIdx !== null && activeVal !== null ? (
          <div
            className="pointer-events-none absolute top-0 z-10 -translate-x-1/2 rounded-md border border-border bg-popover px-2 py-0.5 text-2xs font-medium whitespace-nowrap text-popover-foreground shadow-sm tabular-nums"
            style={{ left: `${tooltipLeftPct}%` }}
          >
            {activeLabel ? (
              <span className="mr-1.5 text-muted-foreground">{activeLabel}</span>
            ) : null}
            <span>{formatChartValue(activeVal, node.unit)}</span>
          </div>
        ) : null}

        {/* Scrub hit zones */}
        <div className="absolute inset-0 flex">
          {values.map((_, idx) => (
            <div
              key={idx}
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
      ) : node.variant !== "sparkline" ? (
        <div className="flex items-center justify-between text-2xs text-muted-foreground tabular-nums">
          <span>{formatChartValue(minVal, node.unit)}</span>
          <span>{formatChartValue(maxVal, node.unit)}</span>
        </div>
      ) : null}
    </div>
  );
}
