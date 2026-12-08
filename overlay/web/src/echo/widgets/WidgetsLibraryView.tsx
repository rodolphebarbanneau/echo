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
  type WidgetRecord,
  type WidgetSize,
  type WidgetSlug,
} from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowUpIcon,
  EyeOffIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  PuzzleIcon,
  SearchIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import { useState } from "react";
import { useEcho } from "../EchoProvider";
import {
  WIDGET_SIZE_ORDER,
  WIDGET_SIZE_SHORT,
  slugifyWidgetTitle,
} from "../boards/BoardView.logic";
import {
  BUILTIN_WIDGET_META,
  BUILTIN_WIDGET_TITLES,
  BuiltinWidgetIcon,
} from "../boards/BuiltinWidgets";
import { ProjectMonogram } from "../components/EchoBrand";
import { EchoPageHeader } from "../components/EchoPageHeader";
import { useOrchestratorPanelStore } from "../stores/orchestratorPanelStore";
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
  Checkbox,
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
  SidebarInset,
  Spinner,
  Toggle,
  ToggleGroup,
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
  cn,
  toastManager,
} from "../t3";
import { WidgetImportDialog } from "./WidgetImportDialog";
import { isValidWidgetSlug } from "./widgetCapabilities";

export type WidgetTemplateId = "status" | "prs" | "actions" | "blank";

export const WIDGET_TEMPLATES: ReadonlyArray<{
  readonly id: WidgetTemplateId;
  readonly name: string;
  readonly description: string;
  readonly defaultSize: WidgetSize;
}> = [
  {
    id: "status",
    name: "Live Status",
    description: "KPI stat, key-value metrics, and quick refresh reading Echo state.",
    defaultSize: "s",
  },
  {
    id: "prs",
    name: "Pull Request Tracker",
    description: "Tracked pull requests with status badges and direct links.",
    defaultSize: "l",
  },
  {
    id: "actions",
    name: "Action Queue",
    description: "Open Actions waiting for review with 1-click navigation.",
    defaultSize: "l",
  },
  {
    id: "blank",
    name: "Blank SDK",
    description: "Minimal defineWidget({ read, render }) starter to build from scratch.",
    defaultSize: "l",
  },
];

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
    : (widget.manifest?.description ?? widget.slug);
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
 * Shared dialog for scaffolding a custom TypeScript SDK widget with 4 starter templates
 * and inline slug collision validation.
 */
export function CreateCustomWidgetDialog({
  open,
  onOpenChange,
  targetBoard = null,
  onCreated,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly targetBoard?: Board | null | undefined;
  readonly onCreated?: ((widget: WidgetRecord) => void) | undefined;
}) {
  const { state, mutate } = useEcho();
  const navigate = useNavigate();

  const [title, setTitle] = useState("");
  const [slugInput, setSlugInput] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [description, setDescription] = useState("");
  const [template, setTemplate] = useState<WidgetTemplateId>("status");
  const [defaultSize, setDefaultSize] = useState<WidgetSize>("s");
  const [placeOnBoard, setPlaceOnBoard] = useState(true);
  const [creating, setCreating] = useState(false);

  const resetForm = () => {
    setTitle("");
    setSlugInput("");
    setSlugTouched(false);
    setDescription("");
    setTemplate("status");
    setDefaultSize("s");
    setPlaceOnBoard(true);
  };

  const resolvedSlug = (slugTouched ? slugInput : title.trim() ? slugifyWidgetTitle(title) : "")
    .trim()
    .toLowerCase();
  const slugValid = resolvedSlug.length > 0 && isValidWidgetSlug(resolvedSlug);
  const existingSlugs = new Set([...state.widgets.values()].map((w) => w.slug.toLowerCase()));
  const slugCollides = resolvedSlug.length > 0 && existingSlugs.has(resolvedSlug);

  const canSubmit = Boolean(title.trim()) && slugValid && !slugCollides && !creating;

  const handleSubmit = async () => {
    const trimmedTitle = title.trim();
    if (!trimmedTitle || !slugValid || slugCollides || creating) return;
    setCreating(true);
    try {
      const created = await mutate<WidgetRecord>(ECHO_RPC_METHODS.widgetsCreate, {
        slug: resolvedSlug as WidgetSlug,
        title: trimmedTitle,
        ...(description.trim() ? { description: description.trim() } : {}),
        template,
        defaultSize,
      });

      if (placeOnBoard && targetBoard) {
        try {
          await mutate(ECHO_RPC_METHODS.boardsPlaceWidget, {
            boardId: targetBoard.id,
            widgetId: created.id,
            size: defaultSize,
          });
        } catch (placeErr) {
          toastManager.add({
            title: "Widget created, but could not place on board",
            description: placeErr instanceof Error ? placeErr.message : String(placeErr),
            type: "error",
          });
        }
      }

      toastManager.add({
        title: `Created "${created.manifest?.title ?? created.slug}"`,
        type: "success",
      });
      resetForm();
      onOpenChange(false);
      if (onCreated) {
        onCreated(created);
      } else {
        void navigate({
          to: "/echo/widgets/$slug",
          params: { slug: created.slug },
        });
      }
    } catch (err) {
      toastManager.add({
        title: "Could not create widget",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setCreating(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) resetForm();
        onOpenChange(nextOpen);
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Create custom widget</DialogTitle>
          <DialogDescription>
            Start from a sandboxed TypeScript SDK template and customize it in Widget Studio.
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label
                htmlFor="echo-create-widget-title"
                className="text-xs font-medium text-muted-foreground"
              >
                Title
              </Label>
              <Input
                id="echo-create-widget-title"
                autoFocus
                size="compact"
                placeholder="e.g. Release Readiness"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label
                htmlFor="echo-create-widget-slug"
                className="text-xs font-medium text-muted-foreground"
              >
                Slug
              </Label>
              <Input
                id="echo-create-widget-slug"
                size="compact"
                font="mono"
                placeholder="release-readiness"
                value={slugTouched ? slugInput : title.trim() ? slugifyWidgetTitle(title) : ""}
                aria-invalid={((slugTouched && !slugValid) || slugCollides) || undefined}
                onChange={(e) => {
                  setSlugTouched(true);
                  setSlugInput(e.target.value);
                }}
              />
            </div>
          </div>

          {slugCollides ? (
            <p className="text-2xs text-destructive-foreground">
              A widget with slug <code className="font-mono">{resolvedSlug}</code> already exists.
              Choose a different slug.
            </p>
          ) : slugTouched && !slugValid ? (
            <p className="text-2xs text-destructive-foreground">
              Use lowercase letters, numbers, and hyphens only (for example,{" "}
              <code className="font-mono">release-readiness</code>).
            </p>
          ) : null}

          <div className="space-y-1.5">
            <Label
              htmlFor="echo-create-widget-desc"
              className="text-xs font-medium text-muted-foreground"
            >
              Description (optional)
            </Label>
            <Input
              id="echo-create-widget-desc"
              size="compact"
              placeholder="What this widget tracks at a glance"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div className="space-y-2">
            <span className="text-xs font-medium text-muted-foreground">Starter template</span>
            <div className="grid gap-2 sm:grid-cols-2">
              {WIDGET_TEMPLATES.map((tpl) => {
                const selected = template === tpl.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => {
                      setTemplate(tpl.id);
                      setDefaultSize(tpl.defaultSize);
                    }}
                    className={cn(
                      "flex cursor-pointer flex-col gap-1 rounded-xl border p-3 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                      selected
                        ? "border-primary bg-primary/6"
                        : "border-border bg-card hover:border-foreground/25 hover:bg-accent",
                    )}
                  >
                    <span className="text-sm font-medium text-foreground">{tpl.name}</span>
                    <span className="text-xs leading-snug text-muted-foreground">
                      {tpl.description}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-muted-foreground">Default size</span>
              <ToggleGroup
                variant="segmented"
                value={[defaultSize]}
                onValueChange={(vals) => {
                  const next = vals[0] as WidgetSize | undefined;
                  if (next) setDefaultSize(next);
                }}
              >
                {WIDGET_SIZE_ORDER.map((sz) => (
                  <Toggle key={sz} value={sz} className="px-2.5 text-xs">
                    {WIDGET_SIZE_SHORT[sz]}
                  </Toggle>
                ))}
              </ToggleGroup>
            </div>

            {targetBoard ? (
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                <Checkbox
                  checked={placeOnBoard}
                  onCheckedChange={(checked) => setPlaceOnBoard(Boolean(checked))}
                />
                <span>Add to &ldquo;{targetBoard.title}&rdquo;</span>
              </label>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter>
          <DialogClose render={<Button variant="outline">Cancel</Button>} />
          <Button disabled={!canSubmit} onClick={() => void handleSubmit()}>
            {creating ? <Spinner size="xs" /> : <PlusIcon className="size-3.5" />}
            <span>{creating ? "Creating..." : "Create & open Studio"}</span>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/**
 * Full Widgets Library route (`/echo/widgets`).
 * Lets users manage built-in panels and custom widgets across all boards,
 * create or import widgets, and ask Echo to build a new custom widget.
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
  const [createOpen, setCreateOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<WidgetRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [buildPrompt, setBuildPrompt] = useState("");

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
    if (!placementByWidgetId.has(bw.widgetId)) {
      placementByWidgetId.set(bw.widgetId, bw);
    }
  }

  // Visible placement counts across ALL boards per widgetId
  const visibleBoardCountByWidgetId = new Map<string, number>();
  for (const bw of state.boardWidgets.values()) {
    if (bw.hidden) continue;
    if (!state.boards.has(bw.boardId)) continue;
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
      if (!widget || !matchesQuery(widget) || !matchesKindFilter(widget)) return [];
      return [{ widget, placement: bw }];
    });

  // Group 2: Hidden on <Board>
  const hiddenOnBoardRows = targetPlacements
    .filter((bw) => bw.hidden)
    .flatMap((bw) => {
      const widget = state.widgets.get(bw.widgetId);
      if (!widget || !matchesQuery(widget) || !matchesKindFilter(widget)) return [];
      return [{ widget, placement: bw }];
    });

  // Group 3: Custom widgets not currently placed on target board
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
    if (!targetBoard) return;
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

  const handleBuildWithEchoSubmit = () => {
    const trimmed = buildPrompt.trim();
    if (!trimmed) return;
    useOrchestratorPanelStore
      .getState()
      .prefillPrompt(`Build a custom Echo widget: ${trimmed}`);
    setBuildPrompt("");
  };

  const renderWidgetRow = (widget: WidgetRecord, placement: BoardWidget | null) => {
    const isCustom = widget.kind === "custom";
    const title = getWidgetTitle(widget);
    const description = getWidgetDescription(widget);
    const visibleCount = visibleBoardCountByWidgetId.get(widget.id) ?? 0;
    const statusBadge = isCustom ? getActionableStatusBadge(widget.status) : null;
    const isVisibleOnTarget = Boolean(placement && !placement.hidden);
    const isHiddenOnTarget = Boolean(placement && placement.hidden);
    const compatible = isWidgetCompatibleWithBoard(widget, targetBoard);
    const rowBusy =
      busyKey !== null &&
      (busyKey.endsWith(`:${widget.id}`) || (placement !== null && busyKey.endsWith(`:${placement.id}`)));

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
              {isCustom ? (
                <button
                  type="button"
                  className="cursor-pointer truncate text-sm font-medium text-foreground underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  onClick={() =>
                    void navigate({
                      to: "/echo/widgets/$slug",
                      params: { slug: widget.slug },
                    })
                  }
                >
                  {title}
                </button>
              ) : (
                <span className="truncate text-sm font-medium text-foreground">{title}</span>
              )}
              {statusBadge ? (
                <Badge variant={statusBadge.variant} size="sm">
                  {statusBadge.label}
                </Badge>
              ) : null}
            </div>
            <p className="truncate text-xs text-muted-foreground">{description}</p>
            <p className="text-2xs text-muted-foreground tabular-nums">
              {formatPlacementSummary(visibleCount)}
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
              <SelectTrigger
                size="compact"
                className="w-24"
                aria-label={`Size for ${title}`}
              >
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
                  to: "/echo/widgets/$slug",
                  params: { slug: widget.slug },
                })
              }
            >
              <PencilIcon className="size-3" />
              <span>Edit</span>
            </Button>
          ) : null}

          {isVisibleOnTarget && placement ? (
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
    <SidebarInset className="flex h-dvh min-h-0 flex-col overflow-hidden bg-background [background-image:none]">
      <EchoPageHeader
        left={
          <WorkspaceBreadcrumb ariaLabel="Widgets library breadcrumb">
            <WorkspaceBreadcrumbItem>
              <button
                type="button"
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-1 py-0.5 text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                onClick={() => {
                  if (scopedProject) {
                    void navigate({
                      to: "/echo/projects/$projectId/board",
                      params: { projectId: scopedProject.id },
                    });
                  } else {
                    void navigate({ to: "/echo/board" });
                  }
                }}
              >
                {scopedProject ? (
                  <ProjectMonogram
                    name={scopedProject.name}
                    color={scopedProject.color}
                    size="sm"
                  />
                ) : null}
                <WorkspaceBreadcrumbText>
                  {scopedProject ? scopedProject.name : "Home"}
                </WorkspaceBreadcrumbText>
              </button>
            </WorkspaceBreadcrumbItem>
            <WorkspaceBreadcrumbSeparator />
            <WorkspaceBreadcrumbItem current>
              <WorkspaceBreadcrumbText>Widgets</WorkspaceBreadcrumbText>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
        }
        right={
          <div className="flex items-center gap-1.5">
            <Button variant="outline" size="sm" onClick={() => setImportOpen(true)}>
              <UploadIcon className="size-3.5" />
              <span>Import</span>
            </Button>
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <PlusIcon className="size-3.5" />
              <span>Create widget</span>
            </Button>
          </div>
        }
      />

      <ScrollArea
        scrollFade
        focusRing={false}
        viewportTabIndex={-1}
        className="topbar-scroll-fade min-h-0 flex-1"
      >
        <div className="mx-auto max-w-[960px] space-y-7 px-6 pt-8 pb-20 sm:px-10">
          {/* Header */}
          <header className="space-y-1.5">
            <h1 className="text-2xl font-semibold tracking-[-0.022em] text-foreground">Widgets</h1>
            <p className="max-w-[60ch] text-sm leading-relaxed text-muted-foreground">
              Built-in panels and custom widgets across your boards.
            </p>
          </header>

          {/* Single clean toolbar */}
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
                      ? "No custom widgets yet. Create one from a template or import a bundle."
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
                    <Button size="xs" onClick={() => setCreateOpen(true)}>
                      <PlusIcon className="size-3" />
                      <span>Create widget</span>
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

          {/* Bottom "Build a widget with Echo" SettingsGroup */}
          <section>
            <h2 className="mb-2 text-xs font-medium text-muted-foreground">
              Build a widget with Echo
            </h2>
            <SettingsGroup>
              <form
                className="flex flex-wrap items-center gap-2.5 px-4 py-3.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  handleBuildWithEchoSubmit();
                }}
              >
                <div className="relative min-w-[220px] flex-1">
                  <MessageSquareIcon
                    aria-hidden="true"
                    className="pointer-events-none absolute top-1/2 left-3 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    size="compact"
                    className="w-full [&_input]:pl-8"
                    placeholder="Describe a custom widget to build (e.g. Deploy status from GitHub)..."
                    aria-label="Describe a custom widget to build"
                    value={buildPrompt}
                    onChange={(e) => setBuildPrompt(e.target.value)}
                  />
                </div>
                <Button type="submit" size="sm" disabled={!buildPrompt.trim()}>
                  <ArrowUpIcon className="size-3.5" />
                  <span>Ask Echo</span>
                </Button>
              </form>
            </SettingsGroup>
          </section>
        </div>
      </ScrollArea>

      <CreateCustomWidgetDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        targetBoard={targetBoard}
      />

      <WidgetImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        onImported={(widget) =>
          void navigate({ to: "/echo/widgets/$slug", params: { slug: widget.slug } })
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
            <AlertDialogClose render={<Button variant="outline" disabled={deleting}>Cancel</Button>} />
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
    </SidebarInset>
  );
}
