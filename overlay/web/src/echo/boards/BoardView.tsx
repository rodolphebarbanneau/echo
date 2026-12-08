import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  defaultDropAnimationSideEffects,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
  type DropAnimation,
} from "@dnd-kit/core";
import {
  SortableContext,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  selectBoardWidgets,
  selectBoardsForScope,
} from "@echo/client-runtime/state/boards";
import { selectAllWidgets } from "@echo/client-runtime/state/widgets";
import {
  ECHO_RPC_METHODS,
  type Board,
  type BoardWidget,
  type BoardWidgetId,
  type BuiltinWidgetSlug,
  type EchoProjectId,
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
  GripVerticalIcon,
  LayoutGridIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  PuzzleIcon,
  RefreshCwIcon,
  SearchIcon,
  Settings2Icon,
  ShieldAlertIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useEcho } from "../EchoProvider";
import { ProjectMonogram } from "../components/EchoBrand";
import { EchoPageHeader } from "../components/EchoPageHeader";
import { isEditableOrModalActive } from "../echoKeys";
import { useBoardEditStore } from "../stores/boardEditStore";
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
  Toggle,
  ToggleGroup,
  cn,
  toastManager,
  useT3ThreadShells,
} from "../t3";
import { WidgetBlockRenderer } from "../widgets/WidgetBlockRenderer";
import { WidgetImportDialog } from "../widgets/WidgetImportDialog";
import { CreateCustomWidgetDialog } from "../widgets/WidgetsLibraryView";
import {
  WIDGET_SIZE_ORDER,
  WIDGET_SIZE_SHORT,
  applyOptimisticWidgetOrder,
  dedupeBoardSlug,
  isDefaultBoard,
  reorderWidgetIds,
  widgetSizeColSpanClass,
} from "./BoardView.logic";
import {
  BUILTIN_WIDGET_META,
  BUILTIN_WIDGET_TITLES,
  BuiltinWidgetContent,
  BuiltinWidgetIcon,
  HomeGettingStartedCard,
  getBuiltinWidgetHeaderCount,
} from "./BuiltinWidgets";

const DRAG_DROP_ANIMATION: DropAnimation = {
  duration: 180,
  easing: "cubic-bezier(0.2, 0, 0, 1)",
  sideEffects: defaultDropAnimationSideEffects({
    styles: {
      active: {
        opacity: "0.3",
      },
    },
  }),
};

function BoardTabRenameInput({
  board,
  onCommit,
}: {
  readonly board: Board;
  readonly onCommit: (board: Board, nextTitle: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState(board.title);
  const [submitting, setSubmitting] = useState(false);

  const commit = async () => {
    if (submitting) return;
    const trimmed = draft.trim();
    if (!trimmed) {
      setDraft(board.title);
      return;
    }
    if (trimmed === board.title) return;
    setSubmitting(true);
    try {
      await onCommit(board, trimmed);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative inline-flex items-center">
      <PencilIcon
        aria-hidden="true"
        className="pointer-events-none absolute left-2 z-10 size-3 text-muted-foreground"
      />
      <Input
        size="compact"
        aria-label={`Rename board ${board.title}`}
        className="w-36 [&_input]:pl-6 [&_input]:text-xs [&_input]:font-medium"
        value={draft}
        maxLength={32}
        disabled={submitting}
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
      />
    </div>
  );
}

export function BoardView({
  echoProjectId = null,
  boardSlug = null,
}: {
  readonly echoProjectId?: EchoProjectId | null;
  readonly boardSlug?: string | null;
}) {
  return (
    <BoardViewInner
      key={`${echoProjectId ?? "home"}:${boardSlug ?? ""}`}
      echoProjectId={echoProjectId}
      boardSlug={boardSlug}
    />
  );
}

function BoardViewInner({
  echoProjectId,
  boardSlug,
}: {
  readonly echoProjectId: EchoProjectId | null;
  readonly boardSlug: string | null;
}) {
  const { state, mutate } = useEcho();
  const navigate = useNavigate();
  const t3Threads = useT3ThreadShells();
  const editing = useBoardEditStore((s) => s.editing);
  const toggleEditing = useBoardEditStore((s) => s.toggleEditing);
  const setEditing = useBoardEditStore((s) => s.setEditing);

  const [newBoardOpen, setNewBoardOpen] = useState(false);
  const [newBoardTitle, setNewBoardTitle] = useState("");
  const [deleteBoardTarget, setDeleteBoardTarget] = useState<Board | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [addWidgetOpen, setAddWidgetOpen] = useState(false);
  const [gallerySearch, setGallerySearch] = useState("");
  const [galleryFilter, setGalleryFilter] = useState<"all" | "builtin" | "custom">("all");
  const [createWidgetOpen, setCreateWidgetOpen] = useState(false);

  const [activeDragId, setActiveDragId] = useState<BoardWidgetId | null>(null);
  const [selectedTileId, setSelectedTileId] = useState<BoardWidgetId | null>(null);
  const [optimisticOrder, setOptimisticOrder] = useState<{
    readonly boardId: string;
    readonly ids: ReadonlyArray<BoardWidgetId>;
  } | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const project = echoProjectId ? (state.projects.get(echoProjectId) ?? null) : null;
  const boards = selectBoardsForScope(state, echoProjectId);
  const activeBoard: Board | null =
    (boardSlug ? boards.find((b) => b.slug === boardSlug) : null) ?? boards[0] ?? null;

  const allBoardWidgetsOnBoard = activeBoard ? selectBoardWidgets(state, activeBoard.id, true) : [];
  const rawVisibleBoardWidgets = allBoardWidgetsOnBoard.filter((bw) => !bw.hidden);
  const hiddenBoardWidgets = allBoardWidgetsOnBoard.filter((bw) => bw.hidden);
  const visibleBoardWidgets = activeBoard
    ? applyOptimisticWidgetOrder(
        rawVisibleBoardWidgets,
        optimisticOrder?.boardId === activeBoard.id ? optimisticOrder.ids : null,
      )
    : [];

  const allWidgets = selectAllWidgets(state);

  // Reset edit mode cleanly on mount/route change (via key) or unmount
  useEffect(() => {
    setEditing(false);
    return () => {
      setEditing(false);
    };
  }, [setEditing]);

  // Escape exits edit mode when no modal or text field is focused
  useEffect(() => {
    if (!editing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (isEditableOrModalActive(event.target)) return;
      event.preventDefault();
      setSelectedTileId(null);
      setEditing(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editing, setEditing]);

  const navigateToBoard = (slug: string | null) => {
    setEditing(false);
    setSelectedTileId(null);
    if (echoProjectId) {
      if (slug && slug !== "board") {
        void navigate({
          to: "/echo/projects/$projectId/boards/$slug",
          params: { projectId: echoProjectId, slug },
        });
      } else {
        void navigate({
          to: "/echo/projects/$projectId/board",
          params: { projectId: echoProjectId },
        });
      }
    } else if (slug && slug !== "board") {
      void navigate({
        to: "/echo/boards/$slug",
        params: { slug },
      });
    } else {
      void navigate({ to: "/echo/board" });
    }
  };

  const handleDragStart = (event: DragStartEvent) => {
    setActiveDragId(String(event.active.id) as BoardWidgetId);
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    setActiveDragId(null);
    if (!editing || !activeBoard || !event.over) return;
    const activeId = String(event.active.id) as BoardWidgetId;
    const overId = String(event.over.id) as BoardWidgetId;
    const currentIds = visibleBoardWidgets.map((bw) => bw.id);
    const nextIds = reorderWidgetIds(currentIds, activeId, overId);
    if (!nextIds) return;

    // Optimistically reflect new order immediately so tiles never snap back while RPCs settle
    setOptimisticOrder({ boardId: activeBoard.id, ids: nextIds });
    const byId = new Map(visibleBoardWidgets.map((bw) => [bw.id, bw]));

    try {
      await Promise.all(
        nextIds.map((id, idx) => {
          const bw = byId.get(id);
          if (!bw || bw.position === idx) return Promise.resolve();
          return mutate(ECHO_RPC_METHODS.boardsUpdateWidget, {
            boardWidgetId: bw.id,
            position: idx,
          });
        }),
      );
      setOptimisticOrder(null);
    } catch (err) {
      setOptimisticOrder(null);
      toastManager.add({
        title: "Could not reorder widgets",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    }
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
        title: `Could not refresh "${widgetTitle(widget)}"`,
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    }
  };

  const handleSetSize = async (bw: BoardWidget, size: WidgetSize) => {
    try {
      await mutate(ECHO_RPC_METHODS.boardsUpdateWidget, {
        boardWidgetId: bw.id,
        size,
      });
    } catch (err) {
      toastManager.add({
        title: "Could not resize widget",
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
      toastManager.add({
        title: nextHidden
          ? `Hidden "${widgetTitle(widget)}"`
          : `Restored "${widgetTitle(widget)}"`,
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
        title: `Removed "${widgetTitle(widget)}" from board`,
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
    if (!title) return;
    try {
      const slug = dedupeBoardSlug(
        title,
        boards.map((b) => b.slug),
      );
      const created = await mutate<Board>(ECHO_RPC_METHODS.boardsCreate, {
        echoProjectId,
        slug,
        title,
      });
      setNewBoardTitle("");
      setNewBoardOpen(false);
      toastManager.add({ title: `Board "${created.title}" created`, type: "success" });
      navigateToBoard(created.slug);
    } catch (err) {
      toastManager.add({
        title: "Could not create board",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    }
  };

  const handleCommitRename = async (board: Board, trimmed: string) => {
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
    const target = deleteBoardTarget;
    if (!target) return;
    setDeleteBoardTarget(null);
    try {
      await mutate(ECHO_RPC_METHODS.boardsDelete, { boardId: target.id });
      toastManager.add({ title: `Deleted board "${target.title}"`, type: "success" });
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
    if (!activeBoard) return;
    const existing = allBoardWidgetsOnBoard.find((bw) => bw.widgetId === widget.id);
    try {
      if (existing && existing.hidden) {
        await mutate(ECHO_RPC_METHODS.boardsUpdateWidget, {
          boardWidgetId: existing.id,
          hidden: false,
        });
        toastManager.add({
          title: `Restored "${widgetTitle(widget)}" to board`,
          type: "success",
        });
      } else {
        const defaultSize =
          widget.kind === "builtin"
            ? (BUILTIN_WIDGET_META[widget.slug as BuiltinWidgetSlug]?.defaultSize ?? "l")
            : (widget.manifest?.defaultSize ?? "l");
        await mutate(ECHO_RPC_METHODS.boardsPlaceWidget, {
          boardId: activeBoard.id,
          widgetId: widget.id,
          size: defaultSize,
        });
        toastManager.add({
          title: `Added "${widgetTitle(widget)}" to board`,
          type: "success",
        });
      }
      setAddWidgetOpen(false);
    } catch (err) {
      toastManager.add({
        title: "Could not add widget",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    }
  };

  const draggedBoardWidget = activeDragId
    ? (visibleBoardWidgets.find((bw) => bw.id === activeDragId) ?? null)
    : null;
  const draggedWidget = draggedBoardWidget
    ? (state.widgets.get(draggedBoardWidget.widgetId) ?? null)
    : null;

  // Fresh Home detection: show calm getting-started state whenever no Echo projects exist yet
  const hasCustomWidgetsOnBoard = visibleBoardWidgets.some(
    (bw) => state.widgets.get(bw.widgetId)?.kind === "custom",
  );
  const showFreshHomeState =
    !editing &&
    echoProjectId === null &&
    activeBoard !== null &&
    isDefaultBoard(activeBoard) &&
    state.projects.size === 0 &&
    !hasCustomWidgetsOnBoard;

  // Count duplicate widget placements on this board so extra copies can be removed cleanly
  const widgetPlacementCounts = new Map<string, number>();
  for (const bw of allBoardWidgetsOnBoard) {
    widgetPlacementCounts.set(bw.widgetId, (widgetPlacementCounts.get(bw.widgetId) ?? 0) + 1);
  }

  // Categorize & filter widgets for Gallery Dialog
  const galleryQuery = gallerySearch.trim().toLowerCase();
  const matchesGalleryQuery = (w: WidgetRecord): boolean => {
    if (!galleryQuery) return true;
    const slug = w.slug.toLowerCase();
    const title = widgetTitle(w).toLowerCase();
    const desc = (
      w.kind === "builtin"
        ? (BUILTIN_WIDGET_META[w.slug as BuiltinWidgetSlug]?.description ?? "")
        : (w.manifest?.description ?? "")
    ).toLowerCase();
    return title.includes(galleryQuery) || slug.includes(galleryQuery) || desc.includes(galleryQuery);
  };

  const allBuiltinGalleryWidgets = allWidgets.filter((w) => {
    if (w.kind !== "builtin") return false;
    const meta = BUILTIN_WIDGET_META[w.slug as BuiltinWidgetSlug];
    if (!meta) return true;
    if (meta.scopes === "both") return true;
    return echoProjectId === null ? meta.scopes === "home" : meta.scopes === "project";
  });
  const allCustomGalleryWidgets = allWidgets.filter((w) => w.kind === "custom");

  const builtinGalleryWidgets = allBuiltinGalleryWidgets.filter(matchesGalleryQuery);
  const customGalleryWidgets = allCustomGalleryWidgets.filter(matchesGalleryQuery);

  return (
    <SidebarInset className="flex h-dvh min-h-0 flex-col overflow-hidden bg-background [background-image:none]">
      <EchoPageHeader
        left={
          <div className="flex min-w-0 items-center gap-2">
            {project ? (
              <>
                <div className="flex min-w-0 items-center gap-2">
                  <ProjectMonogram name={project.name} color={project.color} size="sm" />
                  <span className="max-w-44 truncate text-sm font-medium text-foreground">
                    {project.name}
                  </span>
                </div>
                <span aria-hidden="true" className="text-muted-foreground/45 select-none">
                  /
                </span>
              </>
            ) : null}

            <div className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {boards.map((board) => {
                const isActive = activeBoard?.id === board.id;
                const canDelete = !isDefaultBoard(board);

                if (editing && isActive) {
                  return (
                    <div key={board.id} className="inline-flex shrink-0 items-center gap-0.5">
                      <BoardTabRenameInput
                        key={`${board.id}:${board.title}`}
                        board={board}
                        onCommit={handleCommitRename}
                      />
                      {canDelete ? (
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
                    className={cn(
                      "inline-flex h-7 shrink-0 cursor-pointer items-center rounded-md px-2.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                      isActive
                        ? "bg-accent text-foreground"
                        : "text-muted-foreground hover:bg-accent hover:text-foreground",
                    )}
                    onClick={() => {
                      if (!isActive) {
                        navigateToBoard(board.slug);
                      }
                    }}
                  >
                    {board.title}
                  </button>
                );
              })}

              <SharedTooltipTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    aria-label="New board"
                    onClick={() => setNewBoardOpen(true)}
                  />
                }
                label="New board"
                side="bottom"
              >
                <PlusIcon className="size-3.5" />
              </SharedTooltipTrigger>

              {project ? (
                <>
                  <span aria-hidden="true" className="mx-1 h-3.5 w-px shrink-0 bg-border" />
                  <button
                    type="button"
                    className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    onClick={() =>
                      void navigate({
                        to: "/echo/projects/$projectId/rules",
                        params: { projectId: project.id },
                      })
                    }
                  >
                    <SlidersHorizontalIcon className="size-3.5" />
                    <span>Settings and rules</span>
                  </button>
                </>
              ) : null}
            </div>
          </div>
        }
        right={
          <div className="flex items-center gap-1">
            {editing ? (
              <Button
                variant="ghost-muted"
                size="sm"
                onClick={() => {
                  setSelectedTileId(null);
                  setEditing(false);
                  void navigate({ to: "/echo/widgets" });
                }}
              >
                <BlocksIcon className="size-3.5" />
                <span className="hidden md:inline">All widgets</span>
              </Button>
            ) : null}

            <SharedTooltipTrigger
              render={
                <Button
                  variant="ghost-muted"
                  size="sm"
                  onClick={() => setAddWidgetOpen(true)}
                />
              }
              label="Add widget"
              side="bottom"
            >
              <PlusIcon className="size-3.5" />
              <span className="hidden md:inline">Add widget</span>
            </SharedTooltipTrigger>

            {/* Edit mode hidden on phones (< sm / 640px per Spec 5.7) */}
            {editing ? (
              <Button
                className="hidden sm:inline-flex"
                size="sm"
                onClick={() => {
                  setSelectedTileId(null);
                  setEditing(false);
                }}
              >
                Done
              </Button>
            ) : (
              <SharedTooltipTrigger
                render={
                  <Button
                    className="hidden sm:inline-flex"
                    variant="ghost-muted"
                    size="icon-sm"
                    aria-label="Edit board"
                    onClick={toggleEditing}
                  />
                }
                label="Edit board"
                side="bottom"
              >
                <PencilIcon className="size-3.5" />
              </SharedTooltipTrigger>
            )}
          </div>
        }
      />

      <ScrollArea
        scrollFade
        focusRing={false}
        viewportTabIndex={-1}
        className="topbar-scroll-fade min-h-0 flex-1"
      >
        <div
          className={cn(
            "mx-auto max-w-[1280px] px-6 pb-20 @container/board sm:px-10",
            editing ? "pt-10" : "pt-8",
          )}
        >
          {activeBoard ? (
            showFreshHomeState ? (
              <div className="grid grid-flow-dense grid-cols-12 gap-x-9 gap-y-10 max-sm:gap-y-8">
                <div className="@container/tile col-span-12">
                  <BuiltinWidgetContent
                    slug="brief"
                    state={state}
                    echoProjectId={null}
                    hideNewProjectCta
                  />
                </div>
                <div className="col-span-12 @min-[800px]/board:col-span-8">
                  <HomeGettingStartedCard state={state} />
                </div>
                <section className="@container/tile col-span-12 flex min-w-0 flex-col @min-[800px]/board:col-span-4">
                  <header className="mb-2.5 flex h-7 items-center gap-2">
                    <BuiltinWidgetIcon slug="usage_and_limits" />
                    <h2 className="truncate text-sm font-medium text-foreground">
                      {BUILTIN_WIDGET_TITLES.usage_and_limits}
                    </h2>
                  </header>
                  <BuiltinWidgetContent
                    slug="usage_and_limits"
                    state={state}
                    echoProjectId={null}
                  />
                </section>
              </div>
            ) : visibleBoardWidgets.length === 0 && !editing ? (
              <div className="mt-4 flex flex-col items-start gap-2 rounded-xl border border-dashed border-input p-8">
                <LayoutGridIcon className="size-5 text-muted-foreground" />
                <h2 className="text-sm font-medium text-foreground">This board is empty</h2>
                <p className="max-w-md text-xs text-muted-foreground">
                  Add built-in status widgets or create and import custom widgets to arrange this
                  board.
                </p>
                <Button className="mt-2" size="sm" onClick={() => setAddWidgetOpen(true)}>
                  <PlusIcon className="size-3.5" />
                  <span>Add a widget</span>
                </Button>
              </div>
            ) : (
              <>
                {visibleBoardWidgets.length > 0 ? (
                  <DndContext
                    sensors={sensors}
                    collisionDetection={closestCenter}
                    onDragStart={handleDragStart}
                    onDragEnd={(ev) => void handleDragEnd(ev)}
                    onDragCancel={() => setActiveDragId(null)}
                  >
                    <SortableContext
                      items={visibleBoardWidgets.map((bw) => bw.id)}
                      strategy={rectSortingStrategy}
                    >
                      <div className="grid grid-flow-dense grid-cols-12 gap-x-9 gap-y-10 max-sm:gap-y-8">
                        {visibleBoardWidgets.map((bw) => {
                          const widget = state.widgets.get(bw.widgetId);
                          if (!widget) return null;

                          const isBuiltin = widget.kind === "builtin";
                          const builtinSlug = isBuiltin ? (widget.slug as BuiltinWidgetSlug) : null;
                          const isBare = Boolean(
                            builtinSlug && BUILTIN_WIDGET_META[builtinSlug]?.bare,
                          );
                          const canRemove =
                            !isBuiltin || (widgetPlacementCounts.get(bw.widgetId) ?? 0) > 1;
                          const snap = !isBuiltin
                            ? ([...state.widgetSnapshots.values()].find(
                                (s) => s.widgetId === widget.id && s.size === bw.size,
                              ) ??
                              [...state.widgetSnapshots.values()].find(
                                (s) => s.widgetId === widget.id,
                              ) ??
                              null)
                            : null;

                          const headerMeta = builtinSlug
                            ? getBuiltinWidgetHeaderCount(
                                builtinSlug,
                                state,
                                echoProjectId,
                                t3Threads,
                              )
                            : { count: null, spinning: false };

                          const refreshCustom = !isBuiltin
                            ? () => void handleRefreshCustom(widget, bw)
                            : undefined;

                          const openStudio = !isBuiltin
                            ? () =>
                                void navigate({
                                  to: "/echo/widgets/$slug",
                                  params: { slug: widget.slug },
                                })
                            : undefined;

                          return (
                            <SortableWidgetTile
                              key={bw.id}
                              boardWidget={bw}
                              widget={widget}
                              bare={isBare}
                              editing={editing}
                              canRemove={canRemove}
                              selected={editing && selectedTileId === bw.id}
                              isAnyDragging={activeDragId !== null}
                              dimmed={activeDragId !== null && activeDragId !== bw.id}
                              headerCount={headerMeta.count}
                              headerSpinning={headerMeta.spinning}
                              onSelect={() => setSelectedTileId(bw.id)}
                              onDeselect={() =>
                                setSelectedTileId((prev) => (prev === bw.id ? null : prev))
                              }
                              onSetSize={(size) => void handleSetSize(bw, size)}
                              onToggleHidden={() => void handleToggleHidden(bw, widget)}
                              onRemove={() => void handleRemoveWidget(bw, widget)}
                              onEnterEdit={() => setEditing(true)}
                              onEditStudio={openStudio}
                              onRefresh={refreshCustom}
                            >
                              {isBuiltin && builtinSlug ? (
                                <BuiltinWidgetContent
                                  slug={builtinSlug}
                                  state={state}
                                  echoProjectId={echoProjectId}
                                />
                              ) : widget.status === "needs_approval" ? (
                                <div className="space-y-2.5 rounded-xl border border-dashed border-warning/45 bg-warning/5 p-3.5 text-xs">
                                  <div className="flex items-start gap-2 text-warning-foreground">
                                    <ShieldAlertIcon className="mt-0.5 size-3.5 shrink-0" />
                                    <p className="leading-snug">
                                      Capabilities require your approval before this widget can run.
                                    </p>
                                  </div>
                                  {openStudio ? (
                                    <Button size="xs" variant="outline" onClick={openStudio}>
                                      Review in Studio
                                    </Button>
                                  ) : null}
                                </div>
                              ) : snap?.error && snap?.tree ? (
                                <div className="space-y-2.5">
                                  <Alert variant="warning" size="compact">
                                    <AlertTriangleIcon className="size-3.5" />
                                    <AlertTitle>Showing last good result</AlertTitle>
                                    <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                                      <span className="truncate">{snap.error}</span>
                                      {refreshCustom ? (
                                        <Button
                                          size="xs"
                                          variant="outline"
                                          onClick={refreshCustom}
                                        >
                                          <RefreshCwIcon className="size-3" />
                                          <span>Retry</span>
                                        </Button>
                                      ) : null}
                                    </AlertDescription>
                                  </Alert>
                                  <WidgetBlockRenderer
                                    node={snap.tree}
                                    onRefresh={refreshCustom}
                                  />
                                </div>
                              ) : snap?.error || widget.status === "invalid" ? (
                                <div className="space-y-2.5 rounded-xl border border-dashed border-destructive/45 bg-destructive/5 p-3.5 text-xs">
                                  <div className="flex items-start gap-2 text-destructive-foreground">
                                    <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
                                    <p className="leading-snug">
                                      {snap?.error ?? "Widget manifest or bundle is invalid."}
                                    </p>
                                  </div>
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
                                </div>
                              ) : snap?.tree ? (
                                <WidgetBlockRenderer node={snap.tree} onRefresh={refreshCustom} />
                              ) : (
                                <div className="flex items-center justify-between gap-2 border-t border-border py-3 text-xs text-muted-foreground">
                                  <span>No snapshot yet.</span>
                                  {refreshCustom ? (
                                    <Button size="xs" variant="outline" onClick={refreshCustom}>
                                      <RefreshCwIcon className="size-3" />
                                      <span>Run now</span>
                                    </Button>
                                  ) : null}
                                </div>
                              )}
                            </SortableWidgetTile>
                          );
                        })}
                      </div>
                    </SortableContext>

                    <DragOverlay dropAnimation={DRAG_DROP_ANIMATION}>
                      {draggedBoardWidget && draggedWidget ? (
                        <div className="flex items-center gap-2.5 rounded-2xl border border-input bg-popover/95 px-4 py-3 text-popover-foreground shadow-2xl backdrop-blur-md">
                          <GripVerticalIcon className="size-4 text-muted-foreground" />
                          {draggedWidget.kind === "builtin" ? (
                            <BuiltinWidgetIcon slug={draggedWidget.slug as BuiltinWidgetSlug} />
                          ) : (
                            <PuzzleIcon className="size-3.5 text-muted-foreground" />
                          )}
                          <span className="text-sm font-medium">{widgetTitle(draggedWidget)}</span>
                          <Badge variant="secondary" size="sm" className="ml-auto">
                            {WIDGET_SIZE_SHORT[draggedBoardWidget.size]}
                          </Badge>
                        </div>
                      ) : null}
                    </DragOverlay>
                  </DndContext>
                ) : (
                  <div className="mt-4 flex flex-col items-start gap-2 rounded-xl border border-dashed border-input p-6">
                    <p className="text-sm font-medium text-foreground">
                      All widgets on this board are currently hidden
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Restore hidden widgets below or add new ones from the gallery.
                    </p>
                  </div>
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
                            ? (BUILTIN_WIDGET_META[widget.slug as BuiltinWidgetSlug]?.description ??
                              "Built-in Echo widget")
                            : (widget.manifest?.description ?? widget.slug);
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
                              <PuzzleIcon className="size-3.5 shrink-0 text-muted-foreground" />
                            )}
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-sm font-medium text-foreground">
                                {widgetTitle(widget)}
                              </p>
                              <p className="truncate text-xs text-muted-foreground">{desc}</p>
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
          ) : null}
        </div>
      </ScrollArea>

      {/* New board dialog */}
      <Dialog open={newBoardOpen} onOpenChange={setNewBoardOpen}>
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>New board</DialogTitle>
            <DialogDescription>
              Create an additional board tab for {project ? project.name : "Home"}.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-1.5">
              <Label
                htmlFor="echo-new-board-title"
                className="text-xs font-medium text-muted-foreground"
              >
                Board title
              </Label>
              <Input
                id="echo-new-board-title"
                autoFocus
                placeholder="e.g. Ops, Releases, Metrics"
                value={newBoardTitle}
                onChange={(e) => setNewBoardTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleCreateBoard();
                }}
              />
            </div>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="outline">Cancel</Button>} />
            <Button disabled={!newBoardTitle.trim()} onClick={() => void handleCreateBoard()}>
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
      <Dialog
        open={addWidgetOpen}
        onOpenChange={(open) => {
          setAddWidgetOpen(open);
          if (!open) {
            setGallerySearch("");
            setGalleryFilter("all");
          }
        }}
      >
        <DialogPopup className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Add a widget</DialogTitle>
            <DialogDescription>
              Place built-in live panels, build a new custom widget, or import a bundle.
            </DialogDescription>
          </DialogHeader>

          <DialogPanel className="max-h-[64dvh]">
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[200px] flex-1">
                  <SearchIcon
                    aria-hidden="true"
                    className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    size="compact"
                    placeholder="Find a widget..."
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
                  <Toggle value="all" className="px-2.5 text-xs">
                    All
                  </Toggle>
                  <Toggle value="builtin" className="px-2.5 text-xs">
                    Built-in ({allBuiltinGalleryWidgets.length})
                  </Toggle>
                  <Toggle value="custom" className="px-2.5 text-xs">
                    Custom ({allCustomGalleryWidgets.length})
                  </Toggle>
                </ToggleGroup>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="xs"
                  onClick={() => {
                    setAddWidgetOpen(false);
                    setCreateWidgetOpen(true);
                  }}
                >
                  <PlusIcon className="size-3.5" />
                  <span>Create custom widget</span>
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    setAddWidgetOpen(false);
                    setImportOpen(true);
                  }}
                >
                  <UploadIcon className="size-3.5" />
                  <span>Import widget (.zip / .json / Git)</span>
                </Button>
              </div>
            </div>

            {galleryFilter !== "custom" ? (
              <section className="space-y-2.5">
                <h3 className="text-xs font-medium text-muted-foreground">Built-in</h3>
                {builtinGalleryWidgets.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    No built-in widgets match &ldquo;{gallerySearch.trim()}&rdquo;.
                  </p>
                ) : (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {builtinGalleryWidgets.map((w) => {
                      const slug = w.slug as BuiltinWidgetSlug;
                      const meta = BUILTIN_WIDGET_META[slug];
                      const placement = allBoardWidgetsOnBoard.find((bw) => bw.widgetId === w.id);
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
                            <span className="text-2xs text-muted-foreground">Built-in panel</span>
                            {isPlacedVisible ? (
                              <span className="inline-flex items-center gap-1 text-xs font-medium text-success-foreground">
                                <CheckIcon className="size-3" />
                                <span>On board</span>
                              </span>
                            ) : (
                              <Button
                                size="xs"
                                variant="outline"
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
                  Custom ({customGalleryWidgets.length})
                </h3>

                {customGalleryWidgets.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-input px-4 py-5 text-xs text-muted-foreground">
                    {galleryQuery
                      ? `No custom widgets match "${gallerySearch.trim()}".`
                      : "No custom widgets yet. Create one from a starter template or import a .echo-widget.zip, .echo-widget.json, or Git repository."}
                  </div>
                ) : (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {customGalleryWidgets.map((w) => {
                      const placement = allBoardWidgetsOnBoard.find((bw) => bw.widgetId === w.id);
                      const isPlacedVisible = Boolean(placement && !placement.hidden);
                      const isPlacedHidden = Boolean(placement && placement.hidden);
                      const defaultSize = w.manifest?.defaultSize ?? "l";

                      return (
                        <div
                          key={w.id}
                          className={cn(
                            "flex flex-col justify-between gap-2.5 rounded-xl border border-border bg-card p-3 transition-colors",
                            isPlacedVisible && "opacity-75",
                          )}
                        >
                          <div className="flex items-start gap-2.5">
                            <PuzzleIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-sm font-medium text-foreground">
                                  {w.manifest?.title ?? w.slug}
                                </span>
                                <Badge variant="outline" size="sm">
                                  {WIDGET_SIZE_SHORT[defaultSize]}
                                </Badge>
                              </div>
                              <p className="mt-0.5 line-clamp-2 text-xs leading-snug text-muted-foreground">
                                {w.manifest?.description ?? w.slug}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-2 border-t border-border pt-2">
                            <button
                              type="button"
                              className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                              onClick={() => {
                                setAddWidgetOpen(false);
                                void navigate({
                                  to: "/echo/widgets/$slug",
                                  params: { slug: w.slug },
                                });
                              }}
                            >
                              <span>Edit in Studio</span>
                              <ArrowUpRightIcon className="size-3" />
                            </button>

                            {isPlacedVisible ? (
                              <span className="inline-flex items-center gap-1 text-xs font-medium text-success-foreground">
                                <CheckIcon className="size-3" />
                                <span>On board</span>
                              </span>
                            ) : (
                              <Button
                                size="xs"
                                variant="outline"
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
          </DialogPanel>

          <DialogFooter>
            <Button
              variant="ghost"
              size="sm"
              className="sm:mr-auto"
              onClick={() => {
                setAddWidgetOpen(false);
                void navigate({ to: "/echo/widgets" });
              }}
            >
              <BlocksIcon className="size-3.5" />
              <span>Manage all widgets</span>
            </Button>
            <DialogClose render={<Button variant="outline">Close</Button>} />
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      <CreateCustomWidgetDialog
        open={createWidgetOpen}
        onOpenChange={setCreateWidgetOpen}
        targetBoard={activeBoard}
      />

      <WidgetImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        onImported={(widget) =>
          void navigate({ to: "/echo/widgets/$slug", params: { slug: widget.slug } })
        }
      />
    </SidebarInset>
  );
}

function widgetTitle(widget: WidgetRecord): string {
  return widget.kind === "builtin"
    ? (BUILTIN_WIDGET_TITLES[widget.slug as BuiltinWidgetSlug] ?? widget.slug)
    : (widget.manifest?.title ?? widget.slug);
}

function SortableWidgetTile({
  boardWidget,
  widget,
  bare,
  editing,
  canRemove,
  selected,
  isAnyDragging,
  dimmed,
  headerCount,
  headerSpinning,
  onSelect,
  onDeselect,
  onSetSize,
  onToggleHidden,
  onRemove,
  onEnterEdit,
  onEditStudio,
  onRefresh,
  children,
}: {
  readonly boardWidget: BoardWidget;
  readonly widget: WidgetRecord;
  readonly bare: boolean;
  readonly editing: boolean;
  readonly canRemove: boolean;
  readonly selected: boolean;
  readonly isAnyDragging: boolean;
  readonly dimmed: boolean;
  readonly headerCount: number | null;
  readonly headerSpinning: boolean;
  readonly onSelect: () => void;
  readonly onDeselect: () => void;
  readonly onSetSize: (size: WidgetSize) => void;
  readonly onToggleHidden: () => void;
  readonly onRemove: () => void;
  readonly onEnterEdit: () => void;
  readonly onEditStudio?: (() => void) | undefined;
  readonly onRefresh?: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: boardWidget.id,
    disabled: !editing,
  });

  const title = widgetTitle(widget);

  // Non-bare tiles only: never render a floating "..." menu on bare hero widgets like Brief
  const optionsMenu =
    !editing && !bare ? (
      <Menu>
        <MenuTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={`Options for ${title}`}
              className="pointer-events-none opacity-0 transition-opacity group-hover/widget:pointer-events-auto group-hover/widget:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100 data-popup-open:pointer-events-auto data-popup-open:opacity-100"
            />
          }
        >
          <MoreHorizontalIcon className="size-3.5" />
        </MenuTrigger>
        <MenuPopup align="end" sideOffset={4}>
          {onEditStudio ? (
            <MenuItem onClick={onEditStudio}>
              <Settings2Icon className="size-3.5" />
              <span>Edit in Studio</span>
            </MenuItem>
          ) : null}
          {onRefresh ? (
            <MenuItem onClick={onRefresh}>
              <RefreshCwIcon className="size-3.5" />
              <span>Refresh</span>
            </MenuItem>
          ) : null}
          <MenuItem className="hidden sm:flex" onClick={onEnterEdit}>
            <PencilIcon className="size-3.5" />
            <span>Move or resize</span>
          </MenuItem>
          <MenuSeparator />
          {canRemove ? (
            <MenuItem variant="destructive" onClick={onRemove}>
              <Trash2Icon className="size-3.5" />
              <span>Remove from board</span>
            </MenuItem>
          ) : (
            <MenuItem onClick={onToggleHidden}>
              <EyeOffIcon className="size-3.5" />
              <span>Hide</span>
            </MenuItem>
          )}
        </MenuPopup>
      </Menu>
    ) : null;

  return (
    <article
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
      }}
      {...(editing ? attributes : {})}
      {...(editing ? listeners : {})}
      onFocus={editing ? onSelect : undefined}
      onBlur={
        editing
          ? (e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                onDeselect();
              }
            }
          : undefined
      }
      onClick={editing ? onSelect : undefined}
      className={cn(
        "group/widget relative isolate flex min-w-0 flex-col transition-opacity duration-150 focus-visible:outline-none",
        widgetSizeColSpanClass(boardWidget.size),
        editing &&
          "cursor-grab touch-none select-none hover:z-10 focus-within:z-10 active:cursor-grabbing",
        selected && "z-10",
        dimmed && "opacity-45",
        isDragging && "opacity-30",
      )}
    >
      {/* Negative-bleed tile backdrop shown ONLY while editing -> ZERO layout shift */}
      {editing ? (
        <div
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute -inset-x-3.5 -inset-y-3.5 -z-10 rounded-2xl border transition-all",
            isDragging
              ? "border-dashed border-primary/70 bg-primary/8"
              : selected
                ? "border-foreground/25 bg-card ring-2 ring-ring/25"
                : "border-border bg-card/60 group-hover/widget:border-foreground/20 group-hover/widget:bg-card group-focus-visible/widget:border-primary group-focus-visible/widget:ring-2 group-focus-visible/widget:ring-ring/30",
          )}
        />
      ) : null}

      {/* Floating top-right edit toolbar (revealed on hover / focus-within / selected, never colliding) */}
      {editing ? (
        <div
          role="toolbar"
          aria-label={`Arrange ${title}`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          className={cn(
            "absolute -top-3.5 right-0 z-20 flex -translate-y-1/2 cursor-default items-center gap-1 rounded-xl border border-input bg-popover p-1 shadow-lg transition-all duration-150",
            isAnyDragging
              ? "pointer-events-none opacity-0"
              : selected
                ? "pointer-events-auto scale-100 opacity-100"
                : "pointer-events-none scale-[0.96] opacity-0 group-hover/widget:pointer-events-auto group-hover/widget:scale-100 group-hover/widget:opacity-100 group-focus-within/widget:pointer-events-auto group-focus-within/widget:scale-100 group-focus-within/widget:opacity-100",
          )}
        >
          <ToggleGroup
            variant="segmented"
            value={[boardWidget.size]}
            onValueChange={(vals) => {
              const next = vals[0] as WidgetSize | undefined;
              if (next && next !== boardWidget.size) onSetSize(next);
            }}
          >
            {WIDGET_SIZE_ORDER.map((sz) => (
              <Toggle key={sz} value={sz} className="h-5.5 px-2 text-2xs">
                {WIDGET_SIZE_SHORT[sz]}
              </Toggle>
            ))}
          </ToggleGroup>

          <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-border" />

          {canRemove ? (
            <SharedTooltipTrigger
              render={
                <Button
                  variant="ghost-destructive"
                  size="icon-xs"
                  aria-label={`Remove ${title} from board`}
                  onClick={onRemove}
                />
              }
              label="Remove from board"
              side="top"
            >
              <Trash2Icon className="size-3.5" />
            </SharedTooltipTrigger>
          ) : (
            <SharedTooltipTrigger
              render={
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  aria-label={`Hide ${title}`}
                  onClick={onToggleHidden}
                />
              }
              label="Hide from board"
              side="top"
            >
              <EyeOffIcon className="size-3.5" />
            </SharedTooltipTrigger>
          )}
        </div>
      ) : null}

      {/* Frameless widget header (omitted for bare widgets like Brief) */}
      {!bare ? (
        <header
          className={cn(
            "mb-2.5 flex h-7 items-center justify-between gap-2",
            editing && "pointer-events-none select-none",
          )}
        >
          <div className="flex min-w-0 items-center gap-2">
            {widget.kind === "builtin" ? (
              <BuiltinWidgetIcon
                slug={widget.slug as BuiltinWidgetSlug}
                spinning={headerSpinning}
              />
            ) : (
              <PuzzleIcon className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <h2 className="truncate text-sm font-medium text-foreground">{title}</h2>
            {headerCount !== null ? (
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {headerCount}
              </span>
            ) : null}
          </div>

          {optionsMenu}
        </header>
      ) : null}

      <div
        className={cn(
          "@container/tile min-w-0 flex-1",
          editing && "pointer-events-none select-none",
        )}
      >
        {children}
      </div>
    </article>
  );
}
