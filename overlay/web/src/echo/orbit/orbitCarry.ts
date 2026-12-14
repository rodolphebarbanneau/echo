import {
  type OrbitLaidResult,
  type OrbitWorldModel,
  type OrbitSpaceNodeId,
  type OrbitScreenPoint,
  type OrbitLayoutMode,
  type OrbitPlace,
  type OrbitRect,
  type OrbitDragState,
  type OrbitFrame,
  type OrbitWorldPoint,
  ORBIT_LOOSE_SPACE_ID,
  type OrbitPlacedUnit,
  type OrbitPlacedMember,
} from "./orbitTypes";
import {
  ORBITS,
  buildEffectiveKeptBoxes,
  obAt,
  obSnap,
  OB_HEAD,
  OB_JOIN,
  OB_GAP,
  countRingedGoalsUpTo3,
  obPx,
  worldDist,
  buildSkirtedKeptBoxes,
  VIRTUAL_DESKTOP_METRICS,
  computeRootCenter,
  unionRects,
  obRide,
  rectsOverlap,
  OB_ASIDE,
  OB_LAND_TRIES,
} from "./orbitGeometry";
import {
  type ShapeCache,
  buildFlatKept,
  RectIndex,
  type FlatKept,
  rectsListOverlap,
} from "./orbitSpatialIndex";
import { buildInternalUnits } from "./orbitLayout";
import {
  obForm,
  obHalf,
  obHeadWidth,
  orderPeers,
  type InternalUnit,
  singleSpaceUnit,
  obLookOf,
  obFeet,
} from "./orbitUnits";
import { groupDepthLimit } from "../sidebar/outline";
import type { SpaceId } from "@echo/contracts";
import {
  createUnitProbe,
  type UnitProbe,
  areAllRectsFree,
  NEARBY_CACHE,
  nearbyCacheKey,
  firstNearbyPoint,
  obNearby,
} from "./orbitPlacement";

function nextCandidateKey(w: OrbitWorldPoint, signature: string | null): string | null {
  if (signature === null) return null;
  const xKey = Object.is(w.x, -0) ? "-0" : String(w.x);
  const yKey = Object.is(w.y, -0) ? "-0" : String(w.y);
  return `${xKey}|${yKey}|${signature}`;
}

/**
 * Evaluates a live carry (pointer drag) over the Orbit canvas: snaps to the orbital grid,
 * detects join-space / join-cluster drop targets, computes `"order"` insert index,
 * and checks collision / layout-mode snapback rules (`obBind` + `obLanding`).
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

  const shapeCache: ShapeCache = new Map();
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
          const memberRings = memberProj ? countRingedGoalsUpTo3(memberProj) : 0;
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

  // Evaluate landing & snapback (`obLanding`), keeping `world: carryWorld` separate from `landWorld`.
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

        const hasTargetUnit = allUnits.some((u) => u.id === targetId);
        const look = obLookOf(allUnits, null, isClusterLevel);
        const flatKept = buildFlatKept(metrics, keptBoxes);
        const carriedProbe = createUnitProbe(
          carriedUnit,
          look,
          calmFrame,
          null,
          laid.lod,
          metrics,
          flatKept,
          minRadius,
          shapeCache,
        );

        // Precompute everything invariant across all <= 141 landing trial evaluations:
        // ranked unit order, saved places, incremental virtual-desktop base state,
        // per-unit probes, and undisturbed candidates[0] footprints.
        const rankedEntries = allUnits.map((un, idx) => {
          let prio = 1;
          if (un.id === targetId) {
            prio = -(Number.MAX_SAFE_INTEGER - 1) / 1e14;
          } else {
            const saved = baseTrialPlaces[un.id];
            if (saved && saved.t > 0) prio = -saved.t / 1e14;
            else if (un.clusterT && un.clusterT > 0) prio = -un.clusterT / 1e14;
          }
          return { un, prio, idx };
        });
        rankedEntries.sort((a, b) => a.prio - b.prio || a.idx - b.idx);
        const rankedUnits = rankedEntries.map((e) => e.un);

        const rankedIndexById = new Map<string, number>();
        let lastNeededIndex = -1;
        for (let i = 0; i < rankedUnits.length; i += 1) {
          const id = rankedUnits[i]!.id;
          rankedIndexById.set(id, i);
          if (id === targetId || before.has(id)) {
            lastNeededIndex = i;
          }
        }

        const baseSaved = new Map<string, OrbitWorldPoint>();
        const missingUnits: Array<InternalUnit> = [];
        const missingUnitIdxById = new Map<string, number>();
        for (let i = 0; i < allUnits.length; i += 1) {
          const un = allUnits[i]!;
          if (un.id === targetId) continue;
          const p = baseTrialPlaces[un.id] ?? un.clusterAnchor;
          if (!p) {
            missingUnitIdxById.set(un.id, missingUnits.length);
            missingUnits.push(un);
            continue;
          }
          baseSaved.set(un.id, kScale === 1 ? obSnap(p, minRadius) : p);
        }

        let lastNeededMissingIdx = -1;
        for (let i = 0; i < missingUnits.length; i += 1) {
          const rIdx = rankedIndexById.get(missingUnits[i]!.id) ?? Number.POSITIVE_INFINITY;
          if (rIdx <= lastNeededIndex) {
            lastNeededMissingIdx = i;
          }
        }

        // Optional incremental virtual-desktop state when any needed unit lacks a saved anchor.
        interface BaseMissingEntry {
          readonly placed: boolean;
          readonly pref: 0 | 1;
          readonly pt: OrbitWorldPoint;
          readonly want: OrbitWorldPoint;
          readonly feet: ReadonlyArray<OrbitRect> | null;
          readonly box: OrbitRect | null;
          readonly height: number;
        }
        let virtualSetup: {
          readonly pad: number;
          readonly baseIndex: RectIndex;
          readonly trialIndex: RectIndex;
          readonly baseLoad: readonly [number, number];
          readonly flatKept: FlatKept;
          readonly targetProbe: UnitProbe;
          readonly missingProbes: ReadonlyArray<UnitProbe>;
          readonly baseMissing: ReadonlyArray<BaseMissingEntry>;
        } | null = null;

        if (hasTargetUnit && lastNeededMissingIdx >= 0) {
          const vKept = buildSkirtedKeptBoxes(VIRTUAL_DESKTOP_METRICS, undefined);
          const vFlatKept = buildFlatKept(VIRTUAL_DESKTOP_METRICS, vKept);
          const vCache: ShapeCache = new Map();
          const vFrame: OrbitFrame = {
            c: computeRootCenter(VIRTUAL_DESKTOP_METRICS, vKept),
            z: 1,
          };
          const vLook = obLookOf(allUnits, null, isClusterLevel);
          const vPad = 0.9 * VIRTUAL_DESKTOP_METRICS.u;
          const baseVIndex = new RectIndex(
            VIRTUAL_DESKTOP_METRICS.W,
            VIRTUAL_DESKTOP_METRICS.H,
            vPad,
          );
          const baseVLoad: [number, number] = [0, 0];

          for (let i = 0; i < allUnits.length; i += 1) {
            const un = allUnits[i]!;
            const at = baseSaved.get(un.id);
            if (!at) continue;
            const feet = obFeet(
              un,
              obForm(un, at, null, 0, false, minRadius),
              vLook,
              vFrame,
              0,
              VIRTUAL_DESKTOP_METRICS,
              vCache,
            );
            const box = unionRects(feet);
            baseVIndex.addRects(feet);
            baseVLoad[at.x < 0 ? 1 : 0] += box.bottom - box.top;
          }

          const targetVProbe = createUnitProbe(
            carriedUnit,
            vLook,
            vFrame,
            null,
            0,
            VIRTUAL_DESKTOP_METRICS,
            vFlatKept,
            minRadius,
            vCache,
          );
          const missingProbes: Array<UnitProbe> = [];
          for (let i = 0; i <= lastNeededMissingIdx; i += 1) {
            missingProbes.push(
              createUnitProbe(
                missingUnits[i]!,
                vLook,
                vFrame,
                null,
                0,
                VIRTUAL_DESKTOP_METRICS,
                vFlatKept,
                minRadius,
                vCache,
              ),
            );
          }

          // Precompute the base virtual arrangement of missing units WITHOUT targetId once.
          const simVIndex = new RectIndex(
            VIRTUAL_DESKTOP_METRICS.W,
            VIRTUAL_DESKTOP_METRICS.H,
            vPad,
          );
          simVIndex.copyFrom(baseVIndex);
          const simVLoad: [number, number] = [baseVLoad[0], baseVLoad[1]];
          const baseMissing: Array<BaseMissingEntry> = [];
          const nMissing = missingUnits.length;
          const simFilledRings = new Map<string, Set<number>>();
          for (let j = 0; j <= lastNeededMissingIdx; j += 1) {
            const probe = missingProbes[j]!;
            probe.resetSearch();
            const sig = probe.signature;
            const filled = sig !== null ? (simFilledRings.get(sig) ?? new Set<number>()) : null;
            if (sig !== null && filled !== null) simFilledRings.set(sig, filled);
            const from =
              j < Math.max(1, Math.round(nMissing * 0.3))
                ? 1
                : j < Math.max(2, Math.round(nMissing * 0.65))
                  ? 2
                  : 3;
            const pref: 0 | 1 = simVLoad[1] < simVLoad[0] ? 1 : 0;
            let bestAt: OrbitWorldPoint | null = null;
            let bestFeet: ReadonlyArray<OrbitRect> | null = null;

            const trySimOrbit = (k: number): boolean => {
              const r = ORBITS[k]!;
              if (r < minRadius - 0.01 || filled?.has(k)) return false;
              const rSq = r * r;
              const top = Math.floor(0.86 * r);
              let candAt: OrbitWorldPoint | null = null;
              let candFeet: ReadonlyArray<OrbitRect> | null = null;
              let candCost = Number.POSITIVE_INFINITY;
              for (let si = 0; si < 2; si += 1) {
                const s: 0 | 1 = si === 0 ? pref : ((1 - pref) as 0 | 1);
                const sidePenalty = si === 0 ? 0 : 5;
                const dir = s ? -1 : 1;
                for (let d = 0; d <= top && candCost > d + sidePenalty; d += 1) {
                  const cost = d + sidePenalty;
                  const y0 = d > 0 ? -d : 0;
                  const x0 = dir * Math.sqrt(Math.max(0, rSq - y0 * y0));
                  if (probe.fits(x0, y0, simVIndex)) {
                    const mat = probe.materialize(x0, y0);
                    if (
                      probe.kind === "cluster" ||
                      (areAllRectsFree(mat.feet, vFlatKept) && !simVIndex.overlapsAny(mat.feet))
                    ) {
                      candAt = { x: x0, y: y0 };
                      candFeet = mat.feet;
                      candCost = cost;
                      break;
                    }
                  }
                  if (d > 0) {
                    const x1 = dir * Math.sqrt(Math.max(0, rSq - d * d));
                    if (probe.fits(x1, d, simVIndex)) {
                      const mat = probe.materialize(x1, d);
                      if (
                        probe.kind === "cluster" ||
                        (areAllRectsFree(mat.feet, vFlatKept) && !simVIndex.overlapsAny(mat.feet))
                      ) {
                        candAt = { x: x1, y: d };
                        candFeet = mat.feet;
                        candCost = cost;
                        break;
                      }
                    }
                  }
                }
              }
              if (candAt !== null && candFeet !== null) {
                bestAt = candAt;
                bestFeet = candFeet;
                return true;
              }
              filled?.add(k);
              return false;
            };

            let placed = false;
            for (let k = from; k < ORBITS.length && !placed; k += 1) {
              placed = trySimOrbit(k);
            }
            for (let k = from - 1; k >= 0 && !placed; k -= 1) {
              placed = trySimOrbit(k);
            }

            if (placed && bestAt !== null && bestFeet !== null) {
              const pt: OrbitWorldPoint = bestAt;
              const box = unionRects(bestFeet);
              const height = box.bottom - box.top;
              simVIndex.addRects(bestFeet);
              simVLoad[pt.x < 0 ? 1 : 0] += height;
              baseMissing[j] = {
                placed: true,
                pref,
                pt,
                want: kScale === 1 ? pt : { x: pt.x * kScale, y: pt.y * kScale },
                feet: bestFeet,
                box,
                height,
              };
            } else {
              const pt: OrbitWorldPoint = { x: (j % 2 ? -1 : 1) * ORBITS[5], y: 0 };
              baseMissing[j] = {
                placed: false,
                pref,
                pt,
                want: kScale === 1 ? pt : { x: pt.x * kScale, y: pt.y * kScale },
                feet: null,
                box: null,
                height: 0,
              };
            }
          }

          virtualSetup = {
            pad: vPad,
            baseIndex: baseVIndex,
            trialIndex: new RectIndex(VIRTUAL_DESKTOP_METRICS.W, VIRTUAL_DESKTOP_METRICS.H, vPad),
            baseLoad: baseVLoad,
            flatKept: vFlatKept,
            targetProbe: targetVProbe,
            missingProbes,
            baseMissing,
          };
        }

        interface FastFirstUnit {
          readonly w: OrbitWorldPoint;
          readonly at: OrbitWorldPoint;
          readonly feet: ReadonlyArray<OrbitRect>;
          readonly free0: boolean;
          readonly d0: number;
          readonly nextCandKey: string | null;
        }

        const neededCount = hasTargetUnit ? lastNeededIndex + 1 : 0;
        const unitProbes: Array<UnitProbe> = [];
        const unitBefore: Array<OrbitWorldPoint | undefined> = [];
        const unitRoomy = new Uint8Array(neededCount);
        const unitBaseWants: Array<OrbitWorldPoint | null> = [];
        const unitMissingIdx = new Int32Array(neededCount);
        const fastFirsts: Array<FastFirstUnit | null> = [];

        for (let i = 0; i < neededCount; i += 1) {
          const un = rankedUnits[i]!;
          const probe =
            un.id === targetId
              ? carriedProbe
              : createUnitProbe(
                  un,
                  look,
                  calmFrame,
                  null,
                  laid.lod,
                  metrics,
                  flatKept,
                  minRadius,
                  shapeCache,
                );
          unitProbes[i] = probe;
          const prevAt = un.id === targetId ? undefined : before.get(un.id);
          unitBefore[i] = prevAt;
          unitRoomy[i] = prevAt !== undefined && roomy.has(un.id) ? 1 : 0;
          unitMissingIdx[i] = missingUnitIdxById.get(un.id) ?? -1;

          const savedPt = un.id === targetId ? undefined : baseSaved.get(un.id);
          if (savedPt !== undefined) {
            const w = kScale === 1 ? savedPt : { x: savedPt.x * kScale, y: savedPt.y * kScale };
            unitBaseWants[i] = w;
            const cached = NEARBY_CACHE.get(nearbyCacheKey(w, minRadius));
            const cand0 =
              cached !== undefined
                ? cached.length >= 3
                  ? { x: cached[0]!, y: cached[1]! }
                  : null
                : firstNearbyPoint(w, minRadius);
            if (cand0 !== null) {
              const mat0 = probe.materialize(cand0.x, cand0.y);
              const free0 = areAllRectsFree(mat0.feet, flatKept);
              const d0 = prevAt !== undefined ? worldDist(mat0.form.at, prevAt) : 0;
              const nextCandKey = nextCandidateKey(w, probe.signature);
              fastFirsts[i] = {
                w,
                at: mat0.form.at,
                feet: mat0.feet,
                free0,
                d0,
                nextCandKey,
              };
            } else {
              fastFirsts[i] = null;
            }
          } else {
            unitBaseWants[i] = null;
            fastFirsts[i] = null;
          }
        }

        const settlePad = 0.7 * metrics.u;
        const trialIndex = new RectIndex(metrics.W, metrics.H, settlePad);
        const trialNextCandidate = new Map<string, number>();
        const trialMissingWants: Array<OrbitWorldPoint> = [];

        // Zero-object flat filtered candidate cache built lazily on the 2nd full search of any cluster.
        // Packs all unique bounds+kept-valid cluster footprints into one Float64Array with exact suffixMinD cutoff.
        interface FilteredClusterList {
          readonly key: string;
          readonly totalRawCount: number;
          readonly count: number;
          readonly stride: number;
          readonly origIdx: Int32Array;
          readonly candX: Float64Array;
          readonly candY: Float64Array;
          readonly flatFeet: Float64Array;
          readonly suffixMinD: Float64Array;
        }
        const clusterSearchCounts = new Int32Array(neededCount);
        const filteredClusterCache: Array<FilteredClusterList | null> = [];

        const buildFilteredCluster = (
          unitIdx: number,
          w: OrbitWorldPoint,
          nKey: string,
        ): FilteredClusterList => {
          const probe = unitProbes[unitIdx]!;
          const spec = probe.clusterSpec!;
          const prevAt = unitBefore[unitIdx];
          const raw = obNearby(w, minRadius);
          const totalRawCount = Math.trunc(raw.length / 3);
          const stride = probe.rectCount * 4;
          const seenPos = new Set<string>();
          const keptOrig: Array<number> = [];
          const keptX: Array<number> = [];
          const keptY: Array<number> = [];

          for (let k = 0; k < totalRawCount; k += 1) {
            const off = k * 3;
            const x = raw[off]!;
            const y = raw[off + 1]!;
            if (!probe.fitsBoundsAndKept(x, y)) continue;
            const s = x < 0 ? 1 : 0;
            const r0 = Math.hypot(x, y);
            const r = obRide(r0, Math.max(spec.baseMinR, (y + spec.b) / 0.9, (-y - spec.a) / 0.9));
            const reach = 0.9 * r;
            const clampedY = Math.max(-reach - spec.a, Math.min(reach - spec.b, y));
            const posKey = `${s}|${r}|${clampedY}`;
            if (seenPos.has(posKey)) continue;
            seenPos.add(posKey);
            keptOrig.push(k);
            keptX.push(x);
            keptY.push(y);
          }

          const count = keptOrig.length;
          const origIdx = new Int32Array(count);
          const candX = new Float64Array(count);
          const candY = new Float64Array(count);
          const flatFeet = new Float64Array(count * stride);
          const dArr = new Float64Array(count);

          for (let m = 0; m < count; m += 1) {
            origIdx[m] = keptOrig[m]!;
            const x = keptX[m]!;
            const y = keptY[m]!;
            candX[m] = x;
            candY[m] = y;
            const anchor = probe.writeFlatFeet(x, y, flatFeet, m * stride);
            dArr[m] = prevAt !== undefined ? worldDist(anchor, prevAt) : 0;
          }

          const suffixMinD = new Float64Array(count);
          let runMin = Number.POSITIVE_INFINITY;
          for (let m = count - 1; m >= 0; m -= 1) {
            const d = dArr[m]!;
            if (d < runMin) runMin = d;
            suffixMinD[m] = runMin;
          }

          const built: FilteredClusterList = {
            key: nKey,
            totalRawCount,
            count,
            stride,
            origIdx,
            candX,
            candY,
            flatFeet,
            suffixMinD,
          };
          filteredClusterCache[unitIdx] = built;
          return built;
        };

        // Precompute exact settlement of rankedUnits[1..neededCount-1] WITHOUT targetId.
        // Because targetId sits at index 0, adding targetId only adds occupied rects on top of
        // this baseline, so undisturbed units reuse their exact base placement in O(1) and
        // units already unplaced without targetId are skipped in O(1) without re-probing 1,500+ points.
        interface BaseWithoutTargetEntry {
          readonly w: OrbitWorldPoint;
          readonly free: boolean;
          readonly at: OrbitWorldPoint | null;
          readonly feet: ReadonlyArray<OrbitRect> | null;
          readonly box: OrbitRect | null;
          readonly d0: number;
          readonly candIdx: number;
          readonly nextKey: string | null;
        }

        const canUseBaseWithoutTarget =
          hasTargetUnit && neededCount > 1 && rankedUnits[0]!.id === targetId;
        const baseWithoutTarget: Array<BaseWithoutTargetEntry | null> = [];
        if (canUseBaseWithoutTarget) {
          baseWithoutTarget[0] = null;
          const simIndex = new RectIndex(metrics.W, metrics.H, settlePad);
          const simNext = new Map<string, number>();
          for (let i = 1; i < neededCount; i += 1) {
            const probe = unitProbes[i]!;
            probe.resetSearch();
            const bw = unitBaseWants[i] ?? null;
            let w: OrbitWorldPoint;
            if (bw !== null) {
              w = bw;
            } else {
              const mIdx = unitMissingIdx[i]!;
              w =
                mIdx >= 0 && virtualSetup !== null
                  ? virtualSetup.baseMissing[mIdx]!.want
                  : { x: 54, y: 27 };
            }
            const nextKey = nextCandidateKey(w, probe.signature);
            let index = nextKey !== null ? (simNext.get(nextKey) ?? 0) : 0;
            let placedAt: OrbitWorldPoint | null = null;
            let placedFeet: ReadonlyArray<OrbitRect> | null = null;
            let candidates: Float64Array | null = null;

            const ff = fastFirsts[i] ?? null;
            if (index === 0) {
              if (ff !== null) {
                if (ff.free0 && !simIndex.overlapsAny(ff.feet)) {
                  placedAt = ff.at;
                  placedFeet = ff.feet;
                } else {
                  index = 1;
                }
              } else {
                const cached = NEARBY_CACHE.get(nearbyCacheKey(w, minRadius));
                if (cached !== undefined) {
                  candidates = cached;
                } else {
                  const first = firstNearbyPoint(w, minRadius);
                  if (first !== null) {
                    if (probe.fits(first.x, first.y, simIndex)) {
                      const mat = probe.materialize(first.x, first.y);
                      if (
                        probe.kind === "cluster" ||
                        (areAllRectsFree(mat.feet, flatKept) && !simIndex.overlapsAny(mat.feet))
                      ) {
                        placedAt = mat.form.at;
                        placedFeet = mat.feet;
                      }
                    }
                    if (placedAt === null) {
                      index = 1;
                    }
                  }
                }
              }
            }

            if (placedAt === null) {
              if (candidates === null) {
                candidates = obNearby(w, minRadius);
              }
              const candCount = Math.trunc(candidates.length / 3);
              for (; index < candCount; index += 1) {
                const off = index * 3;
                const x = candidates[off]!;
                const y = candidates[off + 1]!;
                if (!probe.fits(x, y, simIndex)) continue;
                const mat = probe.materialize(x, y);
                if (
                  probe.kind === "cluster" ||
                  (areAllRectsFree(mat.feet, flatKept) && !simIndex.overlapsAny(mat.feet))
                ) {
                  placedAt = mat.form.at;
                  placedFeet = mat.feet;
                  break;
                }
              }
            }

            if (nextKey !== null) simNext.set(nextKey, index + 1);

            if (placedAt !== null && placedFeet !== null) {
              const box = unionRects(placedFeet);
              simIndex.addRects(placedFeet);
              const prevAt = unitBefore[i];
              baseWithoutTarget[i] = {
                w,
                free: true,
                at: placedAt,
                feet: placedFeet,
                box,
                d0: prevAt !== undefined ? worldDist(placedAt, prevAt) : 0,
                candIdx: index,
                nextKey,
              };
            } else {
              baseWithoutTarget[i] = {
                w,
                free: false,
                at: null,
                feet: null,
                box: null,
                d0: 0,
                candIdx: index,
                nextKey,
              };
            }
          }
        }

        const judged = new Set<string>();
        let found: OrbitWorldPoint | null = null;
        let second: OrbitWorldPoint | null = null;

        const computeTrialMissingWants = (targetRawSaved: OrbitWorldPoint): void => {
          const vs = virtualSetup!;
          const targetMat = vs.targetProbe.materialize(targetRawSaved.x, targetRawSaved.y);
          const targetFeet = targetMat.feet;
          const targetBox = unionRects(targetFeet);
          const vLoad: [number, number] = [vs.baseLoad[0], vs.baseLoad[1]];
          vLoad[targetRawSaved.x < 0 ? 1 : 0] += targetBox.bottom - targetBox.top;

          const n = missingUnits.length;
          const vPad = vs.pad;
          const vFlatKept = vs.flatKept;
          const vIdx = vs.trialIndex;
          let vSubsetValid = true;
          let vIndexBuilt = false;
          const filledRings = new Map<string, Set<number>>();

          for (let j = 0; j <= lastNeededMissingIdx; j += 1) {
            const pref: 0 | 1 = vLoad[1] < vLoad[0] ? 1 : 0;
            const baseEntry = vs.baseMissing[j]!;
            if (vSubsetValid) {
              if (!baseEntry.placed) {
                trialMissingWants[j] = baseEntry.want;
                continue;
              }
              if (
                pref === baseEntry.pref &&
                baseEntry.box !== null &&
                baseEntry.feet !== null &&
                (!rectsOverlap(baseEntry.box, targetBox, vPad) ||
                  !rectsListOverlap(baseEntry.feet, targetFeet, vPad))
              ) {
                trialMissingWants[j] = baseEntry.want;
                vLoad[baseEntry.pt.x < 0 ? 1 : 0] += baseEntry.height;
                continue;
              }
              vSubsetValid = false;
              if (!vIndexBuilt) {
                vIdx.copyFrom(vs.baseIndex);
                vIdx.addRects(targetFeet);
                for (let p = 0; p < j; p += 1) {
                  const prev = vs.baseMissing[p]!;
                  if (prev.placed && prev.feet !== null) {
                    vIdx.addRects(prev.feet);
                  }
                }
                vIndexBuilt = true;
              }
            }

            const probe = vs.missingProbes[j]!;
            probe.resetSearch();
            const sig = probe.signature;
            const filled = sig !== null ? (filledRings.get(sig) ?? new Set<number>()) : null;
            if (sig !== null && filled !== null) filledRings.set(sig, filled);
            const from =
              j < Math.max(1, Math.round(n * 0.3))
                ? 1
                : j < Math.max(2, Math.round(n * 0.65))
                  ? 2
                  : 3;

            let placedPt: OrbitWorldPoint | null = null;

            const tryOrbit = (k: number): boolean => {
              const r = ORBITS[k]!;
              if (r < minRadius - 0.01 || filled?.has(k)) return false;
              const rSq = r * r;
              const top = Math.floor(0.86 * r);
              let bestAt: OrbitWorldPoint | null = null;
              let bestFeet: ReadonlyArray<OrbitRect> | null = null;
              let bestCost = Number.POSITIVE_INFINITY;

              for (let si = 0; si < 2; si += 1) {
                const s: 0 | 1 = si === 0 ? pref : ((1 - pref) as 0 | 1);
                const sidePenalty = si === 0 ? 0 : 5;
                const dir = s ? -1 : 1;
                for (let d = 0; d <= top && bestCost > d + sidePenalty; d += 1) {
                  const cost = d + sidePenalty;
                  const y0 = d > 0 ? -d : 0;
                  const x0 = dir * Math.sqrt(Math.max(0, rSq - y0 * y0));
                  if (probe.fits(x0, y0, vIdx)) {
                    const mat = probe.materialize(x0, y0);
                    if (
                      probe.kind === "cluster" ||
                      (areAllRectsFree(mat.feet, vFlatKept) && !vIdx.overlapsAny(mat.feet))
                    ) {
                      bestAt = { x: x0, y: y0 };
                      bestFeet = mat.feet;
                      bestCost = cost;
                      break;
                    }
                  }
                  if (d > 0) {
                    const x1 = dir * Math.sqrt(Math.max(0, rSq - d * d));
                    if (probe.fits(x1, d, vIdx)) {
                      const mat = probe.materialize(x1, d);
                      if (
                        probe.kind === "cluster" ||
                        (areAllRectsFree(mat.feet, vFlatKept) && !vIdx.overlapsAny(mat.feet))
                      ) {
                        bestAt = { x: x1, y: d };
                        bestFeet = mat.feet;
                        bestCost = cost;
                        break;
                      }
                    }
                  }
                }
              }

              if (bestAt !== null && bestFeet !== null) {
                const box = unionRects(bestFeet);
                vIdx.addRects(bestFeet);
                vLoad[bestAt.x < 0 ? 1 : 0] += box.bottom - box.top;
                placedPt = bestAt;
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

            const pt =
              placedPt ??
              ({
                x: (j % 2 ? -1 : 1) * ORBITS[5],
                y: 0,
              } as OrbitWorldPoint);
            trialMissingWants[j] = kScale === 1 ? pt : { x: pt.x * kScale, y: pt.y * kScale };
          }
        };

        const tryCandidate = (cx: number, cy: number): boolean => {
          const formAt = carriedProbe.anchorFor(cx, cy);
          const key = `${formAt.x.toFixed(1)}|${formAt.y.toFixed(1)}`;
          if (judged.has(key)) return false;
          const probeFree =
            carriedProbe.kind === "space"
              ? carriedProbe.fitsBoundsAndKept(formAt.x, formAt.y)
              : carriedProbe.fitsBoundsAndKept(cx, cy);
          if (!probeFree) return false;
          judged.add(key);

          if (!hasTargetUnit) return false;

          const targetPlace: OrbitWorldPoint = {
            x: formAt.x / kScale,
            y: formAt.y / kScale,
          };
          const targetRawSaved = kScale === 1 ? obSnap(targetPlace, minRadius) : targetPlace;
          const targetWant =
            kScale === 1
              ? targetRawSaved
              : { x: targetRawSaved.x * kScale, y: targetRawSaved.y * kScale };

          if (virtualSetup !== null) {
            computeTrialMissingWants(targetRawSaved);
          }

          const limit = judged.size === 1 ? OB_ASIDE[1] : OB_ASIDE[0];
          const maxAllowedPush = second === null ? OB_ASIDE[1] : limit;

          trialIndex.reset();
          trialNextCandidate.clear();

          let ownPlacedAt: OrbitWorldPoint | null = null;
          let targetFeet: ReadonlyArray<OrbitRect> | null = null;
          let targetBox: OrbitRect | null = null;
          let subsetValid = canUseBaseWithoutTarget;
          let indexPopulated = !canUseBaseWithoutTarget;
          let maxPush = 0;

          const materializeTrialIndexUpTo = (upToIdx: number): void => {
            if (indexPopulated) return;
            trialIndex.reset();
            if (targetFeet !== null) trialIndex.addRects(targetFeet);
            for (let p = 1; p < upToIdx; p += 1) {
              const prev = baseWithoutTarget[p];
              if (prev !== null && prev !== undefined && prev.free && prev.feet !== null) {
                trialIndex.addRects(prev.feet);
              }
            }
            indexPopulated = true;
          };

          for (let i = 0; i < neededCount; i += 1) {
            const un = rankedUnits[i]!;
            const probe = unitProbes[i]!;
            const isTarget = un.id === targetId;
            const prevAt = unitBefore[i];
            const isRoomy = unitRoomy[i] === 1;

            let w: OrbitWorldPoint;
            if (isTarget) {
              w = targetWant;
            } else {
              const bw = unitBaseWants[i] ?? null;
              if (bw !== null) {
                w = bw;
              } else {
                const mIdx = unitMissingIdx[i]!;
                w = mIdx >= 0 ? trialMissingWants[mIdx]! : { x: 54, y: 27 };
              }
            }

            let minStartIdx = 0;

            if (subsetValid && i > 0 && targetFeet !== null && targetBox !== null) {
              const base = baseWithoutTarget[i]!;
              if (
                w.x === base.w.x &&
                w.y === base.w.y &&
                (base.nextKey === null ||
                  (trialNextCandidate.get(base.nextKey) ?? 0) <= base.candIdx)
              ) {
                if (!base.free) {
                  if (base.nextKey !== null) {
                    trialNextCandidate.set(base.nextKey, base.candIdx + 1);
                  }
                  if (isRoomy) return false;
                  continue;
                }
                if (
                  base.box !== null &&
                  base.feet !== null &&
                  (!rectsOverlap(base.box, targetBox, settlePad) ||
                    !rectsListOverlap(base.feet, targetFeet, settlePad))
                ) {
                  if (prevAt !== undefined) {
                    if (base.d0 > maxAllowedPush) return false;
                    if (base.d0 > maxPush) maxPush = base.d0;
                  }
                  if (base.nextKey !== null) {
                    trialNextCandidate.set(base.nextKey, base.candIdx + 1);
                  }
                  continue;
                }
                // Unit i collides with targetFeet: candidates 0..base.candIdx are all ruled out.
                materializeTrialIndexUpTo(i);
                subsetValid = false;
                minStartIdx = base.candIdx + 1;
              } else {
                materializeTrialIndexUpTo(i);
                subsetValid = false;
              }
            }

            // Fast path for undisturbed units whose candidates[0] position is precomputed.
            const ff = minStartIdx === 0 ? (fastFirsts[i] ?? null) : null;
            if (
              ff !== null &&
              ff.free0 &&
              (ff.nextCandKey === null || !trialNextCandidate.has(ff.nextCandKey)) &&
              !trialIndex.overlapsAny(ff.feet)
            ) {
              if (prevAt !== undefined) {
                if (ff.d0 > maxAllowedPush) return false;
                if (ff.d0 > maxPush) maxPush = ff.d0;
              }
              trialIndex.addRects(ff.feet);
              if (ff.nextCandKey !== null) trialNextCandidate.set(ff.nextCandKey, 1);
              continue;
            }

            probe.resetSearch();
            const nextKey = nextCandidateKey(w, probe.signature);
            let index = nextKey !== null ? (trialNextCandidate.get(nextKey) ?? 0) : 0;
            if (minStartIdx > index) index = minStartIdx;

            let placedAt: OrbitWorldPoint | null = null;
            let placedFeet: ReadonlyArray<OrbitRect> | null = null;
            let candidates: Float64Array | null = null;

            if (index === 0) {
              if (ff !== null) {
                // Candidate 0 was already tested in the fast path above and failed.
                index = 1;
              } else {
                const cached = NEARBY_CACHE.get(nearbyCacheKey(w, minRadius));
                if (cached !== undefined) {
                  candidates = cached;
                } else {
                  const first = firstNearbyPoint(w, minRadius);
                  if (first !== null) {
                    if (probe.fits(first.x, first.y, trialIndex)) {
                      const mat = probe.materialize(first.x, first.y);
                      if (
                        probe.kind === "cluster" ||
                        (areAllRectsFree(mat.feet, flatKept) && !trialIndex.overlapsAny(mat.feet))
                      ) {
                        placedAt = mat.form.at;
                        placedFeet = mat.feet;
                      }
                    }
                    if (placedAt === null) {
                      index = 1;
                    }
                  }
                }
              }
            }

            if (placedAt === null) {
              if (!isTarget && probe.kind === "cluster") {
                const nKey = nearbyCacheKey(w, minRadius);
                let fl = filteredClusterCache[i];
                if (fl !== null && fl !== undefined && fl.key !== nKey) {
                  fl = null;
                }
                if (fl === null || fl === undefined) {
                  clusterSearchCounts[i] = clusterSearchCounts[i]! + 1;
                  if (clusterSearchCounts[i]! >= 2) {
                    fl = buildFilteredCluster(i, w, nKey);
                  }
                }
                if (fl !== null && fl !== undefined) {
                  const count = fl.count;
                  const origIdx = fl.origIdx;
                  let m = 0;
                  if (index > 0 && count > 0) {
                    let lo = 0;
                    let hi = count;
                    while (lo < hi) {
                      const mid = (lo + hi) >>> 1;
                      if (origIdx[mid]! < index) lo = mid + 1;
                      else hi = mid;
                    }
                    m = lo;
                  }
                  const suffixMinD = fl.suffixMinD;
                  const flatFeet = fl.flatFeet;
                  const stride = fl.stride;
                  for (; m < count; m += 1) {
                    if (isRoomy && suffixMinD[m]! > maxAllowedPush) {
                      return false;
                    }
                    const start = m * stride;
                    if (!trialIndex.overlapsFlatSlice(flatFeet, start, start + stride)) {
                      const mat = probe.materialize(fl.candX[m]!, fl.candY[m]!);
                      placedAt = mat.form.at;
                      placedFeet = mat.feet;
                      index = origIdx[m]!;
                      break;
                    }
                  }
                } else {
                  if (candidates === null) {
                    candidates = obNearby(w, minRadius);
                  }
                  const candCount = Math.trunc(candidates.length / 3);
                  for (; index < candCount; index += 1) {
                    const off = index * 3;
                    const x = candidates[off]!;
                    const y = candidates[off + 1]!;
                    if (!probe.fits(x, y, trialIndex)) continue;
                    const mat = probe.materialize(x, y);
                    placedAt = mat.form.at;
                    placedFeet = mat.feet;
                    break;
                  }
                }
              } else {
                if (candidates === null) {
                  candidates = obNearby(w, minRadius);
                }
                const candCount = Math.trunc(candidates.length / 3);
                // Exact monotonicity cutoff for roomy single spaces:
                // score(m) = d(m, w) + 1.5 * |r_m - r_w| <= 2.5 * d(m, w), so once
                // score > 2.5 * (maxAllowedPush + ||w - prevAt|| + 0.01), no later candidate can pass.
                const scoreCutoff =
                  !isTarget && isRoomy && probe.kind === "space" && prevAt !== undefined
                    ? 2.5 * (maxAllowedPush + worldDist(w, prevAt) + 0.01)
                    : Number.POSITIVE_INFINITY;
                for (; index < candCount; index += 1) {
                  const off = index * 3;
                  if (candidates[off + 2]! > scoreCutoff) {
                    return false;
                  }
                  const x = candidates[off]!;
                  const y = candidates[off + 1]!;
                  if (!probe.fits(x, y, trialIndex)) continue;
                  const mat = probe.materialize(x, y);
                  if (
                    probe.kind === "cluster" ||
                    (areAllRectsFree(mat.feet, flatKept) && !trialIndex.overlapsAny(mat.feet))
                  ) {
                    placedAt = mat.form.at;
                    placedFeet = mat.feet;
                    break;
                  }
                }
              }
            }

            if (nextKey !== null) trialNextCandidate.set(nextKey, index + 1);

            if (placedAt === null || placedFeet === null) {
              if (isTarget || isRoomy) return false;
              continue;
            }

            if (isTarget) {
              if (worldDist(placedAt, formAt) > 1.2) return false;
              ownPlacedAt = placedAt;
              targetFeet = placedFeet;
              if (subsetValid) {
                targetBox = unionRects(placedFeet);
              } else {
                trialIndex.addRects(placedFeet);
              }
            } else {
              if (prevAt !== undefined) {
                const d = worldDist(placedAt, prevAt);
                if (d > maxAllowedPush) return false;
                if (d > maxPush) maxPush = d;
              }
              trialIndex.addRects(placedFeet);
            }
          }

          if (ownPlacedAt === null) return false;
          if (maxPush <= limit) {
            found = ownPlacedAt;
            return true;
          }
          if (maxPush <= OB_ASIDE[1] && !second) {
            second = ownPlacedAt;
          }
          return false;
        };

        // Try the exact carry position first; only compute `obNearby` fallback ring if needed.
        if (!tryCandidate(carryWorld.x, carryWorld.y)) {
          const nearby = obNearby(carryWorld, minRadius);
          const limit = Math.min(nearby.length, OB_LAND_TRIES * 3);
          for (let i = 0; i < limit; i += 3) {
            if (tryCandidate(nearby[i]!, nearby[i + 1]!)) break;
          }
        }

        const landed = found ?? second;
        landWorld = landed;
        willSnapBack = landed === null;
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
