import type {
  ActionId,
  ActionKind,
  EchoProjectId,
  EnvironmentId,
  ThreadId,
} from "@echo/contracts";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronUpIcon,
  HelpCircleIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  ShieldAlertIcon,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useOrbitLayoutStore } from "../stores/orbitLayoutStore";
import { cn, toastManager } from "../t3";
import { OrbitClusterPicker } from "./OrbitClusterPicker";
import { actionKindToTone } from "./orbitColors";
import {
  CLUSTER_PAGE_SIZE,
  OB_BACK,
  OB_LEAST,
  OB_NAME,
  OB_REACH,
  OB_RING,
  OB_TILT,
  SPRING,
  buildClusterArcSegments,
  buildRingSegmentArcs,
  computeActionFanPlacements,
  computeHomeGoalRings,
  computeOrbitLayout,
  computeProjectDiscSize,
  evaluateCarryDrop,
  findNearestPlacedMember,
  obAt,
  obPx,
  stepSpring,
} from "./orbitEngine";
import { buildClusterHeadline } from "./orbitSelectors";
import {
  ORBIT_IDLE_UNIT_ID,
  ORBIT_LOOSE_PROJECT_ID,
  type OrbitActionModel,
  type OrbitActionTone,
  type OrbitCluster,
  type OrbitDragState,
  type OrbitFrame,
  type OrbitHeadlineLink,
  type OrbitLaidResult,
  type OrbitLayoutMode,
  type OrbitMetrics,
  type OrbitPlace,
  type OrbitPlacedMember,
  type OrbitPlacedUnit,
  type OrbitProjectModel,
  type OrbitProjectNodeId,
  type OrbitRect,
  type OrbitScreenPoint,
  type OrbitThreadModel,
  type OrbitWorldModel,
  type OrbitWorldPoint,
} from "./orbitTypes";

export interface OrbitCanvasProps {
  readonly world: OrbitWorldModel;
  readonly metrics: OrbitMetrics;
  readonly level: "home" | "cluster";
  readonly clusterId: string | null;
  readonly clusterPage: number;
  readonly onChangeClusterPage: (page: number) => void;
  readonly focusedUnitId: string | null;
  readonly focusedProjectId: OrbitProjectNodeId | null;
  readonly selectedActionId: ActionId | null;
  readonly renamingClusterId: string | null;
  readonly onFocusChange: (
    unitId: string | null,
    projectId: OrbitProjectNodeId | null,
    actionId?: ActionId | null,
  ) => void;
  readonly onOpenProject: (projectId: OrbitProjectNodeId) => void;
  readonly onOpenAction: (actionId: ActionId) => void;
  readonly onOpenThread?: ((environmentId: EnvironmentId, threadId: ThreadId) => void) | undefined;
  readonly onOpenCluster: (clusterId: string) => void;
  readonly onBackFromCluster: () => void;
  readonly onStartRenameCluster: (clusterId: string | null) => void;
  readonly onSelectHeadlineLink: (link: OrbitHeadlineLink) => void;
  readonly onLaidChange?: ((laid: OrbitLaidResult) => void) | undefined;
  readonly keptRects?: ReadonlyArray<OrbitRect> | undefined;
}

interface PickerRequest {
  readonly title: string;
  readonly anchor: OrbitScreenPoint;
  readonly anchorRect: OrbitRect;
  readonly projectIds: ReadonlyArray<OrbitProjectNodeId>;
  readonly clusterId: string | null;
  readonly clusterName: string | null;
}

interface LaidCacheEntry {
  readonly world: OrbitWorldModel;
  readonly w: number;
  readonly h: number;
  readonly turn: boolean;
  readonly small: boolean;
  readonly u: number;
  readonly k: number;
  readonly level: "home" | "cluster";
  readonly clusterId: string | null;
  readonly clusterPage: number;
  readonly layoutMode: OrbitLayoutMode;
  readonly scopePlaces: Readonly<Record<string, OrbitPlace>>;
  readonly scopeOrder: ReadonlyArray<string>;
  readonly effFocusedUnitId: string | null;
  readonly effFocusedProjectId: OrbitProjectNodeId | null;
  readonly heldUnitId: string | null;
  readonly heldWorldX: number | null;
  readonly heldWorldY: number | null;
  readonly excludedProjectId: OrbitProjectNodeId | null;
  readonly keptKey: string;
  readonly laid: OrbitLaidResult;
}

const SPRING_EPS = 0.02;

interface GrabSession {
  readonly pointerId: number;
  readonly kind: "project" | "cluster";
  readonly unitId: string;
  readonly projectId: OrbitProjectNodeId | null;
  readonly fromClusterId: string | null;
  readonly startClient: OrbitScreenPoint;
  readonly startScreen: OrbitScreenPoint;
  readonly grabOffset: OrbitScreenPoint;
  readonly baseLaid: OrbitLaidResult;
  active: boolean;
}

interface SpringPointState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  s: number;
  vs: number;
}

interface SpringFrameState {
  cx: number;
  cy: number;
  z: number;
  vcx: number;
  vcy: number;
  vz: number;
}

interface OrbitDotEntry {
  readonly key: string;
  readonly unitId: string;
  readonly projectId: OrbitProjectNodeId;
  readonly thread: OrbitThreadModel;
  readonly centerX: number;
  readonly centerY: number;
  readonly orbitRadius: number;
  readonly dotRadius: number;
  readonly speed: number;
  readonly phase: number;
  readonly dim: number;
}

function ActionKindGlyph({
  kind,
  className,
}: {
  readonly kind: ActionKind;
  readonly className?: string;
}) {
  switch (kind) {
    case "approval":
      return <ShieldAlertIcon className={className} />;
    case "input":
      return <HelpCircleIcon className={className} />;
    case "review":
      return <CheckCircle2Icon className={className} />;
    case "failed":
      return <AlertTriangleIcon className={className} />;
  }
}

function shortActionLabel(ask: string, maxLen = 22): string {
  const trimmed = ask.trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen - 1).trimEnd()}…`;
}

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

function computeOverflowFanScreen(
  project: OrbitProjectModel,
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
  const rings = computeHomeGoalRings(project, discSize, metrics, memberScale);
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
  if (dragState.orderInsertIndex === null || dragState.unitId === ORBIT_IDLE_UNIT_ID) {
    return null;
  }
  const others = laid.units.filter(
    (u) => u.kind !== "idle" && !(u.id === dragState.unitId && dragState.fromClusterId === null),
  );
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
  if ((prev.anchorWorld.x < 0) === (next.anchorWorld.x < 0)) {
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

function ClusterInlineRenameInput({
  initialName,
  onCommit,
  onCancel,
}: {
  readonly initialName: string;
  readonly onCommit: (name: string) => void;
  readonly onCancel: () => void;
}) {
  const [value, setValue] = useState(initialName);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const committedRef = useRef(false);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, []);

  const commit = () => {
    if (committedRef.current) return;
    committedRef.current = true;
    const trimmed = value.trim();
    onCommit(trimmed || initialName || "Cluster");
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        commit();
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <input
        ref={inputRef}
        id="obName"
        type="text"
        className="ob-head-input"
        value={value}
        maxLength={24}
        autoComplete="off"
        spellCheck={false}
        placeholder="Name"
        aria-label="Name of the cluster"
        onChange={(event) => setValue(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Escape") {
            event.preventDefault();
            committedRef.current = true;
            onCancel();
          }
        }}
      />
    </form>
  );
}

/**
 * Interactive Orbit Galaxy Canvas for Home (`level === "home"`) and Cluster Zoom (`level === "cluster"`).
 * Renders ridden-only dashed orbit rings, solid cluster arcs, goal dials, orbiting working thread dots,
 * critically-damped spring transitions, action fans/piles/pills, idle beads, pointer carry/clustering,
 * inline cluster rename, cluster pagination, headline quick-links, and overflow picker.
 */
export function OrbitCanvas({
  world,
  metrics,
  level,
  clusterId,
  clusterPage,
  onChangeClusterPage,
  focusedUnitId,
  focusedProjectId,
  selectedActionId,
  renamingClusterId,
  onFocusChange,
  onOpenProject,
  onOpenAction,
  onOpenThread,
  onOpenCluster,
  onBackFromCluster,
  onStartRenameCluster,
  onSelectHeadlineLink,
  onLaidChange,
  keptRects,
}: OrbitCanvasProps) {
  const layoutMode = useOrbitLayoutStore((s) => s.layoutMode);
  const placesByScope = useOrbitLayoutStore((s) => s.placesByScope);
  const orderByScope = useOrbitLayoutStore((s) => s.orderByScope);
  const setLayoutMode = useOrbitLayoutStore((s) => s.setLayoutMode);
  const setPlace = useOrbitLayoutStore((s) => s.setPlace);
  const snapshotPlaces = useOrbitLayoutStore((s) => s.snapshotPlaces);
  const setOrder = useOrbitLayoutStore((s) => s.setOrder);
  const createCluster = useOrbitLayoutStore((s) => s.createCluster);
  const addProjectToCluster = useOrbitLayoutStore((s) => s.addProjectToCluster);
  const removeProjectFromCluster = useOrbitLayoutStore((s) => s.removeProjectFromCluster);
  const renameCluster = useOrbitLayoutStore((s) => s.renameCluster);
  const moveCluster = useOrbitLayoutStore((s) => s.moveCluster);

  const canvasRef = useRef<HTMLDivElement | null>(null);
  const grabRef = useRef<GrabSession | null>(null);
  const swallowUntilRef = useRef<number>(0);
  const laidCacheRef = useRef<LaidCacheEntry | null>(null);
  const actionLeaveTimerRef = useRef<number | null>(null);
  const overflowLeaveTimerRef = useRef<number | null>(null);

  const [dragState, setDragState] = useState<OrbitDragState | null>(null);
  const dragStateRef = useRef<OrbitDragState | null>(null);
  dragStateRef.current = dragState;

  const [hoveredUnitId, setHoveredUnitId] = useState<string | null>(null);
  const [hoveredHeadUnitId, setHoveredHeadUnitId] = useState<string | null>(null);
  const [hoveredProjectId, setHoveredProjectId] = useState<OrbitProjectNodeId | null>(null);
  const [hoveredActionId, setHoveredActionId] = useState<ActionId | null>(null);
  const [hoveredOverflowProjectId, setHoveredOverflowProjectId] =
    useState<OrbitProjectNodeId | null>(null);
  const [hoveredIdleId, setHoveredIdleId] = useState<OrbitProjectNodeId | null>(null);
  const [hoveredDotKey, setHoveredDotKey] = useState<string | null>(null);
  const [picker, setPicker] = useState<PickerRequest | null>(null);
  const [reducedMotion, setReducedMotion] = useState<boolean>(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : false,
  );

  // Spring animation state & pure-DOM orbiting dot refs (auto-sleeping rAF)
  const memberSpringsRef = useRef<Map<string, SpringPointState>>(new Map());
  const frameSpringRef = useRef<SpringFrameState | null>(null);
  const prevViewportRef = useRef<{
    readonly w: number;
    readonly h: number;
    readonly turn: boolean;
  } | null>(null);
  const dotElRefs = useRef<Map<string, SVGCircleElement>>(new Map());
  const dotHitRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const dotEntriesRef = useRef<ReadonlyArray<OrbitDotEntry>>([]);
  const orbitElapsedRef = useRef<number>(0);
  const [, setSpringTick] = useState<number>(0);

  const cancelHoverTimers = () => {
    if (actionLeaveTimerRef.current !== null) {
      window.clearTimeout(actionLeaveTimerRef.current);
      actionLeaveTimerRef.current = null;
    }
    if (overflowLeaveTimerRef.current !== null) {
      window.clearTimeout(overflowLeaveTimerRef.current);
      overflowLeaveTimerRef.current = null;
    }
  };

  const clearAllHoverStates = () => {
    cancelHoverTimers();
    setHoveredUnitId(null);
    setHoveredHeadUnitId(null);
    setHoveredProjectId(null);
    setHoveredActionId(null);
    setHoveredOverflowProjectId(null);
    setHoveredIdleId(null);
    setHoveredDotKey(null);
  };

  const enterActionHover = (actionId: ActionId) => {
    if (actionLeaveTimerRef.current !== null) {
      window.clearTimeout(actionLeaveTimerRef.current);
      actionLeaveTimerRef.current = null;
    }
    setHoveredActionId(actionId);
  };

  const leaveActionHover = (actionId: ActionId) => {
    if (actionLeaveTimerRef.current !== null) {
      window.clearTimeout(actionLeaveTimerRef.current);
    }
    actionLeaveTimerRef.current = window.setTimeout(() => {
      actionLeaveTimerRef.current = null;
      setHoveredActionId((prev) => (prev === actionId ? null : prev));
    }, 110);
  };

  const enterOverflowHover = (projectId: OrbitProjectNodeId) => {
    if (overflowLeaveTimerRef.current !== null) {
      window.clearTimeout(overflowLeaveTimerRef.current);
      overflowLeaveTimerRef.current = null;
    }
    setHoveredOverflowProjectId(projectId);
  };

  const leaveOverflowHover = (projectId: OrbitProjectNodeId) => {
    if (overflowLeaveTimerRef.current !== null) {
      window.clearTimeout(overflowLeaveTimerRef.current);
    }
    overflowLeaveTimerRef.current = window.setTimeout(() => {
      overflowLeaveTimerRef.current = null;
      setHoveredOverflowProjectId((prev) => (prev === projectId ? null : prev));
    }, 110);
  };

  useEffect(() => {
    return () => {
      cancelHoverTimers();
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setReducedMotion(mq.matches);
    setReducedMotion(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  // Close picker & transient drag/hover states on level or cluster switch
  useEffect(() => {
    setPicker(null);
    setDragState(null);
    grabRef.current = null;
    clearAllHoverStates();
  }, [level, clusterId]);

  const scope = level === "cluster" && clusterId ? `cluster:${clusterId}` : "home";
  const scopePlaces = placesByScope[scope] ?? {};
  const scopeOrder = orderByScope[scope] ?? [];

  // Pass heldUnitId/heldWorld into layout for all active carries (including projects torn out of a cluster,
  // where excludedProjectId splits the project into its own held unit so the rest of the galaxy stays calm).
  const effFocusedUnitId = dragState?.active ? null : focusedUnitId;
  const effFocusedProjectId = dragState?.active ? null : focusedProjectId;
  const excludedProjectId: OrbitProjectNodeId | null =
    dragState?.active && dragState.fromClusterId ? dragState.projectId : null;
  const heldUnitId = dragState?.active
    ? dragState.kind === "project" && dragState.fromClusterId !== null
      ? dragState.projectId
      : dragState.unitId
    : null;
  const heldWorld = dragState?.active ? dragState.world : null;
  const keptKey = keptRects
    ? keptRects
        .map(
          (r) =>
            `${r.left.toFixed(1)},${r.top.toFixed(1)},${r.right.toFixed(1)},${r.bottom.toFixed(1)}`,
        )
        .join("|")
    : "";

  const cachedLaid = laidCacheRef.current;
  let laid: OrbitLaidResult;
  if (
    cachedLaid &&
    cachedLaid.world === world &&
    cachedLaid.w === metrics.W &&
    cachedLaid.h === metrics.H &&
    cachedLaid.turn === metrics.turn &&
    cachedLaid.small === metrics.small &&
    cachedLaid.u === metrics.u &&
    cachedLaid.k === metrics.k &&
    cachedLaid.level === level &&
    cachedLaid.clusterId === clusterId &&
    cachedLaid.clusterPage === clusterPage &&
    cachedLaid.layoutMode === layoutMode &&
    cachedLaid.scopePlaces === scopePlaces &&
    cachedLaid.scopeOrder === scopeOrder &&
    cachedLaid.effFocusedUnitId === effFocusedUnitId &&
    cachedLaid.effFocusedProjectId === effFocusedProjectId &&
    cachedLaid.heldUnitId === heldUnitId &&
    cachedLaid.heldWorldX === (heldWorld?.x ?? null) &&
    cachedLaid.heldWorldY === (heldWorld?.y ?? null) &&
    cachedLaid.excludedProjectId === excludedProjectId &&
    cachedLaid.keptKey === keptKey
  ) {
    laid = cachedLaid.laid;
  } else {
    laid = computeOrbitLayout({
      world,
      metrics,
      level,
      clusterId,
      clusterPage,
      layoutMode,
      places: scopePlaces,
      order: scopeOrder,
      focusedUnitId: effFocusedUnitId,
      focusedProjectId: effFocusedProjectId,
      heldUnitId,
      heldWorld,
      excludedProjectId,
      kept: keptRects,
    });
    laidCacheRef.current = {
      world,
      w: metrics.W,
      h: metrics.H,
      turn: metrics.turn,
      small: metrics.small,
      u: metrics.u,
      k: metrics.k,
      level,
      clusterId,
      clusterPage,
      layoutMode,
      scopePlaces,
      scopeOrder,
      effFocusedUnitId,
      effFocusedProjectId,
      heldUnitId,
      heldWorldX: heldWorld?.x ?? null,
      heldWorldY: heldWorld?.y ?? null,
      excludedProjectId,
      keptKey,
      laid,
    };
  }

  // Notify parent whenever layout updates (for Arrow spatial navigation in OrbitView)
  const onLaidChangeRef = useRef(onLaidChange);
  onLaidChangeRef.current = onLaidChange;
  useLayoutEffect(() => {
    onLaidChangeRef.current?.(laid);
  }, [laid]);

  const isViewportResize =
    prevViewportRef.current !== null &&
    (Math.abs(prevViewportRef.current.w - metrics.W) >= 1 ||
      Math.abs(prevViewportRef.current.h - metrics.H) >= 1 ||
      prevViewportRef.current.turn !== metrics.turn);
  prevViewportRef.current = { w: metrics.W, h: metrics.H, turn: metrics.turn };

  // Initialize / snap camera frame spring first so activeFrame is available for fan geometry
  if (!frameSpringRef.current || reducedMotion || dragState?.active || isViewportResize) {
    frameSpringRef.current = {
      cx: laid.frame.c[0],
      cy: laid.frame.c[1],
      z: laid.frame.z,
      vcx: 0,
      vcy: 0,
      vz: 0,
    };
  }
  const activeFrame: OrbitFrame = frameSpringRef.current
    ? { c: [frameSpringRef.current.cx, frameSpringRef.current.cy], z: frameSpringRef.current.z }
    : laid.frame;

  const u = metrics.u;
  const baseDiscSize = 4.6 * u;

  // Check if a project being torn out of a cluster was excluded from laid.units (render it smoothly under hand)
  const tornOutProjectId: OrbitProjectNodeId | null =
    dragState?.active &&
    dragState.kind === "project" &&
    dragState.fromClusterId !== null &&
    dragState.projectId !== null &&
    !laid.units.some((unit) =>
      unit.visibleMembers.some((m) => m.projectId === dragState.projectId),
    )
      ? dragState.projectId
      : null;

  const floatingCarriedMember: OrbitPlacedMember | null = (() => {
    if (!tornOutProjectId || !dragState?.active) return null;
    const carryPx = obPx(dragState.world, activeFrame, metrics);
    const scale = laid.lod > 1 ? OB_LEAST : 1;
    return {
      projectId: tornOutProjectId,
      angle: Math.atan2(carryPx[1] - activeFrame.c[1], carryPx[0] - activeFrame.c[0]),
      world: dragState.world,
      screen: carryPx,
      size: computeProjectDiscSize(metrics, 1, scale),
      dim: 1,
      scale,
    };
  })();

  // Build target maps for spring interpolation (members, heads, +N buttons, action marks, overflow marks)
  const targetMembers = new Map<
    string,
    { readonly x: number; readonly y: number; readonly s: number; readonly immediate: boolean }
  >();
  const memberSprings = memberSpringsRef.current;

  for (const unit of laid.units) {
    const isDraggedUnit =
      dragState?.active === true &&
      dragState.kind === "cluster" &&
      dragState.unitId === unit.id;

    if (unit.headScreen) {
      targetMembers.set(`head:${unit.id}`, {
        x: unit.headScreen[0],
        y: unit.headScreen[1],
        s: 1,
        immediate: isDraggedUnit || reducedMotion,
      });
    }

    if (unit.plusScreen && unit.overflowCount > 0) {
      const plusSize =
        unit.kind === "idle" ? 2.7 * u : 3.6 * u * (unit.dim < 1 ? OB_BACK : 1);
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
        ((dragState.kind === "project" && dragState.projectId === member.projectId) ||
          isDraggedUnit);

      let tx = member.screen[0];
      let ty = member.screen[1];
      if (
        dragState?.active &&
        dragState.kind === "project" &&
        dragState.projectId === member.projectId
      ) {
        const carryPx = obPx(dragState.world, activeFrame, metrics);
        tx = carryPx[0];
        ty = carryPx[1];
      }

      targetMembers.set(member.projectId, {
        x: tx,
        y: ty,
        s: member.size,
        immediate: isDraggedMember || reducedMotion,
      });
    }
  }

  if (floatingCarriedMember) {
    targetMembers.set(floatingCarriedMember.projectId, {
      x: floatingCarriedMember.screen[0],
      y: floatingCarriedMember.screen[1],
      s: floatingCarriedMember.size,
      immediate: true,
    });
  }

  // Pass 1: initialize/snap disc, head, and +N springs so animated disc sizes are ready for action fans
  for (const [id, tgt] of targetMembers) {
    const existing = memberSprings.get(id);
    if (!existing || tgt.immediate || isViewportResize) {
      memberSprings.set(id, { x: tgt.x, y: tgt.y, vx: 0, vy: 0, s: tgt.s, vs: 0 });
    }
  }

  const getAnimatedMember = (member: OrbitPlacedMember): {
    readonly x: number;
    readonly y: number;
    readonly size: number;
  } => {
    const s = memberSprings.get(member.projectId);
    if (s) {
      return { x: s.x, y: s.y, size: s.s };
    }
    return { x: member.screen[0], y: member.screen[1], size: member.size };
  };

  const getAnimatedHead = (unit: OrbitPlacedUnit): OrbitScreenPoint | null => {
    if (!unit.headScreen) return null;
    const s = memberSprings.get(`head:${unit.id}`);
    return s ? [s.x, s.y] : unit.headScreen;
  };

  const getAnimatedPlus = (
    unit: OrbitPlacedUnit,
  ): { readonly screen: OrbitScreenPoint; readonly size: number } | null => {
    if (!unit.plusScreen || unit.overflowCount <= 0) return null;
    const s = memberSprings.get(`plus:${unit.id}`);
    const fallbackSize =
      unit.kind === "idle" ? 2.7 * u : 3.6 * u * (unit.dim < 1 ? OB_BACK : 1);
    return s
      ? { screen: [s.x, s.y], size: s.s }
      : { screen: unit.plusScreen, size: fallbackSize };
  };

  // Compute action fans & overflow slots with continuous animated memberScale + canonical isLeft + activeFrame.c
  const memberFanMap = new Map<
    OrbitProjectNodeId,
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
    const project = world.projectsById.get(member.projectId);
    if (!project) return;
    const anim = getAnimatedMember(member);
    const memberScale = anim.size / baseDiscSize;
    const isLeft = member.world.x < 0;
    const fan = computeActionFanPlacements(
      project,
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
            project,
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
    memberFanMap.set(project.id, { fan, overflowSlot });

    for (const mark of fan.marks) {
      targetMembers.set(`act:${mark.action.id}`, {
        x: mark.offset[0],
        y: mark.offset[1],
        s: mark.size,
        immediate: immediate || reducedMotion,
      });
    }
    if (overflowSlot) {
      targetMembers.set(`ovf:${project.id}`, {
        x: overflowSlot.offset[0],
        y: overflowSlot.offset[1],
        s: overflowSlot.size,
        immediate: immediate || reducedMotion,
      });
    }
  };

  for (const unit of laid.units) {
    if (unit.kind === "idle") continue;
    const isDraggedUnit =
      dragState?.active === true &&
      dragState.kind === "cluster" &&
      dragState.unitId === unit.id;
    for (const member of unit.visibleMembers) {
      if (laid.solo && member.projectId !== laid.focusedProjectId) continue;
      const isFocusedMember = member.projectId === laid.focusedProjectId;
      const isDraggedMember =
        dragState?.active === true &&
        ((dragState.kind === "project" && dragState.projectId === member.projectId) ||
          isDraggedUnit);
      registerMemberActionTargets(member, isFocusedMember, isDraggedMember);
    }
  }
  if (floatingCarriedMember) {
    registerMemberActionTargets(floatingCarriedMember, false, true);
  }

  // Pass 2: initialize/snap action & overflow springs and prune stale spring entries
  for (const [id, tgt] of targetMembers) {
    const existing = memberSprings.get(id);
    if (!existing || tgt.immediate || isViewportResize) {
      memberSprings.set(id, { x: tgt.x, y: tgt.y, vx: 0, vy: 0, s: tgt.s, vs: 0 });
    }
  }
  for (const existingId of [...memberSprings.keys()]) {
    if (!targetMembers.has(existingId)) {
      memberSprings.delete(existingId);
    }
  }

  // Determine whether springs need stepping or working thread dots need orbiting
  const targetMembersRef = useRef(targetMembers);
  targetMembersRef.current = targetMembers;
  const targetFrameRef = useRef<OrbitFrame>(laid.frame);
  targetFrameRef.current = laid.frame;

  const hasWorkingDots =
    laid.units.some((unit) => {
      if (unit.kind === "idle") return false;
      return unit.visibleMembers.some((member) => {
        if (laid.solo && member.projectId !== laid.focusedProjectId) return false;
        const p = world.projectsById.get(member.projectId);
        return p !== undefined && p.workingCount > 0;
      });
    }) ||
    (floatingCarriedMember !== null &&
      (world.projectsById.get(floatingCarriedMember.projectId)?.workingCount ?? 0) > 0);

  const needsSpringStep = (() => {
    if (reducedMotion) return false;
    const f = frameSpringRef.current;
    if (
      f &&
      (Math.abs(f.cx - laid.frame.c[0]) > SPRING_EPS ||
        Math.abs(f.cy - laid.frame.c[1]) > SPRING_EPS ||
        Math.abs(f.z - laid.frame.z) > 0.002 ||
        Math.abs(f.vcx) > SPRING_EPS ||
        Math.abs(f.vcy) > SPRING_EPS ||
        Math.abs(f.vz) > 0.002)
    ) {
      return true;
    }
    for (const [id, tgt] of targetMembers) {
      const cur = memberSprings.get(id);
      if (!cur) continue;
      if (
        Math.abs(cur.x - tgt.x) > SPRING_EPS ||
        Math.abs(cur.y - tgt.y) > SPRING_EPS ||
        Math.abs(cur.s - tgt.s) > SPRING_EPS ||
        Math.abs(cur.vx) > SPRING_EPS ||
        Math.abs(cur.vy) > SPRING_EPS ||
        Math.abs(cur.vs) > SPRING_EPS
      ) {
        return true;
      }
    }
    return false;
  })();

  const shouldRunRaf = needsSpringStep || (hasWorkingDots && !reducedMotion);

  // Auto-sleeping rAF loop: steps springs and orbits working thread dots, stops completely at rest
  useEffect(() => {
    if (!shouldRunRaf) return;
    let rafId = 0;
    let lastTs = 0;
    let hadActiveSpring = needsSpringStep;

    const tick = (now: number) => {
      const dtMs = lastTs > 0 ? Math.min(64, Math.max(1, now - lastTs)) : 16;
      const dtSec = Math.min(0.034, dtMs / 1000);
      lastTs = now;

      let anySpringActive = false;

      // 1. Step camera frame spring
      const f = frameSpringRef.current;
      const tf = targetFrameRef.current;
      if (f) {
        const rx = stepSpring(f.cx, f.vcx, tf.c[0], dtSec, SPRING);
        const ry = stepSpring(f.cy, f.vcy, tf.c[1], dtSec, SPRING);
        const rz = stepSpring(f.z, f.vz, tf.z, dtSec, SPRING);
        f.cx = rx.value;
        f.vcx = rx.velocity;
        f.cy = ry.value;
        f.vcy = ry.velocity;
        f.z = rz.value;
        f.vz = rz.velocity;
        if (!rx.settled || !ry.settled || !rz.settled) {
          anySpringActive = true;
        }
      }

      // 2. Step member discs, cluster heads, +N buttons, action marks & overflow marks
      const targets = targetMembersRef.current;
      const springs = memberSpringsRef.current;
      for (const [id, tgt] of targets) {
        const s = springs.get(id);
        if (!s) continue;
        if (tgt.immediate) {
          s.x = tgt.x;
          s.y = tgt.y;
          s.s = tgt.s;
          s.vx = 0;
          s.vy = 0;
          s.vs = 0;
          continue;
        }
        const rx = stepSpring(s.x, s.vx, tgt.x, dtSec, SPRING);
        const ry = stepSpring(s.y, s.vy, tgt.y, dtSec, SPRING);
        const rs = stepSpring(s.s, s.vs, tgt.s, dtSec, SPRING);
        s.x = rx.value;
        s.vx = rx.velocity;
        s.y = ry.value;
        s.vy = ry.velocity;
        s.s = rs.value;
        s.vs = rs.velocity;
        if (!rx.settled || !ry.settled || !rs.settled) {
          anySpringActive = true;
        }
      }

      // 3. Advance orbiting working thread dots & hit wrappers via direct DOM updates (zero React re-renders)
      const dots = dotEntriesRef.current;
      if (dots.length > 0 && !reducedMotion) {
        orbitElapsedRef.current += dtMs * 0.33;
        const elapsed = orbitElapsedRef.current;
        for (const dot of dots) {
          const live = springs.get(dot.projectId);
          const cx = live ? live.x : dot.centerX;
          const cy = live ? live.y : dot.centerY;
          const angle = dot.phase + elapsed * dot.speed;
          const dx = cx + dot.orbitRadius * Math.cos(angle);
          const dy = cy + dot.orbitRadius * Math.sin(angle);
          const el = dotElRefs.current.get(dot.key);
          if (el) {
            el.setAttribute("cx", dx.toFixed(1));
            el.setAttribute("cy", dy.toFixed(1));
          }
          const hitEl = dotHitRefs.current.get(dot.key);
          if (hitEl) {
            hitEl.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`;
          }
        }
      }

      if (anySpringActive || hadActiveSpring) {
        hadActiveSpring = anySpringActive;
        setSpringTick((n) => (n + 1) % 100000);
      }

      if (anySpringActive || (dots.length > 0 && !reducedMotion)) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [shouldRunRaf, reducedMotion]);

  // Helper: snapshot all currently placed unplaced units before Free-mode mutations so untouched projects stay put
  const snapshotUnplacedUnits = (
    baseLaid: OrbitLaidResult,
    excludeIds: ReadonlySet<string>,
  ) => {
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

  // Global window pointer listeners while a grab session is active (prevents lost drags outside canvas)
  const latestMoveHandlerRef = useRef<(event: globalThis.PointerEvent) => void>(() => {});
  const latestEndHandlerRef = useRef<(event: globalThis.PointerEvent) => void>(() => {});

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
      if (focusedUnitId !== null || focusedProjectId !== null || selectedActionId !== null) {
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
      projectId: grab.projectId,
      fromClusterId: grab.fromClusterId,
      pointerScreen,
      startScreen: grab.startScreen,
      layoutMode,
      places: scopePlaces,
      kept: keptRects,
      level,
      clusterId,
      clusterPage,
      excludedProjectId: grab.fromClusterId ? grab.projectId : null,
    });

    // Inside cluster zoom view, disable creating/joining sub-clusters
    const nextDrag: OrbitDragState =
      level === "cluster" && evaluated.joinTarget !== null
        ? { ...evaluated, joinTarget: null }
        : evaluated;

    setDragState(nextDrag);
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

    swallowUntilRef.current = performance.now() + 400;
    const drag = dragStateRef.current;
    setDragState(null);

    if (cancelled || !drag) return;

    const k = metrics.k || 1;

    // 1. Project dropped onto another real project -> create a new cluster & start inline rename
    if (
      level === "home" &&
      drag.joinTarget?.kind === "project" &&
      drag.projectId &&
      drag.projectId !== ORBIT_LOOSE_PROJECT_ID
    ) {
      const targetProjectId = drag.joinTarget.projectId;
      const targetUnit = grab.baseLaid.units.find((u) =>
        u.visibleMembers.some((m) => m.projectId === targetProjectId),
      );
      const exclude = new Set<string>([targetProjectId, drag.projectId, drag.unitId]);
      if (targetUnit) exclude.add(targetUnit.id);
      snapshotUnplacedUnits(grab.baseLaid, exclude);

      const anchorWorld = targetUnit?.anchorWorld ?? drag.world;
      const orderedPair: ReadonlyArray<EchoProjectId> =
        drag.joinTarget.insertAfter === false
          ? [drag.projectId as EchoProjectId, targetProjectId]
          : [targetProjectId, drag.projectId as EchoProjectId];
      const created = createCluster(orderedPair, {
        at: { x: anchorWorld.x / k, y: anchorWorld.y / k },
        scope,
      });
      if (created) {
        onStartRenameCluster(created.id);
      }
      return;
    }

    // 2. Project dropped onto an existing cluster -> add to cluster (computed in landscape world y)
    if (
      level === "home" &&
      drag.joinTarget?.kind === "cluster" &&
      drag.projectId &&
      drag.projectId !== ORBIT_LOOSE_PROJECT_ID
    ) {
      const targetClusterId = drag.joinTarget.clusterId;
      snapshotUnplacedUnits(
        grab.baseLaid,
        new Set<string>([drag.unitId, drag.projectId, targetClusterId]),
      );

      const targetUnit = grab.baseLaid.units.find((u) => u.id === targetClusterId);
      const targetCluster = world.clusters.find((c) => c.id === targetClusterId);
      let insertIndex: number | undefined;
      if (targetUnit && targetUnit.visibleMembers.length > 0) {
        const hitPlus =
          targetUnit.plusScreen !== undefined &&
          Math.hypot(
            drag.joinTarget.slotScreen[0] - targetUnit.plusScreen[0],
            drag.joinTarget.slotScreen[1] - targetUnit.plusScreen[1],
          ) < 2;
        if (hitPlus) {
          insertIndex = undefined;
        } else {
          const slotWorld = obAt(drag.joinTarget.slotScreen, grab.baseLaid.frame, metrics);
          const otherVisible = targetUnit.visibleMembers.filter(
            (m) => m.projectId !== drag.projectId,
          );
          const visIdx = otherVisible.findIndex((m) => slotWorld.y < m.world.y);
          if (visIdx >= 0) {
            const beforeProjectId = otherVisible[visIdx]!.projectId;
            if (targetCluster) {
              const otherClusterProjects = targetCluster.projects.filter(
                (pid) => pid !== drag.projectId,
              );
              const clusterIdx = otherClusterProjects.indexOf(beforeProjectId as EchoProjectId);
              insertIndex = clusterIdx >= 0 ? clusterIdx : visIdx;
            } else {
              insertIndex = visIdx;
            }
          } else {
            insertIndex = targetCluster
              ? targetCluster.projects.filter((pid) => pid !== drag.projectId).length
              : otherVisible.length;
          }
        }
      }
      addProjectToCluster(targetClusterId, drag.projectId as EchoProjectId, insertIndex, scope);
      return;
    }

    // 3. Dropped in free space
    if (layoutMode === "needs") {
      toastManager.add({
        title: "This layout keeps what needs you nearest the centre.",
        description: "Switch to Free layout to drag and place projects by hand.",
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
      // Idle bead string is excluded from reordering
      if (drag.unitId === ORBIT_IDLE_UNIT_ID) {
        return;
      }

      const isTearingOut =
        drag.kind === "project" &&
        drag.fromClusterId !== null &&
        drag.projectId !== null &&
        drag.projectId !== ORBIT_LOOSE_PROJECT_ID;

      const sourceCluster =
        isTearingOut && drag.fromClusterId
          ? (world.clusters.find((c) => c.id === drag.fromClusterId) ?? null)
          : null;
      const remainingAfterTear =
        sourceCluster && drag.projectId
          ? sourceCluster.projects.filter((id) => id !== drag.projectId)
          : [];

      if (isTearingOut && drag.fromClusterId && drag.projectId) {
        removeProjectFromCluster(drag.fromClusterId, drag.projectId as EchoProjectId);
      }

      if (drag.orderInsertIndex !== null) {
        const draggedId =
          isTearingOut && drag.projectId ? drag.projectId : drag.unitId;
        const nonIdleIds: Array<string> = [];
        for (const u of grab.baseLaid.units) {
          if (u.kind === "idle") continue;
          if (isTearingOut && u.id === drag.fromClusterId) {
            // Keep still-living cluster ID in place, or replace dissolved 2-project cluster with its survivor
            if (remainingAfterTear.length >= 2) {
              nonIdleIds.push(u.id);
            } else if (remainingAfterTear.length === 1 && remainingAfterTear[0]) {
              nonIdleIds.push(remainingAfterTear[0]);
            }
            continue;
          }
          if (u.id === draggedId) continue;
          nonIdleIds.push(u.id);
        }
        const clampedIdx = Math.max(0, Math.min(nonIdleIds.length, drag.orderInsertIndex));
        nonIdleIds.splice(clampedIdx, 0, draggedId);
        setOrder(scope, nonIdleIds);
      }
      return;
    }

    // Free layout mode
    if (drag.willSnapBack) {
      // Smoothly springs back to origin without mutating persisted layout
      return;
    }

    const excludeSnapshot = new Set<string>([drag.unitId]);
    if (drag.projectId) excludeSnapshot.add(drag.projectId);
    snapshotUnplacedUnits(grab.baseLaid, excludeSnapshot);

    const commitWorld = drag.landWorld ?? drag.world;
    const unscaledWorld = { x: commitWorld.x / k, y: commitWorld.y / k };
    if (drag.kind === "cluster") {
      if (drag.unitId === ORBIT_IDLE_UNIT_ID) {
        setPlace(scope, ORBIT_IDLE_UNIT_ID, unscaledWorld);
      } else {
        moveCluster(drag.unitId, unscaledWorld, scope);
      }
      return;
    }

    if (
      drag.fromClusterId &&
      drag.projectId &&
      drag.projectId !== ORBIT_LOOSE_PROJECT_ID
    ) {
      removeProjectFromCluster(
        drag.fromClusterId,
        drag.projectId as EchoProjectId,
        scope,
        unscaledWorld,
      );
      return;
    }

    setPlace(scope, drag.unitId, unscaledWorld);
  };

  latestMoveHandlerRef.current = (event) => {
    handleCarryMove(event.clientX, event.clientY, event.pointerId);
  };
  latestEndHandlerRef.current = (event) => {
    handleCarryEnd(event.pointerId, event.type === "pointercancel");
  };

  useEffect(() => {
    const onMove = (event: globalThis.PointerEvent) => {
      if (grabRef.current) {
        latestMoveHandlerRef.current(event);
      }
    };
    const onUp = (event: globalThis.PointerEvent) => {
      if (grabRef.current) {
        latestEndHandlerRef.current(event);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, []);

  const beginGrab = (
    event: ReactPointerEvent<HTMLElement>,
    opts: {
      readonly kind: "project" | "cluster";
      readonly unitId: string;
      readonly projectId: OrbitProjectNodeId | null;
      readonly fromClusterId: string | null;
      readonly itemScreen: OrbitScreenPoint;
    },
  ) => {
    if (event.button !== 0) return;
    const canvasEl = canvasRef.current;
    if (!canvasEl) return;
    const rect = canvasEl.getBoundingClientRect();
    const pointerInCanvas: OrbitScreenPoint = [
      event.clientX - rect.left,
      event.clientY - rect.top,
    ];
    // Recompute calm rest layout if starting a drag while focused so drop targets & slots never misalign
    const calmBaseLaid =
      laid.focusedUnitId !== null || laid.focusedProjectId !== null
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
            focusedProjectId: null,
            kept: keptRects,
          })
        : laid;

    grabRef.current = {
      pointerId: event.pointerId,
      kind: opts.kind,
      unitId: opts.unitId,
      projectId: opts.projectId,
      fromClusterId: opts.fromClusterId,
      startClient: [event.clientX, event.clientY],
      startScreen: opts.itemScreen,
      grabOffset: [
        pointerInCanvas[0] - opts.itemScreen[0],
        pointerInCanvas[1] - opts.itemScreen[1],
      ],
      baseLaid: calmBaseLaid,
      active: false,
    };
  };

  const isClickSwallowed = (): boolean => performance.now() < swallowUntilRef.current;

  // Background click: calm/unfocus (or focus nearest project within 4u matching mockup OB_BESIDE)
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
      if (nearby && nearby.unit.kind !== "idle") {
        if (nearby.member.projectId !== focusedProjectId) {
          const p = world.projectsById.get(nearby.member.projectId);
          onFocusChange(
            nearby.unit.id,
            nearby.member.projectId,
            p?.openActions[0]?.id ?? null,
          );
          return;
        }
      }
    }

    if (focusedUnitId !== null || focusedProjectId !== null || selectedActionId !== null) {
      onFocusChange(null, null, null);
    }
    if (renamingClusterId !== null) {
      onStartRenameCluster(null);
    }
  };

  // Compute active cluster metadata when level === "cluster"
  const activeCluster: OrbitCluster | null =
    level === "cluster" && clusterId && clusterId !== ORBIT_IDLE_UNIT_ID
      ? (world.clusters.find((c) => c.id === clusterId) ?? null)
      : null;

  const clusterMembers: ReadonlyArray<OrbitProjectModel> =
    level === "cluster"
      ? clusterId === ORBIT_IDLE_UNIT_ID
        ? world.idleProjects
        : activeCluster
          ? activeCluster.projects
              .map((pid) => world.projectsById.get(pid))
              .filter((p): p is OrbitProjectModel => p !== undefined)
          : []
      : [];

  const totalClusterPages = Math.max(1, Math.ceil(clusterMembers.length / CLUSTER_PAGE_SIZE));
  const safeClusterPage = Math.max(0, Math.min(clusterPage, totalClusterPages - 1));
  const pageStart = safeClusterPage * CLUSTER_PAGE_SIZE;
  const pageEnd = Math.min(clusterMembers.length, pageStart + CLUSTER_PAGE_SIZE);

  // Headline & quick-links for Home vs Cluster view
  const headlineText =
    level === "cluster"
      ? activeCluster
        ? buildClusterHeadline(activeCluster, clusterMembers)
        : clusterId === ORBIT_IDLE_UNIT_ID
          ? `${clusterMembers.length} idle ${clusterMembers.length === 1 ? "project" : "projects"}.`
          : world.headline
      : world.headline;

  const headlineSub =
    level === "cluster"
      ? (() => {
          const working = clusterMembers.reduce((sum, p) => sum + p.workingCount, 0);
          return working > 0
            ? `${working} ${working === 1 ? "thread" : "threads"} working`
            : null;
        })()
      : world.headlineSub;

  const scopedOpenActions: ReadonlyArray<OrbitActionModel> =
    level === "cluster"
      ? (() => {
          const memberIdSet = new Set(clusterMembers.map((p) => p.id));
          return world.openActions.filter((a) => memberIdSet.has(a.projectNodeId));
        })()
      : world.openActions;

  const headlineLinks: ReadonlyArray<OrbitHeadlineLink> =
    level === "cluster"
      ? scopedOpenActions.slice(0, 3).map((a) => ({
          id: `hl:${a.id}`,
          actionId: a.id,
          projectNodeId: a.projectNodeId,
          projectName: world.projectsById.get(a.projectNodeId)?.name ?? "No project",
          label: shortActionLabel(a.ask, 28),
          tone: a.tone,
        }))
      : world.headlineLinks;

  const totalScopedOpenActions =
    level === "cluster" ? scopedOpenActions.length : world.totalOpenActions;
  const moreHeadlineActionCount = Math.max(0, totalScopedOpenActions - headlineLinks.length);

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
    !laid.focusedUnitId &&
    !laid.solo &&
    !dragState?.active &&
    hoveredHeadUnitId !== null;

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
    if (
      focusedUnit &&
      !laid.solo &&
      Math.abs(focusedUnit.orbitRadius - radius) < 0.06
    ) {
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
  const memberOuterRadiusMap = new Map<OrbitProjectNodeId, number>();

  const collectMemberRingsAndDots = (
    unitId: string,
    member: OrbitPlacedMember,
    isFocusedMember: boolean,
    includeWorkingDots: boolean,
  ) => {
    const project = world.projectsById.get(member.projectId);
    if (!project) return;

    const anim = getAnimatedMember(member);
    const ringScale = anim.size / baseDiscSize;
    const goalRings = computeHomeGoalRings(project, anim.size, metrics, ringScale);
    const memberDim = getMemberEffectiveDim(unitId, member, isFocusedMember);
    const isHovered = hoveredProjectId === project.id || hoveredHeadUnitId === unitId;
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
        key: `dial:${project.id}:${ring.goal.id}`,
        x: anim.x,
        y: anim.y,
        radius: ring.radius,
        width: ring.width,
        isMuted,
        arcs,
      });
    }
    memberOuterRadiusMap.set(project.id, outerRadius);

    if (includeWorkingDots) {
      const workingThreads = project.activeThreads
        .filter((t) => t.status === "working")
        .slice(0, 5);
      workingThreads.forEach((thread, idx) => {
        nextDotEntries.push({
          key: `dot:${project.id}:${thread.key}`,
          unitId,
          projectId: project.id,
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
    if (unit.kind === "idle") continue;
    for (const member of unit.visibleMembers) {
      if (laid.solo && member.projectId !== laid.focusedProjectId) continue;
      collectMemberRingsAndDots(
        unit.id,
        member,
        member.projectId === laid.focusedProjectId,
        true,
      );
    }
  }
  if (floatingCarriedMember) {
    collectMemberRingsAndDots(floatingCarriedMember.projectId, floatingCarriedMember, false, false);
  }
  dotEntriesRef.current = nextDotEntries;

  // Open picker anchored at a DOM trigger rect
  const openPickerAt = (
    rect: OrbitRect,
    title: string,
    projectIds: ReadonlyArray<OrbitProjectNodeId>,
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
      projectIds,
      clusterId: opts?.clusterId ?? null,
      clusterName: opts?.clusterName ?? null,
    });
  };

  const hoverDiscSize = computeProjectDiscSize(metrics, activeFrame.z, 1);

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
    dragState.orderInsertIndex !== null &&
    dragState.unitId !== ORBIT_IDLE_UNIT_ID
      ? computeOrderSlotPreviewScreen(laid, dragState, activeFrame, metrics)
      : null;

  // Shared active project node renderer (handles regular placed members and floating torn-out project)
  const renderActiveProjectNode = (
    unitId: string,
    isClusterUnit: boolean,
    unitClusterId: string | undefined,
    member: OrbitPlacedMember,
    forceDragging = false,
  ) => {
    if (!forceDragging && laid.solo && member.projectId !== laid.focusedProjectId) return null;
    const project = world.projectsById.get(member.projectId);
    if (!project) return null;

    const anim = getAnimatedMember(member);
    const isFocusedMember = !forceDragging && member.projectId === laid.focusedProjectId;
    const isDraggingMember =
      forceDragging ||
      (dragState?.active === true &&
        ((dragState.kind === "project" && dragState.projectId === project.id) ||
          (dragState.kind === "cluster" && dragState.unitId === unitId)));
    const memberDim = forceDragging ? 1 : getMemberEffectiveDim(unitId, member, isFocusedMember);
    const isDim = !isFocusedMember && memberDim < 0.99;

    const outerRadius = memberOuterRadiusMap.get(project.id) ?? anim.size / 2;
    const labelGap =
      outerRadius -
      anim.size / 2 +
      OB_NAME[isFocusedMember ? 0 : 1] * (metrics.turn ? 0.5 : 1) * u;
    const isLeft = member.world.x < 0;
    const labelSideClass = metrics.turn
      ? isLeft
        ? "side-t"
        : "side-b"
      : isLeft
        ? "side-l"
        : "side-r";

    const cachedFan = memberFanMap.get(project.id);
    const memberScale = anim.size / baseDiscSize;
    const fan =
      cachedFan?.fan ??
      computeActionFanPlacements(
        project,
        [anim.x, anim.y],
        anim.size,
        metrics,
        memberScale,
        isFocusedMember,
        laid.lod,
        isLeft,
        activeFrame.c,
      );
    const effectiveLod: 0 | 1 | 2 = isFocusedMember ? 0 : laid.lod;
    const overflowSlot =
      cachedFan !== undefined
        ? cachedFan.overflowSlot
        : fan.overflowCount > 0
          ? computeOverflowFanScreen(
              project,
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

    const overflowActions: ReadonlyArray<OrbitActionModel> =
      fan.overflowCount > 0 ? project.openActions.slice(fan.marks.length) : [];
    const selectedOverflowAction =
      isFocusedMember && selectedActionId !== null
        ? (overflowActions.find((a) => a.id === selectedActionId) ?? null)
        : null;
    const isOverflowSelected = selectedOverflowAction !== null;
    const hasSelectedMarkInFan =
      selectedActionId !== null && fan.marks.some((m) => m.action.id === selectedActionId);

    const sprungOvf = memberSprings.get(`ovf:${project.id}`);
    const ovfDx = sprungOvf ? sprungOvf.x : (overflowSlot?.offset[0] ?? 0);
    const ovfDy = sprungOvf ? sprungOvf.y : (overflowSlot?.offset[1] ?? 0);
    const ovfSize = sprungOvf ? sprungOvf.s : (overflowSlot?.size ?? 28);
    const isHoveredOverflow = hoveredOverflowProjectId === project.id && !dragState?.active;

    return (
      <div
        key={forceDragging ? `drag:${project.id}` : project.id}
        className={cn(
          "ob-node",
          isFocusedMember && "is-focused",
          isDraggingMember && "is-dragging",
          isDim && "is-dim",
          effectiveLod === 1 && "is-lod1",
          effectiveLod === 2 && "is-lod2",
        )}
        data-orbit-project-id={project.id}
        style={
          {
            transform: `translate3d(${anim.x.toFixed(1)}px, ${anim.y.toFixed(1)}px, 0)`,
            "--s": `${anim.size.toFixed(1)}px`,
            "--g": `${labelGap.toFixed(1)}px`,
            "--c": project.vividColor,
            "--ob-dim": memberDim.toFixed(2),
          } as CSSProperties
        }
        onMouseEnter={() => {
          if (dragState?.active) return;
          setHoveredUnitId(unitId);
          setHoveredProjectId(project.id);
        }}
        onMouseLeave={() => {
          setHoveredUnitId((prev) => (prev === unitId ? null : prev));
          setHoveredProjectId((prev) => (prev === project.id ? null : prev));
        }}
      >
        {/* Project Disc: clicking ALWAYS opens the project (never flees under cursor) */}
        <button
          type="button"
          className={cn("ob-disc", project.isLoose && "is-loose")}
          aria-label={`Open ${project.name}`}
          onPointerDown={(event) => {
            event.stopPropagation();
            beginGrab(event, {
              kind: "project",
              unitId: isClusterUnit ? unitId : project.id,
              projectId: project.id,
              fromClusterId: isClusterUnit ? (unitClusterId ?? null) : null,
              itemScreen: [anim.x, anim.y],
            });
          }}
          onClick={(event) => {
            event.stopPropagation();
            if (isClickSwallowed()) return;
            onOpenProject(project.id);
          }}
        >
          {project.isLoose ? (
            <MessageSquareIcon className="size-[44%]" aria-hidden="true" />
          ) : (
            <span>{project.initials}</span>
          )}
        </button>

        {/* Project Name & Status Label: 1st click focuses, 2nd click opens */}
        <div
          role="button"
          tabIndex={0}
          className={cn("ob-node-label", labelSideClass)}
          onClick={(event) => {
            event.stopPropagation();
            if (isClickSwallowed()) return;
            if (isFocusedMember) {
              onOpenProject(project.id);
            } else {
              onFocusChange(unitId, project.id, project.openActions[0]?.id ?? null);
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              event.stopPropagation();
              if (isFocusedMember) {
                onOpenProject(project.id);
              } else {
                onFocusChange(unitId, project.id, project.openActions[0]?.id ?? null);
              }
            }
          }}
        >
          <b>{project.name}</b>
          {effectiveLod === 0 ? (
            <small>
              {project.openActions.length > 0 ? (
                <span className="t-amber">
                  {project.openActions.length}{" "}
                  {project.openActions.length === 1 ? "waits" : "wait"}
                </span>
              ) : null}
              {project.openActions.length > 0 && project.workingCount > 0 ? <i>·</i> : null}
              {project.workingCount > 0 ? <span>{project.workingCount} working</span> : null}
              {project.openActions.length === 0 && project.workingCount === 0 ? (
                <span>{project.statusLine}</span>
              ) : null}
            </small>
          ) : null}
        </div>

        {/* Action Fan Marks + Persistent/Hover .ob-tt Pills (positioned via outer wrapper; zero hover teleport!) */}
        {fan.marks.map((mark, markIdx) => {
          const tone: OrbitActionTone = mark.action.tone ?? actionKindToTone(mark.action.kind);
          const isSelected = selectedActionId === mark.action.id;
          const isLead =
            isFocusedMember &&
            (isSelected || (!hasSelectedMarkInFan && !isOverflowSelected && markIdx === 0));
          const isSecondary = isFocusedMember && !isLead && !isSelected;
          const isHoveredMark = hoveredActionId === mark.action.id && !dragState?.active;
          const showPill = isFocusedMember || isHoveredMark;

          const sprungAct = memberSprings.get(`act:${mark.action.id}`);
          const actDx = sprungAct ? sprungAct.x : mark.offset[0];
          const actDy = sprungAct ? sprungAct.y : mark.offset[1];
          const actSize = sprungAct ? sprungAct.s : mark.size;

          const pillRelStyle: CSSProperties = metrics.turn
            ? {
                left: "0px",
                top:
                  fan.pillSide > 0
                    ? `${(actSize / 2 + u * 0.85).toFixed(1)}px`
                    : `${(-actSize / 2 - u * 0.85).toFixed(1)}px`,
                transform: fan.pillSide > 0 ? "translateX(-50%)" : "translate(-50%, -100%)",
              }
            : fan.pillSide > 0
              ? {
                  left: `${(actSize / 2 + u * 1.1).toFixed(1)}px`,
                  top: "0px",
                  transform: "translateY(-50%)",
                }
              : {
                  left: `${(-actSize / 2 - u * 1.1).toFixed(1)}px`,
                  top: "0px",
                  transform: "translate(-100%, -50%)",
                };

          return (
            <div
              key={mark.action.id}
              className={cn("ob-act-wrap", isHoveredMark && "is-hovered")}
              style={{
                transform: `translate3d(${actDx.toFixed(1)}px, ${actDy.toFixed(1)}px, 0)`,
              }}
            >
              <button
                type="button"
                className={cn(
                  "ob-act-mark",
                  `t-${tone}`,
                  isSelected && "is-selected",
                  isLead && "is-lead",
                  isSecondary && "is-secondary",
                )}
                data-orbit-action-mark={mark.action.id}
                aria-label={mark.action.ask}
                style={{ "--ms": `${actSize.toFixed(1)}px` } as CSSProperties}
                onMouseEnter={() => {
                  if (!dragState?.active) enterActionHover(mark.action.id);
                }}
                onMouseLeave={() => leaveActionHover(mark.action.id)}
                onClick={(event) => {
                  event.stopPropagation();
                  if (isClickSwallowed()) return;
                  if (!isFocusedMember) {
                    onFocusChange(unitId, project.id, mark.action.id);
                  } else if (isSelected || isLead) {
                    onOpenAction(mark.action.id);
                  } else {
                    onFocusChange(unitId, project.id, mark.action.id);
                  }
                }}
              >
                <ActionKindGlyph kind={mark.action.kind} />
              </button>

              {showPill ? (
                <button
                  type="button"
                  className={cn(
                    "ob-tt",
                    isFocusedMember && "is-persistent",
                    isLead && "is-lead",
                    isSelected && "is-selected",
                    isSecondary && "is-secondary",
                  )}
                  data-orbit-action-pill={mark.action.id}
                  style={pillRelStyle}
                  onMouseEnter={() => {
                    if (!dragState?.active) enterActionHover(mark.action.id);
                  }}
                  onMouseLeave={() => leaveActionHover(mark.action.id)}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (isClickSwallowed()) return;
                    if (isFocusedMember) {
                      onOpenAction(mark.action.id);
                    } else {
                      onFocusChange(unitId, project.id, mark.action.id);
                    }
                  }}
                >
                  <span className="ob-tt-text">{shortActionLabel(mark.action.ask)}</span>
                </button>
              ) : null}
            </div>
          );
        })}

        {/* Action Overflow: Focused Pile (.ob-act-pile + "N more") OR Compact Badge (+N / LOD2 Amber + hover pill) */}
        {overflowSlot && fan.overflowCount > 0 ? (
          isFocusedMember ? (
            <button
              type="button"
              className={cn("ob-act-pile", isOverflowSelected && "is-lead is-selected")}
              data-orbit-action-pile={project.id}
              aria-label={`${fan.overflowCount} more actions in ${project.name}`}
              style={
                {
                  "--ps": `${ovfSize.toFixed(1)}px`,
                  left: `${(ovfDx + (fan.pillSide < 0 ? ovfSize / 2 : -ovfSize / 2)).toFixed(1)}px`,
                  top: `${ovfDy.toFixed(1)}px`,
                  transform: fan.pillSide < 0 ? "translate(-100%, -50%)" : "translateY(-50%)",
                  flexDirection: fan.pillSide < 0 ? "row-reverse" : "row",
                  gap: `${(u * 0.7).toFixed(1)}px`,
                } as CSSProperties
              }
              onClick={(event) => {
                event.stopPropagation();
                if (isClickSwallowed()) return;
                if (selectedOverflowAction) {
                  onOpenAction(selectedOverflowAction.id);
                } else {
                  onOpenProject(project.id);
                }
              }}
            >
              <span className="ob-act-pile-dots">
                {overflowActions.slice(0, 3).map((act, idx) => {
                  const tone = act.tone ?? actionKindToTone(act.kind);
                  return (
                    <span
                      key={act.id}
                      className={cn("ob-act-pile-dot", `t-${tone}`)}
                      style={{ zIndex: 4 - idx }}
                    >
                      <ActionKindGlyph kind={act.kind} />
                    </span>
                  );
                })}
              </span>
              <span className="ob-tt is-plain is-persistent" style={{ position: "static" }}>
                {fan.overflowCount} more
              </span>
            </button>
          ) : (
            <div
              className={cn("ob-act-badge-wrap", isHoveredOverflow && "is-hovered")}
              style={{
                transform: `translate3d(${ovfDx.toFixed(1)}px, ${ovfDy.toFixed(1)}px, 0)`,
              }}
            >
              <button
                type="button"
                className={cn("ob-act-badge", effectiveLod === 2 && "is-all")}
                data-orbit-action-badge={project.id}
                aria-label={
                  effectiveLod === 2
                    ? `${fan.overflowCount} actions in ${project.name}`
                    : `${fan.overflowCount} more actions in ${project.name}`
                }
                style={{ "--bs": `${ovfSize.toFixed(1)}px` } as CSSProperties}
                onMouseEnter={() => {
                  if (!dragState?.active) enterOverflowHover(project.id);
                }}
                onMouseLeave={() => leaveOverflowHover(project.id)}
                onClick={(event) => {
                  event.stopPropagation();
                  if (isClickSwallowed()) return;
                  onFocusChange(unitId, project.id, project.openActions[0]?.id ?? null);
                }}
              >
                {effectiveLod === 2 ? fan.overflowCount : `+${fan.overflowCount}`}
              </button>

              {isHoveredOverflow ? (
                <button
                  type="button"
                  className="ob-tt"
                  style={
                    metrics.turn
                      ? {
                          left: "0px",
                          top:
                            fan.pillSide > 0
                              ? `${(ovfSize / 2 + u * 0.85).toFixed(1)}px`
                              : `${(-ovfSize / 2 - u * 0.85).toFixed(1)}px`,
                          transform:
                            fan.pillSide > 0 ? "translateX(-50%)" : "translate(-50%, -100%)",
                        }
                      : fan.pillSide > 0
                        ? {
                            left: `${(ovfSize / 2 + u * 1.1).toFixed(1)}px`,
                            top: "0px",
                            transform: "translateY(-50%)",
                          }
                        : {
                            left: `${(-ovfSize / 2 - u * 1.1).toFixed(1)}px`,
                            top: "0px",
                            transform: "translate(-100%, -50%)",
                          }
                  }
                  onMouseEnter={() => enterOverflowHover(project.id)}
                  onMouseLeave={() => leaveOverflowHover(project.id)}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (isClickSwallowed()) return;
                    onFocusChange(unitId, project.id, project.openActions[0]?.id ?? null);
                  }}
                >
                  <span className="ob-tt-text">
                    {effectiveLod === 2
                      ? `${fan.overflowCount} ${fan.overflowCount === 1 ? "action" : "actions"}`
                      : `${fan.overflowCount} more`}
                  </span>
                </button>
              ) : null}
            </div>
          )
        ) : null}
      </div>
    );
  };

  return (
    <div
      ref={canvasRef}
      className={cn("ob-canvas", dragState?.active && "dragging")}
      data-orbit-canvas=""
      data-orbit-level={level}
      data-orbit-lod={laid.lod}
      data-orbit-solo={laid.solo ? "true" : "false"}
      onClick={handleCanvasBackgroundClick}
    >
      {/* Headline (.ob-hd) + quick links (.ob-then) + unplaced overflow (.ob-lost) */}
      <header className="ob-hd" data-orbit-headline="">
        <h1>{headlineText}</h1>
        {headlineSub ? <p className="ob-hd-sub">{headlineSub}</p> : null}

        {headlineLinks.length > 0 ? (
          <p className="ob-then">
            {"First "}
            {headlineLinks.map((link, idx) => (
              <span key={link.id}>
                {idx === 1 ? ", then " : null}
                {idx === 2 ? " and " : null}
                <button
                  type="button"
                  className={cn("ob-then-btn", `t-${link.tone}`)}
                  data-orbit-headline-link={link.actionId}
                  onClick={(event) => {
                    event.stopPropagation();
                    onSelectHeadlineLink(link);
                  }}
                >
                  {link.label}
                </button>
              </span>
            ))}
            {moreHeadlineActionCount > 0 ? (
              <span className="whitespace-nowrap">
                <i className="ob-then-sep" aria-hidden="true">
                  ·
                </i>
                <button
                  type="button"
                  className="ob-then-btn"
                  onClick={(event) => {
                    event.stopPropagation();
                    const nextAction = scopedOpenActions[headlineLinks.length];
                    if (nextAction) {
                      onSelectHeadlineLink({
                        id: `hl:${nextAction.id}`,
                        actionId: nextAction.id,
                        projectNodeId: nextAction.projectNodeId,
                        projectName:
                          world.projectsById.get(nextAction.projectNodeId)?.name ?? "No project",
                        label: shortActionLabel(nextAction.ask, 28),
                        tone: nextAction.tone,
                      });
                    }
                  }}
                >
                  {moreHeadlineActionCount} more
                </button>
              </span>
            ) : null}
          </p>
        ) : null}

        {laid.lost.length > 0 ? (
          <button
            type="button"
            className="ob-lost"
            aria-haspopup="dialog"
            data-orbit-lost-btn=""
            onClick={(event) => {
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              openPickerAt(rect, "More projects", laid.lost, {
                anchor: [rect.right, rect.bottom + 8],
              });
            }}
          >
            <MoreHorizontalIcon className="size-3.5" aria-hidden="true" />
            <span>
              {laid.lost.length} more {laid.lost.length === 1 ? "project" : "projects"}
            </span>
          </button>
        ) : null}
      </header>

      {/* Galaxy SVG Layer */}
      <svg className="ob-svg" aria-hidden="true">
        {/* 1. Ridden-only dashed orbit rings */}
        <g data-orbit-rings="">
          {ringRadii.map((radius) => {
            const screenR = radius * u * activeFrame.z;
            const opacity = ringOpacityFor(radius);
            return (
              <circle
                key={`ring:${radius.toFixed(2)}`}
                className="ob-ring"
                cx={activeFrame.c[0].toFixed(1)}
                cy={activeFrame.c[1].toFixed(1)}
                r={Math.max(0, screenR).toFixed(1)}
                strokeOpacity={opacity.toFixed(3)}
              />
            );
          })}
        </g>

        {/* 2. Solid cluster arcs broken cleanly around member discs (computed from sprung positions) */}
        <g data-orbit-arcs="">
          {level === "home" && !laid.solo
            ? laid.units.map((unit) => {
                if (unit.kind !== "cluster" || unit.visibleMembers.length === 0) {
                  return null;
                }
                const sprungHead = getAnimatedHead(unit);
                if (!sprungHead) return null;

                const screenR = unit.orbitRadius * u * activeFrame.z;
                const stops: Array<{ readonly screen: OrbitScreenPoint; readonly gap: number }> = [
                  { screen: sprungHead, gap: 1.3 * u },
                ];
                for (const member of unit.visibleMembers) {
                  const anim = getAnimatedMember(member);
                  const outer = memberOuterRadiusMap.get(member.projectId) ?? anim.size / 2;
                  stops.push({ screen: [anim.x, anim.y], gap: outer + 1.5 * u });
                }
                const sprungPlus = getAnimatedPlus(unit);
                if (sprungPlus) {
                  stops.push({
                    screen: sprungPlus.screen,
                    gap: sprungPlus.size / 2 + 1.2 * u,
                  });
                }

                const segPaths = buildClusterArcSegments(activeFrame.c, screenR, stops);
                const arcOpacity = 0.5 * getUnitEffectiveDim(unit);
                return (
                  <g key={`arc:${unit.id}`}>
                    {segPaths.map((d, idx) => (
                      <path
                        key={`arc:${unit.id}:${idx}`}
                        className="ob-arc"
                        d={d}
                        strokeOpacity={arcOpacity.toFixed(3)}
                      />
                    ))}
                  </g>
                );
              })
            : null}
        </g>

        {/* 3. Live dashed join / land-ghost / order-slot preview (.ob-slot) while carrying */}
        {dragState?.active &&
        (dragState.joinTarget !== null ||
          freeLandGhostScreen !== null ||
          orderSlotScreen !== null) ? (
          <g data-orbit-slots="">
            {dragState.joinTarget ? (
              dragState.joinTarget.kind === "project" ? (
                <circle
                  className="ob-slot"
                  cx={dragState.joinTarget.screen[0].toFixed(1)}
                  cy={dragState.joinTarget.screen[1].toFixed(1)}
                  r={(hoverDiscSize / 2 + 0.7 * u).toFixed(1)}
                />
              ) : (
                <circle
                  className="ob-slot"
                  cx={dragState.joinTarget.slotScreen[0].toFixed(1)}
                  cy={dragState.joinTarget.slotScreen[1].toFixed(1)}
                  r={(hoverDiscSize / 2).toFixed(1)}
                />
              )
            ) : freeLandGhostScreen ? (
              <circle
                className="ob-slot"
                data-orbit-land-slot=""
                cx={freeLandGhostScreen[0].toFixed(1)}
                cy={freeLandGhostScreen[1].toFixed(1)}
                r={(
                  (dragState.unitId === ORBIT_IDLE_UNIT_ID ? 2.7 * u : hoverDiscSize) / 2
                ).toFixed(1)}
              />
            ) : orderSlotScreen ? (
              <circle
                className="ob-slot"
                data-orbit-order-slot=""
                cx={orderSlotScreen[0].toFixed(1)}
                cy={orderSlotScreen[1].toFixed(1)}
                r={(hoverDiscSize / 2).toFixed(1)}
              />
            ) : null}
          </g>
        ) : null}

        {/* 4. Goal rings around each active project disc (CSS .ob-dial-seg.sg-* + .is-muted single source of truth) */}
        <g data-orbit-dials="">
          {goalRingDrawList.map((ring) => (
            <g
              key={ring.key}
              className={cn("ob-dial-group", ring.isMuted && "is-muted")}
            >
              {ring.arcs.map((arc, idx) =>
                arc.isFullCircle ? (
                  <circle
                    key={`${ring.key}:${idx}`}
                    className={cn("ob-dial-seg", `sg-${arc.tone}`)}
                    cx={ring.x.toFixed(1)}
                    cy={ring.y.toFixed(1)}
                    r={ring.radius.toFixed(1)}
                    strokeWidth={ring.width.toFixed(1)}
                  />
                ) : (
                  <path
                    key={`${ring.key}:${idx}`}
                    className={cn("ob-dial-seg", `sg-${arc.tone}`)}
                    d={arc.d}
                    strokeWidth={ring.width.toFixed(1)}
                  />
                ),
              )}
            </g>
          ))}
        </g>

        {/* 5. Orbiting working thread dots */}
        <g data-orbit-dots="">
          {nextDotEntries.map((dot) => {
            const elapsed = reducedMotion ? 0 : orbitElapsedRef.current;
            const angle = dot.phase + elapsed * dot.speed;
            const cx = dot.centerX + dot.orbitRadius * Math.cos(angle);
            const cy = dot.centerY + dot.orbitRadius * Math.sin(angle);
            const isHovered = hoveredDotKey === dot.key && !dragState?.active;
            const toneClass = dot.thread.actionId
              ? "dt-amber"
              : dot.thread.status === "failed"
                ? "dt-red"
                : "";
            return (
              <circle
                key={dot.key}
                ref={(el) => {
                  if (el) dotElRefs.current.set(dot.key, el);
                  else dotElRefs.current.delete(dot.key);
                }}
                className={cn("ob-thread-dot", toneClass)}
                cx={cx.toFixed(1)}
                cy={cy.toFixed(1)}
                r={(isHovered ? dot.dotRadius * 1.65 : dot.dotRadius).toFixed(1)}
                opacity={(isHovered ? 1 : dot.dim).toFixed(2)}
              />
            );
          })}
        </g>
      </svg>

      {/* Interactive Nodes Layer (.ob-nodes) */}
      <div className="ob-nodes">
        {/* Cluster Zoom Center Back Button + Pagination (.ob-pgl) */}
        {level === "cluster" ? (
          <>
            <div
              className="ob-cluster-back-wrap"
              style={{
                transform: `translate3d(${activeFrame.c[0].toFixed(1)}px, ${activeFrame.c[1].toFixed(1)}px, 0)`,
              }}
            >
              <button
                type="button"
                className="ob-cluster-back"
                aria-label="Back to Echo"
                title="Back to Echo (Esc)"
                data-orbit-cluster-back=""
                onClick={(event) => {
                  event.stopPropagation();
                  onBackFromCluster();
                }}
              >
                <ArrowLeftIcon aria-hidden="true" />
              </button>
            </div>

            {clusterMembers.length > CLUSTER_PAGE_SIZE ? (
              <div
                className="ob-pgl"
                data-orbit-cluster-pager=""
                style={{
                  left: `${activeFrame.c[0].toFixed(1)}px`,
                  top: `${(activeFrame.c[1] + 4.3 * u).toFixed(1)}px`,
                }}
                onClick={(event) => event.stopPropagation()}
              >
                <button
                  type="button"
                  aria-label="Previous projects"
                  disabled={safeClusterPage <= 0}
                  onClick={() => onChangeClusterPage(Math.max(0, safeClusterPage - 1))}
                >
                  <ChevronUpIcon aria-hidden="true" />
                </button>
                <em>
                  {pageStart + 1} to {pageEnd} of {clusterMembers.length}
                </em>
                <button
                  type="button"
                  aria-label="Next projects"
                  disabled={safeClusterPage >= totalClusterPages - 1}
                  onClick={() =>
                    onChangeClusterPage(Math.min(totalClusterPages - 1, safeClusterPage + 1))
                  }
                >
                  <ChevronDownIcon aria-hidden="true" />
                </button>
              </div>
            ) : null}
          </>
        ) : null}

        {/* Interactive Orbiting Working Thread Dot Hit Targets */}
        {!dragState?.active
          ? nextDotEntries.map((dot) => {
              const elapsed = reducedMotion ? 0 : orbitElapsedRef.current;
              const angle = dot.phase + elapsed * dot.speed;
              const cx = dot.centerX + dot.orbitRadius * Math.cos(angle);
              const cy = dot.centerY + dot.orbitRadius * Math.sin(angle);
              const isHovered = hoveredDotKey === dot.key;
              const statusText = dot.thread.actionId
                ? "Waits on you"
                : dot.thread.status === "failed"
                  ? "Failed"
                  : "Working";
              return (
                <div
                  key={`hit:${dot.key}`}
                  ref={(el) => {
                    if (el) dotHitRefs.current.set(dot.key, el);
                    else dotHitRefs.current.delete(dot.key);
                  }}
                  className={cn("ob-dot-hit-wrap", isHovered && "is-hovered")}
                  style={{
                    transform: `translate3d(${cx.toFixed(1)}px, ${cy.toFixed(1)}px, 0)`,
                  }}
                >
                  <button
                    type="button"
                    className="ob-dot-hit"
                    data-orbit-thread-dot={dot.thread.key}
                    aria-label={`${dot.thread.title} (${statusText})`}
                    onMouseEnter={() => {
                      setHoveredDotKey(dot.key);
                      setHoveredUnitId(dot.unitId);
                    }}
                    onMouseLeave={() => {
                      setHoveredDotKey((prev) => (prev === dot.key ? null : prev));
                      setHoveredUnitId((prev) => (prev === dot.unitId ? null : prev));
                    }}
                    onClick={(event) => {
                      event.stopPropagation();
                      if (isClickSwallowed()) return;
                      if (onOpenThread) {
                        onOpenThread(dot.thread.environmentId, dot.thread.threadId);
                      } else {
                        onFocusChange(dot.unitId, dot.projectId, dot.thread.actionId ?? null);
                      }
                    }}
                  />
                  {isHovered ? (
                    <div
                      className="ob-tip"
                      style={
                        cx > metrics.W * 0.65
                          ? {
                              right: `${(dot.dotRadius + 10).toFixed(1)}px`,
                              top: 0,
                              transform: "translateY(-50%)",
                            }
                          : {
                              left: `${(dot.dotRadius + 10).toFixed(1)}px`,
                              top: 0,
                              transform: "translateY(-50%)",
                            }
                      }
                    >
                      <b>{dot.thread.title}</b>
                      <small>{statusText}</small>
                    </div>
                  ) : null}
                </div>
              );
            })
          : null}

        {/* Placed Units */}
        {laid.units.map((unit) => {
          // Idle bead string unit (g-idle)
          if (unit.kind === "idle") {
            if (laid.solo) return null;
            const unitDim = getUnitEffectiveDim(unit);
            const headSideLeft = !metrics.turn && unit.anchorWorld.x < 0;
            const sprungHead = getAnimatedHead(unit);
            const sprungPlus = getAnimatedPlus(unit);

            return (
              <div key={unit.id} data-orbit-unit-id={unit.id}>
                {sprungHead ? (
                  <button
                    type="button"
                    className={cn("ob-head-btn", headSideLeft && "side-l")}
                    data-orbit-idle-head=""
                    aria-label={`Open Idle projects (${unit.memberIds.length} projects)`}
                    style={{
                      left: `${sprungHead[0].toFixed(1)}px`,
                      top: `${sprungHead[1].toFixed(1)}px`,
                      opacity: unitDim,
                    }}
                    onMouseEnter={() => {
                      if (dragState?.active) return;
                      setHoveredUnitId(unit.id);
                      setHoveredHeadUnitId(unit.id);
                    }}
                    onMouseLeave={() => {
                      setHoveredUnitId((prev) => (prev === unit.id ? null : prev));
                      setHoveredHeadUnitId((prev) => (prev === unit.id ? null : prev));
                    }}
                    onPointerDown={(event) => {
                      event.stopPropagation();
                      beginGrab(event, {
                        kind: "cluster",
                        unitId: unit.id,
                        projectId: null,
                        fromClusterId: null,
                        itemScreen: sprungHead,
                      });
                    }}
                    onClick={(event) => {
                      event.stopPropagation();
                      if (isClickSwallowed()) return;
                      onOpenCluster(ORBIT_IDLE_UNIT_ID);
                    }}
                  >
                    <i className="ob-head-knot" aria-hidden="true" />
                    <span className="ob-head-name">Idle</span>
                    <em className="ob-head-count">{unit.memberIds.length}</em>
                  </button>
                ) : null}

                {unit.visibleMembers.map((member) => {
                  const project = world.projectsById.get(member.projectId);
                  if (!project) return null;
                  const anim = getAnimatedMember(member);
                  const isHovered = hoveredIdleId === project.id && !dragState?.active;
                  return (
                    <div
                      key={project.id}
                      data-orbit-project-id={project.id}
                      style={{
                        position: "absolute",
                        left: 0,
                        top: 0,
                        transform: `translate3d(${anim.x.toFixed(1)}px, ${anim.y.toFixed(1)}px, 0)`,
                        opacity: isHovered ? 1 : unitDim,
                        zIndex: isHovered ? 12 : 3,
                      }}
                    >
                      <button
                        type="button"
                        className={cn("ob-idle-bead", project.isLoose && "is-loose")}
                        aria-label={`${project.name} (${project.statusLine})`}
                        style={
                          {
                            "--bs": `${anim.size.toFixed(1)}px`,
                            "--c": project.vividColor,
                          } as CSSProperties
                        }
                        onMouseEnter={() => {
                          if (dragState?.active) return;
                          setHoveredUnitId(unit.id);
                          setHoveredIdleId(project.id);
                        }}
                        onMouseLeave={() => {
                          setHoveredUnitId((prev) => (prev === unit.id ? null : prev));
                          setHoveredIdleId((prev) => (prev === project.id ? null : prev));
                        }}
                        onClick={(event) => {
                          event.stopPropagation();
                          if (isClickSwallowed()) return;
                          onOpenProject(project.id);
                        }}
                      >
                        {project.isLoose ? (
                          <MessageSquareIcon className="size-3" aria-hidden="true" />
                        ) : (
                          <span>{project.initials}</span>
                        )}
                      </button>

                      {isHovered ? (
                        <div
                          className="ob-tip"
                          style={
                            anim.x > metrics.W * 0.65
                              ? {
                                  right: `${(anim.size / 2 + 8).toFixed(1)}px`,
                                  top: 0,
                                  transform: "translateY(-50%)",
                                }
                              : {
                                  left: `${(anim.size / 2 + 8).toFixed(1)}px`,
                                  top: 0,
                                  transform: "translateY(-50%)",
                                }
                          }
                        >
                          <b>{project.name}</b>
                          <small>{project.statusLine}</small>
                        </div>
                      ) : null}
                    </div>
                  );
                })}

                {sprungPlus ? (
                  <div
                    style={{
                      position: "absolute",
                      left: 0,
                      top: 0,
                      transform: `translate3d(${sprungPlus.screen[0].toFixed(1)}px, ${sprungPlus.screen[1].toFixed(1)}px, 0)`,
                      opacity: unitDim,
                      zIndex: 3,
                    }}
                  >
                    <button
                      type="button"
                      className="ob-idle-bead is-more"
                      aria-label={`${unit.overflowCount} more idle projects`}
                      data-orbit-idle-more=""
                      style={{ "--bs": `${sprungPlus.size.toFixed(1)}px` } as CSSProperties}
                      onMouseEnter={() => {
                        if (!dragState?.active) setHoveredUnitId(unit.id);
                      }}
                      onMouseLeave={() =>
                        setHoveredUnitId((prev) => (prev === unit.id ? null : prev))
                      }
                      onClick={(event) => {
                        event.stopPropagation();
                        if (isClickSwallowed()) return;
                        openPickerAt(
                          event.currentTarget.getBoundingClientRect(),
                          "Idle",
                          unit.memberIds,
                          {
                            clusterId: ORBIT_IDLE_UNIT_ID,
                            clusterName: "Idle",
                          },
                        );
                      }}
                    >
                      +{unit.overflowCount}
                    </button>
                  </div>
                ) : null}
              </div>
            );
          }

          // Active Project or Cluster Unit
          const isClusterUnit = unit.kind === "cluster" && unit.clusterId !== undefined;
          const isJoinClusterTarget =
            dragState?.active === true &&
            dragState.joinTarget?.kind === "cluster" &&
            dragState.joinTarget.clusterId === unit.clusterId;
          const headSideLeft = !metrics.turn && unit.anchorWorld.x < 0;
          const unitEffectiveDim = getUnitEffectiveDim(unit);
          const sprungHead = getAnimatedHead(unit);
          const sprungPlus = getAnimatedPlus(unit);

          return (
            <div key={unit.id} data-orbit-unit-id={unit.id}>
              {/* Cluster Head Button or Inline Rename Input (#obName) */}
              {isClusterUnit && sprungHead && !laid.solo ? (
                renamingClusterId === unit.clusterId ? (
                  <div
                    className={cn("ob-head-btn", headSideLeft && "side-l")}
                    style={{
                      left: `${sprungHead[0].toFixed(1)}px`,
                      top: `${sprungHead[1].toFixed(1)}px`,
                    }}
                  >
                    <i className="ob-head-knot" aria-hidden="true" />
                    <ClusterInlineRenameInput
                      initialName={unit.label}
                      onCommit={(nextName) => {
                        if (unit.clusterId) {
                          renameCluster(unit.clusterId, nextName);
                        }
                        onStartRenameCluster(null);
                      }}
                      onCancel={() => onStartRenameCluster(null)}
                    />
                  </div>
                ) : (
                  <button
                    type="button"
                    className={cn(
                      "ob-head-btn",
                      headSideLeft && "side-l",
                      isJoinClusterTarget && "is-join-target",
                    )}
                    data-orbit-cluster-head={unit.clusterId}
                    aria-label={`Open cluster ${unit.label} (${unit.memberIds.length} projects)`}
                    style={{
                      left: `${sprungHead[0].toFixed(1)}px`,
                      top: `${sprungHead[1].toFixed(1)}px`,
                      opacity: unitEffectiveDim,
                    }}
                    onMouseEnter={() => {
                      if (dragState?.active) return;
                      setHoveredUnitId(unit.id);
                      setHoveredHeadUnitId(unit.id);
                    }}
                    onMouseLeave={() => {
                      setHoveredUnitId((prev) => (prev === unit.id ? null : prev));
                      setHoveredHeadUnitId((prev) => (prev === unit.id ? null : prev));
                    }}
                    onPointerDown={(event) => {
                      event.stopPropagation();
                      beginGrab(event, {
                        kind: "cluster",
                        unitId: unit.id,
                        projectId: null,
                        fromClusterId: null,
                        itemScreen: sprungHead,
                      });
                    }}
                    onClick={(event) => {
                      event.stopPropagation();
                      if (isClickSwallowed()) return;
                      if (unit.clusterId) {
                        onOpenCluster(unit.clusterId);
                      }
                    }}
                  >
                    <i className="ob-head-knot" aria-hidden="true" />
                    <span className="ob-head-name">{unit.label}</span>
                    <em className="ob-head-count">{unit.memberIds.length}</em>
                  </button>
                )
              ) : null}

              {/* Visible Project Members */}
              {unit.visibleMembers.map((member) =>
                renderActiveProjectNode(unit.id, isClusterUnit, unit.clusterId, member, false),
              )}

              {/* Cluster +N Overflow Button */}
              {isClusterUnit && sprungPlus && !laid.solo ? (
                <button
                  type="button"
                  className={cn(
                    "ob-plus-btn",
                    headSideLeft && "side-l",
                    isJoinClusterTarget && "is-join-target",
                  )}
                  data-orbit-cluster-plus={unit.clusterId}
                  aria-label={`Show all ${unit.memberIds.length} projects in ${unit.label}`}
                  aria-haspopup="dialog"
                  style={
                    {
                      "--ps": `${sprungPlus.size.toFixed(1)}px`,
                      left: `${sprungPlus.screen[0].toFixed(1)}px`,
                      top: `${sprungPlus.screen[1].toFixed(1)}px`,
                      opacity: unitEffectiveDim,
                    } as CSSProperties
                  }
                  onMouseEnter={() => {
                    if (!dragState?.active) setHoveredUnitId(unit.id);
                  }}
                  onMouseLeave={() =>
                    setHoveredUnitId((prev) => (prev === unit.id ? null : prev))
                  }
                  onClick={(event) => {
                    event.stopPropagation();
                    if (isClickSwallowed()) return;
                    openPickerAt(
                      event.currentTarget.getBoundingClientRect(),
                      unit.label,
                      unit.memberIds,
                      {
                        clusterId: unit.clusterId ?? null,
                        clusterName: unit.label,
                      },
                    );
                  }}
                >
                  <span
                    className={cn("ob-plus-circle", unit.overflowCount > 99 && "is-long")}
                  >
                    +{unit.overflowCount}
                  </span>
                  <span className="ob-plus-meta">
                    <b>{unit.overflowCount} more</b>
                    {(() => {
                      let waits = 0;
                      let working = 0;
                      for (const pid of unit.overflowIds) {
                        const m = world.projectsById.get(pid);
                        if (!m) continue;
                        waits += m.openActions.length;
                        working += m.workingCount;
                      }
                      if (waits === 0 && working === 0) return null;
                      return (
                        <small>
                          {waits > 0 ? (
                            <span className="t-amber">
                              {waits} {waits === 1 ? "waits" : "wait"}
                            </span>
                          ) : null}
                          {waits > 0 && working > 0 ? " · " : null}
                          {working > 0 ? `${working} working` : null}
                        </small>
                      );
                    })()}
                  </span>
                </button>
              ) : null}
            </div>
          );
        })}

        {/* Floating carried project when torn out of a cluster (excluded from laid.units) */}
        {floatingCarriedMember
          ? renderActiveProjectNode(
              floatingCarriedMember.projectId,
              false,
              undefined,
              floatingCarriedMember,
              true,
            )
          : null}
      </div>

      {/* Anchored Searchable Cluster / Idle / Lost Overflow Picker */}
      <OrbitClusterPicker
        open={picker !== null}
        anchor={picker?.anchor ?? null}
        anchorRect={picker?.anchorRect ?? null}
        title={picker?.title ?? ""}
        projectIds={picker?.projectIds ?? []}
        world={world}
        clusterId={picker?.clusterId}
        clusterName={picker?.clusterName}
        onClose={() => setPicker(null)}
        onSelectProject={(projectId) => {
          setPicker(null);
          onOpenProject(projectId);
        }}
        onOpenCluster={(cid) => {
          setPicker(null);
          onOpenCluster(cid);
        }}
      />
    </div>
  );
}
