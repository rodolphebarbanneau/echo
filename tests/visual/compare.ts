/** Compares one area of two screenshots and describes how it changed. */
import type { Image } from "./png.ts";

/** A rectangle in screenshot pixels, from the top left. */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface AreaDifference {
  readonly changedPixels: number;
  readonly totalPixels: number;
  /** The smallest rectangle of the screenshot that holds every changed pixel. */
  readonly bounds: Rect;
  /** Largest and average change of a colour channel among the changed pixels, out of 255. */
  readonly maxDelta: number;
  readonly meanDelta: number;
  /** How far the baseline content moved, when moving it reproduces the current area. */
  readonly shift: { readonly dx: number; readonly dy: number } | null;
}

/** The furthest a moved area is searched for, in pixels along each axis. */
const SHIFT_REACH = 32;

export const contains = (outer: Rect, inner: Rect) =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width &&
  inner.y + inner.height <= outer.y + outer.height;

export const describeRect = ({ x, y, width, height }: Rect) => `${width}x${height} at (${x}, ${y})`;

/** The largest difference between the colour channels of the same pixel in two images. */
function delta(a: Image, b: Image, ax: number, ay: number, bx: number, by: number) {
  const i = (ay * a.width + ax) * 4;
  const j = (by * b.width + bx) * 4;
  return Math.max(
    Math.abs(a.data[i]! - b.data[j]!),
    Math.abs(a.data[i + 1]! - b.data[j + 1]!),
    Math.abs(a.data[i + 2]! - b.data[j + 2]!),
    Math.abs(a.data[i + 3]! - b.data[j + 3]!),
  );
}

/** Whether every pixel of the area has the same colour, which leaves nothing to compare. */
export function isBlank(image: Image, area: Rect) {
  for (let y = area.y; y < area.y + area.height; y++) {
    for (let x = area.x; x < area.x + area.width; x++) {
      if (delta(image, image, area.x, area.y, x, y) > 0) return false;
    }
  }
  return true;
}

/**
 * Counts the pixels of the area that no longer match once the baseline content is moved by
 * (dx, dy). Stops early at `limit`, since a move that leaves that many mismatches explains nothing.
 */
function mismatchesWhenMoved(
  baseline: Image,
  current: Image,
  area: Rect,
  dx: number,
  dy: number,
  limit: number,
) {
  let mismatches = 0;
  for (let y = area.y; y < area.y + area.height; y++) {
    const fromY = y - dy;
    if (fromY < area.y || fromY >= area.y + area.height) continue;
    for (let x = area.x; x < area.x + area.width; x++) {
      const fromX = x - dx;
      if (fromX < area.x || fromX >= area.x + area.width) continue;
      if (delta(baseline, current, fromX, fromY, x, y) > 0 && ++mismatches >= limit)
        return mismatches;
    }
  }
  return mismatches;
}

function findShift(baseline: Image, current: Image, area: Rect, changedPixels: number) {
  // A move explains the change when it leaves under a twentieth of the mismatches behind.
  let best = Math.max(1, Math.floor(changedPixels / 20));
  let shift: AreaDifference["shift"] = null;
  for (let distance = 1; distance <= SHIFT_REACH; distance++) {
    for (const [dx, dy] of [
      [0, distance],
      [0, -distance],
      [distance, 0],
      [-distance, 0],
    ] as const) {
      if (Math.abs(dx) * 2 > area.width || Math.abs(dy) * 2 > area.height) continue;
      const mismatches = mismatchesWhenMoved(baseline, current, area, dx, dy, best);
      if (mismatches < best) {
        best = mismatches;
        shift = { dx, dy };
      }
    }
  }
  return shift;
}

/** Returns null when every pixel of the area is the same in both screenshots. */
export function compareArea(baseline: Image, current: Image, area: Rect): AreaDifference | null {
  let changedPixels = 0;
  let left = Infinity;
  let top = Infinity;
  let right = -1;
  let bottom = -1;
  let maxDelta = 0;
  let sum = 0;
  for (let y = area.y; y < area.y + area.height; y++) {
    for (let x = area.x; x < area.x + area.width; x++) {
      const change = delta(baseline, current, x, y, x, y);
      if (!change) continue;
      changedPixels++;
      sum += change;
      if (change > maxDelta) maxDelta = change;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (!changedPixels) return null;
  return {
    changedPixels,
    totalPixels: area.width * area.height,
    bounds: { x: left, y: top, width: right - left + 1, height: bottom - top + 1 },
    maxDelta,
    meanDelta: Math.round((sum / changedPixels) * 10) / 10,
    shift: findShift(baseline, current, area, changedPixels),
  };
}

/**
 * The area three times side by side: baseline, current, then the current area dimmed with every
 * changed pixel in magenta, so a reader can see what moved without opening an image editor.
 */
export function renderDifference(baseline: Image, current: Image, area: Rect): Image {
  const gap = 8;
  const width = area.width * 3 + gap * 2;
  const data = new Uint8Array(width * area.height * 4);
  for (let i = 0; i < data.length; i += 4) data.set([255, 255, 255, 255], i);
  for (let y = 0; y < area.height; y++) {
    for (let x = 0; x < area.width; x++) {
      const from = ((area.y + y) * baseline.width + area.x + x) * 4;
      const row = y * width;
      data.set(baseline.data.subarray(from, from + 4), (row + x) * 4);
      data.set(current.data.subarray(from, from + 4), (row + area.width + gap + x) * 4);
      const marked = (row + (area.width + gap) * 2 + x) * 4;
      if (delta(baseline, current, area.x + x, area.y + y, area.x + x, area.y + y) > 0) {
        data.set([255, 0, 255, 255], marked);
      } else {
        const grey = (current.data[from]! + current.data[from + 1]! + current.data[from + 2]!) / 3;
        const dimmed = Math.round(grey / 3 + 24);
        data.set([dimmed, dimmed, dimmed, 255], marked);
      }
    }
  }
  return { width, height: area.height, data };
}
