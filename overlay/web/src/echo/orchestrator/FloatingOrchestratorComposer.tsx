import { useHoldToTalk, type VoiceHold } from "./useHoldToTalk";
import { FloatingComposerSurface } from "./FloatingComposerSurface";
import { ComposerHost, coordinatorProfile, type ComposerControls } from "./composerHost";
import { ConversationToggle } from "./ConversationToggle";
import { pendingConversationRequest, useConnectingDrafts } from "./threadSession";
import { useOrchestratorSession } from "./useOrchestratorSession";
import {
  ECHO_RPC_METHODS,
  type SpaceId,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@echo/contracts";
import { ArrowRightIcon, HelpCircleIcon, MicIcon, ShieldAlertIcon } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useEcho } from "../EchoProvider";
import { acquireLockedComposerFocus } from "../components/lockedComposerFocus";
import { shouldIgnoreEchoKey } from "../echoKeys";
import { hasRunningWake } from "../sidebar/scope";
import {
  BackgroundThreadContext,
  Button,
  ChatView,
  ComposerHandleContext,
  HiddenThreadContext,
  Kbd,
  SharedTooltipTrigger,
  Spinner,
  scopeThreadRef,
  toastManager,
  useThreadHasUnsentDraft,
  useThreadVisibleTurnItems,
} from "../t3";

const PORTAL_OVERLAY_SELECTOR =
  '[data-slot="popover-popup"]:not([data-closed]):not([hidden]), [data-slot="menu-popup"]:not([data-closed]):not([hidden]), [data-slot="dialog-popup"]:not([data-closed]):not([hidden]), [data-composer-command-drawer="true"], [role="dialog"]:not([aria-modal="false"]):not([data-slot="toast-popup"]):not([data-closed]):not([hidden]), [role="listbox"], [role="menu"]';

function releaseLockedFocusRefHandle(ref: { current: (() => void) | null }): void {
  const release = ref.current;
  if (release !== null) {
    ref.current = null;
    release();
  }
}

function SendArrowIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path
        d="M7 11.5V2.5M7 2.5L3 6.5M7 2.5L11 6.5"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export interface FloatingOrchestratorSubmission {
  readonly text: string;
  readonly threadRef: ScopedThreadRef | null;
  readonly baselineAssistantIds: ReadonlySet<string>;
}

export interface FloatingOrchestratorComposerProps {
  readonly spaceId?: SpaceId | null | undefined;
  readonly placeholder: string;
  readonly variant: "board" | "orbit";
  readonly background?: boolean | undefined;
  readonly focusInputNonce?: number | undefined;
  readonly conversationActive?: boolean | undefined;
  readonly conversationExpanded?: boolean | undefined;
  readonly onOpenConversation: () => void;
  readonly onSubmittedPrompt?: ((submission: FloatingOrchestratorSubmission) => void) | undefined;
}

/**
 * Unified floating Orchestrator composer shared by Standard Board and Orbit View:
 * - Resting (unfocused & empty draft): sleek single-line T3 `ComposerSurface` pill
 *   (`[Mic] Ask Orchestrator… [Conversation] [↑]`).
 * - Focused / drafting: expands seamlessly into T3 Code's real `<ChatView>` composer
 *   (`@ files, $ skills, / commands`, attachments, model/effort picker, voice input, send).
 */
export function FloatingOrchestratorComposer({
  spaceId = null,
  placeholder,
  variant,
  background = false,
  focusInputNonce = 0,
  conversationActive = false,
  conversationExpanded = false,
  onOpenConversation,
  onSubmittedPrompt,
}: FloatingOrchestratorComposerProps) {
  const { state, status, mutate } = useEcho();
  const [composing, setComposing] = useState(false);
  const {
    key: scopeKey,
    spaceReady,
    liveThreadRef,
    effectiveEnvironmentId,
    effectiveThreadId,
    threadShell,
    pending,
    ensureError,
    retry,
  } = useOrchestratorSession(spaceId, { background, composing });
  const scopeWakeRunning = hasRunningWake(state, spaceId);
  const [expandedForScope, setExpandedForScope] = useState<string | null>(null);
  const fallbackDraft = pending?.draft ?? "";
  const fallbackSending = pending?.sending ?? false;
  const turnItems = useThreadVisibleTurnItems(liveThreadRef);
  const hasUnsentDraft = useThreadHasUnsentDraft(liveThreadRef);
  const hasAnyUnsentContent = hasUnsentDraft || fallbackDraft.length > 0;
  const blockingRequest = pendingConversationRequest(threadShell);
  const isExpanded =
    blockingRequest === null && (expandedForScope === scopeKey || hasAnyUnsentContent);
  const canMountLiveChat =
    spaceReady &&
    liveThreadRef !== null &&
    threadShell !== null &&
    effectiveEnvironmentId !== null &&
    effectiveThreadId !== null &&
    !pending &&
    !composing;
  const activeScopeRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    activeScopeRef.current = background ? null : scopeKey;
    return () => {
      activeScopeRef.current = null;
    };
  }, [scopeKey, background]);

  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const fallbackInputRef = useRef<HTMLTextAreaElement | null>(null);
  const releaseLockedFocusRef = useRef<(() => void) | null>(null);
  const controlsRef = useRef<ComposerControls | null>(null);
  const pendingRequest = useRef<{ scope: string; voice: boolean | VoiceHold } | null>(null);
  const handledFocusNonceRef = useRef(focusInputNonce);

  const acquireLockedFocus = () => {
    if (releaseLockedFocusRef.current === null) {
      releaseLockedFocusRef.current = acquireLockedComposerFocus();
    }
  };

  const deliverRequest = (controls: ComposerControls) => {
    const request = pendingRequest.current;
    if (!request || background || request.scope !== scopeKey) return;
    pendingRequest.current = null;
    if (request.voice && controls.voice) {
      if (request.voice === true) void controls.voice.start();
      else request.voice.start(controls.voice);
    } else {
      controls.focus();
      if (request.voice) toastManager.add({ title: "Voice input is unavailable", type: "info" });
    }
  };
  const register = (controls: ComposerControls) => {
    controlsRef.current = controls;
    deliverRequest(controls);
    return () => {
      if (controlsRef.current === controls) controlsRef.current = null;
    };
  };
  const expand = (voice: boolean | VoiceHold) => {
    if (background) return;
    if (blockingRequest) {
      onOpenConversation();
      return;
    }
    setExpandedForScope(scopeKey);
    pendingRequest.current = { scope: scopeKey, voice: canMountLiveChat ? voice : false };
    if (voice && !canMountLiveChat) {
      toastManager.add({ title: "Voice input requires a connected conversation", type: "info" });
    }
    if (controlsRef.current && canMountLiveChat) deliverRequest(controlsRef.current);
    else fallbackInputRef.current?.focus();
  };
  useHoldToTalk(variant === "orbit" && !background && !blockingRequest ? scopeKey : null, expand);
  const requestFocus = useEffectEvent(expand);
  useEffect(() => {
    if (focusInputNonce !== handledFocusNonceRef.current) {
      handledFocusNonceRef.current = focusInputNonce;
      requestFocus(false);
    }
  }, [focusInputNonce]);

  // Never start a delayed microphone request in a different Space or after losing focus.
  useLayoutEffect(() => {
    if (!isExpanded || background || pendingRequest.current?.scope !== scopeKey) {
      pendingRequest.current = null;
    } else if (!canMountLiveChat) {
      fallbackInputRef.current?.focus();
    }
  }, [scopeKey, background, isExpanded, canMountLiveChat]);

  // Keep locked-composer focus attribute active while expanded so Model Picker portals hide permissions.
  useEffect(() => {
    if (!isExpanded || background) {
      releaseLockedFocusRefHandle(releaseLockedFocusRef);
      return;
    }
    if (releaseLockedFocusRef.current === null) {
      releaseLockedFocusRef.current = acquireLockedComposerFocus();
    }
    return () => {
      releaseLockedFocusRefHandle(releaseLockedFocusRef);
    };
  }, [isExpanded, background]);

  // Collapse back to the resting pill when clicking outside (unless user has unsent text/attachments or an open popover/menu).
  const handleOutsidePointerDown = useEffectEvent((event: PointerEvent) => {
    if (!isExpanded || hasAnyUnsentContent) return;
    const target = event.target;
    const element =
      target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
    if (!element) return;
    if (wrapperRef.current?.contains(element)) return;
    if (element.closest(PORTAL_OVERLAY_SELECTOR)) return;
    setExpandedForScope(null);
  });

  useEffect(() => {
    if (!isExpanded) return;
    window.addEventListener("pointerdown", handleOutsidePointerDown, true);
    return () => {
      window.removeEventListener("pointerdown", handleOutsidePointerDown, true);
    };
  }, [isExpanded]);

  // The host callback is captured at dispatch and invoked by the native send path only
  // after acknowledgement. A replayed timeline or remote user message cannot open chat.
  const handleNativeSent = (text: string) => {
    if (activeScopeRef.current !== scopeKey || !liveThreadRef) return;
    const baselineAssistantIds = new Set(
      turnItems
        .filter((row) => row.item.type === "assistant_message")
        .map((row) => row.sourceItemId),
    );
    setExpandedForScope(null);
    onSubmittedPrompt?.({ text, threadRef: liveThreadRef, baselineAssistantIds });
  };

  const handleWrapperKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!isExpanded) return;
    if (event.key === "Escape" && !event.defaultPrevented) {
      if (document.querySelector(PORTAL_OVERLAY_SELECTOR) !== null) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (!hasAnyUnsentContent) {
        setExpandedForScope(null);
      } else if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    }
  };

  const handleFallbackSubmit = async () => {
    const text = fallbackDraft.trim();
    const drafts = useConnectingDrafts.getState();
    if (!text || !spaceReady || status !== "connected" || !drafts.take(scopeKey, fallbackDraft))
      return;
    const baselineSnapshot = new Set<string>();
    for (const row of turnItems) {
      if (row.item.type === "assistant_message") {
        baselineSnapshot.add(row.sourceItemId);
      }
    }
    try {
      const res = await mutate<{
        readonly environmentId: EnvironmentId;
        readonly threadId: ThreadId;
        readonly runId: string | null;
      }>(ECHO_RPC_METHODS.orchestratorSend, {
        spaceId,
        message: text,
      });
      drafts.finish(scopeKey, true);
      if (activeScopeRef.current !== scopeKey) return;
      setExpandedForScope(null);
      onSubmittedPrompt?.({
        text,
        threadRef: scopeThreadRef(res.environmentId, res.threadId),
        baselineAssistantIds: baselineSnapshot,
      });
    } catch (err) {
      drafts.finish(scopeKey, false);
      toastManager.add({
        title: "Could not send message",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    }
  };

  const conversation = (
    <ConversationToggle
      variant={variant}
      expanded={conversationExpanded}
      highlighted={conversationActive}
      working={scopeWakeRunning}
      onToggle={onOpenConversation}
    />
  );

  return (
    <FloatingComposerSurface
      hostRef={wrapperRef}
      expanded={isExpanded}
      nativeSurface={isExpanded && canMountLiveChat}
      orbit={variant === "orbit"}
      onPointerDownCapture={() => {
        if (isExpanded) acquireLockedFocus();
      }}
      onFocusCapture={() => {
        if (isExpanded) acquireLockedFocus();
      }}
      onKeyDown={handleWrapperKeyDown}
    >
      {blockingRequest ? (
        <button
          type="button"
          data-echo-conversation-request={blockingRequest}
          data-echo-floating-composer-trigger=""
          data-board-orchestrator-input={variant === "board" ? "" : undefined}
          data-board-orchestrator-open={variant === "board" ? "" : undefined}
          data-orbit-conv-toggle={variant === "orbit" ? "" : undefined}
          onClick={onOpenConversation}
          className="flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-[inherit] px-4 text-sm font-medium hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {blockingRequest === "approval" ? (
            <ShieldAlertIcon aria-hidden="true" className="size-4 shrink-0 text-warning" />
          ) : (
            <HelpCircleIcon aria-hidden="true" className="size-4 shrink-0 text-info" />
          )}
          <span className="min-w-0 flex-1 truncate text-left">
            {blockingRequest === "approval"
              ? "Review approval in conversation"
              : "Answer in conversation"}
          </span>
          <ArrowRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        </button>
      ) : isExpanded ? (
        canMountLiveChat ? (
          <div
            data-echo-floating-composer-chat="true"
            data-side-chat-pane={effectiveThreadId}
            data-echo-orchestrator-chat=""
            data-echo-locked-composer=""
          >
            <BackgroundThreadContext value>
              <HiddenThreadContext value={background}>
                <ComposerHandleContext value={null}>
                  <ComposerHost
                    value={{
                      floating: true,
                      setModel: (selection) =>
                        mutate(ECHO_RPC_METHODS.orchestratorSetProfile, {
                          spaceId,
                          profile: coordinatorProfile(selection),
                        }),
                      action: conversation,
                      register,
                      onSent: handleNativeSent,
                    }}
                  >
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
                  </ComposerHost>
                </ComposerHandleContext>
              </HiddenThreadContext>
            </BackgroundThreadContext>
          </div>
        ) : (
          <div className="relative z-10 flex flex-col">
            <textarea
              ref={fallbackInputRef}
              rows={2}
              value={fallbackDraft}
              disabled={fallbackSending}
              aria-label={placeholder}
              placeholder={placeholder}
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={() => setComposing(false)}
              onChange={(e) => useConnectingDrafts.getState().edit(scopeKey, e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !shouldIgnoreEchoKey(e.nativeEvent)) {
                  e.preventDefault();
                  void handleFallbackSubmit();
                }
              }}
              className="max-h-36 min-h-14 w-full resize-none bg-transparent px-4 pt-3.5 pb-2 text-sm leading-relaxed text-foreground placeholder:text-muted-foreground/75 focus:outline-none [field-sizing:content]"
            />
            <div className="flex items-center justify-end gap-2 px-2 pb-2">
              <div className="flex min-w-0 items-center gap-2">
                <span
                  role="status"
                  className="inline-flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
                >
                  {ensureError ? (
                    <>
                      <span className="truncate">{ensureError}</span>
                      <button type="button" className="underline" onClick={retry}>
                        Retry
                      </button>
                    </>
                  ) : status === "unavailable" ? (
                    "Master offline"
                  ) : fallbackSending ? (
                    "Sending…"
                  ) : (
                    <>
                      <Spinner size="xs" />
                      Connecting…
                    </>
                  )}
                </span>
                {conversation}
                <button
                  type="button"
                  aria-label="Send message"
                  disabled={
                    !fallbackDraft.trim() ||
                    fallbackSending ||
                    !spaceReady ||
                    status !== "connected" ||
                    composing
                  }
                  onClick={() => void handleFallbackSubmit()}
                  className="flex size-8 shrink-0 items-center justify-center rounded-full bg-message-action text-message-action-foreground transition-all enabled:cursor-pointer hover:bg-message-action-hover disabled:pointer-events-none disabled:bg-foreground/12 disabled:text-muted-foreground"
                >
                  {fallbackSending ? <Spinner size="xs" /> : <SendArrowIcon />}
                </button>
              </div>
            </div>
          </div>
        )
      ) : (
        <div
          data-echo-floating-composer-pill=""
          className="relative z-10 flex min-h-11 items-center gap-1.5 p-1.5"
        >
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm-pill"
                aria-label="Start voice input"
                data-echo-floating-composer-mic=""
                onClick={() => expand(true)}
                className="bg-foreground/5 hover:bg-foreground/10 sm:size-8"
              />
            }
            label={
              variant === "orbit" ? (
                <span className="inline-flex items-center gap-1.5">
                  <span>Start voice input</span>
                  <Kbd>Space</Kbd>
                </span>
              ) : (
                "Start voice input"
              )
            }
            side="top"
          >
            <MicIcon className="size-4" />
          </SharedTooltipTrigger>

          <button
            type="button"
            data-echo-floating-composer-trigger=""
            data-board-orchestrator-input={variant === "board" ? "" : undefined}
            aria-label={placeholder}
            onClick={() => expand(false)}
            className="min-w-0 flex-1 cursor-text truncate bg-transparent px-1 py-1 text-left text-sm leading-5 text-muted-foreground/85 transition-colors hover:text-foreground/85 focus-visible:outline-none"
          >
            {placeholder}
          </button>

          <div className="flex shrink-0 items-center gap-1">
            {conversation}
            <button
              type="button"
              disabled
              aria-label="Send message"
              className="flex size-8 shrink-0 items-center justify-center rounded-full bg-foreground/12 text-muted-foreground disabled:pointer-events-none"
            >
              <SendArrowIcon />
            </button>
          </div>
        </div>
      )}
    </FloatingComposerSurface>
  );
}
