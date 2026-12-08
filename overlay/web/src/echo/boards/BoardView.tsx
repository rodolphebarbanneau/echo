import {
  DndContext,
  DragOverlay,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  rectSortingStrategy,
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
  CheckIcon,
  EyeIcon,
  EyeOffIcon,
  GripVerticalIcon,
  LayoutGridIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  PuzzleIcon,
  RefreshCwIcon,
  Settings2Icon,
  ShieldAlertIcon,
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
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  Badge,
  Button,
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  Input,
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
import {
  WIDGET_SIZE_ORDER,
  WIDGET_SIZE_SHORT,
  isDefaultBoard,
  slugifyBoardTitle,
  widgetSizeColSpanClass,
} from "./BoardView.logic";
import {
  BUILTIN_WIDGET_META,
  BUILTIN_WIDGET_TITLES,
  BuiltinWidgetContent,
  BuiltinWidgetIcon,
  getBuiltinWidgetHeaderCount,
} from "./BuiltinWidgets";

export function BoardView({
  echoProjectId = null,
  boardSlug = null,
}: {
  readonly echoProjectId?: EchoProjectId | null;
  readonly boardSlug?: string | null;
}) {
  const { state, mutate } = useEcho();
  const navigate = useNavigate();
  const t3Threads = useT3ThreadShells();
  const editing = useBoardEditStore((s) => s.editing);
  const toggleEditing = useBoardEditStore((s) => s.toggleEditing);
  const setEditing = useBoardEditStore((s) => s.setEditing);

  const [newBoardOpen, setNewBoardOpen] = useState(false);
  const [newBoardTitle, setNewBoardTitle] = useState("");
  const [renamingBoardId, setRenamingBoardId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [deleteBoardTarget, setDeleteBoardTarget] = useState<Board | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [addWidgetOpen, setAddWidgetOpen] = useState(false);
  const [activeDragId, setActiveDragId] = useState<BoardWidgetId | null>(null);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const project = echoProjectId ? (state.projects.get(echoProjectId) ?? null) : null;
  const boards = selectBoardsForScope(state, echoProjectId);
  const activeBoard: Board | null =
    (boardSlug ? boards.find((b) => b.slug === boardSlug) : null) ?? boards[0] ?? null;

  const boardWidgets = activeBoard ? selectBoardWidgets(state, activeBoard.id, editing) : [];
  const allBoardWidgetsOnBoard = activeBoard ? selectBoardWidgets(state, activeBoard.id, true) : [];
  const allWidgets = selectAllWidgets(state);

  // Escape exits edit mode when no modal or text field is focused
  useEffect(() => {
    if (!editing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (isEditableOrModalActive(event.target)) return;
      event.preventDefault();
      setEditing(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editing, setEditing]);

  const navigateToBoard = (slug: string | null) => {
    setEditing(false);
    setRenamingBoardId(null);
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
    if (!editing || !event.over || event.active.id === event.over.id) return;
    const oldIndex = boardWidgets.findIndex((bw) => bw.id === event.active.id);
    const newIndex = boardWidgets.findIndex((bw) => bw.id === event.over!.id);
    if (oldIndex === -1 || newIndex === -1) return;

    const reordered = [...boardWidgets];
    const [moved] = reordered.splice(oldIndex, 1);
    if (!moved) return;
    reordered.splice(newIndex, 0, moved);

    await Promise.all(
      reordered.map((bw, idx) =>
        bw.position === idx
          ? Promise.resolve()
          : mutate(ECHO_RPC_METHODS.boardsUpdateWidget, {
              boardWidgetId: bw.id,
              position: idx,
            }),
      ),
    );
  };

  const handleCreateBoard = async () => {
    const title = newBoardTitle.trim();
    if (!title) return;
    try {
      const created = await mutate<Board>(ECHO_RPC_METHODS.boardsCreate, {
        echoProjectId,
        slug: slugifyBoardTitle(title),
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

  const handleCommitRename = async (board: Board) => {
    const trimmed = renameDraft.trim();
    setRenamingBoardId(null);
    if (!trimmed || trimmed === board.title) return;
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
    ? (boardWidgets.find((bw) => bw.id === activeDragId) ?? null)
    : null;
  const draggedWidget = draggedBoardWidget
    ? (state.widgets.get(draggedBoardWidget.widgetId) ?? null)
    : null;

  // Categorize widgets for Gallery Dialog
  const builtinGalleryWidgets = allWidgets.filter((w) => {
    if (w.kind !== "builtin") return false;
    const meta = BUILTIN_WIDGET_META[w.slug as BuiltinWidgetSlug];
    if (!meta) return true;
    if (meta.scopes === "both") return true;
    return echoProjectId === null ? meta.scopes === "home" : meta.scopes === "project";
  });
  const customGalleryWidgets = allWidgets.filter((w) => w.kind === "custom");

  return (
    <SidebarInset className="flex h-dvh min-h-0 flex-1 flex-col overflow-hidden bg-background">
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

            <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
              {boards.map((board) => {
                const isActive = activeBoard?.id === board.id;
                const canModify = !isDefaultBoard(board);
                const isRenaming = renamingBoardId === board.id;

                if (isRenaming) {
                  return (
                    <Input
                      key={board.id}
                      size="compact"
                      autoFocus
                      aria-label="Rename board"
                      className="w-36"
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onBlur={() => void handleCommitRename(board)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleCommitRename(board);
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          setRenamingBoardId(null);
                        }
                      }}
                    />
                  );
                }

                return (
                  <div key={board.id} className="inline-flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      className={cn(
                        "inline-flex h-7 cursor-pointer items-center rounded-[7px] px-2.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                        isActive
                          ? "bg-accent text-foreground"
                          : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                      )}
                      title={
                        editing && isActive && canModify
                          ? "Click to rename board"
                          : undefined
                      }
                      onClick={() => {
                        if (editing && isActive && canModify) {
                          setRenameDraft(board.title);
                          setRenamingBoardId(board.id);
                          return;
                        }
                        if (!isActive) {
                          navigateToBoard(board.slug);
                        }
                      }}
                    >
                      {board.title}
                    </button>

                    {editing && isActive && canModify ? (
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
                            onClick={() => {
                              setRenameDraft(board.title);
                              setRenamingBoardId(board.id);
                            }}
                          >
                            <PencilIcon className="size-3.5" />
                            <span>Rename board</span>
                          </MenuItem>
                          <MenuSeparator />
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
              })}

              <SharedTooltipTrigger
                render={
                  <Button
                    size="icon-xs"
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
            </div>
          </div>
        }
        right={
          <div className="flex items-center gap-1">
            <SharedTooltipTrigger
              render={
                <Button
                  variant="ghost-muted"
                  size="xs"
                  onClick={() => setAddWidgetOpen(true)}
                />
              }
              label="Add widget"
              side="bottom"
            >
              <PlusIcon className="size-3.5" />
              <span className="hidden md:inline">Add widget</span>
            </SharedTooltipTrigger>

            <SharedTooltipTrigger
              render={
                <Button
                  variant="ghost-muted"
                  size="xs"
                  onClick={() => setImportOpen(true)}
                />
              }
              label="Import custom widget"
              side="bottom"
            >
              <UploadIcon className="size-3.5" />
              <span className="hidden lg:inline">Import</span>
            </SharedTooltipTrigger>

            {/* Edit mode hidden on phones (< sm / 620px per Spec 6.5) */}
            {editing ? (
              <Button
                className="hidden sm:inline-flex"
                size="xs"
                onClick={() => setEditing(false)}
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

      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto max-w-[1280px] px-5 pt-6 pb-20 @container/board sm:px-9">
          {activeBoard ? (
            boardWidgets.length === 0 ? (
              <div className="mt-4 flex flex-col items-start gap-2 rounded-xl border border-dashed border-input p-8">
                <LayoutGridIcon className="size-5 text-muted-foreground" />
                <h2 className="text-sm font-medium text-foreground">This board is empty</h2>
                <p className="max-w-md text-xs text-muted-foreground">
                  Add built-in status widgets or import custom widgets to arrange this board.
                </p>
                <Button className="mt-2" size="sm" onClick={() => setAddWidgetOpen(true)}>
                  <PlusIcon className="size-3.5" />
                  <span>Add a widget</span>
                </Button>
              </div>
            ) : (
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                onDragStart={handleDragStart}
                onDragEnd={(ev) => void handleDragEnd(ev)}
                onDragCancel={() => setActiveDragId(null)}
              >
                <SortableContext
                  items={boardWidgets.map((bw) => bw.id)}
                  strategy={rectSortingStrategy}
                >
                  <div className="grid grid-flow-dense grid-cols-12 gap-x-9 gap-y-10 max-sm:grid-cols-1 max-sm:gap-y-8">
                    {boardWidgets.map((bw) => {
                      const widget = state.widgets.get(bw.widgetId);
                      if (!widget) return null;

                      const isBuiltin = widget.kind === "builtin";
                      const builtinSlug = isBuiltin ? (widget.slug as BuiltinWidgetSlug) : null;
                      const isBare = Boolean(
                        builtinSlug && BUILTIN_WIDGET_META[builtinSlug]?.bare,
                      );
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
                        ? getBuiltinWidgetHeaderCount(builtinSlug, state, echoProjectId, t3Threads)
                        : { count: null, spinning: false };

                      const refreshCustom = !isBuiltin
                        ? () =>
                            void mutate(ECHO_RPC_METHODS.widgetsRefresh, {
                              widgetId: widget.id,
                              size: bw.size,
                            })
                        : undefined;

                      const inspectStudio = () =>
                        void navigate({
                          to: "/echo/widgets/$slug",
                          params: { slug: widget.slug },
                        });

                      return (
                        <SortableWidgetTile
                          key={bw.id}
                          boardWidget={bw}
                          widget={widget}
                          bare={isBare}
                          editing={editing}
                          dimmed={activeDragId !== null && activeDragId !== bw.id}
                          headerCount={headerMeta.count}
                          headerSpinning={headerMeta.spinning}
                          onSetSize={(size) =>
                            void mutate(ECHO_RPC_METHODS.boardsUpdateWidget, {
                              boardWidgetId: bw.id,
                              size,
                            })
                          }
                          onToggleHidden={() =>
                            void mutate(ECHO_RPC_METHODS.boardsUpdateWidget, {
                              boardWidgetId: bw.id,
                              hidden: !bw.hidden,
                            })
                          }
                          onRemove={() =>
                            void mutate(ECHO_RPC_METHODS.boardsRemoveWidget, {
                              boardWidgetId: bw.id,
                            })
                          }
                          onEnterEdit={() => setEditing(true)}
                          onInspect={inspectStudio}
                          onRefresh={refreshCustom}
                        >
                          {isBuiltin && builtinSlug ? (
                            <BuiltinWidgetContent
                              slug={builtinSlug}
                              state={state}
                              echoProjectId={echoProjectId}
                            />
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
                                <Button size="xs" variant="ghost" onClick={inspectStudio}>
                                  Inspect in Studio
                                </Button>
                              </div>
                            </div>
                          ) : widget.status === "needs_approval" ? (
                            <div className="space-y-2.5 rounded-xl border border-dashed border-warning/45 bg-warning/5 p-3.5 text-xs">
                              <div className="flex items-start gap-2 text-warning-foreground">
                                <ShieldAlertIcon className="mt-0.5 size-3.5 shrink-0" />
                                <p className="leading-snug">
                                  Capabilities require your approval before this widget can run.
                                </p>
                              </div>
                              <Button size="xs" variant="outline" onClick={inspectStudio}>
                                Review in Studio
                              </Button>
                            </div>
                          ) : snap?.tree ? (
                            <WidgetBlockRenderer node={snap.tree} onRefresh={refreshCustom} />
                          ) : (
                            <div className="flex items-center justify-between gap-2 py-2 text-xs text-muted-foreground">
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

                <DragOverlay dropAnimation={null}>
                  {draggedBoardWidget && draggedWidget ? (
                    <div className="flex items-center gap-2.5 rounded-2xl border border-input bg-popover/95 px-4 py-3 text-popover-foreground shadow-2xl backdrop-blur-md">
                      <GripVerticalIcon className="size-4 text-muted-foreground" />
                      {draggedWidget.kind === "builtin" ? (
                        <BuiltinWidgetIcon slug={draggedWidget.slug as BuiltinWidgetSlug} />
                      ) : (
                        <PuzzleIcon className="size-3.5 text-muted-foreground" />
                      )}
                      <span className="text-[13.5px] font-medium">
                        {widgetTitle(draggedWidget)}
                      </span>
                      <Badge variant="secondary" size="sm" className="ml-auto">
                        {WIDGET_SIZE_SHORT[draggedBoardWidget.size]}
                      </Badge>
                    </div>
                  ) : null}
                </DragOverlay>
              </DndContext>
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
          <div className="px-6 pb-4">
            <Input
              autoFocus
              placeholder="Board title (e.g. Ops, Releases, Metrics)"
              value={newBoardTitle}
              onChange={(e) => setNewBoardTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleCreateBoard();
              }}
            />
          </div>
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
      <Dialog open={addWidgetOpen} onOpenChange={setAddWidgetOpen}>
        <DialogPopup className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Add a widget</DialogTitle>
            <DialogDescription>
              Choose a built-in reactive widget or a custom sandboxed widget for this board.
            </DialogDescription>
          </DialogHeader>

          <div className="max-h-[62dvh] space-y-5 overflow-y-auto px-6 pb-5">
            <section className="space-y-2.5">
              <h3 className="text-xs font-medium text-muted-foreground">Built-in</h3>
              <div className="grid gap-2 sm:grid-cols-2">
                {builtinGalleryWidgets.map((w) => {
                  const slug = w.slug as BuiltinWidgetSlug;
                  const meta = BUILTIN_WIDGET_META[slug];
                  const placement = allBoardWidgetsOnBoard.find((bw) => bw.widgetId === w.id);
                  const isPlacedVisible = Boolean(placement && !placement.hidden);
                  const isPlacedHidden = Boolean(placement && placement.hidden);

                  return (
                    <button
                      key={w.id}
                      type="button"
                      disabled={isPlacedVisible}
                      className={cn(
                        "flex items-start gap-2.5 rounded-xl border border-border bg-card/50 p-3 text-left transition-colors",
                        isPlacedVisible
                          ? "cursor-default opacity-65"
                          : "cursor-pointer hover:border-primary/50 hover:bg-accent/50",
                      )}
                      onClick={() => void handlePlaceWidget(w)}
                    >
                      <BuiltinWidgetIcon slug={slug} className="mt-0.5" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[13px] font-medium text-foreground">
                            {meta?.title ?? w.slug}
                          </span>
                          <Badge variant="outline" size="sm">
                            {WIDGET_SIZE_SHORT[meta?.defaultSize ?? "l"]}
                          </Badge>
                        </div>
                        <p className="mt-0.5 line-clamp-2 text-xs leading-snug text-muted-foreground">
                          {meta?.description ?? "Built-in Echo widget"}
                        </p>
                      </div>
                      <span
                        className={cn(
                          "mt-0.5 inline-flex shrink-0 items-center gap-1 text-xs font-medium",
                          isPlacedVisible ? "text-success-foreground" : "text-primary",
                        )}
                      >
                        {isPlacedVisible ? (
                          <>
                            <CheckIcon className="size-3" />
                            <span>On this board</span>
                          </>
                        ) : isPlacedHidden ? (
                          <>
                            <PlusIcon className="size-3" />
                            <span>Show</span>
                          </>
                        ) : (
                          <>
                            <PlusIcon className="size-3" />
                            <span>Add</span>
                          </>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>

            <section className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-medium text-muted-foreground">
                  Custom ({customGalleryWidgets.length})
                </h3>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    setAddWidgetOpen(false);
                    setImportOpen(true);
                  }}
                >
                  <UploadIcon className="size-3.5" />
                  <span>Import custom widget</span>
                </Button>
              </div>

              {customGalleryWidgets.length === 0 ? (
                <div className="rounded-xl border border-dashed border-input px-4 py-5 text-xs text-muted-foreground">
                  No custom widgets imported yet. Import a{" "}
                  <code className="font-mono">.echo-widget.zip</code> bundle or Git repository to
                  get started.
                </div>
              ) : (
                <div className="grid gap-2 sm:grid-cols-2">
                  {customGalleryWidgets.map((w) => {
                    const placement = allBoardWidgetsOnBoard.find((bw) => bw.widgetId === w.id);
                    const isPlacedVisible = Boolean(placement && !placement.hidden);
                    const isPlacedHidden = Boolean(placement && placement.hidden);
                    const defaultSize = w.manifest?.defaultSize ?? "l";

                    return (
                      <button
                        key={w.id}
                        type="button"
                        disabled={isPlacedVisible}
                        className={cn(
                          "flex items-start gap-2.5 rounded-xl border border-border bg-card/50 p-3 text-left transition-colors",
                          isPlacedVisible
                            ? "cursor-default opacity-65"
                            : "cursor-pointer hover:border-primary/50 hover:bg-accent/50",
                        )}
                        onClick={() => void handlePlaceWidget(w)}
                      >
                        <PuzzleIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[13px] font-medium text-foreground">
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
                        <span
                          className={cn(
                            "mt-0.5 inline-flex shrink-0 items-center gap-1 text-xs font-medium",
                            isPlacedVisible ? "text-success-foreground" : "text-primary",
                          )}
                        >
                          {isPlacedVisible ? (
                            <>
                              <CheckIcon className="size-3" />
                              <span>On this board</span>
                            </>
                          ) : isPlacedHidden ? (
                            <>
                              <PlusIcon className="size-3" />
                              <span>Show</span>
                            </>
                          ) : (
                            <>
                              <PlusIcon className="size-3" />
                              <span>Add</span>
                            </>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          </div>

          <DialogFooter>
            <DialogClose render={<Button variant="outline">Close</Button>} />
          </DialogFooter>
        </DialogPopup>
      </Dialog>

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
  dimmed,
  headerCount,
  headerSpinning,
  onSetSize,
  onToggleHidden,
  onRemove,
  onEnterEdit,
  onInspect,
  onRefresh,
  children,
}: {
  readonly boardWidget: BoardWidget;
  readonly widget: WidgetRecord;
  readonly bare: boolean;
  readonly editing: boolean;
  readonly dimmed: boolean;
  readonly headerCount: number | null;
  readonly headerSpinning: boolean;
  readonly onSetSize: (size: WidgetSize) => void;
  readonly onToggleHidden: () => void;
  readonly onRemove: () => void;
  readonly onEnterEdit: () => void;
  readonly onInspect: () => void;
  readonly onRefresh?: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: boardWidget.id,
    disabled: !editing,
  });

  const title = widgetTitle(widget);

  return (
    <article
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
      }}
      className={cn(
        "group/widget relative isolate flex min-w-0 flex-col transition-opacity duration-150",
        widgetSizeColSpanClass(boardWidget.size),
        boardWidget.hidden && "opacity-50",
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
              : "border-border/80 bg-muted/40 group-hover/widget:border-foreground/20 group-hover/widget:bg-muted/60",
          )}
        />
      ) : null}

      {/* Floating top-right edit toolbar */}
      {editing ? (
        <div
          role="toolbar"
          aria-label={`Arrange ${title}`}
          className="absolute -top-3.5 right-0 z-20 flex -translate-y-1/2 items-center gap-1 rounded-xl border border-input bg-popover p-1 shadow-lg"
        >
          <button
            type="button"
            aria-label={`Drag ${title}`}
            className="inline-flex size-6 cursor-grab items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground active:cursor-grabbing"
            {...attributes}
            {...listeners}
          >
            <GripVerticalIcon className="size-3.5" />
          </button>

          <ToggleGroup
            variant="segmented"
            value={[boardWidget.size]}
            onValueChange={(vals) => {
              const next = vals[0] as WidgetSize | undefined;
              if (next && next !== boardWidget.size) onSetSize(next);
            }}
          >
            {WIDGET_SIZE_ORDER.map((sz) => (
              <Toggle key={sz} value={sz} className="h-5.5 px-2 text-[11px]">
                {WIDGET_SIZE_SHORT[sz]}
              </Toggle>
            ))}
          </ToggleGroup>

          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label={boardWidget.hidden ? "Show widget" : "Hide widget"}
            onClick={onToggleHidden}
          >
            {boardWidget.hidden ? (
              <EyeIcon className="size-3.5" />
            ) : (
              <EyeOffIcon className="size-3.5" />
            )}
          </Button>

          <Button
            variant="ghost-destructive"
            size="icon-xs"
            aria-label="Remove widget"
            onClick={onRemove}
          >
            <Trash2Icon className="size-3.5" />
          </Button>
        </div>
      ) : null}

      {/* Frameless widget header (omitted for bare widgets like Brief) */}
      {!bare ? (
        <header className="mb-2.5 flex h-7 items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {widget.kind === "builtin" ? (
              <BuiltinWidgetIcon
                slug={widget.slug as BuiltinWidgetSlug}
                spinning={headerSpinning}
              />
            ) : (
              <PuzzleIcon className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <h2 className="truncate text-[13.5px] font-medium text-foreground">{title}</h2>
            {headerCount !== null ? (
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {headerCount}
              </span>
            ) : null}
            {editing && boardWidget.hidden ? (
              <Badge variant="outline" size="sm">
                Hidden
              </Badge>
            ) : null}
          </div>

          {!editing ? (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label={`Options for ${title}`}
                    className="opacity-0 transition-opacity group-hover/widget:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100"
                  />
                }
              >
                <MoreHorizontalIcon className="size-3.5" />
              </MenuTrigger>
              <MenuPopup align="end" sideOffset={4}>
                {onRefresh ? (
                  <MenuItem onClick={onRefresh}>
                    <RefreshCwIcon className="size-3.5" />
                    <span>Refresh</span>
                  </MenuItem>
                ) : null}
                {widget.kind === "custom" ? (
                  <MenuItem onClick={onInspect}>
                    <Settings2Icon className="size-3.5" />
                    <span>Inspect in Studio</span>
                  </MenuItem>
                ) : null}
                <MenuItem onClick={onEnterEdit}>
                  <PencilIcon className="size-3.5" />
                  <span>Edit board</span>
                </MenuItem>
                <MenuSeparator />
                <MenuItem onClick={onToggleHidden}>
                  <EyeOffIcon className="size-3.5" />
                  <span>Hide</span>
                </MenuItem>
              </MenuPopup>
            </Menu>
          ) : null}
        </header>
      ) : null}

      <div
        className={cn(
          "min-w-0 flex-1",
          editing && "pointer-events-none select-none",
        )}
      >
        {children}
      </div>
    </article>
  );
}
