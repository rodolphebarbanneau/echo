import type {
  OrbitUnitKind,
  OrbitSpaceModel,
  OrbitWorldPoint,
  OrbitRect,
  OrbitMetrics,
  OrbitSpaceNodeId,
  OrbitFrame,
  OrbitWorldModel,
  OrbitCluster,
  OrbitPlacedUnit,
  OrbitDragState,
} from "./orbitTypes";
import {
  spacePress,
  OB_SAY,
  OB_BIG,
  countRingedGoalsUpTo3,
  OB_REACH,
  degToRad,
  OB_TILT,
  OB_BACK,
  OB_LEAST,
  OB_NAME,
  shortActionName,
  CLUSTER_LABEL_WIDTH,
  OB_HEAD,
  OB_REST,
  OB_GAP,
  obRide,
  OB_SLOTS,
} from "./orbitGeometry";
import type { ShapeCache } from "./orbitSpatialIndex";
import type { SpaceId } from "@echo/contracts";

export interface InternalUnit {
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

export interface UnitForm {
  readonly s: 0 | 1;
  readonly r: number;
  readonly at: OrbitWorldPoint;
  readonly pts: ReadonlyArray<OrbitWorldPoint>;
  readonly more: OrbitWorldPoint | null;
  readonly head: OrbitWorldPoint | null;
}

export interface SettledUnit {
  readonly form: UnitForm;
  readonly feet: ReadonlyArray<OrbitRect>;
  readonly box: OrbitRect;
  readonly free: boolean;
  readonly wantedAt: OrbitWorldPoint;
}

export type LookFn = (
  p: OrbitSpaceModel,
  un: InternalUnit,
) => { readonly big: boolean; readonly z: number };

export function unitPress(un: InternalUnit): number {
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

export function obHalf(p: OrbitSpaceModel, big: boolean, lod: 0 | 1 | 2, turn: boolean): number {
  const effLod: 0 | 1 | 2 = big ? 0 : lod;
  const z = big ? OB_BIG : 1;
  const n = effLod > 1 ? Math.min(1, p.openActions.length) : Math.min(3, p.openActions.length);
  const rings = countRingedGoalsUpTo3(p);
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

export function obShape(
  p: OrbitSpaceModel,
  dir: 1 | -1,
  z: number,
  big: boolean,
  lod: 0 | 1 | 2,
  metrics: OrbitMetrics,
  shapeCache: ShapeCache,
): ReadonlyArray<OrbitRect> {
  const effLod: 0 | 1 | 2 = big ? 0 : lod;
  const isStandardZ = z === 1 || z === OB_BACK;
  let slots: Array<ReadonlyArray<OrbitRect> | undefined> | undefined;
  let slotIdx = -1;
  if (isStandardZ) {
    slotIdx = (dir > 0 ? 1 : 0) | (big ? 2 : 0) | (effLod << 2) | (z === OB_BACK ? 16 : 0);
    slots = shapeCache.get(p);
    const cached = slots?.[slotIdx];
    if (cached !== undefined) return cached;
  }

  const u = metrics.u;
  const zz = big ? OB_BIG : z * (effLod > 1 ? OB_LEAST : 1);
  const rings = countRingedGoalsUpTo3(p);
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
      const limit = Math.min(3, every.length);
      for (let i = 0; i < limit; i += 1) {
        const w = Math.min(16, shortActionName(every[i]!.ask).length * 0.84);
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

  if (isStandardZ) {
    if (!slots) {
      slots = [];
      shapeCache.set(p, slots);
    }
    slots[slotIdx] = boxes;
  }
  return boxes;
}

export function obHeadWidth(label: string): number {
  return Math.min(label.length * 0.9, CLUSTER_LABEL_WIDTH) + 5;
}

function obHeadRoom(un: InternalUnit, turn: boolean): number {
  return turn ? obHeadWidth(un.label) + 2 : OB_HEAD;
}

export function obLookOf(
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

export interface ClusterLayoutSpec {
  readonly shownLen: number;
  readonly hasMore: boolean;
  readonly rel: ReadonlyArray<number>;
  readonly a: number;
  readonly b: number;
  readonly baseMinR: number;
  readonly hsFirst: number;
  readonly headGap: number;
}

export function buildClusterLayoutSpec(
  un: InternalUnit,
  hotSpaceId: OrbitSpaceNodeId | null,
  lod: 0 | 1 | 2,
  turn: boolean,
  minRadius: number,
): ClusterLayoutSpec {
  const shown = un.shown;
  const shownLen = shown.length;
  const hasMore = un.rest.length > 0;
  const totalLen = shownLen + (hasMore ? 1 : 0);
  const lead = obHeadRoom(un, turn);
  const moreHalf = turn ? 7.5 : OB_REST;

  const hs0: Array<number> = [];
  let k = -1;
  for (let j = 0; j < shownLen; j += 1) {
    const p = shown[j]!;
    hs0.push(obHalf(p, false, lod, turn));
    if (hotSpaceId !== null && p.id === hotSpaceId) {
      k = j;
    }
  }
  if (hasMore) {
    hs0.push(moreHalf);
  }

  const off0: Array<number> = [0];
  for (let j = 1; j < totalLen; j += 1) {
    off0.push(off0[j - 1]! + hs0[j - 1]! + hs0[j]! + OB_GAP);
  }

  const last = totalLen - 1;
  const rel: Array<number> = [];
  const halfOff0Last = off0[last]! / 2;
  let hsFirst = hs0[0]!;
  let hsLast = hs0[last]!;

  if (k < 0) {
    for (let j = 0; j < totalLen; j += 1) {
      rel.push(-halfOff0Last + off0[j]!);
    }
  } else {
    const hs = hs0.slice();
    hs[k] = obHalf(shown[k]!, true, lod, turn);
    const off: Array<number> = [0];
    for (let j = 1; j < totalLen; j += 1) {
      off.push(off[j - 1]! + hs[j - 1]! + hs[j]! + OB_GAP);
    }
    for (let j = 0; j < totalLen; j += 1) {
      rel.push(-halfOff0Last + (off0[k]! + off[j]! - off[k]!));
    }
    hsFirst = hs[0]!;
    hsLast = hs[last]!;
  }

  const a = rel[0]! - hsFirst - lead;
  const b = rel[last]! + hsLast;
  const baseMinR = Math.max(minRadius, (b - a) / 1.8);
  const headGap = turn ? 2.2 : lead / 2;

  return { shownLen, hasMore, rel, a, b, baseMinR, hsFirst, headGap };
}

export function obFormFromSpec(spec: ClusterLayoutSpec, at: OrbitWorldPoint): UnitForm {
  const s: 0 | 1 = at.x < 0 ? 1 : 0;
  const dir: 1 | -1 = s ? -1 : 1;
  const r0 = Math.hypot(at.x, at.y);
  const r = obRide(r0, Math.max(spec.baseMinR, (at.y + spec.b) / 0.9, (-at.y - spec.a) / 0.9));
  const reach = 0.9 * r;
  const y = Math.max(-reach - spec.a, Math.min(reach - spec.b, at.y));
  const rSq = r * r;

  const shownLen = spec.shownLen;
  const pts: Array<OrbitWorldPoint> = [];
  for (let j = 0; j < shownLen; j += 1) {
    const yy = y + spec.rel[j]!;
    pts.push({ x: dir * Math.sqrt(Math.max(0, rSq - yy * yy)), y: yy });
  }
  const anchorX = dir * Math.sqrt(Math.max(0, rSq - y * y));
  const headY = y + spec.rel[0]! - spec.hsFirst - spec.headGap;
  const head: OrbitWorldPoint = { x: dir * Math.sqrt(Math.max(0, rSq - headY * headY)), y: headY };
  let more: OrbitWorldPoint | null = null;
  if (spec.hasMore) {
    const moreY = y + spec.rel[shownLen]!;
    more = { x: dir * Math.sqrt(Math.max(0, rSq - moreY * moreY)), y: moreY };
  }

  return {
    s,
    r,
    at: { x: anchorX, y },
    pts,
    more,
    head,
  };
}

export function obForm(
  un: InternalUnit,
  at: OrbitWorldPoint,
  hotSpaceId: OrbitSpaceNodeId | null,
  lod: 0 | 1 | 2,
  turn: boolean,
  minRadius = 0,
): UnitForm {
  if (un.kind === "space") {
    const s: 0 | 1 = at.x < 0 ? 1 : 0;
    const r0 = Math.hypot(at.x, at.y);
    const r = obRide(r0, minRadius);
    const to = r0 < 0.01 ? { x: r, y: 0 } : { x: (at.x * r) / r0, y: (at.y * r) / r0 };
    return {
      s,
      r,
      at: to,
      pts: [to],
      more: null,
      head: null,
    };
  }

  return obFormFromSpec(buildClusterLayoutSpec(un, hotSpaceId, lod, turn, minRadius), at);
}

export function obFeet(
  un: InternalUnit,
  form: UnitForm,
  look: LookFn,
  frame: OrbitFrame,
  lod: 0 | 1 | 2,
  metrics: OrbitMetrics,
  shapeCache: ShapeCache,
): ReadonlyArray<OrbitRect> {
  const u = metrics.u;
  const dir: 1 | -1 = form.s ? -1 : 1;
  const scale = u * frame.z;
  const c0 = frame.c[0];
  const c1 = frame.c[1];
  const turn = metrics.turn;
  const boxes: Array<OrbitRect> = [];

  for (let j = 0; j < un.shown.length; j += 1) {
    const p = un.shown[j]!;
    const pt = form.pts[j]!;
    const x = turn ? c0 - pt.y * scale : c0 + pt.x * scale;
    const y = turn ? c1 + pt.x * scale : c1 + pt.y * scale;
    const how = look(p, un);
    const shapes = obShape(p, dir, how.z, how.big, lod, metrics, shapeCache);
    for (let i = 0; i < shapes.length; i += 1) {
      const b = shapes[i]!;
      boxes.push({
        left: b.left + x,
        top: b.top + y,
        right: b.right + x,
        bottom: b.bottom + y,
      });
    }
  }

  if (form.head) {
    const x = turn ? c0 - form.head.y * scale : c0 + form.head.x * scale;
    const y = turn ? c1 + form.head.x * scale : c1 + form.head.y * scale;
    const wide = obHeadWidth(un.label) * u;
    const tall = 1.5 * u;
    boxes.push(
      turn || dir > 0
        ? { left: x - 0.8 * u, top: y - tall, right: x + wide, bottom: y + tall }
        : { left: x - wide, top: y - tall, right: x + 0.8 * u, bottom: y + tall },
    );
  }

  if (form.more) {
    const x = turn ? c0 - form.more.y * scale : c0 + form.more.x * scale;
    const y = turn ? c1 + form.more.x * scale : c1 + form.more.y * scale;
    const disc = 2.2 * u;
    const wide = 16 * u;
    boxes.push(
      turn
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

export function buildShownSlice(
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

export function singleSpaceUnit(space: OrbitSpaceModel): InternalUnit {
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
export function scopeUnits(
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

export function orderPeers(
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
