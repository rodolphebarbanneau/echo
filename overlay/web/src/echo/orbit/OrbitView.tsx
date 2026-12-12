import {
  type Action,
  type ActionId,
  type EchoProjectId,
  type EnvironmentId,
  type GoalId,
  type ThreadId,
} from "@echo/contracts";
import { useMatches, useNavigate, useRouter } from "@tanstack/react-router";
import { FolderPlusIcon, RefreshCwIcon, ServerIcon } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { EchoOfflineBanner, useEcho } from "../EchoProvider";
import { getNextActionAfterRemoval } from "../actions/ActionView.logic";
import { getActionSideChatSession, useActionSideChat } from "../actions/AskFirst";
import { BoardView } from "../boards/BoardView";
import { CreateProjectDialog } from "../components/CreateProjectDialog";
import { EchoMark } from "../components/EchoBrand";
import { isEditableOrModalActive } from "../echoKeys";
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
import { useOrbitLayoutStore } from "../stores/orbitLayoutStore";
import { useSidebarScopeStore } from "../stores/sidebarScopeStore";
import {
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  SidebarChromeFooter,
  cn,
  toastManager,
  useT3Projects,
  useT3ThreadShells,
} from "../t3";
import { OrbitActionStage, type OrbitActionSession } from "./OrbitActionStage";
import { OrbitCanvas } from "./OrbitCanvas";
import { OrbitComposer } from "./OrbitComposer";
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

interface OrbitTransientUiState {
  readonly routeKey: string;
  readonly focusedUnitId: string | null;
  readonly focusedProjectId: OrbitProjectNodeId | null;
  readonly selectedActionId: ActionId | null;
  readonly selectedProjectItemId: string | null;
  readonly clusterPage: number;
  readonly renamingClusterId: string | null;
  readonly sheetOpen: boolean;
  readonly actionAskMode: boolean;
}

interface ProjectTabOverride {
  readonly projectId: OrbitProjectNodeId;
  readonly tab: OrbitProjectTab;
  readonly searchTab: OrbitProjectTab | null;
}

function createEmptyTransientUiState(routeKey: string): OrbitTransientUiState {
  return {
    routeKey,
    focusedUnitId: null,
    focusedProjectId: null,
    selectedActionId: null,
    selectedProjectItemId: null,
    clusterPage: 0,
    renamingClusterId: null,
    sheetOpen: false,
    actionAskMode: false,
  };
}

/**
 * Keyed per `activeAction?.id` so `useActionSideChat`, attached side-chat note,
 * and "Do this yourself next time" rule state reset cleanly on Action switches
 * without effect-based state synchronization.
 */
function OrbitActionSessionScope({
  actionId,
  children,
}: {
  readonly actionId: ActionId | null;
  readonly children: (session: OrbitActionSession) => ReactNode;
}) {
  const [attachedNote, setAttachedNote] = useState<string | null>(() => {
    if (!actionId) return null;
    const session = getActionSideChatSession(actionId);
    if (!session?.attachedId) return null;
    return session.history.find((item) => item.id === session.attachedId)?.answer ?? null;
  });
  const [saveRule, setSaveRule] = useState(false);
  const [ruleText, setRuleText] = useState("");
  const [ruleError, setRuleError] = useState(false);

  const sideChat = useActionSideChat({
    actionId,
    attachedNote,
    onAttachNote: setAttachedNote,
  });

  const focusRuleInput = () => {
    requestAnimationFrame(() => {
      document.querySelector<HTMLInputElement>("[data-orbit-rule-input]")?.focus();
    });
  };

  const scrollAskIntoView = () => {
    requestAnimationFrame(() => {
      document
        .querySelector<HTMLElement>("[data-orbit-action-answer]")
        ?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  };

  const validateRuleSelection = (
    targetAction: Action,
  ): { readonly ok: boolean; readonly text: string } => {
    if (!saveRule || targetAction.echoProjectId === null) {
      return { ok: true, text: "" };
    }
    const resolvedRule = ruleText.trim() || targetAction.recommendation?.suggestedRule?.trim() || "";
    if (!resolvedRule) {
      setRuleError(true);
      focusRuleInput();
      toastManager.add({
        title: "Add a rule before answering",
        description: 'Describe the rule to save, or uncheck "Do this yourself next time".',
        type: "warning",
      });
      return { ok: false, text: "" };
    }
    setRuleError(false);
    return { ok: true, text: resolvedRule };
  };

  const resetAfterResolve = () => {
    setSaveRule(false);
    setRuleText("");
    setRuleError(false);
    sideChat.clearAttached();
  };

  const submitExplain = (targetAction: Action) => {
    scrollAskIntoView();
    void sideChat.submitQuestion(
      `Explain this Action in plain terms and what happens if I approve or decline it: "${targetAction.ask}"`,
    );
  };

  return children({
    sideChat,
    attachedNote,
    saveRule,
    onSaveRuleChange: setSaveRule,
    ruleText,
    onRuleTextChange: setRuleText,
    ruleError,
    onRuleErrorChange: setRuleError,
    focusRuleInput,
    scrollAskIntoView,
    validateRuleSelection,
    resetAfterResolve,
    submitExplain,
  });
}

const SHEET_NESTED_OVERLAY_SELECTOR =
  '[data-app-modal], [role="dialog"]:not([aria-modal="false"]):not([data-slot="toast-popup"]):not([data-closed]):not([hidden]):not([aria-hidden="true"]), [data-slot="dialog-popup"]:not([data-closed]):not([hidden]), [data-slot="popover-popup"]:not([data-closed]):not([hidden]), [data-slot="menu-popup"]:not([data-closed]):not([hidden]), [data-slot="select-popup"]:not([data-closed]):not([hidden]), [data-composer-command-drawer="true"]';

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
  const {
    state,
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
  const setActiveProjectId = useSidebarScopeStore((s) => s.setActiveProjectId);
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
  const [createProjectOpen, setCreateProjectOpen] = useState(false);

  // Derive search string atomically from useMatches() so opening Settings/Usage never races useLocation()
  const liveMatchSearchStr = useMatches({
    select: (matches) => serializeRouteSearch(matches.at(-1)?.search),
  });
  const backgroundWorkspaceSearch = useBackgroundRouteStore((s) => s.lastWorkspaceSearch);
  const parsedSearch = parseSearchString(
    background ? backgroundWorkspaceSearch : liveMatchSearchStr,
  );

  // Interactive Orbit UI state
  const [projectTabOverride, setProjectTabOverride] = useState<ProjectTabOverride | null>(null);
  const [goalBoardFace, setGoalBoardFace] = useState<GoalBoardFaceState | null>(null);
  const [focusInputNonce, setFocusInputNonce] = useState(0);
  const [ambientActive, setAmbientActive] = useState(false);
  const [ambientHighlightedProjects, setAmbientHighlightedProjects] = useState<
    ReadonlySet<OrbitProjectNodeId>
  >(() => new Set());
  const [dismissAmbientNonce, setDismissAmbientNonce] = useState(0);

  // Build derived world model
  const world = buildOrbitWorldModel(state, t3Threads, t3Projects, clusters);

  // Prune clusters pointing at deleted/archived projects once state is populated
  const hasProjects = state.projects.size > 0;
  const activeProjectIdsKey = [...state.projects.values()]
    .filter((p) => p.status === "active")
    .map((p) => p.id)
    .sort()
    .join(",");
  useEffect(() => {
    if (!hasProjects) return;
    const validIds = new Set<EchoProjectId>(
      activeProjectIdsKey.length > 0
        ? activeProjectIdsKey.split(",").map((id) => id as EchoProjectId)
        : [],
    );
    pruneClusters(validIds);
  }, [hasProjects, activeProjectIdsKey, pruneClusters]);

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

  const routeTransitionKey = `${target.pathname}\0${parsedSearch.cluster ?? ""}\0${level}\0${face}`;
  const [transientState, setTransientState] = useState<OrbitTransientUiState>(() =>
    createEmptyTransientUiState(routeTransitionKey),
  );
  const activeTransient =
    transientState.routeKey === routeTransitionKey
      ? transientState
      : createEmptyTransientUiState(routeTransitionKey);

  const {
    focusedUnitId,
    focusedProjectId,
    selectedActionId,
    selectedProjectItemId,
    clusterPage,
    renamingClusterId,
    sheetOpen,
    actionAskMode,
  } = activeTransient;

  const updateTransient = (
    updater: (
      prev: OrbitTransientUiState,
    ) => Partial<Omit<OrbitTransientUiState, "routeKey">>,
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
  const setFocusedProjectId = (value: OrbitProjectNodeId | null) =>
    updateTransient(() => ({ focusedProjectId: value }));
  const setSelectedActionId = (value: ActionId | null) =>
    updateTransient(() => ({ selectedActionId: value }));
  const setSelectedProjectItemId = (value: string | null) =>
    updateTransient(() => ({ selectedProjectItemId: value }));
  const setClusterPage = (value: number) => updateTransient(() => ({ clusterPage: value }));
  const setRenamingClusterId = (value: string | null) =>
    updateTransient(() => ({ renamingClusterId: value }));
  const setSheetOpen = (value: boolean | ((prev: boolean) => boolean)) =>
    updateTransient((prev) => ({
      sheetOpen: typeof value === "function" ? value(prev.sheetOpen) : value,
    }));
  const setActionAskMode = (value: boolean | ((prev: boolean) => boolean)) =>
    updateTransient((prev) => ({
      actionAskMode: typeof value === "function" ? value(prev.actionAskMode) : value,
    }));

  const defaultProjectTab: OrbitProjectTab =
    activeProject && !activeProject.isLoose
      ? activeProject.openActions.length > 0
        ? "actions"
        : activeProject.goals.length > 0
          ? "goals"
          : "threads"
      : "actions";

  const projectTab: OrbitProjectTab = (() => {
    if ((level !== "project" && level !== "goal") || !activeProject || activeProject.isLoose) {
      return parsedSearch.tab ?? "actions";
    }
    if (
      projectTabOverride !== null &&
      projectTabOverride.projectId === activeProject.id &&
      (level === "goal" || projectTabOverride.searchTab === parsedSearch.tab)
    ) {
      return projectTabOverride.tab;
    }
    if (level === "project" && parsedSearch.tab) {
      return parsedSearch.tab;
    }
    return defaultProjectTab;
  })();

  const setProjectTab = (nextTab: OrbitProjectTab, projectIdOverride?: OrbitProjectNodeId) => {
    const pid = projectIdOverride ?? activeProject?.id ?? null;
    if (!pid || pid === ORBIT_LOOSE_PROJECT_ID) return;
    setProjectTabOverride({
      projectId: pid,
      tab: nextTab,
      searchTab: parsedSearch.tab,
    });
  };

  const isActionComposer =
    level === "action" && activeAction !== null && activeAction.status === "open";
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

  // Clear local goal board face and project tab override when router navigates to another workspace route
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
      (nextTarget.orbitLevel !== "project" && nextTarget.orbitLevel !== "goal")
    ) {
      setProjectTabOverride(null);
    } else if (
      projectTabOverride !== null &&
      nextTarget.echoProjectId !== projectTabOverride.projectId
    ) {
      setProjectTabOverride(null);
    }
  });

  useEffect(() => {
    return router.subscribe("onResolved", ({ toLocation }) => {
      onRouterResolved(toLocation.pathname);
    });
  }, [router]);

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

  const headlineMeasureKey = `${world.headline}\0${world.headlineLinks.length}`;

  // Measure headline & bottom composer kept boxes (NEVER .ob-sheet) with skirt-compatible snapping
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el || face !== "orbit" || (level !== "home" && level !== "cluster")) {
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
    face === "orbit" && (level === "home" || level === "cluster") ? keptRects : undefined;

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

  const handleAskAboutAction = (scrollAskIntoView?: (() => void) | undefined) => {
    const nextAskMode = !actionAskMode;
    setActionAskMode(nextAskMode);
    if (nextAskMode) {
      scrollAskIntoView?.();
    }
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

  // Comprehensive Orbit keyboard navigation & shortcuts
  const onWindowKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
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
      if (ambientActive) {
        setDismissAmbientNonce((n) => n + 1);
        return;
      }
      if (focusedUnitId || focusedProjectId || selectedActionId || selectedProjectItemId) {
        setFocusedUnitId(null);
        setFocusedProjectId(null);
        setSelectedActionId(null);
        setSelectedProjectItemId(null);
        return;
      }
      if (face === "board") {
        handleSelectFace("orbit");
        return;
      }
      if (level === "action") {
        const action = activeAction;
        if (action) {
          const linkedCheck = action.checkId ? (state.checks.get(action.checkId) ?? null) : null;
          const goalId = linkedCheck?.goalId ?? null;
          const projectId = action.echoProjectId;
          if (projectId && goalId && state.goals.has(goalId)) {
            goGoal(projectId, goalId);
            return;
          }
          if (projectId && state.projects.has(projectId)) {
            goProject(projectId);
            return;
          }
        }
        goHome();
        return;
      }
      if (level === "goal" && activeProject && !activeProject.isLoose) {
        setProjectTab("goals", activeProject.id);
        goProject(activeProject.id as EchoProjectId);
        return;
      }
      if (level === "cluster" || level === "project" || level === "loose") {
        goHome();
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

    // /: focus bottom Orbit composer
    if (key === "/") {
      event.preventDefault();
      setFocusInputNonce((n) => n + 1);
      return;
    }

    // R: on open/snoozed Action stage focus answer composer
    if ((key === "r" || key === "R") && isActionComposer) {
      event.preventDefault();
      setActionAskMode(false);
      setFocusInputNonce((n) => n + 1);
      return;
    }

    // J / K: next / previous open Action (ignored on Board face; scoped cleanly per level)
    if (key === "j" || key === "J" || key === "k" || key === "K") {
      if (face === "board") return;
      const dir = key === "j" || key === "J" ? 1 : -1;

      let scopeActions: ReadonlyArray<OrbitActionModel>;
      if (level === "cluster" && activeCluster) {
        const memberSet = new Set<OrbitProjectNodeId>(
          activeCluster.id === ORBIT_IDLE_UNIT_ID
            ? world.idleProjects.map((p) => p.id)
            : activeCluster.projects,
        );
        scopeActions = world.openActions.filter((a) => memberSet.has(a.projectNodeId));
      } else if (level === "loose") {
        scopeActions =
          world.looseProject?.openActions ??
          world.openActions.filter((a) => a.echoProjectId === null);
      } else if (level === "project" && activeProject) {
        scopeActions = activeProject.openActions;
      } else if (level === "goal" && activeProject && activeGoal) {
        const goalActions = activeProject.openActions.filter((a) => a.goalId === activeGoal?.id);
        scopeActions = goalActions.length > 0 ? goalActions : activeProject.openActions;
      } else {
        scopeActions = world.openActions;
      }

      if (scopeActions.length === 0) return;
      event.preventDefault();

      if (level === "action" && activeAction) {
        const idx = scopeActions.findIndex((a) => a.id === activeAction?.id);
        const nextIdx = idx < 0 ? 0 : (idx + dir + scopeActions.length) % scopeActions.length;
        const nextAction = scopeActions[nextIdx];
        if (nextAction) goAction(nextAction.id);
        return;
      }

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

      if (level === "home" || level === "cluster") {
        const parentCluster = world.clusters.find((c) =>
          c.projects.includes(nextAction.projectNodeId as EchoProjectId),
        );
        setFocusedUnitId(
          level === "home" && parentCluster ? parentCluster.id : nextAction.projectNodeId,
        );
        setFocusedProjectId(nextAction.projectNodeId);
        setSelectedActionId(nextAction.id);
      } else if (level === "project") {
        setProjectTab("actions");
        setSelectedActionId(nextAction.id);
        setSelectedProjectItemId(`action:${nextAction.id}`);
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
        setSelectedProjectItemId(
          matchingCheck ? `check:${matchingCheck.id}` : `action:${nextAction.id}`,
        );
      } else if (level === "loose") {
        setSelectedActionId(nextAction.id);
        setSelectedProjectItemId(`action:${nextAction.id}`);
      }
      return;
    }

    // Arrow keys: spatial neighbor navigation on Home & Cluster galaxy canvas
    if (
      (level === "home" || level === "cluster") &&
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
        const leadMember = neighbor.visibleMembers[0]?.projectId ?? null;
        setFocusedUnitId(neighbor.id);
        setFocusedProjectId(leadMember);
        if (neighbor.kind === "cluster" || neighbor.kind === "idle") {
          setSelectedActionId(null);
        } else {
          const p = leadMember ? world.projectsById.get(leadMember) : null;
          setSelectedActionId(p?.openActions[0]?.id ?? null);
        }
      }
      return;
    }

    // Enter: activate focused item on Home/Cluster/Project/Goal/Loose views
    if (key === "Enter" && face === "orbit") {
      const el = event.target instanceof Element ? event.target : null;
      if (el?.closest('button, a[href], [role="button"], [role="menuitem"], [role="option"]')) {
        return;
      }

      if (level === "home" || level === "cluster") {
        const focusedIsCluster =
          focusedUnitId !== null &&
          (focusedUnitId === ORBIT_IDLE_UNIT_ID ||
            world.clusters.some((c) => c.id === focusedUnitId));

        if (selectedActionId) {
          event.preventDefault();
          goAction(selectedActionId);
          return;
        }
        if (focusedIsCluster && focusedUnitId) {
          event.preventDefault();
          goHome({ cluster: focusedUnitId });
          return;
        }
        if (focusedProjectId) {
          event.preventDefault();
          goProject(focusedProjectId);
          return;
        }

        // Calm Home / Cluster: 1st Enter focuses the lead open Action, 2nd Enter opens it
        const leadAction =
          level === "cluster" && activeCluster
            ? (() => {
                const memberSet = new Set<OrbitProjectNodeId>(
                  activeCluster.id === ORBIT_IDLE_UNIT_ID
                    ? world.idleProjects.map((p) => p.id)
                    : activeCluster.projects,
                );
                return world.openActions.find((a) => memberSet.has(a.projectNodeId)) ?? null;
              })()
            : (world.openActions[0] ?? null);
        if (leadAction) {
          event.preventDefault();
          const parentCluster = world.clusters.find((c) =>
            c.projects.includes(leadAction.projectNodeId as EchoProjectId),
          );
          setFocusedUnitId(
            level === "home" && parentCluster ? parentCluster.id : leadAction.projectNodeId,
          );
          setFocusedProjectId(leadAction.projectNodeId);
          setSelectedActionId(leadAction.id);
        }
        return;
      }

      if (level === "project" || level === "goal" || level === "loose") {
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

  const boardScopeProjectId: EchoProjectId | null =
    (level === "project" || level === "goal") && activeProject && !activeProject.isLoose
      ? (activeProject.id as EchoProjectId)
      : null;

  const isInitialLoading =
    !state.hydrated && (state.status === "disconnected" || state.status === "connecting");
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
        <EchoMark size={76} working aria-label="Loading Echo" />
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
        activeProject={activeProject}
        isIdleZoom={isIdleZoom}
        renamingClusterId={renamingClusterId}
        isFullscreen={isFullscreen}
        chatOpen={showSheet}
        onCloseChat={() => setSheetOpen(false)}
        onGoHome={() => goHome()}
        onCalm={handleCalm}
        onGoCluster={(cid) => goHome({ cluster: cid })}
        onGoProject={(pid) => {
          if (level === "goal" && pid === activeProject?.id) {
            setProjectTab("goals", pid);
          }
          goProject(pid);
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

      <OrbitActionSessionScope
        key={activeAction?.id ?? "__none__"}
        actionId={activeAction?.id ?? null}
      >
        {(actionSession) => (
          <>
            {/* Main workspace body */}
            <main className="ob-main">
              {isInitialUnavailable ? (
                <div className="ob-empty-home" data-orbit-unavailable="">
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
                  <Empty className="max-w-lg">
                    <EmptyHeader>
                      <EmptyTitle>Echo is ready on {world.masterEnvName}.</EmptyTitle>
                      <EmptyDescription>
                        Create a project to group repositories, define goals with verifiable checks,
                        and let the orchestrator keep everything moving in orbit.
                      </EmptyDescription>
                    </EmptyHeader>
                    <Button size="sm" onClick={() => setCreateProjectOpen(true)}>
                      <FolderPlusIcon className="size-4" />
                      <span>New project</span>
                    </Button>
                  </Empty>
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
                  onStartRenameCluster={setRenamingClusterId}
                  onSelectHeadlineLink={handleSelectHeadlineLink}
                  onLaidChange={(nextLaid) => {
                    laidRef.current = nextLaid;
                  }}
                  keptRects={activeKeptRects}
                  highlightedProjectIds={
                    ambientHighlightedProjects.size > 0 ? ambientHighlightedProjects : undefined
                  }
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
                    setProjectTab("goals", pid);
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
                  actionAskMode={actionAskMode}
                  actionSession={actionSession}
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
                  onAskAboutAction={() => handleAskAboutAction(actionSession.scrollAskIntoView)}
                />
              )}
            </main>

            {/* Floating bottom composer & unboxed two-step Orchestrator conversation */}
            <OrbitComposer
              level={level}
              face={face}
              metrics={metrics}
              projects={world.projects}
              activeProject={activeProject}
              activeAction={activeAction}
              actionSession={isActionComposer ? actionSession : null}
              background={background}
              sheetOpen={sheetOpen}
              onSheetOpenChange={setSheetOpen}
              actionAskMode={actionAskMode}
              onActionAskModeChange={setActionAskMode}
              focusedAction={focusedActionModel}
              focusedCheck={focusedCheckModel}
              focusedThread={focusedThreadModel}
              focusInputNonce={focusInputNonce}
              onOpenAction={(aid) => goAction(aid)}
              onOpenProject={(pid) => goProject(pid)}
              onOpenThread={(envId, tid) => goThread(envId, tid)}
              onAmbientStateChange={(active, ids) => {
                setAmbientActive(active);
                setAmbientHighlightedProjects(ids);
              }}
              dismissAmbientNonce={dismissAmbientNonce}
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
          </>
        )}
      </OrbitActionSessionScope>

      {/* Native T3 Code sidebar footer utility icons (Settings, PRs, Issues, Usage, Updates) */}
      <div className="ob-footer-chrome" data-orbit-footer-chrome="">
        <SidebarChromeFooter />
      </div>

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
