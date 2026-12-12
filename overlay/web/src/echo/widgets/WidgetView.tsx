import { selectBoardsForScope } from "@echo/client-runtime/state/boards";
import { selectActiveProjects } from "@echo/client-runtime/state/projects";
import { selectWidgetApproval } from "@echo/client-runtime/state/widgets";
import {
  ECHO_RPC_METHODS,
  capabilitiesRequireApproval,
  type Board,
  type BuiltinWidgetSlug,
  type EchoProject,
  type EchoProjectId,
  type EnvironmentId,
  type ThreadId,
  type WidgetCheckResult,
  type WidgetHistoryEntry,
  type WidgetRecord,
  type WidgetSize,
  type WidgetSlug,
} from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  BlocksIcon,
  BookOpenIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  Code2Icon,
  Columns2Icon,
  CopyIcon,
  EyeOffIcon,
  FileArchiveIcon,
  FileJsonIcon,
  GitCommitHorizontalIcon,
  LayoutGridIcon,
  MoreHorizontalIcon,
  PanelRightCloseIcon,
  PanelRightIcon,
  PlayIcon,
  PlusIcon,
  PuzzleIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SaveIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SparklesIcon,
  Trash2Icon,
  Undo2Icon,
} from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useEcho } from "../EchoProvider";
import { useEchoSettingsModalChrome } from "../settings/EchoSettingsShell";
import { WIDGET_SIZE_ORDER, WIDGET_SIZE_SHORT } from "../boards/BoardView.logic";
import {
  BUILTIN_WIDGET_META,
  BUILTIN_WIDGET_TITLES,
  BuiltinWidgetContent,
  BuiltinWidgetIcon,
} from "../boards/BuiltinWidgets";
import {
  EchoMark,
  ProjectMonogram,
  formatShortDate,
  relativeTime,
} from "../components/EchoBrand";
import { acquireLockedComposerFocus } from "../components/lockedComposerFocus";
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
  BackgroundThreadContext,
  Badge,
  Button,
  ChatView,
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
  ComposerHandleContext,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  InlineButton,
  Input,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  Popover,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
  ScrollArea,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SettingsGroup,
  SettingsSection,
  SharedTooltipTrigger,
  Skeleton,
  Spinner,
  Textarea,
  Toggle,
  ToggleGroup,
  WorkspacePageContainer,
  cn,
  scopeThreadRef,
  toastManager,
  useQuietThreadShell,
} from "../t3";
import { WidgetBlockRenderer } from "./WidgetBlockRenderer";
import { extractCapabilityChips } from "./widgetCapabilities";

type StudioTab = "preview" | "data" | "code" | "history";

const STUDIO_TABS: ReadonlyArray<{ readonly id: StudioTab; readonly label: string }> = [
  { id: "preview", label: "Preview" },
  { id: "data", label: "Data" },
  { id: "code", label: "Code" },
  { id: "history", label: "History" },
];

function formatRefreshInterval(seconds: number): string {
  if (seconds < 60) return `Every ${seconds}s`;
  const mins = Math.round(seconds / 60);
  if (mins < 60) return `Every ${mins}m`;
  const hrs = Math.round(mins / 60);
  return `Every ${hrs}h`;
}

function previewWidthClass(size: WidgetSize): string {
  switch (size) {
    case "s":
      return "max-w-[300px]";
    case "l":
      return "max-w-[520px]";
    case "xl":
      return "w-full";
  }
}

function splitPreviewWidthClass(size: WidgetSize): string {
  switch (size) {
    case "s":
      return "max-w-[280px]";
    case "l":
      return "max-w-[460px]";
    case "xl":
      return "w-full";
  }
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

function triggerFileDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Widget Studio & Info view rendered inside the Settings Overlay Dialog (`/settings/widgets/$slug`).
 * Strictly separates built-in panel info from the 4-tab custom Widget Studio with its dedicated
 * split Builder Thread pane. Keyed on `slug` so switching between widgets cleanly resets state.
 */
export function WidgetView({ slug }: { readonly slug: WidgetSlug }) {
  return <WidgetViewInner key={slug} slug={slug} />;
}

function WidgetViewInner({ slug }: { readonly slug: WidgetSlug }) {
  const { state, status, error, rpc, mutate, retryConnection } = useEcho();
  const navigate = useNavigate();
  const settingsChrome = useEchoSettingsModalChrome();

  const renderModalTopBar = (rightControls?: ReactNode) =>
    settingsChrome ? (
      <header className="flex h-12 shrink-0 items-center gap-3 border-b ps-5 pe-2">
        {settingsChrome.renderBreadcrumb()}
        <div className="ms-auto flex shrink-0 items-center gap-1">
          {rightControls}
          {settingsChrome.renderCloseButton()}
        </div>
      </header>
    ) : null;

  const [activeTab, setActiveTab] = useState<StudioTab>("preview");
  const [files, setFiles] = useState<Record<string, string>>({});
  const [savedFiles, setSavedFiles] = useState<Record<string, string>>({});
  const [hasLoadedInitialFiles, setHasLoadedInitialFiles] = useState(false);
  const [activeFile, setActiveFile] = useState("index.ts");
  const [codeLayout, setCodeLayout] = useState<"editor" | "split">("editor");
  const [sdkRefOpen, setSdkRefOpen] = useState(false);
  const [commitMessage, setCommitMessage] = useState("");
  const [history, setHistory] = useState<ReadonlyArray<WidgetHistoryEntry>>([]);
  const [checkResult, setCheckResult] = useState<WidgetCheckResult | null>(null);
  const [previewSizeOverride, setPreviewSizeOverride] = useState<WidgetSize | null>(null);
  const [previewProjectId, setPreviewProjectId] = useState<EchoProjectId | "home" | null>(null);
  const [builderOpen, setBuilderOpen] = useState(
    () => typeof window === "undefined" || window.innerWidth >= 1024,
  );
  const [ensuredBuilderThread, setEnsuredBuilderThread] = useState<{
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  } | null>(null);
  const [builderEnsureError, setBuilderEnsureError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [boardBusyId, setBoardBusyId] = useState<string | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const loadedCommitRef = useRef<string | null | undefined>(undefined);
  const hasUnsavedChangesRef = useRef(false);
  const activeFileRef = useRef("index.ts");
  const builderPaneRef = useRef<HTMLElement>(null);
  const ensuringBuilderRef = useRef(false);
  const releaseLockedFocusRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const widget = [...state.widgets.values()].find((w) => w.slug === slug) ?? null;
  const isCustom = widget?.kind === "custom";
  const isBuilding = isCustom && widget.status === "building";
  const widgetCommitSha = isCustom ? widget.gitCommitSha : undefined;
  const waitingForInitialBuildCommit = isBuilding && widgetCommitSha === null;
  const filesLoading = isCustom && !waitingForInitialBuildCommit && !hasLoadedInitialFiles;
  const activeProjects = selectActiveProjects(state);

  const hasUnsavedChanges = Object.keys(files).some((name) => files[name] !== savedFiles[name]);

  useEffect(() => {
    hasUnsavedChangesRef.current = hasUnsavedChanges;
  }, [hasUnsavedChanges]);

  useEffect(() => {
    activeFileRef.current = activeFile;
  }, [activeFile]);

  // Resolve the dedicated builder thread on Echo Master for custom widgets.
  const masterEnv = [...state.environments.values()].find((e) => e.role === "master") ?? null;
  const masterEnvId: EnvironmentId | null =
    ensuredBuilderThread?.environmentId ??
    state.hello?.masterEnvironmentId ??
    masterEnv?.environmentId ??
    null;
  const syncedBuilderThreadId: ThreadId | null = isCustom ? (widget.builderThreadId ?? null) : null;
  const builderThreadId: ThreadId | null =
    syncedBuilderThreadId ?? ensuredBuilderThread?.threadId ?? null;
  const builderThreadRef =
    masterEnvId !== null && builderThreadId !== null
      ? scopeThreadRef(masterEnvId, builderThreadId)
      : null;
  const builderThreadShell = useQuietThreadShell(builderThreadRef);

  // Lazily ensure the dedicated builder thread when viewing a custom widget with the builder pane open.
  useEffect(() => {
    if (!isCustom || !builderOpen || status !== "connected") return;
    if (builderThreadId !== null) return;
    if (builderEnsureError !== null) return;
    if (ensuringBuilderRef.current) return;
    ensuringBuilderRef.current = true;
    let active = true;
    void mutate<{
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    }>(ECHO_RPC_METHODS.widgetsEnsureBuilderThread, { slug })
      .then((res) => {
        if (!active) return;
        setEnsuredBuilderThread({
          environmentId: res.environmentId,
          threadId: res.threadId,
        });
      })
      .catch((err: unknown) => {
        if (!active) return;
        setBuilderEnsureError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        ensuringBuilderRef.current = false;
      });
    return () => {
      active = false;
    };
  }, [
    isCustom,
    builderOpen,
    status,
    builderThreadId,
    builderEnsureError,
    mutate,
    slug,
  ]);

  // Scope portal-rendered Model Picker permission hiding strictly to interactions inside the
  // Widget Builder pane via ref-counted focus tracking so sibling panes never race.
  useEffect(() => {
    if (!isCustom || !builderOpen) {
      releaseLockedFocusRef.current?.();
      releaseLockedFocusRef.current = null;
      return;
    }
    const handleGlobalInteraction = (event: Event) => {
      const target = event.target;
      const element =
        target instanceof Element
          ? target
          : target instanceof Node
            ? target.parentElement
            : null;
      if (element && builderPaneRef.current?.contains(element)) {
        if (!releaseLockedFocusRef.current) {
          releaseLockedFocusRef.current = acquireLockedComposerFocus();
        }
        return;
      }
      if (element?.closest('[data-slot="popover-popup"], [data-slot="menu-popup"]')) {
        return;
      }
      releaseLockedFocusRef.current?.();
      releaseLockedFocusRef.current = null;
    };
    window.addEventListener("pointerdown", handleGlobalInteraction, true);
    window.addEventListener("focusin", handleGlobalInteraction, true);
    return () => {
      window.removeEventListener("pointerdown", handleGlobalInteraction, true);
      window.removeEventListener("focusin", handleGlobalInteraction, true);
      releaseLockedFocusRef.current?.();
      releaseLockedFocusRef.current = null;
    };
  }, [isCustom, builderOpen]);

  // Strictly only read git files & history for custom widgets — never call on built-in slugs.
  // Automatically reloads live whenever `widget.gitCommitSha` changes (e.g. after the builder thread commits),
  // preserving unsaved local edits if `hasUnsavedChanges` is true.
  useEffect(() => {
    if (!isCustom || widgetCommitSha === undefined || waitingForInitialBuildCommit) return;
    if (loadedCommitRef.current === widgetCommitSha) return;
    const isInitialLoad = loadedCommitRef.current === undefined;
    let active = true;
    const load = async () => {
      try {
        const [loadedFiles, loadedHistory] = await Promise.all([
          rpc<Record<string, string>>(ECHO_RPC_METHODS.widgetsReadFiles, { slug }),
          rpc<ReadonlyArray<WidgetHistoryEntry>>(ECHO_RPC_METHODS.widgetsListHistory, { slug }),
        ]);
        if (!active) return;
        loadedCommitRef.current = widgetCommitSha;
        setSavedFiles(loadedFiles);
        setHistory(loadedHistory);
        if (isInitialLoad || !hasUnsavedChangesRef.current) {
          setFiles(loadedFiles);
          if (isInitialLoad || !(activeFileRef.current in loadedFiles)) {
            const preferred =
              Object.keys(loadedFiles).find((k) => k === "index.ts" || k === "index.tsx") ??
              Object.keys(loadedFiles).find((k) => k === "widget.tsx" || k === "widget.ts") ??
              Object.keys(loadedFiles).find(
                (k) => k.startsWith("index.") || k.startsWith("widget."),
              ) ??
              Object.keys(loadedFiles)[0];
            if (preferred) setActiveFile(preferred);
          }
        }
      } catch (err) {
        if (!active) return;
        loadedCommitRef.current = widgetCommitSha;
        if (!isBuilding) {
          toastManager.add({
            title: "Could not load widget source files",
            description: err instanceof Error ? err.message : String(err),
            type: "error",
          });
        }
      } finally {
        if (active && isInitialLoad) {
          setHasLoadedInitialFiles(true);
        }
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [isCustom, isBuilding, loadedCommitRef, rpc, slug, waitingForInitialBuildCommit, widgetCommitSha]);

  if (!widget && state.status === "connecting") {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background text-foreground">
        {renderModalTopBar()}
        <ScrollArea
          scrollFade
          focusRing={false}
          viewportTabIndex={-1}
          className="min-h-0 flex-1"
        >
          <WorkspacePageContainer width="readable">
            <Skeleton className="h-8 w-56 rounded-lg" />
            <Skeleton className="h-64 w-full rounded-xl" />
            <Skeleton className="h-36 w-full rounded-xl" />
          </WorkspacePageContainer>
        </ScrollArea>
      </div>
    );
  }

  if (!widget) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background text-foreground">
        {renderModalTopBar()}
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <Empty>
            <EmptyHeader>
              <EmptyTitle>Widget not found</EmptyTitle>
              <EmptyDescription>
                No widget with slug &ldquo;{slug}&rdquo; exists in this Echo workspace.
              </EmptyDescription>
            </EmptyHeader>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void navigate({ to: "/settings/widgets" })}
            >
              <BlocksIcon className="size-3.5" />
              <span>Browse Widgets</span>
            </Button>
          </Empty>
        </div>
      </div>
    );
  }

  const builtinSlug = !isCustom ? (widget.slug as BuiltinWidgetSlug) : null;
  const builtinMeta = builtinSlug ? BUILTIN_WIDGET_META[builtinSlug] : null;
  const title = isCustom
    ? (widget.manifest?.title ?? widget.slug)
    : builtinSlug
      ? (BUILTIN_WIDGET_TITLES[builtinSlug] ?? widget.slug)
      : widget.slug;

  const defaultPreviewSize: WidgetSize = isCustom
    ? (widget.manifest?.defaultSize ?? "l")
    : (builtinMeta?.defaultSize ?? "l");
  const previewSize = previewSizeOverride ?? defaultPreviewSize;

  // Build list of compatible boards for placements
  const compatibleBoards: Array<{
    readonly board: Board;
    readonly project: EchoProject | null;
  }> = [];
  if (!builtinMeta || builtinMeta.scopes === "both" || builtinMeta.scopes === "home") {
    for (const board of selectBoardsForScope(state, null)) {
      compatibleBoards.push({ board, project: null });
    }
  }
  if (!builtinMeta || builtinMeta.scopes === "both" || builtinMeta.scopes === "project") {
    for (const proj of activeProjects) {
      for (const board of selectBoardsForScope(state, proj.id)) {
        compatibleBoards.push({ board, project: proj });
      }
    }
  }

  const placements = [...state.boardWidgets.values()].flatMap((bw) => {
    const board = state.boards.get(bw.boardId);
    if (bw.widgetId !== widget.id || !board) return [];
    const project = board.echoProjectId
      ? (state.projects.get(board.echoProjectId) ?? null)
      : null;
    return [{ bw, board, project }];
  });
  const placementByBoardId = new Map(placements.map((p) => [p.board.id, p.bw]));
  const visiblePlacementCount = placements.filter((p) => !p.bw.hidden).length;

  const pendingBoard = widget.pendingBoardId
    ? (state.boards.get(widget.pendingBoardId) ?? null)
    : null;
  const pendingBoardProject = pendingBoard?.echoProjectId
    ? (state.projects.get(pendingBoard.echoProjectId) ?? null)
    : null;
  const pendingBoardLabel = pendingBoard
    ? pendingBoardProject
      ? `${pendingBoardProject.name} · ${pendingBoard.title}`
      : `Home · ${pendingBoard.title}`
    : null;

  const navigateToBoard = (board: Board, project: EchoProject | null) => {
    if (project) {
      if (board.slug === "board") {
        void navigate({
          to: "/echo/projects/$projectId/board",
          params: { projectId: project.id },
        });
      } else {
        void navigate({
          to: "/echo/projects/$projectId/boards/$slug",
          params: { projectId: project.id, slug: board.slug },
        });
      }
    } else if (board.slug === "board") {
      void navigate({ to: "/echo/board" });
    } else {
      void navigate({
        to: "/echo/boards/$slug",
        params: { slug: board.slug },
      });
    }
  };

  const handleToggleBoardPlacement = async (
    board: Board,
    project: EchoProject | null,
    action: "place" | "restore" | "hide" | "remove",
    sizeOverride?: WidgetSize,
  ) => {
    if (isBuilding && (action === "place" || action === "restore")) return;
    const existing = placementByBoardId.get(board.id);
    const label = project ? `${project.name} · ${board.title}` : `Home · ${board.title}`;
    setBoardBusyId(board.id);
    try {
      if (action === "place") {
        const defaultSize = sizeOverride ?? defaultPreviewSize;
        await mutate(ECHO_RPC_METHODS.boardsPlaceWidget, {
          boardId: board.id,
          widgetId: widget.id,
          size: defaultSize,
        });
        toastManager.add({ title: `Added to ${label}`, type: "success" });
      } else if (action === "restore" && existing) {
        await mutate(ECHO_RPC_METHODS.boardsUpdateWidget, {
          boardWidgetId: existing.id,
          hidden: false,
        });
        toastManager.add({ title: `Restored on ${label}`, type: "success" });
      } else if (action === "hide" && existing) {
        await mutate(ECHO_RPC_METHODS.boardsUpdateWidget, {
          boardWidgetId: existing.id,
          hidden: true,
        });
        toastManager.add({ title: `Hidden from ${label}`, type: "success" });
      } else if (action === "remove" && existing) {
        await mutate(ECHO_RPC_METHODS.boardsRemoveWidget, {
          boardWidgetId: existing.id,
        });
        toastManager.add({ title: `Removed from ${label}`, type: "success" });
      }
    } catch (err) {
      toastManager.add({
        title: `Could not update ${label}`,
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBoardBusyId(null);
    }
  };

  const handleResizeBoardPlacement = async (board: Board, nextSize: WidgetSize) => {
    const existing = placementByBoardId.get(board.id);
    if (!existing || existing.size === nextSize) return;
    setBoardBusyId(board.id);
    try {
      await mutate(ECHO_RPC_METHODS.boardsUpdateWidget, {
        boardWidgetId: existing.id,
        size: nextSize,
      });
    } catch (err) {
      toastManager.add({
        title: "Could not resize placement",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBoardBusyId(null);
    }
  };

  /* ── Built-in panel info view ─────────────────────────────────────────────── */
  if (!isCustom && builtinSlug) {
    const needsProjectScope = Boolean(builtinMeta && builtinMeta.scopes === "project");
    const supportsProjectScope = Boolean(
      builtinMeta &&
        (builtinMeta.scopes === "project" ||
          (builtinMeta.scopes === "both" && activeProjects.length > 0)),
    );
    const resolvedPreviewProjectId: EchoProjectId | null =
      previewProjectId === "home"
        ? null
        : previewProjectId !== null && state.projects.has(previewProjectId)
          ? previewProjectId
          : needsProjectScope
            ? (activeProjects[0]?.id ?? null)
            : null;

    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background text-foreground">
        {renderModalTopBar()}
        <ScrollArea
          scrollFade
          focusRing={false}
          viewportTabIndex={-1}
          className="min-h-0 flex-1"
        >
          <WorkspacePageContainer width="readable" className="gap-6 pb-16">
            <header className="space-y-1.5 px-3 sm:px-4">
              <div className="flex items-center gap-2.5">
                <BuiltinWidgetIcon slug={builtinSlug} className="size-5" />
                <h1 className="text-xl font-semibold tracking-[-0.02em] text-foreground">
                  {title}
                </h1>
              </div>
              {builtinMeta?.description ? (
                <p className="max-w-[60ch] text-sm leading-relaxed text-muted-foreground">
                  {builtinMeta.description}
                </p>
              ) : null}
            </header>

            {/* Preview toolbar */}
            <div className="flex flex-wrap items-center gap-3 px-3 sm:px-4">
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-muted-foreground">Size</span>
                <ToggleGroup
                  variant="segmented"
                  value={[previewSize]}
                  onValueChange={(vals) => {
                    const next = vals[0] as WidgetSize | undefined;
                    if (next) setPreviewSizeOverride(next);
                  }}
                >
                  {WIDGET_SIZE_ORDER.map((sz) => (
                    <Toggle key={sz} value={sz} variant="segmented" size="segmented">
                      {WIDGET_SIZE_SHORT[sz]}
                    </Toggle>
                  ))}
                </ToggleGroup>
              </div>

              {supportsProjectScope ? (
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-muted-foreground">Scope</span>
                  <Select
                    value={resolvedPreviewProjectId ?? "home"}
                    onValueChange={(val) => {
                      if (val === "home") {
                        setPreviewProjectId("home");
                      } else if (typeof val === "string") {
                        setPreviewProjectId(val as EchoProjectId);
                      }
                    }}
                  >
                    <SelectTrigger
                      size="compact"
                      className="w-44"
                      aria-label="Preview project scope"
                    >
                      <SelectValue>
                        {resolvedPreviewProjectId
                          ? (state.projects.get(resolvedPreviewProjectId)?.name ??
                            "Select project")
                          : "Home (all projects)"}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {!needsProjectScope ? (
                        <SelectItem value="home">Home (all projects)</SelectItem>
                      ) : null}
                      {activeProjects.map((proj) => (
                        <SelectItem key={proj.id} value={proj.id}>
                          {proj.name}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              ) : null}
            </div>

            {/* Preview stage */}
            <div className="rounded-xl border border-border/60 bg-card p-6">
              <div className={cn("@container/tile min-w-0", previewWidthClass(previewSize))}>
                {!builtinMeta?.bare ? (
                  <header className="mb-3 flex h-7 items-center gap-2">
                    <BuiltinWidgetIcon slug={builtinSlug} />
                    <h2 className="truncate text-sm font-medium text-foreground">{title}</h2>
                  </header>
                ) : null}
                <BuiltinWidgetContent
                  slug={builtinSlug}
                  state={state}
                  echoProjectId={resolvedPreviewProjectId}
                />
              </div>
            </div>

            {/* Shown on per-board controls */}
            <SettingsSection
              title="Shown on"
              headerAction={
                <span className="text-xs text-muted-foreground tabular-nums">
                  {visiblePlacementCount} {visiblePlacementCount === 1 ? "board" : "boards"}
                </span>
              }
            >
              {compatibleBoards.length === 0 ? (
                <p className="px-4 py-4 text-xs text-muted-foreground">
                  No compatible boards yet. Create a project first to place this panel.
                </p>
              ) : (
                compatibleBoards.map(({ board, project }) => {
                  const existing = placementByBoardId.get(board.id);
                  const isVisible = Boolean(existing && !existing.hidden);
                  const isHidden = Boolean(existing && existing.hidden);
                  const rowBusy = boardBusyId === board.id;
                  const boardLabel = project
                    ? `${project.name} · ${board.title}`
                    : `Home · ${board.title}`;

                  return (
                    <div
                      key={board.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                    >
                      <InlineButton
                        className="min-w-0 gap-2.5 text-left text-sm"
                        onClick={() => navigateToBoard(board, project)}
                      >
                        {project ? (
                          <ProjectMonogram
                            name={project.name}
                            color={project.color}
                            size="sm"
                          />
                        ) : (
                          <LayoutGridIcon className="size-3.5 shrink-0 text-muted-foreground" />
                        )}
                        <span className="truncate font-medium text-foreground">{boardLabel}</span>
                        {isHidden ? (
                          <Badge variant="outline" size="sm">
                            Hidden
                          </Badge>
                        ) : null}
                      </InlineButton>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {isVisible && existing ? (
                          <>
                            <Select
                              value={existing.size}
                              disabled={rowBusy}
                              onValueChange={(val) => {
                                if (val === "s" || val === "l" || val === "xl") {
                                  void handleResizeBoardPlacement(board, val);
                                }
                              }}
                            >
                              <SelectTrigger
                                size="compact"
                                className="w-24"
                                aria-label={`Size on ${boardLabel}`}
                              >
                                <SelectValue>{WIDGET_SIZE_SHORT[existing.size]}</SelectValue>
                              </SelectTrigger>
                              <SelectPopup>
                                {WIDGET_SIZE_ORDER.map((sz) => (
                                  <SelectItem key={sz} value={sz}>
                                    {WIDGET_SIZE_SHORT[sz]}
                                  </SelectItem>
                                ))}
                              </SelectPopup>
                            </Select>
                            <Button
                              size="xs"
                              variant="ghost-muted"
                              disabled={rowBusy}
                              onClick={() =>
                                void handleToggleBoardPlacement(board, project, "hide")
                              }
                            >
                              <EyeOffIcon className="size-3" />
                              <span>Hide</span>
                            </Button>
                          </>
                        ) : (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={rowBusy}
                            onClick={() =>
                              void handleToggleBoardPlacement(
                                board,
                                project,
                                isHidden ? "restore" : "place",
                              )
                            }
                          >
                            <PlusIcon className="size-3" />
                            <span>{isHidden ? "Restore" : "Add"}</span>
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </SettingsSection>
          </WorkspacePageContainer>
        </ScrollArea>
      </div>
    );
  }

  /* ── Custom Widget Studio ─────────────────────────────────────────────────── */
  const exactSizeSnapshot =
    [...state.widgetSnapshots.values()].find(
      (s) => s.widgetId === widget.id && s.size === previewSize,
    ) ?? null;
  const fallbackSnapshot =
    [...state.widgetSnapshots.values()].find((s) => s.widgetId === widget.id) ?? null;
  const widgetSnapshot = exactSizeSnapshot ?? fallbackSnapshot;
  const showingFallbackSize = Boolean(widgetSnapshot && widgetSnapshot.size !== previewSize);

  const reqApproval = widget.manifest
    ? capabilitiesRequireApproval(widget.manifest.capabilities)
    : null;
  const capabilityChips = extractCapabilityChips(widget.manifest?.capabilities);
  const activeApproval = selectWidgetApproval(state, widget.id);
  const statusBadge = getActionableStatusBadge(widget.status);

  const builderRuntimeStatus = builderThreadShell?.runtime?.status;
  const isBuilderRunning =
    isBuilding ||
    builderThreadShell?.remoteWorking === true ||
    builderRuntimeStatus === "running" ||
    builderRuntimeStatus === "starting" ||
    builderRuntimeStatus === "preparing" ||
    builderRuntimeStatus === "queued";

  const fileNames = Object.keys(files).sort((a, b) => {
    if (a.startsWith("index.t")) return -1;
    if (b.startsWith("index.t")) return 1;
    if (a.startsWith("widget.t")) return -1;
    if (b.startsWith("widget.t")) return 1;
    if (a === "widget.json") return -1;
    if (b === "widget.json") return 1;
    return a.localeCompare(b);
  });

  const dataJsonText =
    widgetSnapshot?.data !== undefined
      ? JSON.stringify(widgetSnapshot.data, null, 2)
      : JSON.stringify(
          {
            status: widget.status,
            note: isBuilding
              ? "Widget is currently being built in its dedicated builder thread."
              : "No snapshot data yet. Click Run to execute this widget in the sandbox.",
          },
          null,
          2,
        );

  const handleSave = async (runAfterSave = false) => {
    if (busy || !hasUnsavedChanges) return;
    setBusy(true);
    try {
      const updated = await mutate<{ readonly status?: string }>(ECHO_RPC_METHODS.widgetsSaveFiles, {
        slug,
        files,
        commitMessage: commitMessage.trim() || `Update ${slug}`,
      });
      setSavedFiles({ ...files });
      setCommitMessage("");
      const updatedHistory = await rpc<ReadonlyArray<WidgetHistoryEntry>>(
        ECHO_RPC_METHODS.widgetsListHistory,
        { slug },
      );
      setHistory(updatedHistory);

      if (runAfterSave && updated?.status !== "needs_approval" && updated?.status !== "invalid") {
        try {
          await mutate(ECHO_RPC_METHODS.widgetsRefresh, {
            widgetId: widget.id,
            size: previewSize,
          });
          toastManager.add({ title: "Saved, committed, and refreshed preview", type: "success" });
        } catch (runErr) {
          toastManager.add({
            title: "Saved, but refresh failed",
            description: runErr instanceof Error ? runErr.message : String(runErr),
            type: "error",
          });
        }
      } else {
        toastManager.add({
          title:
            updated?.status === "needs_approval"
              ? "Saved. Approve capabilities to run."
              : "Saved & committed to widget repo",
          type: "success",
        });
      }
    } catch (err) {
      toastManager.add({
        title: "Save failed",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDiscardChanges = () => {
    setFiles({ ...savedFiles });
    toastManager.add({ title: "Discarded unsaved edits" });
  };

  const handleCheck = async () => {
    if (busy || isBuilding) return;
    setBusy(true);
    try {
      const res = await rpc<WidgetCheckResult>(ECHO_RPC_METHODS.widgetsCheck, { slug });
      setCheckResult(res);
      toastManager.add({
        title: res.ok ? "Widget checks passed" : "Widget checks reported issues",
        type: res.ok ? "success" : "warning",
      });
    } catch (err) {
      toastManager.add({
        title: "Check failed",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRefreshForSize = async (
    targetSize: WidgetSize,
    options?: { readonly silentSuccess?: boolean },
  ) => {
    if (busy || isBuilding) return;
    setBusy(true);
    try {
      await mutate(ECHO_RPC_METHODS.widgetsRefresh, {
        widgetId: widget.id,
        size: targetSize,
      });
      if (!options?.silentSuccess) {
        toastManager.add({ title: "Widget refreshed", type: "success" });
      }
    } catch (err) {
      toastManager.add({
        title: "Refresh failed",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handlePreviewSizeChange = (nextSize: WidgetSize) => {
    setPreviewSizeOverride(nextSize);
    if (widget.status !== "ok" || busy) return;
    const hasExact = [...state.widgetSnapshots.values()].some(
      (s) => s.widgetId === widget.id && s.size === nextSize,
    );
    if (!hasExact) {
      void handleRefreshForSize(nextSize, { silentSuccess: true });
    }
  };

  const handleApprove = async (includeExec: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      await mutate(
        includeExec
          ? ECHO_RPC_METHODS.widgetsApproveExec
          : ECHO_RPC_METHODS.widgetsApproveCapabilities,
        { widgetId: widget.id },
      );
      toastManager.add({
        title: "Capabilities approved for current code digest",
        type: "success",
      });
    } catch (err) {
      toastManager.add({
        title: "Approval failed",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleExportZip = async () => {
    try {
      const res = await rpc<{
        readonly fileName: string;
        readonly zipBase64: string;
        readonly bundleJson?: string;
      }>(ECHO_RPC_METHODS.widgetsExport, { slug });
      const bytes = Uint8Array.from(atob(res.zipBase64), (c) => c.charCodeAt(0));
      triggerFileDownload(new Blob([bytes], { type: "application/zip" }), res.fileName);
      toastManager.add({ title: `Exported ${res.fileName}`, type: "success" });
    } catch (err) {
      toastManager.add({
        title: "Export failed",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    }
  };

  const handleExportJson = async () => {
    try {
      const res = await rpc<{
        readonly fileName: string;
        readonly zipBase64: string;
        readonly bundleJson?: string;
      }>(ECHO_RPC_METHODS.widgetsExport, { slug });
      const jsonContent =
        typeof res.bundleJson === "string" && res.bundleJson.trim().length > 0
          ? res.bundleJson
          : JSON.stringify(
              {
                schemaVersion: 1,
                slug,
                files:
                  Object.keys(savedFiles).length > 0
                    ? savedFiles
                    : await rpc<Record<string, string>>(ECHO_RPC_METHODS.widgetsReadFiles, {
                        slug,
                      }),
              },
              null,
              2,
            );
      const fileName = `${slug}.echo-widget.json`;
      triggerFileDownload(new Blob([jsonContent], { type: "application/json" }), fileName);
      toastManager.add({ title: `Exported ${fileName}`, type: "success" });
    } catch (err) {
      toastManager.add({
        title: "Export failed",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    }
  };

  const handleRestoreCommit = async (commitSha: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await mutate(ECHO_RPC_METHODS.widgetsRestore, { slug, commitSha });
      const [restoredFiles, updatedHistory] = await Promise.all([
        rpc<Record<string, string>>(ECHO_RPC_METHODS.widgetsReadFiles, { slug }),
        rpc<ReadonlyArray<WidgetHistoryEntry>>(ECHO_RPC_METHODS.widgetsListHistory, { slug }),
      ]);
      setFiles(restoredFiles);
      setSavedFiles(restoredFiles);
      setHistory(updatedHistory);
      toastManager.add({
        title: `Restored ${commitSha.slice(0, 7)}`,
        type: "success",
      });
    } catch (err) {
      toastManager.add({
        title: "Restore failed",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteWidget = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      await mutate(ECHO_RPC_METHODS.widgetsDelete, { slug });
      setDeleteDialogOpen(false);
      toastManager.add({
        title: `Deleted "${title}"`,
        type: "success",
      });
      void navigate({ to: "/settings/widgets" });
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

  const handleCodeEditorKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      if (hasUnsavedChanges && !busy) {
        void handleSave(true);
      } else if (!busy && !isBuilding) {
        void handleRefreshForSize(previewSize);
      }
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      if (hasUnsavedChanges && !busy) {
        void handleSave(false);
      }
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      const target = e.currentTarget;
      const start = target.selectionStart ?? 0;
      const end = target.selectionEnd ?? start;
      const current = files[activeFile] ?? "";
      const nextValue = `${current.slice(0, start)}  ${current.slice(end)}`;
      setFiles((prev) => ({ ...prev, [activeFile]: nextValue }));
      window.requestAnimationFrame(() => {
        target.selectionStart = start + 2;
        target.selectionEnd = start + 2;
      });
    }
  };

  const handleCopyJson = async () => {
    try {
      await navigator.clipboard.writeText(dataJsonText);
      toastManager.add({ title: "Copied JSON to clipboard", type: "success" });
    } catch (err) {
      toastManager.add({
        title: "Could not copy JSON",
        description:
          err instanceof Error ? err.message : "Clipboard access was denied by the browser.",
        type: "error",
      });
    }
  };

  const markBuilderFocus = () => {
    if (!releaseLockedFocusRef.current) {
      releaseLockedFocusRef.current = acquireLockedComposerFocus();
    }
  };

  const renderCustomPreviewBody = () => {
    if (isBuilding && !widgetSnapshot?.tree) {
      return (
        <div className="space-y-3 rounded-xl border border-border/60 bg-card/60 p-5">
          <div className="flex items-center gap-2.5">
            <Spinner size="sm" />
            <h3 className="text-sm font-medium text-foreground">Building your widget…</h3>
          </div>
          {widget.buildPrompt ? (
            <p className="rounded-lg border border-border bg-muted/60 px-3 py-2 text-xs leading-relaxed text-foreground">
              &ldquo;{widget.buildPrompt}&rdquo;
            </p>
          ) : null}
          <p className="text-xs leading-relaxed text-muted-foreground">
            Working in this widget&apos;s dedicated builder thread. Once it passes checks, it will
            appear live here
            {pendingBoardLabel ? ` and on ${pendingBoardLabel}` : ""}.
          </p>
          {!builderOpen ? (
            <div>
              <Button size="xs" variant="outline" onClick={() => setBuilderOpen(true)}>
                <SparklesIcon className="size-3" />
                <span>Open Builder</span>
              </Button>
            </div>
          ) : null}
        </div>
      );
    }

    if (widgetSnapshot?.error && widgetSnapshot?.tree) {
      return (
        <div className="space-y-3">
          <Alert variant="warning" size="compact">
            <AlertTriangleIcon className="size-3.5" />
            <AlertTitle>Showing last good result</AlertTitle>
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span>{widgetSnapshot.error}</span>
              <Button
                size="xs"
                variant="outline"
                disabled={busy || isBuilding}
                onClick={() => void handleRefreshForSize(previewSize)}
              >
                <RefreshCwIcon className="size-3" />
                <span>Retry</span>
              </Button>
            </AlertDescription>
          </Alert>
          <WidgetBlockRenderer
            node={widgetSnapshot.tree}
            onRefresh={() => void handleRefreshForSize(previewSize)}
          />
        </div>
      );
    }
    if (widgetSnapshot?.error) {
      return (
        <Alert variant="error" size="compact">
          <AlertTitle>Widget runtime error</AlertTitle>
          <AlertDescription className="space-y-2">
            <p>{widgetSnapshot.error}</p>
            <Button
              size="xs"
              variant="outline"
              disabled={busy || isBuilding}
              onClick={() => void handleRefreshForSize(previewSize)}
            >
              <RefreshCwIcon className="size-3" />
              <span>Retry</span>
            </Button>
          </AlertDescription>
        </Alert>
      );
    }
    if (widgetSnapshot?.tree) {
      return (
        <WidgetBlockRenderer
          node={widgetSnapshot.tree}
          onRefresh={() => void handleRefreshForSize(previewSize)}
        />
      );
    }
    return (
      <div className="flex flex-col items-start gap-2.5 py-2 text-xs text-muted-foreground">
        <p>
          {widget.status === "needs_approval"
            ? "Approve declared capabilities above, then run this widget to preview its output."
            : "No snapshot yet. Run this widget in Echo's sandbox to render its live UI tree."}
        </p>
        <Button
          size="xs"
          variant="outline"
          disabled={busy || isBuilding}
          onClick={() => void handleRefreshForSize(previewSize)}
        >
          <PlayIcon className="size-3" />
          <span>Run now</span>
        </Button>
      </div>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background text-foreground">
      {/* Split Workspace: Studio Content (Left) + Dedicated Widget Builder Thread (Right)
          Both columns share one continuous h-12 border-b top rail matching T3 Code's right panel. */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden bg-background text-foreground">
        {/* Left pane: Modal Breadcrumb Topbar + Scrollable Studio Content */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground">
          {settingsChrome ? (
            <header className="flex h-12 shrink-0 items-center gap-3 border-b ps-5 pe-2">
              {settingsChrome.renderBreadcrumb()}
              {!builderOpen ? (
                <div className="ms-auto flex shrink-0 items-center gap-1">
                  <SharedTooltipTrigger
                    render={
                      <Button
                        type="button"
                        variant="ghost-muted"
                        size="icon-sm"
                        aria-label="Open widget builder"
                        onClick={() => setBuilderOpen(true)}
                      />
                    }
                    label="Open widget builder"
                    side="bottom"
                  >
                    {isBuilderRunning ? (
                      <Spinner size="xs" />
                    ) : (
                      <PanelRightIcon className="size-4" />
                    )}
                  </SharedTooltipTrigger>
                  {settingsChrome.renderCloseButton()}
                </div>
              ) : null}
            </header>
          ) : null}
          <ScrollArea
            scrollFade
            focusRing={false}
            viewportTabIndex={-1}
            className="min-h-0 flex-1"
          >
            <WorkspacePageContainer width="readable" className="gap-5 pt-6 pb-16">
              {/* Studio page title + actions + segmented tab strip */}
              <header className="space-y-3.5 px-3 sm:px-4">
                <div className="space-y-1.5">
                  <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <PuzzleIcon className="size-4.5 shrink-0 text-muted-foreground" />
                      <h1 className="truncate text-lg leading-7 font-semibold tracking-[-0.02em] text-foreground">
                        {title}
                      </h1>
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

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy || isBuilding}
                      onClick={() => void handleRefreshForSize(previewSize)}
                    >
                      {busy ? <Spinner size="xs" /> : <PlayIcon className="size-3.5" />}
                      <span>Run</span>
                    </Button>

                    {isBuilding ? (
                      <SharedTooltipTrigger
                        label="Available once the widget build completes"
                        side="bottom"
                        render={<span className="inline-flex" />}
                      >
                        <Button variant="ghost-muted" size="sm" disabled>
                          <LayoutGridIcon className="size-3.5" />
                          <span className="hidden sm:inline">Add to board</span>
                        </Button>
                      </SharedTooltipTrigger>
                    ) : (
                      <Popover>
                        <PopoverTrigger render={<Button variant="ghost-muted" size="sm" />}>
                          <LayoutGridIcon className="size-3.5" />
                          <span className="hidden sm:inline">Add to board</span>
                          {visiblePlacementCount > 0 ? (
                            <Badge variant="secondary" size="sm">
                              {visiblePlacementCount}
                            </Badge>
                          ) : null}
                        </PopoverTrigger>
                        <PopoverPopup align="end" width="md" padding="compact">
                          <div className="space-y-2.5">
                            <div className="flex items-center justify-between gap-2 px-1">
                              <PopoverTitle className="text-xs font-medium text-muted-foreground">
                                Boards
                              </PopoverTitle>
                              <span className="text-2xs text-muted-foreground tabular-nums">
                                {visiblePlacementCount} active
                              </span>
                            </div>

                            {compatibleBoards.length === 0 ? (
                              <p className="px-1 py-2 text-xs text-muted-foreground">
                                No boards available yet.
                              </p>
                            ) : (
                              <ul className="max-h-72 divide-y divide-border overflow-y-auto">
                                {compatibleBoards.map(({ board, project }) => {
                                  const existing = placementByBoardId.get(board.id);
                                  const isVisible = Boolean(existing && !existing.hidden);
                                  const isHidden = Boolean(existing && existing.hidden);
                                  const rowBusy = boardBusyId === board.id;

                                  return (
                                    <li
                                      key={board.id}
                                      className="flex flex-col gap-2 px-1 py-2 text-xs"
                                    >
                                      <div className="flex items-center justify-between gap-2">
                                        <div className="flex min-w-0 items-center gap-2">
                                          {project ? (
                                            <ProjectMonogram
                                              name={project.name}
                                              color={project.color}
                                              size="xs"
                                            />
                                          ) : (
                                            <LayoutGridIcon className="size-3.5 shrink-0 text-muted-foreground" />
                                          )}
                                          <span className="truncate font-medium text-foreground">
                                            {project
                                              ? `${project.name} · ${board.title}`
                                              : `Home · ${board.title}`}
                                          </span>
                                        </div>

                                        {isVisible ? (
                                          <Button
                                            size="xs"
                                            variant="ghost-muted"
                                            disabled={rowBusy}
                                            onClick={() =>
                                              void handleToggleBoardPlacement(
                                                board,
                                                project,
                                                "remove",
                                              )
                                            }
                                          >
                                            <Trash2Icon className="size-3" />
                                            <span>Remove</span>
                                          </Button>
                                        ) : (
                                          <Button
                                            size="xs"
                                            variant="outline"
                                            disabled={rowBusy}
                                            onClick={() =>
                                              void handleToggleBoardPlacement(
                                                board,
                                                project,
                                                isHidden ? "restore" : "place",
                                              )
                                            }
                                          >
                                            <PlusIcon className="size-3" />
                                            <span>{isHidden ? "Restore" : "Add"}</span>
                                          </Button>
                                        )}
                                      </div>

                                      {isVisible && existing ? (
                                        <div className="flex items-center justify-between gap-2 pl-5.5">
                                          <span className="text-2xs text-muted-foreground">
                                            Size
                                          </span>
                                          <ToggleGroup
                                            variant="segmented"
                                            value={[existing.size]}
                                            disabled={rowBusy}
                                            onValueChange={(vals) => {
                                              const next = vals[0] as WidgetSize | undefined;
                                              if (next) void handleResizeBoardPlacement(board, next);
                                            }}
                                          >
                                            {WIDGET_SIZE_ORDER.map((sz) => (
                                              <Toggle
                                                key={sz}
                                                value={sz}
                                                variant="segmented"
                                                size="segmented"
                                              >
                                                {WIDGET_SIZE_SHORT[sz]}
                                              </Toggle>
                                            ))}
                                          </ToggleGroup>
                                        </div>
                                      ) : null}
                                    </li>
                                  );
                                })}
                              </ul>
                            )}
                          </div>
                        </PopoverPopup>
                      </Popover>
                    )}

                    <Menu>
                      <MenuTrigger
                        render={
                          <Button
                            variant="ghost-muted"
                            size="icon-sm"
                            aria-label="More widget actions"
                            disabled={busy}
                          />
                        }
                      >
                        <MoreHorizontalIcon className="size-4" />
                      </MenuTrigger>
                      <MenuPopup align="end" sideOffset={4}>
                        <MenuItem disabled={isBuilding} onClick={() => void handleCheck()}>
                          <CheckCircle2Icon className="size-3.5" />
                          <span>Run check</span>
                        </MenuItem>
                        <MenuItem disabled={isBuilding} onClick={() => void handleExportZip()}>
                          <FileArchiveIcon className="size-3.5" />
                          <span>Export .zip</span>
                        </MenuItem>
                        <MenuItem disabled={isBuilding} onClick={() => void handleExportJson()}>
                          <FileJsonIcon className="size-3.5" />
                          <span>Export .json</span>
                        </MenuItem>
                        <MenuSeparator />
                        <MenuItem variant="destructive" onClick={() => setDeleteDialogOpen(true)}>
                          <Trash2Icon className="size-3.5" />
                          <span>Delete widget</span>
                        </MenuItem>
                      </MenuPopup>
                    </Menu>
                  </div>
                  </div>
                  {widget.manifest?.description ? (
                    <p className="max-w-[62ch] text-sm leading-relaxed text-muted-foreground">
                      {widget.manifest.description}
                    </p>
                  ) : null}
                </div>

                <ToggleGroup
                  variant="segmented"
                  aria-label="Widget Studio views"
                  value={[activeTab]}
                  onValueChange={(vals) => {
                    const next = vals[0] as StudioTab | undefined;
                    if (next) setActiveTab(next);
                  }}
                >
                  {STUDIO_TABS.map((tab) => (
                    <Toggle key={tab.id} value={tab.id} variant="segmented" size="segmented">
                      <span>{tab.label}</span>
                      {tab.id === "code" && hasUnsavedChanges ? (
                        <span
                          aria-label="Unsaved changes"
                          className="size-1.5 rounded-full bg-warning"
                        />
                      ) : null}
                      {tab.id === "history" && history.length > 0 ? (
                        <span className="text-2xs text-muted-foreground tabular-nums">
                          {history.length}
                        </span>
                      ) : null}
                    </Toggle>
                  ))}
                </ToggleGroup>
              </header>
              {/* Capability approval banner */}
              {widget.status === "needs_approval" && reqApproval ? (
                <Alert variant="warning">
                  <ShieldAlertIcon className="size-4" />
                  <AlertTitle>Capability approval required</AlertTitle>
                  <AlertDescription className="mt-1.5 space-y-3">
                    <p className="text-xs leading-relaxed">
                      This widget declares privileged capabilities bound to code digest{" "}
                      <code className="rounded bg-background/50 px-1 py-0.5 font-mono text-2xs">
                        {widget.codeDigest.slice(0, 12)}
                      </code>
                      . Any code edit invalidates approval until reviewed again.
                    </p>

                    {capabilityChips.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {capabilityChips.map((chip) => (
                          <Badge
                            key={chip.key}
                            variant={chip.variant === "secondary" ? "outline" : chip.variant}
                            size="sm"
                            className="font-mono"
                          >
                            {chip.label}
                          </Badge>
                        ))}
                      </div>
                    ) : null}

                    <div>
                      {reqApproval.needsTerminalOperate ? (
                        <Button size="xs" disabled={busy} onClick={() => void handleApprove(true)}>
                          <ShieldCheckIcon className="size-3.5" />
                          <span>Approve capabilities + exec</span>
                        </Button>
                      ) : (
                        <Button size="xs" disabled={busy} onClick={() => void handleApprove(false)}>
                          <ShieldCheckIcon className="size-3.5" />
                          <span>Approve capabilities</span>
                        </Button>
                      )}
                    </div>
                  </AlertDescription>
                </Alert>
              ) : null}

              {/* TAB 1: Preview */}
              {activeTab === "preview" ? (
                <div className="space-y-6">
                  <div className="flex flex-wrap items-center justify-between gap-3 px-3 sm:px-4">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-medium text-muted-foreground">Size</span>
                      <ToggleGroup
                        variant="segmented"
                        value={[previewSize]}
                        onValueChange={(vals) => {
                          const next = vals[0] as WidgetSize | undefined;
                          if (next) handlePreviewSizeChange(next);
                        }}
                      >
                        {WIDGET_SIZE_ORDER.map((sz) => (
                          <Toggle key={sz} value={sz} variant="segmented" size="segmented">
                            {WIDGET_SIZE_SHORT[sz]}
                          </Toggle>
                        ))}
                      </ToggleGroup>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground tabular-nums">
                      {showingFallbackSize && widgetSnapshot ? (
                        <div className="flex items-center gap-1.5">
                          <Badge variant="outline" size="sm">
                            Cached from {WIDGET_SIZE_SHORT[widgetSnapshot.size]}
                          </Badge>
                          <Button
                            size="xs"
                            variant="ghost-muted"
                            disabled={busy || isBuilding}
                            onClick={() => void handleRefreshForSize(previewSize)}
                          >
                            <RefreshCwIcon className="size-3" />
                            <span>Refresh for {WIDGET_SIZE_SHORT[previewSize]}</span>
                          </Button>
                        </div>
                      ) : null}

                      {widget.manifest ? (
                        <span className="inline-flex items-center gap-1.5">
                          <ClockIcon className="size-3.5" />
                          <span>{formatRefreshInterval(widget.manifest.refreshSeconds)}</span>
                        </span>
                      ) : null}

                      {widgetSnapshot ? (
                        <span>
                          Refreshed {relativeTime(widgetSnapshot.refreshedAt, nowMs)} ·{" "}
                          {widgetSnapshot.durationMs}ms
                        </span>
                      ) : null}

                      {widget.gitCommitSha ? (
                        <span className="inline-flex items-center gap-1 font-mono text-2xs">
                          <GitCommitHorizontalIcon className="size-3.5" />
                          <span>{widget.gitCommitSha.slice(0, 7)}</span>
                        </span>
                      ) : null}
                    </div>
                  </div>

                  {/* Preview stage */}
                  <div className="rounded-xl border border-border/60 bg-card p-6">
                    <div className={cn("@container/tile min-w-0", previewWidthClass(previewSize))}>
                      <header className="mb-3 flex h-7 items-center gap-2">
                        <PuzzleIcon className="size-3.5 shrink-0 text-muted-foreground" />
                        <h2 className="truncate text-sm font-medium text-foreground">{title}</h2>
                      </header>
                      {renderCustomPreviewBody()}
                    </div>
                  </div>

                  {/* Stacked SettingsSection groups */}
                  <div className="space-y-6">
                    {/* Checks */}
                    <SettingsSection
                      title="Checks"
                      headerAction={
                        <Button
                          size="xs"
                          variant="ghost-muted"
                          disabled={busy || isBuilding}
                          onClick={() => void handleCheck()}
                        >
                          <CheckCircle2Icon className="size-3" />
                          <span>{checkResult ? "Re-run check" : "Run check"}</span>
                        </Button>
                      }
                    >
                      {checkResult ? (
                        <>
                          <div className="flex items-center justify-between gap-3 px-4 py-3 text-xs">
                            <span className="inline-flex items-center gap-2 font-medium text-foreground">
                              {checkResult.ok ? (
                                <CheckIcon className="size-3.5 text-success" />
                              ) : (
                                <AlertTriangleIcon className="size-3.5 text-destructive" />
                              )}
                              <span>Sizes validated</span>
                            </span>
                            <span className="text-muted-foreground">
                              {checkResult.sizesChecked.length > 0
                                ? checkResult.sizesChecked
                                    .map((s) => WIDGET_SIZE_SHORT[s])
                                    .join(", ")
                                : "None passed"}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-3 px-4 py-3 text-xs">
                            <span className="inline-flex items-center gap-2 font-medium text-foreground">
                              {checkResult.warnings.length === 0 ? (
                                <CheckIcon className="size-3.5 text-success" />
                              ) : (
                                <ShieldAlertIcon className="size-3.5 text-warning" />
                              )}
                              <span>Capability gates</span>
                            </span>
                            <span className="text-muted-foreground">
                              {checkResult.warnings.length === 0
                                ? "No approval gates"
                                : `${checkResult.warnings.length} warning${checkResult.warnings.length === 1 ? "" : "s"}`}
                            </span>
                          </div>
                          {checkResult.errors.length > 0 ? (
                            <div className="px-4 py-3">
                              <Alert variant="error" size="compact">
                                <AlertTitle>Validation errors</AlertTitle>
                                <AlertDescription>
                                  <ul className="list-disc space-y-0.5 pl-4">
                                    {checkResult.errors.map((errText) => (
                                      <li key={errText}>{errText}</li>
                                    ))}
                                  </ul>
                                </AlertDescription>
                              </Alert>
                            </div>
                          ) : null}
                          {checkResult.warnings.length > 0 ? (
                            <div className="px-4 py-3">
                              <Alert variant="warning" size="compact">
                                <AlertTitle>Notes</AlertTitle>
                                <AlertDescription>
                                  <ul className="list-disc space-y-0.5 pl-4">
                                    {checkResult.warnings.map((warnText) => (
                                      <li key={warnText}>{warnText}</li>
                                    ))}
                                  </ul>
                                </AlertDescription>
                              </Alert>
                            </div>
                          ) : null}
                        </>
                      ) : (
                        <div className="px-4 py-3.5 text-xs text-muted-foreground">
                          {isBuilding
                            ? "Static and runtime checks will run automatically once the widget builder finishes."
                            : `Dry-run this widget across ${widget.manifest?.sizes.map((s) => WIDGET_SIZE_SHORT[s]).join(", ") ?? "all sizes"} to verify its manifest, output schema, and sandbox limits.`}
                        </div>
                      )}
                    </SettingsSection>

                    {/* Declared capabilities */}
                    <SettingsSection
                      title="Declared capabilities"
                      headerAction={
                        widget.codeDigest ? (
                          <span className="font-mono text-2xs text-muted-foreground">
                            {widget.codeDigest.slice(0, 8)}
                          </span>
                        ) : null
                      }
                    >
                      <div className="space-y-3 px-4 py-3.5">
                        {capabilityChips.length > 0 ? (
                          <>
                            <div className="flex flex-wrap gap-1.5">
                              {capabilityChips.map((chip) => (
                                <Badge
                                  key={chip.key}
                                  variant={chip.variant === "secondary" ? "outline" : chip.variant}
                                  size="sm"
                                  className="font-mono"
                                >
                                  {chip.label}
                                </Badge>
                              ))}
                            </div>
                            <p className="text-xs text-muted-foreground">
                              {activeApproval
                                ? `Approved ${relativeTime(activeApproval.approvedAt, nowMs)}${activeApproval.codeDigest ? ` for ${activeApproval.codeDigest.slice(0, 8)}` : ""}.`
                                : reqApproval?.bindsCodeDigest
                                  ? "Requires explicit approval before sandbox execution."
                                  : "Read-only local capabilities, no approval gate required."}
                            </p>
                          </>
                        ) : (
                          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                            <ShieldCheckIcon className="size-3.5 text-success" />
                            <span>
                              {isBuilding
                                ? "Capabilities will appear here once widget.json is written."
                                : "Pure static widget, no capabilities requested."}
                            </span>
                          </p>
                        )}
                      </div>
                    </SettingsSection>

                    {/* Shown on */}
                    <SettingsSection
                      title="Shown on"
                      headerAction={
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {placements.length} {placements.length === 1 ? "board" : "boards"}
                        </span>
                      }
                    >
                      {placements.length === 0 ? (
                        <div className="px-4 py-3.5 text-xs text-muted-foreground">
                          {isBuilding && pendingBoardLabel
                            ? `Will be placed on ${pendingBoardLabel} automatically once the build completes.`
                            : 'Not placed on any board yet. Use "Add to board" above to place it on Home or a project board.'}
                        </div>
                      ) : (
                        placements.map(({ bw, board, project }) => (
                          <Button
                            key={bw.id}
                            variant="ghost"
                            size="multiline"
                            className="w-full justify-between rounded-none border-0 px-4 py-3 text-left text-xs font-normal first:rounded-t-xl last:rounded-b-xl before:rounded-none"
                            onClick={() => navigateToBoard(board, project)}
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              {project ? (
                                <ProjectMonogram
                                  name={project.name}
                                  color={project.color}
                                  size="xs"
                                />
                              ) : (
                                <LayoutGridIcon className="size-3.5 shrink-0 text-muted-foreground" />
                              )}
                              <span className="truncate text-sm font-medium text-foreground">
                                {project
                                  ? `${project.name} · ${board.title}`
                                  : `Home · ${board.title}`}
                              </span>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              {bw.hidden ? (
                                <Badge variant="outline" size="sm">
                                  Hidden
                                </Badge>
                              ) : null}
                              <Badge variant="secondary" size="sm">
                                {WIDGET_SIZE_SHORT[bw.size]}
                              </Badge>
                            </div>
                          </Button>
                        ))
                      )}
                    </SettingsSection>
                  </div>
                </div>
              ) : null}

              {/* TAB 2: Data */}
              {activeTab === "data" ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground tabular-nums">
                      {widgetSnapshot ? (
                        <>
                          <span>Refreshed {relativeTime(widgetSnapshot.refreshedAt, nowMs)}</span>
                          <span>·</span>
                          <span>Size {WIDGET_SIZE_SHORT[widgetSnapshot.size]}</span>
                          <span>·</span>
                          <span>Duration {widgetSnapshot.durationMs}ms</span>
                        </>
                      ) : (
                        <span>No snapshot recorded yet</span>
                      )}
                    </div>

                    <Button size="xs" variant="outline" onClick={() => void handleCopyJson()}>
                      <CopyIcon className="size-3.5" />
                      <span>Copy JSON</span>
                    </Button>
                  </div>

                  <pre className="max-h-[540px] overflow-auto rounded-xl border border-border bg-code p-4 font-mono text-xs leading-relaxed text-foreground">
                    {dataJsonText}
                  </pre>
                </div>
              ) : null}

              {/* TAB 3: Code */}
              {activeTab === "code" ? (
                filesLoading ? (
                  <div className="space-y-3">
                    <Skeleton className="h-8 w-56 rounded-lg" />
                    <Skeleton className="h-96 w-full rounded-xl" />
                  </div>
                ) : fileNames.length === 0 && isBuilding ? (
                  <SettingsGroup>
                    <div className="flex items-center gap-2.5 px-4 py-5 text-xs text-muted-foreground">
                      <Spinner size="xs" />
                      <span>
                        Waiting for the builder thread to save the initial widget source files…
                      </span>
                    </div>
                  </SettingsGroup>
                ) : (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <ToggleGroup
                        variant="segmented"
                        aria-label="Widget source files"
                        value={[activeFile]}
                        onValueChange={(vals) => {
                          const next = vals[0];
                          if (next) setActiveFile(next);
                        }}
                      >
                        {fileNames.map((fileName) => {
                          const dirty = files[fileName] !== savedFiles[fileName];
                          return (
                            <Toggle
                              key={fileName}
                              value={fileName}
                              variant="segmented"
                              size="segmented"
                              className="font-mono"
                            >
                              <span>{fileName}</span>
                              {dirty ? (
                                <span className="size-1.5 rounded-full bg-warning" />
                              ) : null}
                            </Toggle>
                          );
                        })}
                      </ToggleGroup>

                      <ToggleGroup
                        variant="segmented"
                        value={[codeLayout]}
                        onValueChange={(vals) => {
                          const next = vals[0] as "editor" | "split" | undefined;
                          if (next) setCodeLayout(next);
                        }}
                      >
                        <Toggle value="editor" variant="segmented" size="segmented">
                          <Code2Icon className="size-3.5" />
                          <span>Editor</span>
                        </Toggle>
                        <Toggle value="split" variant="segmented" size="segmented">
                          <Columns2Icon className="size-3.5" />
                          <span>Split with Preview</span>
                        </Toggle>
                      </ToggleGroup>
                    </div>

                    <div
                      className={cn(
                        "grid gap-5",
                        codeLayout === "split" ? "lg:grid-cols-2" : "grid-cols-1",
                      )}
                    >
                      <div className="space-y-3">
                        <Textarea
                          spellCheck={false}
                          aria-label={`Source code for ${activeFile}`}
                          className="bg-code [&_textarea]:[field-sizing:fixed] [&_textarea]:h-[460px] [&_textarea]:overflow-y-auto [&_textarea]:font-mono [&_textarea]:text-xs [&_textarea]:leading-relaxed"
                          value={files[activeFile] ?? ""}
                          onChange={(e) =>
                            setFiles((prev) => ({ ...prev, [activeFile]: e.target.value }))
                          }
                          onKeyDown={handleCodeEditorKeyDown}
                        />

                        <div className="flex flex-wrap items-center gap-2">
                          <Input
                            size="compact"
                            className="min-w-[200px] flex-1"
                            placeholder="Commit message (saved to widget git repo)"
                            value={commitMessage}
                            onChange={(e) => setCommitMessage(e.target.value)}
                            onKeyDown={(e) => {
                              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                                e.preventDefault();
                                if (hasUnsavedChanges && !busy) void handleSave(true);
                              } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                                e.preventDefault();
                                if (hasUnsavedChanges && !busy) void handleSave(false);
                              }
                            }}
                          />
                          <Button
                            size="compact"
                            variant="ghost-muted"
                            disabled={!hasUnsavedChanges || busy}
                            onClick={handleDiscardChanges}
                          >
                            <Undo2Icon className="size-3.5" />
                            <span>Discard</span>
                          </Button>
                          <Button
                            size="compact"
                            variant="outline"
                            disabled={!hasUnsavedChanges || busy}
                            onClick={() => void handleSave(false)}
                          >
                            <SaveIcon className="size-3.5" />
                            <span>Save</span>
                          </Button>
                          <Button
                            size="compact"
                            disabled={!hasUnsavedChanges || busy}
                            onClick={() => void handleSave(true)}
                          >
                            {busy ? <Spinner size="xs" /> : <PlayIcon className="size-3.5" />}
                            <span>Save &amp; Run</span>
                          </Button>
                        </div>
                      </div>

                      {codeLayout === "split" ? (
                        <div className="flex flex-col rounded-xl border border-border/60 bg-card p-5">
                          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-medium text-muted-foreground">
                                Live preview ({WIDGET_SIZE_SHORT[previewSize]})
                              </span>
                              {hasUnsavedChanges ? (
                                <Badge variant="warning" size="sm">
                                  Unsaved changes
                                </Badge>
                              ) : null}
                            </div>
                            <ToggleGroup
                              variant="segmented"
                              value={[previewSize]}
                              onValueChange={(vals) => {
                                const next = vals[0] as WidgetSize | undefined;
                                if (next) handlePreviewSizeChange(next);
                              }}
                            >
                              {WIDGET_SIZE_ORDER.map((sz) => (
                                <Toggle key={sz} value={sz} variant="segmented" size="segmented">
                                  {WIDGET_SIZE_SHORT[sz]}
                                </Toggle>
                              ))}
                            </ToggleGroup>
                          </div>
                          <div className="flex flex-1 items-start justify-start overflow-x-auto">
                            <div
                              className={cn(
                                "@container/tile w-full min-w-0",
                                splitPreviewWidthClass(previewSize),
                              )}
                            >
                              {renderCustomPreviewBody()}
                            </div>
                          </div>
                        </div>
                      ) : null}
                    </div>

                    {/* Collapsible SDK Reference */}
                    <Collapsible open={sdkRefOpen} onOpenChange={setSdkRefOpen}>
                      <CollapsibleTrigger className="flex w-full items-center justify-between rounded-xl border border-border bg-card px-4 py-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
                        <span className="inline-flex items-center gap-2">
                          <BookOpenIcon className="size-3.5" />
                          <span>Widget SDK Reference (@echo/widget-sdk)</span>
                        </span>
                        <ChevronDownIcon
                          className={cn(
                            "size-3.5 transition-transform duration-150",
                            sdkRefOpen && "rotate-180",
                          )}
                        />
                      </CollapsibleTrigger>
                      <CollapsiblePanel>
                        <div className="mt-2 grid gap-4 rounded-xl border border-border bg-card p-4 text-xs md:grid-cols-2">
                          <div className="space-y-2">
                            <h4 className="font-medium text-foreground">Entry &amp; Context</h4>
                            <pre className="overflow-x-auto rounded-lg border border-border bg-code p-3 font-mono text-2xs leading-relaxed text-foreground">
{`import { defineWidget, ui, nav } from "@echo/widget-sdk";

export default defineWidget({
  async read(ctx) {
    // ctx.now, ctx.size ("s" | "l" | "xl"), ctx.config
    // ctx.echo.* (requires capabilities.echoRead)
    // ctx.t3.*   (requires capabilities.t3Read)
    // ctx.http.get(url, headers) (allowlisted in widget.json)
    // ctx.mcp.call(server, tool, args) (allowlisted in widget.json)
    // ctx.exec.run(command, args) (requires exec approval)
    return { updatedAt: ctx.now };
  },
  render(data, { size }) {
    return ui.row([
      ui.stat("OK", size === "s" ? "Healthy" : "All systems ready"),
    ]);
  },
});`}
                            </pre>
                          </div>

                          <div className="space-y-3">
                            <div className="space-y-1">
                              <h4 className="font-medium text-foreground">
                                Context APIs (capabilities in widget.json)
                              </h4>
                              <ul className="space-y-1 font-mono text-2xs text-muted-foreground">
                                <li>
                                  <span className="text-foreground">ctx.echo</span>: projects(),
                                  goals(), checks(), actions(), getState()
                                </li>
                                <li>
                                  <span className="text-foreground">ctx.t3</span>: threads(),
                                  pullRequests(), issues(), usage(), environments(), getState()
                                </li>
                                <li>
                                  <span className="text-foreground">ctx.http</span>: get(url,
                                  headers) / getJson(url) / getText(url)
                                </li>
                                <li>
                                  <span className="text-foreground">ctx.mcp</span>: call(server,
                                  tool, args)
                                </li>
                                <li>
                                  <span className="text-foreground">ctx.exec</span>: run(command,
                                  args)
                                </li>
                              </ul>
                            </div>

                            <div className="space-y-1">
                              <h4 className="font-medium text-foreground">UI Blocks (ui.*)</h4>
                              <p className="font-mono text-2xs leading-relaxed text-muted-foreground">
                                stack · row · stat · kv · list · table · timeline · chart · progress
                                · audio · badge · alert · empty · button
                              </p>
                            </div>

                            <div className="space-y-1">
                              <h4 className="font-medium text-foreground">
                                Navigation Actions (nav.*)
                              </h4>
                              <p className="font-mono text-2xs leading-relaxed text-muted-foreground">
                                openThread · openAction · openGoal · openUrl (http/https only) ·
                                refresh · askOrchestrator
                              </p>
                            </div>

                            <div className="space-y-1">
                              <h4 className="font-medium text-foreground">Shortcuts</h4>
                              <p className="text-2xs text-muted-foreground">
                                Cmd/Ctrl+S saves to git · Cmd/Ctrl+Enter saves &amp; runs preview
                              </p>
                            </div>
                          </div>
                        </div>
                      </CollapsiblePanel>
                    </Collapsible>
                  </div>
                )
              ) : null}

              {/* TAB 4: History */}
              {activeTab === "history" ? (
                filesLoading ? (
                  <div className="space-y-2">
                    <Skeleton className="h-14 w-full rounded-xl" />
                    <Skeleton className="h-14 w-full rounded-xl" />
                  </div>
                ) : history.length === 0 ? (
                  <SettingsGroup>
                    <div className="px-4 py-5 text-xs text-muted-foreground">
                      {isBuilding
                        ? "Commits will appear here once the widget builder saves its first version."
                        : "No git commits recorded for this widget yet. Save a change in the Code tab to create a version."}
                    </div>
                  </SettingsGroup>
                ) : (
                  <SettingsGroup>
                    {history.map((entry, idx) => {
                      const isHead =
                        widget.gitCommitSha !== null
                          ? entry.commitSha === widget.gitCommitSha
                          : idx === 0;
                      return (
                        <div
                          key={entry.commitSha}
                          className="flex flex-wrap items-center gap-3 px-4 py-3 text-xs"
                        >
                          <code className="w-16 shrink-0 font-mono text-xs font-medium text-warning-foreground tabular-nums">
                            {entry.commitSha.slice(0, 7)}
                          </code>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-foreground">
                              {entry.message}
                            </p>
                            <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                              {formatShortDate(entry.at)} · {relativeTime(entry.at, nowMs)}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            {isHead ? (
                              <Badge variant="success" size="sm">
                                In use
                              </Badge>
                            ) : (
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={busy}
                                onClick={() => void handleRestoreCommit(entry.commitSha)}
                              >
                                <RotateCcwIcon className="size-3" />
                                <span>Restore</span>
                              </Button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </SettingsGroup>
                )
              ) : null}
            </WorkspacePageContainer>
          </ScrollArea>
        </div>

        {/* Right pane: Dedicated Widget Builder Thread sharing the single h-12 top rail */}
        {builderOpen ? (
          <aside
            ref={builderPaneRef}
            aria-label="Widget builder"
            data-side-chat-pane={builderThreadId ?? `widget-builder-${slug}`}
            onPointerDownCapture={markBuilderFocus}
            onFocusCapture={markBuilderFocus}
            className="flex w-[340px] shrink-0 flex-col overflow-hidden border-s border-border bg-background text-foreground max-md:absolute max-md:inset-0 max-md:z-20 max-md:w-full max-md:border-s-0 lg:w-[380px]"
          >
            <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b bg-background ps-4 pe-2 text-foreground">
              <div className="flex min-w-0 items-center gap-2">
                <SparklesIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate text-[13px] font-medium text-foreground">
                  Widget builder
                </span>
                {isBuilderRunning ? (
                  <Spinner size="xs" className="shrink-0 text-muted-foreground" />
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <SharedTooltipTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost-muted"
                      size="icon-sm"
                      aria-label="Hide widget builder"
                      onClick={() => setBuilderOpen(false)}
                    />
                  }
                  label="Hide widget builder"
                  side="bottom"
                >
                  <PanelRightCloseIcon className="size-4" />
                </SharedTooltipTrigger>
                {settingsChrome?.renderCloseButton()}
              </div>
            </header>

            <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-background text-foreground">
              {builderThreadRef !== null &&
              builderThreadShell !== null &&
              masterEnvId !== null &&
              builderThreadId !== null ? (
                <div
                  data-side-chat-pane={builderThreadId}
                  data-echo-orchestrator-chat=""
                  data-echo-widget-builder-chat=""
                  data-echo-locked-composer=""
                  className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background text-foreground [&_.chat-composer-lane]:!px-3 [&_.messages-timeline-scroll]:!px-3"
                >
                  <BackgroundThreadContext value>
                    <ComposerHandleContext value={null}>
                      <ChatView
                        key={`${masterEnvId}:${builderThreadId}`}
                        environmentId={masterEnvId}
                        threadId={builderThreadId}
                        routeKind="server"
                        embedded={{
                          hostRef: builderThreadRef,
                          openToolDiff: () => {},
                          runShellCommand: () => {},
                        }}
                      />
                    </ComposerHandleContext>
                  </BackgroundThreadContext>
                </div>
              ) : status === "unavailable" || builderEnsureError !== null ? (
                <div className="flex flex-1 flex-col items-center justify-center bg-background px-5 py-6 text-center text-foreground">
                  <AlertCircleIcon className="size-5 text-destructive-foreground" />
                  <h3 className="mt-3 text-sm font-medium text-foreground">
                    {status === "unavailable"
                      ? "Echo Master is offline"
                      : "Could not open widget builder"}
                  </h3>
                  <p className="mt-1 max-w-[30ch] text-xs leading-relaxed text-pretty text-muted-foreground">
                    {status === "unavailable"
                      ? (error ?? "Reconnect to Master to open this widget's builder thread.")
                      : builderEnsureError}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="mt-4"
                    onClick={() => {
                      if (status === "unavailable") {
                        void retryConnection();
                      } else {
                        setBuilderEnsureError(null);
                      }
                    }}
                  >
                    <RefreshCwIcon className="size-3.5" />
                    <span>Retry</span>
                  </Button>
                </div>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 bg-background px-5 py-6 text-center text-foreground">
                  <EchoMark size={30} working />
                  <div className="inline-flex items-center gap-2 text-xs text-muted-foreground">
                    <Spinner size="xs" />
                    <span>Preparing widget builder…</span>
                  </div>
                </div>
              )}
            </div>
          </aside>
        ) : null}
      </div>

      {/* Delete custom widget confirmation */}
      <AlertDialog
        open={deleteDialogOpen}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteDialogOpen(false);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete widget &ldquo;{title}&rdquo;?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently removes the custom widget, its local files, and all placements on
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
              onClick={() => void handleDeleteWidget()}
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
