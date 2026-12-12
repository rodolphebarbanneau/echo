import { SpaceSettingsButton } from "../components/WorkspacePath";
import { BOARD_TAB_ROW, BoardTab, BoardTabRenameInput, NewBoardButton } from "../components/BoardTabs";
import { ArrangeSpacesDialog } from "./ArrangeSpacesDialog";
import { SpaceIcon } from "../components/SpaceIcon";
import { selectBoardsForScope } from "@echo/client-runtime/state/boards";
import { ECHO_RPC_METHODS, type Board, type Space, type SpaceId } from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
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
  Settings2Icon,
  TargetIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useEcho } from "../EchoProvider";
import { isDefaultBoard } from "../boards/BoardView.logic";
import { OrbitHistoryNav, OrbitRootButton } from "./OrbitNavigationControls";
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
  toastManager,
  useGT,
} from "../t3";
import {
  type OrbitCluster,
  type OrbitFace,
  type OrbitLayoutMode,
  type OrbitLevel,
  type OrbitMetrics,
  type OrbitSpaceModel,
  type OrbitWorldModel,
} from "./orbitTypes";

const OB_COMPACT_TOOLS = 400;
const OB_FACES_SMALL = 900;
const OB_FACES_WIDE = 1536;
const OB_FACES_GAP = 24;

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
    description: "Urgent spaces nearest center",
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

export interface OrbitTopBarProps {
  readonly world: OrbitWorldModel;
  readonly metrics: OrbitMetrics;
  readonly level: OrbitLevel;
  readonly face: OrbitFace;
  readonly boardSlug: string | null;
  readonly activeCluster: OrbitCluster | null;
  readonly activeSpace: OrbitSpaceModel | null;
  readonly settingsSpace: Space | null;
  readonly renamingClusterId: string | null;
  readonly isFullscreen: boolean;
  readonly chatOpen?: boolean | undefined;
  readonly onCloseChat?: (() => void) | undefined;
  readonly onGoRoot: () => void;
  readonly onCalm: () => void;
  readonly onGoCluster: (clusterId: string) => void;
  readonly onGoSpace: (spaceId: SpaceId) => void;
  readonly onSelectFace: (face: OrbitFace, boardSlug?: string | null) => void;
  readonly onStartRenameCluster: (clusterId: string | null) => void;
  readonly onToggleFullscreen: () => void;
  readonly onExitOrbit: () => void;
}

function formatFullscreenClock(now: Date): string {
  const day = now.toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
  const time = now.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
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
    <span className="ob-clock hidden sm:inline" aria-live="off">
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
      className="inline-flex min-w-0 items-center"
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
        className="w-40 max-w-full"
      />
    </form>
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
  activeSpace,
  settingsSpace,
  renamingClusterId,
  isFullscreen,
  chatOpen = false,
  onCloseChat,
  onGoRoot,
  onCalm,
  onGoCluster,
  onGoSpace,
  onSelectFace,
  onStartRenameCluster,
  onToggleFullscreen,
  onExitOrbit,
}: OrbitTopBarProps) {
  const gt = useGT();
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
  const [arrangeOpen, setArrangeOpen] = useState(false);
  const [previewLayoutMode, setPreviewLayoutMode] = useState<OrbitLayoutMode | null>(null);

  const crumbRef = useRef<HTMLElement | null>(null);
  const facesRef = useRef<HTMLElement | null>(null);
  const rightRef = useRef<HTMLDivElement | null>(null);
  const lastFacesWidthRef = useRef<number>(280);

  const canBoard =
    !chatOpen &&
    ((level === "root" && !world.isEmptyRoot) ||
      level === "cluster" ||
      ((level === "space" || level === "goal") && activeSpace !== null));
  const boardScopeSpaceId: SpaceId | null =
    (level === "space" || level === "goal") && activeSpace && !activeSpace.isLoose
      ? (activeSpace.id as SpaceId)
      : null;
  const boards = canBoard ? selectBoardsForScope(state, boardScopeSpaceId) : [];
  const activeBoard: Board | null =
    face === "board"
      ? ((boardSlug ? boards.find((b) => b.slug === boardSlug) : null) ?? boards[0] ?? null)
      : null;
  const canDeleteActiveBoard = activeBoard !== null && !isDefaultBoard(activeBoard);

  const isSmallWidth = metrics.W < OB_FACES_SMALL;
  const boardLabel = face === "board" && !editing && metrics.W >= 640 ? activeBoard?.title : null;
  const maxShownBoards = metrics.W >= OB_FACES_WIDE ? 5 : 3;
  const baseShown = boards.slice(0, maxShownBoards);
  const shownBoards: ReadonlyArray<Board> =
    activeBoard && baseShown.length > 0 && !baseShown.some((b) => b.id === activeBoard.id)
      ? [...baseShown.slice(0, -1), activeBoard]
      : baseShown;
  const overflowBoards = boards.filter((b) => !shownBoards.some((s) => s.id === b.id));

  // Measure the rendered titles, controls and tabs, including font and localization changes.
  // When the menu replaces the tabs, retain their last real width to avoid oscillation.
  useLayoutEffect(() => {
    if (!canBoard || isSmallWidth) return;
    const crumb = crumbRef.current;
    const right = rightRef.current;
    const header = crumb?.parentElement;
    if (!crumb || !right || !header) return;
    const tabs = facesCollapsedByCollision ? null : facesRef.current;
    const measure = () => {
      const width = tabs?.getBoundingClientRect().width;
      if (width) lastFacesWidthRef.current = width;
      const bounds = header.getBoundingClientRect();
      const center = bounds.left + bounds.width / 2;
      const available = Math.min(
        center - crumb.getBoundingClientRect().right,
        right.getBoundingClientRect().left - center,
      );
      setFacesCollapsedByCollision(
        available < lastFacesWidthRef.current / 2 + OB_FACES_GAP,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const element of [header, crumb, right, tabs]) {
      if (element) observer.observe(element);
    }
    return () => observer.disconnect();
  }, [canBoard, facesCollapsedByCollision, isSmallWidth]);

  const facesInMenu = isSmallWidth || (canBoard && facesCollapsedByCollision);
  // A Space board can have six controls. Keep the active Space readable on phones.
  const toolsInMenu = canBoard && metrics.W < OB_COMPACT_TOOLS;
  const fullscreenLabel = isFullscreen ? "Exit full screen" : "Full screen";
  const FullscreenIcon = isFullscreen ? Minimize2Icon : Maximize2Icon;
  const openSpaceSettings = settingsSpace
    ? () => void navigate({ to: "/settings/spaces", search: { spaceId: settingsSpace.id } })
    : undefined;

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

  // The compact board menu owns secondary actions so Done never moves off-screen.
  const boardTools = [
    {
      label: gt`Add a widget`,
      icon: Grid2x2PlusIcon,
      action: () => requestAddWidget(),
      destructive: false,
    },
    {
      label: gt`All widgets`,
      icon: BlocksIcon,
      action: () => {
        setEditing(false);
        void navigate({ to: "/settings/widgets" });
      },
      destructive: false,
    },
    ...(canDeleteActiveBoard && activeBoard
      ? [
          {
            label: gt`Delete board`,
            icon: Trash2Icon,
            action: () => setDeleteBoardTarget(activeBoard),
            destructive: true,
          },
        ]
      : []),
  ];

  const parentClusterForSpace: OrbitCluster | null =
    activeSpace && !activeSpace.isLoose
      ? (world.clusters.find((c) => c.spaces.includes(activeSpace.id as SpaceId)) ?? null)
      : null;

  const showLayoutMenu =
    !chatOpen &&
    (level === "root" || level === "cluster") &&
    face === "orbit" &&
    world.spaces.length > 0;

  const layoutScope = level === "cluster" && activeCluster ? `cluster:${activeCluster.id}` : "root";
  const hasCustomPlaces = Object.keys(placesByScope[layoutScope] ?? {}).length > 0;
  const hasCustomOrder = (orderByScope[layoutScope]?.length ?? 0) > 0;
  const hasClusterAnchors = layoutScope === "root" && storeClusters.some((c) => c.at !== undefined);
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
          isElectron && "drag-region wco:!pr-(--workspace-native-controls-inset)",
        )}
      >
        {/* Left: Echo mark + breadcrumb trail + Back/Forward history */}
        <nav ref={crumbRef} aria-label="Orbit path" className="ob-crumb [-webkit-app-region:no-drag]">
          <OrbitRootButton
            working={world.totalWorkingThreads > 0}
            current={!chatOpen && level === "root" && !activeCluster}
            onClick={() => {
              if (chatOpen) {
                onCloseChat?.();
                return;
              }
              if (level === "root" && !activeCluster && face === "orbit") {
                onCalm();
              } else {
                onGoRoot();
              }
            }}
          />

          {chatOpen ? (
            <>
              {activeSpace && !activeSpace.isLoose ? (
                <>
                  <span className="ob-crumb-sep" aria-hidden="true">
                    /
                  </span>
                  <button type="button" className="ob-crumb-parent" onClick={() => onCloseChat?.()}>
                    {activeSpace.record && <SpaceIcon space={activeSpace.record} size={20} />}
                    <span className="ob-crumb-label">{activeSpace.name}</span>
                  </button>
                </>
              ) : null}
              <span className="ob-crumb-sep" aria-hidden="true">
                /
              </span>
              <span aria-current="page">
                <span className="ob-crumb-label">{gt`Orchestrator`}</span>
              </span>
            </>
          ) : null}

          {/* Manual cluster */}
          {!chatOpen && level === "cluster" && activeCluster ? (
            <>
              <span className="ob-crumb-sep" aria-hidden="true">
                /
              </span>
              {renamingClusterId === activeCluster.id ? (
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
                      aria-current="page"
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
                  <span className="ob-crumb-label">{activeCluster.name}</span>
                </SharedTooltipTrigger>
              )}
            </>
          ) : null}

          {/* Space / Goal / Action / Loose breadcrumb segments */}
          {!chatOpen &&
          (level === "space" || level === "goal" || level === "action" || level === "loose") &&
          activeSpace ? (
            <>
              {parentClusterForSpace ? (
                <>
                  <span className="ob-crumb-sep" aria-hidden="true">
                    /
                  </span>
                  <button
                    type="button"
                    className="ob-crumb-parent"
                    onClick={() => onGoCluster(parentClusterForSpace.id)}
                  >
                    <span className="ob-crumb-label">{parentClusterForSpace.name}</span>
                  </button>
                </>
              ) : null}
              <span className="ob-crumb-sep" aria-hidden="true">
                /
              </span>
              <button
                type="button"
                aria-current="page"
                onClick={() => {
                  if (activeSpace.isLoose) {
                    onCalm();
                    return;
                  }
                  if (level !== "space") {
                    onGoSpace(activeSpace.id as SpaceId);
                  } else if (face === "board") {
                    onSelectFace("orbit");
                  } else {
                    onCalm();
                  }
                }}
              >
                {activeSpace.record && <SpaceIcon space={activeSpace.record} size={20} />}
                <span className="ob-crumb-label">{activeSpace.name}</span>
              </button>
            </>
          ) : null}

          {/* Back & Forward arrows matching T3 Code desktop history (back closes Orbit Orchestrator when open) */}
          <OrbitHistoryNav onCloseChat={chatOpen ? onCloseChat : undefined} />
        </nav>

        {/* Center: Strictly centered Overview + Board tabs (auto-collapses into right menu when narrow) */}
        {canBoard && !facesInMenu ? (
          <nav
            ref={facesRef}
            aria-label="View face"
            className={cn(BOARD_TAB_ROW, "ob-faces [-webkit-app-region:no-drag]")}
            data-orbit-faces=""
          >
            <BoardTab
              title="Overview"
              active={face === "orbit"}
              onSelect={() => onSelectFace("orbit")}
            />

            {shownBoards.map((board) => {
              const isActive = face === "board" && activeBoard?.id === board.id;
              if (isActive && editing) {
                return (
                  <BoardTabRenameInput
                    key={`${board.id}:${board.title}`}
                    board={board}
                  />
                );
              }
              return (
                <BoardTab
                  key={board.id}
                  title={board.title}
                  active={isActive}
                  onSelect={() => onSelectFace("board", board.slug)}
                />
              );
            })}

            {overflowBoards.length > 0 ? (
              <Menu>
                <SharedTooltipTrigger
                  render={
                    <MenuTrigger
                      render={
                        <Button variant="ghost-muted" size="icon-sm" aria-label="More boards" />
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
            ) : (
              <NewBoardButton onClick={handleTriggerNewBoard} />
            )}
          </nav>
        ) : null}

        {/* Right controls (#obTop) */}
        <div ref={rightRef} id="obTop" className="ob-top-right [-webkit-app-region:no-drag]">
          {isFullscreen ? <OrbitFullscreenClock /> : null}

          {/* Inline board rename when editing while centered tabs are collapsed into menu */}
          {canBoard && face === "board" && editing && facesInMenu && activeBoard ? (
            <div className="hidden items-center sm:inline-flex">
              <BoardTabRenameInput
                key={`${activeBoard.id}:${activeBoard.title}`}
                board={activeBoard}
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
                    size={boardLabel ? "xs" : "icon-sm"}
                    className="max-w-44"
                    aria-label="Switch between Overview and boards"
                    data-orbit-collapsed-faces=""
                  />
                }
              >
                <LayoutGridIcon className="size-3.5" />
                {boardLabel ? (
                  <span className="max-w-24 truncate">{boardLabel}</span>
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
                {isSmallWidth && face === "board" && editing && (
                  <>
                    <MenuSeparator />
                    {boardTools.map(({ label, icon: Icon, action, destructive }) => (
                      <MenuItem
                        key={label}
                        className={cn(destructive && "text-destructive-foreground")}
                        onClick={action}
                      >
                        <Icon className="size-3.5" />
                        <span>{label}</span>
                      </MenuItem>
                    ))}
                  </>
                )}
                <MenuSeparator />
                <MenuItem onClick={handleTriggerNewBoard}>
                  <PlusIcon className="size-3.5" />
                  <span>New board</span>
                </MenuItem>
                {toolsInMenu && (
                  <>
                    <MenuSeparator />
                    {settingsSpace && (
                      <MenuItem data-orbit-space-settings={settingsSpace.id} onClick={openSpaceSettings}>
                        <Settings2Icon className="size-3.5" />
                        <span>{gt`Space settings`}</span>
                      </MenuItem>
                    )}
                    <MenuItem data-orbit-fullscreen-btn="" onClick={onToggleFullscreen}>
                      <FullscreenIcon className="size-3.5" />
                      <span>{fullscreenLabel}</span>
                    </MenuItem>
                  </>
                )}
              </MenuPopup>
            </Menu>
          ) : null}

          {/* Board edit/add tools when face === "board" (Add/All/Delete strictly in edit mode) */}
          {canBoard && face === "board" ? (
            editing ? (
              <>
                {!isSmallWidth && boardTools.map(({ label, icon: Icon, action, destructive }) => (
                  <SharedTooltipTrigger
                    key={label}
                    render={
                      <Button
                        variant="ghost-muted"
                        size="icon-sm"
                        aria-label={label}
                        className={cn(destructive && "hover:text-destructive-foreground")}
                        onClick={action}
                      />
                    }
                    label={label}
                    side="bottom"
                  >
                    <Icon className="size-4" />
                  </SharedTooltipTrigger>
                ))}
                <Button size="sm" onClick={() => setEditing(false)}>
                  {gt`Done`}
                </Button>
              </>
            ) : (
              <SharedTooltipTrigger
                render={
                  <Button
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

          {settingsSpace && !chatOpen && !toolsInMenu && (
            <SpaceSettingsButton space={settingsSpace} orbit />
          )}

          {/* Layout menu on Root/Cluster Overview */}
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
                {world.spaces.some((space) => space.record) && (
                  <MenuItem
                    onClick={() => {
                      onCalm();
                      setArrangeOpen(true);
                    }}
                  >
                    <LayoutGridIcon className="size-3.5" />
                    <span>{gt`Arrange Spaces…`}</span>
                  </MenuItem>
                )}
                <MenuItem
                  disabled={!canResetPlaces}
                  onClick={() => {
                    clearPlaces(layoutScope);
                    onCalm();
                    toastManager.add({
                      title: layoutMode === "order" ? "Reset space order" : "Reset space places",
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
          {!toolsInMenu && (
            <SharedTooltipTrigger
              render={
                <Button
                  variant="ghost-muted"
                  size="icon-sm"
                  aria-label={fullscreenLabel}
                  data-orbit-fullscreen-btn=""
                  onClick={onToggleFullscreen}
                />
              }
              label={
                <span className="inline-flex items-center gap-1.5">
                  <span>{fullscreenLabel}</span>
                  <Kbd>F</Kbd>
                </span>
              }
              side="bottom"
            >
              <FullscreenIcon className="size-4" />
            </SharedTooltipTrigger>
          )}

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

      {arrangeOpen && (
        <ArrangeSpacesDialog
          world={world}
          onClose={() => setArrangeOpen(false)}
          onOpenSpace={onGoSpace}
        />
      )}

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
