import type {
  OrbitWorldPoint,
  OrbitUnitKind,
  OrbitRect,
  OrbitFrame,
  OrbitSpaceNodeId,
  OrbitMetrics,
  OrbitLayoutMode,
  OrbitPlace,
} from "./orbitTypes";
import {
  OB_GRID,
  OB_REACH_FOR,
  OB_STAY,
  obRide,
  obRideIndex,
  unionRects,
  computeRootCenter,
  ORBITS,
  OB_GAP,
  obSnap,
  buildSkirtedKeptBoxes,
  VIRTUAL_DESKTOP_METRICS,
  obPx,
  OB_ZOOM,
} from "./orbitGeometry";
import {
  type ClusterLayoutSpec,
  type UnitForm,
  type InternalUnit,
  type LookFn,
  obShape,
  buildClusterLayoutSpec,
  obHeadWidth,
  obFormFromSpec,
  type SettledUnit,
  obLookOf,
  obForm,
  obFeet,
  unitPress,
} from "./orbitUnits";
import {
  RectIndex,
  type FlatKept,
  type ShapeCache,
  isRectKeptFree,
  isRectFreeFast,
  buildFlatKept,
  SETTLE_RECT_INDEX,
  ARRANGE_RECT_INDEX,
} from "./orbitSpatialIndex";

export const NEARBY_CACHE = new Map<string, Float64Array>();
const NEARBY_CACHE_MAX = 512;

const NEARBY_SCRATCH_CAP = 2800;
const NEARBY_SCRATCH_X = new Float64Array(NEARBY_SCRATCH_CAP);
const NEARBY_SCRATCH_Y = new Float64Array(NEARBY_SCRATCH_CAP);
const NEARBY_SCRATCH_SCORE = new Float64Array(NEARBY_SCRATCH_CAP);
const NEARBY_SCRATCH_IDX = new Int32Array(NEARBY_SCRATCH_CAP);

function exactNumberKey(n: number): string {
  return Object.is(n, -0) ? "-0" : String(n);
}

export function nearbyCacheKey(w: OrbitWorldPoint, minRadius: number): string {
  return `${exactNumberKey(w.x)}|${exactNumberKey(w.y)}|${exactNumberKey(minRadius)}`;
}

export function firstNearbyPoint(w: OrbitWorldPoint, minRadius: number): OrbitWorldPoint | null {
  const r0 = Math.hypot(w.x, w.y);
  if (r0 < 0.01) return null;
  let rFirst = -1;
  let bestDr = Number.POSITIVE_INFINITY;
  let secondDr = Number.POSITIVE_INFINITY;
  for (let i = 0; i < OB_GRID.length; i += 1) {
    const r = OB_GRID[i]!;
    if (r < minRadius - 0.01) continue;
    const dr = Math.abs(r - r0);
    if (dr <= OB_REACH_FOR) {
      if (dr < bestDr) {
        secondDr = bestDr;
        bestDr = dr;
        rFirst = r;
      } else if (dr < secondDr) {
        secondDr = dr;
      }
    }
  }
  if (rFirst < 0 || secondDr - bestDr <= 1e-9) return null;
  const a0 = Math.atan2(w.y, w.x) + 0;
  const x = rFirst * Math.cos(a0);
  const y = rFirst * Math.sin(a0);
  if (Math.hypot(x - w.x, y - w.y) > OB_REACH_FOR) return null;
  return { x, y };
}

export function obNearby(w: OrbitWorldPoint, minRadius = 0): Float64Array {
  const key = nearbyCacheKey(w, minRadius);
  const cached = NEARBY_CACHE.get(key);
  if (cached) {
    NEARBY_CACHE.delete(key);
    NEARBY_CACHE.set(key, cached);
    return cached;
  }

  const r0 = Math.hypot(w.x, w.y);
  const a0 = Math.atan2(w.y, r0 < 0.01 ? 1 : w.x);
  const reachSq = OB_REACH_FOR * OB_REACH_FOR;
  let count = 0;

  for (let gi = 0; gi < OB_GRID.length; gi += 1) {
    const r = OB_GRID[gi]!;
    if (r < minRadius - 0.01) continue;
    const dr = Math.abs(r - r0);
    if (dr > OB_REACH_FOR) continue;
    const most = Math.min(Math.floor(Math.PI * r), OB_REACH_FOR);
    let jBound = most;
    if (r0 >= 0.01) {
      const cosLim = (r * r + r0 * r0 - reachSq) / (2 * r * r0);
      if (cosLim > -1) {
        jBound =
          cosLim >= 1 ? Math.min(most, 1) : Math.min(most, Math.ceil(Math.acos(cosLim) * r) + 1);
      }
    }
    const stayPenalty = OB_STAY * dr;
    for (let j = -jBound; j <= jBound; j += 1) {
      const a = a0 + j / r;
      const x = r * Math.cos(a);
      const y = r * Math.sin(a);
      const d = Math.hypot(x - w.x, y - w.y);
      if (d <= OB_REACH_FOR) {
        NEARBY_SCRATCH_X[count] = x;
        NEARBY_SCRATCH_Y[count] = y;
        NEARBY_SCRATCH_SCORE[count] = d + stayPenalty;
        NEARBY_SCRATCH_IDX[count] = count;
        count += 1;
      }
    }
  }

  const order = NEARBY_SCRATCH_IDX.subarray(0, count);
  order.sort((i, j) => NEARBY_SCRATCH_SCORE[i]! - NEARBY_SCRATCH_SCORE[j]! || i - j);

  const out = new Float64Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    const idx = order[i]!;
    const off = i * 3;
    out[off] = NEARBY_SCRATCH_X[idx]!;
    out[off + 1] = NEARBY_SCRATCH_Y[idx]!;
    out[off + 2] = NEARBY_SCRATCH_SCORE[idx]!;
  }

  if (NEARBY_CACHE.size >= NEARBY_CACHE_MAX) {
    const oldestKey = NEARBY_CACHE.keys().next().value;
    if (oldestKey !== undefined) NEARBY_CACHE.delete(oldestKey);
  }
  NEARBY_CACHE.set(key, out);
  return out;
}

export interface UnitProbe {
  readonly kind: OrbitUnitKind;
  readonly signature: string | null;
  readonly clusterSpec: ClusterLayoutSpec | null;
  readonly rectCount: number;
  resetSearch(): void;
  fitsBoundsAndKept(cx: number, cy: number): boolean;
  fits(cx: number, cy: number, index: RectIndex): boolean;
  materialize(
    cx: number,
    cy: number,
  ): { readonly form: UnitForm; readonly feet: ReadonlyArray<OrbitRect> };
  writeFlatFeet(cx: number, cy: number, out: Float64Array, offset: number): OrbitWorldPoint;
  anchorFor(cx: number, cy: number): OrbitWorldPoint;
}

export function createUnitProbe(
  unit: InternalUnit,
  look: LookFn,
  frame: OrbitFrame,
  hotSpaceId: OrbitSpaceNodeId | null,
  lod: 0 | 1 | 2,
  metrics: OrbitMetrics,
  flatKept: FlatKept,
  minRadius: number,
  shapeCache: ShapeCache,
): UnitProbe {
  const u = metrics.u;
  const scale = u * frame.z;
  const c0 = frame.c[0];
  const c1 = frame.c[1];
  const turn = metrics.turn;
  const minL = flatKept.minL;
  const maxR = flatKept.maxR;
  const minT = flatKept.minT;
  const maxB = flatKept.maxB;

  if (unit.kind === "space") {
    const space = unit.shown[0]!;
    const { big, z } = look(space, unit);
    const left = obShape(space, -1, z, big, lod, metrics, shapeCache);
    const right = obShape(space, 1, z, big, lod, metrics, shapeCache);

    const l0 = left[0]!;
    const l1 = left[1]!;
    const l2 = left[2]!;
    const lUL = Math.min(l0.left, l1.left, l2.left);
    const lUT = Math.min(l0.top, l1.top, l2.top);
    const lUR = Math.max(l0.right, l1.right, l2.right);
    const lUB = Math.max(l0.bottom, l1.bottom, l2.bottom);

    const r0 = right[0]!;
    const r1 = right[1]!;
    const r2 = right[2]!;
    const rUL = Math.min(r0.left, r1.left, r2.left);
    const rUT = Math.min(r0.top, r1.top, r2.top);
    const rUR = Math.max(r0.right, r1.right, r2.right);
    const rUB = Math.max(r0.bottom, r1.bottom, r2.bottom);

    const signature = `${r0.left},${r0.top},${r0.right},${r0.bottom},${r1.left},${r2.left},${r2.top},${r2.right},${r2.bottom}`;

    const fitsBoundsAndKept = (cx: number, cy: number): boolean => {
      const sx = turn ? c0 - cy * scale : c0 + cx * scale;
      const sy = turn ? c1 + cx * scale : c1 + cy * scale;
      if (cx < 0) {
        if (sx + lUL < minL || sx + lUR > maxR || sy + lUT < minT || sy + lUB > maxB) return false;
        return (
          isRectKeptFree(l0.left + sx, l0.top + sy, l0.right + sx, l0.bottom + sy, flatKept) &&
          isRectKeptFree(l1.left + sx, l1.top + sy, l1.right + sx, l1.bottom + sy, flatKept) &&
          isRectKeptFree(l2.left + sx, l2.top + sy, l2.right + sx, l2.bottom + sy, flatKept)
        );
      }
      if (sx + rUL < minL || sx + rUR > maxR || sy + rUT < minT || sy + rUB > maxB) return false;
      return (
        isRectKeptFree(r0.left + sx, r0.top + sy, r0.right + sx, r0.bottom + sy, flatKept) &&
        isRectKeptFree(r1.left + sx, r1.top + sy, r1.right + sx, r1.bottom + sy, flatKept) &&
        isRectKeptFree(r2.left + sx, r2.top + sy, r2.right + sx, r2.bottom + sy, flatKept)
      );
    };

    const fits = (cx: number, cy: number, index: RectIndex): boolean => {
      const sx = turn ? c0 - cy * scale : c0 + cx * scale;
      const sy = turn ? c1 + cx * scale : c1 + cy * scale;
      if (cx < 0) {
        if (sx + lUL < minL || sx + lUR > maxR || sy + lUT < minT || sy + lUB > maxB) return false;
        const a0l = l0.left + sx;
        const a0t = l0.top + sy;
        const a0r = l0.right + sx;
        const a0b = l0.bottom + sy;
        if (!isRectKeptFree(a0l, a0t, a0r, a0b, flatKept) || index.overlaps(a0l, a0t, a0r, a0b))
          return false;
        const a1l = l1.left + sx;
        const a1t = l1.top + sy;
        const a1r = l1.right + sx;
        const a1b = l1.bottom + sy;
        if (!isRectKeptFree(a1l, a1t, a1r, a1b, flatKept) || index.overlaps(a1l, a1t, a1r, a1b))
          return false;
        const a2l = l2.left + sx;
        const a2t = l2.top + sy;
        const a2r = l2.right + sx;
        const a2b = l2.bottom + sy;
        if (!isRectKeptFree(a2l, a2t, a2r, a2b, flatKept) || index.overlaps(a2l, a2t, a2r, a2b))
          return false;
        return true;
      }
      if (sx + rUL < minL || sx + rUR > maxR || sy + rUT < minT || sy + rUB > maxB) return false;
      const a0l = r0.left + sx;
      const a0t = r0.top + sy;
      const a0r = r0.right + sx;
      const a0b = r0.bottom + sy;
      if (!isRectKeptFree(a0l, a0t, a0r, a0b, flatKept) || index.overlaps(a0l, a0t, a0r, a0b))
        return false;
      const a1l = r1.left + sx;
      const a1t = r1.top + sy;
      const a1r = r1.right + sx;
      const a1b = r1.bottom + sy;
      if (!isRectKeptFree(a1l, a1t, a1r, a1b, flatKept) || index.overlaps(a1l, a1t, a1r, a1b))
        return false;
      const a2l = r2.left + sx;
      const a2t = r2.top + sy;
      const a2r = r2.right + sx;
      const a2b = r2.bottom + sy;
      if (!isRectKeptFree(a2l, a2t, a2r, a2b, flatKept) || index.overlaps(a2l, a2t, a2r, a2b))
        return false;
      return true;
    };

    const anchorFor = (cx: number, cy: number): OrbitWorldPoint => {
      const rDist = Math.hypot(cx, cy);
      const toR = obRide(rDist, minRadius);
      return rDist < 0.01 ? { x: toR, y: 0 } : { x: (cx * toR) / rDist, y: (cy * toR) / rDist };
    };

    const materialize = (cx: number, cy: number) => {
      const s: 0 | 1 = cx < 0 ? 1 : 0;
      const rDist = Math.hypot(cx, cy);
      const r = obRide(rDist, minRadius);
      const to: OrbitWorldPoint =
        rDist < 0.01 ? { x: r, y: 0 } : { x: (cx * r) / rDist, y: (cy * r) / rDist };
      const form: UnitForm = { s, r, at: to, pts: [to], more: null, head: null };
      const sx = turn ? c0 - to.y * scale : c0 + to.x * scale;
      const sy = turn ? c1 + to.x * scale : c1 + to.y * scale;
      const sh = s ? left : right;
      const feet: ReadonlyArray<OrbitRect> = [
        {
          left: sh[0]!.left + sx,
          top: sh[0]!.top + sy,
          right: sh[0]!.right + sx,
          bottom: sh[0]!.bottom + sy,
        },
        {
          left: sh[1]!.left + sx,
          top: sh[1]!.top + sy,
          right: sh[1]!.right + sx,
          bottom: sh[1]!.bottom + sy,
        },
        {
          left: sh[2]!.left + sx,
          top: sh[2]!.top + sy,
          right: sh[2]!.right + sx,
          bottom: sh[2]!.bottom + sy,
        },
      ];
      return { form, feet };
    };

    return {
      kind: "space",
      signature,
      clusterSpec: null,
      rectCount: 3,
      resetSearch() {},
      fitsBoundsAndKept,
      fits,
      materialize,
      writeFlatFeet(cx: number, cy: number, out: Float64Array, offset: number): OrbitWorldPoint {
        const s: 0 | 1 = cx < 0 ? 1 : 0;
        const rDist = Math.hypot(cx, cy);
        const r = obRide(rDist, minRadius);
        const to: OrbitWorldPoint =
          rDist < 0.01 ? { x: r, y: 0 } : { x: (cx * r) / rDist, y: (cy * r) / rDist };
        const sx = turn ? c0 - to.y * scale : c0 + to.x * scale;
        const sy = turn ? c1 + to.x * scale : c1 + to.y * scale;
        const sh = s ? left : right;
        for (let i = 0; i < 3; i += 1) {
          const b = sh[i]!;
          const o = offset + i * 4;
          out[o] = b.left + sx;
          out[o + 1] = b.top + sy;
          out[o + 2] = b.right + sx;
          out[o + 3] = b.bottom + sy;
        }
        return to;
      },
      anchorFor,
    };
  }

  // Cluster unit: precompute all member/head/more layout constants and per-side relative shapes ONCE.
  const spec = buildClusterLayoutSpec(unit, hotSpaceId, lod, turn, minRadius);
  const shownLen = spec.shownLen;
  const hasMore = spec.hasMore;
  const rel = spec.rel;
  const specA = spec.a;
  const specB = spec.b;
  const baseMinR = spec.baseMinR;
  const hsFirst = spec.hsFirst;
  const headGap = spec.headGap;
  const rel0 = rel[0]!;

  // Flat member shapes: 3 rects * 4 floats = 12 floats per member per side, plus 4 floats union per member per side.
  const leftMemberCoords: Array<number> = [];
  const rightMemberCoords: Array<number> = [];
  const leftMemberUnion: Array<number> = [];
  const rightMemberUnion: Array<number> = [];

  for (let j = 0; j < shownLen; j += 1) {
    const p = unit.shown[j]!;
    const how = look(p, unit);
    const ls = obShape(p, -1, how.z, how.big, lod, metrics, shapeCache);
    const rs = obShape(p, 1, how.z, how.big, lod, metrics, shapeCache);
    let lUL = Number.POSITIVE_INFINITY;
    let lUT = Number.POSITIVE_INFINITY;
    let lUR = Number.NEGATIVE_INFINITY;
    let lUB = Number.NEGATIVE_INFINITY;
    let rUL = Number.POSITIVE_INFINITY;
    let rUT = Number.POSITIVE_INFINITY;
    let rUR = Number.NEGATIVE_INFINITY;
    let rUB = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < 3; i += 1) {
      const lb = ls[i]!;
      const rb = rs[i]!;
      leftMemberCoords.push(lb.left, lb.top, lb.right, lb.bottom);
      if (lb.left < lUL) lUL = lb.left;
      if (lb.top < lUT) lUT = lb.top;
      if (lb.right > lUR) lUR = lb.right;
      if (lb.bottom > lUB) lUB = lb.bottom;

      rightMemberCoords.push(rb.left, rb.top, rb.right, rb.bottom);
      if (rb.left < rUL) rUL = rb.left;
      if (rb.top < rUT) rUT = rb.top;
      if (rb.right > rUR) rUR = rb.right;
      if (rb.bottom > rUB) rUB = rb.bottom;
    }
    leftMemberUnion.push(lUL, lUT, lUR, lUB);
    rightMemberUnion.push(rUL, rUT, rUR, rUB);
  }

  const headWide = obHeadWidth(unit.label) * u;
  const headTall = 1.5 * u;
  const headL_L = turn ? -0.8 * u : -headWide;
  const headL_R = turn ? headWide : 0.8 * u;
  const headR_L = -0.8 * u;
  const headR_R = headWide;

  const moreDisc = 2.2 * u;
  const moreWide = 16 * u;
  const moreL_L = turn ? -7.5 * u : -moreWide;
  const moreL_T = turn ? -6.4 * u : -moreDisc;
  const moreL_R = turn ? 7.5 * u : moreDisc;
  const moreL_B = moreDisc;
  const moreR_L = turn ? -7.5 * u : -moreDisc;
  const moreR_T = -moreDisc;
  const moreR_R = turn ? 7.5 * u : moreWide;
  const moreR_B = turn ? 6.4 * u : moreDisc;

  const clampedFailed = new Uint8Array(OB_GRID.length);

  // Precompute conservative viewport bounds on anchor `y` and squared horizontal/vertical radius `r^2 - yy^2`
  // so off-screen candidates reject in a few comparisons without calling `Math.sqrt` or `RectIndex.overlaps`.
  const invScale = 1 / scale;
  const headRelApprox = rel0 - hsFirst - headGap;
  let validYMinL = Number.NEGATIVE_INFINITY;
  let validYMaxL = Number.POSITIVE_INFINITY;
  let validYMinR = Number.NEGATIVE_INFINITY;
  let validYMaxR = Number.POSITIVE_INFINITY;
  const memberMaxWxSqL: Array<number> = [];
  const memberMaxWxSqR: Array<number> = [];

  const clampWxSq = (maxWx: number): number => {
    if (maxWx < 0) return -1;
    const m = maxWx + 1e-6;
    return m * m;
  };

  const tightenYBounds = (
    isLeft: boolean,
    pRel: number,
    pL: number,
    pT: number,
    pR: number,
    pB: number,
  ): void => {
    let lo: number;
    let hi: number;
    if (!turn) {
      lo = (minT - pT - c1) * invScale - pRel - 1e-6;
      hi = (maxB - pB - c1) * invScale - pRel + 1e-6;
    } else {
      lo = (c0 + pR - maxR) * invScale - pRel - 1e-6;
      hi = (c0 + pL - minL) * invScale - pRel + 1e-6;
    }
    if (isLeft) {
      if (lo > validYMinL) validYMinL = lo;
      if (hi < validYMaxL) validYMaxL = hi;
    } else {
      if (lo > validYMinR) validYMinR = lo;
      if (hi < validYMaxR) validYMaxR = hi;
    }
  };

  tightenYBounds(true, headRelApprox, headL_L, -headTall, headL_R, headTall);
  tightenYBounds(false, headRelApprox, headR_L, -headTall, headR_R, headTall);
  const headMaxWxSqL = clampWxSq(
    !turn ? (c0 + headL_L - minL) * invScale : (c1 - headTall - minT) * invScale,
  );
  const headMaxWxSqR = clampWxSq(
    !turn ? (maxR - headR_R - c0) * invScale : (maxB - headTall - c1) * invScale,
  );

  let moreMaxWxSqL = Number.POSITIVE_INFINITY;
  let moreMaxWxSqR = Number.POSITIVE_INFINITY;
  if (hasMore) {
    const moreRel = rel[shownLen]!;
    tightenYBounds(true, moreRel, moreL_L, moreL_T, moreL_R, moreL_B);
    tightenYBounds(false, moreRel, moreR_L, moreR_T, moreR_R, moreR_B);
    moreMaxWxSqL = clampWxSq(
      !turn ? (c0 + moreL_L - minL) * invScale : (c1 + moreL_T - minT) * invScale,
    );
    moreMaxWxSqR = clampWxSq(
      !turn ? (maxR - moreR_R - c0) * invScale : (maxB - moreR_B - c1) * invScale,
    );
  }

  for (let j = 0; j < shownLen; j += 1) {
    const uOff = j * 4;
    const pRel = rel[j]!;
    tightenYBounds(
      true,
      pRel,
      leftMemberUnion[uOff]!,
      leftMemberUnion[uOff + 1]!,
      leftMemberUnion[uOff + 2]!,
      leftMemberUnion[uOff + 3]!,
    );
    tightenYBounds(
      false,
      pRel,
      rightMemberUnion[uOff]!,
      rightMemberUnion[uOff + 1]!,
      rightMemberUnion[uOff + 2]!,
      rightMemberUnion[uOff + 3]!,
    );
    memberMaxWxSqL.push(
      clampWxSq(
        !turn
          ? (c0 + leftMemberUnion[uOff]! - minL) * invScale
          : (c1 + leftMemberUnion[uOff + 1]! - minT) * invScale,
      ),
    );
    memberMaxWxSqR.push(
      clampWxSq(
        !turn
          ? (maxR - rightMemberUnion[uOff + 2]! - c0) * invScale
          : (maxB - rightMemberUnion[uOff + 3]! - c1) * invScale,
      ),
    );
  }

  const checkCluster = (cx: number, cy: number, index: RectIndex | null): boolean => {
    const s: 0 | 1 = cx < 0 ? 1 : 0;
    const dir: 1 | -1 = s ? -1 : 1;
    const r0 = Math.hypot(cx, cy);
    const reqR = Math.max(baseMinR, (cy + specB) / 0.9, (-cy - specA) / 0.9);
    const rIdx = obRideIndex(r0, reqR);
    const r = OB_GRID[rIdx]!;
    const reach = 0.9 * r;
    const yMin = -reach - specA;
    const yMax = reach - specB;
    const y = Math.max(yMin, Math.min(yMax, cy));

    let clampBit = 0;
    if (index !== null) {
      if (y === yMin) clampBit = s ? 4 : 1;
      else if (y === yMax) clampBit = s ? 8 : 2;
      if (clampBit !== 0 && (clampedFailed[rIdx]! & clampBit) !== 0) {
        return false;
      }
    }

    // Fast reject along y-axis viewport bounds (2 float comparisons, zero sqrt/grid work).
    if (s ? y < validYMinL || y > validYMaxL : y < validYMinR || y > validYMaxR) {
      if (clampBit !== 0) clampedFailed[rIdx] = clampedFailed[rIdx]! | clampBit;
      return false;
    }

    const rSq = r * r;

    // Fast reject along wx-axis viewport bounds across all parts before any sqrt or RectIndex lookup.
    const headY = y + rel0 - hsFirst - headGap;
    const headWxSq = rSq - headY * headY;
    if (headWxSq > (s ? headMaxWxSqL : headMaxWxSqR)) {
      if (clampBit !== 0) clampedFailed[rIdx] = clampedFailed[rIdx]! | clampBit;
      return false;
    }
    const maxWxArr = s ? memberMaxWxSqL : memberMaxWxSqR;
    for (let j = 0; j < shownLen; j += 1) {
      const yy = y + rel[j]!;
      if (rSq - yy * yy > maxWxArr[j]!) {
        if (clampBit !== 0) clampedFailed[rIdx] = clampedFailed[rIdx]! | clampBit;
        return false;
      }
    }
    if (hasMore) {
      const my = y + rel[shownLen]!;
      if (rSq - my * my > (s ? moreMaxWxSqL : moreMaxWxSqR)) {
        if (clampBit !== 0) clampedFailed[rIdx] = clampedFailed[rIdx]! | clampBit;
        return false;
      }
    }

    // 1. Check head rect.
    {
      const wx = dir * Math.sqrt(headWxSq > 0 ? headWxSq : 0);
      const sx = turn ? c0 - headY * scale : c0 + wx * scale;
      const sy = turn ? c1 + wx * scale : c1 + headY * scale;
      const hl = sx + (s ? headL_L : headR_L);
      const ht = sy - headTall;
      const hr = sx + (s ? headL_R : headR_R);
      const hb = sy + headTall;
      if (
        !isRectFreeFast(hl, ht, hr, hb, flatKept) ||
        (index !== null && index.overlaps(hl, ht, hr, hb))
      ) {
        if (clampBit !== 0) clampedFailed[rIdx] = clampedFailed[rIdx]! | clampBit;
        return false;
      }
    }

    // 2. Check optional +N overflow pill.
    if (hasMore) {
      const yy = y + rel[shownLen]!;
      const wx = dir * Math.sqrt(Math.max(0, rSq - yy * yy));
      const sx = turn ? c0 - yy * scale : c0 + wx * scale;
      const sy = turn ? c1 + wx * scale : c1 + yy * scale;
      const ml = sx + (s ? moreL_L : moreR_L);
      const mt = sy + (s ? moreL_T : moreR_T);
      const mr = sx + (s ? moreL_R : moreR_R);
      const mb = sy + (s ? moreL_B : moreR_B);
      if (
        !isRectFreeFast(ml, mt, mr, mb, flatKept) ||
        (index !== null && index.overlaps(ml, mt, mr, mb))
      ) {
        if (clampBit !== 0) clampedFailed[rIdx] = clampedFailed[rIdx]! | clampBit;
        return false;
      }
    }

    // 3. Check each visible member's 3 rects (exact viewport bounds + kept + taken).
    const mCoords = s ? leftMemberCoords : rightMemberCoords;
    const mUnion = s ? leftMemberUnion : rightMemberUnion;
    for (let j = 0; j < shownLen; j += 1) {
      const yy = y + rel[j]!;
      const wx = dir * Math.sqrt(Math.max(0, rSq - yy * yy));
      const sx = turn ? c0 - yy * scale : c0 + wx * scale;
      const sy = turn ? c1 + wx * scale : c1 + yy * scale;
      const uOff = j * 4;
      if (
        sx + mUnion[uOff]! < minL ||
        sx + mUnion[uOff + 2]! > maxR ||
        sy + mUnion[uOff + 1]! < minT ||
        sy + mUnion[uOff + 3]! > maxB
      ) {
        if (clampBit !== 0) clampedFailed[rIdx] = clampedFailed[rIdx]! | clampBit;
        return false;
      }
      const base = j * 12;
      for (let i = 0; i < 12; i += 4) {
        const bl = mCoords[base + i]! + sx;
        const bt = mCoords[base + i + 1]! + sy;
        const br = mCoords[base + i + 2]! + sx;
        const bb = mCoords[base + i + 3]! + sy;
        if (
          !isRectKeptFree(bl, bt, br, bb, flatKept) ||
          (index !== null && index.overlaps(bl, bt, br, bb))
        ) {
          if (clampBit !== 0) clampedFailed[rIdx] = clampedFailed[rIdx]! | clampBit;
          return false;
        }
      }
    }

    return true;
  };

  const anchorFor = (cx: number, cy: number): OrbitWorldPoint => {
    const dir: 1 | -1 = cx < 0 ? -1 : 1;
    const r0 = Math.hypot(cx, cy);
    const r = obRide(r0, Math.max(baseMinR, (cy + specB) / 0.9, (-cy - specA) / 0.9));
    const reach = 0.9 * r;
    const y = Math.max(-reach - specA, Math.min(reach - specB, cy));
    return { x: dir * Math.sqrt(Math.max(0, r * r - y * y)), y };
  };

  const materialize = (cx: number, cy: number) => {
    const form = obFormFromSpec(spec, { x: cx, y: cy });
    const s = form.s;
    const mCoords = s ? leftMemberCoords : rightMemberCoords;
    const boxes: Array<OrbitRect> = [];

    for (let j = 0; j < shownLen; j += 1) {
      const pt = form.pts[j]!;
      const sx = turn ? c0 - pt.y * scale : c0 + pt.x * scale;
      const sy = turn ? c1 + pt.x * scale : c1 + pt.y * scale;
      const base = j * 12;
      for (let i = 0; i < 12; i += 4) {
        boxes.push({
          left: mCoords[base + i]! + sx,
          top: mCoords[base + i + 1]! + sy,
          right: mCoords[base + i + 2]! + sx,
          bottom: mCoords[base + i + 3]! + sy,
        });
      }
    }

    const head = form.head!;
    const hx = turn ? c0 - head.y * scale : c0 + head.x * scale;
    const hy = turn ? c1 + head.x * scale : c1 + head.y * scale;
    boxes.push({
      left: hx + (s ? headL_L : headR_L),
      top: hy - headTall,
      right: hx + (s ? headL_R : headR_R),
      bottom: hy + headTall,
    });

    if (form.more) {
      const mx = turn ? c0 - form.more.y * scale : c0 + form.more.x * scale;
      const my = turn ? c1 + form.more.x * scale : c1 + form.more.y * scale;
      boxes.push({
        left: mx + (s ? moreL_L : moreR_L),
        top: my + (s ? moreL_T : moreR_T),
        right: mx + (s ? moreL_R : moreR_R),
        bottom: my + (s ? moreL_B : moreR_B),
      });
    }

    return { form, feet: boxes };
  };

  const clusterRectCount = shownLen * 3 + 1 + (hasMore ? 1 : 0);

  const writeFlatFeet = (
    cx: number,
    cy: number,
    out: Float64Array,
    offset: number,
  ): OrbitWorldPoint => {
    const s: 0 | 1 = cx < 0 ? 1 : 0;
    const dir: 1 | -1 = s ? -1 : 1;
    const r0 = Math.hypot(cx, cy);
    const r = obRide(r0, Math.max(baseMinR, (cy + specB) / 0.9, (-cy - specA) / 0.9));
    const reach = 0.9 * r;
    const y = Math.max(-reach - specA, Math.min(reach - specB, cy));
    const rSq = r * r;
    const mCoords = s ? leftMemberCoords : rightMemberCoords;
    let o = offset;

    for (let j = 0; j < shownLen; j += 1) {
      const yy = y + rel[j]!;
      const wx = dir * Math.sqrt(Math.max(0, rSq - yy * yy));
      const sx = turn ? c0 - yy * scale : c0 + wx * scale;
      const sy = turn ? c1 + wx * scale : c1 + yy * scale;
      const base = j * 12;
      for (let i = 0; i < 12; i += 4) {
        out[o] = mCoords[base + i]! + sx;
        out[o + 1] = mCoords[base + i + 1]! + sy;
        out[o + 2] = mCoords[base + i + 2]! + sx;
        out[o + 3] = mCoords[base + i + 3]! + sy;
        o += 4;
      }
    }

    const headY = y + rel0 - hsFirst - headGap;
    const headWx = dir * Math.sqrt(Math.max(0, rSq - headY * headY));
    const hx = turn ? c0 - headY * scale : c0 + headWx * scale;
    const hy = turn ? c1 + headWx * scale : c1 + headY * scale;
    out[o] = hx + (s ? headL_L : headR_L);
    out[o + 1] = hy - headTall;
    out[o + 2] = hx + (s ? headL_R : headR_R);
    out[o + 3] = hy + headTall;
    o += 4;

    if (hasMore) {
      const moreY = y + rel[shownLen]!;
      const moreWx = dir * Math.sqrt(Math.max(0, rSq - moreY * moreY));
      const mx = turn ? c0 - moreY * scale : c0 + moreWx * scale;
      const my = turn ? c1 + moreWx * scale : c1 + moreY * scale;
      out[o] = mx + (s ? moreL_L : moreR_L);
      out[o + 1] = my + (s ? moreL_T : moreR_T);
      out[o + 2] = mx + (s ? moreL_R : moreR_R);
      out[o + 3] = my + (s ? moreL_B : moreR_B);
    }

    return { x: dir * Math.sqrt(Math.max(0, rSq - y * y)), y };
  };

  return {
    kind: "cluster",
    signature: null,
    clusterSpec: spec,
    rectCount: clusterRectCount,
    resetSearch() {
      clampedFailed.fill(0);
    },
    fitsBoundsAndKept(cx: number, cy: number) {
      return checkCluster(cx, cy, null);
    },
    fits(cx: number, cy: number, index: RectIndex) {
      return checkCluster(cx, cy, index);
    },
    materialize,
    writeFlatFeet,
    anchorFor,
  };
}

export function areAllRectsFree(rects: ReadonlyArray<OrbitRect>, flatKept: FlatKept): boolean {
  for (let i = 0; i < rects.length; i += 1) {
    const r = rects[i]!;
    if (!isRectFreeFast(r.left, r.top, r.right, r.bottom, flatKept)) return false;
  }
  return true;
}

export function obSettle(
  units: ReadonlyArray<InternalUnit>,
  want: (un: InternalUnit) => OrbitWorldPoint,
  frame: OrbitFrame,
  hotSpaceId: OrbitSpaceNodeId | null,
  heldUnitId: string | null,
  lod: 0 | 1 | 2,
  metrics: OrbitMetrics,
  keptBoxes: ReadonlyArray<OrbitRect>,
  flat: boolean,
  minRadius: number,
  shapeCache: ShapeCache,
  abortOnUnplaced = false,
  _nearbySeeds?: Map<string, OrbitWorldPoint>,
): Map<string, SettledUnit> | null {
  const pad = 0.7 * metrics.u;
  const flatKept = buildFlatKept(metrics, keptBoxes);
  SETTLE_RECT_INDEX.reconfigure(metrics.W, metrics.H, pad);
  const takenIndex = SETTLE_RECT_INDEX;
  const out = new Map<string, SettledUnit>();
  const look = obLookOf(units, hotSpaceId, flat);
  const nextCandidate = new Map<string, number>();

  for (let ui = 0; ui < units.length; ui += 1) {
    const un = units[ui]!;
    const w = want(un);
    let found: SettledUnit | null = null;
    if (un.id !== heldUnitId) {
      const nKey = nearbyCacheKey(w, minRadius);

      // Fast path for clusters: try candidates[0] directly before building the full cluster probe
      // so undisturbed clusters skip probe allocation completely.
      if (un.kind === "cluster") {
        const cached = NEARBY_CACHE.get(nKey);
        const cand0 =
          cached !== undefined
            ? cached.length >= 3
              ? { x: cached[0]!, y: cached[1]! }
              : null
            : firstNearbyPoint(w, minRadius);
        if (cand0 !== null) {
          const form0 = obForm(un, cand0, hotSpaceId, lod, metrics.turn, minRadius);
          const feet0 = obFeet(un, form0, look, frame, lod, metrics, shapeCache);
          if (areAllRectsFree(feet0, flatKept) && !takenIndex.overlapsAny(feet0)) {
            found = {
              form: form0,
              feet: feet0,
              box: unionRects(feet0),
              free: true,
              wantedAt: w,
            };
          }
        }
      }

      if (!found) {
        const probe = createUnitProbe(
          un,
          look,
          frame,
          hotSpaceId,
          lod,
          metrics,
          flatKept,
          minRadius,
          shapeCache,
        );
        const key =
          probe.signature !== null
            ? `${exactNumberKey(w.x)}|${exactNumberKey(w.y)}|${probe.signature}`
            : null;
        let index = key !== null ? (nextCandidate.get(key) ?? 0) : 0;

        // Fast path: if index === 0 and NEARBY_CACHE doesn't already hold the candidate list,
        // test the guaranteed candidates[0] point directly without generating 1,500+ grid points.
        let candidates: Float64Array | null = null;
        if (index === 0) {
          const cached = NEARBY_CACHE.get(nKey);
          if (cached !== undefined) {
            candidates = cached;
            if (un.kind === "cluster" && cached.length >= 3) {
              // Candidate 0 was already tested in the cluster fast path above and failed.
              index = 1;
            }
          } else {
            const first = firstNearbyPoint(w, minRadius);
            if (first !== null) {
              if (un.kind === "cluster") {
                // Candidate 0 was already tested in the cluster fast path above and failed.
                index = 1;
              } else {
                if (probe.fits(first.x, first.y, takenIndex)) {
                  const mat = probe.materialize(first.x, first.y);
                  if (areAllRectsFree(mat.feet, flatKept) && !takenIndex.overlapsAny(mat.feet)) {
                    found = {
                      form: mat.form,
                      feet: mat.feet,
                      box: unionRects(mat.feet),
                      free: true,
                      wantedAt: w,
                    };
                  }
                }
                if (!found) {
                  index = 1;
                }
              }
            }
          }
        }

        if (!found) {
          if (candidates === null) {
            candidates = obNearby(w, minRadius);
          }
          const candCount = Math.trunc(candidates.length / 3);
          for (; index < candCount; index += 1) {
            const off = index * 3;
            const x = candidates[off]!;
            const y = candidates[off + 1]!;
            if (!probe.fits(x, y, takenIndex)) continue;
            const mat = probe.materialize(x, y);
            if (
              probe.kind === "cluster" ||
              (areAllRectsFree(mat.feet, flatKept) && !takenIndex.overlapsAny(mat.feet))
            ) {
              found = {
                form: mat.form,
                feet: mat.feet,
                box: unionRects(mat.feet),
                free: true,
                wantedAt: w,
              };
              break;
            }
          }
        }
        if (key !== null) nextCandidate.set(key, index + 1);
      }
    }
    if (!found) {
      if (abortOnUnplaced) {
        return null;
      }
      const form = obForm(un, w, hotSpaceId, lod, metrics.turn, minRadius);
      const feet = obFeet(un, form, look, frame, lod, metrics, shapeCache);
      found = { form, feet, box: unionRects(feet), free: false, wantedAt: w };
    }
    if (found.free) {
      takenIndex.addRects(found.feet);
    }
    out.set(un.id, found);
  }

  return out;
}

function obArrange(
  units: ReadonlyArray<InternalUnit>,
  mode: "free" | "needs" | "order",
  given: ReadonlyMap<string, OrbitWorldPoint>,
  lod: 0 | 1 | 2,
  metrics: OrbitMetrics,
  keptBoxes: ReadonlyArray<OrbitRect>,
  flat: boolean,
  minRadius: number,
  shapeCache: ShapeCache,
): Map<string, OrbitWorldPoint> {
  const pad = 0.9 * metrics.u;
  const frame: OrbitFrame = { c: computeRootCenter(metrics, keptBoxes), z: 1 };
  const look = obLookOf(units, null, flat);
  const flatKept = buildFlatKept(metrics, keptBoxes);
  ARRANGE_RECT_INDEX.reconfigure(metrics.W, metrics.H, pad);
  const takenIndex = ARRANGE_RECT_INDEX;
  const out = new Map<string, OrbitWorldPoint>();
  const load: [number, number] = [0, 0];

  const feetAt = (un: InternalUnit, at: OrbitWorldPoint): ReadonlyArray<OrbitRect> =>
    obFeet(
      un,
      obForm(un, at, null, lod, metrics.turn, minRadius),
      look,
      frame,
      lod,
      metrics,
      shapeCache,
    );

  const probeFor = (un: InternalUnit) =>
    createUnitProbe(un, look, frame, null, lod, metrics, flatKept, minRadius, shapeCache);

  const fits = (
    un: InternalUnit,
    at: OrbitWorldPoint,
    probe: UnitProbe,
  ): ReadonlyArray<OrbitRect> | null => {
    if (!probe.fits(at.x, at.y, takenIndex)) return null;
    const mat = probe.materialize(at.x, at.y);
    if (probe.kind === "cluster") return mat.feet;
    return areAllRectsFree(mat.feet, flatKept) && !takenIndex.overlapsAny(mat.feet)
      ? mat.feet
      : null;
  };

  const take = (un: InternalUnit, at: OrbitWorldPoint, feet: ReadonlyArray<OrbitRect>): void => {
    const box = unionRects(feet);
    out.set(un.id, at);
    takenIndex.addRects(feet);
    const sideIdx: 0 | 1 = at.x < 0 ? 1 : 0;
    load[sideIdx] += box.bottom - box.top;
  };

  const on = (r: number, s: 0 | 1, y: number): OrbitWorldPoint => ({
    x: (s ? -1 : 1) * Math.sqrt(Math.max(0, r * r - y * y)),
    y,
  });

  for (const un of units) {
    const at = given.get(un.id);
    if (at) take(un, at, feetAt(un, at));
  }

  const rest = units.filter((un) => !out.has(un.id));

  if (mode === "order") {
    const tall = new Map<string, number>();
    for (const un of rest) {
      const feet = feetAt(un, on(ORBITS[2], 1, 0));
      const box = unionRects(feet);
      tall.set(un.id, (box.bottom - box.top) / metrics.u + OB_GAP);
    }
    const total = rest.reduce((acc, un) => acc + (tall.get(un.id) ?? 0), 0);
    const heightOf = (col: ReadonlyArray<InternalUnit>): number =>
      col.reduce((acc, un) => acc + (tall.get(un.id) ?? 0), 0);
    const across = (metrics.turn ? metrics.W : metrics.H) / metrics.u / 100;
    const page = 58 * across;
    const room = 42 * across;

    const split = (
      isFull: (colCount: number, used: number, h: number) => boolean,
    ): ReadonlyArray<ReadonlyArray<InternalUnit>> => {
      const cols: Array<Array<InternalUnit>> = [[]];
      let used = 0;
      for (const un of rest) {
        const h = tall.get(un.id) ?? 0;
        const col = cols[cols.length - 1]!;
        if (col.length > 0 && isFull(cols.length, used, h)) {
          cols.push([un]);
          used = h;
        } else {
          col.push(un);
          used += h;
        }
      }
      return cols;
    };

    const pair = split((n, used, h) => n === 1 && used + h / 2 > total / 2);
    const most = pair.length > 0 ? Math.max(...pair.map(heightOf)) : 0;
    const wide = ([2, 3, 4] as const).find((k) => 1.5 * ORBITS[k] - 2 >= most);
    const even = most <= page && wide !== undefined;
    const cols = even ? pair : split((_n, used, h) => used + h > room);

    const colOrbits = [2, 5, 7] as const;
    cols.forEach((col, n) => {
      if (col.length === 0) return;
      const orbitIdx = even ? wide : colOrbits[Math.min(2, Math.floor(n / 2))]!;
      const r = ORBITS[orbitIdx];
      const s: 0 | 1 = n % 2 ? 0 : 1;
      const top = Math.floor(0.86 * r);
      const height = heightOf(col);
      let y = Math.max(-top, -height / 2 + (tall.get(col[0]!.id) ?? 0) / 2 - 1);
      for (const un of col) {
        const probe = probeFor(un);
        for (; y <= top && !out.has(un.id); y += 0.5) {
          const at = on(r, s, y);
          const feet = fits(un, at, probe);
          if (feet) take(un, at, feet);
        }
      }
    });
  } else {
    const ranked = mode === "needs" ? [...rest].sort((a, b) => unitPress(a) - unitPress(b)) : rest;
    const n = ranked.length;
    const filledRings = new Map<string, Set<number>>();
    ranked.forEach((un, j) => {
      const probe = probeFor(un);
      const sig = probe.signature;
      const filled = sig !== null ? (filledRings.get(sig) ?? new Set<number>()) : null;
      if (sig !== null && filled !== null) filledRings.set(sig, filled);
      const from =
        j < Math.max(1, Math.round(n * 0.3)) ? 1 : j < Math.max(2, Math.round(n * 0.65)) ? 2 : 3;
      const pref: 0 | 1 = load[1] < load[0] ? 1 : 0;
      const tryOrbit = (k: number): boolean => {
        const r = ORBITS[k]!;
        if (r < minRadius - 0.01 || filled?.has(k)) return false;
        const rSq = r * r;
        const top = Math.floor(0.86 * r);
        let best: {
          readonly at: OrbitWorldPoint;
          readonly feet: ReadonlyArray<OrbitRect>;
          readonly cost: number;
        } | null = null;
        for (let si = 0; si < 2; si += 1) {
          const s: 0 | 1 = si === 0 ? pref : ((1 - pref) as 0 | 1);
          const sidePenalty = si === 0 ? 0 : 5;
          const dir = s ? -1 : 1;
          for (let d = 0; d <= top && !(best && best.cost <= d + sidePenalty); d += 1) {
            const cost = d + sidePenalty;
            const y0 = d > 0 ? -d : 0;
            const at0: OrbitWorldPoint = { x: dir * Math.sqrt(Math.max(0, rSq - y0 * y0)), y: y0 };
            const feet0 = fits(un, at0, probe);
            if (feet0) {
              best = { at: at0, feet: feet0, cost };
              break;
            }
            if (d > 0) {
              const at1: OrbitWorldPoint = { x: dir * Math.sqrt(Math.max(0, rSq - d * d)), y: d };
              const feet1 = fits(un, at1, probe);
              if (feet1) {
                best = { at: at1, feet: feet1, cost };
                break;
              }
            }
          }
        }
        if (best) {
          take(un, best.at, best.feet);
          return true;
        }
        filled?.add(k);
        return false;
      };

      let placed = false;
      for (let k = from; k < ORBITS.length && !placed; k += 1) {
        placed = tryOrbit(k);
      }
      for (let k = from - 1; k >= 0 && !placed; k -= 1) {
        placed = tryOrbit(k);
      }
    });
  }

  rest.forEach((un, j) => {
    if (!out.has(un.id)) {
      out.set(un.id, on(ORBITS[5], (j % 2) as 0 | 1, 0));
    }
  });
  for (const un of units) {
    if (!out.has(un.id)) {
      out.set(un.id, { x: 54, y: 27 });
    }
  }

  return out;
}

export function computeWants(
  units: ReadonlyArray<InternalUnit>,
  layoutMode: OrbitLayoutMode,
  places: Readonly<Record<string, OrbitPlace>>,
  lod: 0 | 1 | 2,
  metrics: OrbitMetrics,
  keptBoxes: ReadonlyArray<OrbitRect>,
  flat: boolean,
  minRadius: number,
  shapeCache: ShapeCache,
): Map<string, OrbitWorldPoint> {
  if (layoutMode === "needs" || layoutMode === "order") {
    return obArrange(
      units,
      layoutMode,
      new Map(),
      lod,
      metrics,
      keptBoxes,
      flat,
      minRadius,
      shapeCache,
    );
  }

  // Free mode: use saved places (or cluster.at), seeding any missing units on virtual 1720x1000.
  const k = metrics.k || 1;
  const rawSaved = new Map<string, OrbitWorldPoint>();
  for (const un of units) {
    const p = places[un.id] ?? un.clusterAnchor;
    if (!p) continue;
    const snapped = k === 1 ? obSnap(p, minRadius) : p;
    rawSaved.set(un.id, snapped);
  }

  if (rawSaved.size < units.length) {
    const virtualKept = buildSkirtedKeptBoxes(VIRTUAL_DESKTOP_METRICS, undefined);
    const virtualCache: ShapeCache = new Map();
    const seeded = obArrange(
      units,
      "free",
      rawSaved,
      0,
      VIRTUAL_DESKTOP_METRICS,
      virtualKept,
      flat,
      minRadius,
      virtualCache,
    );
    for (const [id, pt] of seeded) {
      if (!rawSaved.has(id)) {
        rawSaved.set(id, pt);
      }
    }
  }

  const out = new Map<string, OrbitWorldPoint>();
  for (const un of units) {
    const pt = rawSaved.get(un.id) ?? { x: 54, y: 27 };
    out.set(un.id, k === 1 ? pt : { x: pt.x * k, y: pt.y * k });
  }
  return out;
}

function collectAnchoredRelRects(
  un: InternalUnit,
  form: UnitForm,
  look: LookFn,
  lod: 0 | 1 | 2,
  metrics: OrbitMetrics,
  shapeCache: ShapeCache,
  out: Array<number>,
): void {
  const u = metrics.u;
  const dir: 1 | -1 = form.s ? -1 : 1;
  for (let j = 0; j < un.shown.length; j += 1) {
    const p = un.shown[j]!;
    const pt = form.pts[j]!;
    const how = look(p, un);
    const shapes = obShape(p, dir, how.z, how.big, lod, metrics, shapeCache);
    for (let i = 0; i < shapes.length; i += 1) {
      const b = shapes[i]!;
      out.push(pt.x, pt.y, b.left, b.top, b.right, b.bottom);
    }
  }
  if (form.head) {
    const wide = obHeadWidth(un.label) * u;
    const tall = 1.5 * u;
    if (metrics.turn || dir > 0) {
      out.push(form.head.x, form.head.y, -0.8 * u, -tall, wide, tall);
    } else {
      out.push(form.head.x, form.head.y, -wide, -tall, 0.8 * u, tall);
    }
  }
  if (form.more) {
    const disc = 2.2 * u;
    const wide = 16 * u;
    if (metrics.turn) {
      out.push(
        form.more.x,
        form.more.y,
        -7.5 * u,
        -(dir < 0 ? 6.4 * u : disc),
        7.5 * u,
        dir < 0 ? disc : 6.4 * u,
      );
    } else if (dir > 0) {
      out.push(form.more.x, form.more.y, -disc, -disc, wide, disc);
    } else {
      out.push(form.more.x, form.more.y, -wide, -disc, disc, disc);
    }
  }
}

function anchoredRectsFitFrame(
  rects: ReadonlyArray<number>,
  c0: number,
  c1: number,
  scale: number,
  turn: boolean,
  flatKept: FlatKept,
): boolean {
  for (let i = 0, len = rects.length; i < len; i += 6) {
    const wx = rects[i]!;
    const wy = rects[i + 1]!;
    const sx = turn ? c0 - wy * scale : c0 + wx * scale;
    const sy = turn ? c1 + wx * scale : c1 + wy * scale;
    if (
      !isRectFreeFast(
        rects[i + 2]! + sx,
        rects[i + 3]! + sy,
        rects[i + 4]! + sx,
        rects[i + 5]! + sy,
        flatKept,
      )
    ) {
      return false;
    }
  }
  return true;
}

export function obNear(
  units: ReadonlyArray<InternalUnit>,
  rest: ReadonlyMap<string, SettledUnit>,
  hotSpaceId: OrbitSpaceNodeId,
  lod: 0 | 1 | 2,
  metrics: OrbitMetrics,
  keptBoxes: ReadonlyArray<OrbitRect>,
  flat: boolean,
  minRadius: number,
  shapeCache: ShapeCache,
): OrbitFrame {
  const u = metrics.u;
  const calm: OrbitFrame = { c: computeRootCenter(metrics, keptBoxes), z: 1 };
  const c = calm.c;
  const own = units.find((un) => un.shown.some((p) => p.id === hotSpaceId)) ?? null;
  if (!own) return calm;

  const mine = rest.get(own.id);
  if (!mine) return calm;
  const memberIdx = own.shown.findIndex((p) => p.id === hotSpaceId);
  if (memberIdx < 0) return calm;

  const P = obPx(mine.form.pts[memberIdx]!, calm, metrics);
  const d0 = Math.hypot(P[0] - c[0], P[1] - c[1]);
  if (d0 <= 0.5 * u) return calm;

  const look = obLookOf(units, hotSpaceId, flat);
  const flatKept = buildFlatKept(metrics, keptBoxes);
  const otherRects: Array<number> = [];
  for (let i = 0; i < units.length; i += 1) {
    const un = units[i]!;
    if (un === own) continue;
    const was = rest.get(un.id);
    if (!was || !was.free) continue;
    collectAnchoredRelRects(un, was.form, look, lod, metrics, shapeCache, otherRects);
  }

  const big = obForm(own, mine.form.at, hotSpaceId, lod, metrics.turn, minRadius);
  const ownRects: Array<number> = [];
  collectAnchoredRelRects(own, big, look, lod, metrics, shapeCache, ownRects);

  const k = Math.max(OB_ZOOM.near, Math.min(1, (OB_ZOOM.least * u) / d0));
  const aimX = (c[0] - P[0]) * (1 - k);
  const aimY = (c[1] - P[1]) * (1 - k);

  const tries: Array<{
    readonly z: number;
    readonly sx: number;
    readonly sy: number;
    readonly score: number;
  }> = [];
  for (const z of OB_ZOOM.z) {
    for (const fx of OB_ZOOM.part) {
      for (const fy of OB_ZOOM.part) {
        const sx = aimX * fx;
        const sy = aimY * fy;
        const d1 = Math.hypot(P[0] + sx - c[0], P[1] + sy - c[1]);
        tries.push({
          z,
          sx,
          sy,
          score: (d0 - d1) / u + OB_ZOOM.worth * (z - 1),
        });
      }
    }
  }
  tries.sort((a, b) => b.score - a.score || b.z - a.z);

  const turn = metrics.turn;
  const px0 = P[0];
  const py0 = P[1];
  const dcX = c[0] - px0;
  const dcY = c[1] - py0;
  let firstNonStrict: OrbitFrame | null = null;

  for (let i = 0; i < tries.length; i += 1) {
    const t = tries[i]!;
    const fc0 = px0 + t.sx + t.z * dcX;
    const fc1 = py0 + t.sy + t.z * dcY;
    const scale = u * t.z;
    if (!anchoredRectsFitFrame(otherRects, fc0, fc1, scale, turn, flatKept)) {
      continue;
    }
    if (anchoredRectsFitFrame(ownRects, fc0, fc1, scale, turn, flatKept)) {
      return { c: [fc0, fc1], z: t.z };
    }
    if (firstNonStrict === null) {
      firstNonStrict = { c: [fc0, fc1], z: t.z };
    }
  }

  return firstNonStrict ?? calm;
}
