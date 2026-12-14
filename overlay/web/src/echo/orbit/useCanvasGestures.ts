import type { SpaceId } from "@echo/contracts";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useOrbitLayoutStore } from "../stores/useOrbitLayoutStore";
import { groupDepthLimit } from "../sidebar/outline";
import { toastManager } from "../t3";
import {
  computeOrbitLayout,
  evaluateCarryDrop,
  findNearestPlacedMember,
  obAt,
  orbitOrderAfterDrop,
  orbitUnitIds,
} from "./orbitEngine";
import {
  ORBIT_LOOSE_SPACE_ID,
  type OrbitDragState,
  type OrbitLaidResult,
  type OrbitSpaceNodeId,
  type OrbitScreenPoint,
  type OrbitWorldPoint,
} from "./orbitTypes";
import type { OrbitCanvasProps, CanvasLayout } from "./useCanvasLayout";
import type { CanvasInteraction } from "./useCanvasInteraction";

interface GrabSession {
  readonly scope: string;
  readonly pointerId: number;
  readonly kind: "space" | "cluster";
  readonly unitId: string;
  readonly spaceId: OrbitSpaceNodeId | null;
  readonly fromClusterId: string | null;
  readonly startClient: OrbitScreenPoint;
  readonly startScreen: OrbitScreenPoint;
  readonly grabOffset: OrbitScreenPoint;
  readonly baseLaid: OrbitLaidResult;
  active: boolean;
  latestDrop: OrbitDragState | null;
}

export function useCanvasGestures(
  {
    level,
    clusterId,
    clusterPage,
    metrics,
    world,
    focusedUnitId,
    focusedSpaceId,
    selectedActionId,
    renamingClusterId,
    onFocusChange,
    onStartRenameCluster,
    keptRects,
  }: OrbitCanvasProps,
  { scope, scopePlaces, scopeOrder, layoutMode, laid }: CanvasLayout,
  { setDragState, clearAllHoverStates, setPicker }: CanvasInteraction,
  publishSnapshot: () => void,
) {
  const setLayoutMode = useOrbitLayoutStore((s) => s.setLayoutMode);
  const setPlace = useOrbitLayoutStore((s) => s.setPlace);
  const snapshotPlaces = useOrbitLayoutStore((s) => s.snapshotPlaces);
  const setOrder = useOrbitLayoutStore((s) => s.setOrder);
  const createCluster = useOrbitLayoutStore((s) => s.createCluster);
  const addSpaceToCluster = useOrbitLayoutStore((s) => s.addSpaceToCluster);
  const removeSpaceFromCluster = useOrbitLayoutStore((s) => s.removeSpaceFromCluster);

  const moveCluster = useOrbitLayoutStore((s) => s.moveCluster);

  const canvasRef = useRef<HTMLDivElement | null>(null);
  const grabRef = useRef<GrabSession | null>(null);
  const swallowClicksRef = useRef<boolean>(false);
  const swallowTimerRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    return () => {
      const grab = grabRef.current;
      if (grab && grab.scope !== scope) return;
      grabRef.current = null;
      if (grab && canvas?.hasPointerCapture(grab.pointerId))
        canvas.releasePointerCapture(grab.pointerId);
      if (swallowTimerRef.current !== null) {
        window.clearTimeout(swallowTimerRef.current);
        swallowTimerRef.current = null;
      }
      swallowClicksRef.current = false;
    };
  }, [scope]);
  // Snapshot unplaced units in Free mode so untouched spaces stay put.
  const snapshotUnplacedUnits = (baseLaid: OrbitLaidResult, excludeIds: ReadonlySet<string>) => {
    if (layoutMode !== "") return;
    const k = metrics.k || 1;
    const entries: Array<{ readonly id: string; readonly world: OrbitWorldPoint }> = [];
    for (const unit of baseLaid.units) {
      if (excludeIds.has(unit.id)) continue;
      if (scopePlaces[unit.id]) continue;
      entries.push({
        id: unit.id,
        world: { x: unit.anchorWorld.x / k, y: unit.anchorWorld.y / k },
      });
    }
    if (entries.length > 0) {
      snapshotPlaces(scope, entries);
    }
  };

  const handleCarryMove = (clientX: number, clientY: number, pointerId: number) => {
    const grab = grabRef.current;
    if (!grab || grab.pointerId !== pointerId) return;
    const canvasEl = canvasRef.current;
    if (!canvasEl) return;

    if (!grab.active) {
      const dist = Math.hypot(clientX - grab.startClient[0], clientY - grab.startClient[1]);
      if (dist < 0.9 * metrics.u) return;
      grab.active = true;
      clearAllHoverStates();
      if (focusedUnitId !== null || focusedSpaceId !== null || selectedActionId !== null) {
        onFocusChange(null, null, null);
      }
      if (renamingClusterId !== null) {
        onStartRenameCluster(null);
      }
      setPicker(null);
      try {
        canvasEl.setPointerCapture(pointerId);
      } catch {
        // Ignore capture errors when pointer is synthetic or already released
      }
    }

    const rect = canvasEl.getBoundingClientRect();
    const pointerScreen: OrbitScreenPoint = [
      clientX - rect.left - grab.grabOffset[0],
      clientY - rect.top - grab.grabOffset[1],
    ];

    const evaluated = evaluateCarryDrop({
      laid: grab.baseLaid,
      world,
      dragKind: grab.kind,
      unitId: grab.unitId,
      spaceId: grab.spaceId,
      fromClusterId: grab.fromClusterId,
      pointerScreen,
      startScreen: grab.startScreen,
      layoutMode,
      order: scopeOrder,
      places: scopePlaces,
      kept: keptRects,
      level,
      clusterId,
      clusterPage,
      excludedSpaceId: grab.fromClusterId ? grab.spaceId : null,
    });

    // A pointerup can follow before React commits the last move.
    grab.latestDrop = evaluated;
    setDragState(evaluated);
  };

  const handleCarryEnd = (pointerId: number, cancelled: boolean) => {
    const grab = grabRef.current;
    if (!grab || grab.pointerId !== pointerId) return;
    grabRef.current = null;

    try {
      canvasRef.current?.releasePointerCapture(pointerId);
    } catch {
      // Ignore release errors
    }

    if (!grab.active) return;

    swallowClicksRef.current = true;
    if (swallowTimerRef.current !== null) {
      window.clearTimeout(swallowTimerRef.current);
    }
    swallowTimerRef.current = window.setTimeout(() => {
      swallowTimerRef.current = null;
      swallowClicksRef.current = false;
    }, 400);

    const drag = grab.latestDrop;
    publishSnapshot();
    setDragState(null);

    if (cancelled || !drag) return;

    if (drag.blockedJoin) {
      toastManager.add({
        title:
          drag.blockedJoin === "depth-limit"
            ? `Groups can be nested up to ${groupDepthLimit} levels deep.`
            : "Open the subgroup to reorder its Spaces.",
      });
      return;
    }

    const k = metrics.k || 1;

    // 1. Space dropped onto another real space -> create a new cluster & start inline rename
    if (
      drag.joinTarget?.kind === "space" &&
      drag.spaceId &&
      drag.spaceId !== ORBIT_LOOSE_SPACE_ID
    ) {
      const targetSpaceId = drag.joinTarget.spaceId;
      const targetUnit = grab.baseLaid.units.find((u) =>
        u.visibleMembers.some((m) => m.spaceId === targetSpaceId),
      );
      const exclude = new Set<string>([targetSpaceId, drag.spaceId, drag.unitId]);
      if (targetUnit) exclude.add(targetUnit.id);
      snapshotUnplacedUnits(grab.baseLaid, exclude);

      const anchorWorld = targetUnit?.anchorWorld ?? drag.world;
      const orderedPair: ReadonlyArray<SpaceId> =
        drag.joinTarget.insertAfter === false
          ? [drag.spaceId as SpaceId, targetSpaceId]
          : [targetSpaceId, drag.spaceId as SpaceId];
      const created = createCluster(orderedPair, {
        at: { x: anchorWorld.x / k, y: anchorWorld.y / k },
        scope,
      });
      if (created) {
        onStartRenameCluster(created.id);
      }
      return;
    }

    // 2. Space dropped onto an existing cluster -> add to cluster (computed in landscape world y)
    if (
      drag.joinTarget?.kind === "cluster" &&
      drag.spaceId &&
      drag.spaceId !== ORBIT_LOOSE_SPACE_ID
    ) {
      const targetClusterId = drag.joinTarget.clusterId;
      snapshotUnplacedUnits(
        grab.baseLaid,
        new Set<string>([drag.unitId, drag.spaceId, targetClusterId]),
      );

      const targetUnit = grab.baseLaid.units.find((u) => u.id === targetClusterId);
      let beforeSpaceId: SpaceId | undefined;
      if (targetUnit && targetUnit.visibleMembers.length > 0) {
        const hitPlus =
          targetUnit.plusScreen !== undefined &&
          Math.hypot(
            drag.joinTarget.slotScreen[0] - targetUnit.plusScreen[0],
            drag.joinTarget.slotScreen[1] - targetUnit.plusScreen[1],
          ) < 2;
        if (!hitPlus) {
          const slotWorld = obAt(drag.joinTarget.slotScreen, grab.baseLaid.frame, metrics);
          const before = targetUnit.visibleMembers.find(
            (m) => m.spaceId !== drag.spaceId && slotWorld.y < m.world.y,
          );
          if (before && before.spaceId !== ORBIT_LOOSE_SPACE_ID) beforeSpaceId = before.spaceId;
        }
      }
      addSpaceToCluster(targetClusterId, drag.spaceId as SpaceId, beforeSpaceId);
      return;
    }

    // 3. Dropped in free space
    if (layoutMode === "needs") {
      toastManager.add({
        title: "This layout keeps what needs you nearest the centre.",
        description: "Switch to Free layout to drag and place spaces by hand.",
        actionProps: {
          children: "Place by hand",
          onClick: () => {
            setLayoutMode("");
          },
        },
      });
      return;
    }

    if (layoutMode === "order") {
      const isTearingOut =
        drag.kind === "space" &&
        drag.fromClusterId !== null &&
        drag.spaceId !== null &&
        drag.spaceId !== ORBIT_LOOSE_SPACE_ID;

      if (isTearingOut && drag.fromClusterId && drag.spaceId) {
        removeSpaceFromCluster(drag.fromClusterId, drag.spaceId as SpaceId, scope);
      }

      if (drag.orderInsertIndex !== null) {
        const order = orbitUnitIds(world, level === "cluster" ? clusterId : null, scopeOrder);
        setOrder(scope, orbitOrderAfterDrop(order, grab.baseLaid.units, drag));
      }
      return;
    }

    // Free layout mode
    if (drag.willSnapBack) {
      // Smoothly springs back to origin without mutating persisted layout
      return;
    }

    const excludeSnapshot = new Set<string>([drag.unitId]);
    if (drag.spaceId) excludeSnapshot.add(drag.spaceId);
    snapshotUnplacedUnits(grab.baseLaid, excludeSnapshot);

    const commitWorld = drag.landWorld ?? drag.world;
    const unscaledWorld = { x: commitWorld.x / k, y: commitWorld.y / k };
    if (drag.kind === "cluster") {
      moveCluster(drag.unitId, unscaledWorld, scope);
      return;
    }

    if (drag.fromClusterId && drag.spaceId && drag.spaceId !== ORBIT_LOOSE_SPACE_ID) {
      removeSpaceFromCluster(drag.fromClusterId, drag.spaceId as SpaceId, scope, unscaledWorld);
      return;
    }

    setPlace(scope, drag.unitId, unscaledWorld);
  };

  // Global window pointer listeners while a grab session is active (prevents lost drags outside canvas)
  const onWindowPointerMove = useEffectEvent((event: globalThis.PointerEvent) => {
    if (grabRef.current) {
      handleCarryMove(event.clientX, event.clientY, event.pointerId);
    }
  });
  const onWindowPointerEnd = useEffectEvent((event: globalThis.PointerEvent) => {
    if (grabRef.current) {
      handleCarryEnd(event.pointerId, event.type === "pointercancel");
    }
  });

  useEffect(() => {
    window.addEventListener("pointermove", onWindowPointerMove);
    window.addEventListener("pointerup", onWindowPointerEnd);
    window.addEventListener("pointercancel", onWindowPointerEnd);
    return () => {
      window.removeEventListener("pointermove", onWindowPointerMove);
      window.removeEventListener("pointerup", onWindowPointerEnd);
      window.removeEventListener("pointercancel", onWindowPointerEnd);
    };
  }, []);

  const beginGrab = (
    event: ReactPointerEvent<HTMLElement>,
    opts: {
      readonly kind: "space" | "cluster";
      readonly unitId: string;
      readonly spaceId: OrbitSpaceNodeId | null;
      readonly fromClusterId: string | null;
      readonly itemScreen: OrbitScreenPoint;
    },
  ) => {
    if (event.button !== 0) return;
    const canvasEl = canvasRef.current;
    if (!canvasEl) return;
    const rect = canvasEl.getBoundingClientRect();
    const pointerInCanvas: OrbitScreenPoint = [event.clientX - rect.left, event.clientY - rect.top];
    // Recompute calm rest layout if starting a drag while focused so drop targets & slots never misalign
    const calmBaseLaid =
      laid.focusedUnitId !== null || laid.focusedSpaceId !== null
        ? computeOrbitLayout({
            world,
            metrics,
            level,
            clusterId,
            clusterPage,
            layoutMode,
            places: scopePlaces,
            order: scopeOrder,
            focusedUnitId: null,
            focusedSpaceId: null,
            kept: keptRects,
          })
        : laid;

    grabRef.current = {
      scope,
      pointerId: event.pointerId,
      kind: opts.kind,
      unitId: opts.unitId,
      spaceId: opts.spaceId,
      fromClusterId: opts.fromClusterId,
      startClient: [event.clientX, event.clientY],
      startScreen: opts.itemScreen,
      grabOffset: [
        pointerInCanvas[0] - opts.itemScreen[0],
        pointerInCanvas[1] - opts.itemScreen[1],
      ],
      baseLaid: calmBaseLaid,
      active: false,
      latestDrop: null,
    };
  };

  const isClickSwallowed = (): boolean => swallowClicksRef.current;

  // Background click: calm/unfocus (or focus nearest space within 4u)
  const handleCanvasBackgroundClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (isClickSwallowed()) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("button, a, input, [data-orbit-headline], [data-orbit-picker]")) {
      return;
    }

    const canvasEl = canvasRef.current;
    if (canvasEl && !laid.solo) {
      const rect = canvasEl.getBoundingClientRect();
      const pt: OrbitScreenPoint = [event.clientX - rect.left, event.clientY - rect.top];
      const nearby = findNearestPlacedMember(laid.units, pt, 4 * metrics.u);
      if (nearby) {
        if (nearby.member.spaceId !== focusedSpaceId) {
          const p = world.spacesById.get(nearby.member.spaceId);
          onFocusChange(nearby.unit.id, nearby.member.spaceId, p?.openActions[0]?.id ?? null);
          return;
        }
      }
    }

    if (focusedUnitId !== null || focusedSpaceId !== null || selectedActionId !== null) {
      onFocusChange(null, null, null);
    }
    if (renamingClusterId !== null) {
      onStartRenameCluster(null);
    }
  };

  return { canvasRef, beginGrab, isClickSwallowed, handleCanvasBackgroundClick };
}
export type CanvasGestures = ReturnType<typeof useCanvasGestures>;
