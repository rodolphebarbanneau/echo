import type { SpaceId, GoalCheckId, GoalId } from "@echo/contracts";
import { groupDepthLimit } from "../sidebar/outline";
import { SEG_RANK } from "./orbitColors";
import {
  ORBIT_LOOSE_SPACE_ID,
  type OrbitActionMarkPlacement,
  type OrbitCluster,
  type OrbitDragState,
  type OrbitFrame,
  type OrbitGoalModel,
  type OrbitLaidResult,
  type OrbitLayoutMode,
  type OrbitMetrics,
  type OrbitPlace,
  type OrbitPlacedMember,
  type OrbitPlacedUnit,
  type OrbitSpaceActionPlacement,
  type OrbitSpaceCheckTick,
  type OrbitSpaceModel,
  type OrbitSpaceNodeId,
  type OrbitSpaceTab,
  type OrbitRect,
  type OrbitRingSegment,
  type OrbitRingTone,
  type OrbitScreenPoint,
  type OrbitUnitKind,
  type OrbitWorldModel,
  type OrbitWorldPoint,
} from "./orbitTypes";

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

const OB_REST = 2.5;
const OB_SAY = [
  [1.07, 0.73, 40],
  [0.96, 0, 16],
  [0.86, 0, 14],
] as const;

const OB_ZOOM = {
  z: [1.18, 1.12, 1.06, 1],
  near: 0.5,
  least: 16,
  part: [1, 0.8, 0.6, 0.4, 0.2, 0],
  worth: 36,
} as const;

const VIRTUAL_DESKTOP_METRICS: OrbitMetrics = {
  W: 1720,
  H: 1000,
  turn: false,
  small: false,
  u: 10,
  k: 1,
};

type NearbyEntry = readonly [number, number, number];
const NEARBY_CACHE = new Map<string, ReadonlyArray<NearbyEntry>>();
const LANDING_CACHE = new Map<string, OrbitWorldPoint | null>();
const LANDING_CACHE_MAX = 120;

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

function worldDist(a: OrbitWorldPoint, b: OrbitWorldPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function rectsOverlap(a: OrbitRect, b: OrbitRect, pad = 0): boolean {
  return (
    a.left < b.right + pad &&
    b.left < a.right + pad &&
    a.top < b.bottom + pad &&
    b.top < a.bottom + pad
  );
}

function unionRects(rects: ReadonlyArray<OrbitRect>): OrbitRect {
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

function shortActionName(ask: string, maxLen = 22): string {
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
  const open = space.goals.filter((g) => g.status !== "achieved");
  return open.length > 0 ? open : space.goals;
}

function spacePress(space: OrbitSpaceModel): number {
  if (space.openActions.length > 0) return space.minUrgency;
  if (space.workingCount > 0 || space.failedCount > 0 || space.waitingCount > 0) {
    return 10_000_000;
  }
  return 20_000_000;
}

/** Computes responsive canvas metrics (`u`, `k`, portrait `turn`, `small`) matching `mockup/js/orbit.js`. */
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

function buildSkirtedKeptBoxes(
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

function buildEffectiveKeptBoxes(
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

function isBoxFree(
  box: OrbitRect,
  metrics: OrbitMetrics,
  keptBoxes: ReadonlyArray<OrbitRect>,
): boolean {
  const u = metrics.u;
  if (
    box.left < 2 * u ||
    box.right > metrics.W - 2 * u ||
    box.top < 5.5 * u ||
    box.bottom > metrics.H - 2 * u
  ) {
    return false;
  }
  for (const k of keptBoxes) {
    if (rectsOverlap(box, k)) return false;
  }
  return true;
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

/** Snaps a radial distance to the nearest `OB_GRID` orbit `>= least`. */
export function obRide(radius: number, least = 0): number {
  let best: number = OB_GRID[OB_GRID.length - 1]!;
  for (const v of OB_GRID) {
    if (v >= least - 0.01 && Math.abs(v - radius) < Math.abs(best - radius)) {
      best = v;
    }
  }
  return best;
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
  const goals = getRingedGoals(space).slice(0, 3);
  const u = metrics.u;
  return goals.map((goal, j) => ({
    goal,
    radius: discSize / 2 + (1.1 + j * 0.85) * u * z,
    width: 0.34 * u * z,
  }));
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
  const items = effLod > 1 ? [] : every.length > 3 ? every.slice(0, 2) : every;
  const overflowCount = every.length - items.length;

  const ringZ = focused ? Math.max(z, OB_BIG) : z * (effLod > 1 ? OB_LEAST : 1);
  const rings = computeRootGoalRings(space, discSize, metrics, ringZ);
  const outer = rings.length > 0 ? rings[rings.length - 1]!.radius : discSize / 2;

  const n = items.length + (overflowCount > 0 ? 1 : 0);
  const aimCenter = frameCenter ?? computeRootCenter(metrics);
  const tall = metrics.turn;
  const top =
    isLeft !== undefined ? isLeft : tall ? center[1] < aimCenter[1] : center[0] < aimCenter[0];
  const pillSide: 1 | -1 = top ? 1 : -1;

  if (items.length === 0) {
    return { marks: [], overflowCount, pillSide };
  }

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

  const marks: Array<OrbitActionMarkPlacement> = items.map((action, j) => {
    const angleDeg = baseDeg + (j - (n - 1) / 2) * spreadDeg * down;
    const angle = degToRad(angleDeg);
    const dx = R * Math.cos(angle);
    const dy = R * Math.sin(angle);
    return {
      action,
      offset: [dx, dy],
      screen: [center[0] + dx, center[1] + dy],
      size,
      angle,
    };
  });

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

  // Faithful mockup `obLayers` + `obSpace` tab-aware focal scaling (`mockup/js/orbit.js:726-743`):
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
  const tied = new Map<
    string,
    {
      readonly ringIndex: number;
      readonly goalId: GoalId;
      readonly checkId: GoalCheckId;
      readonly angleDeg: number;
    }
  >();
  const ticks: Array<OrbitSpaceCheckTick> = [];
  visibleGoals.forEach((goal, k) => {
    const ordered = [...goal.checks].sort((a, b) => SEG_RANK[a.tone] - SEG_RANK[b.tone]);
    const count = ordered.length;
    if (count === 0) return;
    const ringRadius = (baseR0 + k * baseDr) * zr;
    ordered.forEach((check, slot) => {
      const midDeg = -90 + (360 * (slot + 0.5)) / count;
      const action = every.find((x) => {
        if (tied.has(x.id)) return false;
        if (x.checkId !== null) return x.checkId === check.id;
        return x.goalId === goal.id && !check.met;
      });
      if (action) {
        tied.set(action.id, {
          ringIndex: k,
          goalId: goal.id,
          checkId: check.id,
          angleDeg: midDeg,
        });
      } else if (sel === null && effTab === "goals") {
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
    });
  });

  const sep = R > 0 ? ((actionSize * 1.08 + 1.3 * u * f) / R) * (180 / Math.PI) : 30;
  const maxSpots = Math.min(14, Math.max(0, Math.floor(360 / Math.max(1, sep) + 0.01)));
  const spots = every.slice(0, maxSpots).map((action, j) => {
    const t = tied.get(action.id) ?? null;
    const rawDeg = t ? t.angleDeg : 150 + j * sep;
    return {
      action,
      t,
      a: ((rawDeg % 360) + 360) % 360,
    };
  });
  spots.sort((a, b) => a.a - b.a);

  if (spots.length > 0) {
    if (spots.length * sep > 300) {
      const firstA = spots[0]!.a;
      spots.forEach((s, j) => {
        s.a = firstA + (j * 360) / spots.length;
      });
    } else {
      for (let j = 1; j < spots.length; j += 1) {
        spots[j]!.a = Math.max(spots[j]!.a, spots[j - 1]!.a + sep);
      }
      for (let j = spots.length - 1; j >= 0; j -= 1) {
        const limit = j < spots.length - 1 ? spots[j + 1]!.a - sep : spots[0]!.a + 360 - sep;
        spots[j]!.a = Math.min(spots[j]!.a, limit);
      }
    }
  }

  const actions: ReadonlyArray<OrbitSpaceActionPlacement> = spots.map(({ action, t, a }) => {
    const angle = degToRad(a);
    return {
      action,
      angle,
      radius: R,
      screen: [center[0] + R * Math.cos(angle), center[1] + R * Math.sin(angle)],
      size: actionSize,
      ringIndex: t ? t.ringIndex : null,
      tiedGoalId: t ? t.goalId : null,
      tiedCheckId: t ? t.checkId : null,
    };
  });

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

/** Computes bottom-left corner geometry for Action View (`obInside` in `mockup/js/orbit.js`). */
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

interface InternalUnit {
  readonly id: string;
  readonly kind: OrbitUnitKind;
  readonly label: string;
  readonly all: ReadonlyArray<OrbitSpaceModel>;
  readonly shown: ReadonlyArray<OrbitSpaceModel>;
  readonly rest: ReadonlyArray<OrbitSpaceModel>;
  readonly clusterId: string | undefined;
  readonly clusterAnchor: OrbitWorldPoint | undefined;
  readonly clusterT: number | undefined;
}

interface UnitForm {
  readonly s: 0 | 1;
  readonly r: number;
  readonly at: OrbitWorldPoint;
  readonly pts: ReadonlyArray<OrbitWorldPoint>;
  readonly more: OrbitWorldPoint | null;
  readonly head: OrbitWorldPoint | null;
}

interface SettledUnit {
  readonly form: UnitForm;
  readonly feet: ReadonlyArray<OrbitRect>;
  readonly box: OrbitRect;
  readonly free: boolean;
  readonly wantedAt: OrbitWorldPoint;
}

type LookFn = (
  p: OrbitSpaceModel,
  un: InternalUnit,
) => { readonly big: boolean; readonly z: number };

function unitPress(un: InternalUnit): number {
  if (un.all.length === 0) return 20_000_000;
  let min = Number.POSITIVE_INFINITY;
  for (const p of un.all) {
    const v = spacePress(p);
    if (v < min) min = v;
  }
  return min;
}

function obNameWide(p: OrbitSpaceModel, big: boolean, lod: 0 | 1 | 2): number {
  const [a, b, most] = OB_SAY[big ? 0 : lod];
  const nameLen = p.name.length;
  const subLen = p.statusLine.length;
  return (
    Math.max(
      Math.min(most, nameLen) * (big ? 1.36 : a),
      b > 0 ? (subLen + 2) * (big ? 0.8 : b) : 0,
    ) + 1
  );
}

function obHalf(p: OrbitSpaceModel, big: boolean, lod: 0 | 1 | 2, turn: boolean): number {
  const effLod: 0 | 1 | 2 = big ? 0 : lod;
  const z = big ? OB_BIG : 1;
  const n = effLod > 1 ? Math.min(1, p.openActions.length) : Math.min(3, p.openActions.length);
  const rings = Math.min(3, getRingedGoals(p).length);
  const outer = (2.3 + (rings > 0 ? 1.1 + (rings - 1) * 0.85 : 0)) * z;
  const R = outer + (big ? OB_REACH[0] : OB_REACH[1]);
  const spread = big ? (n < 3 ? 56 : 40) : 34;
  const size = big ? 4.6 : 3.4;
  const fan = n > 0 ? R * Math.sin(degToRad(((n - 1) / 2) * spread + OB_TILT)) + size / 2 + 0.3 : 0;
  return Math.max(
    outer + 0.5,
    2.7,
    fan,
    turn ? obNameWide(p, big, lod) / 2 + 0.3 : 0,
    turn && big && n > 1 ? fan + 5 : 0,
  );
}

function obShape(
  p: OrbitSpaceModel,
  dir: 1 | -1,
  z: number,
  big: boolean,
  lod: 0 | 1 | 2,
  metrics: OrbitMetrics,
  shapeCache: Map<string, ReadonlyArray<OrbitRect>>,
): ReadonlyArray<OrbitRect> {
  const effLod: 0 | 1 | 2 = big ? 0 : lod;
  const key = `${p.id}|${dir}|${z}|${big ? 1 : 0}|${effLod}|${metrics.turn ? 1 : 0}|${metrics.u.toFixed(2)}`;
  const cached = shapeCache.get(key);
  if (cached) return cached;

  const u = metrics.u;
  const zz = big ? OB_BIG : z * (effLod > 1 ? OB_LEAST : 1);
  const rings = Math.min(3, getRingedGoals(p).length);
  const outer = (2.3 + (rings > 0 ? 1.1 + (rings - 1) * 0.85 : 0)) * zz;
  const every = p.openActions;
  const n = effLod > 1 ? Math.min(1, every.length) : Math.min(3, every.length);
  const half = obHalf(p, big, lod, metrics.turn) * (big ? 1 : zz);
  const disc = outer + 2.1 * zz;
  const type = big ? 1 : zz < 1 ? 0.84 : 1;
  const text = obNameWide(p, big, lod) * type;
  const lines = effLod > 0 ? 1 : 2;
  const nameH = ((big ? 3.4 : 2.7 * type) * lines) / 2;

  let boxes: ReadonlyArray<OrbitRect>;
  if (metrics.turn) {
    const deep =
      n > 0
        ? outer + (big ? OB_REACH[0] + 2.3 + 4.4 : effLod > 1 ? 3.4 * zz : (OB_REACH[1] + 1.7) * zz)
        : outer + 0.4;
    const near = outer + OB_NAME[big ? 0 : 1] * 0.5;
    const far = near + nameH * 2 + 0.3;
    const a0 = Math.min(0, -dir * deep) * u;
    const a1 = Math.max(0, -dir * deep) * u;
    const n0 = Math.min(dir * near, dir * far) * u;
    const n1 = Math.max(dir * near, dir * far) * u;
    boxes = [
      { left: -half * u, top: a0, right: half * u, bottom: a1 },
      { left: -disc * u, top: -disc * u, right: disc * u, bottom: disc * u },
      { left: -(text / 2) * u, top: n0, right: (text / 2) * u, bottom: n1 },
    ];
  } else {
    let said = 0;
    if (big && n > 0) {
      let maxW = 0;
      for (const act of every.slice(0, 3)) {
        const w = Math.min(16, shortActionName(act.ask).length * 0.84);
        if (w > maxW) maxW = w;
      }
      said = maxW + 4.4;
    }
    const inner =
      n > 0
        ? outer +
          (big ? OB_REACH[0] + 2.3 + said : effLod > 1 ? 3.4 * zz : (OB_REACH[1] + 1.7) * zz)
        : outer + 2.1 * zz;
    const far = (outer + OB_NAME[big ? 0 : 1] + text) * u;
    const a0 = Math.min(dir * -inner * u, 0);
    const a1 = Math.max(dir * -inner * u, 0);
    const n0 = Math.min(0, dir * far);
    const n1 = Math.max(0, dir * far);
    boxes = [
      { left: a0, top: -half * u, right: a1, bottom: half * u },
      { left: -disc * u, top: -disc * u, right: disc * u, bottom: disc * u },
      { left: n0, top: -nameH * u, right: n1, bottom: nameH * u },
    ];
  }

  shapeCache.set(key, boxes);
  return boxes;
}

function obHeadWidth(label: string): number {
  return Math.min(label.length * 0.9, CLUSTER_LABEL_WIDTH) + 5;
}

function obHeadRoom(un: InternalUnit, turn: boolean): number {
  return turn ? obHeadWidth(un.label) + 2 : OB_HEAD;
}

function obLookOf(
  units: ReadonlyArray<InternalUnit>,
  hotSpaceId: OrbitSpaceNodeId | null,
  flat: boolean,
): LookFn {
  const own = hotSpaceId
    ? (units.find((un) => un.shown.some((p) => p.id === hotSpaceId)) ?? null)
    : null;
  return (p, un) => ({
    big: own !== null && p.id === hotSpaceId,
    z: own !== null && un !== own && !flat ? OB_BACK : 1,
  });
}

function obForm(
  un: InternalUnit,
  at: OrbitWorldPoint,
  hotSpaceId: OrbitSpaceNodeId | null,
  lod: 0 | 1 | 2,
  turn: boolean,
  minRadius = 0,
): UnitForm {
  const s: 0 | 1 = at.x < 0 ? 1 : 0;
  const dir: 1 | -1 = s ? -1 : 1;
  const r0 = Math.hypot(at.x, at.y);

  if (un.kind === "space") {
    const to = obSnap(at, minRadius);
    const r = obRide(r0, minRadius);
    return {
      s,
      r,
      at: to,
      pts: [to],
      more: null,
      head: null,
    };
  }

  const run = (hs: ReadonlyArray<number>): ReadonlyArray<number> => {
    const out: Array<number> = [];
    for (let j = 0; j < hs.length; j += 1) {
      out.push(j > 0 ? out[j - 1]! + hs[j - 1]! + hs[j]! + OB_GAP : 0);
    }
    return out;
  };

  const hasMore = un.rest.length > 0;
  const moreHalf = hasMore ? [turn ? 7.5 : OB_REST] : [];
  const lead = obHeadRoom(un, turn);
  const hs0 = [...un.shown.map((p) => obHalf(p, false, lod, turn)), ...moreHalf];
  const hs = [...un.shown.map((p) => obHalf(p, p.id === hotSpaceId, lod, turn)), ...moreHalf];
  const last = hs.length - 1;
  const k = un.shown.findIndex((p) => p.id === hotSpaceId);

  const off0 = run(hs0);
  const off = run(hs);
  const rel = off.map((v, j) => -off0[last]! / 2 + (k < 0 ? off0[j]! : off0[k]! + v - off[k]!));
  const a = rel[0]! - hs[0]! - lead;
  const b = rel[last]! + hs[last]!;
  const r = obRide(r0, Math.max(minRadius, (b - a) / 1.8, (at.y + b) / 0.9, (-at.y - a) / 0.9));
  const reach = 0.9 * r;
  const y = Math.max(-reach - a, Math.min(reach - b, at.y));
  const on = (yy: number): OrbitWorldPoint => ({
    x: dir * Math.sqrt(Math.max(0, r * r - yy * yy)),
    y: yy,
  });
  const allPts = rel.map((v) => on(y + v));
  const anchor = on(y);
  const head = on(y + rel[0]! - hs[0]! - (turn ? 2.2 : lead / 2));

  return {
    s,
    r,
    at: { x: anchor.x, y },
    pts: allPts.slice(0, un.shown.length),
    more: hasMore ? (allPts[last] ?? null) : null,
    head,
  };
}

function obFeet(
  un: InternalUnit,
  form: UnitForm,
  look: LookFn,
  frame: OrbitFrame,
  lod: 0 | 1 | 2,
  metrics: OrbitMetrics,
  shapeCache: Map<string, ReadonlyArray<OrbitRect>>,
): ReadonlyArray<OrbitRect> {
  const u = metrics.u;
  const dir: 1 | -1 = form.s ? -1 : 1;
  const boxes: Array<OrbitRect> = [];

  for (let j = 0; j < un.shown.length; j += 1) {
    const p = un.shown[j]!;
    const pt = form.pts[j]!;
    const [x, y] = obPx(pt, frame, metrics);
    const how = look(p, un);
    for (const b of obShape(p, dir, how.z, how.big, lod, metrics, shapeCache)) {
      boxes.push({
        left: b.left + x,
        top: b.top + y,
        right: b.right + x,
        bottom: b.bottom + y,
      });
    }
  }

  if (form.head) {
    const [x, y] = obPx(form.head, frame, metrics);
    const wide = obHeadWidth(un.label) * u;
    const tall = 1.5 * u;
    boxes.push(
      metrics.turn || dir > 0
        ? { left: x - 0.8 * u, top: y - tall, right: x + wide, bottom: y + tall }
        : { left: x - wide, top: y - tall, right: x + 0.8 * u, bottom: y + tall },
    );
  }

  if (form.more) {
    const [x, y] = obPx(form.more, frame, metrics);
    const disc = 2.2 * u;
    const wide = 16 * u;
    boxes.push(
      metrics.turn
        ? {
            left: x - 7.5 * u,
            top: y - (dir < 0 ? 6.4 * u : disc),
            right: x + 7.5 * u,
            bottom: y + (dir < 0 ? disc : 6.4 * u),
          }
        : dir > 0
          ? { left: x - disc, top: y - disc, right: x + wide, bottom: y + disc }
          : { left: x - wide, top: y - disc, right: x + disc, bottom: y + disc },
    );
  }

  return boxes;
}

function obNearby(w: OrbitWorldPoint, minRadius = 0): ReadonlyArray<NearbyEntry> {
  const key = `${w.x.toFixed(2)}|${w.y.toFixed(2)}|${minRadius.toFixed(2)}`;
  const cached = NEARBY_CACHE.get(key);
  if (cached) return cached;

  const r0 = Math.hypot(w.x, w.y);
  const a0 = Math.atan2(w.y, r0 < 0.01 ? 1 : w.x);
  const out: Array<NearbyEntry> = [];

  for (const r of OB_GRID) {
    if (r < minRadius - 0.01) continue;
    if (Math.abs(r - r0) > OB_REACH_FOR) continue;
    const most = Math.min(Math.floor(Math.PI * r), OB_REACH_FOR);
    for (let j = -most; j <= most; j += 1) {
      const a = a0 + j / r;
      const x = r * Math.cos(a);
      const y = r * Math.sin(a);
      const d = Math.hypot(x - w.x, y - w.y);
      if (d <= OB_REACH_FOR) {
        out.push([x, y, d + OB_STAY * Math.abs(r - r0)]);
      }
    }
  }

  out.sort((p, q) => p[2] - q[2]);
  if (NEARBY_CACHE.size > 400) NEARBY_CACHE.clear();
  NEARBY_CACHE.set(key, out);
  return out;
}

/** A single Space has two fixed footprints, mirrored at the central axis. Reject
 * occupied candidates on the orbital grid without repeatedly allocating a form,
 * snapping an already snapped coordinate or recalculating the label geometry. */
function singleSpaceProbe(
  unit: InternalUnit,
  look: LookFn,
  frame: OrbitFrame,
  lod: 0 | 1 | 2,
  metrics: OrbitMetrics,
  shapeCache: Map<string, ReadonlyArray<OrbitRect>>,
  kept: readonly OrbitRect[],
  taken: readonly OrbitRect[],
  pad: number,
) {
  const space = unit.shown[0];
  if (!space || unit.kind !== "space") return null;
  const { big, z } = look(space, unit);
  const left = obShape(space, -1, z, big, lod, metrics, shapeCache);
  const right = obShape(space, 1, z, big, lod, metrics, shapeCache);
  const scale = metrics.u * frame.z;
  const box = { left: 0, top: 0, right: 0, bottom: 0 };
  const fits = (x: number, y: number) => {
    const screenX = frame.c[0] + (metrics.turn ? -y : x) * scale;
    const screenY = frame.c[1] + (metrics.turn ? x : y) * scale;
    for (const shape of x < 0 ? left : right) {
      box.left = shape.left + screenX;
      box.top = shape.top + screenY;
      box.right = shape.right + screenX;
      box.bottom = shape.bottom + screenY;
      if (!isBoxFree(box, metrics, kept)) return false;
      for (const other of taken) {
        if (rectsOverlap(box, other, pad)) return false;
      }
    }
    return true;
  };
  // In one placement pass occupied space can only grow. Equivalent footprints
  // can skip every position already rejected for an earlier Space.
  return { fits, signature: JSON.stringify(right) };
}

function obSettle(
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
  shapeCache: Map<string, ReadonlyArray<OrbitRect>>,
): Map<string, SettledUnit> {
  const pad = 0.7 * metrics.u;
  const takenFeet: Array<OrbitRect> = [];
  const out = new Map<string, SettledUnit>();
  const look = obLookOf(units, hotSpaceId, flat);

  const meetsAny = (feet: ReadonlyArray<OrbitRect>): boolean => {
    for (const f of feet) {
      for (const k of takenFeet) {
        if (rectsOverlap(f, k, pad)) return true;
      }
    }
    return false;
  };

  const nextCandidate = new Map<string, number>();
  for (const un of units) {
    const w = want(un);
    let found: SettledUnit | null = null;
    if (un.id !== heldUnitId) {
      const probe = singleSpaceProbe(
        un,
        look,
        frame,
        lod,
        metrics,
        shapeCache,
        keptBoxes,
        takenFeet,
        pad,
      );
      const key = probe ? [w.x, w.y, probe.signature].join("|") : null;
      const candidates = obNearby(w, minRadius);
      let index = key ? (nextCandidate.get(key) ?? 0) : 0;
      for (; index < candidates.length; index += 1) {
        const [x, y] = candidates[index]!;
        if (probe && !probe.fits(x, y)) continue;
        const form = obForm(un, { x, y }, hotSpaceId, lod, metrics.turn, minRadius);
        const feet = obFeet(un, form, look, frame, lod, metrics, shapeCache);
        if (feet.every((b) => isBoxFree(b, metrics, keptBoxes)) && !meetsAny(feet)) {
          found = { form, feet, box: unionRects(feet), free: true, wantedAt: w };
          break;
        }
      }
      if (key) nextCandidate.set(key, index + 1);
    }
    if (!found) {
      const form = obForm(un, w, hotSpaceId, lod, metrics.turn, minRadius);
      const feet = obFeet(un, form, look, frame, lod, metrics, shapeCache);
      found = { form, feet, box: unionRects(feet), free: false, wantedAt: w };
    }
    if (found.free) {
      takenFeet.push(...found.feet);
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
  shapeCache: Map<string, ReadonlyArray<OrbitRect>>,
): Map<string, OrbitWorldPoint> {
  const pad = 0.9 * metrics.u;
  const frame: OrbitFrame = { c: computeRootCenter(metrics, keptBoxes), z: 1 };
  const look = obLookOf(units, null, flat);
  const takenFeet: Array<OrbitRect> = [];
  const out = new Map<string, OrbitWorldPoint>();
  const load: [number, number] = [0, 0];

  const meetsAny = (feet: ReadonlyArray<OrbitRect>): boolean => {
    for (const f of feet) {
      for (const k of takenFeet) {
        if (rectsOverlap(f, k, pad)) return true;
      }
    }
    return false;
  };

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
    singleSpaceProbe(un, look, frame, lod, metrics, shapeCache, keptBoxes, takenFeet, pad);
  const fits = (
    un: InternalUnit,
    at: OrbitWorldPoint,
    probe: ReturnType<typeof probeFor>,
  ): ReadonlyArray<OrbitRect> | null => {
    if (probe && !probe.fits(at.x, at.y)) return null;
    const feet = feetAt(un, at);
    return feet.every((b) => isBoxFree(b, metrics, keptBoxes)) && !meetsAny(feet) ? feet : null;
  };

  const take = (un: InternalUnit, at: OrbitWorldPoint, feet: ReadonlyArray<OrbitRect>): void => {
    const box = unionRects(feet);
    out.set(un.id, at);
    takenFeet.push(...feet);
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
      const filled = probe ? (filledRings.get(probe.signature) ?? new Set<number>()) : null;
      if (probe && filled) filledRings.set(probe.signature, filled);
      const from =
        j < Math.max(1, Math.round(n * 0.3)) ? 1 : j < Math.max(2, Math.round(n * 0.65)) ? 2 : 3;
      const pref: 0 | 1 = load[1] < load[0] ? 1 : 0;
      const tryOrbit = (k: number): boolean => {
        const r = ORBITS[k]!;
        if (r < minRadius - 0.01 || filled?.has(k)) return false;
        const top = Math.floor(0.86 * r);
        let best: {
          readonly at: OrbitWorldPoint;
          readonly feet: ReadonlyArray<OrbitRect>;
          readonly cost: number;
        } | null = null;
        for (const s of [pref, (1 - pref) as 0 | 1] as const) {
          for (let d = 0; d <= top && !(best && best.cost <= d); d += 1) {
            const ys = d > 0 ? [-d, d] : [0];
            for (const y of ys) {
              const at = on(r, s, y);
              const cost = d + (s === pref ? 0 : 5);
              if (best && best.cost <= cost) continue;
              const feet = fits(un, at, probe);
              if (feet) best = { at, feet, cost };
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

export function rootLayoutOrder(
  world: OrbitWorldModel,
  order: readonly string[],
): readonly string[] {
  return orbitUnitIds(world, null, order);
}

function obOrderUnits(
  units: ReadonlyArray<InternalUnit>,
  order: ReadonlyArray<string>,
): ReadonlyArray<InternalUnit> {
  if (order.length === 0) return units;
  const idxMap = new Map<string, number>();
  order.forEach((id, idx) => idxMap.set(id, idx));
  return units
    .map((un, idx) => ({ un, ord: idxMap.get(un.id) ?? order.length, idx }))
    .sort((a, b) => a.ord - b.ord || a.idx - b.idx)
    .map((entry) => entry.un);
}

function computeWants(
  units: ReadonlyArray<InternalUnit>,
  layoutMode: OrbitLayoutMode,
  places: Readonly<Record<string, OrbitPlace>>,
  lod: 0 | 1 | 2,
  metrics: OrbitMetrics,
  keptBoxes: ReadonlyArray<OrbitRect>,
  flat: boolean,
  minRadius: number,
  shapeCache: Map<string, ReadonlyArray<OrbitRect>>,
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
    const virtualCache = new Map<string, ReadonlyArray<OrbitRect>>();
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

function obNear(
  units: ReadonlyArray<InternalUnit>,
  rest: ReadonlyMap<string, SettledUnit>,
  hotSpaceId: OrbitSpaceNodeId,
  lod: 0 | 1 | 2,
  metrics: OrbitMetrics,
  keptBoxes: ReadonlyArray<OrbitRect>,
  flat: boolean,
  minRadius: number,
  shapeCache: Map<string, ReadonlyArray<OrbitRect>>,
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
  const others = units.filter((un) => un !== own).map((un) => [un, rest.get(un.id)!] as const);
  const big = obForm(own, mine.form.at, hotSpaceId, lod, metrics.turn, minRadius);

  const k = Math.max(OB_ZOOM.near, Math.min(1, (OB_ZOOM.least * u) / d0));
  const aim: OrbitScreenPoint = [(c[0] - P[0]) * (1 - k), (c[1] - P[1]) * (1 - k)];

  const tries: Array<{
    readonly z: number;
    readonly sx: number;
    readonly sy: number;
    readonly score: number;
  }> = [];
  for (const z of OB_ZOOM.z) {
    for (const fx of OB_ZOOM.part) {
      for (const fy of OB_ZOOM.part) {
        const sx = aim[0] * fx;
        const sy = aim[1] * fy;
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

  for (const strict of [true, false]) {
    for (const t of tries) {
      const frame: OrbitFrame = {
        c: [P[0] + t.sx + t.z * (c[0] - P[0]), P[1] + t.sy + t.z * (c[1] - P[1])],
        z: t.z,
      };
      const othersFit = others.every(
        ([un, was]) =>
          !was.free ||
          obFeet(un, was.form, look, frame, lod, metrics, shapeCache).every((b) =>
            isBoxFree(b, metrics, keptBoxes),
          ),
      );
      if (!othersFit) continue;
      if (
        !strict ||
        obFeet(own, big, look, frame, lod, metrics, shapeCache).every((b) =>
          isBoxFree(b, metrics, keptBoxes),
        )
      ) {
        return frame;
      }
    }
  }

  return calm;
}

function buildShownSlice(
  all: ReadonlyArray<OrbitSpaceModel>,
  focusedSpaceId: OrbitSpaceNodeId | null,
  heldSpaceId: OrbitSpaceNodeId | null,
): {
  readonly shown: ReadonlyArray<OrbitSpaceModel>;
  readonly rest: ReadonlyArray<OrbitSpaceModel>;
} {
  if (all.length <= OB_SLOTS) {
    return { shown: all, rest: [] };
  }
  const must = new Set<OrbitSpaceNodeId>();
  if (focusedSpaceId) must.add(focusedSpaceId);
  if (heldSpaceId) must.add(heldSpaceId);

  const list = all.filter((p, j) => j < OB_SLOTS - 1 || must.has(p.id));
  for (let j = list.length - 1; j >= 0 && list.length > OB_SLOTS - 1; j -= 1) {
    if (!must.has(list[j]!.id)) {
      list.splice(j, 1);
    }
  }
  const shownSet = new Set(list.map((p) => p.id));
  const rest = all.filter((p) => !shownSet.has(p.id));
  return { shown: list, rest };
}

function singleSpaceUnit(space: OrbitSpaceModel): InternalUnit {
  return {
    id: space.id,
    kind: "space",
    label: space.name,
    all: [space],
    shown: [space],
    rest: [],
    clusterId: undefined,
    clusterAnchor: undefined,
    clusterT: undefined,
  };
}

/** Project one level only. A child group takes its first leaf's slot, keeps its
 * own member order, and counts as a single unit for placement and pagination. */
function scopeUnits(
  world: OrbitWorldModel,
  parentId: string | null,
  order: readonly string[],
  focusedSpaceId: OrbitSpaceNodeId | null,
  heldSpaceId: OrbitSpaceNodeId | null,
): readonly InternalUnit[] {
  const keys = new Set<OrbitSpaceNodeId>(
    parentId === null
      ? world.spaces.map((space) => space.id)
      : world.clusters.find((cluster) => cluster.id === parentId)?.spaces,
  );
  const owners = new Map<OrbitSpaceNodeId, { cluster: OrbitCluster; all: OrbitSpaceModel[] }>();
  const groupIds = new Set<string>();
  for (const cluster of world.clusters) {
    if ((cluster.parentId ?? null) !== parentId || groupIds.has(cluster.id)) continue;
    if (world.spacesById.has(cluster.id as SpaceId)) continue;
    const group = { cluster, all: [] as OrbitSpaceModel[] };
    for (const id of cluster.spaces) {
      const space = world.spacesById.get(id);
      if (!space || space.isLoose || !keys.has(id) || owners.has(id)) continue;
      group.all.push(space);
      owners.set(id, group);
    }
    if (group.all.length) groupIds.add(cluster.id);
  }
  const units: InternalUnit[] = [];
  for (const id of keys) {
    const space = world.spacesById.get(id);
    if (!space) continue;
    const group = owners.get(id);
    if (!group) units.push(singleSpaceUnit(space));
    else if (groupIds.delete(group.cluster.id)) {
      const { cluster, all } = group;
      units.push({
        id: cluster.id,
        kind: "cluster",
        label: cluster.name || "Cluster",
        all,
        ...buildShownSlice(all, focusedSpaceId, heldSpaceId),
        clusterId: cluster.id,
        clusterAnchor: cluster.at,
        clusterT: cluster.t,
      });
    }
  }
  return obOrderUnits(units, order);
}

/** Full level order before paging, shared with the zoom pager and keyboard navigation. */
export function orbitUnitIds(
  world: OrbitWorldModel,
  parentId: string | null,
  order: readonly string[] = [],
): readonly string[] {
  return scopeUnits(world, parentId, order, null, null).map((unit) => unit.id);
}

function orderPeers(
  units: readonly OrbitPlacedUnit[],
  unitId: string,
  fromClusterId: string | null,
) {
  return units.filter((unit) =>
    fromClusterId ? unit.id !== fromClusterId || unit.memberIds.length > 1 : unit.id !== unitId,
  );
}

/** Reinsert against a visible neighbor, preserving all other pages and offscreen units. */
export function orbitOrderAfterDrop(
  order: readonly string[],
  visible: readonly OrbitPlacedUnit[],
  drag: OrbitDragState,
): readonly string[] {
  if (drag.orderInsertIndex === null) return order;
  const peers = orderPeers(visible, drag.unitId, drag.fromClusterId);
  const next = peers[drag.orderInsertIndex];
  const previous = peers[drag.orderInsertIndex - 1];
  const id = drag.spaceId ?? drag.unitId;
  const emptied = visible.find((unit) => unit.id === drag.fromClusterId)?.memberIds.length === 1;
  const result = order.filter((key) => key !== id && !(emptied && key === drag.fromClusterId));
  const index = next ? result.indexOf(next.id) : previous ? result.indexOf(previous.id) + 1 : -1;
  if (index < 0) return order;
  result.splice(index, 0, id);
  return result;
}

function buildInternalUnits(input: {
  readonly world: OrbitWorldModel;
  readonly level: "root" | "cluster";
  readonly clusterId?: string | null | undefined;
  readonly clusterPage?: number | undefined;
  readonly order?: readonly string[] | undefined;
  readonly focusedSpaceId: OrbitSpaceNodeId | null;
  readonly heldUnitId?: string | null | undefined;
  readonly excludedSpaceId?: OrbitSpaceNodeId | null | undefined;
}) {
  const { world, level, clusterId, clusterPage, focusedSpaceId, heldUnitId, excludedSpaceId } = input;
  if (level === "cluster" && !clusterId) return { count: 0, units: [] };
  const all = scopeUnits(
    world,
    level === "cluster" ? clusterId! : null,
    input.order ?? [],
    focusedSpaceId,
    (heldUnitId as OrbitSpaceNodeId | undefined) ?? null,
  );
  const count = all.length;
  const last = Math.ceil(count / CLUSTER_PAGE_SIZE) - 1;
  const page = Math.max(0, Math.min(last, Math.floor(clusterPage ?? 0)));
  const units =
    level === "cluster"
      ? all.slice(page * CLUSTER_PAGE_SIZE, (page + 1) * CLUSTER_PAGE_SIZE)
      : all;
  if (!excludedSpaceId) return { count, units };

  // Split the held member after paging so its preview never ejects a neighbor
  // from the page. A named group keeps its anchor until the last leaf leaves.
  const preview = units.flatMap((unit) => {
    if (unit.kind !== "cluster") return [unit];
    const held = unit.all.find((space) => space.id === excludedSpaceId);
    if (!held) return [unit];
    const rest = unit.all.filter((space) => space !== held);
    const detached = singleSpaceUnit(held);
    if (!rest.length) return [detached];
    return [{ ...unit, all: rest, ...buildShownSlice(rest, focusedSpaceId, null) }, detached];
  });
  return { count, units: preview };
}

/**
 * Computes a complete frame of the Orbit Root or Cluster canvas:
 * layout modes (`""` Free, `"needs"`, `"order"`), manual clusters,
 * collision settlement, progressive LOD (`0 -> 1 -> 2`), `lost[]`, focus camera (`obNear`),
 * and Solo Focus. Pure function — never mutates `places` or DOM.
 */
export function computeOrbitLayout(input: {
  readonly world: OrbitWorldModel;
  readonly metrics: OrbitMetrics;
  readonly level: "root" | "cluster";
  readonly clusterId?: string | null | undefined;
  readonly clusterPage?: number | undefined;
  readonly layoutMode: OrbitLayoutMode;
  readonly places: Readonly<Record<string, OrbitPlace>>;
  readonly order: ReadonlyArray<string>;
  readonly focusedUnitId: string | null;
  readonly focusedSpaceId: OrbitSpaceNodeId | null;
  readonly heldUnitId?: string | null | undefined;
  readonly heldWorld?: OrbitWorldPoint | null | undefined;
  readonly kept?: ReadonlyArray<OrbitRect> | undefined;
  readonly excludedSpaceId?: OrbitSpaceNodeId | null | undefined;
  readonly fixedLod?: 0 | 1 | 2 | undefined;
}): OrbitLaidResult {
  const {
    world,
    metrics,
    level,
    clusterId,
    clusterPage,
    layoutMode,
    places,
    order,
    focusedUnitId,
    focusedSpaceId,
    heldUnitId = null,
    heldWorld = null,
    kept,
    excludedSpaceId = null,
    fixedLod,
  } = input;

  const isClusterLevel = level === "cluster";
  const minRadius = isClusterLevel ? ORBITS[0] : 0;

  // Resolve effective focused space id (disabled while dragging).
  let effectiveHotSpaceId: OrbitSpaceNodeId | null = heldUnitId ? null : focusedSpaceId;
  if (!heldUnitId && !effectiveHotSpaceId && focusedUnitId) {
    if (world.spacesById.has(focusedUnitId as OrbitSpaceNodeId)) {
      effectiveHotSpaceId = focusedUnitId as OrbitSpaceNodeId;
    }
  }

  const activePlaces: Readonly<Record<string, OrbitPlace>> = layoutMode === "" ? places : {};

  const { units: allUnits, count } = buildInternalUnits({
    world,
    level,
    clusterId,
    clusterPage,
    order: layoutMode === "order" ? order : undefined,
    focusedSpaceId: effectiveHotSpaceId,
    heldUnitId,
    excludedSpaceId,
  });
  const { rootCenter, keptBoxes } = buildEffectiveKeptBoxes(metrics, kept, level, count);
  const calmFrame: OrbitFrame = { c: rootCenter, z: 1 };

  if (allUnits.length === 0) {
    return {
      unitCount: count,
      metrics,
      frame: calmFrame,
      lod: fixedLod ?? 0,
      solo: false,
      rings: [],
      units: [],
      lost: [],
      focusedUnitId: null,
      focusedSpaceId: null,
    };
  }

  const priorityOf = (un: InternalUnit): number => {
    if (heldUnitId && heldUnitId === un.id) return -2;
    const saved = activePlaces[un.id];
    if (saved && saved.t > 0) return -saved.t / 1e14;
    if (un.clusterT && un.clusterT > 0 && layoutMode === "") return -un.clusterT / 1e14;
    return 1;
  };

  const rankUnits = (list: ReadonlyArray<InternalUnit>): ReadonlyArray<InternalUnit> =>
    list
      .map((un, idx) => ({ un, prio: priorityOf(un), idx }))
      .sort((a, b) => a.prio - b.prio || a.idx - b.idx)
      .map((entry) => entry.un);

  const shapeCache = new Map<string, ReadonlyArray<OrbitRect>>();

  const settleAtLod = (
    list: ReadonlyArray<InternalUnit>,
    lod: 0 | 1 | 2,
    fixedWants?: ReadonlyMap<string, OrbitWorldPoint>,
  ): {
    readonly settled: Map<string, SettledUnit>;
    readonly wants: ReadonlyMap<string, OrbitWorldPoint>;
  } => {
    const wants =
      fixedWants ??
      computeWants(
        list,
        layoutMode,
        activePlaces,
        lod,
        metrics,
        keptBoxes,
        isClusterLevel,
        minRadius,
        shapeCache,
      );
    const settled = obSettle(
      rankUnits(list),
      (un) =>
        heldUnitId === un.id && heldWorld ? heldWorld : (wants.get(un.id) ?? { x: 54, y: 27 }),
      calmFrame,
      null,
      heldUnitId,
      lod,
      metrics,
      keptBoxes,
      isClusterLevel,
      minRadius,
      shapeCache,
    );
    return { settled, wants };
  };

  // Progressive LOD 0 -> 1 -> 2 until everything fits (skipped when `fixedLod` is pinned, e.g. during drag trials).
  let chosenLod: 0 | 1 | 2 = fixedLod ?? 0;
  let attempt = settleAtLod(allUnits, chosenLod);
  if (fixedLod === undefined) {
    for (const lod of [0, 1, 2] as const) {
      chosenLod = lod;
      // Free positions are seeded at fixed detail and are independent of this attempt.
      if (lod > 0)
        attempt = settleAtLod(allUnits, lod, layoutMode === "" ? attempt.wants : undefined);
      let allFree = true;
      for (const v of attempt.settled.values()) {
        if (!v.free) {
          allFree = false;
          break;
        }
      }
      if (allFree) break;
    }
  }

  // Unplaced units do not take up any footprint, so removing them never requires
  // a second settlement pass. Keep held and fixed-detail drag trials intact.
  const rest = attempt.settled;
  const visibleUnits: InternalUnit[] = [];
  const lostUnits: InternalUnit[] = [];
  for (const unit of allUnits) {
    if (fixedLod !== undefined || unit.id === heldUnitId || rest.get(unit.id)?.free) {
      visibleUnits.push(unit);
    } else {
      lostUnits.push(unit);
    }
  }

  const lost: ReadonlyArray<OrbitSpaceNodeId> = lostUnits.flatMap((un) => un.all.map((p) => p.id));

  const rankedVisible = rankUnits(visibleUnits);

  // Focus camera & Solo Focus logic.
  const own = effectiveHotSpaceId
    ? (visibleUnits.find((un) => un.shown.some((p) => p.id === effectiveHotSpaceId)) ?? null)
    : null;

  let solo = Boolean(own && (metrics.small || chosenLod > 0));
  let frame: OrbitFrame =
    own && !solo && effectiveHotSpaceId
      ? obNear(
          visibleUnits,
          rest,
          effectiveHotSpaceId,
          chosenLod,
          metrics,
          keptBoxes,
          isClusterLevel,
          minRadius,
          shapeCache,
        )
      : calmFrame;

  let laid =
    own && !solo && effectiveHotSpaceId
      ? obSettle(
          [own, ...rankedVisible.filter((un) => un !== own)],
          (un) => rest.get(un.id)!.form.at,
          frame,
          effectiveHotSpaceId,
          null,
          chosenLod,
          metrics,
          keptBoxes,
          isClusterLevel,
          minRadius,
          shapeCache,
        )
      : rest;

  // If focusing displaced any previously-free unit out of room, fall back to Solo Focus.
  if (
    own &&
    !solo &&
    visibleUnits.some((un) => (rest.get(un.id)?.free ?? false) && !(laid.get(un.id)?.free ?? false))
  ) {
    solo = true;
    frame = calmFrame;
    laid = rest;
  }

  const look = obLookOf(visibleUnits, own ? effectiveHotSpaceId : null, isClusterLevel);

  // Assemble public OrbitPlacedUnit array.
  const placedUnits: Array<OrbitPlacedUnit> = visibleUnits.map((un) => {
    const current = laid.get(un.id)!;
    const calm = rest.get(un.id)!;
    const form = current.form;
    const isFocusedUnit = own !== null && un.id === own.id;

    // Determine solo override for the focused space member.
    let soloWorld: OrbitWorldPoint | null = null;
    if (solo && isFocusedUnit && effectiveHotSpaceId) {
      const r = obRide(Math.max(13.25, Math.min(17.75, form.r)), minRadius);
      soloWorld = { x: (form.s ? -1 : 1) * r, y: 0 };
    }

    const visibleMembers: ReadonlyArray<OrbitPlacedMember> = un.shown.map((p, j) => {
      const isFocusedMember = own !== null && p.id === effectiveHotSpaceId;
      const worldPt = soloWorld && isFocusedMember ? soloWorld : form.pts[j]!;
      const screenPt = obPx(worldPt, frame, metrics);
      const angle = Math.atan2(screenPt[1] - frame.c[1], screenPt[0] - frame.c[0]);

      const how = look(p, un);
      const scale = how.big ? OB_BIG : how.z * (chosenLod > 1 ? OB_LEAST : 1);
      const size = computeSpaceDiscSize(metrics, 1, scale);
      const goalRings = computeRootGoalRings(p, size, metrics, scale);
      const lastRing = goalRings[goalRings.length - 1];
      const outerRadius = lastRing
        ? Math.max(size / 2, lastRing.radius + lastRing.width / 2)
        : size / 2;

      let dim = 1;
      if (own !== null) {
        if (solo) {
          dim = isFocusedMember ? 1 : 0;
        } else if (isFocusedMember) {
          dim = 1;
        } else if (isFocusedUnit || isClusterLevel) {
          dim = OB_DIM[0];
        } else {
          dim = OB_DIM[1];
        }
      }

      return {
        spaceId: p.id,
        angle,
        world: worldPt,
        screen: screenPt,
        size,
        outerRadius,
        dim,
        scale,
      };
    });

    const anchorWorld = soloWorld ?? form.at;
    const anchorScreen = obPx(anchorWorld, frame, metrics);
    const headScreen = form.head ? obPx(form.head, frame, metrics) : undefined;
    const plusScreen = form.more ? obPx(form.more, frame, metrics) : undefined;

    let arcStartAngle: number | undefined;
    let arcEndAngle: number | undefined;
    if (un.kind === "cluster" && headScreen && visibleMembers.length > 0) {
      const endPt = plusScreen ?? visibleMembers[visibleMembers.length - 1]!.screen;
      const a0 = Math.atan2(headScreen[1] - frame.c[1], headScreen[0] - frame.c[0]);
      const a1 = Math.atan2(endPt[1] - frame.c[1], endPt[0] - frame.c[0]);
      arcStartAngle = a0;
      arcEndAngle = a1;
    }

    const wantedForm = obForm(un, calm.wantedAt, null, chosenLod, metrics.turn, minRadius);
    const sidestepped = worldDist(calm.form.at, wantedForm.at) > 0.5;

    let unitDim = 1;
    if (own !== null) {
      if (solo) {
        unitDim = isFocusedUnit ? 1 : 0;
      } else {
        unitDim = isFocusedUnit ? 1 : OB_DIM[1];
      }
    }

    return {
      id: un.id,
      kind: un.kind,
      label: un.label,
      memberIds: un.all.map((p) => p.id),
      visibleMembers,
      overflowCount: un.rest.length,
      overflowIds: un.rest.map((p) => p.id),
      ...(un.clusterId !== undefined ? { clusterId: un.clusterId } : {}),
      orbitRadius: soloWorld ? Math.hypot(soloWorld.x, soloWorld.y) : form.r,
      anchorWorld,
      anchorScreen,
      ...(headScreen !== undefined ? { headScreen } : {}),
      ...(plusScreen !== undefined ? { plusScreen } : {}),
      ...(arcStartAngle !== undefined ? { arcStartAngle } : {}),
      ...(arcEndAngle !== undefined ? { arcEndAngle } : {}),
      free: calm.free,
      sidestepped,
      box: current.box,
      feet: current.feet,
      dim: unitDim,
      focused: isFocusedUnit,
    };
  });

  const ringSet = new Set<number>();
  for (const unit of placedUnits) {
    if (unit.orbitRadius > 1) {
      ringSet.add(Math.round(unit.orbitRadius * 100) / 100);
    }
  }
  const rings = [...ringSet].sort((a, b) => a - b);

  return {
    unitCount: count,
    metrics,
    frame,
    lod: chosenLod,
    solo,
    rings,
    units: placedUnits,
    lost,
    focusedUnitId: own ? own.id : null,
    focusedSpaceId: own ? effectiveHotSpaceId : null,
  };
}

/**
 * Evaluates a live carry (pointer drag) over the Orbit canvas: snaps to the orbital grid,
 * detects join-space / join-cluster drop targets, computes `"order"` insert index,
 * and checks collision / layout-mode snapback rules (`obBind` + cached `obLanding`).
 */
export function evaluateCarryDrop(input: {
  readonly laid: OrbitLaidResult;
  readonly world: OrbitWorldModel;
  readonly dragKind: "space" | "cluster";
  readonly unitId: string;
  readonly spaceId: OrbitSpaceNodeId | null;
  readonly fromClusterId: string | null;
  readonly pointerScreen: OrbitScreenPoint;
  readonly startScreen: OrbitScreenPoint;
  readonly layoutMode: OrbitLayoutMode;
  readonly order?: readonly string[] | undefined;
  readonly places: Readonly<Record<string, OrbitPlace>>;
  readonly kept?: ReadonlyArray<OrbitRect> | undefined;
  readonly level?: "root" | "cluster" | undefined;
  readonly clusterId?: string | null | undefined;
  readonly clusterPage?: number | undefined;
  readonly excludedSpaceId?: OrbitSpaceNodeId | null | undefined;
}): OrbitDragState {
  const {
    laid,
    world,
    dragKind,
    unitId,
    spaceId,
    fromClusterId,
    pointerScreen,
    startScreen,
    layoutMode,
    places,
    kept,
    level = "root",
    clusterId = null,
    clusterPage = 0,
    excludedSpaceId,
  } = input;

  const isClusterLevel = level === "cluster";
  const minRadius = isClusterLevel ? ORBITS[0] : 0;
  const metrics = laid.metrics;
  const isTearOut = dragKind === "space" && fromClusterId !== null && spaceId !== null;
  const effectiveExcludedSpaceId: OrbitSpaceNodeId | null =
    excludedSpaceId !== undefined ? excludedSpaceId : isTearOut ? spaceId : null;

  const shapeCache = new Map<string, ReadonlyArray<OrbitRect>>();
  const { units: allUnits, count } = buildInternalUnits({
    world,
    level,
    clusterId,
    clusterPage,
    focusedSpaceId: null,
    heldUnitId: null,
    excludedSpaceId: effectiveExcludedSpaceId,
    order: layoutMode === "order" ? input.order : undefined,
  });
  const { rootCenter, keptBoxes } = buildEffectiveKeptBoxes(metrics, kept, level, count);
  const calmFrame: OrbitFrame = { c: rootCenter, z: 1 };
  const raw = obAt(pointerScreen, calmFrame, metrics);
  const snapped = layoutMode === "" ? obSnap(raw, minRadius) : raw;
  let carryWorld: OrbitWorldPoint = snapped;

  // For clusters dragged by their head name, keep the head under the pointer (`obPlaceFor`).
  if (dragKind === "cluster") {
    const clusterUnit = allUnits.find((u) => u.id === unitId);
    if (clusterUnit) {
      const r0 = Math.hypot(snapped.x, snapped.y) || 1;
      const dir: 1 | -1 = snapped.x < 0 ? -1 : 1;
      const flat = obForm(
        clusterUnit,
        { x: dir * 89, y: 0 },
        null,
        laid.lod,
        metrics.turn,
        minRadius,
      );
      if (flat.head) {
        const y = snapped.y - (flat.head.y - flat.at.y);
        const onR = (r: number): OrbitWorldPoint =>
          Math.abs(y) < r
            ? { x: dir * Math.sqrt(r * r - y * y), y }
            : { x: dir * 0.01, y: Math.sign(y || 1) * r };
        const fitted = obForm(clusterUnit, onR(r0), null, laid.lod, metrics.turn, minRadius);
        carryWorld = onR(fitted.r);
      }
    }
  }

  let joinTarget: OrbitDragState["joinTarget"] = null;
  let blockedJoin: OrbitDragState["blockedJoin"];

  // The same space and group targets are available in each visible scope.
  if (dragKind === "space" && spaceId !== null && spaceId !== ORBIT_LOOSE_SPACE_ID) {
    const draggedSpace = world.spacesById.get(spaceId);
    const draggedHalf = draggedSpace ? obHalf(draggedSpace, false, laid.lod, metrics.turn) : 4;
    const fromCluster = fromClusterId
      ? world.clusters.find((c) => c.id === fromClusterId)
      : undefined;
    const mates = new Set<OrbitSpaceNodeId>(
      fromCluster ? fromCluster.spaces.filter((id) => id !== spaceId) : [],
    );

    const r = Math.hypot(snapped.x, snapped.y);
    let bestDist = Number.POSITIVE_INFINITY;
    let bestHit: {
      readonly unit: OrbitPlacedUnit;
      readonly member: OrbitPlacedMember;
      readonly after: boolean;
      readonly last: boolean;
    } | null = null;

    for (const unit of laid.units) {
      if (unit.visibleMembers.length === 0) continue;

      const ys = unit.visibleMembers.map((m) => m.world.y);
      const firstProj = world.spacesById.get(unit.visibleMembers[0]!.spaceId);
      const lastProj = world.spacesById.get(
        unit.visibleMembers[unit.visibleMembers.length - 1]!.spaceId,
      );
      const firstHalf = firstProj ? obHalf(firstProj, false, laid.lod, metrics.turn) : 4;
      const lastHalf = lastProj ? obHalf(lastProj, false, laid.lod, metrics.turn) : 4;
      const headRoom = metrics.turn ? obHeadWidth(unit.label) + 2 : OB_HEAD;
      const s = unit.anchorWorld.x < 0 ? 1 : 0;

      const along =
        unit.kind === "cluster" &&
        snapped.x < 0 === (s === 1) &&
        Math.abs(r - unit.orbitRadius) < OB_JOIN.along &&
        snapped.y > ys[0]! - firstHalf - headRoom - OB_JOIN.past &&
        snapped.y < ys[ys.length - 1]! + lastHalf + OB_GAP + 2 * draggedHalf + OB_JOIN.past;

      for (const member of unit.visibleMembers) {
        if (member.spaceId === spaceId || member.spaceId === ORBIT_LOOSE_SPACE_ID) {
          continue;
        }
        const memberProj = world.spacesById.get(member.spaceId);
        const memberHalf = memberProj ? obHalf(memberProj, false, laid.lod, metrics.turn) : 4;
        const d = Math.hypot(snapped.x - member.world.x, snapped.y - member.world.y);
        const reach = along
          ? Number.POSITIVE_INFINITY
          : mates.has(member.spaceId)
            ? OB_JOIN.own
            : memberHalf * 0.6 + OB_JOIN.on;
        if (d < reach && d < bestDist) {
          bestDist = d;
          bestHit = { unit, member, after: snapped.y > member.world.y, last: false };
        }
      }

      if (unit.kind === "cluster" && unit.plusScreen) {
        const vmore = obAt(unit.plusScreen, calmFrame, metrics);
        if (Math.hypot(snapped.x - vmore.x, snapped.y - vmore.y) < OB_JOIN.on + 1.2) {
          bestDist = 0;
          bestHit = {
            unit,
            member: unit.visibleMembers[unit.visibleMembers.length - 1]!,
            after: true,
            last: true,
          };
        }
      }
    }

    if (bestHit) {
      let ancestor = isClusterLevel ? clusterId : null;
      let depth = 0;
      while (ancestor && depth < groupDepthLimit) {
        const current = world.clusters.find((c) => c.id === ancestor);
        ancestor = current?.parentId ?? null;
        depth++;
      }
      if (depth >= groupDepthLimit) {
        blockedJoin = "depth-limit";
      } else if (
        fromClusterId &&
        bestHit.unit.id === fromClusterId &&
        world.clusters.some(
          (group) => group.parentId === fromClusterId && group.spaces.includes(spaceId as SpaceId),
        )
      ) {
        // Moving a disc along its ancestor's arc must not silently ungroup it.
        blockedJoin = "nested-member";
      }
    }

    if (bestHit && !blockedJoin) {
      if (bestHit.unit.kind === "cluster" && bestHit.unit.clusterId) {
        const dir: 1 | -1 = bestHit.unit.anchorWorld.x < 0 ? -1 : 1;
        const orbitR = bestHit.unit.orbitRadius;
        let slotScreen: OrbitScreenPoint;
        if (bestHit.last && bestHit.unit.plusScreen) {
          slotScreen = bestHit.unit.plusScreen;
        } else {
          const memberProj = world.spacesById.get(bestHit.member.spaceId);
          const memberRings = memberProj ? Math.min(3, getRingedGoals(memberProj).length) : 0;
          const memberOuter = 2.3 + (memberRings > 0 ? 1.1 + (memberRings - 1) * 0.85 : 0);
          const stepY = memberOuter + draggedHalf + OB_GAP;
          const members = bestHit.unit.visibleMembers;
          const hitIdx = members.findIndex((m) => m.spaceId === bestHit.member.spaceId);
          const neighbor =
            hitIdx >= 0 ? (bestHit.after ? members[hitIdx + 1] : members[hitIdx - 1]) : undefined;
          const rawSlotY =
            neighbor !== undefined &&
            Math.abs(neighbor.world.y - bestHit.member.world.y) < stepY * 2
              ? (bestHit.member.world.y + neighbor.world.y) / 2
              : bestHit.member.world.y + (bestHit.after ? stepY : -stepY);
          const clampedY = Math.max(-0.9 * orbitR, Math.min(0.9 * orbitR, rawSlotY));
          const slotWorld: OrbitWorldPoint = {
            x: dir * Math.sqrt(Math.max(0, orbitR * orbitR - clampedY * clampedY)),
            y: clampedY,
          };
          slotScreen = obPx(slotWorld, calmFrame, metrics);
        }
        const slotAngle = Math.atan2(
          slotScreen[1] - calmFrame.c[1],
          slotScreen[0] - calmFrame.c[0],
        );
        joinTarget = {
          kind: "cluster",
          clusterId: bestHit.unit.clusterId,
          orbitRadius: orbitR,
          slotAngle,
          slotScreen,
        };
      } else if (bestHit.member.spaceId !== ORBIT_LOOSE_SPACE_ID) {
        joinTarget = {
          kind: "space",
          spaceId: bestHit.member.spaceId as SpaceId,
          screen: bestHit.member.screen,
          insertAfter: bestHit.after,
        };
      }
    }
  }

  // Evaluate reorder insertion index in `"order"` mode.
  let orderInsertIndex: number | null = null;
  if (layoutMode === "order" && joinTarget === null && !blockedJoin) {
    const others = orderPeers(laid.units, unitId, fromClusterId);
    let nearest: OrbitPlacedUnit | null = null;
    let nearestDist = Number.POSITIVE_INFINITY;
    for (const candidate of others) {
      const d = worldDist(candidate.anchorWorld, carryWorld);
      if (d < nearestDist) {
        nearestDist = d;
        nearest = candidate;
      }
    }
    if (nearest) {
      const idx = others.findIndex((u) => u.id === nearest.id);
      orderInsertIndex = idx + (carryWorld.y > nearest.anchorWorld.y ? 1 : 0);
    }
  }

  // Evaluate landing & snapback (cached `obLanding`), keeping `world: carryWorld` separate from `landWorld`.
  let willSnapBack = !!blockedJoin;
  let landWorld: OrbitWorldPoint | null = null;

  if (joinTarget === null && !blockedJoin) {
    if (layoutMode === "needs") {
      willSnapBack = true;
      landWorld = null;
    } else if (layoutMode === "") {
      const targetId = dragKind === "space" && spaceId ? spaceId : unitId;

      // When dragging a single space (including tearing out of a cluster), always use a single-space footprint.
      const carriedUnit: InternalUnit | undefined =
        dragKind === "space" && spaceId !== null
          ? (() => {
              const foundUnit = allUnits.find((u) => u.id === spaceId && u.kind === "space");
              if (foundUnit) return foundUnit;
              const spaceRecord = world.spacesById.get(spaceId);
              return spaceRecord ? singleSpaceUnit(spaceRecord) : undefined;
            })()
          : allUnits.find((u) => u.id === unitId);

      if (!carriedUnit) {
        willSnapBack = true;
        landWorld = null;
      } else {
        const sceneSig = laid.units
          .map(
            (u) =>
              `${u.id}:${u.memberIds.join(",")}:${u.anchorWorld.x.toFixed(1)},${u.anchorWorld.y.toFixed(1)}`,
          )
          .join(";");
        const placesSig = Object.keys(places)
          .sort()
          .map((k) => {
            const p = places[k]!;
            return `${k}:${p.x.toFixed(1)},${p.y.toFixed(1)}`;
          })
          .join(",");
        const cacheKey = `${level}|${clusterId ?? ""}|${clusterPage}|${unitId}|${spaceId ?? ""}|${fromClusterId ?? ""}|${carryWorld.x.toFixed(2)}|${carryWorld.y.toFixed(2)}|${laid.lod}|${metrics.W}x${metrics.H}|${sceneSig}|${placesSig}`;

        if (LANDING_CACHE.has(cacheKey)) {
          const cached = LANDING_CACHE.get(cacheKey) ?? null;
          landWorld = cached;
          willSnapBack = cached === null;
        } else {
          const kScale = metrics.k || 1;
          const before = new Map<string, OrbitWorldPoint>();
          const roomy = new Set<string>();
          const baseTrialPlaces: Record<string, OrbitPlace> = { ...places };

          for (const u of laid.units) {
            if (!baseTrialPlaces[u.id] && u.id !== targetId) {
              baseTrialPlaces[u.id] = {
                x: u.anchorWorld.x / kScale,
                y: u.anchorWorld.y / kScale,
                t: 0,
              };
            }
            if (u.id === targetId) continue;
            before.set(u.id, u.anchorWorld);
            if (u.free) roomy.add(u.id);
            if (isTearOut && u.id === fromClusterId) {
              for (const m of u.visibleMembers) {
                if (m.spaceId !== spaceId) {
                  before.set(m.spaceId, m.world);
                  if (u.free) roomy.add(m.spaceId);
                }
              }
            }
          }

          const look = obLookOf(allUnits, null, isClusterLevel);
          const judged = new Set<string>();
          let found: OrbitWorldPoint | null = null;
          let second: OrbitWorldPoint | null = null;

          const tryCandidate = (cx: number, cy: number): boolean => {
            const form = obForm(
              carriedUnit,
              { x: cx, y: cy },
              null,
              laid.lod,
              metrics.turn,
              minRadius,
            );
            const key = `${form.at.x.toFixed(1)}|${form.at.y.toFixed(1)}`;
            if (judged.has(key)) return false;
            const feet = obFeet(carriedUnit, form, look, calmFrame, laid.lod, metrics, shapeCache);
            if (!feet.every((b) => isBoxFree(b, metrics, keptBoxes))) return false;
            judged.add(key);

            const trialPlaces: Record<string, OrbitPlace> = {
              ...baseTrialPlaces,
              [targetId]: {
                x: form.at.x / kScale,
                y: form.at.y / kScale,
                t: Number.MAX_SAFE_INTEGER - 1,
              },
            };

            const trialLaid = computeOrbitLayout({
              world,
              metrics,
              level,
              clusterId,
              clusterPage,
              layoutMode: "",
              places: trialPlaces,
              order: [],
              focusedUnitId: null,
              focusedSpaceId: null,
              kept,
              excludedSpaceId: effectiveExcludedSpaceId,
              fixedLod: laid.lod,
            });

            const ownPlaced = trialLaid.units.find((u) => u.id === targetId);
            if (!ownPlaced || !ownPlaced.free || worldDist(ownPlaced.anchorWorld, form.at) > 1.2) {
              return false;
            }

            let maxPush = 0;
            for (const other of trialLaid.units) {
              if (other.id === targetId || !before.has(other.id)) continue;
              if (!other.free) {
                if (roomy.has(other.id)) {
                  maxPush = Number.POSITIVE_INFINITY;
                  break;
                }
                continue;
              }
              const d = worldDist(other.anchorWorld, before.get(other.id)!);
              if (d > maxPush) maxPush = d;
            }

            const limit = judged.size === 1 ? OB_ASIDE[1] : OB_ASIDE[0];
            if (maxPush <= limit) {
              found = ownPlaced.anchorWorld;
              return true;
            }
            if (maxPush <= OB_ASIDE[1] && !second) {
              second = ownPlaced.anchorWorld;
            }
            return false;
          };

          // Try the exact carry position first; only compute `obNearby` fallback ring if needed.
          if (!tryCandidate(carryWorld.x, carryWorld.y)) {
            const nearby = obNearby(carryWorld, minRadius).slice(0, OB_LAND_TRIES);
            for (const [cx, cy] of nearby) {
              if (tryCandidate(cx, cy)) break;
            }
          }

          const landed = found ?? second;
          if (LANDING_CACHE.size >= LANDING_CACHE_MAX) {
            const oldestKey = LANDING_CACHE.keys().next().value;
            if (oldestKey !== undefined) LANDING_CACHE.delete(oldestKey);
          }
          LANDING_CACHE.set(cacheKey, landed);

          landWorld = landed;
          willSnapBack = landed === null;
        }
      }
    }
  }

  return {
    active: true,
    kind: dragKind,
    unitId,
    spaceId,
    fromClusterId,
    startScreen,
    pointerScreen,
    world: carryWorld,
    landWorld,
    orbitRadius: layoutMode === "" ? obRide(Math.hypot(carryWorld.x, carryWorld.y), minRadius) : 0,
    joinTarget,
    willSnapBack,
    ...(blockedJoin && { blockedJoin }),
    orderInsertIndex,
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

/** Builds an SVG arc path `d` between `startAngle` and `endAngle` (in radians) on circle `(cx, cy, r)`. */
export function describeArcPath(
  cx: number,
  cy: number,
  r: number,
  startAngle: number,
  endAngle: number,
): string {
  const radius = Math.max(0.1, r);
  const sweep = endAngle - startAngle;
  if (Math.abs(sweep) >= Math.PI * 2 - 1e-4) {
    const mid = startAngle + Math.PI;
    const x0 = cx + radius * Math.cos(startAngle);
    const y0 = cy + radius * Math.sin(startAngle);
    const xm = cx + radius * Math.cos(mid);
    const ym = cy + radius * Math.sin(mid);
    const flag = sweep >= 0 ? 1 : 0;
    return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${radius.toFixed(2)} ${radius.toFixed(2)} 0 1 ${flag} ${xm.toFixed(2)} ${ym.toFixed(2)} A ${radius.toFixed(2)} ${radius.toFixed(2)} 0 1 ${flag} ${x0.toFixed(2)} ${y0.toFixed(2)}`;
  }

  const x0 = cx + radius * Math.cos(startAngle);
  const y0 = cy + radius * Math.sin(startAngle);
  const x1 = cx + radius * Math.cos(endAngle);
  const y1 = cy + radius * Math.sin(endAngle);
  const largeArc = Math.abs(sweep) > Math.PI ? 1 : 0;
  const sweepFlag = sweep >= 0 ? 1 : 0;
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${radius.toFixed(2)} ${radius.toFixed(2)} 0 ${largeArc} ${sweepFlag} ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

function normalizeSignedAngleRad(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a <= -Math.PI) a += Math.PI * 2;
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
        ? describeArcPath(cx, cy, screenR, startAngle, endAngle)
        : describeArcPath(cx, cy, screenR, endAngle, startAngle),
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
  if (segments.length === 0) return [];
  const rotRad = degToRad(rotationDeg);
  const baseStart = -Math.PI / 2 + rotRad;

  return segments.map((seg) => {
    const isFullCircle = segments.length === 1 && seg.count === seg.total && seg.total > 0;
    if (isFullCircle) {
      return {
        d: describeArcPath(cx, cy, r, baseStart, baseStart + Math.PI * 2),
        tone: seg.tone,
        checkIds: seg.checkIds,
        isFullCircle: true,
      };
    }

    const total = Math.max(1, seg.total);
    const gapRad =
      total <= 1 || segments.length <= 1
        ? 0
        : Math.min((Math.PI / total) * 0.42, (strokeWidth * 1.9 + 3) / (2 * Math.max(1, r)));
    let startAngle = baseStart + (Math.PI * 2 * seg.startIndex) / total + gapRad;
    let endAngle = baseStart + (Math.PI * 2 * (seg.startIndex + seg.count)) / total - gapRad;
    if (endAngle <= startAngle) {
      const mid = (startAngle + endAngle) / 2;
      startAngle = mid - 0.01;
      endAngle = mid + 0.01;
    }

    return {
      d: describeArcPath(cx, cy, r, startAngle, endAngle),
      tone: seg.tone,
      checkIds: seg.checkIds,
      isFullCircle: false,
    };
  });
}
