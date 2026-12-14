import { useWorkspaceStore } from "../stores/workspaceStore";
import { selectBoardWidgets, selectBoardsForScope } from "@echo/client/state/boards";
import { selectAllWidgets, selectWidgetDisplaySnapshot } from "@echo/client/state/widgets";
import {
  ECHO_RPC_METHODS,
  type Board,
  type BoardId,
  type BoardWidget,
  type BoardWidgetId,
  type BuiltinWidgetSlug,
  type SpaceId,
  type WidgetRecord,
  type WidgetSize,
} from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  ArrowUpRightIcon,
  BlocksIcon,
  CheckIcon,
  EyeOffIcon,
  LayoutGridIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  Settings2Icon,
  ShieldAlertIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useEcho } from "../EchoProvider";
import { WorkspaceLoadingIndicator } from "../components/WorkspaceLoadingIndicator";
import { boardDestination } from "../routes/echoRoutes";
import { BoardPath } from "../components/ScopePath";
import { BoardTab, BoardTabRenameInput, NewBoardButton } from "../components/BoardTabs";
import { PageHeader } from "../components/PageHeader";
import { isEditableOrModalActive, shouldIgnoreEchoKey } from "../echoKeys";
import { useBoardEditStore, type BoardDialog } from "../stores/boardEditStore";
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  AlertTitle,
  Badge,
  Button,
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  InlineButton,
  Input,
  Label,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  ScrollArea,
  SharedTooltipTrigger,
  SidebarInset,
  Spinner,
  Toggle,
  ToggleGroup,
  cn,
  toastManager,
  useT3ThreadShells,
} from "../t3";
import { WidgetIcon, widgetDescription } from "../widgets/WidgetAppearance";
import { WidgetBlockRenderer } from "../widgets/WidgetBlockRenderer";
import { WidgetImportDialog } from "../widgets/WidgetImportDialog";
import { InlineWidgetBuilder } from "../widgets/WidgetsLibraryView";
import {
  WIDGET_SIZE_SHORT,
  dedupeBoardSlug,
  filterVisibleBoardWidgets,
  indexBoardPlacements,
  isDefaultBoard,
  selectOnboardingPlacements,
} from "./BoardView.logic";
import { BoardEditTools, useBoardEditing } from "./BoardEditTools";
import { BoardGrid } from "./BoardGrid";
import { SpaceBoardSetup } from "./SpaceBoardSetup";
import { BUILTIN_WIDGET_META, getWidgetTitle, supportsWidgetScope } from "./widgetCatalog";
import { BuiltinWidgetContent } from "./BuiltinWidgetContent";
import { BuiltinWidgetIcon } from "./BuiltinWidgetIcon";
import { RootGettingStartedCard } from "./RootGettingStartedCard";
import { OrbitBoardEmbedContext } from "./useBoardNavigation";
import { getBuiltinWidgetHeaderCount, selectScopedWorkThreads } from "./boardActivity";
import { BoardOrchestratorComposer, useBoardConversation } from "./BoardOrchestratorComposer";

const BOARD_GRID_CLASS = "grid grid-cols-12 gap-y-10 max-sm:gap-y-8 @min-[600px]/board:gap-x-9";

export function BoardView({
  spaceId = null,
  boardSlug = null,
  background = false,
  embeddedInOrbit = false,
  onSelectBoardSlug,
  onAskOrchestrator,
}: {
  readonly spaceId?: SpaceId | null;
  readonly boardSlug?: string | null;
  readonly background?: boolean;
  readonly embeddedInOrbit?: boolean | undefined;
  readonly onSelectBoardSlug?: ((slug: string | null) => void) | undefined;
  readonly onAskOrchestrator?: (() => void) | undefined;
}) {
  const { isInitialLoading, state } = useEcho();
  if (isInitialLoading) {
    return (
      <SidebarInset className="flex min-h-0 flex-1 flex-col bg-background [background-image:none]">
        {!embeddedInOrbit && <PageHeader />}
        <div data-board-loading="" className="flex flex-1 items-center justify-center">
          <WorkspaceLoadingIndicator />
        </div>
      </SidebarInset>
    );
  }
  const boards = selectBoardsForScope(state, spaceId);
  const activeBoard =
    (boardSlug ? boards.find((b) => b.slug === boardSlug) : null) ?? boards[0] ?? null;
  return (
    <BoardViewInner
      key={activeBoard && !isDefaultBoard(activeBoard) ? activeBoard.id : (spaceId ?? "root")}
      spaceId={spaceId}
      activeBoard={activeBoard}
      boards={boards}
      background={background}
      embeddedInOrbit={embeddedInOrbit}
      onSelectBoardSlug={onSelectBoardSlug}
      onAskOrchestrator={onAskOrchestrator}
    />
  );
}

function BoardViewInner({
  spaceId,
  activeBoard,
  boards,
  background,
  embeddedInOrbit,
  onSelectBoardSlug,
  onAskOrchestrator,
}: {
  readonly spaceId: SpaceId | null;
  readonly activeBoard: Board | null;
  readonly boards: readonly Board[];
  readonly background: boolean;
  readonly embeddedInOrbit: boolean;
  readonly onSelectBoardSlug: ((slug: string | null) => void) | undefined;
  readonly onAskOrchestrator: (() => void) | undefined;
}) {
  const { state, mutate } = useEcho();
  const navigate = useNavigate();
  const openConversation = useBoardConversation(spaceId);
  const t3Threads = useT3ThreadShells();
  const { editing, startEditing, stopEditing } = useBoardEditing();
  const [blankBoardId, setBlankBoardId] = useState<BoardId | null>(null);
  const [dialog, setDialog] = useState<BoardDialog | null>(() =>
    embeddedInOrbit ? useBoardEditStore.getState().pendingDialog : null,
  );
  const [newBoardTitle, setNewBoardTitle] = useState("");
  const [creatingBoard, setCreatingBoard] = useState(false);
  const [deleteBoardTarget, setDeleteBoardTarget] = useState<Board | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [gallerySearch, setGallerySearch] = useState("");
  const [galleryFilter, setGalleryFilter] = useState<"all" | "builtin" | "custom">("all");
  const [placingWidget, setPlacingWidget] = useState(false);

  const boardContent = useRef<HTMLDivElement>(null);
  const [selectedTileId, setSelectedTileId] = useState<BoardWidgetId | null>(null);
  const [revealTileId, setRevealTileId] = useState<BoardWidgetId | null>(null);
  const isAddWidgetOpen = dialog === "add-widget";

  // Orbit can request a new board before this face mounts. Consume that initial
  // request and subscribe to subsequent header commands for this mount only.
  useLayoutEffect(() => {
    if (!embeddedInOrbit) return;
    const initial = useBoardEditStore.getState();
    if (initial.pendingDialog) initial.requestDialog(null);
    return useBoardEditStore.subscribe(({ pendingDialog, requestDialog }) => {
      if (!pendingDialog) return;
      setDialog(pendingDialog);
      requestDialog(null);
    });
  }, [embeddedInOrbit]);

  const setNewBoardDialogOpen = (open: boolean) => {
    if (!open) setNewBoardTitle("");
    setDialog(open ? "new-board" : null);
  };

  const setAddWidgetDialogOpen = (open: boolean) => {
    if (!open) {
      setGallerySearch("");
      setGalleryFilter("all");
    }
    setDialog(open ? "add-widget" : null);
  };

  const space = spaceId ? (state.spaces.get(spaceId) ?? null) : null;

  const allBoardWidgetsOnBoard = activeBoard ? selectBoardWidgets(state, activeBoard.id, true) : [];
  const galleryPlacements = indexBoardPlacements(allBoardWidgetsOnBoard, "widgetId");
  const visibleBoardWidgets = filterVisibleBoardWidgets(allBoardWidgetsOnBoard, state.widgets);
  const hiddenBoardWidgets = allBoardWidgetsOnBoard.filter((bw) => {
    const widget = state.widgets.get(bw.widgetId);
    return bw.hidden && widget && widget.status !== "building";
  });
  const allWidgets = selectAllWidgets(state);
  const isEmpty = visibleBoardWidgets.length === 0 && hiddenBoardWidgets.length === 0;

  if (selectedTileId && (!editing || !visibleBoardWidgets.some((bw) => bw.id === selectedTileId))) {
    setSelectedTileId(null);
  }

  // The change feed can deliver a new placement after the gallery has closed.
  // Wait for that tile, then hand focus to its arrow-key handler once, after
  // the menu/dialog's return-focus and the responsive grid measurement.
  const canReveal = revealTileId && visibleBoardWidgets.some((bw) => bw.id === revealTileId);
  useLayoutEffect(() => {
    if (!canReveal || !revealTileId || isAddWidgetOpen) return;
    const frame = requestAnimationFrame(() => {
      const tile = boardContent.current?.querySelector<HTMLElement>(
        `[data-board-tile="${CSS.escape(revealTileId)}"]`,
      );
      if (editing) tile?.focus({ preventScroll: true });
      tile?.scrollIntoView({ block: "nearest", inline: "nearest" });
      setRevealTileId(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [canReveal, revealTileId, editing, isAddWidgetOpen]);

  // The Orbit header reads this flag too. Clear it before painting a different board.
  useLayoutEffect(() => stopEditing, [stopEditing]);

  // The change feed can arrive before or after the create response. Keep setup
  // and its first board mounted together and edit only the canvas we created.
  const enterBlankCanvas = useEffectEvent(startEditing);
  useLayoutEffect(() => {
    if (blankBoardId && activeBoard?.id === blankBoardId) enterBlankCanvas();
  }, [activeBoard?.id, blankBoardId]);

  useEffect(() => {
    if (!editing || dialog || deleteBoardTarget || importOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        shouldIgnoreEchoKey(event) ||
        isEditableOrModalActive(event.target)
      )
        return;
      event.preventDefault();
      setSelectedTileId(null);
      stopEditing();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editing, stopEditing, dialog, deleteBoardTarget, importOpen]);

  const navigateToBoard = (slug: string | null) => {
    stopEditing();
    setSelectedTileId(null);
    if (embeddedInOrbit && onSelectBoardSlug) {
      onSelectBoardSlug(slug);
      return;
    }
    void navigate(boardDestination(spaceId, slug, boards[0]?.slug));
  };

  const handleRefreshCustom = async (widget: WidgetRecord, bw: BoardWidget) => {
    try {
      await mutate(ECHO_RPC_METHODS.widgetsRefresh, {
        widgetId: widget.id,
        size: bw.size,
        config: bw.config,
      });
    } catch (err) {
      toastManager.add({
        title: `Could not refresh "${getWidgetTitle(widget)}"`,
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    }
  };

  const handleToggleHidden = async (bw: BoardWidget, widget: WidgetRecord) => {
    const nextHidden = !bw.hidden;
    try {
      await mutate(ECHO_RPC_METHODS.boardsUpdateWidget, {
        boardWidgetId: bw.id,
        hidden: nextHidden,
      });
      if (!nextHidden) setRevealTileId(bw.id);
      toastManager.add({
        title: nextHidden
          ? `Hidden "${getWidgetTitle(widget)}"`
          : `Restored "${getWidgetTitle(widget)}"`,
        type: "success",
      });
    } catch (err) {
      toastManager.add({
        title: nextHidden ? "Could not hide widget" : "Could not restore widget",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    }
  };

  const handleRemoveWidget = async (bw: BoardWidget, widget: WidgetRecord) => {
    try {
      await mutate(ECHO_RPC_METHODS.boardsRemoveWidget, {
        boardWidgetId: bw.id,
      });
      toastManager.add({
        title: `Removed "${getWidgetTitle(widget)}" from board`,
        type: "success",
      });
    } catch (err) {
      toastManager.add({
        title: "Could not remove widget",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    }
  };

  const handleCreateBoard = async () => {
    const title = newBoardTitle.trim();
    if (!title || creatingBoard) return;
    setCreatingBoard(true);
    try {
      const slug = dedupeBoardSlug(
        title,
        boards.map((b) => b.slug),
      );
      const created = await mutate<Board>(ECHO_RPC_METHODS.boardsCreate, {
        spaceId,
        slug,
        title,
      });
      setNewBoardDialogOpen(false);
      toastManager.add({ title: `Board "${created.title}" created`, type: "success" });
      navigateToBoard(created.slug);
    } catch (err) {
      toastManager.add({
        title: "Could not create board",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setCreatingBoard(false);
    }
  };

  const handleConfirmDeleteBoard = async () => {
    const target = deleteBoardTarget;
    if (!target) return;
    setDeleteBoardTarget(null);
    try {
      await mutate(ECHO_RPC_METHODS.boardsDelete, { boardId: target.id });
      toastManager.add({ title: `Deleted board "${target.title}"`, type: "success" });
      setSelectedTileId(null);
      stopEditing();
      const fallback = boards.find((b) => b.id !== target.id) ?? null;
      navigateToBoard(fallback?.slug ?? null);
    } catch (err) {
      toastManager.add({
        title: "Could not delete board",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    }
  };

  const handlePlaceWidget = async (widget: WidgetRecord) => {
    if (!activeBoard || widget.status === "building" || placingWidget) return;
    const existing = galleryPlacements.get(widget.id);
    if (existing && !existing.hidden) return;
    setPlacingWidget(true);
    try {
      if (existing) {
        await mutate(ECHO_RPC_METHODS.boardsUpdateWidget, {
          boardWidgetId: existing.id,
          hidden: false,
        });
        setRevealTileId(existing.id);
        toastManager.add({
          title: `Restored "${getWidgetTitle(widget)}" to board`,
          type: "success",
        });
      } else {
        const defaultSize =
          widget.kind === "builtin"
            ? (BUILTIN_WIDGET_META[widget.slug as BuiltinWidgetSlug]?.defaultSize ?? "l")
            : (widget.manifest?.defaultSize ?? "l");
        const placed = await mutate<BoardWidget>(ECHO_RPC_METHODS.boardsPlaceWidget, {
          boardId: activeBoard.id,
          widgetId: widget.id,
          size: defaultSize,
        });
        setRevealTileId(placed.id);
        toastManager.add({
          title: `Added "${getWidgetTitle(widget)}" to board`,
          type: "success",
        });
      }
      setAddWidgetDialogOpen(false);
    } catch (err) {
      toastManager.add({
        title: "Could not add widget",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setPlacingWidget(false);
    }
  };

  const renderWidgetBody = (
    bw: BoardWidget,
    widget: WidgetRecord,
    effectiveSize: WidgetSize,
    interactive: boolean,
    optionsMenu?: ReactNode,
  ): ReactNode => {
    const isBuiltin = widget.kind === "builtin";
    const builtinSlug = isBuiltin ? (widget.slug as BuiltinWidgetSlug) : null;
    if (isBuiltin && builtinSlug) {
      return (
        <BuiltinWidgetContent
          slug={builtinSlug}
          state={state}
          spaceId={spaceId}
          optionsMenu={optionsMenu}
        />
      );
    }

    const snap = selectWidgetDisplaySnapshot(state, widget.id, effectiveSize, bw.configDigest);
    const refreshCustom = interactive ? () => void handleRefreshCustom(widget, bw) : undefined;
    const openStudio = interactive
      ? () =>
          void navigate({
            to: "/settings/widgets/$slug",
            params: { slug: widget.slug },
          })
      : undefined;

    if (widget.status === "needs_approval") {
      return (
        <Alert variant="warning" size="compact">
          <ShieldAlertIcon className="size-3.5" />
          <AlertTitle>Capabilities require approval</AlertTitle>
          <AlertDescription>
            <p>Capabilities require your approval before this widget can run.</p>
            {openStudio ? (
              <div>
                <Button size="xs" variant="outline" onClick={openStudio}>
                  Review in Studio
                </Button>
              </div>
            ) : null}
          </AlertDescription>
        </Alert>
      );
    }

    if (snap?.error && snap?.tree) {
      return (
        <div className="space-y-2.5">
          <Alert variant="warning" size="compact">
            <AlertTriangleIcon className="size-3.5" />
            <AlertTitle>Showing last good result</AlertTitle>
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span className="truncate">{snap.error}</span>
              {refreshCustom ? (
                <Button size="xs" variant="outline" onClick={refreshCustom}>
                  <RefreshCwIcon className="size-3" />
                  <span>Retry</span>
                </Button>
              ) : null}
            </AlertDescription>
          </Alert>
          <WidgetBlockRenderer node={snap.tree} onRefresh={refreshCustom} />
        </div>
      );
    }

    if (snap?.error || widget.status === "invalid") {
      return (
        <Alert variant="error" size="compact">
          <AlertTriangleIcon className="size-3.5" />
          <AlertTitle>Widget error</AlertTitle>
          <AlertDescription>
            <p>{snap?.error ?? "Widget manifest or bundle is invalid."}</p>
            <div className="flex items-center gap-1.5">
              {refreshCustom ? (
                <Button size="xs" variant="outline" onClick={refreshCustom}>
                  <RefreshCwIcon className="size-3" />
                  <span>Retry</span>
                </Button>
              ) : null}
              {openStudio ? (
                <Button size="xs" variant="ghost" onClick={openStudio}>
                  Edit in Studio
                </Button>
              ) : null}
            </div>
          </AlertDescription>
        </Alert>
      );
    }

    if (snap?.tree) {
      return <WidgetBlockRenderer node={snap.tree} onRefresh={refreshCustom} />;
    }

    return (
      <div className="flex items-center justify-between gap-2 border-t border-border py-3 text-xs text-muted-foreground">
        <span>No snapshot yet.</span>
        {refreshCustom ? (
          <Button size="xs" variant="outline" onClick={refreshCustom}>
            <RefreshCwIcon className="size-3" />
            <span>Run now</span>
          </Button>
        ) : null}
      </div>
    );
  };

  const workspaceEntry = useWorkspaceStore((store) =>
    store.profile.entries.find((item) => item.id === state.hello?.masterEnvironmentId),
  );
  const dismissed = workspaceEntry?.dismissed;
  const onboarding =
    state.hydrated &&
    !editing &&
    spaceId === null &&
    activeBoard !== null &&
    isDefaultBoard(activeBoard) &&
    !dismissed?.includes("all") &&
    state.spaces.size === 0 &&
    state.actions.size === 0 &&
    selectScopedWorkThreads(state, t3Threads, null).length === 0
      ? selectOnboardingPlacements(visibleBoardWidgets, state.widgets)
      : null;

  // Count duplicate widget placements on this board so extra copies can be removed cleanly
  const widgetPlacementCounts = new Map<string, number>();
  for (const bw of allBoardWidgetsOnBoard) {
    widgetPlacementCounts.set(bw.widgetId, (widgetPlacementCounts.get(bw.widgetId) ?? 0) + 1);
  }

  const canRemoveWidget = (bw: BoardWidget, widget: WidgetRecord) =>
    widget.kind === "custom" || (widgetPlacementCounts.get(bw.widgetId) ?? 0) > 1;

  const renderOptionsMenu = (bw: BoardWidget, widget: WidgetRecord) => {
    if (editing) return null;
    const title = getWidgetTitle(widget);
    return (
      <Menu>
        <MenuTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={`Options for ${title}`}
              className="pointer-events-none opacity-0 transition-opacity pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 group-hover/widget:pointer-events-auto group-hover/widget:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100 data-popup-open:pointer-events-auto data-popup-open:opacity-100"
            />
          }
        >
          <MoreHorizontalIcon className="size-3.5" />
        </MenuTrigger>
        <MenuPopup align="end" sideOffset={4}>
          {widget.kind === "custom" ? (
            <>
              <MenuItem
                onClick={() =>
                  void navigate({ to: "/settings/widgets/$slug", params: { slug: widget.slug } })
                }
              >
                <Settings2Icon className="size-3.5" />
                <span>Edit in Studio</span>
              </MenuItem>
              <MenuItem onClick={() => void handleRefreshCustom(widget, bw)}>
                <RefreshCwIcon className="size-3.5" />
                <span>Refresh</span>
              </MenuItem>
            </>
          ) : null}
          <MenuItem
            onClick={() => {
              if (!startEditing()) return;
              setSelectedTileId(bw.id);
              setRevealTileId(bw.id);
            }}
          >
            <PencilIcon className="size-3.5" />
            <span>Move or resize</span>
          </MenuItem>
          <MenuSeparator />
          {canRemoveWidget(bw, widget) ? (
            <MenuItem variant="destructive" onClick={() => void handleRemoveWidget(bw, widget)}>
              <Trash2Icon className="size-3.5" />
              <span>Remove from board</span>
            </MenuItem>
          ) : (
            <MenuItem onClick={() => void handleToggleHidden(bw, widget)}>
              <EyeOffIcon className="size-3.5" />
              <span>Hide</span>
            </MenuItem>
          )}
        </MenuPopup>
      </Menu>
    );
  };

  // Categorize & filter widgets for Gallery Dialog
  const galleryQuery = gallerySearch.trim().toLowerCase();
  const matchesGalleryQuery = (w: WidgetRecord): boolean => {
    if (!galleryQuery) return true;
    const slug = w.slug.toLowerCase();
    const title = getWidgetTitle(w).toLowerCase();
    const desc = (
      w.kind === "builtin"
        ? (BUILTIN_WIDGET_META[w.slug as BuiltinWidgetSlug]?.description ?? "")
        : widgetDescription(w)
    ).toLowerCase();
    return (
      title.includes(galleryQuery) || slug.includes(galleryQuery) || desc.includes(galleryQuery)
    );
  };

  const allBuiltinGalleryWidgets = allWidgets.filter(
    (widget) =>
      widget.kind === "builtin" && supportsWidgetScope(widget, spaceId === null ? "root" : "space"),
  );
  const allCustomGalleryWidgets = allWidgets.filter((w) => w.kind === "custom");

  const builtinGalleryWidgets = allBuiltinGalleryWidgets.filter(matchesGalleryQuery);
  const customGalleryWidgets = allCustomGalleryWidgets.filter(matchesGalleryQuery);

  const boardTools = {
    board: activeBoard,
    onAdd: () => setDialog("add-widget"),
    onExit: () => {
      setSelectedTileId(null);
      stopEditing();
    },
    onDelete: setDeleteBoardTarget,
  };

  return (
    <OrbitBoardEmbedContext
      value={{
        embeddedInOrbit,
        ...(onAskOrchestrator ? { onAskOrchestrator } : {}),
      }}
    >
      <SidebarInset
        className={cn(
          "relative flex min-h-0 flex-col overflow-hidden bg-background [background-image:none]",
          embeddedInOrbit ? "h-full flex-1" : "h-dvh",
        )}
      >
        {!embeddedInOrbit ? (
          <PageHeader
            className={cn(
              editing &&
                "max-sm:[&_[data-echo-overview-trigger]]:hidden max-sm:[&_[data-echo-space-settings]]:hidden",
            )}
            space={space}
            left={
              <BoardPath space={spaceId ? (space ?? undefined) : null}>
                {boards.map((board) => {
                  const isActive = activeBoard?.id === board.id;

                  if (editing && isActive) {
                    return <BoardTabRenameInput key={`${board.id}:${board.title}`} board={board} />;
                  }

                  return (
                    <BoardTab
                      key={board.id}
                      title={board.title}
                      active={isActive}
                      onSelect={() => {
                        if (!isActive) navigateToBoard(board.slug);
                      }}
                    />
                  );
                })}

                {activeBoard && <NewBoardButton onClick={() => setDialog("new-board")} />}
              </BoardPath>
            }
            right={
              <div className="flex items-center gap-1">
                {editing ? (
                  <>
                    <div className="hidden items-center gap-1 sm:flex">
                      <BoardEditTools {...boardTools} />
                    </div>
                    <Menu>
                      <MenuTrigger
                        render={
                          <Button
                            className="sm:hidden"
                            size="icon-sm"
                            variant="ghost-muted"
                            aria-label="Board tools"
                          />
                        }
                      >
                        <MoreHorizontalIcon className="size-4" />
                      </MenuTrigger>
                      <MenuPopup align="end">
                        <BoardEditTools {...boardTools} menu />
                      </MenuPopup>
                    </Menu>
                    <Button size="sm" onClick={boardTools.onExit}>
                      Done
                    </Button>
                  </>
                ) : activeBoard ? (
                  <SharedTooltipTrigger
                    render={
                      <Button
                        variant="ghost-muted"
                        size="icon-sm"
                        aria-label="Edit the board"
                        onClick={startEditing}
                      />
                    }
                    label="Edit the board"
                    side="bottom"
                  >
                    <PencilIcon className="size-4" />
                  </SharedTooltipTrigger>
                ) : null}
              </div>
            }
          />
        ) : null}

        <ScrollArea
          data-board-scroll=""
          scrollFade={editing}
          focusRing={false}
          viewportTabIndex={-1}
          className={cn("min-h-0 flex-1", !editing && "topbar-scroll-fade")}
        >
          <div
            ref={boardContent}
            className={cn(
              "mx-auto max-w-[1280px] @container/board",
              isEmpty && !onboarding && "flex min-h-full flex-col",
              !editing && "pb-[calc(1.5rem+var(--echo-composer-inset,0px))]",
              editing
                ? "px-5 pt-1 pb-[calc(1.5rem+env(safe-area-inset-bottom))] sm:px-10"
                : embeddedInOrbit
                  ? "px-6 pt-5 sm:px-10"
                  : "px-6 pt-8 sm:px-10",
            )}
          >
            {embeddedInOrbit && editing && activeBoard && (
              <div className="flex items-center gap-2 pt-2 pb-1 text-xs text-muted-foreground sm:hidden">
                <span>Board name</span>
                <BoardTabRenameInput key={activeBoard.title} board={activeBoard} />
              </div>
            )}
            {!onboarding &&
              state.hydrated &&
              !editing &&
              spaceId === null &&
              activeBoard &&
              isDefaultBoard(activeBoard) &&
              workspaceEntry?.showGettingStarted &&
              !dismissed?.includes("all") && (
                <div className="mb-5">
                  <RootGettingStartedCard state={state} />
                </div>
              )}
            {activeBoard ? (
              onboarding ? (
                <div className={BOARD_GRID_CLASS}>
                  {onboarding.brief && (
                    <article className="group/widget @container/tile col-span-12 min-w-0">
                      <BuiltinWidgetContent
                        slug="brief"
                        state={state}
                        spaceId={null}
                        hideNewSpaceCta
                        optionsMenu={renderOptionsMenu(
                          onboarding.brief.placement,
                          onboarding.brief.widget,
                        )}
                      />
                    </article>
                  )}
                  <div
                    className={cn(
                      "col-span-12",
                      onboarding.usage && "@min-[800px]/board:col-span-8",
                    )}
                  >
                    <RootGettingStartedCard state={state} />
                  </div>
                  {onboarding.usage && (
                    <article className="group/widget @container/tile col-span-12 flex min-w-0 flex-col @min-[800px]/board:col-span-4">
                      <header className="mb-2.5 flex h-7 items-center gap-2">
                        <BuiltinWidgetIcon slug="usage_and_limits" />
                        <h2 className="flex-1 truncate text-sm font-medium text-foreground">
                          {BUILTIN_WIDGET_META.usage_and_limits.title}
                        </h2>
                        {renderOptionsMenu(onboarding.usage.placement, onboarding.usage.widget)}
                      </header>
                      <BuiltinWidgetContent slug="usage_and_limits" state={state} spaceId={null} />
                    </article>
                  )}
                </div>
              ) : isEmpty ? (
                <Empty className="px-0">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <LayoutGridIcon />
                    </EmptyMedia>
                    <EmptyTitle>This board is empty</EmptyTitle>
                    <EmptyDescription>
                      Choose a built-in widget, build your own, or import one from a file.
                    </EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent>
                    <Button onClick={() => setDialog("add-widget")}>
                      <PlusIcon className="size-3.5" />
                      <span>{editing ? "Browse widgets" : "Add a widget"}</span>
                    </Button>
                  </EmptyContent>
                </Empty>
              ) : (
                <>
                  {visibleBoardWidgets.length > 0 ? (
                    <BoardGrid
                      key={activeBoard.id}
                      boardId={activeBoard.id}
                      placements={allBoardWidgetsOnBoard.filter((bw) => !bw.hidden)}
                      editing={editing}
                      selectedId={selectedTileId}
                      onSelect={setSelectedTileId}
                      describe={(bw) => {
                        const widget = state.widgets.get(bw.widgetId);
                        if (!widget || widget.status === "building") return null;
                        const slug =
                          widget.kind === "builtin" ? (widget.slug as BuiltinWidgetSlug) : null;
                        const bare = Boolean(slug && BUILTIN_WIDGET_META[slug]?.bare);
                        const meta = slug
                          ? getBuiltinWidgetHeaderCount(slug, state, spaceId, t3Threads)
                          : null;
                        const menu = renderOptionsMenu(bw, widget);
                        return {
                          title: getWidgetTitle(widget),
                          icon: slug ? (
                            <BuiltinWidgetIcon slug={slug} spinning={meta?.spinning ?? false} />
                          ) : (
                            <WidgetIcon widget={widget} size={14} />
                          ),
                          count: meta?.count ?? null,
                          bare,
                          menu: bare ? null : menu,
                          onHide: () => void handleToggleHidden(bw, widget),
                          onRemove: canRemoveWidget(bw, widget)
                            ? () => void handleRemoveWidget(bw, widget)
                            : null,
                          content: renderWidgetBody(
                            bw,
                            widget,
                            bw.size,
                            !editing,
                            bare ? menu : null,
                          ),
                        };
                      }}
                      getDefaultSize={(bw) => {
                        const widget = state.widgets.get(bw.widgetId);
                        return widget?.kind === "builtin"
                          ? (BUILTIN_WIDGET_META[widget.slug as BuiltinWidgetSlug]?.defaultSize ??
                              bw.size)
                          : (widget?.manifest?.defaultSize ?? bw.size);
                      }}
                    />
                  ) : (
                    <Empty size="compact" className="mt-4">
                      <EmptyHeader>
                        <EmptyTitle>All widgets are hidden</EmptyTitle>
                        <EmptyDescription>
                          {editing
                            ? "Restore a widget below or add one from the gallery."
                            : "Edit this board to restore hidden widgets or add new ones."}
                        </EmptyDescription>
                      </EmptyHeader>
                      {!editing && (
                        <EmptyContent>
                          <Button size="sm" onClick={startEditing}>
                            <EyeOffIcon className="size-3.5" />
                            <span>Manage hidden widgets</span>
                          </Button>
                        </EmptyContent>
                      )}
                    </Empty>
                  )}

                  {/* Hidden on this board recovery tray (Edit mode only) */}
                  {editing && hiddenBoardWidgets.length > 0 ? (
                    <section className="mt-10 border-t border-dashed border-input pt-5">
                      <div className="mb-3 flex items-center gap-2 text-xs font-medium text-muted-foreground">
                        <EyeOffIcon className="size-3.5" />
                        <span>Hidden on this board</span>
                        <span className="tabular-nums opacity-75">{hiddenBoardWidgets.length}</span>
                      </div>
                      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                        {hiddenBoardWidgets.map((bw) => {
                          const widget = state.widgets.get(bw.widgetId);
                          if (!widget) return null;
                          const desc =
                            widget.kind === "builtin"
                              ? (BUILTIN_WIDGET_META[widget.slug as BuiltinWidgetSlug]
                                  ?.description ?? "Built-in Echo widget")
                              : widgetDescription(widget);
                          return (
                            <button
                              key={bw.id}
                              type="button"
                              onClick={() => void handleToggleHidden(bw, widget)}
                              className="flex cursor-pointer items-center gap-3 rounded-xl border border-dashed border-input bg-card/70 px-3.5 py-2.5 text-left transition-colors hover:border-primary/60 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                            >
                              {widget.kind === "builtin" ? (
                                <BuiltinWidgetIcon slug={widget.slug as BuiltinWidgetSlug} />
                              ) : (
                                <WidgetIcon widget={widget} size={14} />
                              )}
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-sm font-medium text-foreground">
                                  {getWidgetTitle(widget)}
                                </p>
                                {desc ? (
                                  <p className="truncate text-xs text-muted-foreground">{desc}</p>
                                ) : null}
                              </div>
                              <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-primary">
                                <PlusIcon className="size-3" />
                                <span>Restore</span>
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </section>
                  ) : null}
                </>
              )
            ) : space?.status === "active" && state.hydrated ? (
              <SpaceBoardSetup spaceId={space.id} onBlankCreated={setBlankBoardId} />
            ) : null}
          </div>
        </ScrollArea>

        {!embeddedInOrbit && !editing ? (
          <BoardOrchestratorComposer
            background={background}
            spaceId={spaceId}
            onOpen={openConversation}
          />
        ) : null}

        {/* New board dialog */}
        <Dialog open={dialog === "new-board"} onOpenChange={setNewBoardDialogOpen}>
          <DialogPopup className="max-w-md">
            <DialogHeader>
              <DialogTitle>New board</DialogTitle>
              <DialogDescription>
                Create an additional board tab for {space ? space.name : "Root"}.
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-1.5">
                <Label htmlFor="echo-new-board-title">Board title</Label>
                <Input
                  id="echo-new-board-title"
                  autoFocus
                  placeholder="e.g. Ops, Releases, Metrics"
                  value={newBoardTitle}
                  disabled={creatingBoard}
                  onChange={(e) => setNewBoardTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing && !e.repeat) {
                      e.preventDefault();
                      void handleCreateBoard();
                    }
                  }}
                />
              </div>
            </DialogPanel>
            <DialogFooter>
              <DialogClose render={<Button variant="outline">Cancel</Button>} />
              <Button
                disabled={creatingBoard || !newBoardTitle.trim()}
                onClick={() => void handleCreateBoard()}
              >
                Create board
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>

        {/* Delete board confirmation */}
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

        {/* Widget Gallery dialog */}
        <Dialog open={isAddWidgetOpen} onOpenChange={setAddWidgetDialogOpen}>
          <DialogPopup className="max-h-[min(86dvh,780px)] max-w-2xl">
            <DialogHeader>
              <DialogTitle>Add a widget</DialogTitle>
              <DialogDescription>
                Describe a new widget for Echo to build, or place built-in panels and custom
                widgets.
              </DialogDescription>
            </DialogHeader>

            <DialogPanel>
              {/* Top featured prompt-first custom widget builder */}
              <section className="space-y-2 rounded-xl border border-border bg-card/80 p-3.5">
                <h3 className="text-xs font-medium text-foreground">Build a new widget</h3>
                <InlineWidgetBuilder
                  targetBoardId={activeBoard?.id ?? null}
                  onBuilt={() => setAddWidgetDialogOpen(false)}
                />
              </section>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[200px] flex-1">
                  <SearchIcon
                    aria-hidden="true"
                    className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    size="compact"
                    placeholder="Find a widget…"
                    aria-label="Find a widget"
                    className="w-full [&_input]:pl-8"
                    value={gallerySearch}
                    onChange={(e) => setGallerySearch(e.target.value)}
                  />
                </div>

                <ToggleGroup
                  variant="segmented"
                  value={[galleryFilter]}
                  onValueChange={(vals) => {
                    const next = vals[0] as "all" | "builtin" | "custom" | undefined;
                    if (next) setGalleryFilter(next);
                  }}
                >
                  <Toggle value="all" variant="segmented" size="segmented">
                    All
                  </Toggle>
                  <Toggle value="builtin" variant="segmented" size="segmented">
                    Built-in ({allBuiltinGalleryWidgets.length})
                  </Toggle>
                  <Toggle value="custom" variant="segmented" size="segmented">
                    Built for you ({allCustomGalleryWidgets.length})
                  </Toggle>
                </ToggleGroup>
              </div>

              {galleryFilter !== "custom" ? (
                <section className="space-y-2.5">
                  <h3 className="text-xs font-medium text-muted-foreground">Built into Echo</h3>
                  {builtinGalleryWidgets.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      No built-in widgets match &ldquo;{gallerySearch.trim()}&rdquo;.
                    </p>
                  ) : (
                    <div className="grid gap-2 sm:grid-cols-2">
                      {builtinGalleryWidgets.map((w) => {
                        const slug = w.slug as BuiltinWidgetSlug;
                        const meta = BUILTIN_WIDGET_META[slug];
                        const placement = galleryPlacements.get(w.id);
                        const isPlacedVisible = Boolean(placement && !placement.hidden);
                        const isPlacedHidden = Boolean(placement && placement.hidden);

                        return (
                          <div
                            key={w.id}
                            className={cn(
                              "flex flex-col justify-between gap-2.5 rounded-xl border border-border bg-card p-3 transition-colors",
                              isPlacedVisible && "opacity-75",
                            )}
                          >
                            <div className="flex items-start gap-2.5">
                              <BuiltinWidgetIcon slug={slug} className="mt-0.5" />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate text-sm font-medium text-foreground">
                                    {meta?.title ?? w.slug}
                                  </span>
                                  <Badge variant="outline" size="sm">
                                    {WIDGET_SIZE_SHORT[meta?.defaultSize ?? "l"]}
                                  </Badge>
                                </div>
                                <p className="mt-0.5 line-clamp-2 text-xs leading-snug text-muted-foreground">
                                  {meta?.description ?? "Built-in Echo panel"}
                                </p>
                              </div>
                            </div>

                            <div className="flex items-center justify-between gap-2 border-t border-border pt-2">
                              <span className="text-2xs text-muted-foreground">
                                Built into Echo
                              </span>
                              {isPlacedVisible ? (
                                <span className="inline-flex items-center gap-1 text-xs font-medium text-success-foreground">
                                  <CheckIcon className="size-3" />
                                  <span>On board</span>
                                </span>
                              ) : (
                                <Button
                                  size="xs"
                                  variant="outline"
                                  disabled={placingWidget}
                                  onClick={() => void handlePlaceWidget(w)}
                                >
                                  <PlusIcon className="size-3" />
                                  <span>{isPlacedHidden ? "Restore" : "Add"}</span>
                                </Button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              ) : null}

              {galleryFilter !== "builtin" ? (
                <section className="space-y-2.5">
                  <h3 className="text-xs font-medium text-muted-foreground">
                    Built for you ({customGalleryWidgets.length})
                  </h3>

                  {customGalleryWidgets.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-input px-4 py-5 text-xs text-muted-foreground">
                      {galleryQuery
                        ? `No custom widgets match "${gallerySearch.trim()}".`
                        : "No custom widgets yet. Describe one above for Echo to build, or import a .zip, .json, or Git widget bundle below."}
                    </div>
                  ) : (
                    <div className="grid gap-2 sm:grid-cols-2">
                      {customGalleryWidgets.map((w) => {
                        const isBuilding = w.status === "building";
                        const placement = galleryPlacements.get(w.id);
                        const isPlacedVisible =
                          !isBuilding && Boolean(placement && !placement.hidden);
                        const isPlacedHidden =
                          !isBuilding && Boolean(placement && placement.hidden);
                        const defaultSize = w.manifest?.defaultSize ?? "l";
                        const description = widgetDescription(w);

                        return (
                          <div
                            key={w.id}
                            data-widget-gallery-item={w.slug}
                            className={cn(
                              "flex flex-col justify-between gap-2.5 rounded-xl border border-border bg-card p-3 transition-colors",
                              isPlacedVisible && "opacity-75",
                            )}
                          >
                            <div className="flex items-start gap-2.5">
                              <WidgetIcon widget={w} size={14} className="mt-0.5" />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate text-sm font-medium text-foreground">
                                    {getWidgetTitle(w)}
                                  </span>
                                  {isBuilding ? (
                                    <Badge variant="info" size="sm">
                                      <Spinner size="xs" />
                                      <span>Building…</span>
                                    </Badge>
                                  ) : (
                                    <Badge variant="outline" size="sm">
                                      {WIDGET_SIZE_SHORT[defaultSize]}
                                    </Badge>
                                  )}
                                </div>
                                {description ? (
                                  <p className="mt-0.5 line-clamp-2 text-xs leading-snug text-muted-foreground">
                                    {description}
                                  </p>
                                ) : null}
                              </div>
                            </div>

                            <div className="flex items-center justify-between gap-2 border-t border-border pt-2">
                              {isBuilding ? (
                                <>
                                  <span className="text-2xs text-muted-foreground">
                                    Building in Studio
                                  </span>
                                  <Button
                                    size="xs"
                                    variant="outline"
                                    onClick={() => {
                                      setAddWidgetDialogOpen(false);
                                      void navigate({
                                        to: "/settings/widgets/$slug",
                                        params: { slug: w.slug },
                                      });
                                    }}
                                  >
                                    <span>Open Studio</span>
                                    <ArrowUpRightIcon className="size-3" />
                                  </Button>
                                </>
                              ) : (
                                <>
                                  <InlineButton
                                    tone="muted"
                                    className="gap-1 text-xs"
                                    onClick={() => {
                                      setAddWidgetDialogOpen(false);
                                      void navigate({
                                        to: "/settings/widgets/$slug",
                                        params: { slug: w.slug },
                                      });
                                    }}
                                  >
                                    <span>Edit</span>
                                    <ArrowUpRightIcon className="size-3" />
                                  </InlineButton>

                                  {isPlacedVisible ? (
                                    <span className="inline-flex items-center gap-1 text-xs font-medium text-success-foreground">
                                      <CheckIcon className="size-3" />
                                      <span>On board</span>
                                    </span>
                                  ) : (
                                    <Button
                                      size="xs"
                                      variant="outline"
                                      disabled={placingWidget}
                                      onClick={() => void handlePlaceWidget(w)}
                                    >
                                      <PlusIcon className="size-3" />
                                      <span>{isPlacedHidden ? "Restore" : "Add"}</span>
                                    </Button>
                                  )}
                                </>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              ) : null}
            </DialogPanel>

            <DialogFooter>
              <Button
                variant="ghost"
                size="sm"
                className="sm:mr-auto"
                onClick={() => {
                  setAddWidgetDialogOpen(false);
                  void navigate({ to: "/settings/widgets" });
                }}
              >
                <BlocksIcon className="size-3.5" />
                <span>All widgets</span>
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setAddWidgetDialogOpen(false);
                  setImportOpen(true);
                }}
              >
                <UploadIcon className="size-3.5" />
                <span>Import</span>
              </Button>
              <DialogClose
                render={
                  <Button variant="outline" size="sm">
                    Close
                  </Button>
                }
              />
            </DialogFooter>
          </DialogPopup>
        </Dialog>

        <WidgetImportDialog
          open={importOpen}
          onOpenChange={setImportOpen}
          onImported={(widget) =>
            void navigate({ to: "/settings/widgets/$slug", params: { slug: widget.slug } })
          }
        />
      </SidebarInset>
    </OrbitBoardEmbedContext>
  );
}
