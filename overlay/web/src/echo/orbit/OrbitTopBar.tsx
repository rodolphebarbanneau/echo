import { selectBoardsForScope } from "@echo/client-runtime/state/boards";
import { ECHO_RPC_METHODS, type Board, type EchoProjectId } from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BlocksIcon,
  Columns2Icon,
  Grid2x2PlusIcon,
  LayoutGridIcon,
  Maximize2Icon,
  Minimize2Icon,
  MoreHorizontalIcon,
  OrbitIcon,
  PencilIcon,
  PlusIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
  TargetIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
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
  Input,
  Kbd,
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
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
  readonly radioValue: "free" | "needs" | "order";
  readonly title: string;
  readonly description: string;
  readonly icon: typeof OrbitIcon;
}> = [
  {
    value: "",
    radioValue: "free",
    title: "Free",
    description: "Drag anywhere, snap to orbits",
    icon: OrbitIcon,
  },
  {
    value: "needs",
    radioValue: "needs",
    title: "Needs you first",
    description: "Urgent projects nearest center",
    icon: TargetIcon,
  },
  {
    value: "order",
    radioValue: "order",
    title: "In order",
    description: "Two balanced columns, drag to reorder",
    icon: Columns2Icon,
  },
];

function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
}

function OrbitHistoryNavButtons({
  canGoBack,
  canGoForward,
  backLabel = "Back",
  backShortcut,
  forwardShortcut,
  alwaysVisible = false,
  backTestAttr = false,
  onBack,
  onForward,
}: {
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly backLabel?: string;
  readonly backShortcut: string;
  readonly forwardShortcut: string;
  readonly alwaysVisible?: boolean;
  readonly backTestAttr?: boolean;
  readonly onBack: () => void;
  readonly onForward: () => void;
}) {
  return (
    <span className={cn("ob-nav", alwaysVisible ? "!inline-flex" : "!hidden md:!inline-flex")}>
      <SharedTooltipTrigger
        render={
          <Button
            variant="ghost-muted"
            size="icon-sm"
            aria-label={backLabel}
            data-orbit-chat-back={backTestAttr ? "" : undefined}
            disabled={!canGoBack}
            onClick={onBack}
          />
        }
        label={
          <span className="inline-flex items-center gap-1.5">
            <span>{backLabel}</span>
            <Kbd>{backShortcut}</Kbd>
          </span>
        }
        side="bottom"
      >
        <ArrowLeftIcon className="size-3.5" />
      </SharedTooltipTrigger>

      <SharedTooltipTrigger
        render={
          <Button
            variant="ghost-muted"
            size="icon-sm"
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

function OrbitHistoryNav({
  chatOpen = false,
  onCloseChat,
}: {
  readonly chatOpen?: boolean | undefined;
  readonly onCloseChat?: (() => void) | undefined;
}) {
  const mac = isMacPlatform();
  const backShortcut = mac ? "⌘[" : "Alt+←";
  const forwardShortcut = mac ? "⌘]" : "Alt+→";

  if (chatOpen && onCloseChat) {
    return (
      <OrbitHistoryNavButtons
        canGoBack
        canGoForward={false}
        backLabel="Back to Overview"
        backShortcut="Esc"
        forwardShortcut={forwardShortcut}
        alwaysVisible
        backTestAttr
        onBack={onCloseChat}
        onForward={() => {}}
      />
    );
  }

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
  readonly chatOpen?: boolean | undefined;
  readonly onCloseChat?: (() => void) | undefined;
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

function OrbitFullscreenClock() {
  const [clockText, setClockText] = useState(() => formatFullscreenClock(new Date()));

  useEffect(() => {
    const id = window.setInterval(() => {
      setClockText(formatFullscreenClock(new Date()));
    }, 30_000);
    return () => window.clearInterval(id);
  }, []);

  return (
    <span className="ob-clock" aria-live="off">
      {clockText}
    </span>
  );
}

function OrbitClusterRenameForm({
  cluster,
  onCommit,
  onCancel,
}: {
  readonly cluster: OrbitCluster;
  readonly onCommit: (name: string) => void;
  readonly onCancel: () => void;
}) {
  const [draft, setDraft] = useState(cluster.name);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const frameId = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, []);

  const commit = () => {
    const trimmed = draft.trim();
    if (trimmed && trimmed !== cluster.name) {
      onCommit(trimmed);
    }
    onCancel();
  };

  return (
    <form
      className="inline-flex items-center"
      onSubmit={(e) => {
        e.preventDefault();
        commit();
      }}
    >
      <Input
        ref={inputRef}
        id="obName"
        size="compact"
        type="text"
        autoFocus
        maxLength={24}
        aria-label="Name of the cluster"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          }
        }}
        className="w-40"
      />
    </form>
  );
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
    <div className="relative inline-flex w-36 items-center">
      <PencilIcon
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-2 z-10 size-3 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        size="compact"
        type="text"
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
        className="[&_input]:pl-6.5 [&_input]:font-medium"
      />
    </div>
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
  chatOpen = false,
  onCloseChat,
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

  const [facesCollapsedByCollision, setFacesCollapsedByCollision] = useState(false);
  const [deleteBoardTarget, setDeleteBoardTarget] = useState<Board | null>(null);
  const [previewLayoutMode, setPreviewLayoutMode] = useState<OrbitLayoutMode | null>(null);

  const crumbRef = useRef<HTMLDivElement | null>(null);
  const facesRef = useRef<HTMLDivElement | null>(null);
  const rightRef = useRef<HTMLDivElement | null>(null);
  const lastFacesWidthRef = useRef<number>(280);
  const lastMeasureKeyRef = useRef<string>("");

  const effectiveIdleZoom = isIdleZoom ?? activeCluster?.id === ORBIT_IDLE_UNIT_ID;

  const canBoard =
    !chatOpen &&
    ((level === "home" && !world.isEmptyHome) ||
      level === "cluster" ||
      level === "project" ||
      level === "goal");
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
  useEffect(() => {
    if (!canBoard || isSmallWidth) return;
    const frameId = window.requestAnimationFrame(() => {
      const crumbEl = crumbRef.current;
      const rightEl = rightRef.current;
      if (!crumbEl || !rightEl) return;

      if (!facesCollapsedByCollision) {
        const facesEl = facesRef.current;
        if (facesEl) {
          const measured = facesEl.getBoundingClientRect().width;
          if (measured > 0) {
            lastFacesWidthRef.current = measured;
          }
        }
      }

      const crumbRect = crumbEl.getBoundingClientRect();
      const rightRect = rightEl.getBoundingClientRect();
      const headerRect = crumbEl.parentElement?.getBoundingClientRect();
      const centerX = headerRect ? headerRect.left + headerRect.width / 2 : metrics.W / 2;
      const availableHalf = Math.min(centerX - crumbRect.right, rightRect.left - centerX);
      const neededHalf = lastFacesWidthRef.current / 2 + OB_FACES_GAP + OB_FACES_SIDE;
      const shouldCollapse = availableHalf < neededHalf;
      lastMeasureKeyRef.current = measureKey;
      setFacesCollapsedByCollision((prev) => (prev === shouldCollapse ? prev : shouldCollapse));
    });
    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [canBoard, facesCollapsedByCollision, isSmallWidth, measureKey, metrics.W]);

  const facesInMenu = isSmallWidth || (canBoard && facesCollapsedByCollision);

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
    !chatOpen &&
    (level === "home" || level === "cluster") &&
    face === "orbit" &&
    world.projects.length > 0;

  const layoutScope =
    level === "cluster" && activeCluster ? `cluster:${activeCluster.id}` : "home";
  const hasCustomPlaces = Object.keys(placesByScope[layoutScope] ?? {}).length > 0;
  const hasCustomOrder = (orderByScope[layoutScope]?.length ?? 0) > 0;
  const hasClusterAnchors =
    layoutScope === "home" && storeClusters.some((c) => c.at !== undefined);
  const canResetPlaces = hasCustomPlaces || hasCustomOrder || hasClusterAnchors;
  const activeLayoutRadioValue: "free" | "needs" | "order" =
    layoutMode === "needs" ? "needs" : layoutMode === "order" ? "order" : "free";
  const shownLayoutOption =
    LAYOUT_OPTIONS.find((option) => option.value === (previewLayoutMode ?? layoutMode)) ??
    LAYOUT_OPTIONS[0]!;

  return (
    <>
      <header
        data-orbit-topbar=""
        className={cn(
          "ob-topbar h-(--workspace-topbar-height)",
          isElectron && "drag-region",
          isElectron &&
            "!pl-(--workspace-controls-left) wco:!pr-(--workspace-native-controls-inset)",
        )}
      >
        {/* Left: Echo mark + breadcrumb trail + Back/Forward history */}
        <div ref={crumbRef} className="ob-crumb [-webkit-app-region:no-drag]">
          <button
            type="button"
            className={cn("ob-home", !chatOpen && level === "home" && !activeCluster && "here")}
            onClick={() => {
              if (chatOpen) {
                onCloseChat?.();
                return;
              }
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

          {chatOpen ? (
            <>
              {activeProject && !activeProject.isLoose ? (
                <>
                  <span className="ob-crumb-sep" aria-hidden="true">
                    /
                  </span>
                  <button
                    type="button"
                    onClick={() => onCloseChat?.()}
                  >
                    <ProjectMonogram
                      name={activeProject.name}
                      color={activeProject.color}
                      size="sm"
                    />
                    <span>{activeProject.name}</span>
                  </button>
                </>
              ) : null}
              <span className="ob-crumb-sep" aria-hidden="true">
                /
              </span>
              <span className="here px-1.5">Orchestrator</span>
            </>
          ) : null}

          {/* Cluster / Idle segment */}
          {!chatOpen && level === "cluster" && activeCluster ? (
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
                <OrbitClusterRenameForm
                  key={`${activeCluster.id}:${activeCluster.name}`}
                  cluster={activeCluster}
                  onCommit={(name) => renameCluster(activeCluster.id, name)}
                  onCancel={() => onStartRenameCluster(null)}
                />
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
          {!chatOpen &&
          (level === "project" || level === "goal" || level === "action" || level === "loose") &&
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

          {/* Back & Forward arrows matching T3 Code desktop history (back closes Orbit Orchestrator when open) */}
          <OrbitHistoryNav chatOpen={chatOpen} onCloseChat={onCloseChat} />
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
                  <OrbitBoardRenameInline
                    key={`${board.id}:${board.title}`}
                    board={board}
                    onCommit={handleRenameBoard}
                  />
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
                <SharedTooltipTrigger
                  render={
                    <MenuTrigger
                      render={
                        <Button
                          variant="ghost-muted"
                          size="icon-sm"
                          aria-label="More boards"
                        />
                      }
                    />
                  }
                  label="More boards"
                  side="bottom"
                >
                  <MoreHorizontalIcon className="size-3.5" />
                </SharedTooltipTrigger>
                <MenuPopup align="center" sideOffset={6} className="w-52">
                  <MenuGroup>
                    <MenuGroupLabel>More boards</MenuGroupLabel>
                    <MenuRadioGroup
                      className="space-y-0.5"
                      value={face === "board" && activeBoard ? activeBoard.id : ""}
                      onValueChange={(nextBoardId) => {
                        const target = overflowBoards.find((b) => b.id === nextBoardId);
                        if (target) onSelectFace("board", target.slug);
                      }}
                    >
                      {overflowBoards.map((board) => (
                        <MenuRadioItem key={board.id} value={board.id} closeOnClick>
                          <span className="flex min-w-0 items-center gap-2">
                            <LayoutGridIcon
                              aria-hidden="true"
                              className="size-3.5 shrink-0 text-muted-foreground in-data-checked:text-foreground"
                            />
                            <span className="min-w-0 flex-1 truncate">{board.title}</span>
                            <MenuRadioItemIndicator />
                          </span>
                        </MenuRadioItem>
                      ))}
                    </MenuRadioGroup>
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
                  <Button
                    variant="ghost-muted"
                    size="icon-sm"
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
          {isFullscreen ? <OrbitFullscreenClock /> : null}

          {/* Inline board rename when editing while centered tabs are collapsed into menu */}
          {canBoard && face === "board" && editing && facesInMenu && activeBoard ? (
            <div className="hidden items-center sm:inline-flex">
              <OrbitBoardRenameInline
                key={`${activeBoard.id}:${activeBoard.title}`}
                board={activeBoard}
                onCommit={handleRenameBoard}
              />
            </div>
          ) : null}

          {/* Collapsed face/board menu when viewport < 900px or colliding */}
          {canBoard && facesInMenu ? (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    variant="secondary"
                    size="xs"
                    className="max-w-44"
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
                <MenuRadioGroup
                  className="space-y-0.5"
                  value={face === "orbit" ? "__orbit__" : (activeBoard?.id ?? "")}
                  onValueChange={(nextValue) => {
                    if (nextValue === "__orbit__") {
                      onSelectFace("orbit");
                      return;
                    }
                    const target = boards.find((b) => b.id === nextValue);
                    if (target) onSelectFace("board", target.slug);
                  }}
                >
                  <MenuGroup>
                    <MenuRadioItem value="__orbit__" closeOnClick>
                      <span className="flex min-w-0 items-center gap-2">
                        <OrbitIcon
                          aria-hidden="true"
                          className="size-3.5 shrink-0 text-muted-foreground in-data-checked:text-foreground"
                        />
                        <span className="min-w-0 flex-1 truncate">Overview</span>
                        <MenuRadioItemIndicator />
                      </span>
                    </MenuRadioItem>
                  </MenuGroup>
                  {boards.length > 0 ? (
                    <>
                      <MenuSeparator />
                      <MenuGroup>
                        <MenuGroupLabel>Boards</MenuGroupLabel>
                        {boards.map((board) => (
                          <MenuRadioItem key={board.id} value={board.id} closeOnClick>
                            <span className="flex min-w-0 items-center gap-2">
                              <LayoutGridIcon
                                aria-hidden="true"
                                className="size-3.5 shrink-0 text-muted-foreground in-data-checked:text-foreground"
                              />
                              <span className="min-w-0 flex-1 truncate">{board.title}</span>
                              <MenuRadioItemIndicator />
                            </span>
                          </MenuRadioItem>
                        ))}
                      </MenuGroup>
                    </>
                  ) : null}
                </MenuRadioGroup>
                <MenuSeparator />
                <MenuItem onClick={handleTriggerNewBoard}>
                  <PlusIcon className="size-3.5" />
                  <span>New board</span>
                </MenuItem>
              </MenuPopup>
            </Menu>
          ) : null}

          {/* Board edit/add tools when face === "board" (Add/All/Delete strictly in edit mode) */}
          {canBoard && face === "board" ? (
            editing ? (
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

                {canDeleteActiveBoard && activeBoard ? (
                  <SharedTooltipTrigger
                    render={
                      <Button
                        variant="ghost-muted"
                        size="icon-sm"
                        aria-label="Delete board"
                        className="hover:text-destructive-foreground"
                        onClick={() => setDeleteBoardTarget(activeBoard)}
                      />
                    }
                    label="Delete board"
                    side="bottom"
                  >
                    <Trash2Icon className="size-4" />
                  </SharedTooltipTrigger>
                ) : null}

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
            )
          ) : null}

          {/* Layout menu on Home/Cluster Overview */}
          {showLayoutMenu ? (
            <Menu
              onOpenChange={(open) => {
                if (!open) setPreviewLayoutMode(null);
              }}
            >
              <SharedTooltipTrigger
                render={
                  <MenuTrigger
                    render={
                      <Button
                        variant="ghost-muted"
                        size="icon-sm"
                        aria-label="Layout"
                        data-orbit-layout-trigger=""
                      />
                    }
                  />
                }
                label="Layout"
                side="bottom"
              >
                <SlidersHorizontalIcon className="size-4" />
              </SharedTooltipTrigger>
              <MenuPopup align="end" sideOffset={6} className="w-60" data-orbit-layout-menu="">
                <MenuGroup>
                  <MenuGroupLabel>Layout</MenuGroupLabel>
                  <MenuRadioGroup
                    className="space-y-0.5"
                    value={activeLayoutRadioValue}
                    onValueChange={(nextValue) => {
                      const picked = LAYOUT_OPTIONS.find(
                        (option) => option.radioValue === nextValue,
                      );
                      if (!picked) return;
                      if (layoutMode !== picked.value) {
                        setLayoutMode(picked.value);
                      }
                      onCalm();
                    }}
                  >
                    {LAYOUT_OPTIONS.map((option) => {
                      const Icon = option.icon;
                      return (
                        <MenuRadioItem
                          key={option.radioValue}
                          value={option.radioValue}
                          closeOnClick
                          onPointerEnter={() => setPreviewLayoutMode(option.value)}
                          onPointerLeave={() => setPreviewLayoutMode(null)}
                          onFocus={() => setPreviewLayoutMode(option.value)}
                          onBlur={() => setPreviewLayoutMode(null)}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <Icon
                              aria-hidden="true"
                              className="size-3.5 shrink-0 text-muted-foreground in-data-checked:text-foreground"
                            />
                            <span className="min-w-0 flex-1 truncate">{option.title}</span>
                            <MenuRadioItemIndicator />
                          </span>
                        </MenuRadioItem>
                      );
                    })}
                  </MenuRadioGroup>
                  <p
                    aria-live="polite"
                    className="truncate px-2 pt-1.5 pb-1 text-2xs leading-snug text-muted-foreground"
                  >
                    {shownLayoutOption.description}
                  </p>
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

          <EchoCornerMenu className="ml-2" />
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
