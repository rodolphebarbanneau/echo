import { selectOpenActions } from "@echo/client-runtime/state/actions";
import type { ThreadId } from "@echo/contracts";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  BlocksIcon,
  CheckIcon,
  CopyIcon,
  InboxIcon,
  LayoutDashboardIcon,
  PanelRightCloseIcon,
  ServerIcon,
  SlidersHorizontalIcon,
  TargetIcon,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { useEcho } from "../EchoProvider";
import { EchoMark, ProjectMonogram } from "../components/EchoBrand";
import {
  describeEchoRouteContext,
  extractEchoProjectIdFromPath,
  hasRunningWake,
  type EchoRouteContext,
} from "../sidebar/EchoSidebar.logic";
import {
  ORCHESTRATOR_PANEL_MAX_WIDTH,
  ORCHESTRATOR_PANEL_MIN_WIDTH,
  useOrchestratorPanelStore,
} from "../stores/orchestratorPanelStore";
import {
  Button,
  ChatView,
  Kbd,
  SharedTooltipTrigger,
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPopup,
  SheetTitle,
  Spinner,
  cn,
  scopeThreadRef,
  toastManager,
} from "../t3";

const DESKTOP_MEDIA_QUERY = "(min-width: 1024px)";

function subscribeDesktopMedia(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const mql = window.matchMedia(DESKTOP_MEDIA_QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

function getDesktopSnapshot(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true;
  }
  return window.matchMedia(DESKTOP_MEDIA_QUERY).matches;
}

function getServerDesktopSnapshot(): boolean {
  return true;
}

function routeContextIcon(kind: EchoRouteContext["kind"]): ReactNode {
  switch (kind) {
    case "action":
      return <InboxIcon className="size-3 shrink-0" />;
    case "goal":
      return <TargetIcon className="size-3 shrink-0" />;
    case "rules":
      return <SlidersHorizontalIcon className="size-3 shrink-0" />;
    case "fleet":
      return <ServerIcon className="size-3 shrink-0" />;
    case "widget":
      return <BlocksIcon className="size-3 shrink-0" />;
    case "board":
      return <LayoutDashboardIcon className="size-3 shrink-0" />;
  }
}

const HOME_STARTER_PROMPTS = [
  "What needs my attention across projects?",
  "Summarize what Echo handled for me today",
  "Which goals are behind schedule?",
] as const;

const PROJECT_STARTER_PROMPTS = [
  "Summarize what's blocking our goals",
  "Review open Actions and suggest rules",
  "Check which threads need a nudge",
] as const;

/**
 * Collapsible right-hand Orchestrator rail (Spec 6.6, G8).
 * Docked resizable column on desktop (`>= lg`), slide-over Sheet on tablet/mobile (`< lg`).
 * Auto-folds on non-`/echo` routes so native T3 Code thread views keep full viewport width.
 */
export function OrchestratorPanel() {
  const location = useLocation();
  const navigate = useNavigate();
  const { state } = useEcho();
  const open = useOrchestratorPanelStore((s) => s.open);
  const widthPx = useOrchestratorPanelStore((s) => s.widthPx);
  const draftPrompt = useOrchestratorPanelStore((s) => s.draftPrompt);
  const setOpen = useOrchestratorPanelStore((s) => s.setOpen);
  const setWidthPx = useOrchestratorPanelStore((s) => s.setWidthPx);
  const resetWidth = useOrchestratorPanelStore((s) => s.resetWidth);
  const prefillPrompt = useOrchestratorPanelStore((s) => s.prefillPrompt);
  const clearDraftPrompt = useOrchestratorPanelStore((s) => s.clearDraftPrompt);

  const isDesktop = useSyncExternalStore(
    subscribeDesktopMedia,
    getDesktopSnapshot,
    getServerDesktopSnapshot,
  );

  const [dragging, setDragging] = useState(false);
  const [copied, setCopied] = useState(false);
  const dragOriginRef = useRef<{ readonly startX: number; readonly startWidth: number } | null>(
    null,
  );

  // Reset "Copied" visual confirmation after 1.8s or when draftPrompt changes
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    setCopied(false);
  }, [draftPrompt]);

  // Auto-fold on native T3 Code thread/settings pages so T3 keeps full viewport width
  if (!open || !location.pathname.startsWith("/echo")) {
    return null;
  }

  const activeProjectId = extractEchoProjectIdFromPath(location.pathname);
  const project = activeProjectId ? (state.projects.get(activeProjectId) ?? null) : null;
  const masterEnv = [...state.environments.values()].find((e) => e.role === "master") ?? null;

  let orchestratorThreadId: ThreadId | null = project?.orchestratorThreadId ?? null;
  if (!project) {
    let latestHomeWakeAt = "";
    for (const wake of state.wakes.values()) {
      if (wake.echoProjectId !== null || !wake.orchestratorThreadId) continue;
      if (wake.createdAt >= latestHomeWakeAt) {
        latestHomeWakeAt = wake.createdAt;
        orchestratorThreadId = wake.orchestratorThreadId;
      }
    }
  }

  const routeContext = describeEchoRouteContext(location.pathname);
  const scopeWakeRunning = hasRunningWake(state, activeProjectId);
  const scopeOpenActions = selectOpenActions(state, activeProjectId);
  const firstOpenAction = scopeOpenActions[0] ?? null;

  const handleCopyPrompt = async () => {
    if (!draftPrompt) return;
    try {
      await navigator.clipboard.writeText(draftPrompt);
      setCopied(true);
    } catch {
      toastManager.add({
        title: "Could not copy prompt",
        description: "Clipboard access was denied by the browser.",
        type: "error",
      });
    }
  };

  const handleResizePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragOriginRef.current = { startX: event.clientX, startWidth: widthPx };
    setDragging(true);
  };

  const handleResizePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    if (!origin) return;
    const delta = origin.startX - event.clientX;
    setWidthPx(origin.startWidth + delta);
  };

  const stopResize = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragOriginRef.current) return;
    dragOriginRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleResizeKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      setWidthPx(widthPx + 24);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      setWidthPx(widthPx - 24);
    } else if (event.key === "Home" || event.key === "0") {
      event.preventDefault();
      resetWidth();
    }
  };

  const starterPrompts = project ? PROJECT_STARTER_PROMPTS : HOME_STARTER_PROMPTS;

  const panelInner = (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-background text-foreground">
      {/* Borderless Topbar */}
      <div className="flex h-[var(--workspace-topbar-height)] shrink-0 items-center justify-between gap-2 px-3">
        <div className="flex min-w-0 items-center gap-2">
          {project ? (
            <>
              <ProjectMonogram name={project.name} color={project.color} size="sm" />
              <span className="truncate text-sm font-semibold tracking-[-0.01em] text-foreground">
                {project.name}
              </span>
            </>
          ) : (
            <>
              <EchoMark size={16} working={scopeWakeRunning} />
              <span className="truncate text-sm font-semibold tracking-[-0.01em] text-foreground">
                All projects
              </span>
            </>
          )}
        </div>

        <SharedTooltipTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-sm"
              aria-label="Hide conversation"
              onClick={() => setOpen(false)}
            />
          }
          label={
            <span className="inline-flex items-center gap-1.5">
              <span>Hide conversation</span>
              <Kbd>C</Kbd>
            </span>
          }
          side="bottom"
        >
          <PanelRightCloseIcon className="size-4" />
        </SharedTooltipTrigger>
      </div>

      {/* Context Pills Strip */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-3 pb-2.5 text-2xs text-muted-foreground">
        <span className="inline-flex items-center gap-1 rounded-md bg-foreground/[0.05] px-2 py-0.5 font-medium text-muted-foreground">
          {routeContextIcon(routeContext.kind)}
          <span>{routeContext.label}</span>
        </span>

        {scopeWakeRunning ? (
          <span className="inline-flex items-center gap-1 rounded-md bg-info/14 px-2 py-0.5 font-medium text-info-foreground">
            <Spinner size="xs" />
            <span>Thinking...</span>
          </span>
        ) : firstOpenAction ? (
          <button
            type="button"
            onClick={() => {
              if (!isDesktop) setOpen(false);
              void navigate({
                to: "/echo/actions/$actionId",
                params: { actionId: firstOpenAction.id },
              });
            }}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-warning/14 px-2 py-0.5 font-medium text-warning-foreground tabular-nums transition-colors hover:bg-warning/22 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <InboxIcon className="size-3 shrink-0" />
            <span>{scopeOpenActions.length} waiting on you</span>
          </button>
        ) : null}
      </div>

      {/* Prefill Prompt Banner */}
      {draftPrompt ? (
        <div className="mx-3 mb-2 shrink-0 space-y-2 rounded-lg border border-primary/25 bg-primary/[0.04] p-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-foreground">
              Suggested prompt (not auto-sent)
            </span>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                variant="outline"
                size="xs"
                onClick={() => void handleCopyPrompt()}
              >
                {copied ? (
                  <>
                    <CheckIcon className="size-3 text-success-foreground" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <CopyIcon className="size-3" />
                    <span>Copy prompt</span>
                  </>
                )}
              </Button>
              <Button variant="ghost-muted" size="xs" onClick={clearDraftPrompt}>
                Dismiss
              </Button>
            </div>
          </div>
          <pre className="max-h-36 overflow-y-auto rounded-md border border-border/70 bg-background/80 p-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words text-foreground">
            {draftPrompt}
          </pre>
        </div>
      ) : null}

      {/* Conversation Body */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {masterEnv && orchestratorThreadId ? (
          <ChatView
            environmentId={masterEnv.environmentId}
            threadId={orchestratorThreadId}
            routeKind="server"
            embedded={{
              hostRef: scopeThreadRef(masterEnv.environmentId, orchestratorThreadId),
              openToolDiff: () => {},
              runShellCommand: () => {},
            }}
          />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center px-6 py-8 text-center">
            <EchoMark size={40} working={scopeWakeRunning} />
            <h2 className="mt-4 text-sm font-semibold tracking-[-0.01em] text-foreground">
              Ask Echo anything
            </h2>
            <p className="mt-1.5 max-w-[32ch] text-xs leading-relaxed text-pretty text-muted-foreground">
              {project
                ? `The orchestrator for ${project.name} wakes automatically on worker events, goal checks, or Actions.`
                : "Echo monitors your projects, tracks goals, and brings you only the Actions that need your call."}
            </p>

            <div className="mt-5 flex flex-wrap justify-center gap-1.5">
              {starterPrompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => prefillPrompt(prompt)}
                  className="cursor-pointer rounded-full border border-border bg-card px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:border-input hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );

  if (!isDesktop) {
    return (
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetPopup
          side="right"
          showCloseButton={false}
          className="w-[min(420px,94vw)] max-w-none bg-background p-0"
        >
          <SheetHeader className="sr-only">
            <SheetTitle>
              {project ? `${project.name} Orchestrator` : "Echo Orchestrator"}
            </SheetTitle>
            <SheetDescription>
              Conversation panel with the Echo orchestrator.
            </SheetDescription>
          </SheetHeader>
          {panelInner}
        </SheetPopup>
      </Sheet>
    );
  }

  return (
    <aside
      aria-label="Orchestrator"
      className="relative flex h-dvh shrink-0 flex-col border-l border-border/70 bg-background"
      style={{ width: `${widthPx}px` }}
    >
      {/* Left-edge interactive resize handle */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize orchestrator panel"
        aria-valuemin={ORCHESTRATOR_PANEL_MIN_WIDTH}
        aria-valuemax={ORCHESTRATOR_PANEL_MAX_WIDTH}
        aria-valuenow={widthPx}
        tabIndex={0}
        onPointerDown={handleResizePointerDown}
        onPointerMove={handleResizePointerMove}
        onPointerUp={stopResize}
        onPointerCancel={stopResize}
        onLostPointerCapture={stopResize}
        onDoubleClick={resetWidth}
        onKeyDown={handleResizeKeyDown}
        className="group absolute inset-y-0 -left-1 z-20 w-2 cursor-col-resize touch-none select-none focus-visible:outline-none"
      >
        <div
          className={cn(
            "mx-auto h-full w-0.5 transition-colors",
            dragging
              ? "bg-primary"
              : "bg-transparent group-hover:bg-primary/60 group-focus-visible:bg-primary",
          )}
        />
      </div>

      {panelInner}
    </aside>
  );
}
