import {
  type Action,
  type ActionId,
  type EchoProjectId,
  type EnvironmentId,
  type GoalId,
  type ThreadId,
} from "@echo/contracts";
import { useMatches, useNavigate } from "@tanstack/react-router";
import { FolderPlusIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useEcho } from "../EchoProvider";
import { getNextActionAfterRemoval } from "../actions/ActionView.logic";
import { BoardView } from "../boards/BoardView";
import { CreateProjectDialog } from "../components/CreateProjectDialog";
import { isEditableOrModalActive } from "../echoKeys";
import {
  dashboardPathForOrbitTarget,
  serializeRouteSearch,
  useBackgroundRouteStore,
  type EchoOrbitRouteTarget,
} from "../routes/echoRoutes";
import { useBoardEditStore } from "../stores/boardEditStore";
import { useOrbitLayoutStore } from "../stores/orbitLayoutStore";
import { useSidebarScopeStore } from "../stores/sidebarScopeStore";
import {
  Button,
  cn,
  useT3Projects,
  useT3ThreadShells,
} from "../t3";
import { OrbitActionStage } from "./OrbitActionStage";
import { OrbitCanvas } from "./OrbitCanvas";
import { OrbitComposer, type OrbitExplainPrompt } from "./OrbitComposer";
import { OrbitProjectView } from "./OrbitProjectView";
import { OrbitTopBar } from "./OrbitTopBar";
import {
  computeOrbitMetrics,
  findSpatialNeighbor,
} from "./orbitEngine";
import { buildOrbitWorldModel } from "./orbitSelectors";
import {
  ORBIT_IDLE_UNIT_ID,
  ORBIT_LOOSE_PROJECT_ID,
  type OrbitActionModel,
  type OrbitCheckModel,
  type OrbitCluster,
  type OrbitFace,
  type OrbitHeadlineLink,
  type OrbitLaidResult,
  type OrbitLevel,
  type OrbitMetrics,
  type OrbitProjectNodeId,
  type OrbitProjectTab,
  type OrbitRect,
  type OrbitThreadModel,
} from "./orbitTypes";

interface ParsedOrbitSearch {
  readonly cluster: string | null;
  readonly face: OrbitFace;
  readonly board: string | null;
  readonly tab: OrbitProjectTab | null;
}

interface GoalBoardFaceState {
  readonly goalKey: string;
  readonly face: OrbitFace;
  readonly board: string | null;
}

const SHEET_NESTED_OVERLAY_SELECTOR =
  '[data-app-modal], [role="dialog"], [data-slot="dialog-popup"], [data-slot="popover-popup"]:not([data-closed]):not([hidden]), [data-slot="menu-popup"]:not([data-closed]):not([hidden]), [data-slot="select-popup"]:not([data-closed]):not([hidden])';

function parseSearchString(searchStr: string): ParsedOrbitSearch {
  const params = new URLSearchParams(searchStr.startsWith("?") ? searchStr.slice(1) : searchStr);
  const cluster = params.get("cluster");
  const face: OrbitFace = params.get("face") === "board" ? "board" : "orbit";
  const board = params.get("board");
  const rawTab = params.get("tab");
  const tab: OrbitProjectTab | null =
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
 * Coordinates Home, Cluster Zoom (including Idle Zoom), Project View, Goal View, Action Stage,
 * "No project" Loose Threads, and embedded Board faces (`?face=board`), plus floating bottom
 * composer & rising Orchestrator sheet.
 *
 * Sets `html[data-echo-orbit="true"]` while mounted so T3 Code's left sidebar collapses cleanly
 * without extra overlay patches, and preserves full live state behind Settings/Usage modals.
 */
export function OrbitView({
  target,
  background = false,
}: {
  readonly target: EchoOrbitRouteTarget;
  readonly background?: boolean;
}) {
  const { state } = useEcho();
  const navigate = useNavigate();
  const t3Threads = useT3ThreadShells();
  const t3Projects = useT3Projects();

  const clusters = useOrbitLayoutStore((s) => s.clusters);
  const pruneClusters = useOrbitLayoutStore((s) => s.pruneClusters);
  const setActiveProjectId = useSidebarScopeStore((s) => s.setActiveProjectId);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const laidRef = useRef<OrbitLaidResult | null>(null);
  const lastProjectTabIdRef = useRef<OrbitProjectNodeId | null>(null);
  const explainIdRef = useRef(0);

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
  const [createProjectOpen, setCreateProjectOpen] = useState(false);

  // Derive search string atomically from useMatches() so opening Settings/Usage never races useLocation()
  const liveMatchSearchStr = useMatches({
    select: (matches) => serializeRouteSearch(matches.at(-1)?.search),
  });
  const lastSearchRef = useRef<string>(
    background ? useBackgroundRouteStore.getState().lastWorkspaceSearch : liveMatchSearchStr,
  );
  if (!background) {
    lastSearchRef.current = liveMatchSearchStr;
  }
  const parsedSearch = parseSearchString(background ? lastSearchRef.current : liveMatchSearchStr);

  // Interactive Orbit UI state
  const [focusedUnitId, setFocusedUnitId] = useState<string | null>(null);
  const [focusedProjectId, setFocusedProjectId] = useState<OrbitProjectNodeId | null>(null);
  const [selectedActionId, setSelectedActionId] = useState<ActionId | null>(null);
  const [selectedProjectItemId, setSelectedProjectItemId] = useState<string | null>(null);
  const [projectTab, setProjectTab] = useState<OrbitProjectTab>(parsedSearch.tab ?? "actions");
  const [goalBoardFace, setGoalBoardFace] = useState<GoalBoardFaceState | null>(null);
  const [clusterPage, setClusterPage] = useState(0);
  const [renamingClusterId, setRenamingClusterId] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [actionAskMode, setActionAskMode] = useState(false);
  const [explainPrompt, setExplainPrompt] = useState<OrbitExplainPrompt | null>(null);
  const [focusInputNonce, setFocusInputNonce] = useState(0);

  // Build derived world model
  const world = buildOrbitWorldModel(state, t3Threads, t3Projects, clusters);

  // Prune clusters pointing at deleted/archived projects once state is populated
  const activeProjectIdsKey = [...state.projects.values()]
    .filter((p) => p.status === "active")
    .map((p) => p.id)
    .sort()
    .join(",");
  useEffect(() => {
    if (state.projects.size === 0) return;
    const validIds = new Set<EchoProjectId>();
    for (const p of state.projects.values()) {
      if (p.status === "active") validIds.add(p.id);
    }
    pruneClusters(validIds);
  }, [activeProjectIdsKey, state.projects, pruneClusters]);

  // Resolve active level, cluster (including synthetic g-idle Idle Zoom), project, goal, and action
  const activeCluster: OrbitCluster | null =
    target.orbitLevel === "home" && parsedSearch.cluster
      ? parsedSearch.cluster === ORBIT_IDLE_UNIT_ID
        ? world.idleProjects.length > 0
          ? {
              id: ORBIT_IDLE_UNIT_ID,
              name: "Idle",
              projects: [],
            }
          : null
        : (world.clusters.find((c) => c.id === parsedSearch.cluster) ?? null)
      : null;

  const isIdleZoom = activeCluster?.id === ORBIT_IDLE_UNIT_ID;

  const level: OrbitLevel =
    target.orbitLevel === "home" && activeCluster ? "cluster" : target.orbitLevel;

  const activeAction: Action | null =
    level === "action" && target.actionId ? (state.actions.get(target.actionId) ?? null) : null;

  const resolvedProjectId: OrbitProjectNodeId | null =
    level === "loose"
      ? ORBIT_LOOSE_PROJECT_ID
      : level === "project" || level === "goal"
        ? (target.echoProjectId ?? null)
        : level === "action"
          ? (activeAction?.echoProjectId ?? ORBIT_LOOSE_PROJECT_ID)
          : null;

  const activeProject =
    resolvedProjectId !== null ? (world.projectsById.get(resolvedProjectId) ?? null) : null;

  const activeGoal =
    level === "goal" && target.goalId && activeProject
      ? (activeProject.goals.find((g) => g.id === target.goalId) ?? null)
      : null;

  const activeGoalKey =
    level === "goal" && activeProject && !activeProject.isLoose && activeGoal
      ? `${activeProject.id}:${activeGoal.id}`
      : null;

  const canBoard =
    (level === "home" && !world.isEmptyHome) ||
    level === "cluster" ||
    level === "project" ||
    level === "goal";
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

  const isActionComposer =
    level === "action" &&
    activeAction !== null &&
    (activeAction.status === "open" || activeAction.status === "snoozed");
  const showSheet = sheetOpen && !isActionComposer;

  // Keep sidebar sticky project scope aligned when navigating inside Orbit
  useEffect(() => {
    if (background) return;
    if (activeProject && !activeProject.isLoose) {
      setActiveProjectId(activeProject.id as EchoProjectId);
    } else if (level === "home" || level === "cluster" || level === "loose") {
      setActiveProjectId(null);
    }
  }, [background, level, activeProject, setActiveProjectId]);

  // Reset transient per-level selection & rising sheet on route/level/face transitions
  useEffect(() => {
    setFocusedUnitId(null);
    setFocusedProjectId(null);
    setSelectedActionId(null);
    setSelectedProjectItemId(null);
    setActionAskMode(false);
    setExplainPrompt(null);
    setClusterPage(0);
    setRenamingClusterId(null);
    setSheetOpen(false);
  }, [target.pathname, parsedSearch.cluster, level, face]);

  // Clear local goal board face whenever leaving the active goal
  useEffect(() => {
    if (activeGoalKey === null) {
      setGoalBoardFace(null);
      return;
    }
    setGoalBoardFace((prev) => (prev && prev.goalKey === activeGoalKey ? prev : null));
  }, [activeGoalKey]);

  // Preserve projectTab across project <-> goal transitions; only default when switching projects
  useEffect(() => {
    if (level !== "project" && level !== "goal") {
      lastProjectTabIdRef.current = null;
      return;
    }
    if (!activeProject || activeProject.isLoose) return;
    if (level === "project" && parsedSearch.tab) {
      lastProjectTabIdRef.current = activeProject.id;
      setProjectTab(parsedSearch.tab);
      return;
    }
    if (lastProjectTabIdRef.current !== activeProject.id) {
      lastProjectTabIdRef.current = activeProject.id;
      if (activeProject.openActions.length > 0) {
        setProjectTab("actions");
      } else if (activeProject.goals.length > 0) {
        setProjectTab("goals");
      } else {
        setProjectTab("threads");
      }
    }
  }, [level, activeProject?.id, parsedSearch.tab]);

  // Toggle `html[data-echo-orbit="true"]` to hide T3 sidebar edge-to-edge without extra overlay patches
  useLayoutEffect(() => {
    const html = document.documentElement;
    html.dataset.echoOrbit = "true";
    return () => {
      delete html.dataset.echoOrbit;
      html.style.removeProperty("--orb-u");
    };
  }, []);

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
      document.documentElement.style.setProperty("--orb-u", `${next.u.toFixed(2)}px`);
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

  // Measure headline & bottom composer kept boxes (NEVER .ob-sheet) with skirt-compatible snapping
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el || face !== "orbit" || (level !== "home" && level !== "cluster")) {
      setKeptRects(undefined);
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
  }, [metrics.W, metrics.H, metrics.u, level, face, world.headline, world.headlineLinks.length]);

  // Track browser fullscreen state
  useEffect(() => {
    const onFs = () => setIsFullscreen(document.fullscreenElement !== null);
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  // Navigation helpers
  const goHome = (opts?: {
    readonly cluster?: string | undefined;
    readonly face?: OrbitFace | undefined;
    readonly board?: string | undefined;
  }) => {
    void navigate({
      to: "/echo/orbit",
      search: {
        cluster: opts?.cluster,
        face: opts?.face === "board" ? "board" : undefined,
        board: opts?.face === "board" ? opts.board : undefined,
      },
    });
  };

  const goProject = (
    projectId: OrbitProjectNodeId,
    opts?: {
      readonly face?: OrbitFace | undefined;
      readonly board?: string | undefined;
      readonly tab?: OrbitProjectTab | undefined;
    },
  ) => {
    if (projectId === ORBIT_LOOSE_PROJECT_ID) {
      void navigate({ to: "/echo/orbit/loose" });
      return;
    }
    void navigate({
      to: "/echo/orbit/projects/$projectId",
      params: { projectId },
      search: {
        face: opts?.face === "board" ? "board" : undefined,
        board: opts?.face === "board" ? opts.board : undefined,
        tab: opts?.tab,
      },
    });
  };

  const goGoal = (projectId: EchoProjectId, goalId: GoalId) => {
    void navigate({
      to: "/echo/orbit/projects/$projectId/goals/$goalId",
      params: { projectId, goalId },
    });
  };

  const goAction = (actionId: ActionId) => {
    void navigate({
      to: "/echo/orbit/actions/$actionId",
      params: { actionId },
    });
  };

  const goThread = (environmentId: EnvironmentId, threadId: ThreadId) => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId },
    });
  };

  const handleSelectFace = (nextFace: OrbitFace, nextBoardSlug?: string | null) => {
    const slug = nextBoardSlug ?? undefined;
    if (level === "home") {
      goHome({ face: nextFace, board: slug });
    } else if (level === "cluster" && activeCluster) {
      goHome({ cluster: activeCluster.id, face: nextFace, board: slug });
    } else if (level === "goal" && activeGoalKey) {
      setGoalBoardFace(
        nextFace === "board"
          ? { goalKey: activeGoalKey, face: "board", board: nextBoardSlug ?? null }
          : null,
      );
    } else if (level === "project" && activeProject && !activeProject.isLoose) {
      goProject(activeProject.id as EchoProjectId, { face: nextFace, board: slug });
    }
  };

  const handleExitOrbit = () => {
    const dest = dashboardPathForOrbitTarget(target, boardSlug);
    void navigate({ to: dest as "/echo" });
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
    setFocusedProjectId(null);
    setSelectedActionId(null);
    setSelectedProjectItemId(null);
  };

  const handleSelectHeadlineLink = (link: OrbitHeadlineLink) => {
    // Focus the project (even if inside a cluster) and select this action
    const parentCluster = world.clusters.find((c) =>
      c.projects.includes(link.projectNodeId as EchoProjectId),
    );
    const targetUnitId =
      level === "home" && parentCluster ? parentCluster.id : link.projectNodeId;
    setFocusedUnitId(targetUnitId);
    setFocusedProjectId(link.projectNodeId);
    setSelectedActionId(link.actionId);
  };

  const handleExplainAction = (action: Action) => {
    explainIdRef.current += 1;
    setExplainPrompt({
      id: explainIdRef.current,
      actionId: action.id,
      question: `Explain this Action in plain terms and what happens if I approve or decline it: "${action.ask}"`,
    });
  };

  const handleAskAboutAction = () => {
    setActionAskMode((prev) => !prev);
    setFocusInputNonce((n) => n + 1);
  };

  const isClusterOrIdleUnitFocused =
    focusedUnitId !== null &&
    (focusedUnitId === ORBIT_IDLE_UNIT_ID ||
      world.clusters.some((c) => c.id === focusedUnitId));

  // Derive focused suggestion for OrbitComposer's `#obAbove` bar
  const focusedActionModel: OrbitActionModel | null = (() => {
    if (selectedActionId) {
      return world.openActions.find((a) => a.id === selectedActionId) ?? null;
    }
    if (
      (level === "project" || level === "loose") &&
      activeProject &&
      selectedProjectItemId?.startsWith("action:")
    ) {
      const aid = selectedProjectItemId.slice("action:".length);
      return activeProject.openActions.find((a) => a.id === aid) ?? null;
    }
    if (focusedProjectId && !isClusterOrIdleUnitFocused) {
      const p = world.projectsById.get(focusedProjectId);
      return p?.openActions[0] ?? null;
    }
    return null;
  })();

  const focusedCheckModel: OrbitCheckModel | null = (() => {
    if (level === "goal" && activeGoal && selectedProjectItemId?.startsWith("check:")) {
      const cid = selectedProjectItemId.slice("check:".length);
      return activeGoal.checks.find((c) => c.id === cid) ?? null;
    }
    return null;
  })();

  const focusedThreadModel: OrbitThreadModel | null = (() => {
    if (
      (level === "project" || level === "loose") &&
      activeProject &&
      selectedProjectItemId?.startsWith("thread:")
    ) {
      const tKey = selectedProjectItemId.slice("thread:".length);
      return activeProject.allThreads.find((t) => t.key === tKey) ?? null;
    }
    return null;
  })();

  // Ref-backed latest keyboard context for a single stable window listener
  const keyStateRef = useRef({
    state,
    world,
    level,
    face,
    canBoard,
    showSheet,
    isActionComposer,
    activeCluster,
    activeProject,
    activeGoal,
    activeAction,
    renamingClusterId,
    focusedUnitId,
    focusedProjectId,
    selectedActionId,
    selectedProjectItemId,
    focusedActionModel,
    focusedCheckModel,
    focusedThreadModel,
    goHome,
    goProject,
    goGoal,
    goAction,
    goThread,
    handleSelectFace,
    handleExitOrbit,
    handleToggleFullscreen,
  });
  keyStateRef.current = {
    state,
    world,
    level,
    face,
    canBoard,
    showSheet,
    isActionComposer,
    activeCluster,
    activeProject,
    activeGoal,
    activeAction,
    renamingClusterId,
    focusedUnitId,
    focusedProjectId,
    selectedActionId,
    selectedProjectItemId,
    focusedActionModel,
    focusedCheckModel,
    focusedThreadModel,
    goHome,
    goProject,
    goGoal,
    goAction,
    goThread,
    handleSelectFace,
    handleExitOrbit,
    handleToggleFullscreen,
  };

  // Comprehensive Orbit keyboard navigation & shortcuts
  useEffect(() => {
    if (background) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      const cur = keyStateRef.current;
      const key = event.key;

      // When rising Orchestrator sheet is open: allow ONLY Escape (if no nested popup), C, and /
      if (cur.showSheet) {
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
        if (cur.face === "board" && useBoardEditStore.getState().editing) {
          return;
        }
        event.preventDefault();
        if (cur.renamingClusterId) {
          setRenamingClusterId(null);
          return;
        }
        if (
          cur.focusedUnitId ||
          cur.focusedProjectId ||
          cur.selectedActionId ||
          cur.selectedProjectItemId
        ) {
          setFocusedUnitId(null);
          setFocusedProjectId(null);
          setSelectedActionId(null);
          setSelectedProjectItemId(null);
          return;
        }
        if (cur.face === "board") {
          cur.handleSelectFace("orbit");
          return;
        }
        if (cur.level === "action") {
          const action = cur.activeAction;
          if (action) {
            const linkedCheck = action.checkId
              ? (cur.state.checks.get(action.checkId) ?? null)
              : null;
            const goalId = linkedCheck?.goalId ?? null;
            const projectId = action.echoProjectId;
            if (projectId && goalId && cur.state.goals.has(goalId)) {
              cur.goGoal(projectId, goalId);
              return;
            }
            if (projectId && cur.state.projects.has(projectId)) {
              cur.goProject(projectId);
              return;
            }
          }
          cur.goHome();
          return;
        }
        if (cur.level === "goal" && cur.activeProject && !cur.activeProject.isLoose) {
          setProjectTab("goals");
          cur.goProject(cur.activeProject.id as EchoProjectId);
          return;
        }
        if (cur.level === "cluster" || cur.level === "project" || cur.level === "loose") {
          cur.goHome();
          return;
        }
        return;
      }

      if (isEditableOrModalActive(event.target)) return;

      // V: exit Orbit back to matching Dashboard view
      if (key === "v" || key === "V") {
        event.preventDefault();
        cur.handleExitOrbit();
        return;
      }

      // W: toggle Overview <-> Board face
      if ((key === "w" || key === "W") && cur.canBoard) {
        event.preventDefault();
        cur.handleSelectFace(cur.face === "orbit" ? "board" : "orbit");
        return;
      }

      // F: toggle fullscreen
      if (key === "f" || key === "F") {
        event.preventDefault();
        cur.handleToggleFullscreen();
        return;
      }

      // C: toggle rising Orchestrator conversation sheet
      if (key === "c" || key === "C") {
        if (!cur.isActionComposer) {
          event.preventDefault();
          setSheetOpen((prev) => !prev);
        }
        return;
      }

      // /: focus bottom Orbit composer
      if (key === "/") {
        event.preventDefault();
        setFocusInputNonce((n) => n + 1);
        return;
      }

      // R: on open/snoozed Action stage focus answer composer
      if ((key === "r" || key === "R") && cur.isActionComposer) {
        event.preventDefault();
        setActionAskMode(false);
        setFocusInputNonce((n) => n + 1);
        return;
      }

      // J / K: next / previous open Action (ignored on Board face; scoped cleanly per level)
      if (key === "j" || key === "J" || key === "k" || key === "K") {
        if (cur.face === "board") return;
        const dir = key === "j" || key === "J" ? 1 : -1;

        let scopeActions: ReadonlyArray<OrbitActionModel>;
        if (cur.level === "cluster" && cur.activeCluster) {
          const memberSet = new Set<OrbitProjectNodeId>(
            cur.activeCluster.id === ORBIT_IDLE_UNIT_ID
              ? cur.world.idleProjects.map((p) => p.id)
              : cur.activeCluster.projects,
          );
          scopeActions = cur.world.openActions.filter((a) => memberSet.has(a.projectNodeId));
        } else if (cur.level === "loose") {
          scopeActions =
            cur.world.looseProject?.openActions ??
            cur.world.openActions.filter((a) => a.echoProjectId === null);
        } else if (cur.level === "project" && cur.activeProject) {
          scopeActions = cur.activeProject.openActions;
        } else if (cur.level === "goal" && cur.activeProject && cur.activeGoal) {
          const goalActions = cur.activeProject.openActions.filter(
            (a) => a.goalId === cur.activeGoal?.id,
          );
          scopeActions = goalActions.length > 0 ? goalActions : cur.activeProject.openActions;
        } else {
          scopeActions = cur.world.openActions;
        }

        if (scopeActions.length === 0) return;
        event.preventDefault();

        if (cur.level === "action" && cur.activeAction) {
          const idx = scopeActions.findIndex((a) => a.id === cur.activeAction?.id);
          const nextIdx =
            idx < 0 ? 0 : (idx + dir + scopeActions.length) % scopeActions.length;
          const nextAction = scopeActions[nextIdx];
          if (nextAction) cur.goAction(nextAction.id);
          return;
        }

        const curIdx = cur.selectedActionId
          ? scopeActions.findIndex((a) => a.id === cur.selectedActionId)
          : -1;
        const nextIdx =
          curIdx < 0
            ? dir === 1
              ? 0
              : scopeActions.length - 1
            : (curIdx + dir + scopeActions.length) % scopeActions.length;
        const nextAction = scopeActions[nextIdx];
        if (!nextAction) return;

        if (cur.level === "home" || cur.level === "cluster") {
          const parentCluster = cur.world.clusters.find((c) =>
            c.projects.includes(nextAction.projectNodeId as EchoProjectId),
          );
          setFocusedUnitId(
            cur.level === "home" && parentCluster ? parentCluster.id : nextAction.projectNodeId,
          );
          setFocusedProjectId(nextAction.projectNodeId);
          setSelectedActionId(nextAction.id);
        } else if (cur.level === "project") {
          setProjectTab("actions");
          setSelectedActionId(nextAction.id);
          setSelectedProjectItemId(`action:${nextAction.id}`);
        } else if (cur.level === "goal") {
          setSelectedActionId(nextAction.id);
          const matchingCheck = cur.activeGoal
            ? (nextAction.checkId
                ? (cur.activeGoal.checks.find((c) => c.id === nextAction.checkId) ?? null)
                : null) ??
              (cur.activeGoal.checks.find((c) => c.actionId === nextAction.id) ?? null)
            : null;
          setSelectedProjectItemId(
            matchingCheck ? `check:${matchingCheck.id}` : `action:${nextAction.id}`,
          );
        } else if (cur.level === "loose") {
          setSelectedActionId(nextAction.id);
          setSelectedProjectItemId(`action:${nextAction.id}`);
        }
        return;
      }

      // Arrow keys: spatial neighbor navigation on Home & Cluster galaxy canvas
      if (
        (cur.level === "home" || cur.level === "cluster") &&
        cur.face === "orbit" &&
        (key === "ArrowLeft" || key === "ArrowRight" || key === "ArrowUp" || key === "ArrowDown")
      ) {
        const laid = laidRef.current;
        if (!laid || laid.units.length === 0) return;
        event.preventDefault();
        const dx = key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0;
        const dy = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : 0;
        const neighbor = findSpatialNeighbor(laid.units, cur.focusedUnitId, dx, dy);
        if (neighbor) {
          const leadMember = neighbor.visibleMembers[0]?.projectId ?? null;
          setFocusedUnitId(neighbor.id);
          setFocusedProjectId(leadMember);
          if (neighbor.kind === "cluster" || neighbor.kind === "idle") {
            setSelectedActionId(null);
          } else {
            const p = leadMember ? cur.world.projectsById.get(leadMember) : null;
            setSelectedActionId(p?.openActions[0]?.id ?? null);
          }
        }
        return;
      }

      // Enter: activate focused item on Home/Cluster/Project/Goal/Loose views
      if (key === "Enter" && cur.face === "orbit") {
        const el = event.target instanceof Element ? event.target : null;
        if (el?.closest('button, a[href], [role="button"], [role="menuitem"], [role="option"]')) {
          return;
        }

        if (cur.level === "home" || cur.level === "cluster") {
          const focusedIsCluster =
            cur.focusedUnitId !== null &&
            (cur.focusedUnitId === ORBIT_IDLE_UNIT_ID ||
              cur.world.clusters.some((c) => c.id === cur.focusedUnitId));

          if (cur.selectedActionId) {
            event.preventDefault();
            cur.goAction(cur.selectedActionId);
            return;
          }
          if (focusedIsCluster && cur.focusedUnitId) {
            event.preventDefault();
            cur.goHome({ cluster: cur.focusedUnitId });
            return;
          }
          if (cur.focusedProjectId) {
            event.preventDefault();
            cur.goProject(cur.focusedProjectId);
            return;
          }

          // Calm Home / Cluster: 1st Enter focuses the lead open Action, 2nd Enter opens it
          const leadAction =
            cur.level === "cluster" && cur.activeCluster
              ? (() => {
                  const memberSet = new Set<OrbitProjectNodeId>(
                    cur.activeCluster.id === ORBIT_IDLE_UNIT_ID
                      ? cur.world.idleProjects.map((p) => p.id)
                      : cur.activeCluster.projects,
                  );
                  return cur.world.openActions.find((a) => memberSet.has(a.projectNodeId)) ?? null;
                })()
              : (cur.world.openActions[0] ?? null);
          if (leadAction) {
            event.preventDefault();
            const parentCluster = cur.world.clusters.find((c) =>
              c.projects.includes(leadAction.projectNodeId as EchoProjectId),
            );
            setFocusedUnitId(
              cur.level === "home" && parentCluster ? parentCluster.id : leadAction.projectNodeId,
            );
            setFocusedProjectId(leadAction.projectNodeId);
            setSelectedActionId(leadAction.id);
          }
          return;
        }

        if (cur.level === "project" || cur.level === "goal" || cur.level === "loose") {
          if (cur.focusedActionModel) {
            event.preventDefault();
            cur.goAction(cur.focusedActionModel.id);
          } else if (cur.focusedCheckModel) {
            if (cur.focusedCheckModel.actionId) {
              event.preventDefault();
              cur.goAction(cur.focusedCheckModel.actionId);
            } else if (cur.focusedCheckModel.linkedThreadIds[0]) {
              event.preventDefault();
              cur.goThread(
                cur.focusedCheckModel.linkedThreadIds[0].environmentId,
                cur.focusedCheckModel.linkedThreadIds[0].threadId,
              );
            }
          } else if (cur.focusedThreadModel) {
            event.preventDefault();
            if (cur.focusedThreadModel.actionId) {
              cur.goAction(cur.focusedThreadModel.actionId);
            } else {
              cur.goThread(cur.focusedThreadModel.environmentId, cur.focusedThreadModel.threadId);
            }
          }
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [background]);

  const boardScopeProjectId: EchoProjectId | null =
    (level === "project" || level === "goal") && activeProject && !activeProject.isLoose
      ? (activeProject.id as EchoProjectId)
      : null;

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
      )}
    >
      <OrbitTopBar
        world={world}
        metrics={metrics}
        level={level}
        face={face}
        boardSlug={boardSlug}
        activeCluster={activeCluster}
        activeProject={activeProject}
        isIdleZoom={isIdleZoom}
        renamingClusterId={renamingClusterId}
        isFullscreen={isFullscreen}
        onGoHome={() => goHome()}
        onCalm={handleCalm}
        onGoCluster={(cid) => goHome({ cluster: cid })}
        onGoProject={(pid) => {
          if (level === "goal" && pid === activeProject?.id) {
            setProjectTab("goals");
          }
          goProject(pid);
        }}
        onSelectFace={handleSelectFace}
        onStartRenameCluster={setRenamingClusterId}
        onToggleFullscreen={handleToggleFullscreen}
        onExitOrbit={handleExitOrbit}
      />

      {/* Main workspace body */}
      <main className="ob-main">
        {face === "board" && canBoard ? (
          <div className="ob-board-host" data-orbit-board-face="">
            <BoardView
              echoProjectId={boardScopeProjectId}
              boardSlug={boardSlug}
              embeddedInOrbit
              onSelectBoardSlug={(slug) => handleSelectFace("board", slug)}
              onAskOrchestrator={() => setSheetOpen(true)}
            />
          </div>
        ) : level === "home" && world.isEmptyHome ? (
          <div className="ob-empty-home" data-orbit-empty-home="">
            <div className="ob-empty-card">
              <h1>Echo is ready on {world.masterEnvName}.</h1>
              <p>
                Create a project to group repositories, define goals with verifiable checks, and let
                the orchestrator keep everything moving in orbit.
              </p>
              <Button size="sm" onClick={() => setCreateProjectOpen(true)}>
                <FolderPlusIcon className="size-4" />
                <span>New project</span>
              </Button>
            </div>
          </div>
        ) : level === "home" || level === "cluster" ? (
          <OrbitCanvas
            world={world}
            metrics={metrics}
            level={level}
            clusterId={activeCluster?.id ?? null}
            clusterPage={clusterPage}
            onChangeClusterPage={setClusterPage}
            focusedUnitId={focusedUnitId}
            focusedProjectId={focusedProjectId}
            selectedActionId={selectedActionId}
            renamingClusterId={renamingClusterId}
            onFocusChange={(uid, pid, aid) => {
              setFocusedUnitId(uid);
              setFocusedProjectId(pid);
              setSelectedActionId(aid ?? null);
            }}
            onOpenProject={(pid) => goProject(pid)}
            onOpenAction={(aid) => goAction(aid)}
            onOpenThread={(envId, tid) => goThread(envId, tid)}
            onOpenCluster={(cid) => goHome({ cluster: cid })}
            onBackFromCluster={() => goHome()}
            onStartRenameCluster={setRenamingClusterId}
            onSelectHeadlineLink={handleSelectHeadlineLink}
            onLaidChange={(nextLaid) => {
              laidRef.current = nextLaid;
            }}
            keptRects={keptRects}
          />
        ) : level === "project" || level === "goal" || level === "loose" ? (
          <OrbitProjectView
            world={world}
            metrics={metrics}
            level={level}
            project={activeProject}
            goal={activeGoal}
            tab={projectTab}
            onTabChange={setProjectTab}
            selectedItemId={selectedProjectItemId}
            onSelectItem={(id) => {
              setSelectedProjectItemId(id);
              if (!id || !id.startsWith("action:")) {
                setSelectedActionId(null);
              }
            }}
            onOpenAction={(aid) => goAction(aid)}
            onOpenGoal={(pid, gid) => goGoal(pid, gid)}
            onBackToProject={(pid) => {
              setProjectTab("goals");
              goProject(pid);
            }}
            onOpenThread={(envId, tid) => goThread(envId, tid)}
            onOpenDashboardGoal={(pid, gid) =>
              void navigate({
                to: "/echo/projects/$projectId/goals/$goalId",
                params: { projectId: pid, goalId: gid },
              })
            }
          />
        ) : (
          <OrbitActionStage
            action={activeAction}
            world={world}
            metrics={metrics}
            onAdvanceAction={(nextId) => {
              if (nextId) {
                goAction(nextId);
              } else {
                goHome();
              }
            }}
            onOpenProject={(pid) => goProject(pid)}
            onOpenGoal={(pid, gid) => goGoal(pid, gid)}
            onOpenThread={(envId, tid) => goThread(envId, tid)}
            onOpenInDashboard={(aid) =>
              void navigate({
                to: "/echo/actions/$actionId",
                params: { actionId: aid },
              })
            }
            onExplainAction={handleExplainAction}
            onAskAboutAction={handleAskAboutAction}
          />
        )}
      </main>

      {/* Floating bottom composer & rising Orchestrator sheet */}
      <OrbitComposer
        level={level}
        face={face}
        metrics={metrics}
        activeProject={activeProject}
        activeAction={activeAction}
        sheetOpen={sheetOpen}
        onSheetOpenChange={setSheetOpen}
        actionAskMode={actionAskMode}
        onActionAskModeChange={setActionAskMode}
        explainPrompt={explainPrompt}
        focusedAction={focusedActionModel}
        focusedCheck={focusedCheckModel}
        focusedThread={focusedThreadModel}
        focusInputNonce={focusInputNonce}
        onOpenAction={(aid) => goAction(aid)}
        onOpenThread={(envId, tid) => goThread(envId, tid)}
        onActionResolved={(resolvedId) => {
          const nextId = getNextActionAfterRemoval(
            world.openActions.map((a) => a.action),
            resolvedId,
          );
          if (nextId) {
            goAction(nextId);
          } else {
            goHome();
          }
        }}
      />

      <CreateProjectDialog
        open={createProjectOpen}
        onOpenChange={setCreateProjectOpen}
        onCreated={(project) => {
          goProject(project.id);
        }}
      />
    </div>
  );
}
