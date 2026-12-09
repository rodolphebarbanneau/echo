import { selectBoardsForScope } from "@echo/client-runtime/state/boards";
import { ECHO_RPC_METHODS, type Board, type EchoProjectId } from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BlocksIcon,
  CheckIcon,
  Grid2x2PlusIcon,
  LayoutGridIcon,
  Maximize2Icon,
  Minimize2Icon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useEcho } from "../EchoProvider";
import { isDefaultBoard } from "../boards/BoardView.logic";
import { EchoMark, ProjectMonogram } from "../components/EchoBrand";
import { EchoCornerMenu } from "../components/EchoCornerMenu";
import { useBoardEditStore } from "../stores/boardEditStore";
import { useOrbitLayoutStore } from "../stores/orbitLayoutStore";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  Button,
  Kbd,
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  SharedTooltipTrigger,
  cn,
  isElectron,
  navigateHistory,
  toastManager,
  useCanNavigateHistory,
} from "../t3";
import {
  ORBIT_IDLE_UNIT_ID,
  type OrbitCluster,
  type OrbitFace,
  type OrbitLayoutMode,
  type OrbitLevel,
  type OrbitMetrics,
  type OrbitProjectModel,
  type OrbitWorldModel,
} from "./orbitTypes";

const OB_FACES_SMALL = 900;
const OB_FACES_WIDE = 1536;
const OB_FACES_GAP = 24;
const OB_FACES_SIDE = 36;

const LAYOUT_OPTIONS: ReadonlyArray<{
  readonly value: OrbitLayoutMode;
  readonly title: string;
  readonly description: string;
}> = [
  {
    value: "",
    title: "Free",
    description: "Drag anywhere, snap to orbits",
  },
  {
    value: "needs",
    title: "Needs you first",
    description: "Urgent projects nearest the centre",
  },
  {
    value: "order",
    title: "In order",
    description: "Two balanced columns, drag to reorder",
  },
];

function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
}

function OrbitHistoryNavButtons({
  canGoBack,
  canGoForward,
  backShortcut,
  forwardShortcut,
  onBack,
  onForward,
}: {
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly backShortcut: string;
  readonly forwardShortcut: string;
  readonly onBack: () => void;
  readonly onForward: () => void;
}) {
  return (
    <span className="ob-nav !hidden md:!inline-flex">
      <SharedTooltipTrigger
        render={
          <button
            type="button"
            aria-label="Back"
            disabled={!canGoBack}
            onClick={onBack}
          />
        }
        label={
          <span className="inline-flex items-center gap-1.5">
            <span>Back</span>
            <Kbd>{backShortcut}</Kbd>
          </span>
        }
        side="bottom"
      >
        <ArrowLeftIcon className="size-3.5" />
      </SharedTooltipTrigger>

      <SharedTooltipTrigger
        render={
          <button
            type="button"
            aria-label="Forward"
            disabled={!canGoForward}
            onClick={onForward}
          />
        }
        label={
          <span className="inline-flex items-center gap-1.5">
            <span>Forward</span>
            <Kbd>{forwardShortcut}</Kbd>
          </span>
        }
        side="bottom"
      >
        <ArrowRightIcon className="size-3.5" />
      </SharedTooltipTrigger>
    </span>
  );
}

function OrbitHistoryNavWithApi({
  backShortcut,
  forwardShortcut,
}: {
  readonly backShortcut: string;
  readonly forwardShortcut: string;
}) {
  const canGoBack = useCanNavigateHistory("back");
  const canGoForward = useCanNavigateHistory("forward");
  return (
    <OrbitHistoryNavButtons
      canGoBack={canGoBack}
      canGoForward={canGoForward}
      backShortcut={backShortcut}
      forwardShortcut={forwardShortcut}
      onBack={() => navigateHistory("back")}
      onForward={() => navigateHistory("forward")}
    />
  );
}

function OrbitHistoryNav() {
  const mac = isMacPlatform();
  const backShortcut = mac ? "⌘[" : "Alt+←";
  const forwardShortcut = mac ? "⌘]" : "Alt+→";
  const hasNavApi =
    typeof window !== "undefined" &&
    "navigation" in window &&
    Boolean((window as unknown as { navigation?: unknown }).navigation);

  if (hasNavApi) {
    return (
      <OrbitHistoryNavWithApi
        backShortcut={backShortcut}
        forwardShortcut={forwardShortcut}
      />
    );
  }

  return (
    <OrbitHistoryNavButtons
      canGoBack
      canGoForward
      backShortcut={backShortcut}
      forwardShortcut={forwardShortcut}
      onBack={() => window.history.back()}
      onForward={() => window.history.forward()}
    />
  );
}

export interface OrbitTopBarProps {
  readonly world: OrbitWorldModel;
  readonly metrics: OrbitMetrics;
  readonly level: OrbitLevel;
  readonly face: OrbitFace;
  readonly boardSlug: string | null;
  readonly activeCluster: OrbitCluster | null;
  readonly activeProject: OrbitProjectModel | null;
  readonly isIdleZoom?: boolean | undefined;
  readonly renamingClusterId: string | null;
  readonly isFullscreen: boolean;
  readonly onGoHome: () => void;
  readonly onCalm: () => void;
  readonly onGoCluster: (clusterId: string) => void;
  readonly onGoProject: (projectId: EchoProjectId) => void;
  readonly onSelectFace: (face: OrbitFace, boardSlug?: string | null) => void;
  readonly onStartRenameCluster: (clusterId: string | null) => void;
  readonly onToggleFullscreen: () => void;
  readonly onExitOrbit: () => void;
}

function formatFullscreenClock(now: Date): string {
  const day = now.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
  const time = now.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
  return `${day}, ${time}`;
}

function OrbitBoardRenameInline({
  board,
  onCommit,
}: {
  readonly board: Board;
  readonly onCommit: (board: Board, title: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState(board.title);
  const [saving, setSaving] = useState(false);

  const commit = async () => {
    if (saving) return;
    const trimmed = draft.trim();
    if (!trimmed) {
      setDraft(board.title);
      return;
    }
    if (trimmed === board.title) return;
    setSaving(true);
    try {
      await onCommit(board, trimmed);
    } finally {
      setSaving(false);
    }
  };

  return (
    <span className="inline-flex h-7 items-center gap-1 rounded-md border border-input bg-background px-2 text-xs font-medium text-foreground">
      <PencilIcon className="size-3 shrink-0 text-muted-foreground" />
      <span className="relative inline-flex items-center">
        <span aria-hidden="true" className="invisible min-w-[2ch] whitespace-pre px-0.5 text-xs">
          {draft || board.title || " "}
        </span>
        <input
          type="text"
          size={1}
          maxLength={32}
          data-orbit-inline-input=""
          aria-label={`Rename board ${board.title}`}
          value={draft}
          disabled={saving}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => void commit()}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              e.currentTarget.blur();
            } else if (e.key === "Escape") {
              e.preventDefault();
              setDraft(board.title);
              e.currentTarget.blur();
            }
          }}
          className="absolute inset-0 w-full min-w-0 bg-transparent px-0.5 text-xs font-medium text-foreground outline-none"
        />
      </span>
    </span>
  );
}

/**
 * Unified borderless top chrome for Echo Overview (Orbit):
 * - Left: EchoMark + clickable breadcrumb path + Back/Forward history arrows
 * - Center: Strictly centered `Overview` + board tabs with zero-shift bolding and non-thrashing collision collapse
 * - Right: Fullscreen clock, collapsed Boards menu, Board tools, Layout selector, Fullscreen (F), Dashboard (V), and Account menu
 */
export function OrbitTopBar({
  world,
  metrics,
  level,
  face,
  boardSlug,
  activeCluster,
  activeProject,
  isIdleZoom,
  renamingClusterId,
  isFullscreen,
  onGoHome,
  onCalm,
  onGoCluster,
  onGoProject,
  onSelectFace,
  onStartRenameCluster,
  onToggleFullscreen,
  onExitOrbit,
}: OrbitTopBarProps) {
  const { state, mutate } = useEcho();
  const navigate = useNavigate();
  const editing = useBoardEditStore((s) => s.editing);
  const toggleEditing = useBoardEditStore((s) => s.toggleEditing);
  const setEditing = useBoardEditStore((s) => s.setEditing);
  const requestAddWidget = useBoardEditStore((s) => s.requestAddWidget);
  const requestNewBoard = useBoardEditStore((s) => s.requestNewBoard);

  const layoutMode = useOrbitLayoutStore((s) => s.layoutMode);
  const placesByScope = useOrbitLayoutStore((s) => s.placesByScope);
  const orderByScope = useOrbitLayoutStore((s) => s.orderByScope);
  const storeClusters = useOrbitLayoutStore((s) => s.clusters);
  const setLayoutMode = useOrbitLayoutStore((s) => s.setLayoutMode);
  const clearPlaces = useOrbitLayoutStore((s) => s.clearPlaces);
  const renameCluster = useOrbitLayoutStore((s) => s.renameCluster);

  const [clusterDraft, setClusterDraft] = useState(activeCluster?.name ?? "");
  const [clockText, setClockText] = useState(() => formatFullscreenClock(new Date()));
  const [facesCollapsedByCollision, setFacesCollapsedByCollision] = useState(false);
  const [deleteBoardTarget, setDeleteBoardTarget] = useState<Board | null>(null);

  const crumbRef = useRef<HTMLDivElement | null>(null);
  const facesRef = useRef<HTMLDivElement | null>(null);
  const rightRef = useRef<HTMLDivElement | null>(null);
  const lastFacesWidthRef = useRef<number>(280);
  const clusterNameInputRef = useRef<HTMLInputElement | null>(null);

  const effectiveIdleZoom = isIdleZoom ?? activeCluster?.id === ORBIT_IDLE_UNIT_ID;

  useEffect(() => {
    if (activeCluster && !effectiveIdleZoom && renamingClusterId === activeCluster.id) {
      setClusterDraft(activeCluster.name);
      window.requestAnimationFrame(() => {
        clusterNameInputRef.current?.focus();
        clusterNameInputRef.current?.select();
      });
    }
  }, [activeCluster?.id, activeCluster?.name, effectiveIdleZoom, renamingClusterId]);

  useEffect(() => {
    if (!isFullscreen) return;
    setClockText(formatFullscreenClock(new Date()));
    const id = window.setInterval(() => {
      setClockText(formatFullscreenClock(new Date()));
    }, 30_000);
    return () => window.clearInterval(id);
  }, [isFullscreen]);

  const canBoard =
    (level === "home" && !world.isEmptyHome) ||
    level === "cluster" ||
    level === "project" ||
    level === "goal";
  const boardScopeProjectId: EchoProjectId | null =
    (level === "project" || level === "goal") && activeProject && !activeProject.isLoose
      ? (activeProject.id as EchoProjectId)
      : null;
  const boards = canBoard ? selectBoardsForScope(state, boardScopeProjectId) : [];
  const activeBoard: Board | null =
    face === "board"
      ? ((boardSlug ? boards.find((b) => b.slug === boardSlug) : null) ?? boards[0] ?? null)
      : null;
  const canDeleteActiveBoard = activeBoard !== null && !isDefaultBoard(activeBoard);

  const isSmallWidth = metrics.W < OB_FACES_SMALL;
  const maxShownBoards = metrics.W >= OB_FACES_WIDE ? 5 : 3;
  const baseShown = boards.slice(0, maxShownBoards);
  const shownBoards: ReadonlyArray<Board> =
    activeBoard && baseShown.length > 0 && !baseShown.some((b) => b.id === activeBoard.id)
      ? [...baseShown.slice(0, -1), activeBoard]
      : baseShown;
  const overflowBoards = boards.filter((b) => !shownBoards.some((s) => s.id === b.id));

  const measureKey = [
    Math.round(metrics.W),
    level,
    face,
    editing ? "1" : "0",
    activeBoard?.id ?? "",
    activeCluster?.id ?? "",
    activeCluster?.name ?? "",
    activeProject?.id ?? "",
    boards.map((b) => b.title).join("/"),
  ].join("|");

  // Single-pass non-thrashing collision check using cached .ob-faces width
  useLayoutEffect(() => {
    if (!canBoard || isSmallWidth) {
      setFacesCollapsedByCollision(false);
      return;
    }
    const crumbEl = crumbRef.current;
    const rightEl = rightRef.current;
    if (!crumbEl || !rightEl) return;

    const facesEl = facesRef.current;
    if (facesEl) {
      const measured = facesEl.getBoundingClientRect().width;
      if (measured > 0) {
        lastFacesWidthRef.current = measured;
      }
    }

    const crumbRect = crumbEl.getBoundingClientRect();
    const rightRect = rightEl.getBoundingClientRect();
    const headerRect = crumbEl.parentElement?.getBoundingClientRect();
    const centerX = headerRect ? headerRect.left + headerRect.width / 2 : metrics.W / 2;
    const availableHalf = Math.min(centerX - crumbRect.right, rightRect.left - centerX);
    const neededHalf = lastFacesWidthRef.current / 2 + OB_FACES_GAP + OB_FACES_SIDE;
    const shouldCollapse = availableHalf < neededHalf;
    setFacesCollapsedByCollision((prev) => (prev === shouldCollapse ? prev : shouldCollapse));
  }, [canBoard, isSmallWidth, measureKey, metrics.W, facesCollapsedByCollision]);

  const facesInMenu = isSmallWidth || facesCollapsedByCollision;

  const handleRenameBoard = async (board: Board, trimmed: string) => {
    try {
      await mutate<Board>(ECHO_RPC_METHODS.boardsRename, {
        boardId: board.id,
        title: trimmed,
      });
      toastManager.add({ title: `Renamed board to "${trimmed}"`, type: "success" });
    } catch (err) {
      toastManager.add({
        title: "Could not rename board",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    }
  };

  const handleConfirmDeleteBoard = async () => {
    const targetBoard = deleteBoardTarget;
    if (!targetBoard) return;
    setDeleteBoardTarget(null);
    try {
      await mutate(ECHO_RPC_METHODS.boardsDelete, { boardId: targetBoard.id });
      toastManager.add({ title: `Deleted board "${targetBoard.title}"`, type: "success" });
      setEditing(false);
      const fallback = boards.find((b) => b.id !== targetBoard.id) ?? null;
      onSelectFace("board", fallback?.slug ?? null);
    } catch (err) {
      toastManager.add({
        title: "Could not delete board",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    }
  };

  const handleCommitClusterRename = () => {
    if (!activeCluster || effectiveIdleZoom) return;
    const trimmed = clusterDraft.trim();
    if (trimmed && trimmed !== activeCluster.name) {
      renameCluster(activeCluster.id, trimmed);
    }
    onStartRenameCluster(null);
  };

  const handleTriggerNewBoard = () => {
    requestNewBoard();
    if (face !== "board") {
      onSelectFace("board", boards[0]?.slug ?? null);
    }
  };

  const parentClusterForProject: OrbitCluster | null =
    activeProject && !activeProject.isLoose
      ? (world.clusters.find((c) => c.projects.includes(activeProject.id as EchoProjectId)) ?? null)
      : null;

  const showLayoutMenu =
    (level === "home" || level === "cluster") && face === "orbit" && world.projects.length > 0;

  const layoutScope =
    level === "cluster" && activeCluster ? `cluster:${activeCluster.id}` : "home";
  const hasCustomPlaces = Object.keys(placesByScope[layoutScope] ?? {}).length > 0;
  const hasCustomOrder = (orderByScope[layoutScope]?.length ?? 0) > 0;
  const hasClusterAnchors =
    layoutScope === "home" && storeClusters.some((c) => c.at !== undefined);
  const canResetPlaces = hasCustomPlaces || hasCustomOrder || hasClusterAnchors;

  return (
    <>
      <header
        data-orbit-topbar=""
        className={cn(
          "ob-topbar",
          isElectron && "drag-region",
          isElectron &&
            "wco:!pl-(--workspace-controls-left) wco:!pr-(--workspace-native-controls-inset)",
        )}
      >
        {/* Left: Echo mark + breadcrumb trail + Back/Forward history */}
        <div ref={crumbRef} className="ob-crumb [-webkit-app-region:no-drag]">
          <button
            type="button"
            className={cn("ob-home", level === "home" && !activeCluster && "here")}
            onClick={() => {
              if (level === "home" && !activeCluster && face === "orbit") {
                onCalm();
              } else {
                onGoHome();
              }
            }}
            aria-label="Echo Overview Home"
          >
            <EchoMark size={16} working={world.totalWorkingThreads > 0} />
            <b>Echo</b>
          </button>

          {/* Cluster / Idle segment */}
          {level === "cluster" && activeCluster ? (
            <>
              <span className="ob-crumb-sep" aria-hidden="true">
                /
              </span>
              {effectiveIdleZoom ? (
                face === "board" ? (
                  <SharedTooltipTrigger
                    render={
                      <button
                        type="button"
                        className="here"
                        onClick={() => onSelectFace("orbit")}
                      />
                    }
                    label="Back to Overview"
                    side="bottom"
                  >
                    <span>Idle</span>
                  </SharedTooltipTrigger>
                ) : (
                  <span className="here px-1.5">Idle</span>
                )
              ) : renamingClusterId === activeCluster.id ? (
                <form
                  className="inline-flex items-center"
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleCommitClusterRename();
                  }}
                >
                  <input
                    ref={clusterNameInputRef}
                    id="obName"
                    type="text"
                    autoFocus
                    maxLength={24}
                    aria-label="Name of the cluster"
                    value={clusterDraft}
                    onChange={(e) => setClusterDraft(e.target.value)}
                    onBlur={handleCommitClusterRename}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.preventDefault();
                        setClusterDraft(activeCluster.name);
                        onStartRenameCluster(null);
                      }
                    }}
                    className="ob-head-input"
                  />
                </form>
              ) : (
                <SharedTooltipTrigger
                  render={
                    <button
                      type="button"
                      className="here ob-rn"
                      onClick={() => {
                        if (face === "board") {
                          onSelectFace("orbit");
                        } else {
                          onStartRenameCluster(activeCluster.id);
                        }
                      }}
                    />
                  }
                  label={face === "board" ? "Back to Overview" : "Click to rename cluster"}
                  side="bottom"
                >
                  <span>{activeCluster.name}</span>
                </SharedTooltipTrigger>
              )}
            </>
          ) : null}

          {/* Project / Goal / Action / Loose breadcrumb segments */}
          {(level === "project" || level === "goal" || level === "action" || level === "loose") &&
          activeProject ? (
            <>
              {parentClusterForProject ? (
                <>
                  <span className="ob-crumb-sep" aria-hidden="true">
                    /
                  </span>
                  <button
                    type="button"
                    onClick={() => onGoCluster(parentClusterForProject.id)}
                  >
                    <span>{parentClusterForProject.name}</span>
                  </button>
                </>
              ) : null}
              <span className="ob-crumb-sep" aria-hidden="true">
                /
              </span>
              <button
                type="button"
                className="here"
                onClick={() => {
                  if (activeProject.isLoose) {
                    onCalm();
                    return;
                  }
                  if (level !== "project") {
                    onGoProject(activeProject.id as EchoProjectId);
                  } else if (face === "board") {
                    onSelectFace("orbit");
                  } else {
                    onCalm();
                  }
                }}
              >
                {!activeProject.isLoose ? (
                  <ProjectMonogram
                    name={activeProject.name}
                    color={activeProject.color}
                    size="sm"
                  />
                ) : null}
                <span>{activeProject.name}</span>
              </button>
            </>
          ) : null}

          {/* Back & Forward arrows matching T3 Code desktop history (safe on Safari/Firefox, hidden on phones) */}
          <OrbitHistoryNav />
        </div>

        {/* Center: Strictly centered Overview + Board tabs (auto-collapses into right menu when narrow) */}
        {canBoard && !facesInMenu ? (
          <nav
            ref={facesRef}
            aria-label="View face"
            className="ob-faces [-webkit-app-region:no-drag]"
            data-orbit-faces=""
          >
            <button
              type="button"
              className={cn("ob-face", face === "orbit" && "on")}
              data-n="Overview"
              aria-current={face === "orbit" ? "page" : undefined}
              onClick={() => onSelectFace("orbit")}
            >
              <span>Overview</span>
            </button>

            {shownBoards.map((board) => {
              const isActive = face === "board" && activeBoard?.id === board.id;
              if (isActive && editing) {
                return (
                  <div
                    key={`${board.id}:${board.title}`}
                    className="inline-flex shrink-0 items-center gap-0.5"
                  >
                    <OrbitBoardRenameInline board={board} onCommit={handleRenameBoard} />
                    {!isDefaultBoard(board) ? (
                      <Menu>
                        <MenuTrigger
                          render={
                            <Button
                              variant="ghost-muted"
                              size="icon-xs"
                              aria-label={`Board options for ${board.title}`}
                            />
                          }
                        >
                          <MoreHorizontalIcon className="size-3.5" />
                        </MenuTrigger>
                        <MenuPopup align="start" sideOffset={4}>
                          <MenuItem
                            variant="destructive"
                            onClick={() => setDeleteBoardTarget(board)}
                          >
                            <Trash2Icon className="size-3.5" />
                            <span>Delete board</span>
                          </MenuItem>
                        </MenuPopup>
                      </Menu>
                    ) : null}
                  </div>
                );
              }
              return (
                <button
                  key={board.id}
                  type="button"
                  className={cn("ob-face", isActive && "on")}
                  data-n={board.title}
                  aria-current={isActive ? "page" : undefined}
                  onClick={() => onSelectFace("board", board.slug)}
                >
                  <span>{board.title}</span>
                </button>
              );
            })}

            {overflowBoards.length > 0 ? (
              <Menu>
                <MenuTrigger
                  render={
                    <button
                      type="button"
                      className="ob-face-icon"
                      aria-label="More boards"
                      title="More boards"
                    />
                  }
                >
                  <MoreHorizontalIcon className="size-3.5" />
                </MenuTrigger>
                <MenuPopup align="center" sideOffset={6} className="w-52">
                  <MenuGroup>
                    <MenuGroupLabel>More boards</MenuGroupLabel>
                    {overflowBoards.map((board) => (
                      <MenuItem
                        key={board.id}
                        onClick={() => onSelectFace("board", board.slug)}
                      >
                        <span className="flex-1 truncate">{board.title}</span>
                        {face === "board" && activeBoard?.id === board.id ? (
                          <CheckIcon className="size-3.5 text-primary" />
                        ) : null}
                      </MenuItem>
                    ))}
                  </MenuGroup>
                  <MenuSeparator />
                  <MenuItem onClick={handleTriggerNewBoard}>
                    <PlusIcon className="size-3.5" />
                    <span>New board</span>
                  </MenuItem>
                </MenuPopup>
              </Menu>
            ) : face === "board" ? (
              <SharedTooltipTrigger
                render={
                  <button
                    type="button"
                    className="ob-face-add"
                    aria-label="New board"
                    onClick={handleTriggerNewBoard}
                  />
                }
                label="New board"
                side="bottom"
              >
                <PlusIcon className="size-3.5" />
              </SharedTooltipTrigger>
            ) : null}
          </nav>
        ) : null}

        {/* Right controls (#obTop) */}
        <div
          ref={rightRef}
          id="obTop"
          className="ob-top-right [-webkit-app-region:no-drag]"
        >
          {isFullscreen ? (
            <span className="ob-clock" aria-live="off">
              {clockText}
            </span>
          ) : null}

          {/* Inline board rename when editing while centered tabs are collapsed into menu */}
          {canBoard && face === "board" && editing && facesInMenu && activeBoard ? (
            <div className="hidden items-center gap-0.5 sm:inline-flex">
              <OrbitBoardRenameInline
                key={`${activeBoard.id}:${activeBoard.title}`}
                board={activeBoard}
                onCommit={handleRenameBoard}
              />
              {canDeleteActiveBoard ? (
                <Menu>
                  <MenuTrigger
                    render={
                      <Button
                        variant="ghost-muted"
                        size="icon-xs"
                        aria-label={`Board options for ${activeBoard.title}`}
                      />
                    }
                  >
                    <MoreHorizontalIcon className="size-3.5" />
                  </MenuTrigger>
                  <MenuPopup align="end" sideOffset={4}>
                    <MenuItem
                      variant="destructive"
                      onClick={() => setDeleteBoardTarget(activeBoard)}
                    >
                      <Trash2Icon className="size-3.5" />
                      <span>Delete board</span>
                    </MenuItem>
                  </MenuPopup>
                </Menu>
              ) : null}
            </div>
          ) : null}

          {/* Collapsed face/board menu when viewport < 900px or colliding */}
          {canBoard && facesInMenu ? (
            <Menu>
              <MenuTrigger
                render={
                  <button
                    type="button"
                    className={cn("ob-allb", face === "board" && "on")}
                    aria-label="Switch between Overview and boards"
                    data-orbit-collapsed-faces=""
                  />
                }
              >
                <LayoutGridIcon className="size-3.5" />
                {face === "board" && activeBoard ? (
                  <span className="max-w-24 truncate">{activeBoard.title}</span>
                ) : null}
              </MenuTrigger>
              <MenuPopup align="end" sideOffset={6} className="w-52">
                <MenuGroup>
                  <MenuItem onClick={() => onSelectFace("orbit")}>
                    <span className="flex-1">Overview</span>
                    {face === "orbit" ? <CheckIcon className="size-3.5 text-primary" /> : null}
                  </MenuItem>
                </MenuGroup>
                {boards.length > 0 ? (
                  <>
                    <MenuSeparator />
                    <MenuGroup>
                      <MenuGroupLabel>Boards</MenuGroupLabel>
                      {boards.map((board) => (
                        <MenuItem
                          key={board.id}
                          onClick={() => onSelectFace("board", board.slug)}
                        >
                          <span className="flex-1 truncate">{board.title}</span>
                          {face === "board" && activeBoard?.id === board.id ? (
                            <CheckIcon className="size-3.5 text-primary" />
                          ) : null}
                        </MenuItem>
                      ))}
                    </MenuGroup>
                  </>
                ) : null}
                <MenuSeparator />
                <MenuItem onClick={handleTriggerNewBoard}>
                  <PlusIcon className="size-3.5" />
                  <span>New board</span>
                </MenuItem>
                {canDeleteActiveBoard && activeBoard ? (
                  <MenuItem
                    variant="destructive"
                    onClick={() => setDeleteBoardTarget(activeBoard)}
                  >
                    <Trash2Icon className="size-3.5" />
                    <span>Delete board</span>
                  </MenuItem>
                ) : null}
              </MenuPopup>
            </Menu>
          ) : null}

          {/* Board edit/add tools when face === "board" */}
          {canBoard && face === "board" ? (
            <>
              <SharedTooltipTrigger
                render={
                  <Button
                    variant="ghost-muted"
                    size="icon-sm"
                    aria-label="Add a widget"
                    onClick={() => requestAddWidget()}
                  />
                }
                label="Add a widget"
                side="bottom"
              >
                <Grid2x2PlusIcon className="size-4" />
              </SharedTooltipTrigger>

              {editing ? (
                <>
                  <SharedTooltipTrigger
                    render={
                      <Button
                        variant="ghost-muted"
                        size="icon-sm"
                        aria-label="All widgets"
                        onClick={() => {
                          setEditing(false);
                          void navigate({ to: "/settings/widgets" });
                        }}
                      />
                    }
                    label="All widgets"
                    side="bottom"
                  >
                    <BlocksIcon className="size-4" />
                  </SharedTooltipTrigger>

                  <Button
                    className="hidden sm:inline-flex"
                    size="sm"
                    onClick={() => setEditing(false)}
                  >
                    Done
                  </Button>
                </>
              ) : (
                <SharedTooltipTrigger
                  render={
                    <Button
                      className="hidden sm:inline-flex"
                      variant="ghost-muted"
                      size="icon-sm"
                      aria-label="Edit the board"
                      onClick={() => toggleEditing()}
                    />
                  }
                  label="Edit the board"
                  side="bottom"
                >
                  <PencilIcon className="size-4" />
                </SharedTooltipTrigger>
              )}
            </>
          ) : null}

          {/* Layout menu on Home/Cluster Overview */}
          {showLayoutMenu ? (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    variant="ghost-muted"
                    size="icon-sm"
                    aria-label="Layout"
                    data-orbit-layout-trigger=""
                  />
                }
              >
                <SlidersHorizontalIcon className="size-4" />
              </MenuTrigger>
              <MenuPopup align="end" sideOffset={6} className="w-60">
                <MenuGroup>
                  <MenuGroupLabel>Layout</MenuGroupLabel>
                  {LAYOUT_OPTIONS.map((option) => {
                    const active = layoutMode === option.value;
                    return (
                      <MenuItem
                        key={option.value || "free"}
                        className="items-start py-1.5"
                        onClick={() => {
                          if (layoutMode !== option.value) {
                            setLayoutMode(option.value);
                          }
                          onCalm();
                        }}
                      >
                        {active ? (
                          <CheckIcon className="mt-0.5 size-3.5 shrink-0 text-primary" />
                        ) : (
                          <span aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
                        )}
                        <div className="flex min-w-0 flex-1 flex-col">
                          <span className="font-medium text-foreground">{option.title}</span>
                          <span className="text-[11px] leading-snug text-muted-foreground">
                            {option.description}
                          </span>
                        </div>
                      </MenuItem>
                    );
                  })}
                </MenuGroup>
                <MenuSeparator />
                <MenuItem
                  disabled={!canResetPlaces}
                  onClick={() => {
                    clearPlaces(layoutScope);
                    onCalm();
                    toastManager.add({
                      title:
                        layoutMode === "order" ? "Reset project order" : "Reset project places",
                      type: "success",
                    });
                  }}
                >
                  <RotateCcwIcon className="size-3.5" />
                  <span>{layoutMode === "order" ? "Reset order" : "Reset places"}</span>
                </MenuItem>
              </MenuPopup>
            </Menu>
          ) : null}

          {/* Fullscreen toggle (F) */}
          <SharedTooltipTrigger
            render={
              <Button
                variant="ghost-muted"
                size="icon-sm"
                aria-label={isFullscreen ? "Exit full screen" : "Full screen"}
                data-orbit-fullscreen-btn=""
                onClick={onToggleFullscreen}
              />
            }
            label={
              <span className="inline-flex items-center gap-1.5">
                <span>{isFullscreen ? "Exit full screen" : "Full screen"}</span>
                <Kbd>F</Kbd>
              </span>
            }
            side="bottom"
          >
            {isFullscreen ? (
              <Minimize2Icon className="size-4" />
            ) : (
              <Maximize2Icon className="size-4" />
            )}
          </SharedTooltipTrigger>

          {/* Exit Overview → Back to Dashboard (V) */}
          <SharedTooltipTrigger
            render={
              <Button
                variant="ghost-muted"
                size="icon-sm"
                aria-label="Back to the dashboard"
                data-orbit-exit-btn=""
                onClick={onExitOrbit}
              />
            }
            label={
              <span className="inline-flex items-center gap-1.5">
                <span>Back to the dashboard</span>
                <Kbd>V</Kbd>
              </span>
            }
            side="bottom"
          >
            <XIcon className="size-4" />
          </SharedTooltipTrigger>

          <EchoCornerMenu />
        </div>
      </header>

      {/* Delete board confirmation dialog for non-default Orbit boards */}
      <AlertDialog
        open={deleteBoardTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteBoardTarget(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete board &ldquo;{deleteBoardTarget?.title}&rdquo;?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This removes the board tab and its widget placement. Built-in and custom widgets
              themselves remain available.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline">Cancel</Button>} />
            <Button variant="destructive" onClick={() => void handleConfirmDeleteBoard()}>
              Delete board
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
