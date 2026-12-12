import { selectBoardWidgets, selectBoardsForScope } from "@echo/client-runtime/state/boards";
import { selectActiveSpaces } from "@echo/client-runtime/state/spaces";
import { selectAllWidgets } from "@echo/client-runtime/state/widgets";
import {
  ECHO_RPC_METHODS,
  type Board,
  type BoardId,
  type BoardWidget,
  type BuiltinWidgetSlug,
  type EchoRpcMethod,
  type EnvironmentId,
  type ThreadId,
  type WidgetAppearance,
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
  SearchIcon,
  SparklesIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import { useState } from "react";
import { useEcho } from "../EchoProvider";
import { BoardTarget, boardTargetLabel, type BoardOption } from "./BoardTarget";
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
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  InlineButton,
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
  SettingsSection,
  Spinner,
  Textarea,
  Toggle,
  ToggleGroup,
  WorkspacePageContainer,
  toastManager,
} from "../t3";
import {
  WidgetAppearanceFields,
  WidgetIcon,
  normalizeWidgetAppearance,
  widgetDescription,
  widgetTitle,
} from "./WidgetAppearance";
import { WidgetImportDialog } from "./WidgetImportDialog";

const WIDGET_PROMPT_PLACEHOLDER =
  'Describe a widget (e.g. "French FIP radio" or "Failing PRs")';

interface StartWidgetBuildResult {
  readonly widget: WidgetRecord;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

/**
 * Starts a dedicated widget build in its own isolated builder thread via `echo.widgets.startBuild`
 * and opens the widget immediately in Widget Studio inside the Settings Overlay Dialog.
 */
async function startWidgetBuildAndOpen({
  mutate,
  navigate,
  prompt,
  appearance,
  targetBoardId,
  slug,
}: {
  readonly mutate: <TResult>(
    method: EchoRpcMethod,
    payload?: Record<string, unknown>,
  ) => Promise<TResult>;
  readonly navigate: ReturnType<typeof useNavigate>;
  readonly prompt: string;
  readonly appearance: WidgetAppearance | null;
  readonly targetBoardId?: BoardId | null | undefined;
  readonly slug?: WidgetSlug | undefined;
}): Promise<StartWidgetBuildResult | null> {
  const trimmed = prompt.trim();
  if (!trimmed) return null;
  try {
    const overrides = normalizeWidgetAppearance(appearance);
    const res = await mutate<StartWidgetBuildResult>(ECHO_RPC_METHODS.widgetsStartBuild, {
      prompt: trimmed,
      ...(overrides ? { appearance: overrides } : {}),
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

function getWidgetTitle(widget: WidgetRecord): string {
  return widget.kind === "builtin"
    ? (BUILTIN_WIDGET_TITLES[widget.slug as BuiltinWidgetSlug] ?? widget.slug)
    : widgetTitle(widget);
}

function getWidgetDescription(widget: WidgetRecord): string {
  return widget.kind === "builtin"
    ? (BUILTIN_WIDGET_META[widget.slug as BuiltinWidgetSlug]?.description ??
      "Built-in Echo panel")
    : widgetDescription(widget);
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
  return board.spaceId === null ? meta.scopes === "root" : meta.scopes === "space";
}

function incompatibilityLabel(widget: WidgetRecord): string | null {
  if (widget.kind !== "builtin") return null;
  const meta = BUILTIN_WIDGET_META[widget.slug as BuiltinWidgetSlug];
  if (!meta || meta.scopes === "both") return null;
  return meta.scopes === "root" ? "Root boards only" : "Space boards only";
}

function useWidgetBuildForm(targetBoardId: BoardId | null, onBuilt?: () => void) {
  const { mutate } = useEcho();
  const navigate = useNavigate();
  const [prompt, setPrompt] = useState("");
  const [appearance, setAppearance] = useState<WidgetAppearance | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const reset = () => {
    setPrompt("");
    setAppearance(null);
  };

  const submit = async () => {
    if (!prompt.trim() || submitting) return;
    setSubmitting(true);
    try {
      const result = await startWidgetBuildAndOpen({
        mutate,
        navigate,
        prompt,
        appearance,
        targetBoardId,
      });
      if (result) {
        reset();
        onBuilt?.();
      }
    } finally {
      setSubmitting(false);
    }
  };

  return { prompt, setPrompt, appearance, setAppearance, submitting, reset, submit };
}

/** The Board gallery and the empty library offer the same quick build flow. */
export function InlineWidgetBuilder({
  targetBoardId,
  onBuilt,
}: {
  readonly targetBoardId: BoardId | null;
  readonly onBuilt?: () => void;
}) {
  const { prompt, setPrompt, appearance, setAppearance, submitting, submit } =
    useWidgetBuildForm(targetBoardId, onBuilt);

  return (
    <form
      className="space-y-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-[1_1_13rem]">
          <SparklesIcon
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            size="compact"
            placeholder="Describe a widget…"
            aria-label="Describe a widget"
            className="w-full [&_input]:pl-8"
            disabled={submitting}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
          />
        </div>
        <Button type="submit" size="compact" className="h-7.5" disabled={!prompt.trim() || submitting}>
          {submitting ? <Spinner size="xs" /> : <SparklesIcon className="size-3.5" />}
          <span>{submitting ? "Starting…" : "Build it"}</span>
        </Button>
      </div>
      <WidgetAppearanceFields
        compact
        value={appearance}
        onChange={setAppearance}
        disabled={submitting}
      />
    </form>
  );
}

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
  const [boardIdOverride, setBoardIdOverride] = useState<BoardId | null>(null);
  const selectedOption =
    boardOptions.find((opt) => opt.board.id === (boardIdOverride ?? defaultBoardId)) ??
    boardOptions[0] ??
    null;
  const { prompt, setPrompt, appearance, setAppearance, submitting, reset, submit } =
    useWidgetBuildForm(selectedOption?.board.id ?? null, () => {
      setBoardIdOverride(null);
      onOpenChange(false);
    });

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          reset();
          setBoardIdOverride(null);
        }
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
              <Label htmlFor="echo-build-widget-prompt">What should it show?</Label>
              <Textarea
                id="echo-build-widget-prompt"
                autoFocus
                rows={3}
                disabled={submitting}
                placeholder={WIDGET_PROMPT_PLACEHOLDER}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void submit();
                  }
                }}
              />
            </div>

            <WidgetAppearanceFields
              value={appearance}
              onChange={setAppearance}
              disabled={submitting}
            />

            {boardOptions.length > 0 && selectedOption ? (
              <div className="space-y-1.5">
                <Label htmlFor="echo-build-widget-board">Place on board when ready</Label>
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
                    <SelectValue>
                      <BoardTarget {...selectedOption} />
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {boardOptions.map((opt) => (
                      <SelectItem key={opt.board.id} value={opt.board.id} label={boardTargetLabel(opt)}>
                        <BoardTarget {...opt} />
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
          <Button disabled={!prompt.trim() || submitting} onClick={() => void submit()}>
            {submitting ? <Spinner size="xs" /> : <SparklesIcon className="size-3.5" />}
            <span>{submitting ? "Starting…" : "Build it"}</span>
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
  const activeSpaceId = useSidebarScopeStore((s) => s.activeSpaceId);

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<LibraryFilter>("all");
  const [selectedBoardIdOverride, setSelectedBoardIdOverride] = useState<BoardId | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [importOpen, setImportOpen] = useState(false);
  const [buildDialogOpen, setBuildDialogOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<WidgetRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  const activeSpaces = selectActiveSpaces(state);
  const scopedSpace =
    activeSpaceId && state.spaces.get(activeSpaceId)?.status === "active"
      ? (state.spaces.get(activeSpaceId) ?? null)
      : null;

  // Build ordered board options across Root + active spaces
  const boardOptions: Array<BoardOption> = [];
  for (const board of selectBoardsForScope(state, null)) {
    boardOptions.push({ board, space: null });
  }
  for (const space of activeSpaces) {
    for (const board of selectBoardsForScope(state, space.id)) {
      boardOptions.push({ board, space });
    }
  }

  const defaultBoardOption =
    (scopedSpace
      ? boardOptions.find((opt) => opt.space?.id === scopedSpace.id)
      : null) ??
    boardOptions[0] ??
    null;

  const selectedBoardOption =
    (selectedBoardIdOverride
      ? boardOptions.find((opt) => opt.board.id === selectedBoardIdOverride)
      : null) ?? defaultBoardOption;
  const targetBoard = selectedBoardOption?.board ?? null;
  const targetBoardLabel = selectedBoardOption ? boardTargetLabel(selectedBoardOption) : "Board";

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
        data-widget-row={widget.slug}
        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
      >
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground">
            {isCustom ? (
              <WidgetIcon widget={widget} size={16} />
            ) : (
              <BuiltinWidgetIcon slug={widget.slug as BuiltinWidgetSlug} />
            )}
          </div>
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <InlineButton
                className="min-w-0 truncate text-left text-sm"
                onClick={() =>
                  void navigate({
                    to: "/settings/widgets/$slug",
                    params: { slug: widget.slug },
                  })
                }
              >
                {title}
              </InlineButton>
              {isBuilding ? (
                <Badge variant="info" size="sm">
                  <Spinner size="xs" />
                  <span>Building…</span>
                </Badge>
              ) : statusBadge ? (
                <Badge variant={statusBadge.variant} size="sm">
                  {statusBadge.label}
                </Badge>
              ) : null}
            </div>
            {description ? (
              <p className="truncate text-xs text-muted-foreground">{description}</p>
            ) : null}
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

  const hasCustomWidgets = allWidgets.some((w) => w.kind === "custom");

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
        className="min-h-0 flex-1"
      >
        <WorkspacePageContainer width="readable" className="gap-8 pb-16">
          {/* Header row */}
          <header className="flex flex-wrap items-start justify-between gap-4 px-3 sm:px-4">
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
          <div className="flex flex-wrap items-center gap-2.5 px-3 sm:px-4">
            <div className="relative min-w-[200px] flex-1">
              <SearchIcon
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                size="compact"
                placeholder="Search widgets…"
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
              <Toggle value="all" variant="segmented" size="segmented">
                All
              </Toggle>
              <Toggle value="on_board" variant="segmented" size="segmented">
                On board
              </Toggle>
              <Toggle value="custom" variant="segmented" size="segmented">
                Custom
              </Toggle>
              <Toggle value="builtin" variant="segmented" size="segmented">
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
                  className="w-auto max-w-full min-w-44 sm:max-w-80"
                  aria-label="Target board"
                >
                  <SelectValue className="flex min-w-0 items-center gap-1.5">
                    <span className="shrink-0 text-muted-foreground">For</span>
                    <BoardTarget {...selectedBoardOption} />
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {boardOptions.map((opt) => (
                    <SelectItem key={opt.board.id} value={opt.board.id} label={boardTargetLabel(opt)}>
                      <BoardTarget {...opt} />
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : null}
          </div>

          {/* Grouped sections */}
          {!hasAnyResults ? (
            <Empty size="compact">
              <EmptyHeader>
                <EmptyTitle>
                  {query
                    ? `No widgets match "${search.trim()}"`
                    : filter === "custom"
                      ? "No custom widgets yet"
                      : filter === "on_board"
                        ? `No widgets placed on ${targetBoardLabel}`
                        : "No widgets available"}
                </EmptyTitle>
                <EmptyDescription>
                  {query
                    ? "Try a different search term or switch filters."
                    : filter === "custom"
                      ? "Describe one for Echo to build or import a bundle."
                      : filter === "on_board"
                        ? "Add built-in panels or custom widgets to arrange this board."
                        : "Build a custom widget or import a bundle to get started."}
                </EmptyDescription>
              </EmptyHeader>
              {filter === "custom" && !query ? (
                <EmptyContent>
                  <div className="flex items-center gap-2">
                    <Button size="sm" variant="outline" onClick={() => setImportOpen(true)}>
                      <UploadIcon className="size-3.5" />
                      <span>Import</span>
                    </Button>
                    <Button size="sm" onClick={() => setBuildDialogOpen(true)}>
                      <SparklesIcon className="size-3.5" />
                      <span>Build widget</span>
                    </Button>
                  </div>
                </EmptyContent>
              ) : null}
            </Empty>
          ) : (
            <div className="space-y-8">
              {onBoardRows.length > 0 ? (
                <SettingsSection
                  title={`On ${targetBoardLabel}`}
                  headerAction={
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {onBoardRows.length}
                    </span>
                  }
                >
                  {onBoardRows.map(({ widget, placement }) => renderWidgetRow(widget, placement))}
                </SettingsSection>
              ) : null}

              {hiddenOnBoardRows.length > 0 ? (
                <SettingsSection
                  title={`Hidden on ${targetBoardLabel}`}
                  headerAction={
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {hiddenOnBoardRows.length}
                    </span>
                  }
                >
                  {hiddenOnBoardRows.map(({ widget, placement }) =>
                    renderWidgetRow(widget, placement),
                  )}
                </SettingsSection>
              ) : null}

              {unplacedCustomWidgets.length > 0 ? (
                <SettingsSection
                  title="Custom widgets"
                  headerAction={
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {unplacedCustomWidgets.length}
                    </span>
                  }
                >
                  {unplacedCustomWidgets.map((widget) => renderWidgetRow(widget, null))}
                </SettingsSection>
              ) : null}

              {unplacedBuiltinWidgets.length > 0 ? (
                <SettingsSection
                  title="Built into Echo"
                  headerAction={
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {unplacedBuiltinWidgets.length}
                    </span>
                  }
                >
                  {unplacedBuiltinWidgets.map((widget) => renderWidgetRow(widget, null))}
                </SettingsSection>
              ) : null}
            </div>
          )}

          {/* Bottom quick-build form shown only when no custom widgets exist yet */}
          {!hasCustomWidgets ? (
            <SettingsSection title="Build a new widget">
              <div className="px-4 py-3.5">
                <InlineWidgetBuilder targetBoardId={targetBoard?.id ?? null} />
              </div>
            </SettingsSection>
          ) : null}
        </WorkspacePageContainer>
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
              <span>{deleting ? "Deleting…" : "Delete widget"}</span>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
