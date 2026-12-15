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
import { useMatches, useNavigate, useRouterState } from "@tanstack/react-router";
import { FolderPlusIcon, RefreshCwIcon, ServerIcon } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { EchoOfflineBanner, useEcho } from "../EchoProvider";
import { AutomationStatusBanner } from "../orchestrator/AutomationControls";
import { useBoardEditing } from "../boards/BoardEditTools";
import { BoardView } from "../boards/BoardView";
import { CreateSpaceDialog } from "../components/CreateSpaceDialog";
import { ActionTitleMenu, GoalTitleMenu } from "../components/TitleMenus";
import { OrchestratorSpaceSwitcher } from "../orchestrator/OrchestratorSpaceSwitcher";
import { WorkspaceLoadingIndicator } from "../components/WorkspaceLoadingIndicator";
import {
  isEditableOrModalActive,
  isInteractiveEnterTarget,
  shouldIgnoreEchoKey,
} from "../echoKeys";
import {
  dashboardPathForOrbitTarget,
  orchestratorDestination,
  orbitOverviewDestination,
  normalizePathname,
  serializeRouteSearch,
  useBackgroundRouteStore,
  type EchoOrbitRouteTarget,
} from "../routes/echoRoutes";
import { useOrbitLayoutStore } from "../stores/useOrbitLayoutStore";
import { useOrchestratorPanelStore } from "../stores/orchestratorPanelStore";
import { clusterScope } from "../stores/spaceGroups";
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
import { requestComposerEntry } from "../orchestrator/composerEntry";
import { OrbitComposer } from "./OrbitComposer";
import { SpaceView } from "./SpaceView";
import {
  OrbitBreadcrumbs,
  OrbitTopBar,
  OrbitWindowControls,
  type OrbitTopBarProps,
} from "./OrbitTopBar";
import { OrchestratorView } from "../orchestrator/OrchestratorView";
import {
  CLUSTER_PAGE_SIZE,
  computeOrbitMetrics,
  findSpatialNeighbor,
  orbitUnitIds,
} from "./orbitEngine";
import { buildOrbitWorldModel } from "./orbitSelectors";
import {
  resolveOrbitTransient,
  resolveOrbitVisitDraft,
  type OrbitVisitDraft,
  type OrbitVisitRecord,
} from "./orbitNavigation";
import {
  ORBIT_LOOSE_SPACE_ID,
  type OrbitActionModel,
  type OrbitCheckModel,
  type OrbitCluster,
  type OrbitFace,
  type OrbitLaidResult,
  type OrbitLevel,
  type OrbitMetrics,
  type OrbitSpaceNodeId,
  type OrbitSpaceTab,
  type OrbitRect,
  type OrbitThreadModel,
} from "./orbitTypes";

declare module "@tanstack/react-router" {
  interface HistoryState {
    echoOrbitConversation?: true;
  }
}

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
  readonly conversationOpen: boolean;
}

interface SpaceTabOverride {
  readonly spaceId: OrbitSpaceNodeId;
  readonly tab: OrbitSpaceTab;
  readonly searchTab: OrbitSpaceTab | null;
}

type OrbitVisit = OrbitVisitRecord<OrbitTransientUiState, SpaceTabOverride, GoalBoardFaceState>;
type OrbitVisitState = OrbitVisitDraft<OrbitTransientUiState, SpaceTabOverride, GoalBoardFaceState>;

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
    conversationOpen: false,
  };
}

const CONVERSATION_OVERLAY_SELECTOR =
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
 * unassigned work at Root, and embedded Board faces (`?face=board`), plus floating bottom
 * composer and full Orchestrator conversation.
 *
 */
interface OrbitViewProps {
  readonly target: EchoOrbitRouteTarget;
  readonly background?: boolean;
}

export function OrbitView(props: OrbitViewProps) {
  const { state, activeHostEnvironmentId } = useEcho();
  const masterId = state.hydrated ? activeHostEnvironmentId : null;
  const surface = props.target.orbitLevel === "action" ? "action" : "workspace";
  return <OrbitContent key={JSON.stringify([masterId, surface])} {...props} />;
}

function OrbitContent({ target, background = false }: OrbitViewProps) {
  const {
    state,
    isInitialLoading,
    error,
    activeHostEnvironmentId,
    activeHostLabel,
    retryConnection,
  } = useEcho();
  const navigate = useNavigate();
  const t3Threads = useT3ThreadShells();
  const t3Projects = useT3Projects();

  const clusters = useOrbitLayoutStore((s) => s.clusters);
  const openAction = useOpenAction();
  const goToAction = useNavigateAction();
  const leaveAction = useLeaveAction();
  const actionOrigin = useActionOrigin();
  const setActiveSpaceId = useSidebarScopeStore((s) => s.setActiveSpaceId);
  const { editing: boardEditing } = useBoardEditing();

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

  // Track the committed location matching this Orbit pathname so same-pathname
  // navigations and history back/forward restore per-entry visits without clobbering
  // outgoing state or reacting while Orbit sits inert behind Settings/Usage modals.
  const shownLocation = useRouterState({
    select: (routerState) => {
      if (background) return null;
      const resolved = routerState.resolvedLocation;
      if (resolved && normalizePathname(resolved.pathname) === target.pathname) {
        return resolved;
      }
      return normalizePathname(routerState.location.pathname) === target.pathname
        ? routerState.location
        : null;
    },
  });
  const historyKey = shownLocation?.state.__TSR_key ?? null;
  const visitStorageKey = historyKey ? JSON.stringify([activeHostEnvironmentId, historyKey]) : null;
  const entryKey =
    visitStorageKey ??
    (shownLocation
      ? JSON.stringify([
          "href",
          activeHostEnvironmentId,
          shownLocation.href,
          shownLocation.state.echoOrbitConversation === true,
        ])
      : null);
  const liveConversationEntry = shownLocation?.state.echoOrbitConversation === true;
  const savedVisit =
    !background && visitStorageKey !== null ? visits.get(visitStorageKey) : undefined;
  const [visitState, setVisitState] = useState<OrbitVisitState>(() => ({
    entryKey,
    transient: savedVisit?.transient ?? null,
    spaceTabOverride: savedVisit?.spaceTabOverride ?? null,
    goalBoardFace: savedVisit?.goalBoardFace ?? null,
    conversationEntry: savedVisit ? savedVisit.conversationEntry : liveConversationEntry,
  }));
  const activeVisitDraft = resolveOrbitVisitDraft({
    current: visitState,
    entryKey,
    savedVisit,
    liveConversationEntry,
    background,
  });
  const { spaceTabOverride, goalBoardFace, conversationEntry } = activeVisitDraft;
  // Build derived world model
  const world = buildOrbitWorldModel(state, t3Threads, t3Projects, clusters);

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

  // Groups are in outline order, and each includes all its descendant Spaces.
  // Stop at the current group even when a subgroup contains every one of its members.
  const pathSpaceId = activeSpace?.record?.id ?? activeCluster?.spaces[0];
  const parentClusters: OrbitCluster[] = [];
  if (pathSpaceId) {
    for (const group of world.clusters) {
      if (group.id === activeCluster?.id) break;
      if (group.spaces.includes(pathSpaceId)) parentClusters.push(group);
    }
  }
  const clusterOrder = useOrbitLayoutStore((s) =>
    activeCluster && s.layoutMode === "order"
      ? s.orderByScope[clusterScope(activeCluster.id)]
      : undefined,
  );

  const activeGoal =
    level === "goal" && target.goalId && activeSpace
      ? (activeSpace.goals.find((g) => g.id === target.goalId) ?? null)
      : null;
  const goalRecord = activeGoal && state.goals.get(activeGoal.id);

  const origin: ActionOrigin =
    level === "action"
      ? (actionOrigin ?? actionOriginForLink(state, activeAction, "orbit", activeHostEnvironmentId))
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
          masterId: activeHostEnvironmentId,
        };
  const sourceQueue = selectActionQueue(state, origin, world.clusters);
  const actionQueue = {
    ...sourceQueue,
    actions: useOrderedActions(sourceQueue.actions, origin.spaceId),
  };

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
    (level === "root" || level === "cluster" || level === "space" || level === "goal");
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
  const activeTransient = resolveOrbitTransient({
    draftTransient: activeVisitDraft.transient,
    routeKey: routeTransitionKey,
    conversationEntry,
    createEmpty: createEmptyTransientUiState,
  });

  // Reset the local draft as the entry changes, before any child can commit
  // the outgoing visit's state under the new history key.
  if (
    !background &&
    entryKey !== null &&
    (visitState.entryKey !== entryKey || visitState.transient?.routeKey !== routeTransitionKey)
  ) {
    setVisitState({ ...activeVisitDraft, transient: activeTransient });
  }

  useLayoutEffect(() => {
    if (background || visitStorageKey === null || isInitialLoading) return;
    visits.delete(visitStorageKey);
    visits.set(visitStorageKey, {
      transient: { ...activeTransient, renamingClusterId: null },
      spaceTabOverride,
      goalBoardFace,
      conversationEntry,
    });
    if (visits.size > 40) visits.delete(visits.keys().next().value ?? "");
  }, [
    background,
    visitStorageKey,
    isInitialLoading,
    activeTransient,
    spaceTabOverride,
    goalBoardFace,
    conversationEntry,
  ]);

  const {
    focusedUnitId,
    focusedSpaceId,
    selectedActionId,
    selectedSpaceItemId,
    clusterPage,
    renamingClusterId,
    conversationOpen,
  } = activeTransient;

  const updateVisit = (
    updater: (base: {
      readonly transient: OrbitTransientUiState;
      readonly spaceTabOverride: SpaceTabOverride | null;
      readonly goalBoardFace: GoalBoardFaceState | null;
      readonly conversationEntry: boolean;
    }) => {
      readonly transient?: OrbitTransientUiState;
      readonly spaceTabOverride?: SpaceTabOverride | null;
      readonly goalBoardFace?: GoalBoardFaceState | null;
      readonly conversationEntry?: boolean;
    },
  ) => {
    setVisitState((prev) => {
      const draft = resolveOrbitVisitDraft({
        current: prev,
        entryKey,
        savedVisit,
        liveConversationEntry,
        background,
      });
      const baseTransient = resolveOrbitTransient({
        draftTransient: draft.transient,
        routeKey: routeTransitionKey,
        conversationEntry: draft.conversationEntry,
        createEmpty: createEmptyTransientUiState,
      });
      const next = updater({
        transient: baseTransient,
        spaceTabOverride: draft.spaceTabOverride,
        goalBoardFace: draft.goalBoardFace,
        conversationEntry: draft.conversationEntry,
      });
      return {
        entryKey: draft.entryKey,
        transient: next.transient ?? baseTransient,
        spaceTabOverride:
          next.spaceTabOverride !== undefined ? next.spaceTabOverride : draft.spaceTabOverride,
        goalBoardFace: next.goalBoardFace !== undefined ? next.goalBoardFace : draft.goalBoardFace,
        conversationEntry: next.conversationEntry ?? draft.conversationEntry,
      };
    });
  };

  const updateTransient = (
    updater: (prev: OrbitTransientUiState) => Partial<Omit<OrbitTransientUiState, "routeKey">>,
  ) =>
    updateVisit((base) => ({
      transient: { ...base.transient, ...updater(base.transient) },
    }));

  const setGoalBoardFace = (nextFace: GoalBoardFaceState | null) =>
    updateVisit(() => ({ goalBoardFace: nextFace }));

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
  const setConversationOpen = (value: boolean | ((prev: boolean) => boolean)) =>
    updateVisit((base) => {
      const nextOpen = typeof value === "function" ? value(base.transient.conversationOpen) : value;
      return {
        transient: { ...base.transient, conversationOpen: nextOpen },
        conversationEntry: nextOpen ? base.conversationEntry : false,
      };
    });
  const closeConversation = () => setConversationOpen(false);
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

  const setSpaceTab = (nextTab: OrbitSpaceTab) => {
    const pid = activeSpace?.id;
    if (!pid || pid === ORBIT_LOOSE_SPACE_ID) return;
    updateVisit(() => ({
      spaceTabOverride: {
        spaceId: pid,
        tab: nextTab,
        searchTab: parsedSearch.tab,
      },
    }));
  };

  const isActionComposer =
    level === "action" && activeAction !== null && activeAction.status === "open";
  const editingBoard = face === "board" && boardEditing;
  const showComposer = !missingScope && !isActionComposer && !editingBoard;
  const showConversation = conversationOpen && showComposer;

  // Keep sidebar sticky space scope aligned when navigating inside Orbit
  useEffect(() => {
    if (background || level === "action") return;
    if (activeSpace && !activeSpace.isLoose) {
      setActiveSpaceId(activeSpace.id as SpaceId);
    } else if (level === "root" || level === "cluster" || level === "loose") {
      setActiveSpaceId(null);
    }
  }, [background, level, activeSpace, setActiveSpaceId]);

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
    if (
      !el ||
      !showComposer ||
      showConversation ||
      face !== "orbit" ||
      (level !== "root" && level !== "cluster")
    ) {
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

    const observer = new ResizeObserver(measure);
    for (const element of el.querySelectorAll("[data-orbit-headline], [data-orbit-composer]")) {
      observer.observe(element);
    }
    return () => observer.disconnect();
  }, [
    metrics.W,
    metrics.H,
    metrics.u,
    level,
    face,
    headlineMeasureKey,
    showConversation,
    showComposer,
  ]);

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
        // A Goal and its parent are separate history entries. Carry the tab to the
        // destination so the parent opens on Goals for every return path.
        tab: opts?.tab ?? (level === "goal" && spaceId === activeSpace?.id ? "goals" : undefined),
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

  const conversationScope = activeSpace?.record?.id ?? activeAction?.spaceId ?? null;
  function switchConversation(spaceId: SpaceId | null) {
    const state = { echoOrbitConversation: true } as const;
    if (spaceId === null) void navigate({ to: "/echo/orbit", search: {}, state });
    else
      void navigate({ to: "/echo/orbit/spaces/$spaceId", params: { spaceId }, search: {}, state });
  }
  const handleExitOrbit = () => {
    if (showConversation) {
      void navigate(orchestratorDestination(conversationScope));
      return;
    }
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
    updateVisit((base) => ({
      transient: {
        ...base.transient,
        conversationOpen: false,
        renamingClusterId: null,
        focusedUnitId: null,
        focusedSpaceId: null,
        selectedActionId: null,
        selectedSpaceItemId: null,
      },
      conversationEntry: false,
    }));
  };

  const openBreadcrumbRoot = () => {
    if (level === "root" && face === "orbit" && liveMatchSearchStr === "") {
      if (showConversation) closeConversation();
      else handleCalm();
      return;
    }
    void navigate(orbitOverviewDestination(null));
  };

  const openBreadcrumbSpace = (spaceId: OrbitSpaceNodeId) => {
    if (spaceId === ORBIT_LOOSE_SPACE_ID) {
      if (level === "loose") handleCalm();
      else goSpace(spaceId);
      return;
    }
    if (
      level === "space" &&
      activeSpace?.id === spaceId &&
      face === "orbit" &&
      liveMatchSearchStr === ""
    ) {
      if (showConversation) closeConversation();
      else handleCalm();
      return;
    }
    goSpace(spaceId);
  };

  const focusAction = (spaceId: OrbitSpaceNodeId, actionId: ActionId) => {
    const unitId =
      spaceId === ORBIT_LOOSE_SPACE_ID
        ? spaceId
        : (world.clusters.find(
            (c) => c.parentId === activeCluster?.id && c.spaces.includes(spaceId),
          )?.id ?? spaceId);
    if (activeCluster) {
      const position = orbitUnitIds(world, activeCluster.id, clusterOrder).indexOf(unitId);
      if (position >= 0) setClusterPage(Math.floor(position / CLUSTER_PAGE_SIZE));
    }
    setFocusedUnitId(unitId);
    setFocusedSpaceId(spaceId);
    setSelectedActionId(actionId);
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
    if (!isEditableOrModalActive(event.target)) {
      if (key === "f" || key === "F") {
        event.preventDefault();
        handleToggleFullscreen();
        return;
      }
      if (key === "v" || key === "V") {
        event.preventDefault();
        handleExitOrbit();
        return;
      }
    }

    // Let nested menus and sheets dismiss before closing the panel or conversation.
    if (showConversation) {
      if (key === "Escape") {
        if (
          typeof document !== "undefined" &&
          document.querySelector(CONVERSATION_OVERLAY_SELECTOR) !== null
        ) {
          return;
        }
        event.preventDefault();
        const panels = useOrchestratorPanelStore.getState();
        const scope = conversationScope ?? "root";
        const panel = panels.panelsByScope[scope];
        if (panels.hostEnvironmentId === activeHostEnvironmentId && panel?.open) {
          if (panel.maximized) panels.setScopeMaximized(scope, false);
          else panels.closeScopePanel(scope);
          return;
        }
        setConversationOpen(false);
        return;
      }
      if (isEditableOrModalActive(event.target)) return;
      if (key === "c" || key === "C") {
        event.preventDefault();
        setConversationOpen(false);
        return;
      }
      if (key === "/") {
        event.preventDefault();
        useOrchestratorPanelStore.getState().requestFocusComposer();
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
        goSpace(activeSpace.id as SpaceId);
        return;
      }
      if (level === "cluster" || level === "space" || level === "loose") {
        goRoot({ cluster: parentClusters.at(-1)?.id });
        return;
      }
      return;
    }

    if (isEditableOrModalActive(event.target)) return;

    // W: toggle Overview <-> Board face
    if (missingScope) return;
    if ((key === "w" || key === "W") && canBoard) {
      event.preventDefault();
      handleSelectFace(face === "orbit" ? "board" : "orbit");
      return;
    }

    // C: toggle the Orchestrator conversation
    if (key === "c" || key === "C") {
      if (showComposer) {
        event.preventDefault();
        setConversationOpen((prev) => !prev);
      }
      return;
    }

    // Open actions own their answer and question shortcuts.
    if (key === "/" && showComposer) {
      event.preventDefault();
      requestComposerEntry(activeHostEnvironmentId, conversationScope);
      setConversationOpen(true);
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
        focusAction(nextAction.spaceNodeId, nextAction.id);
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
        if (selectedActionId) {
          event.preventDefault();
          goAction(selectedActionId);
          return;
        }
        if (isClusterFocused && focusedUnitId) {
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
          focusAction(leadAction.spaceNodeId, leadAction.id);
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

  const footer = (
    <div className="ob-footer-chrome" data-orbit-footer-chrome="">
      <SidebarChromeFooter />
    </div>
  );
  const header = {
    world,
    metrics,
    level,
    face,
    boardSlug,
    activeCluster,
    parentClusters,
    activeSpace,
    settingsSpace:
      (
        activeSpace ??
        (!showConversation && focusedSpaceId ? world.spacesById.get(focusedSpaceId) : null)
      )?.record ?? null,
    renamingClusterId,
    isFullscreen,
    chatOpen: showConversation,
    currentTitle: showConversation ? (
      <OrchestratorSpaceSwitcher spaceId={conversationScope} onSwitch={switchConversation} />
    ) : activeAction ? (
      <ActionTitleMenu action={activeAction} actions={actionQueue.actions} onSelect={goAction} />
    ) : goalRecord && face !== "board" ? (
      <GoalTitleMenu goal={goalRecord} onSelect={(id) => goGoal(goalRecord.spaceId, id)} />
    ) : null,
    conversationEntry,
    onCloseChat: closeConversation,
    onCalm: handleCalm,
    onGoRoot: openBreadcrumbRoot,
    onGoCluster: (cid) => goRoot({ cluster: cid }),
    onGoSpace: openBreadcrumbSpace,
    onSelectFace: handleSelectFace,
    onStartRenameCluster: setRenamingClusterId,
    onToggleFullscreen: handleToggleFullscreen,
    onExitOrbit: handleExitOrbit,
  } satisfies OrbitTopBarProps;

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
        showConversation && "is-chat-open",
      )}
    >
      {showConversation ? (
        <OrchestratorView
          spaceId={conversationScope}
          background={background}
          orbit={{
            path: <OrbitBreadcrumbs {...header} />,
            tools: <OrbitWindowControls {...header} />,
            footer,
            onClose: closeConversation,
          }}
        />
      ) : (
        <OrbitTopBar {...header} />
      )}

      {/* The open conversation owns its own inline connection state. */}
      {!isInitialUnavailable && !showConversation ? (
        <div className="pointer-events-none absolute inset-x-0 top-[var(--workspace-topbar-height,52px)] z-30 [&>*]:pointer-events-auto">
          <EchoOfflineBanner />
          <AutomationStatusBanner />
        </div>
      ) : null}

      {/* Main workspace body */}
      <main className="ob-main" inert={showConversation}>
        {isInitialUnavailable ? (
          <div className="ob-empty-root" data-orbit-unavailable="">
            <Empty className="max-w-lg">
              <EmptyHeader>
                <EmptyTitle>
                  {activeHostEnvironmentId === null
                    ? "No Echo Master connected"
                    : `${activeHostLabel} is unreachable`}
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
                onAskOrchestrator={() => setConversationOpen(true)}
              />
            </BoardActionContext>
          </div>
        ) : level === "root" && world.isEmptyRoot ? (
          <div className="ob-empty-root" data-orbit-empty-root="">
            <Empty className="max-w-lg">
              <EmptyHeader>
                <EmptyTitle>Echo is ready on {world.hostName}.</EmptyTitle>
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
            onSelectHeadlineLink={(link) => focusAction(link.spaceNodeId, link.actionId)}
            onLaidChange={(nextLaid) => {
              laidRef.current = nextLaid;
            }}
            keptRects={activeKeptRects}
          />
        ) : level === "space" || level === "goal" || level === "loose" ? (
          <SpaceView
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
            onBackToSpace={(pid) => goSpace(pid)}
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

      {/* Orchestrator entry and keyboard shortcuts */}
      {showComposer && (
        <OrbitComposer
          face={face}
          metrics={metrics}
          activeSpace={activeSpace}
          background={background}
          scopeSpaceId={conversationScope}
          conversationOpen={conversationOpen}
          onConversationOpenChange={setConversationOpen}
          focusedAction={focusedActionModel}
          focusedCheck={focusedCheckModel}
          focusedThread={focusedThreadModel}
          onOpenAction={(aid) => goAction(aid)}
          onOpenThread={(envId, tid) => goThread(envId, tid)}
        />
      )}

      {/* Keep the bottom corners free for resizing and dragging while editing. */}
      {!editingBoard && !showConversation && footer}

      <CreateSpaceDialog
        open={createSpaceOpen}
        onOpenChange={setCreateSpaceOpen}
        onCreated={(space) => goSpace(space.id, { face: "board" })}
      />
    </div>
  );
}
