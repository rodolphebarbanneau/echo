import type {
  OrbitWorldModel,
  OrbitSpaceNodeId,
  OrbitMetrics,
  OrbitLayoutMode,
  OrbitPlace,
  OrbitWorldPoint,
  OrbitRect,
  OrbitLaidResult,
  OrbitFrame,
  OrbitPlacedUnit,
  OrbitPlacedMember,
} from "./orbitTypes";
import {
  scopeUnits,
  singleSpaceUnit,
  buildShownSlice,
  type InternalUnit,
  type SettledUnit,
  obLookOf,
  obForm,
} from "./orbitUnits";
import {
  CLUSTER_PAGE_SIZE,
  ORBITS,
  buildEffectiveKeptBoxes,
  obRide,
  obPx,
  OB_BIG,
  OB_LEAST,
  computeSpaceDiscSize,
  countRingedGoalsUpTo3,
  OB_DIM,
  worldDist,
} from "./orbitGeometry";
import type { ShapeCache } from "./orbitSpatialIndex";
import { computeWants, obSettle, obNear } from "./orbitPlacement";

export function buildInternalUnits(input: {
  readonly world: OrbitWorldModel;
  readonly level: "root" | "cluster";
  readonly clusterId?: string | null | undefined;
  readonly clusterPage?: number | undefined;
  readonly order?: readonly string[] | undefined;
  readonly focusedSpaceId: OrbitSpaceNodeId | null;
  readonly heldUnitId?: string | null | undefined;
  readonly excludedSpaceId?: OrbitSpaceNodeId | null | undefined;
}) {
  const { world, level, clusterId, clusterPage, focusedSpaceId, heldUnitId, excludedSpaceId } =
    input;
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
    level === "cluster" ? all.slice(page * CLUSTER_PAGE_SIZE, (page + 1) * CLUSTER_PAGE_SIZE) : all;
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

  const shapeCache: ShapeCache = new Map();
  const nearbySeeds = new Map<string, OrbitWorldPoint>();

  const settleAtLod = (
    list: ReadonlyArray<InternalUnit>,
    lod: 0 | 1 | 2,
    fixedWants?: ReadonlyMap<string, OrbitWorldPoint>,
    abortOnUnplaced = false,
  ): {
    readonly settled: Map<string, SettledUnit> | null;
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
      abortOnUnplaced,
      nearbySeeds,
    );
    return { settled, wants };
  };

  // Progressive LOD 0 -> 1 -> 2 until everything fits (skipped when `fixedLod` is pinned, e.g. during drag trials).
  let chosenLod: 0 | 1 | 2 = fixedLod ?? 0;
  let attempt = settleAtLod(
    allUnits,
    chosenLod,
    undefined,
    fixedLod === undefined && chosenLod < 2,
  );
  if (fixedLod === undefined) {
    for (const lod of [0, 1, 2] as const) {
      chosenLod = lod;
      // Free positions are seeded at fixed detail and are independent of this attempt.
      if (lod > 0) {
        attempt = settleAtLod(
          allUnits,
          lod,
          layoutMode === "" ? attempt.wants : undefined,
          lod < 2,
        );
      }
      if (attempt.settled !== null) {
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
  }

  // Unplaced units do not take up any footprint, so removing them never requires
  // a second settlement pass. Keep held and fixed-detail drag trials intact.
  const rest = attempt.settled!;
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
      ? (obSettle(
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
          false,
          nearbySeeds,
        ) ?? rest)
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
      const ringCount = countRingedGoalsUpTo3(p);
      let outerRadius = size / 2;
      if (ringCount > 0) {
        const lastR = size / 2 + (1.1 + (ringCount - 1) * 0.85) * metrics.u * scale;
        const lastW = 0.34 * metrics.u * scale;
        outerRadius = Math.max(outerRadius, lastR + lastW / 2);
      }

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
