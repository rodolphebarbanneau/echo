import { useOrderedActions } from "../sidebar/useSidebarOutline";
import { ComposerHost } from "./composerHost";
import { ConversationToggle } from "./ConversationToggle";
import { appendDraft, pendingConversationRequest } from "./threadSession";
import { useOrchestratorSession } from "./useOrchestratorSession";
import { selectActionsForThread, selectOpenActions } from "@echo/client-runtime/state/actions";
import {
  ECHO_RPC_METHODS,
  type SpaceId,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import { AlertCircleIcon, BrainIcon, InboxIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useEcho } from "../EchoProvider";
import { ThreadActionsSurface } from "../actions/ActionsSurface";
import { WorkspaceLoadingIndicator } from "../components/WorkspaceLoadingIndicator";
import { EchoCornerMenu } from "../components/EchoCornerMenu";
import { EchoGlobalShortcuts } from "../components/EchoGlobalShortcuts";
import { acquireLockedComposerFocus } from "../components/lockedComposerFocus";
import { useShownWorkspacePathname } from "../routes/EchoRouteView";
import { extractThreadRouteRef, hasRunningWake } from "../sidebar/scope";
import {
  isFullStageOrchestratorRoute,
  isOrchestratorRouteAllowed,
  isStandaloneOrchestratorRoute,
  useOrchestratorPanelStore,
} from "../stores/orchestratorPanelStore";
import { useEffectiveSpaceId } from "../sidebar/useEffectiveSpaceId";
import { DraftAssignmentBridge } from "../sidebar/DraftAssignmentBridge";
import { useOpenAction } from "../actions/useActionOrigin";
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
  readComposerDraftPrompt,
  useRightPanelStore,
} from "../t3";

const ROOT_STARTER_PROMPTS = [
  "What needs my attention across spaces?",
  "Summarize what the orchestrator handled today",
  "Which goals are behind schedule?",
] as const;

const SPACE_STARTER_PROMPTS = [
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
  const effective = useEffectiveSpaceId();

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

  const activeSpaceId = effective;
  const scopeWakeRunning = hasRunningWake(state, activeSpaceId);
  const hasWaitingActions = selectOpenActions(state, activeSpaceId).length > 0;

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
  overrideSpaceId,
  overrideThreadId,
  wideLayout = false,
  borderlessOrbit = false,
  hideWaitingPill = false,
  hideStatusStrip = false,
  onNavigateToAction,
  onWaitingPillClick,
  onCloseConversation,
}: {
  readonly hostRef?: ScopedThreadRef | null;
  readonly background?: boolean;
  readonly overrideSpaceId?: SpaceId | null | undefined;
  readonly overrideThreadId?: ThreadId | null | undefined;
  readonly wideLayout?: boolean | undefined;
  readonly borderlessOrbit?: boolean | undefined;
  readonly hideWaitingPill?: boolean | undefined;
  readonly hideStatusStrip?: boolean | undefined;
  readonly onNavigateToAction?: (() => void) | undefined;
  readonly onCloseConversation?: (() => void) | undefined;
  readonly onWaitingPillClick?: (() => void) | undefined;
}) {
  const openAction = useOpenAction();
  const { state, status, error, mutate, retryConnection } = useEcho();

  const effective = useEffectiveSpaceId();
  const focusComposerNonce = useOrchestratorPanelStore((s) => s.focusComposerNonce);
  const clearDraftPrompt = useOrchestratorPanelStore((s) => s.clearDraftPrompt);

  const [sendingStarter, setSendingStarter] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const releaseLockedFocusRef = useRef<(() => void) | null>(null);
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
        target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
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

  const activeSpaceId = overrideSpaceId !== undefined ? overrideSpaceId : effective;
  const {
    space,
    spaceReady,
    effectiveEnvironmentId,
    effectiveThreadId,
    liveThreadRef,
    threadShell,
    ensureError,
    retry,
  } = useOrchestratorSession(activeSpaceId, { background, overrideThreadId });
  const draftPrompt = useOrchestratorPanelStore((s) =>
    s.draftSpaceId === activeSpaceId ? s.draftPrompt : null,
  );

  // Inject prefilled prompts into the live T3 composer once the thread shell is ready.
  useEffect(() => {
    if (background || overrideThreadId || !spaceReady || !draftPrompt || !liveThreadRef || !threadShell) return;
    useComposerDraftStore
      .getState()
      .setPrompt(liveThreadRef, appendDraft(readComposerDraftPrompt(liveThreadRef), draftPrompt));
    clearDraftPrompt();
    const raf = window.requestAnimationFrame(() => {
      const editable = containerRef.current?.querySelector<HTMLElement>('[contenteditable="true"]');
      editable?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [background, overrideThreadId, spaceReady, draftPrompt, liveThreadRef, threadShell, clearDraftPrompt]);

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

  const scopeWakeRunning = hasRunningWake(state, activeSpaceId);
  const scopeOpenActions = useOrderedActions(selectOpenActions(state, activeSpaceId),activeSpaceId);
  const firstOpenAction = scopeOpenActions[0] ?? null;

  const isThreadEmpty =
    threadShell !== null &&
    pendingConversationRequest(threadShell) === null &&
    threadShell.visibleItemCount === 0 &&
    threadShell.latestRun === null &&
    threadShell.latestUserMessageAt === null &&
    !scopeWakeRunning;

  const handlePickStarter = async (prompt: string) => {
    if (sendingStarter !== null) return;
    setSendingStarter(prompt);
    try {
      await mutate<{
        readonly environmentId: EnvironmentId;
        readonly threadId: ThreadId;
        readonly runId: string | null;
      }>(ECHO_RPC_METHODS.orchestratorSend, {
        spaceId: activeSpaceId,
        message: prompt,
      });
    } catch (err) {
      toastManager.add({
        title: "Could not send prompt",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
      if (liveThreadRef) {
        useComposerDraftStore
          .getState()
          .setPrompt(liveThreadRef, appendDraft(readComposerDraftPrompt(liveThreadRef), prompt));
        window.requestAnimationFrame(() => {
          const editable = containerRef.current?.querySelector<HTMLElement>(
            '[contenteditable="true"]',
          );
          editable?.focus();
        });
      }
    } finally {
      setSendingStarter(null);
    }
  };

  const starterPrompts = space ? SPACE_STARTER_PROMPTS : ROOT_STARTER_PROMPTS;
  const sideChatPaneAttr = effectiveThreadId ?? "echo-orchestrator";
  const embeddedHostRef = hostRef ?? liveThreadRef;

  return (
    <div
      ref={containerRef}
      data-side-chat-pane={sideChatPaneAttr}
      data-echo-orch-scope={space ? space.id : "all"}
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
                openAction(firstOpenAction.id, { spaceId: activeSpaceId });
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
        {spaceReady &&
        liveThreadRef !== null &&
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
                    <ComposerHost
                      value={{
                        floating: false,
                        action: onCloseConversation ? (
                          <ConversationToggle
                            variant={borderlessOrbit ? "orbit" : "board"}
                            expanded
                            onToggle={onCloseConversation}
                          />
                        ) : null,
                      }}
                    >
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
                    </ComposerHost>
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
                    <BrainIcon aria-hidden="true" size={wideLayout || borderlessOrbit ? 26 : 20} />
                  </div>
                  <h2
                    className={cn(
                      "font-semibold text-foreground",
                      wideLayout || borderlessOrbit
                        ? "mt-4 text-lg tracking-[-0.02em]"
                        : "mt-3.5 text-sm tracking-[-0.01em]",
                    )}
                  >
                    {space ? `${space.name} orchestrator` : "Orchestrator"}
                  </h2>
                  <p
                    className={cn(
                      "leading-relaxed text-pretty text-muted-foreground",
                      wideLayout || borderlessOrbit
                        ? "mt-1.5 max-w-[40ch] text-sm"
                        : "mt-1.5 max-w-[30ch] text-xs",
                    )}
                  >
                    {space
                      ? `Monitors ${space.name}'s goals, threads, and Actions, or tell it what to work on next.`
                      : "Monitors your spaces, tracks goals, and brings you only the Actions that need your call."}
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
              {status === "unavailable" ? "Echo Master is offline" : "Could not open orchestrator"}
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
                  retry();
                }
              }}
            >
              <RefreshCwIcon className="size-3.5" />
              <span>Retry</span>
            </Button>
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center px-5 py-6">
            <WorkspaceLoadingIndicator message="Preparing orchestrator…" />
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
export function EchoOrchestratorSurface({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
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

  const effective = useEffectiveSpaceId();

  const routeAllowed = isOrchestratorRouteAllowed(shownPathname);
  const standaloneRoute = isStandaloneOrchestratorRoute(shownPathname);
  const fullStageOrchestrator = isFullStageOrchestratorRoute(shownPathname);
  const isOrbitRoute = shownPathname === "/echo/orbit" || shownPathname.startsWith("/echo/orbit/");
  const showMergedCornerAnchor =
    routeAllowed &&
    !standaloneRoute &&
    !isOrbitRoute &&
    (shownPathname.startsWith("/draft/") || parseServerThreadRefFromPath(shownPathname) !== null);

  const activeSpaceId = effective;

  const draftPrompt = useOrchestratorPanelStore((s) =>
    s.draftSpaceId === activeSpaceId ? s.draftPrompt : null,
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
    if (activeSpaceId) {
      void navigate({
        to: "/echo/spaces/$spaceId/orchestrator",
        params: { spaceId: activeSpaceId },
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
    activeSpaceId,
    navigate,
  ]);

  return (
    <>
      <DraftAssignmentBridge />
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
