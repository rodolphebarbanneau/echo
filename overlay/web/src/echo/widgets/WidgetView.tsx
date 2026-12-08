import { selectWidgetApproval } from "@echo/client-runtime/state/widgets";
import {
  ECHO_RPC_METHODS,
  capabilitiesRequireApproval,
  type BuiltinWidgetSlug,
  type WidgetCapabilities,
  type WidgetCheckResult,
  type WidgetHistoryEntry,
  type WidgetSize,
  type WidgetSlug,
} from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowUpIcon,
  CheckCircle2Icon,
  ClockIcon,
  Code2Icon,
  Columns2Icon,
  CopyIcon,
  DatabaseIcon,
  DownloadIcon,
  EyeIcon,
  GitCommitHorizontalIcon,
  HistoryIcon,
  LayoutGridIcon,
  PlayIcon,
  PuzzleIcon,
  RotateCcwIcon,
  SaveIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SparklesIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useEcho } from "../EchoProvider";
import {
  WIDGET_SIZE_ORDER,
  WIDGET_SIZE_SHORT,
} from "../boards/BoardView.logic";
import {
  BUILTIN_WIDGET_META,
  BUILTIN_WIDGET_TITLES,
  BuiltinWidgetContent,
  BuiltinWidgetIcon,
} from "../boards/BuiltinWidgets";
import {
  ProjectMonogram,
  formatShortDate,
  relativeTime,
} from "../components/EchoBrand";
import { EchoPageHeader } from "../components/EchoPageHeader";
import { useOrchestratorPanelStore } from "../stores/orchestratorPanelStore";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Input,
  ScrollArea,
  SidebarInset,
  Spinner,
  Textarea,
  Toggle,
  ToggleGroup,
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
  cn,
  toastManager,
} from "../t3";
import { WidgetBlockRenderer } from "./WidgetBlockRenderer";

type StudioTab = "preview" | "data" | "code" | "history";

interface CapabilityChip {
  readonly key: string;
  readonly label: string;
  readonly variant: "secondary" | "warning" | "error";
}

function extractCapabilityChips(caps: WidgetCapabilities | undefined): ReadonlyArray<CapabilityChip> {
  if (!caps) return [];
  const chips: Array<CapabilityChip> = [];
  if (caps.t3Read) {
    chips.push({ key: "t3Read", label: "t3Read", variant: "secondary" });
  }
  if (caps.echoRead) {
    chips.push({ key: "echoRead", label: "echoRead", variant: "secondary" });
  }
  for (const url of caps.http ?? []) {
    let host = url;
    try {
      host = new URL(url).host;
    } catch {
      // Keep original URL string
    }
    chips.push({ key: `http:${url}`, label: `http: ${host}`, variant: "warning" });
  }
  for (const mcp of caps.mcp ?? []) {
    chips.push({
      key: `mcp:${mcp.server}:${mcp.tool}`,
      label: `mcp: ${mcp.server}.${mcp.tool}`,
      variant: "warning",
    });
  }
  for (const exec of caps.exec ?? []) {
    chips.push({
      key: `exec:${exec.command}`,
      label: `exec: ${exec.command}`,
      variant: "error",
    });
  }
  return chips;
}

function formatRefreshInterval(seconds: number): string {
  if (seconds < 60) return `Every ${seconds}s`;
  const mins = Math.round(seconds / 60);
  if (mins < 60) return `Every ${mins}m`;
  const hrs = Math.round(mins / 60);
  return `Every ${hrs}h`;
}

function previewStageSpanClass(size: WidgetSize): string {
  switch (size) {
    case "s":
      return "col-span-12 @min-[620px]/studio-stage:col-span-6 @min-[1000px]/studio-stage:col-span-3";
    case "l":
      return "col-span-12 @min-[800px]/studio-stage:col-span-6";
    case "xl":
      return "col-span-12";
  }
}

/**
 * 4-Tab Widget Studio (`/echo/widgets/$slug`, Spec 8.3, 8.4).
 * Live preview across S / L / XL, snapshot Data JSON viewer, source Code editor with git commit
 * and Split Preview mode, Git History with one-click Restore, capability approval, and
 * docked "Describe a change..." prompt bar.
 */
export function WidgetView({ slug }: { readonly slug: WidgetSlug }) {
  const { state, rpc, mutate, refreshSnapshot } = useEcho();
  const navigate = useNavigate();

  const [activeTab, setActiveTab] = useState<StudioTab>("preview");
  const [files, setFiles] = useState<Record<string, string>>({});
  const [savedFiles, setSavedFiles] = useState<Record<string, string>>({});
  const [activeFile, setActiveFile] = useState("widget.tsx");
  const [codeLayout, setCodeLayout] = useState<"editor" | "split">("editor");
  const [commitMessage, setCommitMessage] = useState("");
  const [history, setHistory] = useState<ReadonlyArray<WidgetHistoryEntry>>([]);
  const [checkResult, setCheckResult] = useState<WidgetCheckResult | null>(null);
  const [previewSize, setPreviewSize] = useState<WidgetSize>("l");
  const [changePrompt, setChangePrompt] = useState("");
  const [busy, setBusy] = useState(false);

  const widget = [...state.widgets.values()].find((w) => w.slug === slug) ?? null;
  const widgetSnapshot = widget
    ? ([...state.widgetSnapshots.values()].find(
        (s) => s.widgetId === widget.id && s.size === previewSize,
      ) ??
      [...state.widgetSnapshots.values()].find((s) => s.widgetId === widget.id) ??
      null)
    : null;

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const [loadedFiles, loadedHistory] = await Promise.all([
          rpc<Record<string, string>>(ECHO_RPC_METHODS.widgetsReadFiles, { slug }),
          rpc<ReadonlyArray<WidgetHistoryEntry>>(ECHO_RPC_METHODS.widgetsListHistory, { slug }),
        ]);
        if (!active) return;
        setFiles(loadedFiles);
        setSavedFiles(loadedFiles);
        setHistory(loadedHistory);
        const preferred =
          Object.keys(loadedFiles).find((k) => k === "widget.tsx" || k === "widget.ts") ??
          Object.keys(loadedFiles).find((k) => k.startsWith("widget.")) ??
          Object.keys(loadedFiles)[0];
        if (preferred) setActiveFile(preferred);
      } catch {
        // Built-in widgets have no local git files
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [slug]);

  if (!widget) {
    return (
      <SidebarInset className="flex h-dvh min-h-0 flex-1 flex-col overflow-hidden bg-background">
        <EchoPageHeader
          left={
            <WorkspaceBreadcrumb ariaLabel="Widget studio breadcrumb">
              <WorkspaceBreadcrumbItem>
                <button
                  type="button"
                  className="cursor-pointer transition-colors hover:text-foreground"
                  onClick={() => void navigate({ to: "/echo/board" })}
                >
                  Boards
                </button>
              </WorkspaceBreadcrumbItem>
              <WorkspaceBreadcrumbSeparator />
              <WorkspaceBreadcrumbItem>
                <WorkspaceBreadcrumbText>Widgets</WorkspaceBreadcrumbText>
              </WorkspaceBreadcrumbItem>
              <WorkspaceBreadcrumbSeparator />
              <WorkspaceBreadcrumbItem current>
                <WorkspaceBreadcrumbText>{slug}</WorkspaceBreadcrumbText>
              </WorkspaceBreadcrumbItem>
            </WorkspaceBreadcrumb>
          }
        />
        <div className="flex flex-1 items-center justify-center p-6">
          <Empty>
            <EmptyHeader>
              <EmptyTitle>Widget not found</EmptyTitle>
              <EmptyDescription>
                No widget with slug &ldquo;{slug}&rdquo; exists in this Echo workspace.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </div>
      </SidebarInset>
    );
  }

  const isCustom = widget.kind === "custom";
  const builtinSlug = !isCustom ? (widget.slug as BuiltinWidgetSlug) : null;
  const title = isCustom
    ? (widget.manifest?.title ?? widget.slug)
    : builtinSlug
      ? (BUILTIN_WIDGET_TITLES[builtinSlug] ?? widget.slug)
      : widget.slug;
  const effectiveTab: StudioTab =
    !isCustom && (activeTab === "code" || activeTab === "history") ? "preview" : activeTab;

  const reqApproval = widget.manifest
    ? capabilitiesRequireApproval(widget.manifest.capabilities)
    : null;
  const capabilityChips = extractCapabilityChips(widget.manifest?.capabilities);
  const activeApproval = selectWidgetApproval(state, widget.id);

  // Find every board where this widget is placed
  const placements = [...state.boardWidgets.values()].flatMap((bw) => {
    const board = state.boards.get(bw.boardId);
    if (bw.widgetId !== widget.id || !board) return [];
    const project = board.echoProjectId
      ? (state.projects.get(board.echoProjectId) ?? null)
      : null;
    return [{ bw, board, project }];
  });

  const fileNames = Object.keys(files).sort((a, b) => {
    if (a.startsWith("widget.t")) return -1;
    if (b.startsWith("widget.t")) return 1;
    if (a === "widget.json") return -1;
    if (b === "widget.json") return 1;
    return a.localeCompare(b);
  });
  const hasUnsavedChanges = fileNames.some((name) => files[name] !== savedFiles[name]);

  const statusBadge =
    widget.status === "ok"
      ? { label: "ok", variant: "success" as const }
      : widget.status === "needs_approval"
        ? { label: "needs_approval", variant: "warning" as const }
        : widget.status === "invalid"
          ? { label: "error", variant: "error" as const }
          : { label: "disabled", variant: "secondary" as const };

  const handleSave = async () => {
    if (!isCustom || busy) return;
    setBusy(true);
    try {
      await mutate(ECHO_RPC_METHODS.widgetsSaveFiles, {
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
      toastManager.add({ title: "Saved & committed to widget repo", type: "success" });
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

  const handleCheck = async () => {
    if (busy) return;
    if (!isCustom) {
      toastManager.add({
        title: "Built-in widget valid across S, L, and XL",
        type: "success",
      });
      return;
    }
    setBusy(true);
    try {
      const res = await rpc<WidgetCheckResult>(ECHO_RPC_METHODS.widgetsCheck, { slug });
      setCheckResult(res);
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

  const handleRefresh = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (isCustom) {
        await mutate(ECHO_RPC_METHODS.widgetsRefresh, {
          widgetId: widget.id,
          size: previewSize,
        });
      } else {
        await refreshSnapshot();
      }
      toastManager.add({ title: "Widget refreshed", type: "success" });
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

  const handleExport = async () => {
    try {
      const res = await rpc<{ readonly fileName: string; readonly zipBase64: string }>(
        ECHO_RPC_METHODS.widgetsExport,
        { slug },
      );
      const bytes = Uint8Array.from(atob(res.zipBase64), (c) => c.charCodeAt(0));
      const blob = new Blob([bytes], { type: "application/zip" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = res.fileName;
      a.click();
      URL.revokeObjectURL(url);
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

  const handleDescribeChangeSubmit = () => {
    const trimmed = changePrompt.trim();
    if (!trimmed) return;
    useOrchestratorPanelStore
      .getState()
      .prefillPrompt(`Update custom widget "${title}" (${widget.slug}): ${trimmed}`);
    setChangePrompt("");
  };

  const dataJsonText = isCustom
    ? widgetSnapshot?.data !== undefined
      ? JSON.stringify(widgetSnapshot.data, null, 2)
      : JSON.stringify(
          {
            status: widget.status,
            note: "No snapshot data yet. Click Run to execute this widget in the sandbox.",
          },
          null,
          2,
        )
    : JSON.stringify(
        {
          widget: widget.slug,
          kind: "builtin",
          reactiveState: {
            revision: state.revision,
            projects: state.projects.size,
            goals: state.goals.size,
            openActions: [...state.actions.values()].filter((a) => a.status === "open").length,
            environments: state.environments.size,
          },
        },
        null,
        2,
      );

  const renderPreviewBody = () => {
    if (!isCustom && builtinSlug) {
      return (
        <BuiltinWidgetContent
          slug={builtinSlug}
          state={state}
          echoProjectId={null}
        />
      );
    }
    if (widgetSnapshot?.error) {
      return (
        <Alert variant="error" size="compact">
          <AlertTitle>Widget runtime error</AlertTitle>
          <AlertDescription>{widgetSnapshot.error}</AlertDescription>
        </Alert>
      );
    }
    if (widgetSnapshot?.tree) {
      return (
        <WidgetBlockRenderer
          node={widgetSnapshot.tree}
          onRefresh={() => void handleRefresh()}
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
        <Button size="xs" variant="outline" disabled={busy} onClick={() => void handleRefresh()}>
          <PlayIcon className="size-3" />
          <span>Run now</span>
        </Button>
      </div>
    );
  };

  return (
    <SidebarInset className="flex h-dvh min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <EchoPageHeader
        left={
          <div className="flex min-w-0 items-center gap-2.5">
            <WorkspaceBreadcrumb ariaLabel="Widget studio breadcrumb">
              <WorkspaceBreadcrumbItem>
                <button
                  type="button"
                  className="cursor-pointer transition-colors hover:text-foreground"
                  onClick={() => void navigate({ to: "/echo/board" })}
                >
                  Boards
                </button>
              </WorkspaceBreadcrumbItem>
              <WorkspaceBreadcrumbSeparator />
              <WorkspaceBreadcrumbItem>
                <WorkspaceBreadcrumbText>Widgets</WorkspaceBreadcrumbText>
              </WorkspaceBreadcrumbItem>
              <WorkspaceBreadcrumbSeparator />
              <WorkspaceBreadcrumbItem current>
                <WorkspaceBreadcrumbText>{title}</WorkspaceBreadcrumbText>
              </WorkspaceBreadcrumbItem>
            </WorkspaceBreadcrumb>
            <Badge variant={statusBadge.variant} size="sm">
              {statusBadge.label}
            </Badge>
          </div>
        }
        right={
          <div className="flex items-center gap-1">
            <Button
              variant="ghost-muted"
              size="xs"
              disabled={busy}
              onClick={() => void handleCheck()}
            >
              <CheckCircle2Icon className="size-3.5" />
              <span className="hidden sm:inline">Check</span>
            </Button>
            <Button
              variant="outline"
              size="xs"
              disabled={busy}
              onClick={() => void handleRefresh()}
            >
              {busy ? <Spinner size="xs" /> : <PlayIcon className="size-3.5" />}
              <span>Run</span>
            </Button>
            {isCustom ? (
              <Button
                variant="ghost-muted"
                size="xs"
                disabled={busy}
                onClick={() => void handleExport()}
              >
                <DownloadIcon className="size-3.5" />
                <span className="hidden md:inline">Export .zip</span>
              </Button>
            ) : null}
          </div>
        }
      />

      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto max-w-[1140px] space-y-6 px-5 pt-5 pb-12 sm:px-9">
          {/* 4-Tab Segmented Mode Bar + metadata */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <ToggleGroup
              variant="segmented"
              value={[effectiveTab]}
              onValueChange={(vals) => {
                const next = vals[0] as StudioTab | undefined;
                if (next) setActiveTab(next);
              }}
            >
              <Toggle value="preview">
                <EyeIcon className="size-3.5" />
                <span>Preview</span>
              </Toggle>
              <Toggle value="data">
                <DatabaseIcon className="size-3.5" />
                <span>Data</span>
              </Toggle>
              {isCustom ? (
                <>
                  <Toggle value="code">
                    <Code2Icon className="size-3.5" />
                    <span>Code</span>
                    {hasUnsavedChanges ? (
                      <span
                        aria-label="Unsaved changes"
                        className="size-1.5 rounded-full bg-warning"
                      />
                    ) : null}
                  </Toggle>
                  <Toggle value="history">
                    <HistoryIcon className="size-3.5" />
                    <span>History</span>
                    {history.length > 0 ? (
                      <span className="text-[11px] text-muted-foreground tabular-nums">
                        {history.length}
                      </span>
                    ) : null}
                  </Toggle>
                </>
              ) : null}
            </ToggleGroup>

            <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
              {widget.manifest ? (
                <span className="inline-flex items-center gap-1.5">
                  <ClockIcon className="size-3.5" />
                  <span>{formatRefreshInterval(widget.manifest.refreshSeconds)}</span>
                </span>
              ) : (
                <span>Reactive client state</span>
              )}
              {widget.gitCommitSha ? (
                <span className="inline-flex items-center gap-1 font-mono text-[11px]">
                  <GitCommitHorizontalIcon className="size-3.5" />
                  <span>{widget.gitCommitSha.slice(0, 7)}</span>
                </span>
              ) : null}
            </div>
          </div>

          {/* Capability approval banner */}
          {widget.status === "needs_approval" && reqApproval ? (
            <Alert variant="warning">
              <ShieldAlertIcon className="size-4" />
              <AlertTitle>Capability approval required</AlertTitle>
              <AlertDescription className="mt-1.5 space-y-3">
                <p className="text-xs leading-relaxed">
                  This widget declares privileged capabilities bound to code digest{" "}
                  <code className="rounded bg-background/50 px-1 py-0.5 font-mono text-[11px]">
                    {widget.codeDigest.slice(0, 12)}
                  </code>
                  . Any code edit invalidates approval until reviewed again.
                </p>

                {capabilityChips.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {capabilityChips.map((chip) => (
                      <Badge key={chip.key} variant={chip.variant} size="sm">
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

          {/* Check result banner */}
          {checkResult ? (
            <Alert variant={checkResult.ok ? "success" : "error"} size="compact">
              <AlertTitle>
                {checkResult.ok
                  ? `All sizes valid (${checkResult.sizesChecked.map((s) => s.toUpperCase()).join(", ")})`
                  : "Widget check failed"}
              </AlertTitle>
              {checkResult.errors.length > 0 || checkResult.warnings.length > 0 ? (
                <AlertDescription>
                  {[...checkResult.errors, ...checkResult.warnings].join(" · ")}
                </AlertDescription>
              ) : null}
            </Alert>
          ) : null}

          {/* TAB 1: Preview */}
          {effectiveTab === "preview" ? (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <span className="text-xs font-medium text-muted-foreground">Board size</span>
                  <ToggleGroup
                    variant="segmented"
                    value={[previewSize]}
                    onValueChange={(vals) => {
                      const next = vals[0] as WidgetSize | undefined;
                      if (next) setPreviewSize(next);
                    }}
                  >
                    {WIDGET_SIZE_ORDER.map((sz) => (
                      <Toggle key={sz} value={sz} className="px-2.5">
                        {WIDGET_SIZE_SHORT[sz]}
                      </Toggle>
                    ))}
                  </ToggleGroup>
                </div>

                {widgetSnapshot ? (
                  <div className="flex items-center gap-3 text-xs text-muted-foreground tabular-nums">
                    <span>Refreshed {relativeTime(widgetSnapshot.refreshedAt)}</span>
                    <span>·</span>
                    <span>{widgetSnapshot.durationMs}ms</span>
                  </div>
                ) : null}
              </div>

              {/* Real 12-column container-query preview stage */}
              <div className="rounded-2xl border border-border/80 bg-muted/20 p-5 @container/studio-stage sm:p-7">
                <div className="grid grid-cols-12">
                  <div
                    className={cn(
                      "rounded-2xl border border-border/70 bg-background p-5 transition-all",
                      previewStageSpanClass(previewSize),
                    )}
                  >
                    {!(builtinSlug && BUILTIN_WIDGET_META[builtinSlug]?.bare) ? (
                      <header className="mb-3 flex h-7 items-center gap-2">
                        {builtinSlug ? (
                          <BuiltinWidgetIcon slug={builtinSlug} />
                        ) : (
                          <PuzzleIcon className="size-3.5 shrink-0 text-muted-foreground" />
                        )}
                        <h2 className="truncate text-[13.5px] font-medium text-foreground">
                          {title}
                        </h2>
                      </header>
                    ) : null}
                    {renderPreviewBody()}
                  </div>
                </div>
              </div>

              {/* 2-column summary: Capabilities + Checks & Placements */}
              <div className="grid gap-6 md:grid-cols-2">
                <section className="space-y-3 rounded-xl border border-border bg-card/30 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-medium text-muted-foreground">
                      Declared capabilities
                    </h3>
                    {isCustom ? (
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {widget.codeDigest.slice(0, 8)}
                      </span>
                    ) : null}
                  </div>

                  {!isCustom ? (
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      Built into Echo. Reads reactive client state directly with zero sandbox
                      overhead and no external network access.
                    </p>
                  ) : capabilityChips.length > 0 ? (
                    <div className="space-y-3">
                      <div className="flex flex-wrap gap-1.5">
                        {capabilityChips.map((chip) => (
                          <Badge key={chip.key} variant={chip.variant} size="sm">
                            {chip.label}
                          </Badge>
                        ))}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {activeApproval
                          ? `Approved ${relativeTime(activeApproval.approvedAt)}${activeApproval.codeDigest ? ` for ${activeApproval.codeDigest.slice(0, 8)}` : ""}.`
                          : reqApproval?.bindsCodeDigest
                            ? "Requires explicit approval before sandbox execution."
                            : "Read-only local capabilities — no approval gate required."}
                      </p>
                    </div>
                  ) : (
                    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <ShieldCheckIcon className="size-3.5 text-success" />
                      <span>Pure static widget — no capabilities requested.</span>
                    </p>
                  )}
                </section>

                <section className="space-y-3 rounded-xl border border-border bg-card/30 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-medium text-muted-foreground">
                      Checks &amp; board placements
                    </h3>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {placements.length} {placements.length === 1 ? "board" : "boards"}
                    </span>
                  </div>

                  {placements.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      Not placed on any board yet. Add it from any board&apos;s widget gallery.
                    </p>
                  ) : (
                    <ul className="divide-y divide-border/70 border-t border-border/70">
                      {placements.map(({ bw, board, project }) => (
                        <li key={bw.id}>
                          <button
                            type="button"
                            className="-mx-1.5 flex w-[calc(100%+0.75rem)] cursor-pointer items-center justify-between gap-2 rounded-lg px-1.5 py-2 text-left text-xs transition-colors hover:bg-accent/45"
                            onClick={() => {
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
                            }}
                          >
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
                                {project ? `${project.name} · ${board.title}` : `Home · ${board.title}`}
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
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>
            </div>
          ) : null}

          {/* TAB 2: Data */}
          {effectiveTab === "data" ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground tabular-nums">
                  {widgetSnapshot ? (
                    <>
                      <span>Refreshed {relativeTime(widgetSnapshot.refreshedAt)}</span>
                      <span>·</span>
                      <span>Size {widgetSnapshot.size.toUpperCase()}</span>
                      <span>·</span>
                      <span>Duration {widgetSnapshot.durationMs}ms</span>
                    </>
                  ) : (
                    <span>{isCustom ? "No snapshot recorded yet" : "Live client state summary"}</span>
                  )}
                </div>

                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    void navigator.clipboard.writeText(dataJsonText);
                    toastManager.add({ title: "Copied JSON to clipboard", type: "success" });
                  }}
                >
                  <CopyIcon className="size-3.5" />
                  <span>Copy JSON</span>
                </Button>
              </div>

              <pre className="max-h-[520px] overflow-auto rounded-xl border border-border bg-code p-4 font-mono text-xs leading-relaxed text-foreground">
                {dataJsonText}
              </pre>
            </div>
          ) : null}

          {/* TAB 3: Code (custom widgets) */}
          {effectiveTab === "code" && isCustom ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  {fileNames.map((fileName) => {
                    const dirty = files[fileName] !== savedFiles[fileName];
                    return (
                      <button
                        key={fileName}
                        type="button"
                        onClick={() => setActiveFile(fileName)}
                        className={cn(
                          "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[7px] px-2.5 font-mono text-xs transition-colors",
                          activeFile === fileName
                            ? "bg-accent font-medium text-foreground"
                            : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                        )}
                      >
                        <span>{fileName}</span>
                        {dirty ? (
                          <span className="size-1.5 rounded-full bg-warning" />
                        ) : null}
                      </button>
                    );
                  })}
                </div>

                <ToggleGroup
                  variant="segmented"
                  value={[codeLayout]}
                  onValueChange={(vals) => {
                    const next = vals[0] as "editor" | "split" | undefined;
                    if (next) setCodeLayout(next);
                  }}
                >
                  <Toggle value="editor">
                    <Code2Icon className="size-3.5" />
                    <span>Editor</span>
                  </Toggle>
                  <Toggle value="split">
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
                    rows={18}
                    spellCheck={false}
                    className="bg-code [&_textarea]:max-h-[520px] [&_textarea]:min-h-[380px] [&_textarea]:overflow-y-auto [&_textarea]:font-mono [&_textarea]:text-xs [&_textarea]:leading-relaxed"
                    value={files[activeFile] ?? ""}
                    onChange={(e) =>
                      setFiles((prev) => ({ ...prev, [activeFile]: e.target.value }))
                    }
                  />

                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      size="compact"
                      className="min-w-[220px] flex-1"
                      placeholder="Commit message (saved to widget git repo)"
                      value={commitMessage}
                      onChange={(e) => setCommitMessage(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                          e.preventDefault();
                          void handleSave();
                        }
                      }}
                    />
                    <Button size="sm" disabled={busy} onClick={() => void handleSave()}>
                      {busy ? <Spinner size="xs" /> : <SaveIcon className="size-3.5" />}
                      <span>Save &amp; commit</span>
                    </Button>
                  </div>
                </div>

                {codeLayout === "split" ? (
                  <div className="flex flex-col rounded-xl border border-border bg-muted/20 p-4">
                    <div className="mb-3 flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-muted-foreground">
                        Live preview ({previewSize.toUpperCase()})
                      </span>
                      <ToggleGroup
                        variant="segmented"
                        value={[previewSize]}
                        onValueChange={(vals) => {
                          const next = vals[0] as WidgetSize | undefined;
                          if (next) setPreviewSize(next);
                        }}
                      >
                        {WIDGET_SIZE_ORDER.map((sz) => (
                          <Toggle key={sz} value={sz} className="h-5.5 px-2 text-[11px]">
                            {WIDGET_SIZE_SHORT[sz]}
                          </Toggle>
                        ))}
                      </ToggleGroup>
                    </div>
                    <div className="rounded-xl border border-border/70 bg-background p-4">
                      {renderPreviewBody()}
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* TAB 4: History (custom widgets) */}
          {effectiveTab === "history" && isCustom ? (
            history.length === 0 ? (
              <div className="rounded-xl border border-dashed border-input p-6 text-xs text-muted-foreground">
                No git commits recorded for this widget yet. Save a change in the Code tab to create
                a version.
              </div>
            ) : (
              <ol className="divide-y divide-border/70 rounded-xl border border-border bg-card/30">
                {history.map((entry, idx) => {
                  const isHead =
                    widget.gitCommitSha !== null
                      ? entry.commitSha === widget.gitCommitSha
                      : idx === 0;
                  return (
                    <li
                      key={entry.commitSha}
                      className="flex flex-wrap items-center gap-3 px-4 py-3 text-xs"
                    >
                      <code className="w-16 shrink-0 font-mono text-xs font-medium text-warning-foreground tabular-nums">
                        {entry.commitSha.slice(0, 7)}
                      </code>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13.5px] font-medium text-foreground">
                          {entry.message}
                        </p>
                        <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                          {formatShortDate(entry.at)} · {relativeTime(entry.at)}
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
                    </li>
                  );
                })}
              </ol>
            )
          ) : null}
        </div>
      </ScrollArea>

      {/* Docked bottom "Describe a change..." bar for custom widgets */}
      {isCustom ? (
        <footer className="shrink-0 border-t border-border/70 bg-background/85 px-5 py-3 backdrop-blur-md sm:px-9">
          <form
            className="mx-auto flex max-w-[1140px] items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              handleDescribeChangeSubmit();
            }}
          >
            <div className="relative flex flex-1 items-center">
              <SparklesIcon className="pointer-events-none absolute left-3 z-10 size-3.5 text-muted-foreground" />
              <Input
                className="w-full [&_input]:pl-8"
                placeholder={`Describe a change to "${title}"...`}
                value={changePrompt}
                onChange={(e) => setChangePrompt(e.target.value)}
              />
            </div>
            <Button
              type="submit"
              size="sm"
              disabled={!changePrompt.trim()}
              aria-label="Draft change in orchestrator"
            >
              <ArrowUpIcon className="size-3.5" />
              <span className="hidden sm:inline">Draft in orchestrator</span>
            </Button>
          </form>
        </footer>
      ) : null}
    </SidebarInset>
  );
}
