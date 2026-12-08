import { selectBoardWidgets, selectBoardsForScope } from "@echo/client-runtime/state/boards";
import { selectActiveProjects } from "@echo/client-runtime/state/projects";
import { selectAllWidgets } from "@echo/client-runtime/state/widgets";
import {
  ECHO_RPC_METHODS,
  type Board,
  type BoardId,
  type BoardWidget,
  type BuiltinWidgetSlug,
  type EchoProject,
  type EchoRpcMethod,
  type EnvironmentId,
  type ThreadId,
  type WidgetRecord,
  type WidgetSize,
  type WidgetSlug,
} from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowUpRightIcon,
  EyeOffIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  PuzzleIcon,
  SearchIcon,
  SparklesIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import { useState } from "react";
import { useEcho } from "../EchoProvider";
import { WIDGET_SIZE_ORDER, WIDGET_SIZE_SHORT } from "../boards/BoardView.logic";
import {
  BUILTIN_WIDGET_META,
  BUILTIN_WIDGET_TITLES,
  BuiltinWidgetIcon,
} from "../boards/BuiltinWidgets";
import { useSidebarScopeStore } from "../stores/sidebarScopeStore";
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
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Input,
  Label,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  ScrollArea,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SettingsGroup,
  Spinner,
  Textarea,
  Toggle,
  ToggleGroup,
  toastManager,
} from "../t3";
import { WidgetImportDialog } from "./WidgetImportDialog";

export const WIDGET_PROMPT_PLACEHOLDER =
  'Describe a widget — e.g. "French FIP radio" or "Failing PRs"';

export interface StartWidgetBuildResult {
  readonly widget: WidgetRecord;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

/**
 * Starts a dedicated widget build in its own isolated builder thread via `echo.widgets.startBuild`
 * and opens the widget immediately in Widget Studio inside the Settings Overlay Dialog.
 */
export async function startWidgetBuildAndOpen({
  mutate,
  navigate,
  prompt,
  targetBoardId,
  slug,
}: {
  readonly mutate: <TResult>(
    method: EchoRpcMethod,
    payload?: Record<string, unknown>,
  ) => Promise<TResult>;
  readonly navigate: ReturnType<typeof useNavigate>;
  readonly prompt: string;
  readonly targetBoardId?: BoardId | null | undefined;
  readonly slug?: WidgetSlug | undefined;
}): Promise<StartWidgetBuildResult | null> {
  const trimmed = prompt.trim();
  if (!trimmed) return null;
  try {
    const res = await mutate<StartWidgetBuildResult>(ECHO_RPC_METHODS.widgetsStartBuild, {
      prompt: trimmed,
      ...(slug ? { slug } : {}),
      ...(targetBoardId !== undefined ? { targetBoardId } : {}),
    });
    void navigate({
      to: "/settings/widgets/$slug",
      params: { slug: res.widget.slug },
    });
    return res;
  } catch (err) {
    toastManager.add({
      title: "Could not start widget build",
      description: err instanceof Error ? err.message : String(err),
      type: "error",
    });
    return null;
  }
}

type LibraryFilter = "all" | "on_board" | "custom" | "builtin";

interface BoardOption {
  readonly board: Board;
  readonly project: EchoProject | null;
  readonly label: string;
}

function getWidgetTitle(widget: WidgetRecord): string {
  return widget.kind === "builtin"
    ? (BUILTIN_WIDGET_TITLES[widget.slug as BuiltinWidgetSlug] ?? widget.slug)
    : (widget.manifest?.title ?? widget.slug);
}

function getWidgetDescription(widget: WidgetRecord): string {
  return widget.kind === "builtin"
    ? (BUILTIN_WIDGET_META[widget.slug as BuiltinWidgetSlug]?.description ??
      "Built-in Echo panel")
    : (widget.manifest?.description ?? widget.buildPrompt ?? widget.slug);
}

function getActionableStatusBadge(
  status: WidgetRecord["status"],
): { readonly label: string; readonly variant: "warning" | "error" | "secondary" } | null {
  switch (status) {
    case "needs_approval":
      return { label: "Needs approval", variant: "warning" };
    case "invalid":
      return { label: "Error", variant: "error" };
    case "disabled":
      return { label: "Disabled", variant: "secondary" };
    case "building":
    case "ok":
      return null;
  }
}

function formatPlacementSummary(visibleCount: number): string {
  if (visibleCount === 0) return "Not on any board";
  return visibleCount === 1 ? "On 1 board" : `On ${visibleCount} boards`;
}

function isWidgetCompatibleWithBoard(widget: WidgetRecord, board: Board | null): boolean {
  if (!board || widget.kind !== "builtin") return true;
  const meta = BUILTIN_WIDGET_META[widget.slug as BuiltinWidgetSlug];
  if (!meta || meta.scopes === "both") return true;
  return board.echoProjectId === null ? meta.scopes === "home" : meta.scopes === "project";
}

function incompatibilityLabel(widget: WidgetRecord): string | null {
  if (widget.kind !== "builtin") return null;
  const meta = BUILTIN_WIDGET_META[widget.slug as BuiltinWidgetSlug];
  if (!meta || meta.scopes === "both") return null;
  return meta.scopes === "home" ? "Home board only" : "Project boards only";
}

/**
 * Single-prompt dialog that launches a dedicated widget builder thread and opens Widget Studio.
 */
function BuildWidgetDialog({
  open,
  onOpenChange,
  boardOptions,
  defaultBoardId,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly boardOptions: ReadonlyArray<BoardOption>;
  readonly defaultBoardId: BoardId | null;
}) {
  const { mutate } = useEcho();
  const navigate = useNavigate();
  const [prompt, setPrompt] = useState("");
  const [boardIdOverride, setBoardIdOverride] = useState<BoardId | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const selectedOption =
    boardOptions.find((opt) => opt.board.id === (boardIdOverride ?? defaultBoardId)) ??
    boardOptions[0] ??
    null;

  const resetForm = () => {
    setPrompt("");
    setBoardIdOverride(null);
  };

  const handleSubmit = async () => {
    const trimmed = prompt.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      const targetBoard = selectedOption?.board ?? null;
      const result = await startWidgetBuildAndOpen({
        mutate,
        navigate,
        prompt: trimmed,
        targetBoardId: targetBoard?.id ?? null,
      });
      if (result) {
        resetForm();
        onOpenChange(false);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !submitting) resetForm();
        onOpenChange(nextOpen);
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Build a widget</DialogTitle>
          <DialogDescription>
            Describe what you want and Echo will build, check, and place the widget once it is
            ready.
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label
                htmlFor="echo-build-widget-prompt"
                className="text-xs font-medium text-muted-foreground"
              >
                What should it show?
              </Label>
              <Textarea
                id="echo-build-widget-prompt"
                autoFocus
                rows={3}
                disabled={submitting}
                placeholder={WIDGET_PROMPT_PLACEHOLDER}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    if (prompt.trim() && !submitting) {
                      void handleSubmit();
                    }
                  }
                }}
              />
            </div>

            {boardOptions.length > 0 && selectedOption ? (
              <div className="space-y-1.5">
                <Label
                  htmlFor="echo-build-widget-board"
                  className="text-xs font-medium text-muted-foreground"
                >
                  Place on board when ready
                </Label>
                <Select
                  value={selectedOption.board.id}
                  disabled={submitting}
                  onValueChange={(val) => {
                    if (typeof val === "string") {
                      setBoardIdOverride(val as BoardId);
                    }
                  }}
                >
                  <SelectTrigger
                    id="echo-build-widget-board"
                    size="compact"
                    className="w-full"
                    aria-label="Target board"
                  >
                    <SelectValue>{selectedOption.label}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {boardOptions.map((opt) => (
                      <SelectItem key={opt.board.id} value={opt.board.id}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter>
          <DialogClose
            render={
              <Button variant="outline" disabled={submitting}>
                Cancel
              </Button>
            }
          />
          <Button disabled={!prompt.trim() || submitting} onClick={() => void handleSubmit()}>
            {submitting ? <Spinner size="xs" /> : <SparklesIcon className="size-3.5" />}
            <span>{submitting ? "Starting..." : "Build it"}</span>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/**
 * Widgets Library view rendered inside the Settings Overlay Dialog (`/settings/widgets`).
 * Lets users manage built-in panels and custom widgets across boards, import bundles,
 * and start dedicated custom widget builds.
 */
export function WidgetsLibraryView() {
  const { state, mutate } = useEcho();
  const navigate = useNavigate();
  const activeProjectId = useSidebarScopeStore((s) => s.activeProjectId);

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<LibraryFilter>("all");
  const [selectedBoardIdOverride, setSelectedBoardIdOverride] = useState<BoardId | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [importOpen, setImportOpen] = useState(false);
  const [buildDialogOpen, setBuildDialogOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<WidgetRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [buildPrompt, setBuildPrompt] = useState("");
  const [buildingPrompt, setBuildingPrompt] = useState(false);

  const activeProjects = selectActiveProjects(state);
  const scopedProject =
    activeProjectId && state.projects.get(activeProjectId)?.status === "active"
      ? (state.projects.get(activeProjectId) ?? null)
      : null;

  // Build ordered board options across Home + active projects
  const boardOptions: Array<BoardOption> = [];
  for (const board of selectBoardsForScope(state, null)) {
    boardOptions.push({
      board,
      project: null,
      label: `Home · ${board.title}`,
    });
  }
  for (const project of activeProjects) {
    for (const board of selectBoardsForScope(state, project.id)) {
      boardOptions.push({
        board,
        project,
        label: `${project.name} · ${board.title}`,
      });
    }
  }

  const defaultBoardOption =
    (scopedProject
      ? boardOptions.find((opt) => opt.project?.id === scopedProject.id)
      : null) ??
    boardOptions[0] ??
    null;

  const selectedBoardOption =
    (selectedBoardIdOverride
      ? boardOptions.find((opt) => opt.board.id === selectedBoardIdOverride)
      : null) ?? defaultBoardOption;
  const targetBoard = selectedBoardOption?.board ?? null;
  const targetBoardLabel = selectedBoardOption?.label ?? "Board";

  const allWidgets = selectAllWidgets(state);
  const targetPlacements = targetBoard ? selectBoardWidgets(state, targetBoard.id, true) : [];
  const placementByWidgetId = new Map<string, BoardWidget>();
  for (const bw of targetPlacements) {
    const widget = state.widgets.get(bw.widgetId);
    if (widget?.status === "building") continue;
    if (!placementByWidgetId.has(bw.widgetId)) {
      placementByWidgetId.set(bw.widgetId, bw);
    }
  }

  // Visible placement counts across ALL boards per widgetId
  const visibleBoardCountByWidgetId = new Map<string, number>();
  for (const bw of state.boardWidgets.values()) {
    if (bw.hidden) continue;
    if (!state.boards.has(bw.boardId)) continue;
    if (state.widgets.get(bw.widgetId)?.status === "building") continue;
    visibleBoardCountByWidgetId.set(
      bw.widgetId,
      (visibleBoardCountByWidgetId.get(bw.widgetId) ?? 0) + 1,
    );
  }

  const query = search.trim().toLowerCase();
  const matchesQuery = (widget: WidgetRecord): boolean => {
    if (!query) return true;
    return (
      getWidgetTitle(widget).toLowerCase().includes(query) ||
      widget.slug.toLowerCase().includes(query) ||
      getWidgetDescription(widget).toLowerCase().includes(query)
    );
  };

  const matchesKindFilter = (widget: WidgetRecord): boolean => {
    if (filter === "custom") return widget.kind === "custom";
    if (filter === "builtin") return widget.kind === "builtin";
    return true;
  };

  // Group 1: On <Board> (visible placements in board order)
  const onBoardRows = targetPlacements
    .filter((bw) => !bw.hidden)
    .flatMap((bw) => {
      const widget = state.widgets.get(bw.widgetId);
      if (
        !widget ||
        widget.status === "building" ||
        !matchesQuery(widget) ||
        !matchesKindFilter(widget)
      ) {
        return [];
      }
      return [{ widget, placement: bw }];
    });

  // Group 2: Hidden on <Board>
  const hiddenOnBoardRows = targetPlacements
    .filter((bw) => bw.hidden)
    .flatMap((bw) => {
      const widget = state.widgets.get(bw.widgetId);
      if (
        !widget ||
        widget.status === "building" ||
        !matchesQuery(widget) ||
        !matchesKindFilter(widget)
      ) {
        return [];
      }
      return [{ widget, placement: bw }];
    });

  // Group 3: Custom widgets not currently placed on target board (including building widgets)
  const unplacedCustomWidgets =
    filter === "on_board" || filter === "builtin"
      ? []
      : allWidgets.filter(
          (w) =>
            w.kind === "custom" &&
            !placementByWidgetId.has(w.id) &&
            matchesQuery(w),
        );

  // Group 4: Built into Echo (not currently placed on target board)
  const unplacedBuiltinWidgets =
    filter === "on_board" || filter === "custom"
      ? []
      : allWidgets
          .filter(
            (w) =>
              w.kind === "builtin" &&
              !placementByWidgetId.has(w.id) &&
              matchesQuery(w),
          )
          .sort((a, b) => {
            const aCompat = isWidgetCompatibleWithBoard(a, targetBoard) ? 0 : 1;
            const bCompat = isWidgetCompatibleWithBoard(b, targetBoard) ? 0 : 1;
            if (aCompat !== bCompat) return aCompat - bCompat;
            return getWidgetTitle(a).localeCompare(getWidgetTitle(b));
          });

  const handlePlace = async (widget: WidgetRecord) => {
    if (!targetBoard || widget.status === "building") return;
    const key = `place:${widget.id}`;
    setBusyKey(key);
    try {
      const defaultSize: WidgetSize =
        widget.kind === "builtin"
          ? (BUILTIN_WIDGET_META[widget.slug as BuiltinWidgetSlug]?.defaultSize ?? "l")
          : (widget.manifest?.defaultSize ?? "l");
      await mutate(ECHO_RPC_METHODS.boardsPlaceWidget, {
        boardId: targetBoard.id,
        widgetId: widget.id,
        size: defaultSize,
      });
      toastManager.add({
        title: `Added "${getWidgetTitle(widget)}" to ${targetBoardLabel}`,
        type: "success",
      });
    } catch (err) {
      toastManager.add({
        title: "Could not add widget",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleRestore = async (bw: BoardWidget, widget: WidgetRecord) => {
    if (widget.status === "building") return;
    const key = `restore:${bw.id}`;
    setBusyKey(key);
    try {
      await mutate(ECHO_RPC_METHODS.boardsUpdateWidget, {
        boardWidgetId: bw.id,
        hidden: false,
      });
      toastManager.add({
        title: `Restored "${getWidgetTitle(widget)}" on ${targetBoardLabel}`,
        type: "success",
      });
    } catch (err) {
      toastManager.add({
        title: "Could not restore widget",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleHide = async (bw: BoardWidget, widget: WidgetRecord) => {
    const key = `hide:${bw.id}`;
    setBusyKey(key);
    try {
      await mutate(ECHO_RPC_METHODS.boardsUpdateWidget, {
        boardWidgetId: bw.id,
        hidden: true,
      });
      toastManager.add({
        title: `Hidden "${getWidgetTitle(widget)}" on ${targetBoardLabel}`,
        type: "success",
      });
    } catch (err) {
      toastManager.add({
        title: "Could not hide widget",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleRemove = async (bw: BoardWidget, widget: WidgetRecord) => {
    const key = `remove:${bw.id}`;
    setBusyKey(key);
    try {
      await mutate(ECHO_RPC_METHODS.boardsRemoveWidget, {
        boardWidgetId: bw.id,
      });
      toastManager.add({
        title: `Removed "${getWidgetTitle(widget)}" from ${targetBoardLabel}`,
        type: "success",
      });
    } catch (err) {
      toastManager.add({
        title: "Could not remove widget",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleResize = async (bw: BoardWidget, size: WidgetSize) => {
    if (bw.size === size) return;
    const key = `size:${bw.id}`;
    setBusyKey(key);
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
      setBusyKey(null);
    }
  };

  const handleConfirmDeleteWidget = async () => {
    const target = deleteTarget;
    if (!target || deleting) return;
    setDeleting(true);
    try {
      await mutate(ECHO_RPC_METHODS.widgetsDelete, { slug: target.slug });
      setDeleteTarget(null);
      toastManager.add({
        title: `Deleted "${getWidgetTitle(target)}"`,
        type: "success",
      });
    } catch (err) {
      toastManager.add({
        title: "Could not delete widget",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setDeleting(false);
    }
  };

  const handleBuildWithEchoSubmit = async () => {
    const trimmed = buildPrompt.trim();
    if (!trimmed || buildingPrompt) return;
    setBuildingPrompt(true);
    try {
      const result = await startWidgetBuildAndOpen({
        mutate,
        navigate,
        prompt: trimmed,
        targetBoardId: targetBoard?.id ?? null,
      });
      if (result) {
        setBuildPrompt("");
      }
    } finally {
      setBuildingPrompt(false);
    }
  };

  const renderWidgetRow = (widget: WidgetRecord, placement: BoardWidget | null) => {
    const isCustom = widget.kind === "custom";
    const isBuilding = isCustom && widget.status === "building";
    const title = getWidgetTitle(widget);
    const description = getWidgetDescription(widget);
    const visibleCount = visibleBoardCountByWidgetId.get(widget.id) ?? 0;
    const statusBadge = isCustom ? getActionableStatusBadge(widget.status) : null;
    const isVisibleOnTarget = Boolean(placement && !placement.hidden);
    const isHiddenOnTarget = Boolean(placement && placement.hidden);
    const compatible = isWidgetCompatibleWithBoard(widget, targetBoard);
    const rowBusy =
      busyKey !== null &&
      (busyKey.endsWith(`:${widget.id}`) ||
        (placement !== null && busyKey.endsWith(`:${placement.id}`)));

    return (
      <div
        key={placement ? placement.id : widget.id}
        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
      >
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground">
            {isCustom ? (
              <PuzzleIcon className="size-3.5" />
            ) : (
              <BuiltinWidgetIcon slug={widget.slug as BuiltinWidgetSlug} />
            )}
          </div>
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="cursor-pointer truncate text-sm font-medium text-foreground underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                onClick={() =>
                  void navigate({
                    to: "/settings/widgets/$slug",
                    params: { slug: widget.slug },
                  })
                }
              >
                {title}
              </button>
              {isBuilding ? (
                <Badge variant="info" size="sm">
                  <Spinner size="xs" />
                  <span>Building...</span>
                </Badge>
              ) : statusBadge ? (
                <Badge variant={statusBadge.variant} size="sm">
                  {statusBadge.label}
                </Badge>
              ) : null}
            </div>
            <p className="truncate text-xs text-muted-foreground">{description}</p>
            <p className="text-2xs text-muted-foreground tabular-nums">
              {isBuilding ? "Building in Widget Studio" : formatPlacementSummary(visibleCount)}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {isVisibleOnTarget && placement ? (
            <Select
              value={placement.size}
              disabled={rowBusy}
              onValueChange={(val) => {
                if (val === "s" || val === "l" || val === "xl") {
                  void handleResize(placement, val);
                }
              }}
            >
              <SelectTrigger size="compact" className="w-24" aria-label={`Size for ${title}`}>
                <SelectValue>{WIDGET_SIZE_SHORT[placement.size]}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {WIDGET_SIZE_ORDER.map((sz) => (
                  <SelectItem key={sz} value={sz}>
                    {WIDGET_SIZE_SHORT[sz]}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}

          {isCustom ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                void navigate({
                  to: "/settings/widgets/$slug",
                  params: { slug: widget.slug },
                })
              }
            >
              {isBuilding ? (
                <>
                  <span>Open Studio</span>
                  <ArrowUpRightIcon className="size-3" />
                </>
              ) : (
                <>
                  <PencilIcon className="size-3" />
                  <span>Edit</span>
                </>
              )}
            </Button>
          ) : null}

          {isBuilding ? null : isVisibleOnTarget && placement ? (
            isCustom ? (
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={rowBusy}
                onClick={() => void handleRemove(placement, widget)}
              >
                <Trash2Icon className="size-3" />
                <span>Remove</span>
              </Button>
            ) : (
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={rowBusy}
                onClick={() => void handleHide(placement, widget)}
              >
                <EyeOffIcon className="size-3" />
                <span>Hide</span>
              </Button>
            )
          ) : isHiddenOnTarget && placement ? (
            <Button
              size="xs"
              variant="outline"
              disabled={rowBusy}
              onClick={() => void handleRestore(placement, widget)}
            >
              <PlusIcon className="size-3" />
              <span>Restore</span>
            </Button>
          ) : compatible && targetBoard ? (
            <Button
              size="xs"
              variant="outline"
              disabled={rowBusy}
              onClick={() => void handlePlace(widget)}
            >
              <PlusIcon className="size-3" />
              <span>Add</span>
            </Button>
          ) : (
            <span className="px-2 text-2xs text-muted-foreground">
              {incompatibilityLabel(widget) ?? "Unavailable"}
            </span>
          )}

          {isCustom ? (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={`More actions for ${title}`}
                  />
                }
              >
                <MoreHorizontalIcon className="size-3.5" />
              </MenuTrigger>
              <MenuPopup align="end" sideOffset={4}>
                <MenuItem variant="destructive" onClick={() => setDeleteTarget(widget)}>
                  <Trash2Icon className="size-3.5" />
                  <span>Delete widget</span>
                </MenuItem>
              </MenuPopup>
            </Menu>
          ) : null}
        </div>
      </div>
    );
  };

  const hasAnyResults =
    onBoardRows.length > 0 ||
    hiddenOnBoardRows.length > 0 ||
    unplacedCustomWidgets.length > 0 ||
    unplacedBuiltinWidgets.length > 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background text-foreground">
      <ScrollArea
        scrollFade
        focusRing={false}
        viewportTabIndex={-1}
        className="topbar-scroll-fade min-h-0 flex-1"
      >
        <div className="mx-auto w-full max-w-[920px] space-y-6 px-6 py-6 pb-16 sm:px-8">
          {/* Header row */}
          <header className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <h1 className="text-xl font-semibold tracking-[-0.02em] text-foreground">Widgets</h1>
              <p className="max-w-[56ch] text-sm leading-relaxed text-muted-foreground">
                Built-in panels and custom widgets across your boards.
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button variant="outline" size="sm" onClick={() => setImportOpen(true)}>
                <UploadIcon className="size-3.5" />
                <span>Import</span>
              </Button>
              <Button size="sm" onClick={() => setBuildDialogOpen(true)}>
                <PlusIcon className="size-3.5" />
                <span>Build widget</span>
              </Button>
            </div>
          </header>

          {/* Filter & board selector toolbar */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative min-w-[200px] flex-1">
              <SearchIcon
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                size="compact"
                placeholder="Search widgets..."
                aria-label="Search widgets"
                className="w-full [&_input]:pl-8"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>

            <ToggleGroup
              variant="segmented"
              value={[filter]}
              onValueChange={(vals) => {
                const next = vals[0] as LibraryFilter | undefined;
                if (next) setFilter(next);
              }}
            >
              <Toggle value="all" className="px-2.5 text-xs">
                All
              </Toggle>
              <Toggle value="on_board" className="px-2.5 text-xs">
                On board
              </Toggle>
              <Toggle value="custom" className="px-2.5 text-xs">
                Custom
              </Toggle>
              <Toggle value="builtin" className="px-2.5 text-xs">
                Built-in
              </Toggle>
            </ToggleGroup>

            {boardOptions.length > 0 && selectedBoardOption ? (
              <Select
                value={selectedBoardOption.board.id}
                onValueChange={(val) => {
                  if (typeof val === "string") {
                    setSelectedBoardIdOverride(val as BoardId);
                  }
                }}
              >
                <SelectTrigger
                  size="compact"
                  className="w-auto min-w-44 shrink-0"
                  aria-label="Target board"
                >
                  <SelectValue>
                    <span className="text-muted-foreground">For: </span>
                    <span>{selectedBoardOption.label}</span>
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {boardOptions.map((opt) => (
                    <SelectItem key={opt.board.id} value={opt.board.id}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : null}
          </div>

          {/* Grouped sections */}
          {!hasAnyResults ? (
            <SettingsGroup>
              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-5 text-xs text-muted-foreground">
                <span>
                  {query
                    ? `No widgets match "${search.trim()}".`
                    : filter === "custom"
                      ? "No custom widgets yet. Describe one for Echo to build or import a bundle."
                      : filter === "on_board"
                        ? `No widgets are placed on ${targetBoardLabel} yet.`
                        : "No widgets available."}
                </span>
                {filter === "custom" && !query ? (
                  <div className="flex items-center gap-2">
                    <Button size="xs" variant="outline" onClick={() => setImportOpen(true)}>
                      <UploadIcon className="size-3" />
                      <span>Import</span>
                    </Button>
                    <Button size="xs" onClick={() => setBuildDialogOpen(true)}>
                      <SparklesIcon className="size-3" />
                      <span>Build widget</span>
                    </Button>
                  </div>
                ) : null}
              </div>
            </SettingsGroup>
          ) : (
            <div className="space-y-6">
              {onBoardRows.length > 0 ? (
                <section>
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <h2 className="text-xs font-medium text-muted-foreground">
                      On {targetBoardLabel}
                    </h2>
                    <span className="text-2xs text-muted-foreground tabular-nums">
                      {onBoardRows.length}
                    </span>
                  </div>
                  <SettingsGroup>
                    {onBoardRows.map(({ widget, placement }) => renderWidgetRow(widget, placement))}
                  </SettingsGroup>
                </section>
              ) : null}

              {hiddenOnBoardRows.length > 0 ? (
                <section>
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <h2 className="text-xs font-medium text-muted-foreground">
                      Hidden on {targetBoardLabel}
                    </h2>
                    <span className="text-2xs text-muted-foreground tabular-nums">
                      {hiddenOnBoardRows.length}
                    </span>
                  </div>
                  <SettingsGroup>
                    {hiddenOnBoardRows.map(({ widget, placement }) =>
                      renderWidgetRow(widget, placement),
                    )}
                  </SettingsGroup>
                </section>
              ) : null}

              {unplacedCustomWidgets.length > 0 ? (
                <section>
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <h2 className="text-xs font-medium text-muted-foreground">Custom widgets</h2>
                    <span className="text-2xs text-muted-foreground tabular-nums">
                      {unplacedCustomWidgets.length}
                    </span>
                  </div>
                  <SettingsGroup>
                    {unplacedCustomWidgets.map((widget) => renderWidgetRow(widget, null))}
                  </SettingsGroup>
                </section>
              ) : null}

              {unplacedBuiltinWidgets.length > 0 ? (
                <section>
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <h2 className="text-xs font-medium text-muted-foreground">Built into Echo</h2>
                    <span className="text-2xs text-muted-foreground tabular-nums">
                      {unplacedBuiltinWidgets.length}
                    </span>
                  </div>
                  <SettingsGroup>
                    {unplacedBuiltinWidgets.map((widget) => renderWidgetRow(widget, null))}
                  </SettingsGroup>
                </section>
              ) : null}
            </div>
          )}

          {/* Bottom "A new one" SettingsGroup */}
          <section>
            <h2 className="mb-2 text-xs font-medium text-muted-foreground">A new one</h2>
            <SettingsGroup>
              <form
                className="flex flex-wrap items-center gap-2.5 px-4 py-3.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleBuildWithEchoSubmit();
                }}
              >
                <div className="relative min-w-[220px] flex-1">
                  <SparklesIcon
                    aria-hidden="true"
                    className="pointer-events-none absolute top-1/2 left-3 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    size="compact"
                    className="w-full [&_input]:pl-8"
                    placeholder={WIDGET_PROMPT_PLACEHOLDER}
                    aria-label="Describe a widget"
                    disabled={buildingPrompt}
                    value={buildPrompt}
                    onChange={(e) => setBuildPrompt(e.target.value)}
                  />
                </div>
                <Button type="submit" size="sm" disabled={!buildPrompt.trim() || buildingPrompt}>
                  {buildingPrompt ? (
                    <Spinner size="xs" />
                  ) : (
                    <SparklesIcon className="size-3.5" />
                  )}
                  <span>{buildingPrompt ? "Starting..." : "Build it"}</span>
                </Button>
              </form>
            </SettingsGroup>
          </section>
        </div>
      </ScrollArea>

      <BuildWidgetDialog
        open={buildDialogOpen}
        onOpenChange={setBuildDialogOpen}
        boardOptions={boardOptions}
        defaultBoardId={targetBoard?.id ?? null}
      />

      <WidgetImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        onImported={(widget) =>
          void navigate({ to: "/settings/widgets/$slug", params: { slug: widget.slug } })
        }
      />

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTarget(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete widget &ldquo;{deleteTarget ? getWidgetTitle(deleteTarget) : ""}&rdquo;?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This permanently removes the custom widget, its local files, and any placements on
              your boards.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              render={
                <Button variant="outline" disabled={deleting}>
                  Cancel
                </Button>
              }
            />
            <Button
              variant="destructive"
              disabled={deleting}
              onClick={() => void handleConfirmDeleteWidget()}
            >
              {deleting ? <Spinner size="xs" /> : <Trash2Icon className="size-3.5" />}
              <span>{deleting ? "Deleting..." : "Delete widget"}</span>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
