import type {
  OrbitMetrics,
  OrbitWorldPoint,
  OrbitRect,
  OrbitSpaceModel,
  OrbitGoalModel,
  OrbitScreenPoint,
  OrbitFrame,
  OrbitActionMarkPlacement,
  OrbitSpaceTab,
  OrbitSpaceActionPlacement,
  OrbitSpaceCheckTick,
  OrbitPlacedUnit,
  OrbitPlacedMember,
  OrbitRingSegment,
  OrbitRingTone,
} from "./orbitTypes";
import type { GoalId, GoalCheckId } from "@echo/contracts";
import { SEG_RANK } from "./orbitColors";

/** Primary 8-ring orbit family (in world units `U`) used by Echo's own layouts. */
export const ORBITS = [15.5, 22, 29.5, 38, 48, 59.5, 73, 89] as const;

/** Fine 27-ring orbital grid (subdividing each `ORBITS` gap into thirds + inner/outer bounds). */
export const OB_GRID = [
  11, 13.25, 15.5, 17.67, 19.83, 22, 24.5, 27, 29.5, 32.33, 35.17, 38, 41.33, 44.67, 48, 51.83,
  55.67, 59.5, 64, 68.5, 73, 78.33, 83.67, 89, 95, 101, 107,
] as const;

/** Orbit ring stroke opacity per interaction state. */
export const OB_RING = {
  rest: 0,
  open: 0.2,
  point: 0.28,
  focus: 0.42,
  hand: 0.6,
} as const;

export const OB_BIG = 1.6;
export const OB_BACK = 0.8;
export const OB_LEAST = 0.8;
export const OB_DIM = [0.8, 0.42] as const;
export const OB_SLOTS = 4;
export const OB_GAP = 1.4;
export const OB_HEAD = 4.4;
export const OB_REACH = [6.6, 4.6] as const;
export const OB_TILT = 14;
export const OB_NAME = [3.9, 3.1] as const;
export const OB_REACH_FOR = 46;
export const OB_STAY = 1.5;
export const OB_JOIN = { on: 2.4, own: 7, along: 3.6, past: 2 } as const;
export const OB_ASIDE = [8, 24] as const;
export const OB_LAND_TRIES = 140;
export const SPRING = 13;
export const ZOOM_TARGET = { space: 2.5, action: 6.5, cluster: 2.6 } as const;
export const CLUSTER_PAGE_SIZE = 12;

/** Match the visible head with its measured footprint even for an 80-character group name. */
export const CLUSTER_LABEL_WIDTH = 24 * 0.9;

export const OB_REST = 2.5;
export const OB_SAY = [
  [1.07, 0.73, 40],
  [0.96, 0, 16],
  [0.86, 0, 14],
] as const;

export const OB_ZOOM = {
  z: [1.18, 1.12, 1.06, 1],
  near: 0.5,
  least: 16,
  part: [1, 0.8, 0.6, 0.4, 0.2, 0],
  worth: 36,
} as const;

export const VIRTUAL_DESKTOP_METRICS: OrbitMetrics = {
  W: 1720,
  H: 1000,
  turn: false,
  small: false,
  u: 10,
  k: 1,
};

const TWO_PI = Math.PI * 2;
const FULL_CIRCLE_EPS = TWO_PI - 1e-4;

export function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function worldDist(a: OrbitWorldPoint, b: OrbitWorldPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function rectsOverlap(a: OrbitRect, b: OrbitRect, pad = 0): boolean {
  return (
    a.left < b.right + pad &&
    b.left < a.right + pad &&
    a.top < b.bottom + pad &&
    b.top < a.bottom + pad
  );
}

export function unionRects(rects: ReadonlyArray<OrbitRect>): OrbitRect {
  if (rects.length === 0) {
    return { left: 0, right: 0, top: 0, bottom: 0 };
  }
  let left = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const r of rects) {
    if (r.left < left) left = r.left;
    if (r.right > right) right = r.right;
    if (r.top < top) top = r.top;
    if (r.bottom > bottom) bottom = r.bottom;
  }
  return { left, right, top, bottom };
}

export function shortActionName(ask: string, maxLen = 22): string {
  const trimmed = ask.trim().replace(/\s+/g, " ");
  if (trimmed.length <= maxLen) return trimmed;
  const budget = Math.max(1, maxLen - 1);
  if (trimmed[budget] === " ") {
    return `${trimmed.slice(0, budget).trimEnd()}…`;
  }
  const slice = trimmed.slice(0, budget);
  const lastSpace = slice.lastIndexOf(" ");
  if (lastSpace > 0) {
    const wordCut = slice.slice(0, lastSpace).trimEnd();
    if (wordCut.length > 0) return `${wordCut}…`;
  }
  return `${slice.trimEnd()}…`;
}

function getRingedGoals(space: OrbitSpaceModel): ReadonlyArray<OrbitGoalModel> {
  const goals = space.goals;
  if (goals.length === 0) return goals;
  let allOpen = true;
  let hasOpen = false;
  for (let i = 0; i < goals.length; i += 1) {
    if (goals[i]!.status !== "achieved") {
      hasOpen = true;
    } else {
      allOpen = false;
    }
  }
  if (allOpen || !hasOpen) return goals;
  return goals.filter((g) => g.status !== "achieved");
}

export function countRingedGoalsUpTo3(space: OrbitSpaceModel): number {
  const goals = space.goals;
  const len = goals.length;
  if (len === 0) return 0;
  let openCount = 0;
  for (let i = 0; i < len; i += 1) {
    if (goals[i]!.status !== "achieved") {
      openCount += 1;
      if (openCount === 3) return 3;
    }
  }
  return openCount > 0 ? openCount : Math.min(3, len);
}

export function spacePress(space: OrbitSpaceModel): number {
  if (space.openActions.length > 0) return space.minUrgency;
  if (space.workingCount > 0 || space.failedCount > 0 || space.waitingCount > 0) {
    return 10_000_000;
  }
  return 20_000_000;
}

/** Computes responsive canvas metrics (`u`, `k`, portrait `turn`, `small`). */
export function computeOrbitMetrics(width: number, height: number): OrbitMetrics {
  const W = Math.max(1, width);
  const H = Math.max(1, height);
  const turn = H > W * 1.05;
  const small = Math.min(W, H) < 620;
  const long = turn ? H : W;
  const short = turn ? W : H;
  const u = Math.max(small ? 7.6 : 6.8, Math.min(short / 100, long / 172));
  const k = Math.max(0.5, Math.min(1, long / u / 168, short / u / 92));
  return { W, H, turn, small, u, k };
}

export function buildSkirtedKeptBoxes(
  metrics: OrbitMetrics,
  kept: ReadonlyArray<OrbitRect> | undefined,
): ReadonlyArray<OrbitRect> {
  const u = metrics.u;
  const W = metrics.W;
  const H = metrics.H;
  const base: ReadonlyArray<OrbitRect> =
    kept !== undefined
      ? kept
      : [
          { left: W / 2 - 40 * u, top: 0, right: W / 2 + 40 * u, bottom: 15 * u },
          { left: W / 2 - 34 * u, top: H - 15 * u, right: W / 2 + 34 * u, bottom: H },
        ];
  const out: Array<OrbitRect> = [];
  for (const b of base) {
    out.push(b);
    if (b.top <= 0) {
      out.push({
        left: b.left - 14 * u,
        top: 0,
        right: b.right + 14 * u,
        bottom: b.bottom * 0.62,
      });
    } else if (b.bottom >= H) {
      out.push({
        left: b.left - 14 * u,
        top: H - (H - b.top) * 0.62,
        right: b.right + 14 * u,
        bottom: H,
      });
    }
  }
  return out;
}

/** Computes the gravity center of Root/Cluster views (centered between headline & composer on portrait screens). */
export function computeRootCenter(
  metrics: OrbitMetrics,
  kept?: ReadonlyArray<OrbitRect>,
): OrbitScreenPoint {
  if (!metrics.turn || !kept || kept.length === 0) {
    return [metrics.W / 2, metrics.H / 2];
  }
  const midX = metrics.W / 2;
  let top = 5.5 * metrics.u;
  let foot = metrics.H;
  for (const b of kept) {
    if (b.left < midX && b.right > midX) {
      if (b.top <= 0 && b.bottom > top) top = b.bottom;
      if (b.bottom >= metrics.H && b.top < foot) foot = b.top;
    }
  }
  return [midX, (top + foot) / 2];
}

export function buildEffectiveKeptBoxes(
  metrics: OrbitMetrics,
  kept: ReadonlyArray<OrbitRect> | undefined,
  level: "root" | "cluster",
  clusterMemberCount: number,
): { readonly rootCenter: OrbitScreenPoint; readonly keptBoxes: ReadonlyArray<OrbitRect> } {
  const baseKeptBoxes = buildSkirtedKeptBoxes(metrics, kept);
  const rootCenter = computeRootCenter(metrics, baseKeptBoxes);
  if (level !== "cluster") {
    return { rootCenter, keptBoxes: baseKeptBoxes };
  }
  const hasPager = clusterMemberCount > CLUSTER_PAGE_SIZE;
  const centerKeepout: OrbitRect = hasPager
    ? {
        left: rootCenter[0] - 11 * metrics.u,
        right: rootCenter[0] + 11 * metrics.u,
        top: rootCenter[1] - 3.6 * metrics.u,
        bottom: rootCenter[1] + 8.5 * metrics.u,
      }
    : {
        left: rootCenter[0] - 3.6 * metrics.u,
        right: rootCenter[0] + 3.6 * metrics.u,
        top: rootCenter[1] - 3.6 * metrics.u,
        bottom: rootCenter[1] + 3.6 * metrics.u,
      };
  return {
    rootCenter,
    keptBoxes: [...baseKeptBoxes, centerKeepout],
  };
}

/** Converts landscape world coordinates (in units `U`) to screen pixels (rotating 90° CW when `metrics.turn`). */
export function obPx(
  world: OrbitWorldPoint,
  frame: OrbitFrame,
  metrics: OrbitMetrics,
): OrbitScreenPoint {
  const scale = metrics.u * frame.z;
  return metrics.turn
    ? [frame.c[0] - world.y * scale, frame.c[1] + world.x * scale]
    : [frame.c[0] + world.x * scale, frame.c[1] + world.y * scale];
}

/** Inverse of `obPx`: converts screen pixels back to landscape world coordinates (in units `U`). */
export function obAt(
  screen: OrbitScreenPoint,
  frame: OrbitFrame,
  metrics: OrbitMetrics,
): OrbitWorldPoint {
  const scale = metrics.u * frame.z;
  if (scale === 0) return { x: 0, y: 0 };
  const dx = (screen[0] - frame.c[0]) / scale;
  const dy = (screen[1] - frame.c[1]) / scale;
  return metrics.turn ? { x: dy, y: -dx } : { x: dx, y: dy };
}

export function obRideIndex(radius: number, least = 0): number {
  const len = OB_GRID.length;
  const lastIdx = len - 1;
  const last = OB_GRID[lastIdx]!;
  if (!(radius < last)) return lastIdx;
  const minBound = least - 0.01;
  if (!(minBound <= last)) return lastIdx;

  let lo = 0;
  if (minBound > OB_GRID[0]!) {
    let hi = lastIdx;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (OB_GRID[mid]! < minBound) lo = mid + 1;
      else hi = mid;
    }
  }

  const first = OB_GRID[lo]!;
  if (radius <= first) {
    return Math.abs(first - radius) < Math.abs(last - radius) ? lo : lastIdx;
  }

  let l = lo;
  let hi = lastIdx;
  while (l < hi) {
    const mid = (l + hi) >>> 1;
    if (OB_GRID[mid]! < radius) l = mid + 1;
    else hi = mid;
  }
  const prev = OB_GRID[hi - 1]!;
  const curr = OB_GRID[hi]!;
  if (hi === lastIdx) {
    return Math.abs(prev - radius) < Math.abs(curr - radius) ? hi - 1 : hi;
  }
  return Math.abs(curr - radius) < Math.abs(prev - radius) ? hi : hi - 1;
}

/** Snaps a radial distance to the nearest `OB_GRID` orbit `>= least`. */
export function obRide(radius: number, least = 0): number {
  return OB_GRID[obRideIndex(radius, least)]!;
}

/** Snaps a world point along its ray onto the nearest `OB_GRID` orbit `>= least`. */
export function obSnap(world: OrbitWorldPoint, least = 0): OrbitWorldPoint {
  const r = Math.hypot(world.x, world.y);
  const to = obRide(r, least);
  return r < 0.01 ? { x: to, y: 0 } : { x: (world.x * to) / r, y: (world.y * to) / r };
}

/** Computes space disc diameter in screen pixels. */
export function computeSpaceDiscSize(metrics: OrbitMetrics, z = 1, scale = 1): number {
  return 4.6 * metrics.u * z * scale;
}

/** Computes up to 3 thin concentric goal rings around a space disc in Root/Cluster views. */
export function computeRootGoalRings(
  space: OrbitSpaceModel,
  discSize: number,
  metrics: OrbitMetrics,
  z: number,
): ReadonlyArray<{
  readonly goal: OrbitGoalModel;
  readonly radius: number;
  readonly width: number;
}> {
  const allGoals = space.goals;
  const len = allGoals.length;
  if (len === 0) return [];
  const u = metrics.u;
  const halfDisc = discSize / 2;
  const width = 0.34 * u * z;
  const out: Array<{
    readonly goal: OrbitGoalModel;
    readonly radius: number;
    readonly width: number;
  }> = [];
  for (let i = 0; i < len; i += 1) {
    const goal = allGoals[i]!;
    if (goal.status !== "achieved") {
      const j = out.length;
      out.push({
        goal,
        radius: halfDisc + (1.1 + j * 0.85) * u * z,
        width,
      });
      if (out.length === 3) return out;
    }
  }
  if (out.length > 0) return out;
  const take = len < 3 ? len : 3;
  for (let j = 0; j < take; j += 1) {
    out.push({
      goal: allGoals[j]!,
      radius: halfDisc + (1.1 + j * 0.85) * u * z,
      width,
    });
  }
  return out;
}

/** Computes Action fan mark placements (and `+N` overflow count) pointing toward the empty center. */
export function computeActionFanPlacements(
  space: OrbitSpaceModel,
  center: OrbitScreenPoint,
  discSize: number,
  metrics: OrbitMetrics,
  z: number,
  focused: boolean,
  lod: 0 | 1 | 2,
  isLeft?: boolean | undefined,
  frameCenter?: OrbitScreenPoint | undefined,
): {
  readonly marks: ReadonlyArray<OrbitActionMarkPlacement>;
  readonly overflowCount: number;
  readonly pillSide: 1 | -1;
} {
  const u = metrics.u;
  const effLod: 0 | 1 | 2 = focused ? 0 : lod;
  const every = space.openActions;
  const totalActions = every.length;
  const itemCount = effLod > 1 ? 0 : totalActions > 3 ? 2 : totalActions;
  const overflowCount = totalActions - itemCount;

  const aimCenter = frameCenter ?? computeRootCenter(metrics);
  const tall = metrics.turn;
  const top =
    isLeft !== undefined ? isLeft : tall ? center[1] < aimCenter[1] : center[0] < aimCenter[0];
  const pillSide: 1 | -1 = top ? 1 : -1;

  if (itemCount === 0) {
    return { marks: [], overflowCount, pillSide };
  }

  const ringZ = focused ? Math.max(z, OB_BIG) : z * (effLod > 1 ? OB_LEAST : 1);
  const ringCount = countRingedGoalsUpTo3(space);
  const outer =
    ringCount > 0 ? discSize / 2 + (1.1 + (ringCount - 1) * 0.85) * u * ringZ : discSize / 2;

  const n = itemCount + (overflowCount > 0 ? 1 : 0);
  const aimDeg = (Math.atan2(aimCenter[1] - center[1], aimCenter[0] - center[0]) * 180) / Math.PI;
  const flatDeg = tall ? (top ? 90 : -90) : top ? 0 : 180;
  const deltaDeg = ((aimDeg - flatDeg + 540) % 360) - 180;
  const baseDeg = flatDeg + Math.max(-OB_TILT, Math.min(OB_TILT, deltaDeg));
  const down = tall ? (top ? -1 : 1) : top ? 1 : -1;

  const actionScale = focused ? 1 : z * (effLod > 1 ? OB_LEAST : 1);
  const R =
    outer +
    (focused ? OB_REACH[0] : effLod > 1 ? 1.5 * actionScale : OB_REACH[1] * actionScale) * u;
  const spreadDeg = focused ? (tall && metrics.small ? 58 : n < 3 ? 56 : 40) : 34;
  const size = (focused ? 4.6 : 3.4 * actionScale) * u;

  const cx = center[0];
  const cy = center[1];
  const marks: Array<OrbitActionMarkPlacement> = [];
  for (let j = 0; j < itemCount; j += 1) {
    const angleDeg = baseDeg + (j - (n - 1) / 2) * spreadDeg * down;
    const angle = degToRad(angleDeg);
    const dx = R * Math.cos(angle);
    const dy = R * Math.sin(angle);
    marks.push({
      action: every[j]!,
      offset: [dx, dy],
      screen: [cx + dx, cy + dy],
      size,
      angle,
    });
  }

  return { marks, overflowCount, pillSide };
}

/** Computes Space / Goal view concentric rings, thread orbit, and de-overlapped outer action marks. */
export function computeSpaceViewGeometry(
  space: OrbitSpaceModel,
  metrics: OrbitMetrics,
  tab: OrbitSpaceTab,
  goalWindowStart: number,
  focusedGoalId: GoalId | null,
): {
  readonly center: OrbitScreenPoint;
  readonly discSize: number;
  readonly rings: ReadonlyArray<{
    readonly goal: OrbitGoalModel;
    readonly radius: number;
    readonly width: number;
    readonly opacity: number;
  }>;
  readonly threadRadius: number;
  readonly threadDotRadius: number;
  readonly actions: ReadonlyArray<OrbitSpaceActionPlacement>;
  readonly ticks: ReadonlyArray<OrbitSpaceCheckTick>;
  readonly maxOuterExtent: number;
  readonly visibleGoalWindowStart: number;
  readonly visibleGoalCount: number;
} {
  const u = metrics.u;
  const sel = focusedGoalId ? (space.goals.find((g) => g.id === focusedGoalId) ?? null) : null;
  const ringed =
    sel && sel.status === "achieved"
      ? space.goals.filter((g) => g.status === "achieved")
      : getRingedGoals(space);

  const maxStart = Math.max(0, ringed.length - 8);
  let windowStart = Math.max(0, Math.min(Math.floor(goalWindowStart), maxStart));
  if (sel && ringed.length > 8) {
    const at = ringed.findIndex((g) => g.id === sel.id);
    if (at >= 0) {
      windowStart = Math.max(0, Math.min(maxStart, Math.max(Math.min(windowStart, at), at - 7)));
    }
  }
  const visibleGoals = ringed.slice(windowStart, windowStart + 8);
  const m = visibleGoals.length;

  // Focus the selected Space while leaving space for the active tab.
  // - Actions tab: goal rings contract & thin (0.78 / 0.45x) while action marks grow prominent (5.2u)
  // - Goals tab & Goal View: goal rings bloom & thicken (1.1 / 1.1x) while action marks step back (3.2u / 4.2u)
  // - Threads tab: goal rings stay quiet (0.78 / 0.45x) while orbiting thread dots grow to 0.95u
  const f = !metrics.turn ? 1 : metrics.small ? 0.54 : 0.78;
  const baseR0 = 9.4 * u;
  const baseDr = m > 1 ? Math.min(3.6 * u, (13.5 * u) / (m - 1)) : 0;
  const baseWd = m > 1 ? Math.max(0.9 * u, Math.min(2 * u, baseDr * 0.56)) : 2 * u;
  const baseOuter = m > 0 ? baseR0 + (m - 1) * baseDr + baseWd / 2 : 6 * u;

  const effTab: OrbitSpaceTab = sel ? "goals" : tab;
  const isGoalFocus = sel !== null || effTab === "goals";
  const zr =
    (metrics.turn && (sel !== null || metrics.small) ? 0.78 : isGoalFocus ? 1.1 : 0.78) * f;
  const outer = baseOuter * zr;
  const ringWd = baseWd * (isGoalFocus ? 1.1 : 0.45) * f;

  const actionSize = (sel !== null ? 4.2 : effTab === "actions" ? 5.2 : 3.2) * u * f;
  const every = space.openActions;
  const R = Math.max(
    outer + actionSize / 2 + 4.8 * u * f,
    (Math.min(14, every.length) * (actionSize * 1.08 + 1.3 * u * f)) / (2 * Math.PI),
  );
  const discSize = 9 * u * f;
  const threadRadius = outer + 2.4 * u * f;
  const threadDotRadius = (effTab === "threads" ? 0.95 : 0.36) * u * f;

  // Keep center & right-column clearance anchored to the worst-case extent across all tabs
  // so switching Actions <-> Goals <-> Threads <-> Goal View breathes in-place with zero jump.
  const goalModeOuter = baseOuter * (metrics.turn && metrics.small ? 0.78 : 1.1) * f;
  const actionModeOuter = baseOuter * 0.78 * f;
  const goalModeActionR = Math.max(
    goalModeOuter + (4.2 * u * f) / 2 + 4.8 * u * f,
    (Math.min(14, every.length) * (4.2 * u * f * 1.08 + 1.3 * u * f)) / (2 * Math.PI),
  );
  const actionModeActionR = Math.max(
    actionModeOuter + (5.2 * u * f) / 2 + 4.8 * u * f,
    (Math.min(14, every.length) * (5.2 * u * f * 1.08 + 1.3 * u * f)) / (2 * Math.PI),
  );
  const maxOuterExtent =
    every.length > 0
      ? Math.max(goalModeActionR + 2.1 * u * f, actionModeActionR + 2.6 * u * f)
      : Math.max(goalModeOuter, goalModeOuter + 3.4 * u * f);

  const heroClearance = Math.max(108, Math.round(u * 13.5));
  const center: OrbitScreenPoint = metrics.turn
    ? [metrics.W / 2, heroClearance + maxOuterExtent + 1.8 * u]
    : [
        Math.max(maxOuterExtent + 5.5 * u, Math.min(metrics.W * 0.25, 38 * u)),
        Math.max(
          heroClearance + maxOuterExtent + 2 * u,
          Math.min(metrics.H * 0.53, metrics.H - maxOuterExtent - 15 * u),
        ),
      ];

  const rings = visibleGoals.map((goal, k) => {
    const isSelectedGoal = sel !== null && goal.id === sel.id;
    return {
      goal,
      radius: (baseR0 + k * baseDr) * zr,
      width: sel !== null && !isSelectedGoal ? ringWd * 0.4 : ringWd,
      opacity: isSelectedGoal ? 1 : sel !== null ? 0.32 : 1,
    };
  });

  // Tie open actions to their unblocked check angle on visible goal rings,
  // and emit interactive check ticks for untied checks on the Goals tab.
  const actionCount = every.length;
  const tiedRingIdx: Array<number> = [];
  const tiedAngleDeg: Array<number> = [];
  const tiedGoalId: Array<GoalId | null> = [];
  const tiedCheckId: Array<GoalCheckId | null> = [];
  for (let i = 0; i < actionCount; i += 1) {
    tiedRingIdx.push(-1);
    tiedAngleDeg.push(0);
    tiedGoalId.push(null);
    tiedCheckId.push(null);
  }
  const useActionIndex = actionCount > 32;
  let actionIndicesByCheck: Map<GoalCheckId, Array<number>> | null = null;
  let actionIndicesByGoal: Map<GoalId, Array<number>> | null = null;
  let checkCursor: Map<GoalCheckId, number> | null = null;
  let goalCursor: Map<GoalId, number> | null = null;
  if (useActionIndex) {
    actionIndicesByCheck = new Map();
    actionIndicesByGoal = new Map();
    checkCursor = new Map();
    goalCursor = new Map();
    for (let i = 0; i < actionCount; i += 1) {
      const act = every[i]!;
      if (act.checkId !== null) {
        let list = actionIndicesByCheck.get(act.checkId);
        if (!list) {
          list = [];
          actionIndicesByCheck.set(act.checkId, list);
        }
        list.push(i);
      } else if (act.goalId !== null) {
        let list = actionIndicesByGoal.get(act.goalId);
        if (!list) {
          list = [];
          actionIndicesByGoal.set(act.goalId, list);
        }
        list.push(i);
      }
    }
  }
  const ticks: Array<OrbitSpaceCheckTick> = [];
  const emitTicks = sel === null && effTab === "goals";
  for (let k = 0; k < visibleGoals.length; k += 1) {
    const goal = visibleGoals[k]!;
    const rawChecks = goal.checks;
    const count = rawChecks.length;
    if (count === 0) continue;
    let isSorted = true;
    for (let i = 1; i < count; i += 1) {
      if (SEG_RANK[rawChecks[i - 1]!.tone] > SEG_RANK[rawChecks[i]!.tone]) {
        isSorted = false;
        break;
      }
    }
    let ordered: ReadonlyArray<(typeof rawChecks)[number]>;
    if (isSorted) {
      ordered = rawChecks;
    } else if (count <= 16) {
      const copy = rawChecks.slice();
      for (let i = 1; i < count; i += 1) {
        const cur = copy[i]!;
        const curRank = SEG_RANK[cur.tone];
        let j = i - 1;
        while (j >= 0 && SEG_RANK[copy[j]!.tone] > curRank) {
          copy[j + 1] = copy[j]!;
          j -= 1;
        }
        copy[j + 1] = cur;
      }
      ordered = copy;
    } else {
      ordered = [...rawChecks].sort((a, b) => SEG_RANK[a.tone] - SEG_RANK[b.tone]);
    }
    const ringRadius = (baseR0 + k * baseDr) * zr;
    const goalList = actionIndicesByGoal ? actionIndicesByGoal.get(goal.id) : undefined;
    for (let slot = 0; slot < count; slot += 1) {
      const check = ordered[slot]!;
      const midDeg = -90 + (360 * (slot + 0.5)) / count;
      let chosenIdx = -1;
      if (!useActionIndex) {
        for (let i = 0; i < actionCount; i += 1) {
          if (tiedRingIdx[i] !== -1) continue;
          const act = every[i]!;
          if (
            act.checkId !== null ? act.checkId === check.id : act.goalId === goal.id && !check.met
          ) {
            chosenIdx = i;
            break;
          }
        }
      } else {
        const checkList = actionIndicesByCheck!.get(check.id);
        if (checkList) {
          let cIdx = checkCursor!.get(check.id) ?? 0;
          while (cIdx < checkList.length && tiedRingIdx[checkList[cIdx]!] !== -1) cIdx += 1;
          checkCursor!.set(check.id, cIdx);
          if (cIdx < checkList.length) chosenIdx = checkList[cIdx]!;
        }
        if (!check.met && goalList) {
          let gIdx = goalCursor!.get(goal.id) ?? 0;
          while (gIdx < goalList.length && tiedRingIdx[goalList[gIdx]!] !== -1) gIdx += 1;
          goalCursor!.set(goal.id, gIdx);
          if (gIdx < goalList.length) {
            const candidate = goalList[gIdx]!;
            if (chosenIdx < 0 || candidate < chosenIdx) chosenIdx = candidate;
          }
        }
      }
      if (chosenIdx >= 0) {
        tiedRingIdx[chosenIdx] = k;
        tiedGoalId[chosenIdx] = goal.id;
        tiedCheckId[chosenIdx] = check.id;
        tiedAngleDeg[chosenIdx] = midDeg;
      } else if (emitTicks) {
        const angle = degToRad(midDeg);
        ticks.push({
          goalId: goal.id,
          check,
          ringIndex: k,
          angle,
          radius: ringRadius,
          screen: [
            center[0] + ringRadius * Math.cos(angle),
            center[1] + ringRadius * Math.sin(angle),
          ],
        });
      }
    }
  }

  const sep = R > 0 ? ((actionSize * 1.08 + 1.3 * u * f) / R) * (180 / Math.PI) : 30;
  const maxSpots = Math.min(14, Math.max(0, Math.floor(360 / Math.max(1, sep) + 0.01)));
  const spotCount = Math.min(actionCount, maxSpots);
  const spots: Array<{
    readonly actionIdx: number;
    a: number;
  }> = [];
  for (let j = 0; j < spotCount; j += 1) {
    const rawDeg = tiedRingIdx[j] !== -1 ? tiedAngleDeg[j]! : 150 + j * sep;
    spots.push({
      actionIdx: j,
      a: ((rawDeg % 360) + 360) % 360,
    });
  }
  spots.sort((a, b) => a.a - b.a);

  if (spotCount > 0) {
    if (spotCount * sep > 300) {
      const firstA = spots[0]!.a;
      for (let j = 0; j < spotCount; j += 1) {
        spots[j]!.a = firstA + (j * 360) / spotCount;
      }
    } else {
      for (let j = 1; j < spotCount; j += 1) {
        spots[j]!.a = Math.max(spots[j]!.a, spots[j - 1]!.a + sep);
      }
      for (let j = spotCount - 1; j >= 0; j -= 1) {
        const limit = j < spotCount - 1 ? spots[j + 1]!.a - sep : spots[0]!.a + 360 - sep;
        spots[j]!.a = Math.min(spots[j]!.a, limit);
      }
    }
  }

  const actions: Array<OrbitSpaceActionPlacement> = [];
  for (let j = 0; j < spotCount; j += 1) {
    const { actionIdx, a } = spots[j]!;
    const angle = degToRad(a);
    const ringIdx = tiedRingIdx[actionIdx]!;
    actions.push({
      action: every[actionIdx]!,
      angle,
      radius: R,
      screen: [center[0] + R * Math.cos(angle), center[1] + R * Math.sin(angle)],
      size: actionSize,
      ringIndex: ringIdx >= 0 ? ringIdx : null,
      tiedGoalId: tiedGoalId[actionIdx]!,
      tiedCheckId: tiedCheckId[actionIdx]!,
    });
  }

  return {
    center,
    discSize,
    rings,
    threadRadius,
    threadDotRadius,
    actions,
    ticks,
    maxOuterExtent,
    visibleGoalWindowStart: windowStart,
    visibleGoalCount: visibleGoals.length,
  };
}

/** Computes bottom-left corner geometry for the Action view. */
export function computeActionCornerGeometry(
  metrics: OrbitMetrics,
  goal: OrbitGoalModel | null,
  activeCheckId: GoalCheckId | null,
): {
  readonly center: OrbitScreenPoint;
  readonly discSize: number;
  readonly ringRadius: number;
  readonly ringWidth: number;
  readonly rotationDeg: number;
  readonly showCorner: boolean;
} {
  const u = metrics.u;
  const showCorner = !metrics.turn;
  const center: OrbitScreenPoint = metrics.turn ? [metrics.W / 2, metrics.H * 1.2] : [0, metrics.H];
  const discSize = 36 * u;
  const ringRadius = 24 * u;
  const ringWidth = 1.15 * u;

  let rotationDeg = 0;
  if (goal && goal.checks.length > 0) {
    const ordered = [...goal.checks].sort((a, b) => SEG_RANK[a.tone] - SEG_RANK[b.tone]);
    let slot = activeCheckId ? ordered.findIndex((c) => c.id === activeCheckId) : -1;
    if (slot < 0) {
      slot = ordered.findIndex((c) => !c.met);
    }
    if (slot >= 0) {
      const midDeg = -90 + (360 * (slot + 0.5)) / ordered.length;
      rotationDeg = -45 - midDeg;
    }
  }

  return {
    center,
    discSize,
    ringRadius,
    ringWidth,
    rotationDeg,
    showCorner,
  };
}

/** Finds the best directional neighbor unit for arrow-key spatial navigation (`obMove`). */
export function findSpatialNeighbor(
  candidates: ReadonlyArray<OrbitPlacedUnit>,
  fromUnitId: string | null,
  dx: number,
  dy: number,
): OrbitPlacedUnit | null {
  if (candidates.length === 0) return null;
  const mag = Math.hypot(dx, dy);
  if (mag === 0) return null;
  const nx = dx / mag;
  const ny = dy / mag;

  const fromUnit = fromUnitId ? (candidates.find((u) => u.id === fromUnitId) ?? null) : null;
  let fromX = 0;
  let fromY = 0;
  if (fromUnit) {
    fromX = fromUnit.anchorScreen[0];
    fromY = fromUnit.anchorScreen[1];
  } else {
    for (const u of candidates) {
      fromX += u.anchorScreen[0];
      fromY += u.anchorScreen[1];
    }
    fromX /= candidates.length;
    fromY /= candidates.length;
  }

  let best: OrbitPlacedUnit | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const unit of candidates) {
    if (unit.id === fromUnitId) continue;
    const vx = unit.anchorScreen[0] - fromX;
    const vy = unit.anchorScreen[1] - fromY;
    const d = Math.hypot(vx, vy) || 1;
    const along = (vx * nx + vy * ny) / d;
    if (along > 0.3) {
      const score = d / (along * along);
      if (score < bestScore) {
        bestScore = score;
        best = unit;
      }
    }
  }
  return best;
}

/** Finds the closest visible active placed member whose outer rings/disc lie within `maxDistPx` of `screen`. */
export function findNearestPlacedMember(
  units: ReadonlyArray<OrbitPlacedUnit>,
  screen: OrbitScreenPoint,
  maxDistPx: number,
): { readonly unit: OrbitPlacedUnit; readonly member: OrbitPlacedMember } | null {
  let best: { readonly unit: OrbitPlacedUnit; readonly member: OrbitPlacedMember } | null = null;
  let bestEdgeDist = maxDistPx;
  let bestCenterDist = Number.POSITIVE_INFINITY;
  for (const unit of units) {
    for (const member of unit.visibleMembers) {
      const centerDist = Math.hypot(screen[0] - member.screen[0], screen[1] - member.screen[1]);
      const outerRadius = member.outerRadius ?? member.size / 2;
      const edgeDist = Math.max(0, centerDist - outerRadius);
      if (
        edgeDist < bestEdgeDist ||
        (edgeDist === bestEdgeDist && edgeDist <= maxDistPx && centerDist < bestCenterDist)
      ) {
        bestEdgeDist = edgeDist;
        bestCenterDist = centerDist;
        best = { unit, member };
      }
    }
  }
  return best;
}

/** Critically damped spring integration step matching `obStep` (`SPRING = 13`). */
export function stepSpring(
  value: number,
  velocity: number,
  target: number,
  dtSec: number,
  stiffness = SPRING,
): { readonly value: number; readonly velocity: number; readonly settled: boolean } {
  const h = Math.min(0.034, Math.max(0, dtSec));
  const nextVelocity =
    velocity + (stiffness * stiffness * (target - value) - 2 * stiffness * velocity) * h;
  const nextValue = value + nextVelocity * h;
  if (Math.abs(target - nextValue) < 0.01 && Math.abs(nextVelocity) < 0.01) {
    return { value: target, velocity: 0, settled: true };
  }
  return { value: nextValue, velocity: nextVelocity, settled: false };
}

function describeArcPathWithRadiusStr(
  cx: number,
  cy: number,
  radius: number,
  rStr: string,
  startAngle: number,
  endAngle: number,
): string {
  const sweep = endAngle - startAngle;
  if (Math.abs(sweep) >= FULL_CIRCLE_EPS) {
    const mid = startAngle + Math.PI;
    const x0Str = (cx + radius * Math.cos(startAngle)).toFixed(2);
    const y0Str = (cy + radius * Math.sin(startAngle)).toFixed(2);
    const xmStr = (cx + radius * Math.cos(mid)).toFixed(2);
    const ymStr = (cy + radius * Math.sin(mid)).toFixed(2);
    const flag = sweep >= 0 ? 1 : 0;
    return `M ${x0Str} ${y0Str} A ${rStr} ${rStr} 0 1 ${flag} ${xmStr} ${ymStr} A ${rStr} ${rStr} 0 1 ${flag} ${x0Str} ${y0Str}`;
  }

  const x0 = cx + radius * Math.cos(startAngle);
  const y0 = cy + radius * Math.sin(startAngle);
  const x1 = cx + radius * Math.cos(endAngle);
  const y1 = cy + radius * Math.sin(endAngle);
  const largeArc = Math.abs(sweep) > Math.PI ? 1 : 0;
  const sweepFlag = sweep >= 0 ? 1 : 0;
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${rStr} ${rStr} 0 ${largeArc} ${sweepFlag} ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

/** Builds an SVG arc path `d` between `startAngle` and `endAngle` (in radians) on circle `(cx, cy, r)`. */
export function describeArcPath(
  cx: number,
  cy: number,
  r: number,
  startAngle: number,
  endAngle: number,
): string {
  const radius = Math.max(0.1, r);
  return describeArcPathWithRadiusStr(cx, cy, radius, radius.toFixed(2), startAngle, endAngle);
}

function normalizeSignedAngleRad(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= TWO_PI;
  while (a <= -Math.PI) a += TWO_PI;
  return a;
}

/**
 * Builds short SVG arc segments connecting consecutive cluster stops along an orbit circle.
 * Unwraps `endAngle` relative to `angA` so clusters straddling the `±π` seam never wrap
 * the long ~340° way around the galaxy.
 */
export function buildClusterArcSegments(
  center: OrbitScreenPoint,
  screenR: number,
  stops: ReadonlyArray<{ readonly screen: OrbitScreenPoint; readonly gap: number }>,
): ReadonlyArray<string> {
  if (stops.length < 2 || screenR <= 2) return [];
  const [cx, cy] = center;
  const radius = Math.max(0.1, screenR);
  const rStr = radius.toFixed(2);
  const paths: Array<string> = [];

  for (let i = 0; i < stops.length - 1; i += 1) {
    const a = stops[i]!;
    const b = stops[i + 1]!;
    const angA = Math.atan2(a.screen[1] - cy, a.screen[0] - cx);
    const angB = Math.atan2(b.screen[1] - cy, b.screen[0] - cx);
    const delta = normalizeSignedAngleRad(angB - angA);
    const dir = delta >= 0 ? 1 : -1;
    const padA = a.gap / screenR;
    const padB = b.gap / screenR;
    if (Math.abs(delta) <= padA + padB + 0.015) continue;

    const startAngle = angA + dir * padA;
    const endAngle = angA + delta - dir * padB;
    paths.push(
      dir > 0
        ? describeArcPathWithRadiusStr(cx, cy, radius, rStr, startAngle, endAngle)
        : describeArcPathWithRadiusStr(cx, cy, radius, rStr, endAngle, startAngle),
    );
  }
  return paths;
}

/** Converts merged `OrbitRingSegment` runs into SVG arc paths with clean inter-segment gaps. */
export function buildRingSegmentArcs(
  cx: number,
  cy: number,
  r: number,
  segments: ReadonlyArray<OrbitRingSegment>,
  rotationDeg = 0,
  strokeWidth = 4,
): ReadonlyArray<{
  readonly d: string;
  readonly tone: OrbitRingTone;
  readonly checkIds: ReadonlyArray<GoalCheckId>;
  readonly isFullCircle: boolean;
}> {
  const segLen = segments.length;
  if (segLen === 0) return [];
  const rotRad = degToRad(rotationDeg);
  const baseStart = -Math.PI / 2 + rotRad;
  const radius = Math.max(0.1, r);
  const rStr = radius.toFixed(2);
  const capGap = (strokeWidth * 1.9 + 3) / (2 * Math.max(1, r));

  const out: Array<{
    readonly d: string;
    readonly tone: OrbitRingTone;
    readonly checkIds: ReadonlyArray<GoalCheckId>;
    readonly isFullCircle: boolean;
  }> = [];

  for (let i = 0; i < segLen; i += 1) {
    const seg = segments[i]!;
    if (segLen === 1 && seg.count === seg.total && seg.total > 0) {
      out.push({
        d: describeArcPathWithRadiusStr(cx, cy, radius, rStr, baseStart, baseStart + TWO_PI),
        tone: seg.tone,
        checkIds: seg.checkIds,
        isFullCircle: true,
      });
      continue;
    }

    const total = Math.max(1, seg.total);
    const gapRad = total <= 1 || segLen <= 1 ? 0 : Math.min((Math.PI / total) * 0.42, capGap);
    let startAngle = baseStart + (TWO_PI * seg.startIndex) / total + gapRad;
    let endAngle = baseStart + (TWO_PI * (seg.startIndex + seg.count)) / total - gapRad;
    if (endAngle <= startAngle) {
      const mid = (startAngle + endAngle) / 2;
      startAngle = mid - 0.01;
      endAngle = mid + 0.01;
    }

    out.push({
      d: describeArcPathWithRadiusStr(cx, cy, radius, rStr, startAngle, endAngle),
      tone: seg.tone,
      checkIds: seg.checkIds,
      isFullCircle: false,
    });
  }
  return out;
}
