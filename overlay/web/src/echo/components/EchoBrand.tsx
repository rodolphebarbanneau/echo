import type { CSSProperties, SVGProps } from "react";
import { cn } from "../t3";
import { generateIdenticon } from "./identicon";

export { generateIdenticon, type IdenticonSpec } from "./identicon";

export const ECHO_PROJECT_COLORS = [
  "#6366f1",
  "#3d7bff",
  "#0ea5e9",
  "#10b981",
  "#f59e0b",
  "#f0603c",
  "#ec4899",
  "#8b5cf6",
] as const;

/**
 * Circular deterministic avatar seeded from the Echo environment alias/ID (or a future hosted user
 * avatar image URL). Designed for the top-right account/workspace menu slot.
 */
export function EnvironmentAvatar({
  seed,
  avatarUrl,
  label = "Workspace avatar",
  size = 28,
  className,
}: {
  readonly seed: string;
  readonly avatarUrl?: string | null | undefined;
  readonly label?: string | undefined;
  readonly size?: number | undefined;
  readonly className?: string | undefined;
}) {
  if (avatarUrl) {
    return (
      <img
        src={avatarUrl}
        alt={label}
        width={size}
        height={size}
        data-echo-account-avatar=""
        className={cn("shrink-0 rounded-full object-cover select-none", className)}
        style={{ width: size, height: size }}
      />
    );
  }

  const { accent, cells } = generateIdenticon(seed);
  let minRow = 4;
  let maxRow = 0;
  let minCol = 4;
  let maxCol = 0;
  for (const { row, col } of cells) {
    if (row < minRow) minRow = row;
    if (row > maxRow) maxRow = row;
    if (col < minCol) minCol = col;
    if (col > maxCol) maxCol = col;
  }
  const cellStep = 3;
  const gridW = Math.max(1, maxCol - minCol + 1) * cellStep;
  const gridH = Math.max(1, maxRow - minRow + 1) * cellStep;
  const originX = (28 - gridW) / 2 - minCol * cellStep;
  const originY = (28 - gridH) / 2 - minRow * cellStep;
  // Single unified path prevents hairline seams between contiguous GitHub-style blocks
  // while keeping the exact filled bounding box mathematically centered at (14, 14).
  const pathD = cells
    .map(({ row, col }) => {
      const x = (originX + col * cellStep).toFixed(2);
      const y = (originY + row * cellStep).toFixed(2);
      return `M${x} ${y}h${cellStep}v${cellStep}h-${cellStep}Z`;
    })
    .join("");

  const style = {
    width: size,
    height: size,
    "--avatar-accent": accent,
  } as CSSProperties;

  return (
    <span
      aria-hidden="true"
      data-echo-account-avatar=""
      data-avatar-accent={accent}
      style={style}
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full select-none",
        "bg-[color-mix(in_srgb,var(--avatar-accent)_16%,var(--color-card))]",
        "shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--avatar-accent)_28%,transparent)]",
        className,
      )}
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 28 28"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="block size-full"
      >
        <path d={pathD} fill={accent} />
      </svg>
    </span>
  );
}

/**
 * Echo geometric mark (mockup/docs/mark.md & brand/echo-mark.svg).
 * Uses crisp 1px non-scaling-stroke for thin outer strokes below 44px, and strokeWidth=2 at >= 44px.
 */
export function EchoMark({
  size = 16,
  working = false,
  className,
  ...props
}: Omit<SVGProps<SVGSVGElement>, "width" | "height"> & {
  readonly size?: number;
  readonly working?: boolean;
}) {
  const thin = size < 44;
  return (
    <svg
      width={size}
      height={size}
      viewBox="17 17 86 86"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={cn("shrink-0 overflow-visible text-foreground", className)}
      {...props}
    >
      <path
        d="M20 100L100 20"
        stroke="#ffb000"
        strokeWidth={thin ? 1 : 2}
        vectorEffect={thin ? "non-scaling-stroke" : undefined}
      />
      <path
        d="M95.85 42.25A40 40 0 1 1 77.75 24.15"
        stroke="currentColor"
        strokeWidth={thin ? 1 : 2}
        vectorEffect={thin ? "non-scaling-stroke" : undefined}
      />
      <rect x="80.28" y="23.72" width="16" height="16" fill="#3d7bff" />
      <path
        d="M60 44h16v16H60Z"
        fill="#ff4322"
        className={working ? "origin-[60px_60px] motion-safe:animate-spin" : undefined}
        style={working ? { animationDuration: "4.8s", animationTimingFunction: "steps(8)" } : undefined}
      />
      <circle cx="60" cy="60" r="18" stroke="currentColor" strokeWidth="12" />
    </svg>
  );
}

/**
 * Top-left sidebar lockup: 16px Echo mark + crisp "Echo" wordmark + optional muted elsewhere count.
 */
export function EchoWordmark({
  elsewhereCount = 0,
  working = false,
  className,
}: {
  readonly elsewhereCount?: number;
  readonly working?: boolean;
  readonly className?: string;
}) {
  return (
    <span className={cn("inline-flex items-center gap-[7px] select-none", className)}>
      <EchoMark size={16} working={working} />
      <span className="text-sm leading-none font-semibold tracking-[-0.01em] text-foreground">
        Echo
      </span>
      {elsewhereCount > 0 ? (
        <span className="text-xs leading-none font-normal text-muted-foreground tabular-nums">
          {elsewhereCount}
        </span>
      ) : null}
    </span>
  );
}

export function projectInitials(name: string): string {
  const words = name
    .trim()
    .split(/[\s\-_/]+/)
    .filter(Boolean);
  if (words.length >= 2) {
    return `${words[0]![0] ?? ""}${words[1]![0] ?? ""}`.toUpperCase();
  }
  return name.trim().slice(0, 2).toUpperCase() || "EC";
}

/**
 * Compact monospace project monogram matching mockup `.mono` / `.m14` / `.big`.
 */
export function ProjectMonogram({
  name,
  color,
  size = "sm",
  className,
}: {
  readonly name: string;
  readonly color: string;
  readonly size?: "xs" | "sm" | "md" | "lg";
  readonly className?: string;
}) {
  const sizeClass =
    size === "xs"
      ? "size-3.5 rounded-[3px] text-[7px]"
      : size === "md"
        ? "size-5 rounded-[5px] text-[9.5px]"
        : size === "lg"
          ? "size-8 rounded-lg text-xs"
          : "size-4 rounded-[4px] text-[8.5px]";

  const style = {
    "--monogram-accent": color,
  } as CSSProperties;

  return (
    <span
      aria-hidden="true"
      style={style}
      className={cn(
        "mono inline-flex shrink-0 items-center justify-center font-mono leading-none font-bold tracking-normal select-none",
        "bg-[color-mix(in_srgb,var(--monogram-accent)_16%,transparent)]",
        "text-[color-mix(in_oklab,var(--monogram-accent)_66%,var(--color-foreground))]",
        "shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--monogram-accent)_26%,transparent)]",
        "dark:bg-[color-mix(in_srgb,var(--monogram-accent)_15%,transparent)]",
        "dark:text-[color-mix(in_oklab,var(--monogram-accent)_84%,var(--color-foreground))]",
        "dark:shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--monogram-accent)_24%,transparent)]",
        sizeClass,
        className,
      )}
    >
      <span className="block leading-none [text-box-edge:cap_alphabetic] [text-box-trim:trim-both]">
        {projectInitials(name)}
      </span>
    </span>
  );
}

/**
 * Minimal horizontal goal progress bar matching mockup `.gm`.
 */
export function GoalMeter({
  met,
  total,
  widthClass = "w-10",
  heightClass = "h-1",
  className,
}: {
  readonly met: number;
  readonly total: number;
  readonly widthClass?: string;
  readonly heightClass?: string;
  readonly className?: string;
}) {
  const pct = total > 0 ? Math.min(100, Math.max(0, Math.round((met / total) * 100))) : 0;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative inline-block shrink-0 overflow-hidden rounded-[2px] bg-foreground/10",
        widthClass,
        heightClass,
        className,
      )}
    >
      <span
        className={cn(
          "block h-full rounded-[2px] transition-[width] duration-300 ease-out",
          pct === 100 ? "bg-success" : "bg-foreground/75",
        )}
        style={{ width: `${pct}%` }}
      />
    </span>
  );
}

/**
 * Compact relative age string ("just now", "4m", "2h", "3d").
 */
export function shortAge(iso: string | null | undefined, nowMs = Date.now()): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return "now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  if (days < 14) return `${days}d`;
  const weeks = Math.floor(days / 7);
  return `${weeks}w`;
}

export function relativeTime(iso: string | null | undefined, nowMs = Date.now()): string {
  if (!iso) return "never";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 45) return "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

export function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const d = new Date(ts);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function isPastDue(iso: string | null | undefined, nowMs = Date.now()): boolean {
  if (!iso) return false;
  const ts = Date.parse(iso);
  return !Number.isNaN(ts) && ts < nowMs;
}
