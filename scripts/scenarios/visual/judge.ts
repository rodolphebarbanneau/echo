/** Decides, for one area, whether a run still looks like the baseline, and says what was seen. */
import * as Fs from "node:fs";
import * as Path from "node:path";
import type { AcceptedDifference } from "./accepted-differences.ts";
import type { Suite, VisualArea } from "./areas.ts";
import {
  compareArea,
  contains,
  describeRect,
  isBlank,
  renderDifference,
  type AreaDifference,
} from "./compare.ts";
import type { Image } from "./png.ts";

export type Status =
  | "match"
  | "accepted"
  | "changed"
  | "resized"
  | "missing-current"
  | "missing-baseline"
  | "blank-baseline"
  | "stale-acceptance";

export interface Result {
  readonly area: VisualArea;
  readonly status: Status;
  /** What was seen, one sentence per line. Empty for a match. */
  readonly observed: string[];
  readonly difference?: AreaDifference;
  readonly comparison?: string;
  readonly accepted?: AcceptedDifference;
}

/** Problems in the area list or the accepted differences, which make any comparison meaningless. */
export function checkDefinitions(
  suite: Suite,
  areas: VisualArea[],
  accepted: AcceptedDifference[],
  repositoryRoot: string,
) {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const { id, rect, viewport } of areas) {
    if (seen.has(id)) problems.push(`Area ${id} is listed twice.`);
    seen.add(id);
    const frame = { x: 0, y: 0, ...viewport };
    if (rect.width <= 0 || rect.height <= 0 || !contains(frame, rect)) {
      problems.push(
        `Area ${id} (${describeRect(rect)}) does not fit its ${viewport.width}x${viewport.height} screenshot.`,
      );
    }
  }
  for (const entry of accepted) {
    const name = `Accepted difference for ${entry.area}`;
    const area = areas.find(({ id }) => id === entry.area);
    if (!area) {
      problems.push(`${name} names no area of the ${suite} suite.`);
      continue;
    }
    if (!contains(area.rect, entry.within)) {
      problems.push(
        `${name} covers ${describeRect(entry.within)}, outside its area (${describeRect(area.rect)}).`,
      );
    }
    for (const field of ["defect", "correction", "coveredBy"] as const) {
      if (!entry[field].trim()) problems.push(`${name} does not state its ${field}.`);
    }
    const test = entry.coveredBy.split("#")[0]!.trim();
    if (test && !Fs.existsSync(Path.join(repositoryRoot, test))) {
      problems.push(`${name} is covered by ${test}, which does not exist.`);
    }
  }
  return problems;
}

export const count = (value: number) => value.toLocaleString("en-US");
export const percent = (part: number, whole: number) => {
  const value = (100 * part) / whole;
  return (value < 0.1 ? value.toFixed(2) : value.toFixed(1)) + "%";
};

function describeDifference(difference: AreaDifference) {
  const { changedPixels, totalPixels, bounds, maxDelta, meanDelta, shift } = difference;
  const lines = [
    `${count(changedPixels)} of ${count(totalPixels)} pixels changed (${percent(changedPixels, totalPixels)}), ` +
      `all inside ${describeRect(bounds)} of the screenshot.`,
    `Colour channels changed by up to ${maxDelta} of 255, ${meanDelta} on average.`,
  ];
  if (shift) {
    const distance = Math.abs(shift.dx || shift.dy);
    const direction = shift.dx > 0 ? "right" : shift.dx < 0 ? "left" : shift.dy > 0 ? "down" : "up";
    lines.push(
      `The content moved ${distance} px ${direction}: shifted back, it matches the baseline again.`,
    );
  } else if (maxDelta <= 24) {
    lines.push(
      "Every change is faint: the shapes are in place and only their colour or opacity differs.",
    );
  } else if (bounds.width * bounds.height >= totalPixels * 0.8) {
    lines.push(
      "The changes span the whole area: its content was replaced or laid out differently.",
    );
  } else {
    lines.push(
      "The changes stay inside one part of the area; the rest of it matches the baseline.",
    );
  }
  return lines;
}

/**
 * Judges one area. A screenshot is null when its file is missing and an Error when it cannot be
 * read. `saveComparison` stores the side-by-side image of a failure and returns where it went.
 */
export function judgeArea(
  area: VisualArea,
  baseline: Image | Error | null,
  current: Image | Error | null,
  accepted: AcceptedDifference[],
  script: string,
  saveComparison: (image: Image) => string,
): Result {
  const { shot, viewport, rect } = area;
  const fail = (status: Status, ...observed: string[]): Result => ({ area, status, observed });
  if (baseline instanceof Error) return fail("missing-baseline", baseline.message);
  if (current instanceof Error) return fail("missing-current", current.message);
  if (!current) {
    return fail(
      "missing-current",
      `The run saved no ${shot}.png.`,
      `Either ${script} failed before this screenshot, or it no longer takes it.`,
    );
  }
  if (!baseline) {
    return fail(
      "missing-baseline",
      `The baseline has no ${shot}.png, so this area cannot be verified.`,
      `Capture it by running ${script} on the reference build.`,
    );
  }
  const sizes = [baseline, current].map(({ width, height }) => `${width}x${height}`);
  const expected = `${viewport.width}x${viewport.height}`;
  if (sizes[0] !== expected || sizes[1] !== expected) {
    return fail(
      "resized",
      `The screenshot is ${sizes[0]} in the baseline and ${sizes[1]} in this run; the area was measured at ${expected}.`,
      "The scenario captures a different window size, or the area list needs measuring again.",
    );
  }
  const difference = compareArea(baseline, current, rect);
  if (!difference) {
    if (isBlank(baseline, rect)) {
      return fail(
        "blank-baseline",
        "Both screenshots show a single flat colour here, so their matching proves nothing.",
        "They were captured before this surface rendered, or the area is misplaced.",
      );
    }
    if (!accepted.length) return { area, status: "match", observed: [] };
    return fail(
      "stale-acceptance",
      "The area matches the baseline again, but an accepted difference is still recorded for it.",
      "Remove the entry from scripts/scenarios/visual/accepted-differences.ts.",
    );
  }
  const observed = describeDifference(difference);
  if (isBlank(baseline, rect)) observed.push("The baseline is empty here: this content is new.");
  if (isBlank(current, rect)) observed.push("This run shows nothing here: the content is gone.");
  const entry = accepted.find(({ within }) => contains(within, difference.bounds));
  if (entry) return { area, status: "accepted", observed, difference, accepted: entry };
  if (accepted.length) {
    observed.push(
      `The accepted difference for this area only covers ${describeRect(accepted[0]!.within)}; ` +
        "these changes reach outside it.",
    );
  }
  const comparison = saveComparison(renderDifference(baseline, current, rect));
  return { area, status: "changed", observed, difference, comparison };
}
