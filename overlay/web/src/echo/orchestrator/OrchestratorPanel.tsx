import { selectOpenActions } from "@echo/client-runtime/state/actions";
import {
  ECHO_RPC_METHODS,
  type EchoProjectId,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  AlertCircleIcon,
  BrainIcon,
  InboxIcon,
  PanelRightCloseIcon,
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
import { ProjectMonogram } from "../components/EchoBrand";
import { EchoCornerMenu } from "../components/EchoCornerMenu";
import { EchoGlobalShortcuts } from "../components/EchoGlobalShortcuts";
import { useShownWorkspacePathname } from "../routes/EchoRouteView";
import {
  extractThreadRouteRef,
  hasRunningWake,
  resolveEffectiveEchoProjectId,
  resolveHomeOrchestratorThreadId,
} from "../sidebar/EchoSidebar.logic";
import {
  ORCHESTRATOR_PANEL_MIN_WIDTH,
  clampOrchestratorWidth,
  getOrchestratorMaxWidth,
  isOrchestratorRouteAllowed,
  isStandaloneOrchestratorRoute,
  useIsOrchestratorDesktop,
  useOrchestratorPanelStore,
} from "../stores/orchestratorPanelStore";
import { useSidebarScopeStore } from "../stores/sidebarScopeStore";
import {
  BackgroundThreadContext,
  Badge,
  Button,
  ChatView,
  ComposerHandleContext,
  HiddenThreadContext,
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
  useRightPanelStore,
  useT3ThreadShells,
} from "../t3";

const HOME_STARTER_PROMPTS = [
  "What needs my attention across projects?",
  "Summarize what the orchestrator handled today",
  "Which goals are behind schedule?",
] as const;

const PROJECT_STARTER_PROMPTS = [
  "Summarize what's blocking our goals",
  "Review open Actions and suggest rules",
  "Check which threads need a nudge",
] as const;

const ORCHESTRATOR_PERMISSIONS_LOCK_CSS = `
[data-echo-orchestrator-chat] [data-resting-block="mode"],
[data-echo-orchestrator-chat] [data-resting-controls-overflow],
html[data-echo-orch-focus="true"] [data-composer-permissions-trigger],
html[data-echo-orch-focus="true"] [data-slot="menu-popup"]:has([data-composer-permissions]),
html[data-echo-orch-focus="true"] [data-slot="popover-popup"] div:has(> [data-composer-permissions-trigger]:only-child) {
  display: none !important;
}
`;

function parseServerThreadRefFromPath(pathname: string): ScopedThreadRef | null {
  const ref = extractThreadRouteRef(pathname);
  if (!ref) return null;
  return scopeThreadRef(ref.environmentId as EnvironmentId, ref.threadId as ThreadId);
}

/** Icon used by T3's `RightPanelTabs` surface launcher and `+` menu for the Orchestrator surface. */
export function EchoSurfaceIcon({ className }: { readonly className?: string | undefined }) {
  return <BrainIcon className={cn("size-4 shrink-0", className)} />;
}

/** Tab bar icon for the merged Orchestrator surface in T3's thread right panel (includes live status dot). */
export function EchoSurfaceTabIcon() {
  const { pathname: shownPathname } = useShownWorkspacePathname();
  const { state } = useEcho();
  const t3Threads = useT3ThreadShells();
  const stickyProjectId = useSidebarScopeStore((s) => s.activeProjectId);

  const activeProjectId = resolveEffectiveEchoProjectId(
    shownPathname,
    stickyProjectId,
    state,
    t3Threads,
  );
  const scopeWakeRunning = hasRunningWake(state, activeProjectId);
  const hasWaitingActions = selectOpenActions(state, activeProjectId).length > 0;

  return (
    <>
      <BrainIcon className="size-3 shrink-0" />
      {scopeWakeRunning || hasWaitingActions ? (
        <span
          className={cn(
            "absolute -top-0.5 -right-0.5 size-1.5 rounded-full",
            scopeWakeRunning ? "bg-info" : "bg-warning",
          )}
          aria-hidden
        />
      ) : null}
    </>
  );
}

/**
 * Shared live Orchestrator conversation body used both inside Echo's standalone right column
 * (on `/echo/*` routes) and inside T3 Code's native thread right panel (`EchoOrchestratorSurface`).
 */
function EchoOrchestratorBody({
  hostRef = null,
  showCompactScopeStrip = false,
  background = false,
  onNavigateToAction,
}: {
  readonly hostRef?: ScopedThreadRef | null;
  readonly showCompactScopeStrip?: boolean;
  readonly background?: boolean;
  readonly onNavigateToAction?: (() => void) | undefined;
}) {
  const { pathname: shownPathname } = useShownWorkspacePathname();
  const navigate = useNavigate();
  const { state, status, error, mutate, retryConnection } = useEcho();
  const t3Threads = useT3ThreadShells();

  const stickyProjectId = useSidebarScopeStore((s) => s.activeProjectId);
  const draftPrompt = useOrchestratorPanelStore((s) => s.draftPrompt);
  const focusComposerNonce = useOrchestratorPanelStore((s) => s.focusComposerNonce);
  const clearDraftPrompt = useOrchestratorPanelStore((s) => s.clearDraftPrompt);

  const [ensuredThreadsByScope, setEnsuredThreadsByScope] = useState<
    Readonly<Record<string, { readonly environmentId: EnvironmentId; readonly threadId: ThreadId }>>
  >({});
  const [ensureErrorByScope, setEnsureErrorByScope] = useState<Readonly<Record<string, string>>>(
    {},
  );

  const containerRef = useRef<HTMLDivElement>(null);
  const inFlightScopesRef = useRef<Set<string>>(new Set());
  const lastHandledFocusNonceRef = useRef<number>(focusComposerNonce);

  // Scope portal-rendered Model Picker permission hiding strictly to interactions inside Echo
  // orchestrator chat so regular T3 work threads retain their full Permissions controls.
  useEffect(() => {
    const handleGlobalInteraction = (event: Event) => {
      const target = event.target;
      const element =
        target instanceof Element
          ? target
          : target instanceof Node
            ? target.parentElement
            : null;
      if (element && containerRef.current?.contains(element)) {
        document.documentElement.dataset.echoOrchFocus = "true";
        return;
      }
      if (element?.closest('[data-slot="popover-popup"], [data-slot="menu-popup"]')) {
        return;
      }
      delete document.documentElement.dataset.echoOrchFocus;
    };
    window.addEventListener("pointerdown", handleGlobalInteraction, true);
    window.addEventListener("focusin", handleGlobalInteraction, true);
    return () => {
      window.removeEventListener("pointerdown", handleGlobalInteraction, true);
      window.removeEventListener("focusin", handleGlobalInteraction, true);
      delete document.documentElement.dataset.echoOrchFocus;
    };
  }, []);

  const activeProjectId = resolveEffectiveEchoProjectId(
    shownPathname,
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

  // Auto-ensure the real Master orchestrator thread whenever mounted and connected.
  useEffect(() => {
    if (status !== "connected" || !projectReady) return;
    if (liveThreadRef !== null) return;
    if (ensureError !== null) return;
    ensureThreadForScope(scopeKey, activeProjectId);
  }, [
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
    if (!draftPrompt || !liveThreadRef || !threadShell) return;
    useComposerDraftStore.getState().setPrompt(liveThreadRef, draftPrompt);
    clearDraftPrompt();
    const raf = window.requestAnimationFrame(() => {
      const editable = containerRef.current?.querySelector<HTMLElement>('[contenteditable="true"]');
      editable?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [draftPrompt, liveThreadRef, threadShell, clearDraftPrompt]);

  // Focus the live T3 composer when `/` triggers `requestFocusComposer`.
  useEffect(() => {
    if (!liveThreadRef || !threadShell) return;
    if (focusComposerNonce === lastHandledFocusNonceRef.current) return;
    lastHandledFocusNonceRef.current = focusComposerNonce;
    const raf = window.requestAnimationFrame(() => {
      const editable = containerRef.current?.querySelector<HTMLElement>('[contenteditable="true"]');
      editable?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [focusComposerNonce, liveThreadRef, threadShell]);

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
      const editable = containerRef.current?.querySelector<HTMLElement>('[contenteditable="true"]');
      editable?.focus();
    });
  };

  const starterPrompts = project ? PROJECT_STARTER_PROMPTS : HOME_STARTER_PROMPTS;
  const sideChatPaneAttr = effectiveThreadId ?? "echo-orchestrator";
  const embeddedHostRef = hostRef ?? liveThreadRef;

  const markOrchestratorFocus = () => {
    document.documentElement.dataset.echoOrchFocus = "true";
  };

  return (
    <div
      ref={containerRef}
      data-side-chat-pane={sideChatPaneAttr}
      onPointerDownCapture={markOrchestratorFocus}
      onFocusCapture={markOrchestratorFocus}
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
    >
      <style>{ORCHESTRATOR_PERMISSIONS_LOCK_CSS}</style>

      {/* Borderless compact scope row when rendered as a tab inside T3's thread right panel */}
      {showCompactScopeStrip ? (
        <div
          data-echo-orch-scope-strip=""
          className="flex shrink-0 items-center justify-between gap-2 bg-background px-3 pt-1.5 pb-1"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            {project ? (
              <Badge
                variant="outline"
                data-echo-orch-scope={project.id}
                className="max-w-full gap-1.5 rounded-md px-2"
              >
                <ProjectMonogram name={project.name} color={project.color} size="xs" />
                <span className="truncate">{project.name}</span>
              </Badge>
            ) : (
              <Badge
                variant="outline"
                data-echo-orch-scope="all"
                className="rounded-md px-2 text-muted-foreground"
              >
                All
              </Badge>
            )}
          </div>
          {scopeWakeRunning ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-info/14 px-2 py-0.5 text-2xs font-medium text-info-foreground">
              <Spinner size="xs" />
              <span>Thinking...</span>
            </span>
          ) : firstOpenAction ? (
            <button
              type="button"
              onClick={() => {
                onNavigateToAction?.();
                void navigate({
                  to: "/echo/actions/$actionId",
                  params: { actionId: firstOpenAction.id },
                });
              }}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md bg-warning/14 px-2 py-0.5 text-2xs font-medium text-warning-foreground tabular-nums transition-colors hover:bg-warning/22 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <InboxIcon className="size-3 shrink-0" />
              <span>{scopeOpenActions.length} waiting on you</span>
            </button>
          ) : null}
        </div>
      ) : scopeWakeRunning || firstOpenAction ? (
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
                onNavigateToAction?.();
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
        {liveThreadRef !== null &&
        embeddedHostRef !== null &&
        threadShell !== null &&
        effectiveEnvironmentId !== null &&
        effectiveThreadId !== null ? (
          <>
            <div
              data-side-chat-pane={effectiveThreadId}
              data-echo-orchestrator-chat=""
              className="flex min-h-0 flex-1 flex-col overflow-hidden [&_.chat-composer-lane]:!px-3 [&_.messages-timeline-scroll]:!px-3 [&_[data-resting-block=mode]]:!hidden [&_[data-resting-controls-overflow]]:!hidden"
            >
              <BackgroundThreadContext value>
                <HiddenThreadContext value={background}>
                  <ComposerHandleContext value={null}>
                    <ChatView
                      key={`${effectiveEnvironmentId}:${effectiveThreadId}`}
                      environmentId={effectiveEnvironmentId}
                      threadId={effectiveThreadId}
                      routeKind="server"
                      embedded={{
                        hostRef: embeddedHostRef,
                        openToolDiff: () => {},
                        runShellCommand: () => {},
                      }}
                    />
                  </ComposerHandleContext>
                </HiddenThreadContext>
              </BackgroundThreadContext>
            </div>

            {isThreadEmpty ? (
              <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center bg-background px-5 pb-36 text-center">
                <div className="inline-flex size-10 items-center justify-center rounded-xl border border-border bg-card text-muted-foreground">
                  <BrainIcon className={cn("size-5", scopeWakeRunning && "text-info")} />
                </div>
                <h2 className="mt-4 text-sm font-semibold tracking-[-0.01em] text-foreground">
                  {project ? `${project.name} orchestrator` : "Orchestrator"}
                </h2>
                <p className="mt-1.5 max-w-[32ch] text-xs leading-relaxed text-pretty text-muted-foreground">
                  {project
                    ? `Monitors ${project.name}'s goals, threads, and Actions — or tell it what to work on next.`
                    : "Monitors your projects, tracks goals, and brings you only the Actions that need your call."}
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
            <BrainIcon className="size-6 text-muted-foreground" />
            <div className="inline-flex items-center gap-2 text-xs text-muted-foreground">
              <Spinner size="xs" />
              <span>Preparing orchestrator...</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Native `Echo` surface mounted inside T3 Code's thread right panel (`RightPanelSurfaceContent`).
 * Eliminates the duplicate second right panel on thread routes by merging Echo cleanly alongside
 * Browser, Terminal, Files, Diff, Pull request, Linked items, Device, and Side chat.
 */
export function EchoOrchestratorSurface({
  threadRef,
}: {
  readonly threadRef: ScopedThreadRef;
}) {
  return (
    <div
      data-echo-thread-surface=""
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background"
    >
      <EchoOrchestratorBody hostRef={threadRef} showCompactScopeStrip />
    </div>
  );
}

/**
 * Collapsible right-hand Orchestrator rail on Echo pages (`/echo/*`).
 * On thread routes (`/:env/:threadId`, `/draft/:draftId`), Echo merges natively into T3 Code's
 * thread right panel as the `Echo` surface tab — here we only keep `<EchoGlobalShortcuts />` and
 * the single far top-right `<EchoCornerMenu />` with zero duplicate right panel or toggle button.
 */
export function OrchestratorPanel() {
  const { pathname: shownPathname, modalOpen } = useShownWorkspacePathname();
  const { state } = useEcho();
  const t3Threads = useT3ThreadShells();

  const stickyProjectId = useSidebarScopeStore((s) => s.activeProjectId);
  const open = useOrchestratorPanelStore((s) => s.open);
  const mobileOpen = useOrchestratorPanelStore((s) => s.mobileOpen);
  const widthPx = useOrchestratorPanelStore((s) => s.widthPx);
  const draftPrompt = useOrchestratorPanelStore((s) => s.draftPrompt);
  const setOpen = useOrchestratorPanelStore((s) => s.setOpen);
  const setMobileOpen = useOrchestratorPanelStore((s) => s.setMobileOpen);
  const setWidthPx = useOrchestratorPanelStore((s) => s.setWidthPx);
  const resetWidth = useOrchestratorPanelStore((s) => s.resetWidth);

  const isDesktop = useIsOrchestratorDesktop();
  const [dragging, setDragging] = useState(false);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== "undefined" && typeof window.innerWidth === "number"
      ? window.innerWidth
      : 1440,
  );
  const dragOriginRef = useRef<{ readonly startX: number; readonly startWidth: number } | null>(
    null,
  );

  const routeAllowed = isOrchestratorRouteAllowed(shownPathname);
  const standaloneRoute = isStandaloneOrchestratorRoute(shownPathname);
  const activeOpen = isDesktop ? open : !modalOpen && mobileOpen;
  const visible = activeOpen && routeAllowed && standaloneRoute;
  const showMergedCornerAnchor = routeAllowed && !standaloneRoute;

  const maxWidthPx = getOrchestratorMaxWidth(viewportWidth);
  const effectiveWidthPx = clampOrchestratorWidth(widthPx, viewportWidth);

  useEffect(() => {
    const onResize = () => {
      setViewportWidth(window.innerWidth);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Keep T3's fixed ChatView titlebar controls anchored cleanly to the left of the single
  // far top-right Echo corner menu on thread routes (zero collision, zero duplicate toggle).
  useEffect(() => {
    const root = document.documentElement;
    if (showMergedCornerAnchor) {
      root.style.setProperty(
        "--workspace-controls-right",
        "calc(max(env(safe-area-inset-right) + 0.75rem, var(--workspace-native-controls-inset)) + 2.25rem)",
      );
    } else {
      root.style.removeProperty("--workspace-controls-right");
    }
    return () => {
      root.style.removeProperty("--workspace-controls-right");
    };
  }, [showMergedCornerAnchor]);

  // If a prompt is prefilled for Echo while viewing a server thread, open the merged `Echo`
  // surface tab directly inside that thread's right panel instead of spawning a second rail.
  useEffect(() => {
    if (modalOpen || !showMergedCornerAnchor || !draftPrompt) return;
    const threadRef = parseServerThreadRefFromPath(shownPathname);
    if (!threadRef) return;
    useRightPanelStore.getState().open(threadRef, "echo");
  }, [modalOpen, showMergedCornerAnchor, draftPrompt, shownPathname]);

  const activeProjectId = resolveEffectiveEchoProjectId(
    shownPathname,
    stickyProjectId,
    state,
    t3Threads,
  );
  const project = activeProjectId ? (state.projects.get(activeProjectId) ?? null) : null;

  const handleResizePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragOriginRef.current = { startX: event.clientX, startWidth: effectiveWidthPx };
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
      setWidthPx(effectiveWidthPx + 24);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      setWidthPx(effectiveWidthPx - 24);
    } else if (event.key === "Home" || event.key === "0") {
      event.preventDefault();
      resetWidth();
    }
  };

  const mergedCornerAnchor = showMergedCornerAnchor ? (
    <div
      data-echo-thread-corner-anchor=""
      inert={modalOpen}
      className="fixed top-[var(--workspace-controls-top)] right-[calc(env(safe-area-inset-right)+0.75rem)] wco:right-(--workspace-native-controls-inset) z-40 flex h-[var(--workspace-topbar-height)] items-center [-webkit-app-region:no-drag]"
    >
      <EchoCornerMenu />
    </div>
  ) : null;

  if (!visible) {
    return (
      <>
        <EchoGlobalShortcuts />
        {mergedCornerAnchor}
      </>
    );
  }

  const standaloneInner = (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-background text-foreground">
      {/* Borderless Topbar matching Board & Thread WorkspacePageHeader surface, height, and typography */}
      <header
        className={cn(
          "flex h-[var(--workspace-topbar-height)]! min-h-[var(--workspace-topbar-height)]! max-h-[var(--workspace-topbar-height)]! shrink-0 items-center justify-between gap-2 bg-background px-3",
          isElectron && isDesktop && "drag-region",
          isDesktop && "wco:pr-(--workspace-native-controls-inset)",
        )}
      >
        <div className="flex min-w-0 items-center gap-2 [-webkit-app-region:no-drag]">
          <BrainIcon className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate text-sm font-medium text-foreground">Orchestrator</span>
          {project ? (
            <Badge
              variant="outline"
              data-echo-orch-scope={project.id}
              className="max-w-36 shrink-0 gap-1.5 rounded-md px-2"
            >
              <ProjectMonogram name={project.name} color={project.color} size="xs" />
              <span className="truncate">{project.name}</span>
            </Badge>
          ) : (
            <Badge
              variant="outline"
              data-echo-orch-scope="all"
              className="shrink-0 rounded-md px-2 text-muted-foreground"
            >
              All
            </Badge>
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

          {isDesktop ? <EchoCornerMenu /> : null}
        </div>
      </header>

      <EchoOrchestratorBody
        background={modalOpen}
        onNavigateToAction={!isDesktop ? () => setMobileOpen(false) : undefined}
      />
    </div>
  );

  if (!isDesktop) {
    return (
      <>
        <EchoGlobalShortcuts />
        <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
          <SheetPopup
            side="right"
            showCloseButton={false}
            className="z-[60] w-[min(420px,calc(100vw-3rem))] max-w-none bg-background text-foreground p-0"
          >
            <SheetHeader className="sr-only">
              <SheetTitle>
                {project ? `${project.name} Orchestrator` : "Orchestrator"}
              </SheetTitle>
              <SheetDescription>
                Conversation panel with the orchestrator.
              </SheetDescription>
            </SheetHeader>
            {standaloneInner}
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
        inert={modalOpen}
        className="relative flex h-dvh shrink-0 flex-col border-l border-sidebar-border bg-background text-foreground"
        style={{ width: `${effectiveWidthPx}px` }}
      >
        {/* Left-edge interactive resize handle — matches T3 left SidebarRail subtle hover/drag color */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize orchestrator panel"
          aria-valuemin={ORCHESTRATOR_PANEL_MIN_WIDTH}
          aria-valuemax={maxWidthPx}
          aria-valuenow={effectiveWidthPx}
          tabIndex={0}
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={stopResize}
          onPointerCancel={stopResize}
          onLostPointerCapture={stopResize}
          onDoubleClick={resetWidth}
          onKeyDown={handleResizeKeyDown}
          className="group absolute inset-y-0 -left-2 z-20 flex w-4 cursor-col-resize touch-none items-center justify-center select-none focus-visible:outline-none"
        >
          <div
            className={cn(
              "h-full w-[2px] transition-colors",
              dragging
                ? "bg-sidebar-border"
                : "bg-transparent group-hover:bg-sidebar-border group-focus-visible:bg-sidebar-border",
            )}
          />
        </div>

        {standaloneInner}
      </aside>
    </>
  );
}
