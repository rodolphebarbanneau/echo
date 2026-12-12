import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  pointerWithin,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type DropAnimation,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  type SortingStrategy,
} from "@dnd-kit/sortable";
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
  Grid2x2PlusIcon,
  LayoutGridIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  PuzzleIcon,
  RefreshCwIcon,
  SearchIcon,
  Settings2Icon,
  ShieldAlertIcon,
  SparklesIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { useEcho } from "../EchoProvider";
import { EchoMark } from "../components/EchoBrand";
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
import { WidgetBlockRenderer } from "../widgets/WidgetBlockRenderer";
import { WidgetImportDialog } from "../widgets/WidgetImportDialog";
import {
  WIDGET_PROMPT_PLACEHOLDER,
  startWidgetBuildAndOpen,
} from "../widgets/WidgetsLibraryView";
import {
  WIDGET_SIZE_ORDER,
  WIDGET_SIZE_SHORT,
  applyOptimisticWidgetOrder,
  computeDraggedWidgetSize,
  dedupeBoardSlug,
  filterVisibleBoardWidgets,
  hasWidgetOrderChanged,
  isDefaultBoard,
  reorderWidgetIds,
  stepWidgetSize,
  widgetSizeColSpanClass,
} from "./BoardView.logic";
import {
  BUILTIN_WIDGET_META,
  BUILTIN_WIDGET_TITLES,
  BuiltinWidgetContent,
  BuiltinWidgetIcon,
  HomeGettingStartedCard,
  OrbitBoardEmbedContext,
  getBuiltinWidgetHeaderCount,
} from "./BuiltinWidgets";
import { BoardOrchestratorComposer } from "./BoardOrchestratorComposer";

/**
 * Never let @dnd-kit inject `scaleX`/`scaleY` or cross-span translate transforms onto mixed-span
 * CSS Grid tiles. Instead, live `dragOrder` lets CSS Grid reflow tiles at their true spans while
 * our FLIP `useLayoutEffect` glides moved tiles with pure `translate3d`.
 */
const NOOP_SORTING_STRATEGY: SortingStrategy = () => null;
const DRAG_SWAP_COOLDOWN_MS = 100;
const FLIP_DURATION_MS = 220;
const FLIP_EASING = "cubic-bezier(0.2, 0.8, 0.2, 1)";

const bentoCollisionDetection: CollisionDetection = (args) => {
  const pointerHits = pointerWithin(args);
  if (pointerHits.length > 0) return pointerHits;
  return closestCenter(args);
};

const DRAG_DROP_ANIMATION: DropAnimation = {
  duration: 180,
  easing: FLIP_EASING,
};

function readDragTimestamp(): number {
  return performance.now();
}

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
    <div
      data-board-rename-input=""
      className="inline-flex h-7 items-center gap-1.5 rounded-md border border-input bg-background not-dark:bg-clip-padding px-2 text-xs font-medium text-foreground shadow-xs/5 ring-ring/24 transition-shadow has-focus-visible:border-ring has-focus-visible:shadow-none has-focus-visible:ring-[3px] has-focus-visible:ring-inset dark:bg-input/32"
    >
      <PencilIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
      <span className="relative inline-flex items-center">
        <span
          aria-hidden="true"
          className="invisible min-w-[2ch] whitespace-pre px-0.5 text-xs font-medium"
        >
          {draft || board.title || " "}
        </span>
        <Input
          unstyled
          size="compact"
          type="text"
          aria-label={`Rename board ${board.title}`}
          className="absolute inset-0 inline-flex w-full [&_input]:!h-full [&_input]:!px-0.5 [&_input]:text-xs [&_input]:font-medium [&_input]:!leading-normal"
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
      </span>
    </div>
  );
}

export function BoardView({
  echoProjectId = null,
  boardSlug = null,
  embeddedInOrbit = false,
  onSelectBoardSlug,
  onAskOrchestrator,
}: {
  readonly echoProjectId?: EchoProjectId | null;
  readonly boardSlug?: string | null;
  readonly embeddedInOrbit?: boolean | undefined;
  readonly onSelectBoardSlug?: ((slug: string | null) => void) | undefined;
  readonly onAskOrchestrator?: (() => void) | undefined;
}) {
  return (
    <BoardViewInner
      key={`${echoProjectId ?? "home"}:${boardSlug ?? ""}:${embeddedInOrbit ? "orbit" : "page"}`}
      echoProjectId={echoProjectId}
      boardSlug={boardSlug}
      embeddedInOrbit={embeddedInOrbit}
      onSelectBoardSlug={onSelectBoardSlug}
      onAskOrchestrator={onAskOrchestrator}
    />
  );
}

function BoardViewInner({
  echoProjectId,
  boardSlug,
  embeddedInOrbit,
  onSelectBoardSlug,
  onAskOrchestrator,
}: {
  readonly echoProjectId: EchoProjectId | null;
  readonly boardSlug: string | null;
  readonly embeddedInOrbit: boolean;
  readonly onSelectBoardSlug: ((slug: string | null) => void) | undefined;
  readonly onAskOrchestrator: (() => void) | undefined;
}) {
  const { state, mutate } = useEcho();
  const navigate = useNavigate();
  const t3Threads = useT3ThreadShells();
  const editing = useBoardEditStore((s) => s.editing);
  const toggleEditing = useBoardEditStore((s) => s.toggleEditing);
  const setEditing = useBoardEditStore((s) => s.setEditing);
  const pendingAddWidget = useBoardEditStore((s) => s.pendingAddWidget);
  const pendingNewBoard = useBoardEditStore((s) => s.pendingNewBoard);
  const consumeAddWidget = useBoardEditStore((s) => s.consumeAddWidget);
  const consumeNewBoard = useBoardEditStore((s) => s.consumeNewBoard);

  const [newBoardOpen, setNewBoardOpen] = useState(false);
  const [newBoardTitle, setNewBoardTitle] = useState("");
  const [deleteBoardTarget, setDeleteBoardTarget] = useState<Board | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [addWidgetOpen, setAddWidgetOpen] = useState(false);
  const [gallerySearch, setGallerySearch] = useState("");
  const [galleryFilter, setGalleryFilter] = useState<"all" | "builtin" | "custom">("all");
  const [galleryBuildPrompt, setGalleryBuildPrompt] = useState("");
  const [buildingWidget, setBuildingWidget] = useState(false);

  const [activeDragId, setActiveDragId] = useState<BoardWidgetId | null>(null);
  const [activeDragRect, setActiveDragRect] = useState<{
    readonly width: number;
    readonly height: number;
  } | null>(null);
  const [dragOrder, setDragOrder] = useState<ReadonlyArray<BoardWidgetId> | null>(null);
  const [selectedTileId, setSelectedTileId] = useState<BoardWidgetId | null>(null);
  const [resizingTile, setResizingTile] = useState<{
    readonly id: BoardWidgetId;
    readonly size: WidgetSize;
  } | null>(null);
  const [optimisticOrder, setOptimisticOrder] = useState<{
    readonly boardId: string;
    readonly ids: ReadonlyArray<BoardWidgetId>;
  } | null>(null);
  const [optimisticSizes, setOptimisticSizes] = useState<ReadonlyMap<BoardWidgetId, WidgetSize>>(
    () => new Map(),
  );

  const gridRef = useRef<HTMLDivElement | null>(null);
  const lastDragSwapAtRef = useRef<number>(0);
  const tileElementsRef = useRef<Map<BoardWidgetId, HTMLElement>>(new Map());
  const flipStateRef = useRef<{
    layoutKey: string;
    rects: Map<BoardWidgetId, { readonly left: number; readonly top: number }>;
  }>({ layoutKey: "", rects: new Map() });
  const flipCleanupTimersRef = useRef<Map<BoardWidgetId, number>>(new Map());

  const isNewBoardOpen = newBoardOpen || (embeddedInOrbit && pendingNewBoard);
  const isAddWidgetOpen = addWidgetOpen || (embeddedInOrbit && pendingAddWidget);

  const setNewBoardDialogOpen = (open: boolean) => {
    if (!open && embeddedInOrbit) {
      consumeNewBoard();
    }
    setNewBoardOpen(open);
  };

  const setAddWidgetDialogOpen = (open: boolean) => {
    if (!open && embeddedInOrbit) {
      consumeAddWidget();
    }
    setAddWidgetOpen(open);
  };

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const project = echoProjectId ? (state.projects.get(echoProjectId) ?? null) : null;
  const boards = selectBoardsForScope(state, echoProjectId);
  const activeBoard: Board | null =
    (boardSlug ? boards.find((b) => b.slug === boardSlug) : null) ?? boards[0] ?? null;

  const allBoardWidgetsOnBoard = activeBoard ? selectBoardWidgets(state, activeBoard.id, true) : [];
  const rawVisibleBoardWidgets = filterVisibleBoardWidgets(allBoardWidgetsOnBoard, state.widgets);
  const hiddenBoardWidgets = allBoardWidgetsOnBoard.filter(
    (bw) => bw.hidden && state.widgets.get(bw.widgetId)?.status !== "building",
  );
  const effectiveOrderIds =
    dragOrder ??
    (optimisticOrder !== null && optimisticOrder.boardId === activeBoard?.id
      ? optimisticOrder.ids
      : null);
  const visibleBoardWidgets = activeBoard
    ? applyOptimisticWidgetOrder(rawVisibleBoardWidgets, effectiveOrderIds)
    : [];

  const getEffectiveSize = (bw: BoardWidget): WidgetSize =>
    resizingTile?.id === bw.id ? resizingTile.size : (optimisticSizes.get(bw.id) ?? bw.size);

  const allWidgets = selectAllWidgets(state);

  // Reset edit mode cleanly on mount/route change (via key) or unmount
  useEffect(() => {
    setEditing(false);
    return () => {
      setEditing(false);
    };
  }, [setEditing]);

  // Clean up any pending FLIP timers on unmount
  useEffect(() => {
    const timers = flipCleanupTimersRef.current;
    return () => {
      for (const timerId of timers.values()) {
        window.clearTimeout(timerId);
      }
      timers.clear();
    };
  }, []);

  // Scroll-invariant FLIP glide animation whenever tile order or sizes change in edit mode.
  // Strictly uses pure `translate3d` (NEVER `scale`) so mixed-span tiles never distort.
  const flipLayoutKey = editing
    ? visibleBoardWidgets.map((bw) => `${bw.id}:${getEffectiveSize(bw)}`).join("|")
    : "";

  useLayoutEffect(() => {
    const timers = flipCleanupTimersRef.current;
    const tileElements = tileElementsRef.current;
    const flipState = flipStateRef.current;
    if (!editing || !flipLayoutKey) {
      for (const timerId of timers.values()) {
        window.clearTimeout(timerId);
      }
      timers.clear();
      for (const el of tileElements.values()) {
        el.style.transition = "";
        el.style.transform = "";
      }
      flipState.rects.clear();
      flipState.layoutKey = "";
      return;
    }

    const layoutChanged = flipState.layoutKey !== flipLayoutKey;
    flipState.layoutKey = flipLayoutKey;

    const gridEl = gridRef.current;
    if (!gridEl) return;
    const gridRect = gridEl.getBoundingClientRect();

    // Capture current visual mid-flight positions for any tiles currently animating
    const midFlightRects = new Map<
      BoardWidgetId,
      { readonly left: number; readonly top: number }
    >();
    for (const [id, el] of tileElements) {
      if (timers.has(id)) {
        const rect = el.getBoundingClientRect();
        midFlightRects.set(id, {
          left: rect.left - gridRect.left,
          top: rect.top - gridRect.top,
        });
      }
    }

    // Clear in-flight transforms so we measure exact target CSS Grid rects
    for (const [id, el] of tileElements) {
      const timerId = timers.get(id);
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
        timers.delete(id);
      }
      el.style.transition = "none";
      el.style.transform = "";
    }

    const nextRects = new Map<BoardWidgetId, { readonly left: number; readonly top: number }>();
    for (const [id, el] of tileElements) {
      const rect = el.getBoundingClientRect();
      nextRects.set(id, {
        left: rect.left - gridRect.left,
        top: rect.top - gridRect.top,
      });
    }

    const reducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (layoutChanged && !reducedMotion && flipState.rects.size > 0) {
      const moved: Array<{ readonly id: BoardWidgetId; readonly el: HTMLElement }> = [];
      for (const [id, el] of tileElements) {
        if (id === activeDragId) continue;
        const prev = midFlightRects.get(id) ?? flipState.rects.get(id);
        const next = nextRects.get(id);
        if (!prev || !next) continue;
        const dx = prev.left - next.left;
        const dy = prev.top - next.top;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
        el.style.transition = "none";
        el.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
        moved.push({ id, el });
      }

      if (moved.length > 0) {
        // Force a single layout reflow before playing the glide transition
        void moved[0]!.el.getBoundingClientRect();
        for (const { id, el } of moved) {
          el.style.transition = `transform ${FLIP_DURATION_MS}ms ${FLIP_EASING}`;
          el.style.transform = "translate3d(0, 0, 0)";
          const cleanupTimer = window.setTimeout(() => {
            el.style.transition = "";
            el.style.transform = "";
            timers.delete(id);
          }, FLIP_DURATION_MS + 40);
          timers.set(id, cleanupTimer);
        }
      }
    }

    flipState.rects = nextRects;
  }, [editing, flipLayoutKey, activeDragId, tileElementsRef, flipStateRef]);

  // Escape exits edit mode when no modal, drag, resize, or text field is active
  useEffect(() => {
    if (!editing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (activeDragId !== null || resizingTile !== null) return;
      if (isEditableOrModalActive(event.target)) return;
      event.preventDefault();
      setSelectedTileId(null);
      setEditing(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeDragId, editing, resizingTile, setEditing]);

  const navigateToBoard = (slug: string | null) => {
    setEditing(false);
    setSelectedTileId(null);
    if (embeddedInOrbit) {
      consumeAddWidget();
      consumeNewBoard();
    }
    if (embeddedInOrbit && onSelectBoardSlug) {
      onSelectBoardSlug(slug);
      return;
    }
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
    const id = String(event.active.id) as BoardWidgetId;
    const rect = tileElementsRef.current.get(id)?.getBoundingClientRect();
    setActiveDragId(id);
    setActiveDragRect(
      rect ? { width: Math.round(rect.width), height: Math.round(rect.height) } : null,
    );
    setSelectedTileId(id);
    setDragOrder(visibleBoardWidgets.map((bw) => bw.id));
    lastDragSwapAtRef.current = 0;
  };

  const handleDragOver = (event: DragOverEvent) => {
    if (!editing || !activeBoard || !event.over) return;
    const activeId = String(event.active.id) as BoardWidgetId;
    const overId = String(event.over.id) as BoardWidgetId;
    if (activeId === overId) return;

    const now = readDragTimestamp();
    if (now - lastDragSwapAtRef.current < DRAG_SWAP_COOLDOWN_MS) return;

    setDragOrder((prev) => {
      const base = prev ?? visibleBoardWidgets.map((bw) => bw.id);
      const next = reorderWidgetIds(base, activeId, overId);
      if (!next) return prev;
      lastDragSwapAtRef.current = now;
      return next;
    });
  };

  const handleDragCancel = () => {
    setActiveDragId(null);
    setActiveDragRect(null);
    setDragOrder(null);
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    const baseIds = dragOrder ?? visibleBoardWidgets.map((bw) => bw.id);
    setActiveDragId(null);
    setActiveDragRect(null);
    setDragOrder(null);
    if (!editing || !activeBoard) return;

    const activeId = String(event.active.id) as BoardWidgetId;
    const overId = event.over ? (String(event.over.id) as BoardWidgetId) : null;
    const finalIds =
      (overId && overId !== activeId ? reorderWidgetIds(baseIds, activeId, overId) : null) ??
      baseIds;

    const rawIds = rawVisibleBoardWidgets.map((bw) => bw.id);
    if (!hasWidgetOrderChanged(rawIds, finalIds)) return;

    // Optimistically hold committed order until position mutations settle so tiles never flash back
    setOptimisticOrder({ boardId: activeBoard.id, ids: finalIds });
    const byId = new Map(rawVisibleBoardWidgets.map((bw) => [bw.id, bw]));

    try {
      await Promise.all(
        finalIds.map((id, idx) => {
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
    const currentSize = optimisticSizes.get(bw.id) ?? bw.size;
    if (currentSize === size) return;
    setOptimisticSizes((prev) => {
      const next = new Map(prev);
      next.set(bw.id, size);
      return next;
    });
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
    } finally {
      setOptimisticSizes((prev) => {
        if (!prev.has(bw.id)) return prev;
        const next = new Map(prev);
        next.delete(bw.id);
        return next;
      });
    }
  };

  const handleGalleryBuildSubmit = async () => {
    const trimmed = galleryBuildPrompt.trim();
    if (!trimmed || buildingWidget) return;
    setBuildingWidget(true);
    try {
      const result = await startWidgetBuildAndOpen({
        mutate,
        navigate,
        prompt: trimmed,
        targetBoardId: activeBoard?.id ?? null,
      });
      if (result) {
        setGalleryBuildPrompt("");
        setAddWidgetDialogOpen(false);
      }
    } finally {
      setBuildingWidget(false);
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
      setNewBoardDialogOpen(false);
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
      setSelectedTileId(null);
      setEditing(false);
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
    if (!activeBoard || widget.status === "building") return;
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
      setAddWidgetDialogOpen(false);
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

  const renderWidgetBody = (
    bw: BoardWidget,
    widget: WidgetRecord,
    effectiveSize: WidgetSize,
    interactive: boolean,
  ): ReactNode => {
    const isBuiltin = widget.kind === "builtin";
    const builtinSlug = isBuiltin ? (widget.slug as BuiltinWidgetSlug) : null;
    if (isBuiltin && builtinSlug) {
      return (
        <BuiltinWidgetContent
          slug={builtinSlug}
          state={state}
          echoProjectId={echoProjectId}
        />
      );
    }

    const snap =
      [...state.widgetSnapshots.values()].find(
        (s) => s.widgetId === widget.id && s.size === effectiveSize,
      ) ??
      [...state.widgetSnapshots.values()].find((s) => s.widgetId === widget.id) ??
      null;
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

  // Fresh Home detection: show calm getting-started state ONLY after initial snapshot hydration confirms no Echo projects exist yet
  const isInitialLoading =
    !state.hydrated && (state.status === "disconnected" || state.status === "connecting");
  const hasCustomWidgetsOnBoard = visibleBoardWidgets.some(
    (bw) => state.widgets.get(bw.widgetId)?.kind === "custom",
  );
  const showFreshHomeState =
    state.hydrated &&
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
        <EchoPageHeader
        left={
          <div className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {boards.map((board) => {
                const isActive = activeBoard?.id === board.id;

                if (editing && isActive) {
                  return (
                    <BoardTabRenameInput
                      key={`${board.id}:${board.title}`}
                      board={board}
                      onCommit={handleCommitRename}
                    />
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
                <PlusIcon className="size-4" />
              </SharedTooltipTrigger>
          </div>
        }
        right={
          <div className="flex items-center gap-1">
            {editing ? (
              <>
                <SharedTooltipTrigger
                  render={
                    <Button
                      variant="ghost-muted"
                      size="icon-sm"
                      aria-label="Add a widget"
                      onClick={() => setAddWidgetOpen(true)}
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
                        setSelectedTileId(null);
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

                {activeBoard && !isDefaultBoard(activeBoard) ? (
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

                {/* Edit mode hidden on phones (< sm / 640px per Spec 5.7) */}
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
              </>
            ) : (
              <SharedTooltipTrigger
                render={
                  <Button
                    className="hidden sm:inline-flex"
                    variant="ghost-muted"
                    size="icon-sm"
                    aria-label="Edit the board"
                    onClick={toggleEditing}
                  />
                }
                label="Edit the board"
                side="bottom"
              >
                <PencilIcon className="size-4" />
              </SharedTooltipTrigger>
            )}
          </div>
        }
      />
      ) : null}

      <ScrollArea
        scrollFade={!embeddedInOrbit}
        focusRing={false}
        viewportTabIndex={-1}
        className="min-h-0 flex-1"
      >
        <div
          className={cn(
            "mx-auto max-w-[1280px] @container/board",
            embeddedInOrbit ? "pb-36" : "pb-28",
            editing
              ? embeddedInOrbit
                ? "px-7 pt-9 sm:px-10"
                : "px-7 pt-10 sm:px-10"
              : embeddedInOrbit
                ? "px-6 pt-5 sm:px-10"
                : "px-6 pt-8 sm:px-10",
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
              <Empty size="compact" className="mt-4">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <LayoutGridIcon />
                  </EmptyMedia>
                  <EmptyTitle>This board is empty</EmptyTitle>
                  <EmptyDescription>
                    Add built-in status widgets or create and import custom widgets to arrange this
                    board.
                  </EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  <Button size="sm" onClick={() => setAddWidgetOpen(true)}>
                    <PlusIcon className="size-3.5" />
                    <span>Add a widget</span>
                  </Button>
                </EmptyContent>
              </Empty>
            ) : (
              <>
                {visibleBoardWidgets.length > 0 ? (
                  <DndContext
                    sensors={sensors}
                    collisionDetection={bentoCollisionDetection}
                    onDragStart={handleDragStart}
                    onDragOver={handleDragOver}
                    onDragEnd={(ev) => void handleDragEnd(ev)}
                    onDragCancel={handleDragCancel}
                  >
                    <SortableContext
                      items={visibleBoardWidgets.map((bw) => bw.id)}
                      strategy={NOOP_SORTING_STRATEGY}
                    >
                      <div
                        ref={gridRef}
                        data-board-grid=""
                        className="grid grid-flow-dense grid-cols-12 gap-x-9 gap-y-10 max-sm:gap-y-8"
                      >
                        {visibleBoardWidgets.map((bw) => {
                          const widget = state.widgets.get(bw.widgetId);
                          if (!widget) return null;

                          const effectiveSize = getEffectiveSize(bw);
                          const isBuiltin = widget.kind === "builtin";
                          const builtinSlug = isBuiltin ? (widget.slug as BuiltinWidgetSlug) : null;
                          const isBare = Boolean(
                            builtinSlug && BUILTIN_WIDGET_META[builtinSlug]?.bare,
                          );
                          const canRemove =
                            !isBuiltin || (widgetPlacementCounts.get(bw.widgetId) ?? 0) > 1;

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
                                  to: "/settings/widgets/$slug",
                                  params: { slug: widget.slug },
                                })
                            : undefined;

                          return (
                            <SortableWidgetTile
                              key={bw.id}
                              boardWidget={bw}
                              effectiveSize={effectiveSize}
                              widget={widget}
                              bare={isBare}
                              editing={editing}
                              canRemove={canRemove}
                              selected={editing && selectedTileId === bw.id}
                              isAnyDragging={activeDragId !== null}
                              isResizing={resizingTile?.id === bw.id}
                              dimmed={
                                (activeDragId !== null && activeDragId !== bw.id) ||
                                (resizingTile !== null && resizingTile.id !== bw.id)
                              }
                              headerCount={headerMeta.count}
                              headerSpinning={headerMeta.spinning}
                              registerTileElement={(el) => {
                                if (el) {
                                  tileElementsRef.current.set(bw.id, el);
                                } else {
                                  tileElementsRef.current.delete(bw.id);
                                }
                              }}
                              onSelect={() => setSelectedTileId(bw.id)}
                              onDeselect={() =>
                                setSelectedTileId((prev) => (prev === bw.id ? null : prev))
                              }
                              onSetSize={(size) => void handleSetSize(bw, size)}
                              onResizePreview={(size) => setResizingTile({ id: bw.id, size })}
                              onResizeCommit={(startSize, finalSize) => {
                                setResizingTile(null);
                                if (finalSize !== startSize) {
                                  void handleSetSize(bw, finalSize);
                                }
                              }}
                              onResizeCancel={() => setResizingTile(null)}
                              onToggleHidden={() => void handleToggleHidden(bw, widget)}
                              onRemove={() => void handleRemoveWidget(bw, widget)}
                              onEnterEdit={() => setEditing(true)}
                              onEditStudio={openStudio}
                              onRefresh={refreshCustom}
                            >
                              {renderWidgetBody(bw, widget, effectiveSize, true)}
                            </SortableWidgetTile>
                          );
                        })}
                      </div>
                    </SortableContext>

                    <DragOverlay dropAnimation={DRAG_DROP_ANIMATION}>
                      {draggedBoardWidget && draggedWidget ? (() => {
                        const draggedSize = getEffectiveSize(draggedBoardWidget);
                        const draggedBuiltin = draggedWidget.kind === "builtin";
                        const draggedSlug = draggedBuiltin
                          ? (draggedWidget.slug as BuiltinWidgetSlug)
                          : null;
                        const draggedBare = Boolean(
                          draggedSlug && BUILTIN_WIDGET_META[draggedSlug]?.bare,
                        );
                        const draggedHeader = draggedSlug
                          ? getBuiltinWidgetHeaderCount(
                              draggedSlug,
                              state,
                              echoProjectId,
                              t3Threads,
                            )
                          : { count: null, spinning: false };
                        return (
                          <article
                            data-drag-overlay-widget={draggedBoardWidget.id}
                            style={
                              activeDragRect
                                ? {
                                    width: `${activeDragRect.width}px`,
                                    minHeight: `${activeDragRect.height}px`,
                                  }
                                : undefined
                            }
                            className="pointer-events-none relative isolate flex min-w-0 flex-col select-none"
                          >
                            <div
                              aria-hidden="true"
                              className="pointer-events-none absolute -inset-x-3.5 -inset-y-3.5 -z-10 rounded-2xl border border-foreground/25 bg-card/95 shadow-2xl ring-1 ring-ring/25 backdrop-blur-sm"
                            />
                            {!draggedBare ? (
                              <header className="mb-2.5 flex h-7 items-center justify-between gap-2">
                                <div className="flex min-w-0 items-center gap-2">
                                  {draggedBuiltin && draggedSlug ? (
                                    <BuiltinWidgetIcon
                                      slug={draggedSlug}
                                      spinning={draggedHeader.spinning}
                                    />
                                  ) : (
                                    <PuzzleIcon className="size-3.5 shrink-0 text-muted-foreground" />
                                  )}
                                  <h2 className="truncate text-sm font-medium text-foreground">
                                    {widgetTitle(draggedWidget)}
                                  </h2>
                                  {draggedHeader.count !== null ? (
                                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                                      {draggedHeader.count}
                                    </span>
                                  ) : null}
                                </div>
                              </header>
                            ) : null}
                            <div className="@container/tile min-w-0 flex-1">
                              {renderWidgetBody(draggedBoardWidget, draggedWidget, draggedSize, false)}
                            </div>
                          </article>
                        );
                      })() : null}
                    </DragOverlay>
                  </DndContext>
                ) : (
                  <Empty size="compact" className="mt-4">
                    <EmptyHeader>
                      <EmptyTitle>All widgets on this board are currently hidden</EmptyTitle>
                      <EmptyDescription>
                        Restore hidden widgets below or add new ones from the gallery.
                      </EmptyDescription>
                    </EmptyHeader>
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
          ) : isInitialLoading ? (
            <div
              data-board-loading=""
              className="flex min-h-[50vh] items-center justify-center"
            >
              <EchoMark size={56} working aria-label="Loading Echo" />
            </div>
          ) : null}
        </div>
      </ScrollArea>

      {!embeddedInOrbit && !editing ? (
        <BoardOrchestratorComposer echoProjectId={echoProjectId} />
      ) : null}

      {/* New board dialog */}
      <Dialog open={isNewBoardOpen} onOpenChange={setNewBoardDialogOpen}>
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>New board</DialogTitle>
            <DialogDescription>
              Create an additional board tab for {project ? project.name : "Home"}.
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
        open={isAddWidgetOpen}
        onOpenChange={(open) => {
          setAddWidgetDialogOpen(open);
          if (!open) {
            setGallerySearch("");
            setGalleryFilter("all");
            setGalleryBuildPrompt("");
          }
        }}
      >
        <DialogPopup className="max-h-[min(86dvh,780px)] max-w-2xl">
          <DialogHeader>
            <DialogTitle>Add a widget</DialogTitle>
            <DialogDescription>
              Describe a new widget for Echo to build, or place built-in panels and custom widgets.
            </DialogDescription>
          </DialogHeader>

          <DialogPanel>
            {/* Top featured prompt-first custom widget builder */}
            <section className="space-y-2 rounded-xl border border-border bg-card/80 p-3.5">
              <h3 className="text-xs font-medium text-foreground">Build a new widget</h3>
              <form
                className="flex flex-wrap items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleGalleryBuildSubmit();
                }}
              >
                <div className="relative min-w-[220px] flex-1">
                  <SparklesIcon
                    aria-hidden="true"
                    className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-primary"
                  />
                  <Input
                    size="compact"
                    placeholder={WIDGET_PROMPT_PLACEHOLDER}
                    aria-label="Describe a widget"
                    className="w-full [&_input]:pl-8"
                    disabled={buildingWidget}
                    value={galleryBuildPrompt}
                    onChange={(e) => setGalleryBuildPrompt(e.target.value)}
                  />
                </div>
                <Button
                  type="submit"
                  size="compact"
                  disabled={!galleryBuildPrompt.trim() || buildingWidget}
                >
                  {buildingWidget ? (
                    <Spinner size="xs" />
                  ) : (
                    <SparklesIcon className="size-3.5" />
                  )}
                  <span>{buildingWidget ? "Starting…" : "Build it"}</span>
                </Button>
              </form>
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
                            <span className="text-2xs text-muted-foreground">Built into Echo</span>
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
                      const placement = allBoardWidgetsOnBoard.find((bw) => bw.widgetId === w.id);
                      const isPlacedVisible = !isBuilding && Boolean(placement && !placement.hidden);
                      const isPlacedHidden = !isBuilding && Boolean(placement && placement.hidden);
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
                              <p className="mt-0.5 line-clamp-2 text-xs leading-snug text-muted-foreground">
                                {w.manifest?.description ?? w.buildPrompt ?? w.slug}
                              </p>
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
            <DialogClose render={<Button variant="outline" size="sm">Close</Button>} />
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

function widgetTitle(widget: WidgetRecord): string {
  return widget.kind === "builtin"
    ? (BUILTIN_WIDGET_TITLES[widget.slug as BuiltinWidgetSlug] ?? widget.slug)
    : (widget.manifest?.title ?? widget.slug);
}

function SortableWidgetTile({
  boardWidget,
  effectiveSize,
  widget,
  bare,
  editing,
  canRemove,
  selected,
  isAnyDragging,
  isResizing,
  dimmed,
  headerCount,
  headerSpinning,
  registerTileElement,
  onSelect,
  onDeselect,
  onSetSize,
  onResizePreview,
  onResizeCommit,
  onResizeCancel,
  onToggleHidden,
  onRemove,
  onEnterEdit,
  onEditStudio,
  onRefresh,
  children,
}: {
  readonly boardWidget: BoardWidget;
  readonly effectiveSize: WidgetSize;
  readonly widget: WidgetRecord;
  readonly bare: boolean;
  readonly editing: boolean;
  readonly canRemove: boolean;
  readonly selected: boolean;
  readonly isAnyDragging: boolean;
  readonly isResizing: boolean;
  readonly dimmed: boolean;
  readonly headerCount: number | null;
  readonly headerSpinning: boolean;
  readonly registerTileElement: (el: HTMLElement | null) => void;
  readonly onSelect: () => void;
  readonly onDeselect: () => void;
  readonly onSetSize: (size: WidgetSize) => void;
  readonly onResizePreview: (size: WidgetSize) => void;
  readonly onResizeCommit: (startSize: WidgetSize, finalSize: WidgetSize) => void;
  readonly onResizeCancel: () => void;
  readonly onToggleHidden: () => void;
  readonly onRemove: () => void;
  readonly onEnterEdit: () => void;
  readonly onEditStudio?: (() => void) | undefined;
  readonly onRefresh?: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useSortable({
    id: boardWidget.id,
    disabled: !editing,
  });

  const [resizeOffsetPx, setResizeOffsetPx] = useState(0);
  const resizeSessionRef = useRef<{
    readonly pointerId: number;
    readonly startX: number;
    readonly startSize: WidgetSize;
    currentSize: WidgetSize;
    readonly stepPx: number;
  } | null>(null);

  // Cancel an active right-edge resize cleanly if the user presses Escape
  useEffect(() => {
    if (!isResizing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      resizeSessionRef.current = null;
      setResizeOffsetPx(0);
      onResizeCancel();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isResizing, onResizeCancel]);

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
              className="pointer-events-none opacity-0 transition-opacity pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 group-hover/widget:pointer-events-auto group-hover/widget:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100 data-popup-open:pointer-events-auto data-popup-open:opacity-100"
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

  const dndKeyDown = editing
    ? (listeners?.onKeyDown as ((event: ReactKeyboardEvent<HTMLElement>) => void) | undefined)
    : undefined;

  return (
    <article
      ref={(el) => {
        setNodeRef(el);
        registerTileElement(el);
      }}
      {...(editing ? attributes : {})}
      {...(editing ? listeners : {})}
      onKeyDown={
        editing
          ? (e) => {
              if (
                !isAnyDragging &&
                e.target === e.currentTarget &&
                e.shiftKey &&
                (e.key === "ArrowLeft" || e.key === "ArrowRight")
              ) {
                e.preventDefault();
                e.stopPropagation();
                const next = stepWidgetSize(effectiveSize, e.key === "ArrowRight" ? 1 : -1);
                if (next !== effectiveSize) onSetSize(next);
                return;
              }
              dndKeyDown?.(e);
            }
          : undefined
      }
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
        widgetSizeColSpanClass(effectiveSize),
        editing &&
          "cursor-grab touch-none select-none hover:z-10 focus-within:z-10 active:cursor-grabbing",
        (selected || isResizing) && "z-10",
        dimmed && "opacity-45",
      )}
    >
      {/* Negative-bleed tile backdrop shown ONLY while editing -> ZERO layout shift */}
      {editing ? (
        <div
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute -inset-x-3.5 -inset-y-3.5 -z-10 rounded-2xl transition-colors",
            isDragging
              ? "border-2 border-dashed border-primary/55 bg-primary/[0.06]"
              : isResizing
                ? "border border-primary bg-card ring-2 ring-ring/30"
                : selected
                  ? "border border-foreground/25 bg-card ring-2 ring-ring/25"
                  : "border border-border bg-card/60 group-hover/widget:border-foreground/20 group-hover/widget:bg-card group-focus-visible/widget:border-primary group-focus-visible/widget:ring-2 group-focus-visible/widget:ring-ring/30",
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
            isAnyDragging || isResizing
              ? "pointer-events-none opacity-0"
              : selected
                ? "pointer-events-auto scale-100 opacity-100"
                : "pointer-events-none scale-[0.96] opacity-0 group-hover/widget:pointer-events-auto group-hover/widget:scale-100 group-hover/widget:opacity-100 group-focus-within/widget:pointer-events-auto group-focus-within/widget:scale-100 group-focus-within/widget:opacity-100",
          )}
        >
          <ToggleGroup
            variant="segmented"
            value={[effectiveSize]}
            onValueChange={(vals) => {
              const next = vals[0] as WidgetSize | undefined;
              if (next && next !== effectiveSize) onSetSize(next);
            }}
          >
            {WIDGET_SIZE_ORDER.map((sz) => (
              <Toggle key={sz} value={sz} variant="segmented" size="segmented">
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

      {/* Right-edge interactive resize handle (drag horizontally to snap between Small, Wide, Full) */}
      {editing && !isAnyDragging ? (
        <SharedTooltipTrigger
          label="Drag edge to resize (Small / Wide / Full)"
          side="top"
          disabled={isResizing}
          render={
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label={`Resize ${title} horizontally`}
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                e.stopPropagation();
                e.currentTarget.setPointerCapture(e.pointerId);
                const gridWidth =
                  e.currentTarget.closest("[data-board-grid]")?.getBoundingClientRect().width ??
                  640;
                const stepPx = Math.max(110, Math.round(gridWidth / 3.5));
                resizeSessionRef.current = {
                  pointerId: e.pointerId,
                  startX: e.clientX,
                  startSize: effectiveSize,
                  currentSize: effectiveSize,
                  stepPx,
                };
                setResizeOffsetPx(0);
                onSelect();
                onResizePreview(effectiveSize);
              }}
              onPointerMove={(e) => {
                const session = resizeSessionRef.current;
                if (!session || session.pointerId !== e.pointerId) return;
                e.stopPropagation();
                const result = computeDraggedWidgetSize(
                  session.startSize,
                  e.clientX - session.startX,
                  session.stepPx,
                );
                setResizeOffsetPx(result.rubberBandPx);
                if (result.size !== session.currentSize) {
                  session.currentSize = result.size;
                  onResizePreview(result.size);
                }
              }}
              onPointerUp={(e) => {
                const session = resizeSessionRef.current;
                if (!session || session.pointerId !== e.pointerId) return;
                e.stopPropagation();
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
                resizeSessionRef.current = null;
                setResizeOffsetPx(0);
                onResizeCommit(session.startSize, session.currentSize);
              }}
              onPointerCancel={(e) => {
                const session = resizeSessionRef.current;
                if (!session || session.pointerId !== e.pointerId) return;
                e.stopPropagation();
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
                resizeSessionRef.current = null;
                setResizeOffsetPx(0);
                onResizeCancel();
              }}
              style={
                resizeOffsetPx !== 0
                  ? { transform: `translateX(${Math.max(-24, Math.min(24, resizeOffsetPx))}px)` }
                  : undefined
              }
              className="group/rz absolute -top-3.5 -right-3 -bottom-3.5 z-20 flex w-4 cursor-ew-resize touch-none items-center justify-center"
            />
          }
        >
          <span
            aria-hidden="true"
            className={cn(
              "h-8 w-1 rounded-full transition-all duration-150",
              isResizing
                ? "scale-y-125 bg-primary opacity-100"
                : selected
                  ? "bg-foreground/45 opacity-70 group-hover/rz:scale-y-125 group-hover/rz:bg-primary group-hover/rz:opacity-100"
                  : "bg-foreground/40 opacity-0 group-hover/widget:opacity-55 group-focus-within/widget:opacity-55 group-hover/rz:scale-y-125 group-hover/rz:bg-primary group-hover/rz:opacity-100",
            )}
          />
          {isResizing ? (
            <span className="pointer-events-none absolute -top-2 right-4 rounded-md border border-input bg-popover px-1.5 py-0.5 text-2xs font-medium whitespace-nowrap text-popover-foreground shadow-sm">
              {WIDGET_SIZE_SHORT[effectiveSize]}
            </span>
          ) : null}
        </SharedTooltipTrigger>
      ) : null}

      {/* Frameless widget header (omitted for bare widgets like Brief) */}
      {!bare ? (
        <header
          className={cn(
            "mb-2.5 flex h-7 items-center justify-between gap-2",
            editing && "pointer-events-none select-none",
            isDragging && "invisible",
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
          isDragging && "invisible",
        )}
      >
        {children}
      </div>
    </article>
  );
}
