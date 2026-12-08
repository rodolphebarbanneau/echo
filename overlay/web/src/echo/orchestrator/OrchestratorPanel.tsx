import { selectOpenActions } from "@echo/client-runtime/state/actions";
import {
  ECHO_RPC_METHODS,
  type EchoProjectId,
  type EnvironmentId,
  type ThreadId,
} from "@echo/contracts";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  AlertCircleIcon,
  InboxIcon,
  PanelRightCloseIcon,
  PanelRightIcon,
  RefreshCwIcon,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { useEcho } from "../EchoProvider";
import { EchoMark, ProjectMonogram } from "../components/EchoBrand";
import { EchoCornerMenu } from "../components/EchoCornerMenu";
import { EchoGlobalShortcuts } from "../components/EchoGlobalShortcuts";
import {
  hasRunningWake,
  resolveEffectiveEchoProjectId,
  resolveHomeOrchestratorThreadId,
} from "../sidebar/EchoSidebar.logic";
import {
  ORCHESTRATOR_PANEL_MAX_WIDTH,
  ORCHESTRATOR_PANEL_MIN_WIDTH,
  isOrchestratorRouteAllowed,
  useIsOrchestratorDesktop,
  useOrchestratorPanelStore,
} from "../stores/orchestratorPanelStore";
import { useSidebarScopeStore } from "../stores/sidebarScopeStore";
import {
  BackgroundThreadContext,
  Button,
  ChatView,
  ComposerHandleContext,
  Kbd,
  SharedTooltipTrigger,
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPopup,
  SheetTitle,
  Spinner,
  cn,
  isElectron,
  scopeThreadRef,
  useComposerDraftStore,
  useQuietThreadShell,
  useT3ThreadShells,
} from "../t3";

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
 * Docked resizable column on wide desktop (`>= 1280px`), slide-over Sheet on narrower viewports.
 * Always hosts a real embedded T3 Code `<ChatView embedded />` backed by the Master orchestrator thread.
 * Available on Echo pages and T3 thread routes; auto-hidden on `/settings/*`, `/pair*`, `/connect*`, `/welcome`, and `/usage*`.
 * Also hosts `<EchoGlobalShortcuts />` and the far top-right fallback anchor on non-Echo routes when closed.
 */
export function OrchestratorPanel() {
  const location = useLocation();
  const navigate = useNavigate();
  const { state, status, error, mutate, retryConnection } = useEcho();
  const t3Threads = useT3ThreadShells();

  const stickyProjectId = useSidebarScopeStore((s) => s.activeProjectId);
  const open = useOrchestratorPanelStore((s) => s.open);
  const mobileOpen = useOrchestratorPanelStore((s) => s.mobileOpen);
  const widthPx = useOrchestratorPanelStore((s) => s.widthPx);
  const draftPrompt = useOrchestratorPanelStore((s) => s.draftPrompt);
  const focusComposerNonce = useOrchestratorPanelStore((s) => s.focusComposerNonce);
  const setOpen = useOrchestratorPanelStore((s) => s.setOpen);
  const setMobileOpen = useOrchestratorPanelStore((s) => s.setMobileOpen);
  const toggle = useOrchestratorPanelStore((s) => s.toggle);
  const setWidthPx = useOrchestratorPanelStore((s) => s.setWidthPx);
  const resetWidth = useOrchestratorPanelStore((s) => s.resetWidth);
  const clearDraftPrompt = useOrchestratorPanelStore((s) => s.clearDraftPrompt);

  const isDesktop = useIsOrchestratorDesktop();

  const [dragging, setDragging] = useState(false);
  const [ensuredThreadsByScope, setEnsuredThreadsByScope] = useState<
    Readonly<Record<string, { readonly environmentId: EnvironmentId; readonly threadId: ThreadId }>>
  >({});
  const [ensureErrorByScope, setEnsureErrorByScope] = useState<Readonly<Record<string, string>>>(
    {},
  );

  const panelRef = useRef<HTMLDivElement>(null);
  const inFlightScopesRef = useRef<Set<string>>(new Set());
  const dragOriginRef = useRef<{ readonly startX: number; readonly startWidth: number } | null>(
    null,
  );
  const lastHandledFocusNonceRef = useRef<number>(focusComposerNonce);

  const routeAllowed = isOrchestratorRouteAllowed(location.pathname);
  const isDockedDesktopOpen = isDesktop && open && routeAllowed;
  const activeOpen = isDesktop ? open : mobileOpen;
  const visible = activeOpen && routeAllowed;
  const showClosedThreadAnchor =
    !isDockedDesktopOpen && routeAllowed && !location.pathname.startsWith("/echo");

  // Keep T3's fixed ChatView titlebar controls anchored cleanly to the left of either
  // the docked desktop Orchestrator rail or the closed non-Echo top-right anchor.
  useEffect(() => {
    const root = document.documentElement;
    if (isDockedDesktopOpen) {
      root.style.setProperty(
        "--workspace-controls-right",
        `calc(env(safe-area-inset-right) + 0.75rem + ${widthPx}px)`,
      );
    } else if (showClosedThreadAnchor) {
      root.style.setProperty(
        "--workspace-controls-right",
        "calc(max(env(safe-area-inset-right) + 0.75rem, var(--workspace-native-controls-inset)) + 4.5rem)",
      );
    } else {
      root.style.removeProperty("--workspace-controls-right");
    }
    return () => {
      root.style.removeProperty("--workspace-controls-right");
    };
  }, [isDockedDesktopOpen, showClosedThreadAnchor, widthPx]);

  const activeProjectId = resolveEffectiveEchoProjectId(
    location.pathname,
    stickyProjectId,
    state,
    t3Threads,
  );
  const scopeKey = activeProjectId ?? "home";
  const project = activeProjectId ? (state.projects.get(activeProjectId) ?? null) : null;
  const projectReady = activeProjectId === null || project !== null;
  const masterEnv = [...state.environments.values()].find((e) => e.role === "master") ?? null;

  const syncedThreadId: ThreadId | null = project
    ? (project.orchestratorThreadId ?? null)
    : resolveHomeOrchestratorThreadId(state);

  const ensuredThread = ensuredThreadsByScope[scopeKey] ?? null;
  const effectiveEnvironmentId: EnvironmentId | null =
    syncedThreadId && masterEnv
      ? masterEnv.environmentId
      : (ensuredThread?.environmentId ?? masterEnv?.environmentId ?? null);
  const effectiveThreadId: ThreadId | null = syncedThreadId ?? ensuredThread?.threadId ?? null;
  const liveThreadRef =
    effectiveEnvironmentId !== null && effectiveThreadId !== null
      ? scopeThreadRef(effectiveEnvironmentId, effectiveThreadId)
      : null;
  const threadShell = useQuietThreadShell(liveThreadRef);
  const ensureError = ensureErrorByScope[scopeKey] ?? null;

  const ensureThreadForScope = (
    targetScopeKey: string,
    targetProjectId: EchoProjectId | null,
  ) => {
    if (inFlightScopesRef.current.has(targetScopeKey)) return;
    inFlightScopesRef.current.add(targetScopeKey);
    setEnsureErrorByScope((prev) => {
      if (!(targetScopeKey in prev)) return prev;
      const next = { ...prev };
      delete next[targetScopeKey];
      return next;
    });
    void mutate<{
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    }>(ECHO_RPC_METHODS.orchestratorEnsureThread, {
      echoProjectId: targetProjectId,
    })
      .then((res) => {
        setEnsuredThreadsByScope((prev) => ({
          ...prev,
          [targetScopeKey]: {
            environmentId: res.environmentId,
            threadId: res.threadId,
          },
        }));
      })
      .catch((err: unknown) => {
        setEnsureErrorByScope((prev) => ({
          ...prev,
          [targetScopeKey]: err instanceof Error ? err.message : String(err),
        }));
      })
      .finally(() => {
        inFlightScopesRef.current.delete(targetScopeKey);
      });
  };

  // Auto-ensure the real Master orchestrator thread whenever the panel is visible and connected.
  useEffect(() => {
    if (!visible || status !== "connected" || !projectReady) return;
    if (liveThreadRef !== null) return;
    if (ensureError !== null) return;
    ensureThreadForScope(scopeKey, activeProjectId);
  }, [
    visible,
    status,
    projectReady,
    liveThreadRef,
    ensureError,
    scopeKey,
    activeProjectId,
    ensureThreadForScope,
  ]);

  // Inject prefilled prompts into the live T3 composer once the thread shell is ready.
  useEffect(() => {
    if (!visible || !draftPrompt || !liveThreadRef || !threadShell) return;
    useComposerDraftStore.getState().setPrompt(liveThreadRef, draftPrompt);
    clearDraftPrompt();
    const raf = window.requestAnimationFrame(() => {
      const editable = panelRef.current?.querySelector<HTMLElement>('[contenteditable="true"]');
      editable?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [visible, draftPrompt, liveThreadRef, threadShell, clearDraftPrompt]);

  // Focus the live T3 composer when `/` triggers `requestFocusComposer`.
  useEffect(() => {
    if (!visible || !liveThreadRef || !threadShell) return;
    if (focusComposerNonce === lastHandledFocusNonceRef.current) return;
    lastHandledFocusNonceRef.current = focusComposerNonce;
    const raf = window.requestAnimationFrame(() => {
      const editable = panelRef.current?.querySelector<HTMLElement>('[contenteditable="true"]');
      editable?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [visible, focusComposerNonce, liveThreadRef, threadShell]);

  const closedThreadAnchor = showClosedThreadAnchor ? (
    <div className="fixed top-[var(--workspace-controls-top)] right-[calc(env(safe-area-inset-right)+0.75rem)] wco:right-(--workspace-native-controls-inset) z-50 flex h-[var(--workspace-topbar-height)] items-center gap-1.5 [-webkit-app-region:no-drag]">
      <SharedTooltipTrigger
        render={
          <Button
            variant="ghost-muted"
            size="icon-sm"
            aria-label="Show conversation"
            className="size-7"
            onClick={toggle}
          />
        }
        label={
          <span className="inline-flex items-center gap-1.5">
            <span>Show conversation</span>
            <Kbd>C</Kbd>
          </span>
        }
        side="bottom"
      >
        <PanelRightIcon className="size-4" />
      </SharedTooltipTrigger>

      <EchoCornerMenu />
    </div>
  ) : null;

  if (!visible) {
    return (
      <>
        <EchoGlobalShortcuts />
        {closedThreadAnchor}
      </>
    );
  }

  const scopeWakeRunning = hasRunningWake(state, activeProjectId);
  const scopeOpenActions = selectOpenActions(state, activeProjectId);
  const firstOpenAction = scopeOpenActions[0] ?? null;

  const isThreadEmpty =
    threadShell !== null &&
    threadShell.visibleItemCount === 0 &&
    threadShell.latestRun === null &&
    threadShell.latestUserMessageAt === null &&
    !scopeWakeRunning;

  const handlePickStarter = (prompt: string) => {
    if (!liveThreadRef) return;
    useComposerDraftStore.getState().setPrompt(liveThreadRef, prompt);
    window.requestAnimationFrame(() => {
      const editable = panelRef.current?.querySelector<HTMLElement>('[contenteditable="true"]');
      editable?.focus();
    });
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
  const sideChatPaneAttr = effectiveThreadId ?? "echo-orchestrator";

  const panelInner = (
    <div
      ref={panelRef}
      data-side-chat-pane={sideChatPaneAttr}
      className="flex h-full min-h-0 flex-1 flex-col text-sidebar-foreground"
    >
      {/* Borderless Topbar matching workspace topbar height */}
      <div
        className={cn(
          "flex h-[var(--workspace-topbar-height)] shrink-0 items-center justify-between gap-2 px-3",
          isElectron && isDesktop && "drag-region",
          isDesktop && "wco:pr-(--workspace-native-controls-inset)",
        )}
      >
        <div className="flex min-w-0 items-center gap-2 [-webkit-app-region:no-drag]">
          {project ? (
            <>
              <ProjectMonogram name={project.name} color={project.color} size="sm" />
              <span className="truncate text-sm font-semibold tracking-[-0.01em] text-foreground">
                {project.name}
              </span>
            </>
          ) : (
            <span className="truncate text-sm font-semibold tracking-[-0.01em] text-foreground">
              All projects
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
          <SharedTooltipTrigger
            render={
              <Button
                variant="ghost-muted"
                size="icon-sm"
                aria-label="Hide conversation"
                className="size-7"
                onClick={() => (isDesktop ? setOpen(false) : setMobileOpen(false))}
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

          {isDesktop ? <EchoCornerMenu onSidebar /> : null}
        </div>
      </div>

      {/* Live status sub-strip (only shown when thinking or Actions are waiting) */}
      {scopeWakeRunning || firstOpenAction ? (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-3 pb-2.5 text-2xs text-muted-foreground">
          {scopeWakeRunning ? (
            <span className="inline-flex items-center gap-1 rounded-md bg-info/14 px-2 py-0.5 font-medium text-info-foreground">
              <Spinner size="xs" />
              <span>Thinking...</span>
            </span>
          ) : firstOpenAction ? (
            <button
              type="button"
              onClick={() => {
                if (!isDesktop) setMobileOpen(false);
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
      ) : null}

      {/* Conversation Body — ALWAYS mounts the real embedded T3 Code ChatView */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {liveThreadRef !== null && threadShell !== null && effectiveEnvironmentId !== null && effectiveThreadId !== null ? (
          <>
            <div
              data-side-chat-pane={effectiveThreadId}
              className="flex min-h-0 flex-1 flex-col overflow-hidden [&_.chat-composer-lane]:!px-3 [&_.messages-timeline-scroll]:!px-3"
            >
              <BackgroundThreadContext value>
                <ComposerHandleContext value={null}>
                  <ChatView
                    key={`${effectiveEnvironmentId}:${effectiveThreadId}`}
                    environmentId={effectiveEnvironmentId}
                    threadId={effectiveThreadId}
                    routeKind="server"
                    embedded={{
                      hostRef: liveThreadRef,
                      openToolDiff: () => {},
                      runShellCommand: () => {},
                    }}
                  />
                </ComposerHandleContext>
              </BackgroundThreadContext>
            </div>

            {isThreadEmpty ? (
              <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center bg-sidebar px-5 pb-36 text-center">
                <EchoMark size={40} working={scopeWakeRunning} />
                <h2 className="mt-4 text-sm font-semibold tracking-[-0.01em] text-foreground">
                  {project ? `Ask ${project.name}'s orchestrator` : "Ask Echo anything"}
                </h2>
                <p className="mt-1.5 max-w-[32ch] text-xs leading-relaxed text-pretty text-muted-foreground">
                  {project
                    ? `Monitors ${project.name}'s goals, threads, and Actions — or tell it what to work on next.`
                    : "Echo monitors your projects, tracks goals, and brings you only the Actions that need your call."}
                </p>

                <div className="mt-5 flex flex-wrap justify-center gap-1.5">
                  {starterPrompts.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => handlePickStarter(prompt)}
                      className="pointer-events-auto cursor-pointer rounded-full border border-border bg-card px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:border-input hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </>
        ) : status === "unavailable" || ensureError !== null ? (
          <div className="flex flex-1 flex-col items-center justify-center px-5 py-6 text-center">
            <AlertCircleIcon className="size-6 text-destructive-foreground" />
            <h2 className="mt-3 text-sm font-semibold text-foreground">
              {status === "unavailable"
                ? "Echo Master is offline"
                : "Could not open orchestrator"}
            </h2>
            <p className="mt-1 max-w-[30ch] text-xs leading-relaxed text-pretty text-muted-foreground">
              {status === "unavailable"
                ? (error ?? "Check your connection and retry to open the orchestrator thread.")
                : ensureError}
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
                  ensureThreadForScope(scopeKey, activeProjectId);
                }
              }}
            >
              <RefreshCwIcon className="size-3.5" />
              <span>Retry</span>
            </Button>
          </div>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-5 py-6 text-center">
            <EchoMark size={36} working />
            <div className="inline-flex items-center gap-2 text-xs text-muted-foreground">
              <Spinner size="xs" />
              <span>Preparing orchestrator...</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );

  if (!isDesktop) {
    return (
      <>
        <EchoGlobalShortcuts />
        {closedThreadAnchor}
        <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
          <SheetPopup
            side="right"
            showCloseButton={false}
            data-app-sidebar=""
            data-side-chat-pane={sideChatPaneAttr}
            className="z-[60] w-[min(420px,calc(100vw-3rem))] max-w-none bg-sidebar text-sidebar-foreground [--background:var(--sidebar)] p-0"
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
      </>
    );
  }

  return (
    <>
      <EchoGlobalShortcuts />
      <aside
        aria-label="Orchestrator"
        data-app-sidebar=""
        data-side-chat-pane={sideChatPaneAttr}
        className="relative flex h-dvh shrink-0 flex-col border-l border-sidebar-border bg-sidebar text-sidebar-foreground [--background:var(--sidebar)]"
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
    </>
  );
}
