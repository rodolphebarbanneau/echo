import {
  OB_BACK,
  OB_LEAST,
  OB_REACH,
  OB_RING,
  OB_TILT,
  buildRingSegmentArcs,
  computeActionFanPlacements,
  computeRootGoalRings,
  computeSpaceDiscSize,
  obPx,
} from "./orbitEngine";
import type {
  OrbitDragState,
  OrbitFrame,
  OrbitLaidResult,
  OrbitMetrics,
  OrbitPlacedMember,
  OrbitPlacedUnit,
  OrbitSpaceModel,
  OrbitSpaceNodeId,
  OrbitScreenPoint,
  OrbitWorldModel,
  OrbitWorldPoint,
} from "./orbitTypes";
import type { OrbitCanvasProps, CanvasLayout } from "./useCanvasLayout";
import type { CanvasInteraction } from "./useCanvasInteraction";
import type {
  SpringTargetEntry,
  SpringSnapshotMember,
  SpringRenderSnapshot,
  OrbitDotEntry,
} from "./canvasSimulation";

export function shortActionLabel(ask: string, maxLen = 22): string {
  const trimmed = ask.trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen - 1).trimEnd()}…`;
}

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function computeOverflowFanScreen(
  space: OrbitSpaceModel,
  center: OrbitScreenPoint,
  discSize: number,
  metrics: OrbitMetrics,
  memberScale: number,
  focused: boolean,
  lod: 0 | 1 | 2,
  marksCount: number,
  overflowCount: number,
  isLeft: boolean,
  frameCenter: OrbitScreenPoint,
): {
  readonly offset: OrbitScreenPoint;
  readonly screen: OrbitScreenPoint;
  readonly size: number;
} {
  const u = metrics.u;
  const effLod: 0 | 1 | 2 = focused ? 0 : lod;
  const rings = computeRootGoalRings(space, discSize, metrics, memberScale);
  const outer = rings.length > 0 ? rings[rings.length - 1]!.radius : discSize / 2;

  const n = marksCount + (overflowCount > 0 ? 1 : 0);
  const tall = metrics.turn;
  const top = isLeft;

  const aimDeg =
    (Math.atan2(frameCenter[1] - center[1], frameCenter[0] - center[0]) * 180) / Math.PI;
  const flatDeg = tall ? (top ? 90 : -90) : top ? 0 : 180;
  const deltaDeg = ((aimDeg - flatDeg + 540) % 360) - 180;
  const baseDeg = flatDeg + Math.max(-OB_TILT, Math.min(OB_TILT, deltaDeg));
  const down = tall ? (top ? -1 : 1) : top ? 1 : -1;

  const actionScale = focused ? 1 : memberScale;
  const R =
    outer +
    (focused ? OB_REACH[0] : effLod > 1 ? 1.5 * actionScale : OB_REACH[1] * actionScale) * u;
  const spreadDeg = focused ? (tall && metrics.small ? 58 : n < 3 ? 56 : 40) : 34;
  const baseSize = (focused ? 4.6 : 3.4 * actionScale) * u;
  const slotIdx = Math.max(0, n - 1);
  const angleDeg = baseDeg + (slotIdx - (n - 1) / 2) * spreadDeg * down;
  const angle = degToRad(angleDeg);
  const dx = R * Math.cos(angle);
  const dy = R * Math.sin(angle);

  return {
    offset: [dx, dy],
    screen: [center[0] + dx, center[1] + dy],
    size: baseSize * (focused ? 0.56 : 0.82),
  };
}

function computeOrderSlotPreviewScreen(
  laid: OrbitLaidResult,
  dragState: OrbitDragState,
  activeFrame: OrbitFrame,
  metrics: OrbitMetrics,
): OrbitScreenPoint | null {
  if (dragState.orderInsertIndex === null) {
    return null;
  }
  const others = laid.units.filter((u) => u.id !== (dragState.spaceId ?? dragState.unitId));
  if (others.length === 0) {
    return activeFrame.c;
  }
  const idx = Math.max(0, Math.min(others.length, dragState.orderInsertIndex));
  const clampOnOrbit = (unit: OrbitPlacedUnit, dy: number): OrbitScreenPoint => {
    const r = Math.max(12, unit.orbitRadius);
    const dir: 1 | -1 = unit.anchorWorld.x < 0 ? -1 : 1;
    const ny = Math.max(-0.85 * r, Math.min(0.85 * r, unit.anchorWorld.y + dy));
    const nx = dir * Math.sqrt(Math.max(0, r * r - ny * ny));
    return obPx({ x: nx, y: ny }, activeFrame, metrics);
  };

  if (idx === 0) {
    return clampOnOrbit(others[0]!, -5.5);
  }
  if (idx >= others.length) {
    return clampOnOrbit(others[others.length - 1]!, 5.5);
  }
  const prev = others[idx - 1]!;
  const next = others[idx]!;
  if (prev.anchorWorld.x < 0 === next.anchorWorld.x < 0) {
    const midWorld: OrbitWorldPoint = {
      x: (prev.anchorWorld.x + next.anchorWorld.x) / 2,
      y: (prev.anchorWorld.y + next.anchorWorld.y) / 2,
    };
    return obPx(midWorld, activeFrame, metrics);
  }
  // Column boundary: pick the column end closest to the pointer
  const prevCand = clampOnOrbit(prev, 5.5);
  const nextCand = clampOnOrbit(next, -5.5);
  const dPrev = Math.hypot(
    dragState.pointerScreen[0] - prevCand[0],
    dragState.pointerScreen[1] - prevCand[1],
  );
  const dNext = Math.hypot(
    dragState.pointerScreen[0] - nextCand[0],
    dragState.pointerScreen[1] - nextCand[1],
  );
  return dPrev <= dNext ? prevCand : nextCand;
}

export function buildRestSnapshot(
  viewportKey: string,
  laid: OrbitLaidResult,
  world: OrbitWorldModel,
  metrics: OrbitMetrics,
): SpringRenderSnapshot {
  const u = metrics.u;
  const baseDiscSize = 4.6 * u;
  const members = new Map<string, SpringSnapshotMember>();

  for (const unit of laid.units) {
    if (unit.headScreen) {
      members.set(`head:${unit.id}`, {
        x: unit.headScreen[0],
        y: unit.headScreen[1],
        s: 1,
      });
    }
    if (unit.plusScreen && unit.overflowCount > 0) {
      const plusSize = 3.6 * u * (unit.dim < 1 ? OB_BACK : 1);
      members.set(`plus:${unit.id}`, {
        x: unit.plusScreen[0],
        y: unit.plusScreen[1],
        s: plusSize,
      });
    }
    for (const member of unit.visibleMembers) {
      members.set(member.spaceId, {
        x: member.screen[0],
        y: member.screen[1],
        s: member.size,
      });
      if (laid.solo && member.spaceId !== laid.focusedSpaceId) continue;
      const space = world.spacesById.get(member.spaceId);
      if (!space) continue;
      const isFocusedMember = member.spaceId === laid.focusedSpaceId;
      const memberScale = member.size / baseDiscSize;
      const isLeft = member.world.x < 0;
      const fan = computeActionFanPlacements(
        space,
        member.screen,
        member.size,
        metrics,
        memberScale,
        isFocusedMember,
        laid.lod,
        isLeft,
        laid.frame.c,
      );
      for (const mark of fan.marks) {
        members.set(`act:${mark.action.id}`, {
          x: mark.offset[0],
          y: mark.offset[1],
          s: mark.size,
        });
      }
      if (fan.overflowCount > 0) {
        const overflowSlot = computeOverflowFanScreen(
          space,
          member.screen,
          member.size,
          metrics,
          memberScale,
          isFocusedMember,
          laid.lod,
          fan.marks.length,
          fan.overflowCount,
          isLeft,
          laid.frame.c,
        );
        members.set(`ovf:${space.id}`, {
          x: overflowSlot.offset[0],
          y: overflowSlot.offset[1],
          s: overflowSlot.size,
        });
      }
    }
  }

  return {
    viewportKey,
    frame: laid.frame,
    members,
  };
}

export function buildCanvasScene(
  { metrics, world }: OrbitCanvasProps,
  { laid, layoutMode }: CanvasLayout,
  { dragState, hoveredUnitId, hoveredHeadUnitId, hoveredSpaceId }: CanvasInteraction,
  matchingSnapshot: SpringRenderSnapshot | null,
  reducedMotion: boolean,
) {
  const activeFrame: OrbitFrame =
    dragState?.active || matchingSnapshot === null ? laid.frame : matchingSnapshot.frame;

  const u = metrics.u;
  const baseDiscSize = 4.6 * u;

  // Check if a space being torn out of a cluster was excluded from laid.units (render it smoothly under hand)
  const tornOutSpaceId: OrbitSpaceNodeId | null =
    dragState?.active &&
    dragState.kind === "space" &&
    dragState.fromClusterId !== null &&
    dragState.spaceId !== null &&
    !laid.units.some((unit) => unit.visibleMembers.some((m) => m.spaceId === dragState.spaceId))
      ? dragState.spaceId
      : null;

  const floatingCarriedMember: OrbitPlacedMember | null = (() => {
    if (!tornOutSpaceId || !dragState?.active) return null;
    const carryPx = obPx(dragState.world, activeFrame, metrics);
    const scale = laid.lod > 1 ? OB_LEAST : 1;
    return {
      spaceId: tornOutSpaceId,
      angle: Math.atan2(carryPx[1] - activeFrame.c[1], carryPx[0] - activeFrame.c[0]),
      world: dragState.world,
      screen: carryPx,
      size: computeSpaceDiscSize(metrics, 1, scale),
      dim: 1,
      scale,
    };
  })();

  // Build target maps for spring interpolation (members, heads, +N buttons, action marks, overflow marks)
  const targetMembers = new Map<string, SpringTargetEntry>();

  for (const unit of laid.units) {
    const isDraggedUnit =
      dragState?.active === true && dragState.kind === "cluster" && dragState.unitId === unit.id;

    if (unit.headScreen) {
      targetMembers.set(`head:${unit.id}`, {
        x: unit.headScreen[0],
        y: unit.headScreen[1],
        s: 1,
        immediate: isDraggedUnit || reducedMotion,
      });
    }

    if (unit.plusScreen && unit.overflowCount > 0) {
      const plusSize = 3.6 * u * (unit.dim < 1 ? OB_BACK : 1);
      targetMembers.set(`plus:${unit.id}`, {
        x: unit.plusScreen[0],
        y: unit.plusScreen[1],
        s: plusSize,
        immediate: isDraggedUnit || reducedMotion,
      });
    }

    for (const member of unit.visibleMembers) {
      const isDraggedMember =
        dragState?.active === true &&
        ((dragState.kind === "space" && dragState.spaceId === member.spaceId) || isDraggedUnit);

      let tx = member.screen[0];
      let ty = member.screen[1];
      if (dragState?.active && dragState.kind === "space" && dragState.spaceId === member.spaceId) {
        const carryPx = obPx(dragState.world, activeFrame, metrics);
        tx = carryPx[0];
        ty = carryPx[1];
      }

      targetMembers.set(member.spaceId, {
        x: tx,
        y: ty,
        s: member.size,
        immediate: isDraggedMember || reducedMotion,
      });
    }
  }

  if (floatingCarriedMember) {
    targetMembers.set(floatingCarriedMember.spaceId, {
      x: floatingCarriedMember.screen[0],
      y: floatingCarriedMember.screen[1],
      s: floatingCarriedMember.size,
      immediate: true,
    });
  }

  const getAnimatedMember = (
    member: OrbitPlacedMember,
  ): {
    readonly x: number;
    readonly y: number;
    readonly size: number;
  } => {
    const tgt = targetMembers.get(member.spaceId);
    if (tgt?.immediate || matchingSnapshot === null) {
      return {
        x: tgt?.x ?? member.screen[0],
        y: tgt?.y ?? member.screen[1],
        size: tgt?.s ?? member.size,
      };
    }
    const s = matchingSnapshot.members.get(member.spaceId);
    if (s) {
      return { x: s.x, y: s.y, size: s.s };
    }
    return {
      x: tgt?.x ?? member.screen[0],
      y: tgt?.y ?? member.screen[1],
      size: tgt?.s ?? member.size,
    };
  };

  const getAnimatedHead = (unit: OrbitPlacedUnit): OrbitScreenPoint | null => {
    if (!unit.headScreen) return null;
    const key = `head:${unit.id}`;
    const tgt = targetMembers.get(key);
    if (tgt?.immediate || matchingSnapshot === null) {
      return tgt ? [tgt.x, tgt.y] : unit.headScreen;
    }
    const s = matchingSnapshot.members.get(key);
    return s ? [s.x, s.y] : unit.headScreen;
  };

  const getAnimatedPlus = (
    unit: OrbitPlacedUnit,
  ): { readonly screen: OrbitScreenPoint; readonly size: number } | null => {
    if (!unit.plusScreen || unit.overflowCount <= 0) return null;
    const key = `plus:${unit.id}`;
    const tgt = targetMembers.get(key);
    const fallbackSize = 3.6 * u * (unit.dim < 1 ? OB_BACK : 1);
    if (tgt?.immediate || matchingSnapshot === null) {
      return tgt
        ? { screen: [tgt.x, tgt.y], size: tgt.s }
        : { screen: unit.plusScreen, size: fallbackSize };
    }
    const s = matchingSnapshot.members.get(key);
    return s ? { screen: [s.x, s.y], size: s.s } : { screen: unit.plusScreen, size: fallbackSize };
  };

  // Compute action fans & overflow slots with continuous animated memberScale + canonical isLeft + activeFrame.c
  const memberFanMap = new Map<
    OrbitSpaceNodeId,
    {
      readonly fan: ReturnType<typeof computeActionFanPlacements>;
      readonly overflowSlot: ReturnType<typeof computeOverflowFanScreen> | null;
    }
  >();

  const registerMemberActionTargets = (
    member: OrbitPlacedMember,
    isFocusedMember: boolean,
    immediate: boolean,
  ) => {
    const space = world.spacesById.get(member.spaceId);
    if (!space) return;
    const anim = getAnimatedMember(member);
    const memberScale = anim.size / baseDiscSize;
    const isLeft = member.world.x < 0;
    const fan = computeActionFanPlacements(
      space,
      [anim.x, anim.y],
      anim.size,
      metrics,
      memberScale,
      isFocusedMember,
      laid.lod,
      isLeft,
      activeFrame.c,
    );
    const overflowSlot =
      fan.overflowCount > 0
        ? computeOverflowFanScreen(
            space,
            [anim.x, anim.y],
            anim.size,
            metrics,
            memberScale,
            isFocusedMember,
            laid.lod,
            fan.marks.length,
            fan.overflowCount,
            isLeft,
            activeFrame.c,
          )
        : null;
    memberFanMap.set(space.id, { fan, overflowSlot });

    for (const mark of fan.marks) {
      targetMembers.set(`act:${mark.action.id}`, {
        x: mark.offset[0],
        y: mark.offset[1],
        s: mark.size,
        immediate: immediate || reducedMotion,
      });
    }
    if (overflowSlot) {
      targetMembers.set(`ovf:${space.id}`, {
        x: overflowSlot.offset[0],
        y: overflowSlot.offset[1],
        s: overflowSlot.size,
        immediate: immediate || reducedMotion,
      });
    }
  };

  for (const unit of laid.units) {
    const isDraggedUnit =
      dragState?.active === true && dragState.kind === "cluster" && dragState.unitId === unit.id;
    for (const member of unit.visibleMembers) {
      if (laid.solo && member.spaceId !== laid.focusedSpaceId) continue;
      const isFocusedMember = member.spaceId === laid.focusedSpaceId;
      const isDraggedMember =
        dragState?.active === true &&
        ((dragState.kind === "space" && dragState.spaceId === member.spaceId) || isDraggedUnit);
      registerMemberActionTargets(member, isFocusedMember, isDraggedMember);
    }
  }
  if (floatingCarriedMember) {
    registerMemberActionTargets(floatingCarriedMember, false, true);
  }

  // Collect ridden orbit ring radii + active drag & cluster join target radii
  const ringRadiiSet = new Set<number>(laid.rings);
  if (dragState?.active && dragState.orbitRadius > 1) {
    ringRadiiSet.add(Math.round(dragState.orbitRadius * 100) / 100);
  }
  if (
    dragState?.active &&
    dragState.joinTarget?.kind === "cluster" &&
    dragState.joinTarget.orbitRadius > 1
  ) {
    ringRadiiSet.add(Math.round(dragState.joinTarget.orbitRadius * 100) / 100);
  }
  const ringRadii = [...ringRadiiSet].sort((a, b) => a - b);

  const focusedUnit = laid.focusedUnitId
    ? (laid.units.find((u) => u.id === laid.focusedUnitId) ?? null)
    : null;
  const hoveredUnit = hoveredUnitId
    ? (laid.units.find((u) => u.id === hoveredUnitId) ?? null)
    : null;

  const isHeadHoverDimActive =
    !laid.focusedUnitId && !laid.solo && !dragState?.active && hoveredHeadUnitId !== null;

  const getUnitEffectiveDim = (unit: OrbitPlacedUnit): number => {
    if (hoveredUnitId === unit.id || hoveredHeadUnitId === unit.id) return 1;
    if (isHeadHoverDimActive && unit.id !== hoveredHeadUnitId) {
      return Math.min(unit.dim, 0.55);
    }
    return unit.dim;
  };

  const getMemberEffectiveDim = (
    unitId: string,
    member: OrbitPlacedMember,
    isFocusedMember: boolean,
  ): number => {
    if (isFocusedMember) return 1;
    let dim = member.dim;
    if (isHeadHoverDimActive && unitId !== hoveredHeadUnitId) {
      dim = Math.min(dim, 0.55);
    }
    return dim;
  };

  const ringOpacityFor = (radius: number): number => {
    let opacity: number = OB_RING.rest;
    if (
      dragState?.active &&
      (Math.abs(dragState.orbitRadius - radius) < 0.06 ||
        (dragState.joinTarget?.kind === "cluster" &&
          Math.abs(dragState.joinTarget.orbitRadius - radius) < 0.06))
    ) {
      opacity = Math.max(opacity, OB_RING.hand);
    }
    if (focusedUnit && !laid.solo && Math.abs(focusedUnit.orbitRadius - radius) < 0.06) {
      opacity = Math.max(opacity, OB_RING.focus);
    }
    if (hoveredUnit && Math.abs(hoveredUnit.orbitRadius - radius) < 0.06) {
      opacity = Math.max(opacity, OB_RING.point);
    }
    return opacity;
  };

  // Pre-compute goal rings & orbiting working dots across all visible active members
  const goalRingDrawList: Array<{
    readonly key: string;
    readonly x: number;
    readonly y: number;
    readonly radius: number;
    readonly width: number;
    readonly isMuted: boolean;
    readonly arcs: ReturnType<typeof buildRingSegmentArcs>;
  }> = [];
  const nextDotEntries: Array<OrbitDotEntry> = [];
  const memberOuterRadiusMap = new Map<OrbitSpaceNodeId, number>();

  const collectMemberRingsAndDots = (
    unitId: string,
    member: OrbitPlacedMember,
    isFocusedMember: boolean,
    includeWorkingDots: boolean,
  ) => {
    const space = world.spacesById.get(member.spaceId);
    if (!space) return;

    const anim = getAnimatedMember(member);
    const ringScale = anim.size / baseDiscSize;
    const goalRings = computeRootGoalRings(space, anim.size, metrics, ringScale);
    const memberDim = getMemberEffectiveDim(unitId, member, isFocusedMember);
    const isHovered = hoveredSpaceId === space.id || hoveredHeadUnitId === unitId;
    const isMuted = !isFocusedMember && !isHovered && memberDim < 0.99;

    let outerRadius = anim.size / 2;
    for (const ring of goalRings) {
      outerRadius = Math.max(outerRadius, ring.radius + ring.width / 2);
      const arcs = buildRingSegmentArcs(
        anim.x,
        anim.y,
        ring.radius,
        ring.goal.segments,
        0,
        ring.width,
      );
      goalRingDrawList.push({
        key: `dial:${space.id}:${ring.goal.id}`,
        x: anim.x,
        y: anim.y,
        radius: ring.radius,
        width: ring.width,
        isMuted,
        arcs,
      });
    }
    memberOuterRadiusMap.set(space.id, outerRadius);

    if (includeWorkingDots) {
      const workingThreads = space.activeThreads.filter((t) => t.status === "working").slice(0, 5);
      workingThreads.forEach((thread, idx) => {
        nextDotEntries.push({
          key: `dot:${space.id}:${thread.key}`,
          unitId,
          spaceId: space.id,
          thread,
          centerX: anim.x,
          centerY: anim.y,
          orbitRadius: outerRadius + 1.5 * u * Math.min(1.3, ringScale),
          dotRadius: 0.36 * u * (isFocusedMember ? 1.15 : 1),
          speed: 0.00042 + idx * 0.00007,
          phase: thread.phase + idx * 2.1,
          dim: isHovered ? 1 : memberDim,
        });
      });
    }
  };

  for (const unit of laid.units) {
    for (const member of unit.visibleMembers) {
      if (laid.solo && member.spaceId !== laid.focusedSpaceId) continue;
      collectMemberRingsAndDots(unit.id, member, member.spaceId === laid.focusedSpaceId, true);
    }
  }
  if (floatingCarriedMember) {
    collectMemberRingsAndDots(floatingCarriedMember.spaceId, floatingCarriedMember, false, false);
  }

  const hoverDiscSize = computeSpaceDiscSize(metrics, activeFrame.z, 1);

  const showFreeLandGhost = Boolean(
    dragState?.active &&
    !dragState.joinTarget &&
    layoutMode === "" &&
    dragState.landWorld &&
    Math.hypot(
      dragState.landWorld.x - dragState.world.x,
      dragState.landWorld.y - dragState.world.y,
    ) > 0.8,
  );
  const freeLandGhostScreen: OrbitScreenPoint | null =
    showFreeLandGhost && dragState?.landWorld
      ? obPx(dragState.landWorld, activeFrame, metrics)
      : null;

  const orderSlotScreen: OrbitScreenPoint | null =
    dragState?.active &&
    !dragState.joinTarget &&
    layoutMode === "order" &&
    dragState.orderInsertIndex !== null
      ? computeOrderSlotPreviewScreen(laid, dragState, activeFrame, metrics)
      : null;

  return {
    laid,
    dragState,
    matchingSnapshot,
    u,
    baseDiscSize,
    activeFrame,
    floatingCarriedMember,
    targetMembers,
    memberFanMap,
    getAnimatedMember,
    getAnimatedHead,
    getAnimatedPlus,
    ringRadii,
    ringOpacityFor,
    getUnitEffectiveDim,
    getMemberEffectiveDim,
    memberOuterRadiusMap,
    goalRingDrawList,
    nextDotEntries,
    hoverDiscSize,
    freeLandGhostScreen,
    orderSlotScreen,
  };
}
export type CanvasScene = ReturnType<typeof buildCanvasScene>;
