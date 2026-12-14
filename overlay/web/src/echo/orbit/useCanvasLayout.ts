import type { ActionId, EnvironmentId, ThreadId } from "@echo/contracts";
import { useEffectEvent, useLayoutEffect } from "react";
import { useOrbitLayoutStore } from "../stores/useOrbitLayoutStore";
import { computeOrbitLayout } from "./orbitEngine";
import type {
  OrbitDragState,
  OrbitHeadlineLink,
  OrbitLaidResult,
  OrbitMetrics,
  OrbitSpaceNodeId,
  OrbitRect,
  OrbitWorldModel,
} from "./orbitTypes";

export interface OrbitCanvasProps {
  readonly world: OrbitWorldModel;
  readonly metrics: OrbitMetrics;
  readonly level: "root" | "cluster";
  readonly clusterId: string | null;
  readonly clusterPage: number;
  readonly onChangeClusterPage: (page: number) => void;
  readonly focusedUnitId: string | null;
  readonly focusedSpaceId: OrbitSpaceNodeId | null;
  readonly selectedActionId: ActionId | null;
  readonly renamingClusterId: string | null;
  readonly onFocusChange: (
    unitId: string | null,
    spaceId: OrbitSpaceNodeId | null,
    actionId?: ActionId | null,
  ) => void;
  readonly onOpenSpace: (spaceId: OrbitSpaceNodeId) => void;
  readonly onOpenAction: (actionId: ActionId) => void;
  readonly onOpenThread?: ((environmentId: EnvironmentId, threadId: ThreadId) => void) | undefined;
  readonly onOpenCluster: (clusterId: string) => void;
  readonly onStartRenameCluster: (clusterId: string | null) => void;
  readonly onSelectHeadlineLink: (link: OrbitHeadlineLink) => void;
  readonly onLaidChange?: ((laid: OrbitLaidResult) => void) | undefined;
  readonly keptRects?: ReadonlyArray<OrbitRect> | undefined;
}

export function useCanvasLayout(
  {
    level,
    clusterId,
    clusterPage,
    metrics,
    world,
    focusedUnitId,
    focusedSpaceId,
    keptRects,
    onLaidChange,
  }: OrbitCanvasProps,
  dragState: OrbitDragState | null,
) {
  const layoutMode = useOrbitLayoutStore((s) => s.layoutMode);
  const placesByScope = useOrbitLayoutStore((s) => s.placesByScope);
  const orderByScope = useOrbitLayoutStore((s) => s.orderByScope);

  const scope = level === "cluster" && clusterId ? `cluster:${clusterId}` : "root";
  const scopePlaces = placesByScope[scope] ?? {};
  const scopeOrder = orderByScope[scope] ?? [];

  // Pass heldUnitId/heldWorld into layout for all active carries (including spaces torn out of a cluster,
  // where excludedSpaceId splits the space into its own held unit so the rest of the galaxy stays calm).
  const effFocusedUnitId = dragState?.active ? null : focusedUnitId;
  const effFocusedSpaceId = dragState?.active ? null : focusedSpaceId;
  const excludedSpaceId: OrbitSpaceNodeId | null =
    dragState?.active && dragState.fromClusterId ? dragState.spaceId : null;
  const heldUnitId = dragState?.active
    ? dragState.kind === "space" && dragState.fromClusterId !== null
      ? dragState.spaceId
      : dragState.unitId
    : null;
  const heldWorld = dragState?.active ? dragState.world : null;

  const laid = computeOrbitLayout({
    world,
    metrics,
    level,
    clusterId,
    clusterPage,
    layoutMode,
    places: scopePlaces,
    order: scopeOrder,
    focusedUnitId: effFocusedUnitId,
    focusedSpaceId: effFocusedSpaceId,
    heldUnitId,
    heldWorld,
    excludedSpaceId,
    kept: keptRects,
  });

  // Notify parent whenever layout updates (for Arrow spatial navigation in OrbitView)
  const notifyLaidChange = useEffectEvent((nextLaid: OrbitLaidResult) => {
    onLaidChange?.(nextLaid);
  });
  useLayoutEffect(() => {
    notifyLaidChange(laid);
  }, [laid]);

  return { scope, scopePlaces, scopeOrder, layoutMode, laid };
}
export type CanvasLayout = ReturnType<typeof useCanvasLayout>;
