import { useOrderedActions } from "../sidebar/useSidebarOutline";
import { actionOriginForLink, selectActionQueue, type ActionOrigin } from "../actions/actionOrigin";
import {
  BoardActionContext,
  useActionOrigin,
  useLeaveAction,
  useNavigateAction,
  useOpenAction,
} from "../actions/useActionOrigin";
import { threadRouteState } from "../sidebar/threadRouteState";
import {
  type Action,
  type ActionId,
  type SpaceId,
  type EnvironmentId,
  type GoalId,
  type ThreadId,
} from "@echo/contracts";
import { useMatches, useNavigate, useRouter } from "@tanstack/react-router";
import { FolderPlusIcon, RefreshCwIcon, ServerIcon } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { EchoOfflineBanner, useEcho } from "../EchoProvider";
import { BoardView } from "../boards/BoardView";
import { CreateSpaceDialog } from "../components/CreateSpaceDialog";
import { WorkspaceLoadingIndicator } from "../components/WorkspaceLoadingIndicator";
import {
  isEditableOrModalActive,
  isInteractiveEnterTarget,
  shouldIgnoreEchoKey,
} from "../echoKeys";
import {
  dashboardPathForOrbitTarget,
  isRecordableWorkspacePathname,
  normalizePathname,
  resolveEchoRouteTarget,
  serializeRouteSearch,
  useBackgroundRouteStore,
  type EchoOrbitRouteTarget,
} from "../routes/echoRoutes";
import { useBoardEditStore } from "../stores/boardEditStore";
import {
  OrbitLayoutContext,
  createOrbitLayoutStore,
  useOrbitLayoutStore,
} from "../stores/orbitLayoutStore";
import { useSidebarScopeStore } from "../stores/sidebarScopeStore";
import {
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  SidebarChromeFooter,
  cn,
  useT3Projects,
  useT3ThreadShells,
} from "../t3";
import { OrbitActionStage } from "./OrbitActionStage";
import { OrbitCanvas } from "./OrbitCanvas";
import { OrbitComposer } from "./OrbitComposer";
import { OrbitSpaceView } from "./OrbitSpaceView";
import { OrbitTopBar } from "./OrbitTopBar";
import { computeOrbitMetrics, findSpatialNeighbor } from "./orbitEngine";
import { buildOrbitWorldModel } from "./orbitSelectors";
import {
  ORBIT_LOOSE_SPACE_ID,
  type OrbitActionModel,
  type OrbitCheckModel,
  type OrbitFace,
  type OrbitHeadlineLink,
  type OrbitLaidResult,
  type OrbitLevel,
  type OrbitMetrics,
  type OrbitSpaceNodeId,
  type OrbitSpaceTab,
  type OrbitRect,
  type OrbitThreadModel,
} from "./orbitTypes";

interface ParsedOrbitSearch {
  readonly cluster: string | null;
  readonly face: OrbitFace;
  readonly board: string | null;
  readonly tab: OrbitSpaceTab | null;
}

interface GoalBoardFaceState {
  readonly goalKey: string;
  readonly face: OrbitFace;
  readonly board: string | null;
}

interface OrbitTransientUiState {
  readonly routeKey: string;
  readonly focusedUnitId: string | null;
  readonly focusedSpaceId: OrbitSpaceNodeId | null;
  readonly selectedActionId: ActionId | null;
  readonly selectedSpaceItemId: string | null;
  readonly clusterPage: number;
  readonly renamingClusterId: string | null;
  readonly sheetOpen: boolean;
}

interface SpaceTabOverride {
  readonly spaceId: OrbitSpaceNodeId;
  readonly tab: OrbitSpaceTab;
  readonly searchTab: OrbitSpaceTab | null;
}

interface OrbitVisit {
  readonly transient: OrbitTransientUiState;
  readonly spaceTabOverride: SpaceTabOverride | null;
  readonly goalBoardFace: GoalBoardFaceState | null;
}

// Native utility pages temporarily unmount Orbit. Keep view state per history entry,
// never across unrelated visits or environment switches. Drafts stay in the native store.
const visits = new Map<string, OrbitVisit>();

function createEmptyTransientUiState(routeKey: string): OrbitTransientUiState {
  return {
    routeKey,
    focusedUnitId: null,
    focusedSpaceId: null,
    selectedActionId: null,
    selectedSpaceItemId: null,
    clusterPage: 0,
    renamingClusterId: null,
    sheetOpen: false,
  };
}

const SHEET_NESTED_OVERLAY_SELECTOR =
  '[data-app-modal], [role="dialog"]:not([aria-modal="false"]):not([data-slot="toast-popup"]):not([data-closed]):not([hidden]):not([aria-hidden="true"]), [data-slot="dialog-popup"]:not([data-closed]):not([hidden]), [data-slot="popover-popup"]:not([data-closed]):not([hidden]), [data-slot="menu-popup"]:not([data-closed]):not([hidden]), [data-slot="select-popup"]:not([data-closed]):not([hidden]), [data-composer-command-drawer="true"]';

function parseSearchString(searchStr: string): ParsedOrbitSearch {
  const params = new URLSearchParams(searchStr.startsWith("?") ? searchStr.slice(1) : searchStr);
  const cluster = params.get("cluster");
  const face: OrbitFace = params.get("face") === "board" ? "board" : "orbit";
  const board = params.get("board");
  const rawTab = params.get("tab");
  const tab: OrbitSpaceTab | null =
    rawTab === "actions" || rawTab === "goals" || rawTab === "threads" ? rawTab : null;
  return {
    cluster: cluster && cluster.length > 0 ? cluster : null,
    face,
    board: board && board.length > 0 ? board : null,
    tab,
  };
}

function areRectListsEqual(
  a: ReadonlyArray<OrbitRect> | undefined,
  b: ReadonlyArray<OrbitRect> | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const ra = a[i]!;
    const rb = b[i]!;
    if (
      Math.abs(ra.left - rb.left) > 0.5 ||
      Math.abs(ra.right - rb.right) > 0.5 ||
      Math.abs(ra.top - rb.top) > 0.5 ||
      Math.abs(ra.bottom - rb.bottom) > 0.5
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Top-level Echo Overview (Orbit) experience.
 * Coordinates Root, Cluster Zoom, Space View, Goal View, Action Stage,
 * "No space" Loose Threads, and embedded Board faces (`?face=board`), plus floating bottom
 * composer & rising Orchestrator sheet.
 *
 */
interface OrbitViewProps {
  readonly target: EchoOrbitRouteTarget;
  readonly background?: boolean;
}

export function OrbitView(props: OrbitViewProps) {
  const { state, activeMasterEnvironmentId } = useEcho();
  const masterId = state.hydrated ? activeMasterEnvironmentId : null;
  return <OrbitWorkspace key={masterId} masterId={masterId} {...props} />;
}

function OrbitWorkspace({
  masterId,
  ...props
}: OrbitViewProps & { readonly masterId: EnvironmentId | null }) {
  const { state } = useEcho();
  const [store] = useState(() => createOrbitLayoutStore(masterId, new Set(state.spaces.keys())));
  return (
    <OrbitLayoutContext value={store}>
      <OrbitContent
        key={props.target.orbitLevel === "action" ? "action" : "workspace"}
        {...props}
      />
    </OrbitLayoutContext>
  );
}

function OrbitContent({ target, background = false }: OrbitViewProps) {
  const {
    state,
    isInitialLoading,
    error,
    activeMasterEnvironmentId,
    activeMasterLabel,
    retryConnection,
  } = useEcho();
  const navigate = useNavigate();
  const router = useRouter();
  const t3Threads = useT3ThreadShells();
  const t3Projects = useT3Projects();

  const clusters = useOrbitLayoutStore((s) => s.clusters);
  const pruneClusters = useOrbitLayoutStore((s) => s.pruneClusters);
  const openAction = useOpenAction();
  const goToAction = useNavigateAction();
  const leaveAction = useLeaveAction();
  const actionOrigin = useActionOrigin();
  const setActiveSpaceId = useSidebarScopeStore((s) => s.setActiveSpaceId);
  const boardEditing = useBoardEditStore((s) => s.editing);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const laidRef = useRef<OrbitLaidResult | null>(null);
  const lastHeadlineMeasureKeyRef = useRef<string>("");

  const [metrics, setMetrics] = useState<OrbitMetrics>(() =>
    computeOrbitMetrics(
      typeof window !== "undefined" ? window.innerWidth : 1440,
      typeof window !== "undefined" ? window.innerHeight : 900,
    ),
  );
  const [keptRects, setKeptRects] = useState<ReadonlyArray<OrbitRect> | undefined>(undefined);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(
    () => typeof document !== "undefined" && document.fullscreenElement !== null,
  );
  const [createSpaceOpen, setCreateSpaceOpen] = useState(false);

  // Derive search string atomically from useMatches() so opening Settings/Usage never races useLocation()
  const liveMatchSearchStr = useMatches({
    select: (matches) => serializeRouteSearch(matches.at(-1)?.search),
  });
  const backgroundWorkspaceSearch = useBackgroundRouteStore((s) => s.lastWorkspaceSearch);
  const parsedSearch = parseSearchString(
    background ? backgroundWorkspaceSearch : liveMatchSearchStr,
  );

  const [visit] = useState(() => {
    const key = router.state.location.state.__TSR_key;
    return key ? visits.get(JSON.stringify([activeMasterEnvironmentId, key])) : undefined;
  });
  const [spaceTabOverride, setSpaceTabOverride] = useState(visit?.spaceTabOverride ?? null);
  const [goalBoardFace, setGoalBoardFace] = useState(visit?.goalBoardFace ?? null);
  const [focusInputNonce, setFocusInputNonce] = useState(0);
  const [ambientActive, setAmbientActive] = useState(false);
  const [ambientHighlightedSpaces, setAmbientHighlightedSpaces] = useState<
    ReadonlySet<OrbitSpaceNodeId>
  >(() => new Set());
  const [dismissAmbientNonce, setDismissAmbientNonce] = useState(0);

  // Build derived world model
  const world = buildOrbitWorldModel(state, t3Threads, t3Projects, clusters);

  // A Space may be restored with its original placement. Forget only truly deleted records.
  useEffect(() => {
    if (state.spaces.size > 0) pruneClusters(new Set(state.spaces.keys()));
  }, [state.spaces, pruneClusters]);

  const activeCluster =
    target.orbitLevel === "root" && parsedSearch.cluster
      ? (world.clusters.find((c) => c.id === parsedSearch.cluster) ?? null)
      : null;

  const level: OrbitLevel =
    target.orbitLevel === "root" && activeCluster ? "cluster" : target.orbitLevel;

  const activeAction: Action | null =
    level === "action" && target.actionId ? (state.actions.get(target.actionId) ?? null) : null;

  const resolvedSpaceId: OrbitSpaceNodeId | null =
    level === "loose"
      ? ORBIT_LOOSE_SPACE_ID
      : level === "space" || level === "goal"
        ? (target.spaceId ?? null)
        : level === "action"
          ? (activeAction?.spaceId ?? ORBIT_LOOSE_SPACE_ID)
          : null;

  const activeSpace =
    resolvedSpaceId !== null ? (world.spacesById.get(resolvedSpaceId) ?? null) : null;

  const activeGoal =
    level === "goal" && target.goalId && activeSpace
      ? (activeSpace.goals.find((g) => g.id === target.goalId) ?? null)
      : null;

  const origin: ActionOrigin =
    level === "action"
      ? (actionOrigin ??
        actionOriginForLink(state, activeAction, "orbit", activeMasterEnvironmentId))
      : {
          presentation: "orbit",
          spaceId: target.spaceId ?? null,
          collection: activeCluster
            ? { kind: "cluster", clusterId: activeCluster.id }
            : level === "loose"
              ? { kind: "loose" }
              : level === "goal" && target.goalId
                ? { kind: "goal", goalId: target.goalId }
                : { kind: "workspace" },
          returnTo: null,
          masterId: activeMasterEnvironmentId,
        };
  const sourceQueue = selectActionQueue(state, origin, world.clusters);
  const actionQueue = {...sourceQueue, actions: useOrderedActions(sourceQueue.actions, origin.spaceId)};

  const activeGoalKey =
    level === "goal" && activeSpace && !activeSpace.isLoose && activeGoal
      ? `${activeSpace.id}:${activeGoal.id}`
      : null;

  // Never fall back to the Root board or its conversation when a scoped deep link
  // no longer resolves (for example after archiving a Space in Settings).
  const missingScope =
    ((level === "space" || level === "goal") && !activeSpace) ||
    (level === "action" && (!activeAction || (activeAction.spaceId !== null && !activeSpace)));
  const canBoard =
    !missingScope &&
    ((level === "root" && !world.isEmptyRoot) ||
      level === "cluster" ||
      level === "space" ||
      level === "goal");
  const face: OrbitFace = !canBoard
    ? "orbit"
    : level === "goal"
      ? goalBoardFace !== null && goalBoardFace.goalKey === activeGoalKey
        ? goalBoardFace.face
        : "orbit"
      : parsedSearch.face;
  const boardSlug =
    face === "board"
      ? level === "goal"
        ? goalBoardFace !== null && goalBoardFace.goalKey === activeGoalKey
          ? goalBoardFace.board
          : null
        : parsedSearch.board
      : null;

  const routeTransitionKey = `${target.pathname}\0${parsedSearch.cluster ?? ""}\0${level}\0${face}`;
  const [transientState, setTransientState] = useState<OrbitTransientUiState>(
    () => visit?.transient ?? createEmptyTransientUiState(routeTransitionKey),
  );
  const activeTransient =
    transientState.routeKey === routeTransitionKey
      ? transientState
      : createEmptyTransientUiState(routeTransitionKey);

  useLayoutEffect(() => {
    const location = router.state.location;
    const key = location.state.__TSR_key;
    if (background || !key || normalizePathname(location.pathname) !== target.pathname) return;
    visits.set(JSON.stringify([activeMasterEnvironmentId, key]), {
      transient: { ...activeTransient, renamingClusterId: null },
      spaceTabOverride,
      goalBoardFace,
    });
    if (visits.size > 40) visits.delete(visits.keys().next().value ?? "");
  }, [
    router,
    activeMasterEnvironmentId,
    background,
    target.pathname,
    activeTransient,
    spaceTabOverride,
    goalBoardFace,
  ]);

  const {
    focusedUnitId,
    focusedSpaceId,
    selectedActionId,
    selectedSpaceItemId,
    clusterPage,
    renamingClusterId,
    sheetOpen,
  } = activeTransient;

  const updateTransient = (
    updater: (prev: OrbitTransientUiState) => Partial<Omit<OrbitTransientUiState, "routeKey">>,
  ) => {
    setTransientState((prev) => {
      const base =
        prev.routeKey === routeTransitionKey
          ? prev
          : createEmptyTransientUiState(routeTransitionKey);
      return { ...base, ...updater(base) };
    });
  };

  const setFocusedUnitId = (value: string | null) =>
    updateTransient(() => ({ focusedUnitId: value }));
  const setFocusedSpaceId = (value: OrbitSpaceNodeId | null) =>
    updateTransient(() => ({ focusedSpaceId: value }));
  const setSelectedActionId = (value: ActionId | null) =>
    updateTransient(() => ({ selectedActionId: value }));
  const setSelectedSpaceItemId = (value: string | null) =>
    updateTransient(() => ({ selectedSpaceItemId: value }));
  const setClusterPage = (value: number) => updateTransient(() => ({ clusterPage: value }));
  const setRenamingClusterId = (value: string | null) =>
    updateTransient(() => ({ renamingClusterId: value }));
  const setSheetOpen = (value: boolean | ((prev: boolean) => boolean)) =>
    updateTransient((prev) => ({
      sheetOpen: typeof value === "function" ? value(prev.sheetOpen) : value,
    }));
  const defaultSpaceTab: OrbitSpaceTab =
    activeSpace && !activeSpace.isLoose
      ? activeSpace.openActions.length > 0
        ? "actions"
        : activeSpace.goals.length > 0
          ? "goals"
          : "threads"
      : "actions";

  const spaceTab: OrbitSpaceTab = (() => {
    if ((level !== "space" && level !== "goal") || !activeSpace || activeSpace.isLoose) {
      return parsedSearch.tab ?? "actions";
    }
    if (
      spaceTabOverride !== null &&
      spaceTabOverride.spaceId === activeSpace.id &&
      (level === "goal" || spaceTabOverride.searchTab === parsedSearch.tab)
    ) {
      return spaceTabOverride.tab;
    }
    if (level === "space" && parsedSearch.tab) {
      return parsedSearch.tab;
    }
    return defaultSpaceTab;
  })();

  const setSpaceTab = (nextTab: OrbitSpaceTab, spaceIdOverride?: OrbitSpaceNodeId) => {
    const pid = spaceIdOverride ?? activeSpace?.id ?? null;
    if (!pid || pid === ORBIT_LOOSE_SPACE_ID) return;
    setSpaceTabOverride({
      spaceId: pid,
      tab: nextTab,
      searchTab: parsedSearch.tab,
    });
  };

  const isActionComposer =
    level === "action" && activeAction !== null && activeAction.status === "open";
  const showSheet = sheetOpen && !isActionComposer && !missingScope;

  // Keep sidebar sticky space scope aligned when navigating inside Orbit
  useEffect(() => {
    if (background || level === "action") return;
    if (activeSpace && !activeSpace.isLoose) {
      setActiveSpaceId(activeSpace.id as SpaceId);
    } else if (level === "root" || level === "cluster" || level === "loose") {
      setActiveSpaceId(null);
    }
  }, [background, level, activeSpace, setActiveSpaceId]);

  // Clear local goal board face and space tab override when router navigates to another workspace route
  const onRouterResolved = useEffectEvent((pathname: string) => {
    if (!isRecordableWorkspacePathname(pathname)) return;
    const normalized = normalizePathname(pathname);
    if (normalized !== target.pathname) {
      setGoalBoardFace(null);
    }
    const nextTarget = resolveEchoRouteTarget(normalized);
    if (
      !nextTarget ||
      nextTarget.kind !== "orbit" ||
      (nextTarget.orbitLevel !== "space" && nextTarget.orbitLevel !== "goal")
    ) {
      setSpaceTabOverride(null);
    } else if (spaceTabOverride !== null && nextTarget.spaceId !== spaceTabOverride.spaceId) {
      setSpaceTabOverride(null);
    }
  });

  useEffect(() => {
    return router.subscribe("onResolved", ({ toLocation }) => {
      onRouterResolved(toLocation.pathname);
    });
  }, [router]);

  // Measure root container via ResizeObserver + window/visualViewport resize for responsive `--u` / `.turn` / `.small`
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;

    const update = () => {
      const rect = el.getBoundingClientRect();
      const width = rect.width > 0 ? rect.width : window.innerWidth;
      const height = rect.height > 0 ? rect.height : window.innerHeight;
      if (width <= 0 || height <= 0) return;
      const next = computeOrbitMetrics(width, height);
      setMetrics((prev) =>
        Math.abs(prev.W - next.W) < 0.5 && Math.abs(prev.H - next.H) < 0.5 ? prev : next,
      );
      el.style.setProperty("--u", `${next.u.toFixed(2)}px`);
    };

    update();
    window.addEventListener("resize", update);
    const vv = window.visualViewport;
    vv?.addEventListener("resize", update);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    ro?.observe(el);
    return () => {
      window.removeEventListener("resize", update);
      vv?.removeEventListener("resize", update);
      ro?.disconnect();
    };
  }, []);

  const headlineMeasureKey = `${world.headline}\0${world.headlineLinks.length}`;

  // Measure headline & bottom composer kept boxes with skirt-compatible snapping
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el || face !== "orbit" || (level !== "root" && level !== "cluster")) {
      return;
    }

    const u = metrics.u;
    const measure = () => {
      const rootRect = el.getBoundingClientRect();
      if (rootRect.width <= 0 || rootRect.height <= 0) return;

      const rects: Array<OrbitRect> = [];
      const headlineEl = el.querySelector<HTMLElement>("[data-orbit-headline]");
      if (headlineEl) {
        const r = headlineEl.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          rects.push({
            left: r.left - rootRect.left - 6 * u,
            right: r.right - rootRect.left + 6 * u,
            top: 0,
            bottom: r.bottom - rootRect.top + 1.8 * u,
          });
        }
      }

      const composerEl = el.querySelector<HTMLElement>("[data-orbit-composer]");
      if (composerEl) {
        const r = composerEl.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          rects.push({
            left: r.left - rootRect.left - 6 * u,
            right: r.right - rootRect.left + 6 * u,
            top: r.top - rootRect.top - 7 * u,
            bottom: metrics.H,
          });
        }
      } else {
        rects.push({
          left: metrics.W / 2 - 34 * u,
          right: metrics.W / 2 + 34 * u,
          top: metrics.H - 15 * u,
          bottom: metrics.H,
        });
      }

      const footerChromeEl = el.querySelector<HTMLElement>("[data-orbit-footer-chrome]");
      if (footerChromeEl) {
        const items = footerChromeEl.querySelectorAll<HTMLElement>(
          '[data-slot="sidebar-menu-item"]',
        );
        let leftMaxRight = 0;
        let leftMinTop = metrics.H;
        let rightMinLeft = metrics.W;
        let rightMinTop = metrics.H;
        for (const item of items) {
          const r = item.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          const itemLeft = r.left - rootRect.left;
          const itemRight = r.right - rootRect.left;
          const itemTop = r.top - rootRect.top;
          if (itemLeft + r.width / 2 < metrics.W / 2) {
            leftMaxRight = Math.max(leftMaxRight, itemRight);
            leftMinTop = Math.min(leftMinTop, itemTop);
          } else {
            rightMinLeft = Math.min(rightMinLeft, itemLeft);
            rightMinTop = Math.min(rightMinTop, itemTop);
          }
        }
        if (leftMaxRight > 0) {
          rects.push({
            left: 0,
            right: leftMaxRight + 4 * u,
            top: leftMinTop - 4 * u,
            bottom: metrics.H,
          });
        }
        if (rightMinLeft < metrics.W) {
          rects.push({
            left: rightMinLeft - 4 * u,
            right: metrics.W,
            top: rightMinTop - 4 * u,
            bottom: metrics.H,
          });
        }
      }

      lastHeadlineMeasureKeyRef.current = headlineMeasureKey;
      if (rects.length > 0) {
        setKeptRects((prev) => (areRectListsEqual(prev, rects) ? prev : rects));
      }
    };

    measure();

    const headlineEl = el.querySelector<HTMLElement>("[data-orbit-headline]");
    if (headlineEl && typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(measure);
      ro.observe(headlineEl);
      return () => ro.disconnect();
    }
    return undefined;
  }, [metrics.W, metrics.H, metrics.u, level, face, headlineMeasureKey]);

  const activeKeptRects =
    face === "orbit" && (level === "root" || level === "cluster") ? keptRects : undefined;

  // Track browser fullscreen state
  useEffect(() => {
    const onFs = () => setIsFullscreen(document.fullscreenElement !== null);
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  // Navigation helpers
  const goRoot = (opts?: {
    readonly cluster?: string | undefined;
    readonly face?: OrbitFace | undefined;
    readonly board?: string | undefined;
  }) => {
    void navigate({
      to: "/echo/orbit",
      search: {
        cluster: opts?.cluster,
        face: opts?.face === "board" ? "board" : undefined,
        board: opts?.board,
      },
    });
  };

  const goSpace = (
    spaceId: OrbitSpaceNodeId,
    opts?: {
      readonly face?: OrbitFace | undefined;
      readonly board?: string | undefined;
      readonly tab?: OrbitSpaceTab | undefined;
    },
  ) => {
    if (spaceId === ORBIT_LOOSE_SPACE_ID) {
      void navigate({ to: "/echo/orbit/loose" });
      return;
    }
    void navigate({
      to: "/echo/orbit/spaces/$spaceId",
      params: { spaceId },
      search: {
        face: opts?.face === "board" ? "board" : undefined,
        board: opts?.board,
        tab: opts?.tab,
      },
    });
  };

  const goGoal = (spaceId: SpaceId, goalId: GoalId) => {
    void navigate({
      to: "/echo/orbit/spaces/$spaceId/goals/$goalId",
      params: { spaceId, goalId },
    });
  };

  const goAction = (actionId: ActionId) => {
    if (level === "action") goToAction(actionId, origin);
    else openAction(actionId, origin);
  };

  const goThread = (environmentId: EnvironmentId, threadId: ThreadId) => {
    void navigate({
      to: "/$environmentId/$threadId",
      state: threadRouteState(origin.spaceId),
      params: { environmentId, threadId },
    });
  };

  const handleSelectFace = (nextFace: OrbitFace, nextBoardSlug?: string | null) => {
    const slug =
      nextBoardSlug === undefined
        ? (parsedSearch.board ?? undefined)
        : (nextBoardSlug ?? undefined);
    if (level === "root") {
      goRoot({ face: nextFace, board: slug });
    } else if (level === "cluster" && activeCluster) {
      goRoot({ cluster: activeCluster.id, face: nextFace, board: slug });
    } else if (level === "goal" && activeGoalKey) {
      setGoalBoardFace(
        nextFace === "board"
          ? { goalKey: activeGoalKey, face: "board", board: nextBoardSlug ?? null }
          : null,
      );
    } else if (level === "space" && activeSpace && !activeSpace.isLoose) {
      goSpace(activeSpace.id as SpaceId, { face: nextFace, board: slug });
    }
  };

  const handleExitOrbit = () => {
    if (level === "action" && activeAction) {
      goToAction(activeAction.id, { ...origin, presentation: "standard" });
      return;
    }
    const dest = dashboardPathForOrbitTarget(target, boardSlug ?? parsedSearch.board);
    void navigate({ href: dest });
  };

  const handleToggleFullscreen = () => {
    if (typeof document === "undefined") return;
    if (document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => {});
    } else {
      void document.documentElement.requestFullscreen?.().catch(() => {});
    }
  };

  const handleCalm = () => {
    setSheetOpen(false);
    setRenamingClusterId(null);
    setFocusedUnitId(null);
    setFocusedSpaceId(null);
    setSelectedActionId(null);
    setSelectedSpaceItemId(null);
  };

  const handleSelectHeadlineLink = (link: OrbitHeadlineLink) => {
    // Focus the space (even if inside a cluster) and select this action
    const parentCluster = world.clusters.find((c) =>
      c.spaces.includes(link.spaceNodeId as SpaceId),
    );
    const targetUnitId = level === "root" && parentCluster ? parentCluster.id : link.spaceNodeId;
    setFocusedUnitId(targetUnitId);
    setFocusedSpaceId(link.spaceNodeId);
    setSelectedActionId(link.actionId);
  };

  const isClusterFocused =
    focusedUnitId !== null && world.clusters.some((c) => c.id === focusedUnitId);

  // Derive focused suggestion for OrbitComposer's `#obAbove` bar
  const focusedActionModel: OrbitActionModel | null = (() => {
    if (selectedActionId) {
      return world.openActions.find((a) => a.id === selectedActionId) ?? null;
    }
    if (
      (level === "space" || level === "loose") &&
      activeSpace &&
      selectedSpaceItemId?.startsWith("action:")
    ) {
      const aid = selectedSpaceItemId.slice("action:".length);
      return activeSpace.openActions.find((a) => a.id === aid) ?? null;
    }
    if (focusedSpaceId && !isClusterFocused) {
      const p = world.spacesById.get(focusedSpaceId);
      return p?.openActions[0] ?? null;
    }
    return null;
  })();

  const focusedCheckModel: OrbitCheckModel | null = (() => {
    if (level === "goal" && activeGoal && selectedSpaceItemId?.startsWith("check:")) {
      const cid = selectedSpaceItemId.slice("check:".length);
      return activeGoal.checks.find((c) => c.id === cid) ?? null;
    }
    return null;
  })();

  const focusedThreadModel: OrbitThreadModel | null = (() => {
    if (
      (level === "space" || level === "loose") &&
      activeSpace &&
      selectedSpaceItemId?.startsWith("thread:")
    ) {
      const tKey = selectedSpaceItemId.slice("thread:".length);
      return activeSpace.allThreads.find((t) => t.key === tKey) ?? null;
    }
    return null;
  })();

  // Comprehensive Orbit keyboard navigation & shortcuts
  const onWindowKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (shouldIgnoreEchoKey(event)) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;

    const key = event.key;

    // When rising Orchestrator sheet is open: allow ONLY Escape (if no nested popup), C, and /
    if (showSheet) {
      if (key === "Escape") {
        if (
          typeof document !== "undefined" &&
          document.querySelector(SHEET_NESTED_OVERLAY_SELECTOR) !== null
        ) {
          return;
        }
        event.preventDefault();
        setSheetOpen(false);
        return;
      }
      if (isEditableOrModalActive(event.target)) return;
      if (key === "c" || key === "C") {
        event.preventDefault();
        setSheetOpen(false);
        return;
      }
      if (key === "/") {
        event.preventDefault();
        setFocusInputNonce((n) => n + 1);
        return;
      }
      return;
    }

    // Escape navigation hierarchy
    if (key === "Escape") {
      if (isEditableOrModalActive(event.target)) return;
      // Let BoardView's Escape listener exit edit mode instead of kicking back to Overview
      if (face === "board" && boardEditing) {
        return;
      }
      event.preventDefault();
      if (renamingClusterId) {
        setRenamingClusterId(null);
        return;
      }
      if (ambientActive && !isActionComposer) {
        setDismissAmbientNonce((n) => n + 1);
        return;
      }
      if (focusedUnitId || focusedSpaceId || selectedActionId || selectedSpaceItemId) {
        setFocusedUnitId(null);
        setFocusedSpaceId(null);
        setSelectedActionId(null);
        setSelectedSpaceItemId(null);
        return;
      }
      if (face === "board") {
        handleSelectFace("orbit");
        return;
      }
      if (level === "action") {
        leaveAction(origin, !actionQueue.available);
        return;
      }
      if (level === "goal" && activeSpace && !activeSpace.isLoose) {
        setSpaceTab("goals", activeSpace.id);
        goSpace(activeSpace.id as SpaceId);
        return;
      }
      if (level === "cluster" || level === "space" || level === "loose") {
        goRoot();
        return;
      }
      return;
    }

    if (isEditableOrModalActive(event.target)) return;

    // V: exit Orbit back to matching Dashboard view
    if (key === "v" || key === "V") {
      event.preventDefault();
      handleExitOrbit();
      return;
    }

    // W: toggle Overview <-> Board face
    if (missingScope) return;
    if ((key === "w" || key === "W") && canBoard) {
      event.preventDefault();
      handleSelectFace(face === "orbit" ? "board" : "orbit");
      return;
    }

    // F: toggle fullscreen
    if (key === "f" || key === "F") {
      event.preventDefault();
      handleToggleFullscreen();
      return;
    }

    // C: toggle rising Orchestrator conversation sheet
    if (key === "c" || key === "C") {
      if (!isActionComposer) {
        event.preventDefault();
        setSheetOpen((prev) => !prev);
      }
      return;
    }

    // Open actions own their answer and question shortcuts.
    if (key === "/" && !isActionComposer) {
      event.preventDefault();
      setFocusInputNonce((n) => n + 1);
      return;
    }

    // J / K: next / previous open Action (ignored on Board face; scoped cleanly per level)
    if (key === "j" || key === "J" || key === "k" || key === "K") {
      if (face === "board") return;
      const dir = key === "j" || key === "J" ? 1 : -1;

      if (level === "action") {
        const ids = actionQueue.actions;
        const index = ids.findIndex((item) => item.id === activeAction?.id);
        if (index < 0 || ids.length < 2) return;
        event.preventDefault();
        goAction(ids[(index + dir + ids.length) % ids.length]!.id);
        return;
      }

      const scopeIds = new Set(actionQueue.actions.map((action) => action.id));
      const scopeActions = world.openActions.filter((model) => scopeIds.has(model.id));
      if (!scopeActions.length) return;
      event.preventDefault();

      const curIdx = selectedActionId
        ? scopeActions.findIndex((a) => a.id === selectedActionId)
        : -1;
      const nextIdx =
        curIdx < 0
          ? dir === 1
            ? 0
            : scopeActions.length - 1
          : (curIdx + dir + scopeActions.length) % scopeActions.length;
      const nextAction = scopeActions[nextIdx];
      if (!nextAction) return;

      if (level === "root" || level === "cluster") {
        const parentCluster = world.clusters.find((c) =>
          c.spaces.includes(nextAction.spaceNodeId as SpaceId),
        );
        setFocusedUnitId(
          level === "root" && parentCluster ? parentCluster.id : nextAction.spaceNodeId,
        );
        setFocusedSpaceId(nextAction.spaceNodeId);
        setSelectedActionId(nextAction.id);
      } else if (level === "space") {
        setSpaceTab("actions");
        setSelectedActionId(nextAction.id);
        setSelectedSpaceItemId(`action:${nextAction.id}`);
      } else if (level === "goal") {
        setSelectedActionId(nextAction.id);
        let matchingCheck: OrbitCheckModel | null = null;
        if (activeGoal) {
          if (nextAction.checkId) {
            matchingCheck = activeGoal.checks.find((c) => c.id === nextAction.checkId) ?? null;
          }
          if (!matchingCheck) {
            matchingCheck = activeGoal.checks.find((c) => c.actionId === nextAction.id) ?? null;
          }
        }
        setSelectedSpaceItemId(
          matchingCheck ? `check:${matchingCheck.id}` : `action:${nextAction.id}`,
        );
      } else if (level === "loose") {
        setSelectedActionId(nextAction.id);
        setSelectedSpaceItemId(`action:${nextAction.id}`);
      }
      return;
    }

    // Arrow keys: spatial neighbor navigation on Root & Cluster galaxy canvas
    if (
      (level === "root" || level === "cluster") &&
      face === "orbit" &&
      (key === "ArrowLeft" || key === "ArrowRight" || key === "ArrowUp" || key === "ArrowDown")
    ) {
      const laid = laidRef.current;
      if (!laid || laid.units.length === 0) return;
      event.preventDefault();
      const dx = key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0;
      const dy = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : 0;
      const neighbor = findSpatialNeighbor(laid.units, focusedUnitId, dx, dy);
      if (neighbor) {
        const leadMember = neighbor.visibleMembers[0]?.spaceId ?? null;
        setFocusedUnitId(neighbor.id);
        setFocusedSpaceId(leadMember);
        if (neighbor.kind === "cluster") {
          setSelectedActionId(null);
        } else {
          const p = leadMember ? world.spacesById.get(leadMember) : null;
          setSelectedActionId(p?.openActions[0]?.id ?? null);
        }
      }
      return;
    }

    // Enter: activate focused item on Root/Cluster/Space/Goal/Loose views
    if (key === "Enter" && face === "orbit") {
      if (isInteractiveEnterTarget(event.target)) {
        return;
      }

      if (level === "root" || level === "cluster") {
        const focusedIsCluster =
          focusedUnitId !== null && world.clusters.some((c) => c.id === focusedUnitId);

        if (selectedActionId) {
          event.preventDefault();
          goAction(selectedActionId);
          return;
        }
        if (focusedIsCluster && focusedUnitId) {
          event.preventDefault();
          goRoot({ cluster: focusedUnitId });
          return;
        }
        if (focusedSpaceId) {
          event.preventDefault();
          goSpace(focusedSpaceId);
          return;
        }

        // Calm Root / Cluster: 1st Enter focuses the lead open Action, 2nd Enter opens it
        const leadAction =
          level === "cluster" && activeCluster
            ? (() => {
                const memberSet = new Set<OrbitSpaceNodeId>(activeCluster.spaces);
                return world.openActions.find((a) => memberSet.has(a.spaceNodeId)) ?? null;
              })()
            : (world.openActions[0] ?? null);
        if (leadAction) {
          event.preventDefault();
          const parentCluster = world.clusters.find((c) =>
            c.spaces.includes(leadAction.spaceNodeId as SpaceId),
          );
          setFocusedUnitId(
            level === "root" && parentCluster ? parentCluster.id : leadAction.spaceNodeId,
          );
          setFocusedSpaceId(leadAction.spaceNodeId);
          setSelectedActionId(leadAction.id);
        }
        return;
      }

      if (level === "space" || level === "goal" || level === "loose") {
        if (focusedActionModel) {
          event.preventDefault();
          goAction(focusedActionModel.id);
        } else if (focusedCheckModel) {
          if (focusedCheckModel.actionId) {
            event.preventDefault();
            goAction(focusedCheckModel.actionId);
          } else if (focusedCheckModel.linkedThreadIds[0]) {
            event.preventDefault();
            goThread(
              focusedCheckModel.linkedThreadIds[0].environmentId,
              focusedCheckModel.linkedThreadIds[0].threadId,
            );
          }
        } else if (focusedThreadModel) {
          event.preventDefault();
          if (focusedThreadModel.actionId) {
            goAction(focusedThreadModel.actionId);
          } else {
            goThread(focusedThreadModel.environmentId, focusedThreadModel.threadId);
          }
        }
      }
    }
  });

  useEffect(() => {
    if (background) return;
    window.addEventListener("keydown", onWindowKeyDown);
    return () => window.removeEventListener("keydown", onWindowKeyDown);
  }, [background]);

  const boardScopeSpaceId: SpaceId | null =
    (level === "space" || level === "goal") && activeSpace && !activeSpace.isLoose
      ? (activeSpace.id as SpaceId)
      : null;

  const isInitialUnavailable = !state.hydrated && state.status === "unavailable";

  if (isInitialLoading) {
    return (
      <div
        ref={rootRef}
        data-echo-orbit-view=""
        data-orbit-level={level}
        data-orbit-face={face}
        data-orbit-loading=""
        className={cn(
          "ob-root flex items-center justify-center",
          metrics.turn && "turn",
          metrics.small && "small",
          isFullscreen && "fs",
        )}
      >
        <WorkspaceLoadingIndicator />
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      data-echo-orbit-view=""
      data-orbit-level={level}
      data-orbit-face={face}
      className={cn(
        "ob-root",
        metrics.turn && "turn",
        metrics.small && "small",
        isFullscreen && "fs",
        face === "board" && "board-mode",
        showSheet && "is-chat-open",
      )}
    >
      <OrbitTopBar
        world={world}
        metrics={metrics}
        level={level}
        face={face}
        boardSlug={boardSlug}
        activeCluster={activeCluster}
        activeSpace={activeSpace}
        settingsSpace={
          (activeSpace ?? (focusedSpaceId ? world.spacesById.get(focusedSpaceId) : null))?.record ??
          null
        }
        renamingClusterId={renamingClusterId}
        isFullscreen={isFullscreen}
        chatOpen={showSheet}
        onCloseChat={() => setSheetOpen(false)}
        onGoRoot={() => goRoot()}
        onCalm={handleCalm}
        onGoCluster={(cid) => goRoot({ cluster: cid })}
        onGoSpace={(pid) => {
          if (level === "goal" && pid === activeSpace?.id) {
            setSpaceTab("goals", pid);
          }
          goSpace(pid);
        }}
        onSelectFace={handleSelectFace}
        onStartRenameCluster={setRenamingClusterId}
        onToggleFullscreen={handleToggleFullscreen}
        onExitOrbit={handleExitOrbit}
      />

      {!isInitialUnavailable ? (
        <div className="pointer-events-none absolute inset-x-0 top-[var(--workspace-topbar-height,52px)] z-30 [&>*]:pointer-events-auto">
          <EchoOfflineBanner />
        </div>
      ) : null}

      {/* Main workspace body */}
      <main className="ob-main" inert={showSheet}>
        {isInitialUnavailable ? (
          <div className="ob-empty-root" data-orbit-unavailable="">
            <Empty className="max-w-lg">
              <EmptyHeader>
                <EmptyTitle>
                  {activeMasterEnvironmentId === null
                    ? "No Echo Master connected"
                    : `${activeMasterLabel} is unreachable`}
                </EmptyTitle>
                <EmptyDescription>
                  {error ??
                    "Echo couldn't reach your Master server yet. Retry or choose another Master."}
                </EmptyDescription>
              </EmptyHeader>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button size="sm" onClick={() => void retryConnection()}>
                  <RefreshCwIcon className="size-3.5" />
                  <span>Retry</span>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void navigate({ to: "/settings/connections" })}
                >
                  <ServerIcon className="size-3.5" />
                  <span>Choose Master</span>
                </Button>
              </div>
            </Empty>
          </div>
        ) : face === "board" && canBoard ? (
          <div className="ob-board-host" data-orbit-board-face="">
            <BoardActionContext value={{ origin, actions: actionQueue.actions }}>
              <BoardView
                spaceId={boardScopeSpaceId}
                boardSlug={boardSlug}
                embeddedInOrbit
                onSelectBoardSlug={(slug) => handleSelectFace("board", slug)}
                onAskOrchestrator={() => setSheetOpen(true)}
              />
            </BoardActionContext>
          </div>
        ) : level === "root" && world.isEmptyRoot ? (
          <div className="ob-empty-root" data-orbit-empty-root="">
            <Empty className="max-w-lg">
              <EmptyHeader>
                <EmptyTitle>Echo is ready on {world.masterEnvName}.</EmptyTitle>
                <EmptyDescription>
                  Create a space to group repositories, define goals with verifiable checks, and let
                  the orchestrator keep everything moving in orbit.
                </EmptyDescription>
              </EmptyHeader>
              <Button size="sm" onClick={() => setCreateSpaceOpen(true)}>
                <FolderPlusIcon className="size-4" />
                <span>New space</span>
              </Button>
            </Empty>
          </div>
        ) : level === "root" || level === "cluster" ? (
          <OrbitCanvas
            world={world}
            metrics={metrics}
            level={level}
            clusterId={activeCluster?.id ?? null}
            clusterPage={clusterPage}
            onChangeClusterPage={setClusterPage}
            focusedUnitId={focusedUnitId}
            focusedSpaceId={focusedSpaceId}
            selectedActionId={selectedActionId}
            renamingClusterId={renamingClusterId}
            onFocusChange={(uid, pid, aid) => {
              setFocusedUnitId(uid);
              setFocusedSpaceId(pid);
              setSelectedActionId(aid ?? null);
            }}
            onOpenSpace={(pid) => goSpace(pid)}
            onOpenAction={(aid) => goAction(aid)}
            onOpenThread={(envId, tid) => goThread(envId, tid)}
            onOpenCluster={(cid) => goRoot({ cluster: cid })}
            onStartRenameCluster={setRenamingClusterId}
            onSelectHeadlineLink={handleSelectHeadlineLink}
            onLaidChange={(nextLaid) => {
              laidRef.current = nextLaid;
            }}
            keptRects={activeKeptRects}
            highlightedSpaceIds={
              ambientHighlightedSpaces.size > 0 ? ambientHighlightedSpaces : undefined
            }
          />
        ) : level === "space" || level === "goal" || level === "loose" ? (
          <OrbitSpaceView
            world={world}
            metrics={metrics}
            level={level}
            space={activeSpace}
            goal={activeGoal}
            tab={spaceTab}
            onTabChange={setSpaceTab}
            selectedItemId={selectedSpaceItemId}
            onSelectItem={(id) => {
              setSelectedSpaceItemId(id);
              if (!id || !id.startsWith("action:")) {
                setSelectedActionId(null);
              }
            }}
            onOpenAction={(aid) => goAction(aid)}
            onOpenGoal={(pid, gid) => goGoal(pid, gid)}
            onBackToSpace={(pid) => {
              setSpaceTab("goals", pid);
              goSpace(pid);
            }}
            onOpenThread={(envId, tid) => goThread(envId, tid)}
          />
        ) : (
          <OrbitActionStage
            action={activeAction}
            world={world}
            metrics={metrics}
            background={background}
            onOpenSpace={(pid) => goSpace(pid)}
            onOpenGoal={(pid, gid) => goGoal(pid, gid)}
            onOpenThread={(envId, tid) => goThread(envId, tid)}
          />
        )}
      </main>

      {/* Floating bottom composer & unboxed two-step Orchestrator conversation */}
      {!missingScope && !isActionComposer && (
        <OrbitComposer
          level={level}
          face={face}
          metrics={metrics}
          spaces={world.spaces}
          activeSpace={activeSpace}
          activeAction={activeAction}
          background={background}
          sheetOpen={sheetOpen}
          onSheetOpenChange={setSheetOpen}
          focusedAction={focusedActionModel}
          focusedCheck={focusedCheckModel}
          focusedThread={focusedThreadModel}
          focusInputNonce={focusInputNonce}
          onOpenAction={(aid) => goAction(aid)}
          onOpenSpace={(pid) => goSpace(pid)}
          onOpenThread={(envId, tid) => goThread(envId, tid)}
          onAmbientStateChange={(active, ids) => {
            setAmbientActive(active);
            setAmbientHighlightedSpaces(ids);
          }}
          dismissAmbientNonce={dismissAmbientNonce}
        />
      )}

      {/* Native T3 Code sidebar footer utility icons (Settings, PRs, Issues, Usage, Updates) */}
      <div className="ob-footer-chrome" data-orbit-footer-chrome="">
        <SidebarChromeFooter />
      </div>

      <CreateSpaceDialog
        open={createSpaceOpen}
        onOpenChange={setCreateSpaceOpen}
        onCreated={(space) => {
          goSpace(space.id);
        }}
      />
    </div>
  );
}
