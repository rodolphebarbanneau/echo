import type { OrbitSpaceModel, OrbitRect, OrbitMetrics } from "./orbitTypes";

const GRID_COLS = 16;
const GRID_ROWS = 12;
const GRID_CELLS = GRID_COLS * GRID_ROWS;
const GRID_LINEAR_THRESHOLD = 32;

export type ShapeCache = Map<OrbitSpaceModel, Array<ReadonlyArray<OrbitRect> | undefined>>;

export function rectsListOverlap(
  a: ReadonlyArray<OrbitRect>,
  b: ReadonlyArray<OrbitRect>,
  pad: number,
): boolean {
  for (let i = 0; i < a.length; i += 1) {
    const ar = a[i]!;
    const al = ar.left;
    const at = ar.top;
    const arR = ar.right;
    const ab = ar.bottom;
    for (let j = 0; j < b.length; j += 1) {
      const br = b[j]!;
      if (al < br.right + pad && br.left < arR + pad && at < br.bottom + pad && br.top < ab + pad) {
        return true;
      }
    }
  }
  return false;
}

export interface FlatKept {
  readonly minL: number;
  readonly maxR: number;
  readonly minT: number;
  readonly maxB: number;
  readonly coords: ReadonlyArray<number>;
  readonly count: number;
}

export function buildFlatKept(
  metrics: OrbitMetrics,
  keptBoxes: ReadonlyArray<OrbitRect>,
): FlatKept {
  const u = metrics.u;
  const count = keptBoxes.length;
  const coords: Array<number> = [];
  for (let i = 0; i < count; i += 1) {
    const k = keptBoxes[i]!;
    coords.push(k.left, k.top, k.right, k.bottom);
  }
  return {
    minL: 2 * u,
    maxR: metrics.W - 2 * u,
    minT: 5.5 * u,
    maxB: metrics.H - 2 * u,
    coords,
    count,
  };
}

export function isRectFreeFast(
  l: number,
  t: number,
  r: number,
  b: number,
  kept: FlatKept,
): boolean {
  if (l < kept.minL || r > kept.maxR || t < kept.minT || b > kept.maxB) {
    return false;
  }
  const kc = kept.coords;
  for (let i = 0, n = kept.count * 4; i < n; i += 4) {
    if (l < kc[i + 2]! && kc[i]! < r && t < kc[i + 3]! && kc[i + 1]! < b) {
      return false;
    }
  }
  return true;
}

export function isRectKeptFree(
  l: number,
  t: number,
  r: number,
  b: number,
  kept: FlatKept,
): boolean {
  const kc = kept.coords;
  for (let i = 0, n = kept.count * 4; i < n; i += 4) {
    if (l < kc[i + 2]! && kc[i]! < r && t < kc[i + 3]! && kc[i + 1]! < b) {
      return false;
    }
  }
  return true;
}

/**
 * Uniform 16x12 spatial grid backed by flat typed arrays for O(1) padded AABB collision queries.
 * Allocates the grid lazily once `rectCount > GRID_LINEAR_THRESHOLD` so small layouts stay zero-overhead.
 * Uses a conservative cell insertion margin (`pad + 1`) and exact IEEE-754 overlap checks.
 */
export class RectIndex {
  pad: number;
  invCellW: number;
  invCellH: number;
  padMargin: number;
  head: Int32Array | null = null;
  coords: Float64Array;
  nodeRect: Int32Array | null = null;
  nodeNext: Int32Array | null = null;
  rectCount = 0;
  nodeCount = 0;
  private gridActive = false;

  constructor(width: number, height: number, pad: number) {
    this.pad = pad;
    this.padMargin = Math.max(0, pad) + 1;
    this.invCellW = GRID_COLS / Math.max(1, width);
    this.invCellH = GRID_ROWS / Math.max(1, height);
    this.coords = new Float64Array(64);
  }

  reconfigure(width: number, height: number, pad: number): void {
    this.pad = pad;
    this.padMargin = Math.max(0, pad) + 1;
    this.invCellW = GRID_COLS / Math.max(1, width);
    this.invCellH = GRID_ROWS / Math.max(1, height);
    this.rectCount = 0;
    this.nodeCount = 0;
    this.gridActive = false;
    if (this.head !== null) {
      this.head.fill(-1);
    }
  }

  reset(): void {
    this.rectCount = 0;
    this.nodeCount = 0;
    this.gridActive = false;
    if (this.head !== null) {
      this.head.fill(-1);
    }
  }

  copyFrom(other: RectIndex): void {
    this.pad = other.pad;
    this.padMargin = other.padMargin;
    this.invCellW = other.invCellW;
    this.invCellH = other.invCellH;
    this.rectCount = other.rectCount;
    const coordLen = other.rectCount * 4;
    if (this.coords.length < coordLen) {
      this.coords = new Float64Array(other.coords.length);
    }
    this.coords.set(other.coords.subarray(0, coordLen));
    if (
      other.gridActive &&
      other.head !== null &&
      other.nodeRect !== null &&
      other.nodeNext !== null
    ) {
      this.nodeCount = other.nodeCount;
      this.gridActive = true;
      if (this.head === null) {
        this.head = new Int32Array(GRID_CELLS);
      }
      this.head.set(other.head);
      if (
        this.nodeRect === null ||
        this.nodeNext === null ||
        this.nodeRect.length < other.nodeCount ||
        this.nodeNext.length < other.nodeCount
      ) {
        const nextLen = Math.max(512, other.nodeRect.length, other.nodeCount);
        this.nodeRect = new Int32Array(nextLen);
        this.nodeNext = new Int32Array(nextLen);
      }
      this.nodeRect.set(other.nodeRect.subarray(0, other.nodeCount));
      this.nodeNext.set(other.nodeNext.subarray(0, other.nodeCount));
    } else {
      this.nodeCount = 0;
      this.gridActive = false;
      if (this.head !== null) {
        this.head.fill(-1);
      }
      if (this.rectCount > GRID_LINEAR_THRESHOLD) {
        this.ensureGridBuilt();
      }
    }
  }

  private ensureCoordCapacity(needed: number): void {
    if (needed <= this.coords.length) return;
    let nextLen = this.coords.length;
    while (nextLen < needed) nextLen *= 2;
    const grown = new Float64Array(nextLen);
    grown.set(this.coords);
    this.coords = grown;
  }

  private ensureNodeCapacity(needed: number): void {
    if (this.nodeRect !== null && this.nodeNext !== null && needed <= this.nodeRect.length) return;
    let nextLen = this.nodeRect !== null && this.nodeRect.length > 0 ? this.nodeRect.length : 512;
    while (nextLen < needed) nextLen *= 2;
    const grownRect = new Int32Array(nextLen);
    const grownNext = new Int32Array(nextLen);
    if (this.nodeRect !== null && this.nodeNext !== null) {
      grownRect.set(this.nodeRect);
      grownNext.set(this.nodeNext);
    }
    this.nodeRect = grownRect;
    this.nodeNext = grownNext;
  }

  private insertIntoGrid(
    id: number,
    left: number,
    top: number,
    right: number,
    bottom: number,
  ): void {
    const pm = this.padMargin;
    const invW = this.invCellW;
    const invH = this.invCellH;
    let c0 = Math.floor((left - pm) * invW);
    let c1 = Math.floor((right + pm) * invW);
    let r0 = Math.floor((top - pm) * invH);
    let r1 = Math.floor((bottom + pm) * invH);
    if (c0 < 0) c0 = 0;
    else if (c0 >= GRID_COLS) c0 = GRID_COLS - 1;
    if (c1 < 0) c1 = 0;
    else if (c1 >= GRID_COLS) c1 = GRID_COLS - 1;
    if (r0 < 0) r0 = 0;
    else if (r0 >= GRID_ROWS) r0 = GRID_ROWS - 1;
    if (r1 < 0) r1 = 0;
    else if (r1 >= GRID_ROWS) r1 = GRID_ROWS - 1;

    const addNodes = (c1 - c0 + 1) * (r1 - r0 + 1);
    this.ensureNodeCapacity(this.nodeCount + addNodes);
    const head = this.head!;
    const nodeRect = this.nodeRect!;
    const nodeNext = this.nodeNext!;
    let nc = this.nodeCount;
    for (let ry = r0; ry <= r1; ry += 1) {
      const rowOff = ry * GRID_COLS;
      for (let cx = c0; cx <= c1; cx += 1) {
        const cell = rowOff + cx;
        nodeRect[nc] = id;
        nodeNext[nc] = head[cell]!;
        head[cell] = nc;
        nc += 1;
      }
    }
    this.nodeCount = nc;
  }

  private ensureGridBuilt(): void {
    if (this.gridActive) return;
    if (this.head === null) {
      this.head = new Int32Array(GRID_CELLS);
    }
    this.head.fill(-1);
    if (this.nodeRect === null || this.nodeNext === null) {
      this.nodeRect = new Int32Array(512);
      this.nodeNext = new Int32Array(512);
    }
    this.nodeCount = 0;
    this.gridActive = true;
    const coords = this.coords;
    for (let i = 0; i < this.rectCount; i += 1) {
      const off = i * 4;
      this.insertIntoGrid(i, coords[off]!, coords[off + 1]!, coords[off + 2]!, coords[off + 3]!);
    }
  }

  addRect(left: number, top: number, right: number, bottom: number): void {
    const id = this.rectCount;
    const off = id * 4;
    this.ensureCoordCapacity(off + 4);
    this.coords[off] = left;
    this.coords[off + 1] = top;
    this.coords[off + 2] = right;
    this.coords[off + 3] = bottom;
    this.rectCount = id + 1;

    if (this.gridActive) {
      this.insertIntoGrid(id, left, top, right, bottom);
    } else if (this.rectCount > GRID_LINEAR_THRESHOLD) {
      this.ensureGridBuilt();
    }
  }

  addRects(rects: ReadonlyArray<OrbitRect>): void {
    for (let i = 0; i < rects.length; i += 1) {
      const r = rects[i]!;
      this.addRect(r.left, r.top, r.right, r.bottom);
    }
  }

  overlaps(l: number, t: number, r: number, b: number): boolean {
    const count = this.rectCount;
    if (count === 0) return false;
    const pad = this.pad;
    const coords = this.coords;

    if (count <= GRID_LINEAR_THRESHOLD) {
      for (let i = 0, n = count * 4; i < n; i += 4) {
        if (
          l < coords[i + 2]! + pad &&
          coords[i]! < r + pad &&
          t < coords[i + 3]! + pad &&
          coords[i + 1]! < b + pad
        ) {
          return true;
        }
      }
      return false;
    }

    const invW = this.invCellW;
    const invH = this.invCellH;
    let c0 = Math.floor(l * invW);
    let c1 = Math.floor(r * invW);
    let r0 = Math.floor(t * invH);
    let r1 = Math.floor(b * invH);
    if (c0 < 0) c0 = 0;
    else if (c0 >= GRID_COLS) c0 = GRID_COLS - 1;
    if (c1 < 0) c1 = 0;
    else if (c1 >= GRID_COLS) c1 = GRID_COLS - 1;
    if (r0 < 0) r0 = 0;
    else if (r0 >= GRID_ROWS) r0 = GRID_ROWS - 1;
    if (r1 < 0) r1 = 0;
    else if (r1 >= GRID_ROWS) r1 = GRID_ROWS - 1;

    const head = this.head!;
    const nodeRect = this.nodeRect!;
    const nodeNext = this.nodeNext!;
    if (c0 === c1 && r0 === r1) {
      let node = head[r0 * GRID_COLS + c0]!;
      while (node !== -1) {
        const off = nodeRect[node]! * 4;
        if (
          l < coords[off + 2]! + pad &&
          coords[off]! < r + pad &&
          t < coords[off + 3]! + pad &&
          coords[off + 1]! < b + pad
        ) {
          return true;
        }
        node = nodeNext[node]!;
      }
      return false;
    }

    for (let ry = r0; ry <= r1; ry += 1) {
      const rowOff = ry * GRID_COLS;
      for (let cx = c0; cx <= c1; cx += 1) {
        let node = head[rowOff + cx]!;
        while (node !== -1) {
          const off = nodeRect[node]! * 4;
          if (
            l < coords[off + 2]! + pad &&
            coords[off]! < r + pad &&
            t < coords[off + 3]! + pad &&
            coords[off + 1]! < b + pad
          ) {
            return true;
          }
          node = nodeNext[node]!;
        }
      }
    }
    return false;
  }

  overlapsAny(rects: ReadonlyArray<OrbitRect>): boolean {
    if (this.rectCount === 0) return false;
    for (let i = 0; i < rects.length; i += 1) {
      const r = rects[i]!;
      if (this.overlaps(r.left, r.top, r.right, r.bottom)) return true;
    }
    return false;
  }

  overlapsFlatSlice(flat: Float64Array, start: number, end: number): boolean {
    if (this.rectCount === 0) return false;
    for (let i = start; i < end; i += 4) {
      if (this.overlaps(flat[i]!, flat[i + 1]!, flat[i + 2]!, flat[i + 3]!)) return true;
    }
    return false;
  }
}

export const SETTLE_RECT_INDEX = new RectIndex(1440, 900, 7);
export const ARRANGE_RECT_INDEX = new RectIndex(1440, 900, 9);
