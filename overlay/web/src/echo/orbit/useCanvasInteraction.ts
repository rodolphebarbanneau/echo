import type { ActionId } from "@echo/contracts";
import { useEffect, useRef, useState, type RefObject } from "react";
import type { OrbitDragState, OrbitSpaceNodeId, OrbitRect, OrbitScreenPoint } from "./orbitTypes";

interface PickerRequest {
  readonly title: string;
  readonly anchor: OrbitScreenPoint;
  readonly anchorRect: OrbitRect;
  readonly spaceIds: ReadonlyArray<OrbitSpaceNodeId>;
  readonly clusterId: string | null;
  readonly clusterName: string | null;
}

interface CanvasInteractionState {
  readonly scopeKey: string;
  readonly dragState: OrbitDragState | null;
  readonly picker: PickerRequest | null;
  readonly hoveredUnitId: string | null;
  readonly hoveredHeadUnitId: string | null;
  readonly hoveredSpaceId: OrbitSpaceNodeId | null;
  readonly hoveredActionId: ActionId | null;
  readonly hoveredOverflowSpaceId: OrbitSpaceNodeId | null;
  readonly hoveredDotKey: string | null;
}

function createEmptyInteractionState(scopeKey: string): CanvasInteractionState {
  return {
    scopeKey,
    dragState: null,
    picker: null,
    hoveredUnitId: null,
    hoveredHeadUnitId: null,
    hoveredSpaceId: null,
    hoveredActionId: null,
    hoveredOverflowSpaceId: null,
    hoveredDotKey: null,
  };
}

type HoverTimer = { id: number; scopeKey: string };

function cancelHoverTimer(timer: RefObject<HoverTimer | null>) {
  if (timer.current !== null) window.clearTimeout(timer.current.id);
  timer.current = null;
}

// An old view's passive cleanup must not cancel a new view's leave timer.
function useHoverLeaveTimer(scopeKey: string) {
  const timer = useRef<HoverTimer | null>(null);
  useEffect(
    () => () => {
      if (timer.current?.scopeKey === scopeKey) cancelHoverTimer(timer);
    },
    [scopeKey],
  );
  const schedule = (leave: () => void) => {
    cancelHoverTimer(timer);
    const id = window.setTimeout(() => {
      timer.current = null;
      leave();
    }, 110);
    timer.current = { id, scopeKey };
  };
  return { cancel: () => cancelHoverTimer(timer), schedule };
}

export function useCanvasInteraction(viewScopeKey: string) {
  const actionLeave = useHoverLeaveTimer(viewScopeKey);
  const overflowLeave = useHoverLeaveTimer(viewScopeKey);

  const [interactionState, setInteractionState] = useState<CanvasInteractionState>(() =>
    createEmptyInteractionState(viewScopeKey),
  );
  const activeInteraction =
    interactionState.scopeKey === viewScopeKey
      ? interactionState
      : createEmptyInteractionState(viewScopeKey);

  // Commit the reset so returning to an earlier scope cannot resurrect its picker or drag.
  if (interactionState.scopeKey !== viewScopeKey) setInteractionState(activeInteraction);
  const updateInteraction = (
    updater: (prev: CanvasInteractionState) => Partial<Omit<CanvasInteractionState, "scopeKey">>,
  ) => {
    setInteractionState((prev) => {
      const base =
        prev.scopeKey === viewScopeKey ? prev : createEmptyInteractionState(viewScopeKey);
      return { ...base, ...updater(base) };
    });
  };

  const setDragState = (value: OrbitDragState | null) =>
    updateInteraction(() => ({ dragState: value }));
  const setPicker = (value: PickerRequest | null) => updateInteraction(() => ({ picker: value }));
  const setHoveredUnitId = (value: string | null | ((prev: string | null) => string | null)) =>
    updateInteraction((prev) => ({
      hoveredUnitId: typeof value === "function" ? value(prev.hoveredUnitId) : value,
    }));
  const setHoveredHeadUnitId = (value: string | null | ((prev: string | null) => string | null)) =>
    updateInteraction((prev) => ({
      hoveredHeadUnitId: typeof value === "function" ? value(prev.hoveredHeadUnitId) : value,
    }));
  const setHoveredSpaceId = (
    value: OrbitSpaceNodeId | null | ((prev: OrbitSpaceNodeId | null) => OrbitSpaceNodeId | null),
  ) =>
    updateInteraction((prev) => ({
      hoveredSpaceId: typeof value === "function" ? value(prev.hoveredSpaceId) : value,
    }));
  const setHoveredActionId = (
    value: ActionId | null | ((prev: ActionId | null) => ActionId | null),
  ) =>
    updateInteraction((prev) => ({
      hoveredActionId: typeof value === "function" ? value(prev.hoveredActionId) : value,
    }));
  const setHoveredOverflowSpaceId = (
    value: OrbitSpaceNodeId | null | ((prev: OrbitSpaceNodeId | null) => OrbitSpaceNodeId | null),
  ) =>
    updateInteraction((prev) => ({
      hoveredOverflowSpaceId:
        typeof value === "function" ? value(prev.hoveredOverflowSpaceId) : value,
    }));
  const setHoveredDotKey = (value: string | null | ((prev: string | null) => string | null)) =>
    updateInteraction((prev) => ({
      hoveredDotKey: typeof value === "function" ? value(prev.hoveredDotKey) : value,
    }));

  const clearAllHoverStates = () => {
    actionLeave.cancel();
    overflowLeave.cancel();
    updateInteraction(() => ({
      hoveredUnitId: null,
      hoveredHeadUnitId: null,
      hoveredSpaceId: null,
      hoveredActionId: null,
      hoveredOverflowSpaceId: null,
      hoveredDotKey: null,
    }));
  };

  const enterActionHover = (actionId: ActionId) => {
    actionLeave.cancel();
    setHoveredActionId(actionId);
  };

  const leaveActionHover = (actionId: ActionId) => {
    actionLeave.schedule(() => setHoveredActionId((prev) => (prev === actionId ? null : prev)));
  };

  const enterOverflowHover = (spaceId: OrbitSpaceNodeId) => {
    overflowLeave.cancel();
    setHoveredOverflowSpaceId(spaceId);
  };

  const leaveOverflowHover = (spaceId: OrbitSpaceNodeId) => {
    overflowLeave.schedule(() =>
      setHoveredOverflowSpaceId((prev) => (prev === spaceId ? null : prev)),
    );
  };

  // Open picker anchored at a DOM trigger rect
  const openPickerAt = (
    rect: OrbitRect,
    title: string,
    spaceIds: ReadonlyArray<OrbitSpaceNodeId>,
    opts?: {
      readonly anchor?: OrbitScreenPoint | undefined;
      readonly clusterId?: string | null | undefined;
      readonly clusterName?: string | null | undefined;
    },
  ) => {
    setPicker({
      title,
      anchor: opts?.anchor ?? [rect.right, rect.top],
      anchorRect: {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
      },
      spaceIds,
      clusterId: opts?.clusterId ?? null,
      clusterName: opts?.clusterName ?? null,
    });
  };

  return {
    ...activeInteraction,
    setPicker,
    setDragState,
    setHoveredUnitId,
    setHoveredSpaceId,
    setHoveredHeadUnitId,
    setHoveredDotKey,
    clearAllHoverStates,
    enterActionHover,
    leaveActionHover,
    enterOverflowHover,
    leaveOverflowHover,
    openPickerAt,
  };
}
export type CanvasInteraction = ReturnType<typeof useCanvasInteraction>;
