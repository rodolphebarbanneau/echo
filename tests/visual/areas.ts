/**
 * The areas of the scenario screenshots that are compared against a baseline.
 *
 * An area is a rectangle of one screenshot that renders the same pixels on every run of the
 * same build. Whole screenshots do not: they hold a random avatar, a clock, relative times
 * ("now", "2m ago"), due dates counted from today, temporary paths and the app version. Each
 * area is therefore drawn around one part of a surface and stops short of that content.
 */
import type { Rect } from "./compare.ts";

export type Suite = "e2e" | "demo";

export interface VisualArea {
  /** Names the area in reports and in accepted differences: "<screenshot>/<part>". */
  readonly id: string;
  /** The feature a difference in this area affects. */
  readonly feature: string;
  /** File name of the screenshot, without its extension. */
  readonly shot: string;
  /** Size of the screenshot the rectangle was measured on. */
  readonly viewport: { readonly width: number; readonly height: number };
  readonly rect: Rect;
  /** What a person sees inside the rectangle. */
  readonly shows: string;
}

type Box = readonly [x: number, y: number, width: number, height: number];

/** The areas of one screenshot. Each part maps to its rectangle and a description of its content. */
export function areasOf(
  feature: string,
  shot: string,
  [width, height]: readonly [number, number],
  parts: Record<string, readonly [Box, string]>,
): VisualArea[] {
  return Object.entries(parts).map(([part, [[x, y, w, h], shows]]) => ({
    id: shot + "/" + part,
    feature,
    shot,
    viewport: { width, height },
    rect: { x, y, width: w, height: h },
    shows,
  }));
}

export const DESKTOP = [1440, 900] as const;
export const PHONE = [390, 844] as const;
