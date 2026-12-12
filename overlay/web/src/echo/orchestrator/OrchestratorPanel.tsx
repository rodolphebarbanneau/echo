import {
  selectActionsForThread,
  selectOpenActions,
} from "@echo/client-runtime/state/actions";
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
  RefreshCwIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useEcho } from "../EchoProvider";
import { ThreadActionsSurface } from "../actions/ActionsSurface";
import { EchoMark } from "../components/EchoBrand";
import { EchoCornerMenu } from "../components/EchoCornerMenu";
import { EchoGlobalShortcuts } from "../components/EchoGlobalShortcuts";
import { acquireLockedComposerFocus } from "../components/lockedComposerFocus";
import { useShownWorkspacePathname } from "../routes/EchoRouteView";
import {
  extractThreadRouteRef,
  hasRunningWake,
  resolveEffectiveEchoProjectId,
  resolveHomeOrchestratorThreadId,
} from "../sidebar/EchoSidebar.logic";
import {
  isFullStageOrchestratorRoute,
  isOrchestratorRouteAllowed,
  isStandaloneOrchestratorRoute,
  useOrchestratorPanelStore,
} from "../stores/orchestratorPanelStore";
import { useSidebarScopeStore } from "../stores/sidebarScopeStore";
import {
  BackgroundThreadContext,
  Button,
  ChatView,
  ComposerHandleContext,
  HiddenThreadContext,
  Spinner,
  cn,
  scopeThreadRef,
  t3Msg,
  toastManager,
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

function releaseLockedFocusRefHandle(ref: { current: (() => void) | null }): void {
  const release = ref.current;
  if (release !== null) {
    ref.current = null;
    release();
  }
}

function parseServerThreadRefFromPath(pathname: string): ScopedThreadRef | null {
  const ref = extractThreadRouteRef(pathname);
  if (!ref) return null;
  return scopeThreadRef(ref.environmentId as EnvironmentId, ref.threadId as ThreadId);
}

/** Icon used by T3's `RightPanelTabs` surface launcher and `+` menu for the Orchestrator surface. */
export function EchoSurfaceIcon({ className }: { readonly className?: string | undefined }) {
  return <BrainIcon className={cn("size-4 shrink-0", className)} />;
}

/** Icon used by T3's `RightPanelTabs` surface launcher and `+` menu for the thread Actions surface. */
export function EchoActionsSurfaceIcon({ className }: { readonly className?: string | undefined }) {
  return <InboxIcon className={cn("size-4 shrink-0", className)} />;
}

export function echoSurfaceTitle(kind: "echo" | "echo-actions"): string {
  return kind === "echo-actions" ? "Actions" : "Orchestrator";
}

export function echoSurfaceAddActions(
  onAddEcho?: ((kind: "echo" | "echo-actions") => void) | undefined,
) {
  if (!onAddEcho) return [];
  return [
    {
      label: t3Msg("Orchestrator"),
      icon: EchoSurfaceIcon,
      shortcut: "O",
      available: true,
      disabledReason: "",
      onClick: () => onAddEcho("echo"),
    },
    {
      label: t3Msg("Actions"),
      icon: EchoActionsSurfaceIcon,
      shortcut: "A",
      available: true,
      disabledReason: "",
      onClick: () => onAddEcho("echo-actions"),
    },
  ] as const;
}

/** Tab bar icon for Echo surfaces in T3's thread right panel (includes live status dot). */
export function EchoSurfaceTabIcon({
  kind = "echo",
}: {
  readonly kind?: "echo" | "echo-actions" | undefined;
}) {
  const { pathname: shownPathname } = useShownWorkspacePathname();
  const { state } = useEcho();
  const t3Threads = useT3ThreadShells();
  const stickyProjectId = useSidebarScopeStore((s) => s.activeProjectId);

  if (kind === "echo-actions") {
    const threadRef = parseServerThreadRefFromPath(shownPathname);
    const hasThreadOpenActions = threadRef
      ? selectActionsForThread(state, threadRef.environmentId, threadRef.threadId).some(
          (a) => a.status === "open",
        )
      : false;
    return (
      <>
        <InboxIcon className="size-3 shrink-0" />
        {hasThreadOpenActions ? (
          <span
            className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-warning"
            aria-hidden
          />
        ) : null}
      </>
    );
  }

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
 * Shared live Orchestrator conversation body used inside the full-stage `OrchestratorView`,
 * inside T3 Code's native thread right panel (`EchoOrchestratorSurface`),
 * and inside Orbit's unboxed Open-Canvas conversation (`OrbitComposer`).
 */
export function EchoOrchestratorBody({
  hostRef = null,
  background = false,
  overrideProjectId,
  overrideThreadId,
  wideLayout = false,
  borderlessOrbit = false,
  hideWaitingPill = false,
  hideStatusStrip = false,
  onNavigateToAction,
  onWaitingPillClick,
}: {
  readonly hostRef?: ScopedThreadRef | null;
  readonly background?: boolean;
  readonly overrideProjectId?: EchoProjectId | null | undefined;
  readonly overrideThreadId?: ThreadId | null | undefined;
  readonly wideLayout?: boolean | undefined;
  readonly borderlessOrbit?: boolean | undefined;
  readonly hideWaitingPill?: boolean | undefined;
  readonly hideStatusStrip?: boolean | undefined;
  readonly onNavigateToAction?: (() => void) | undefined;
  readonly onWaitingPillClick?: (() => void) | undefined;
}) {
  const { pathname: shownPathname } = useShownWorkspacePathname();
  const navigate = useNavigate();
  const { state, status, error, activeMasterEnvironmentId, mutate, retryConnection } = useEcho();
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
  const [sendingStarter, setSendingStarter] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const releaseLockedFocusRef = useRef<(() => void) | null>(null);
  const inFlightScopesRef = useRef<Set<string>>(new Set());
  const lastHandledFocusNonceRef = useRef<number>(focusComposerNonce);

  const acquireLockedFocus = () => {
    if (releaseLockedFocusRef.current === null) {
      releaseLockedFocusRef.current = acquireLockedComposerFocus();
    }
  };

  // Scope portal-rendered Model Picker permission hiding strictly to interactions inside Echo
  // orchestrator chat using the shared ref-counted focus lock so sibling panes never race.
  useEffect(() => {
    const handleGlobalInteraction = (event: Event) => {
      if (releaseLockedFocusRef.current === null) return;
      const target = event.target;
      const element =
        target instanceof Element
          ? target
          : target instanceof Node
            ? target.parentElement
            : null;
      if (element && containerRef.current?.contains(element)) {
        return;
      }
      if (element?.closest('[data-slot="popover-popup"], [data-slot="menu-popup"]')) {
        return;
      }
      releaseLockedFocusRefHandle(releaseLockedFocusRef);
    };
    window.addEventListener("pointerdown", handleGlobalInteraction, true);
    window.addEventListener("focusin", handleGlobalInteraction, true);
    return () => {
      window.removeEventListener("pointerdown", handleGlobalInteraction, true);
      window.removeEventListener("focusin", handleGlobalInteraction, true);
      releaseLockedFocusRefHandle(releaseLockedFocusRef);
    };
  }, []);

  const activeProjectId =
    overrideProjectId !== undefined
      ? overrideProjectId
      : resolveEffectiveEchoProjectId(shownPathname, stickyProjectId, state, t3Threads);
  const scopeKey = activeProjectId ?? "home";
  const project = activeProjectId ? (state.projects.get(activeProjectId) ?? null) : null;
  const projectReady = activeProjectId === null || project !== null;
  const masterEnv = [...state.environments.values()].find((e) => e.role === "master") ?? null;

  const syncedThreadId: ThreadId | null = project
    ? (project.orchestratorThreadId ?? null)
    : resolveHomeOrchestratorThreadId(state);

  const ensuredThread = ensuredThreadsByScope[scopeKey] ?? null;
  const effectiveEnvironmentId: EnvironmentId | null =
    (overrideThreadId ?? syncedThreadId) && masterEnv
      ? masterEnv.environmentId
      : (ensuredThread?.environmentId ?? masterEnv?.environmentId ?? activeMasterEnvironmentId);
  const effectiveThreadId: ThreadId | null =
    overrideThreadId ?? syncedThreadId ?? ensuredThread?.threadId ?? null;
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
    if (overrideThreadId) return;
    if (status !== "connected" || !projectReady) return;
    if (liveThreadRef !== null) return;
    if (ensureError !== null) return;
    ensureThreadForScope(scopeKey, activeProjectId);
  }, [
    overrideThreadId,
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

  const handlePickStarter = async (prompt: string) => {
    if (sendingStarter !== null) return;
    setSendingStarter(prompt);
    if (liveThreadRef) {
      useComposerDraftStore.getState().setPrompt(liveThreadRef, "");
    }
    try {
      await mutate<{
        readonly environmentId: EnvironmentId;
        readonly threadId: ThreadId;
        readonly runId: string | null;
      }>(ECHO_RPC_METHODS.orchestratorSend, {
        echoProjectId: activeProjectId,
        message: prompt,
      });
    } catch (err) {
      toastManager.add({
        title: "Could not send prompt",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
      if (liveThreadRef) {
        useComposerDraftStore.getState().setPrompt(liveThreadRef, prompt);
        window.requestAnimationFrame(() => {
          const editable =
            containerRef.current?.querySelector<HTMLElement>('[contenteditable="true"]');
          editable?.focus();
        });
      }
    } finally {
      setSendingStarter(null);
    }
  };

  const starterPrompts = project ? PROJECT_STARTER_PROMPTS : HOME_STARTER_PROMPTS;
  const sideChatPaneAttr = effectiveThreadId ?? "echo-orchestrator";
  const embeddedHostRef = hostRef ?? liveThreadRef;

  return (
    <div
      ref={containerRef}
      data-side-chat-pane={sideChatPaneAttr}
      data-echo-orch-scope={project ? project.id : "all"}
      onPointerDownCapture={acquireLockedFocus}
      onFocusCapture={acquireLockedFocus}
      onBlurCapture={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && containerRef.current?.contains(next)) {
          return;
        }
        if (
          next instanceof Element &&
          next.closest('[data-slot="popover-popup"], [data-slot="menu-popup"]')
        ) {
          return;
        }
        if (next !== null) {
          releaseLockedFocusRefHandle(releaseLockedFocusRef);
        }
      }}
      className={cn(
        "flex min-h-0 flex-1 flex-col overflow-hidden text-foreground",
        borderlessOrbit ? "bg-transparent" : "bg-background",
      )}
    >
      {!hideStatusStrip && (scopeWakeRunning || (!hideWaitingPill && firstOpenAction)) ? (
        <div
          className={cn(
            "flex shrink-0 flex-wrap items-center gap-1.5 pb-2.5 text-2xs text-muted-foreground",
            wideLayout ? "mx-auto w-full max-w-[780px] px-5 pt-1" : "px-3",
          )}
        >
          {scopeWakeRunning ? (
            <span className="inline-flex items-center gap-1 rounded-md bg-info/14 px-2 py-0.5 font-medium text-info-foreground">
              <Spinner size="xs" />
              <span>Thinking…</span>
            </span>
          ) : !hideWaitingPill && firstOpenAction ? (
            <button
              type="button"
              onClick={() => {
                if (onWaitingPillClick) {
                  onWaitingPillClick();
                  return;
                }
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
              data-echo-orchestrator-empty={isThreadEmpty ? "true" : undefined}
              data-echo-locked-composer=""
              className={cn(
                "flex min-h-0 flex-1 flex-col overflow-hidden [&_[data-resting-block=mode]]:!hidden [&_[data-resting-controls-overflow]]:!hidden",
                !wideLayout &&
                  !borderlessOrbit &&
                  "[&_.chat-composer-lane]:!px-3 [&_.messages-timeline-scroll]:!px-3",
                borderlessOrbit && "ob-chat-canvas mx-auto w-full max-w-[740px]",
              )}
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
              <div
                data-echo-orchestrator-empty-hero=""
                className={cn(
                  "scrollbar-gutter-both pointer-events-none absolute inset-x-0 top-0 z-10 flex flex-col items-center overflow-y-auto px-6 py-8 text-center",
                  wideLayout || borderlessOrbit ? "bottom-40" : "bottom-36",
                )}
              >
                <div className="pointer-events-auto my-auto flex w-full max-w-[620px] flex-col items-center">
                  <div
                    className={cn(
                      "inline-flex items-center justify-center rounded-full bg-foreground/[0.04] ring-1 ring-border/50",
                      wideLayout || borderlessOrbit ? "size-12" : "size-10",
                    )}
                  >
                    <EchoMark
                      size={wideLayout || borderlessOrbit ? 26 : 20}
                      working={scopeWakeRunning}
                    />
                  </div>
                  <h2
                    className={cn(
                      "font-semibold text-foreground",
                      wideLayout || borderlessOrbit
                        ? "mt-4 text-lg tracking-[-0.02em]"
                        : "mt-3.5 text-sm tracking-[-0.01em]",
                    )}
                  >
                    {project ? `${project.name} orchestrator` : "Orchestrator"}
                  </h2>
                  <p
                    className={cn(
                      "leading-relaxed text-pretty text-muted-foreground",
                      wideLayout || borderlessOrbit
                        ? "mt-1.5 max-w-[40ch] text-sm"
                        : "mt-1.5 max-w-[30ch] text-xs",
                    )}
                  >
                    {project
                      ? `Monitors ${project.name}'s goals, threads, and Actions, or tell it what to work on next.`
                      : "Monitors your projects, tracks goals, and brings you only the Actions that need your call."}
                  </p>

                  <div
                    className={cn(
                      "flex flex-wrap justify-center",
                      wideLayout || borderlessOrbit ? "mt-6 gap-2" : "mt-4 gap-1.5",
                    )}
                  >
                    {starterPrompts.map((prompt) => {
                      const isSendingThis = sendingStarter === prompt;
                      return (
                        <button
                          key={prompt}
                          type="button"
                          data-echo-starter-prompt=""
                          disabled={sendingStarter !== null}
                          onClick={() => void handlePickStarter(prompt)}
                          className={cn(
                            "inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border/75 bg-card/55 text-center text-muted-foreground transition-colors hover:border-border hover:bg-accent/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-60",
                            wideLayout || borderlessOrbit
                              ? "px-3.5 py-1.5 text-xs"
                              : "px-2.5 py-1 text-2xs",
                          )}
                        >
                          {isSendingThis ? <Spinner size="xs" /> : null}
                          <span>{prompt}</span>
                        </button>
                      );
                    })}
                  </div>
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
            <EchoMark size={24} working />
            <div className="inline-flex items-center gap-2 text-xs text-muted-foreground">
              <Spinner size="xs" />
              <span>Preparing orchestrator…</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Native `Orchestrator` surface mounted inside T3 Code's worker thread right panel.
 * Matches T3 Code's `SideThreadPane` subagent surface: the right-panel tab bar already names
 * the surface (with live status dot) and owns maximize/close controls, so the body flows
 * directly into the live conversation with zero extra stacked sub-headers.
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
      <EchoOrchestratorBody hostRef={threadRef} hideStatusStrip />
    </div>
  );
}

/** Dispatches native Echo right-panel surfaces (`echo` & `echo-actions`) on worker threads. */
export function EchoThreadSurface({
  kind,
  threadRef,
}: {
  readonly kind: "echo" | "echo-actions";
  readonly threadRef: ScopedThreadRef;
}) {
  if (kind === "echo-actions") {
    return <ThreadActionsSurface threadRef={threadRef} />;
  }
  return <EchoOrchestratorSurface threadRef={threadRef} />;
}

/**
 * Shell companion mounted inside `AppSidebarLayout`.
 * Standard `/echo/*` routes now use a clean 2-column layout (Boards show a floating bottom
 * Orchestrator composer and conversations open full-stage at `/echo/orchestrator`), so no
 * permanent docked right-hand rail is rendered here.
 * Keeps `<EchoGlobalShortcuts />`, thread-route corner chrome alignment, and automatic prompt
 * handoff to the worker thread's `Orchestrator` surface or full-stage Orchestrator route.
 */
export function OrchestratorPanel() {
  const navigate = useNavigate();
  const { pathname: shownPathname, modalOpen } = useShownWorkspacePathname();
  const { state } = useEcho();
  const t3Threads = useT3ThreadShells();

  const stickyProjectId = useSidebarScopeStore((s) => s.activeProjectId);
  const draftPrompt = useOrchestratorPanelStore((s) => s.draftPrompt);

  const routeAllowed = isOrchestratorRouteAllowed(shownPathname);
  const standaloneRoute = isStandaloneOrchestratorRoute(shownPathname);
  const fullStageOrchestrator = isFullStageOrchestratorRoute(shownPathname);
  const isOrbitRoute =
    shownPathname === "/echo/orbit" || shownPathname.startsWith("/echo/orbit/");
  const showMergedCornerAnchor = routeAllowed && !standaloneRoute && !isOrbitRoute;

  const activeProjectId = resolveEffectiveEchoProjectId(
    shownPathname,
    stickyProjectId,
    state,
    t3Threads,
  );

  // Keep T3's fixed ChatView titlebar controls anchored cleanly to the left of the single
  // far top-right Echo corner menu on thread routes (zero collision, zero duplicate toggle).
  useEffect(() => {
    const root = document.documentElement;
    if (showMergedCornerAnchor) {
      root.style.setProperty(
        "--workspace-controls-right",
        "calc(max(var(--echo-chrome-edge-end), var(--workspace-native-controls-inset)) + 2.5rem - 1px)",
      );
    } else {
      root.style.removeProperty("--workspace-controls-right");
    }
    return () => {
      root.style.removeProperty("--workspace-controls-right");
    };
  }, [showMergedCornerAnchor]);

  // If a prompt is prefilled for Echo while viewing a worker thread, open the merged `Orchestrator`
  // surface tab directly inside that thread's right panel.
  useEffect(() => {
    if (modalOpen || !showMergedCornerAnchor || !draftPrompt) return;
    const threadRef = parseServerThreadRefFromPath(shownPathname);
    if (!threadRef) return;
    useRightPanelStore.getState().open(threadRef, "echo");
  }, [modalOpen, showMergedCornerAnchor, draftPrompt, shownPathname]);

  // If a prompt is prefilled on a standard Echo page (Board / Goal / Action), navigate to the
  // full-stage Orchestrator view so `EchoOrchestratorBody` receives the prefilled draft.
  useEffect(() => {
    if (modalOpen || !draftPrompt || !standaloneRoute || fullStageOrchestrator || isOrbitRoute) {
      return;
    }
    if (activeProjectId) {
      void navigate({
        to: "/echo/projects/$projectId/orchestrator",
        params: { projectId: activeProjectId },
      });
    } else {
      void navigate({ to: "/echo/orchestrator" });
    }
  }, [
    modalOpen,
    draftPrompt,
    standaloneRoute,
    fullStageOrchestrator,
    isOrbitRoute,
    activeProjectId,
    navigate,
  ]);

  return (
    <>
      <EchoGlobalShortcuts />
      {showMergedCornerAnchor ? (
        <div
          data-echo-thread-corner-anchor=""
          inert={modalOpen}
          className="fixed top-[var(--workspace-controls-top)] right-(--echo-chrome-edge-end) wco:right-(--workspace-native-controls-inset) z-40 flex h-[var(--workspace-topbar-height)] items-center [-webkit-app-region:no-drag]"
        >
          <EchoCornerMenu />
        </div>
      ) : null}
    </>
  );
}
