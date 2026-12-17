import { msg } from "gt-react";
import { HelperBrowser } from "../actions/AssistanceSession";
import { ComposerHost, type ComposerControls } from "./composerHost";
import {
  AutomationStatusBanner,
  AutomationStopDialogHost,
  PausedComposerNotice,
} from "./AutomationControls";
import type { OrchestratorDetailsSlot } from "./OrchestratorDetails";
import { takeComposerEntry } from "./composerEntry";
import { appendDraft, pendingConversationRequest, useConnectingDrafts } from "./threadSession";
import { useOrchestratorSession } from "./useOrchestratorSession";
import { selectActionsForThread } from "@echo/client/state/actions";
import {
  ECHO_RPC_METHODS,
  profileFromSelection,
  type SpaceId,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import { AlertCircleIcon, BrainIcon, InboxIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { EchoOfflineBanner, useEcho } from "../EchoProvider";
import { useConversationActionLink } from "../actions/useActionOrigin";
import { createLazyBoundary } from "../lazyBoundary";
import { WorkspaceLoadingIndicator } from "../components/WorkspaceLoadingIndicator";
import { EchoCornerMenu } from "../components/EchoCornerMenu";
import { GlobalShortcuts } from "../components/GlobalShortcuts";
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
import {
  BackgroundThreadContext,
  Button,
  ChatView,
  ComposerHandleContext,
  ComposerSurface,
  HiddenThreadContext,
  Spinner,
  cn,
  getLazyBoundaryOptions,
  scopeThreadRef,
  toastManager,
  useComposerDraftStore,
  useEnvironment,
  readComposerDraftPrompt,
  useRightPanelStore,
} from "../t3";

// The shell owns the panel tabs. Only the open Actions tab needs its detail UI.
const ThreadActionsSurface = createLazyBoundary(
  () =>
    import("../actions/ActionsSurface").then((module) => ({
      default: module.ThreadActionsSurface,
    })),
  getLazyBoundaryOptions(),
);

function OrchestratorConnectionBanner({ environmentId }: { environmentId: EnvironmentId }) {
  const environment = useEnvironment(environmentId);
  // ChatView owns machine reconnection, including its grace period and approval prompts.
  // Echo can lose its own stream or workspace connection while that machine is healthy.
  if (environment?.label && environment.connection.phase !== "connected") return null;
  return <EchoOfflineBanner />;
}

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
      label: msg("Orchestrator"),
      icon: EchoSurfaceIcon,
      shortcut: "O",
      available: true,
      disabledReason: "",
      onClick: () => onAddEcho("echo"),
    },
    {
      label: msg("Actions"),
      icon: EchoActionsSurfaceIcon,
      shortcut: "A",
      available: true,
      disabledReason: "",
      onClick: () => onAddEcho("echo-actions"),
    },
  ] as const;
}

/** Tab bar icon for Echo surfaces in T3's thread right panel. */
export function EchoSurfaceTabIcon({
  kind = "echo",
}: {
  readonly kind?: "echo" | "echo-actions" | undefined;
}) {
  const { pathname: shownPathname } = useShownWorkspacePathname();
  const { state } = useEcho();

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

  return <BrainIcon className="size-3 shrink-0" />;
}

/**
 * Shared live conversation for Standard and Orbit (`OrchestratorView`)
 * and T3 Code's native thread panel (`EchoOrchestratorSurface`).
 */
export function EchoOrchestratorBody({
  hostRef = null,
  background = false,
  overrideSpaceId,
  wideLayout = false,
  details,
  borderlessOrbit = false,
}: {
  readonly hostRef?: ScopedThreadRef | null;
  readonly background?: boolean;
  readonly overrideSpaceId?: SpaceId | null | undefined;
  readonly wideLayout?: boolean | undefined;
  readonly details?: OrchestratorDetailsSlot | undefined;
  readonly borderlessOrbit?: boolean | undefined;
}) {
  const { state, status, error, mutate, retryConnection, activeHostEnvironmentId } = useEcho();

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
  const openConversationAction = useConversationActionLink(activeSpaceId);
  const [composing, setComposing] = useState(false);
  const draftInput = useRef<HTMLTextAreaElement>(null);
  const draftFocused = useRef(false);
  const {
    key,
    pending,
    space,
    spaceReady,
    effectiveEnvironmentId,
    effectiveThreadId,
    liveThreadRef,
    threadShell,
    ensureError,
    retry,
  } = useOrchestratorSession(activeSpaceId, { background, composing });

  const foreground = (wideLayout || borderlessOrbit) && !background;
  const needsDraft = spaceReady && (!threadShell || !liveThreadRef || composing);
  const register = (controls: ComposerControls) => {
    if (!foreground) return;
    const request = pendingConversationRequest(threadShell);
    const entry = takeComposerEntry(key, !request && controls.voice === "checking");
    const restoreFocus = draftFocused.current;
    draftFocused.current = false;
    if ((!entry && !restoreFocus) || request) return;
    controls.focus();
    if (!entry?.voice || controls.voice === "checking") return;
    if (!controls.voice) {
      toastManager.add({ title: "Voice input is unavailable", type: "info" });
    } else if (entry.voice === true) {
      void controls.voice.start();
    } else {
      entry.voice.start(controls.voice);
    }
  };

  useLayoutEffect(() => {
    if (!foreground || !needsDraft || !draftInput.current) return;
    const entry = takeComposerEntry(key);
    if (!entry) return;
    draftInput.current.focus();
    if (entry.voice) toastManager.add({ title: "Voice input is unavailable", type: "info" });
  }, [foreground, needsDraft, key]);

  const draftPrompt = useOrchestratorPanelStore((s) =>
    s.hostEnvironmentId === activeHostEnvironmentId && s.draftSpaceId === activeSpaceId
      ? s.draftPrompt
      : null,
  );

  // Inject prefilled prompts into the live T3 composer once the thread shell is ready.
  useEffect(() => {
    if (background || !spaceReady || !draftPrompt || !liveThreadRef || !threadShell) return;
    useComposerDraftStore
      .getState()
      .setPrompt(liveThreadRef, appendDraft(readComposerDraftPrompt(liveThreadRef), draftPrompt));
    clearDraftPrompt();
    const raf = window.requestAnimationFrame(() => {
      const editable = containerRef.current?.querySelector<HTMLElement>('[contenteditable="true"]');
      editable?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [background, spaceReady, draftPrompt, liveThreadRef, threadShell, clearDraftPrompt]);

  // Slash targets the visible thread, including a draft written while connecting.
  useEffect(() => {
    if (background || focusComposerNonce === lastHandledFocusNonceRef.current) return;
    const input =
      draftInput.current ??
      containerRef.current?.querySelector<HTMLElement>('[contenteditable="true"]');
    if (!input) return;
    lastHandledFocusNonceRef.current = focusComposerNonce;
    input.focus();
  }, [background, focusComposerNonce]);

  const scopeWakeRunning = hasRunningWake(state, activeSpaceId);
  const isAutomationPaused = state.automationPause !== null;

  const isThreadEmpty =
    threadShell !== null &&
    pendingConversationRequest(threadShell) === null &&
    threadShell.visibleItemCount === 0 &&
    threadShell.latestRun === null &&
    threadShell.latestUserMessageAt === null &&
    !scopeWakeRunning;

  const handlePickStarter = async (prompt: string) => {
    if (sendingStarter !== null || isAutomationPaused) return;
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
  // T3's canvas sets the lane insets for inline details on both the timeline and composer.
  const emptyState = isThreadEmpty ? (
    <div
      data-echo-orchestrator-empty-hero=""
      className={cn(
        "chat-banner-lane scrollbar-gutter-both pointer-events-none absolute top-0 z-10 flex flex-col items-center overflow-y-auto px-6 py-8 text-center",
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
                disabled={sendingStarter !== null || isAutomationPaused}
                onClick={() => void handlePickStarter(prompt)}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border/75 bg-card/55 text-center text-muted-foreground transition-colors hover:border-border hover:bg-accent/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-60",
                  wideLayout || borderlessOrbit ? "px-3.5 py-1.5 text-xs" : "px-2.5 py-1 text-2xs",
                )}
              >
                {isSendingThis ? <Spinner size="xs" /> : null}
                <span>{prompt}</span>
              </button>
            );
          })}
        </div>
        {isAutomationPaused ? (
          <p className="mt-3 max-w-[36ch] text-xs text-warning-foreground">
            Workspace automation is paused. Resume automation to run starter prompts, or ask a
            read-only question below.
          </p>
        ) : null}
      </div>
    </div>
  ) : null;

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
      {/* Conversation Body — ALWAYS mounts the real embedded T3 Code ChatView */}
      <AutomationStatusBanner />
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {spaceReady &&
        !composing &&
        liveThreadRef !== null &&
        embeddedHostRef !== null &&
        threadShell !== null &&
        effectiveEnvironmentId !== null &&
        effectiveThreadId !== null ? (
          <>
            <OrchestratorConnectionBanner environmentId={effectiveEnvironmentId} />
            <div
              data-side-chat-pane={effectiveThreadId}
              data-echo-orchestrator-chat=""
              onClickCapture={openConversationAction}
              data-echo-orchestrator-empty={isThreadEmpty ? "true" : undefined}
              data-echo-locked-composer=""
              className={cn(
                "flex min-h-0 flex-1 flex-col overflow-hidden [&_[data-resting-block=mode]]:!hidden [&_[data-resting-controls-overflow]]:!hidden",
                !wideLayout &&
                  !borderlessOrbit &&
                  "[&_.chat-composer-lane]:!px-3 [&_.messages-timeline-scroll]:!px-3",
                borderlessOrbit && "ob-chat-canvas w-full",
              )}
            >
              <BackgroundThreadContext value>
                <HiddenThreadContext value={background}>
                  <ComposerHandleContext value={null}>
                    <ComposerHost
                      value={{
                        register,
                        details,
                        emptyState,
                        setModel: (selection) =>
                          mutate(ECHO_RPC_METHODS.orchestratorSetProfile, {
                            spaceId: activeSpaceId,
                            profile: profileFromSelection(selection),
                          }),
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
            <PausedComposerNotice />
          </>
        ) : status === "unavailable" || ensureError !== null ? (
          <div className="flex flex-1 flex-col items-center justify-center px-5 py-6 text-center">
            <AlertCircleIcon className="size-6 text-destructive-foreground" />
            <h2 className="mt-3 text-sm font-semibold text-foreground">
              {status === "unavailable"
                ? "Can’t connect to workspace"
                : "Could not open orchestrator"}
            </h2>
            <p className="mt-1 max-w-[30ch] text-xs leading-relaxed text-pretty text-muted-foreground">
              {status === "unavailable"
                ? (!state.hydrated && error) || "Check that the workspace host is running."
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
      {(wideLayout || borderlessOrbit) && needsDraft && (
        <div className="chat-composer-lane shrink-0" data-echo-orchestrator-draft="">
          <ComposerSurface.Shell>
            <ComposerSurface.Host>
              <textarea
                ref={draftInput}
                aria-label="Orchestrator draft"
                placeholder="Draft a message…"
                className="block min-h-16 w-full resize-none bg-transparent px-4 pt-3 text-sm outline-none"
                value={pending?.draft ?? ""}
                onChange={(event) =>
                  useConnectingDrafts.getState().edit(key, event.currentTarget.value)
                }
                onFocus={() => {
                  draftFocused.current = true;
                }}
                onBlur={() => {
                  draftFocused.current = false;
                }}
                onCompositionStart={() => setComposing(true)}
                onCompositionEnd={() => setComposing(false)}
              />
              <p className="px-4 pb-3 text-xs text-muted-foreground">
                {isAutomationPaused
                  ? "Automation is paused. You can draft now; resume automation before starting new work."
                  : "You can send this draft when Orchestrator connects."}
              </p>
            </ComposerSurface.Host>
          </ComposerSurface.Shell>
        </div>
      )}
    </div>
  );
}

/**
 * Native `Orchestrator` surface mounted inside T3 Code's worker thread right panel.
 * Matches T3 Code's `SideThreadPane` subagent surface: the right-panel tab bar already names
 * the surface and owns maximize/close controls, so the body flows
 * directly into the live conversation with zero extra stacked sub-headers.
 */
export function EchoOrchestratorSurface({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  return (
    <div
      data-echo-thread-surface=""
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background"
    >
      <HelperBrowser threadRef={threadRef} />
      <EchoOrchestratorBody hostRef={threadRef} />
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
 * Keeps `<GlobalShortcuts />`, thread-route corner chrome alignment, and automatic prompt
 * handoff to the worker thread's `Orchestrator` surface or full-stage Orchestrator route.
 */
export function OrchestratorPanel() {
  const navigate = useNavigate();
  const { pathname: shownPathname, modalOpen } = useShownWorkspacePathname();
  const { state, activeHostEnvironmentId } = useEcho();
  const confirmedHost = state.hello?.masterEnvironmentId;
  useLayoutEffect(() => {
    if (confirmedHost) useOrchestratorPanelStore.getState().bindHost(confirmedHost);
  }, [confirmedHost]);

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
    s.hostEnvironmentId === activeHostEnvironmentId && s.draftSpaceId === activeSpaceId
      ? s.draftPrompt
      : null,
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
      <GlobalShortcuts />
      <AutomationStopDialogHost />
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
