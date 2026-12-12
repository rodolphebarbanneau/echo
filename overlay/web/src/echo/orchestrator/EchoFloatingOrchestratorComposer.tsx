import {
  ECHO_RPC_METHODS,
  type EchoProjectId,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@echo/contracts";
import { MessageSquareIcon, MicIcon, PaperclipIcon } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useEcho } from "../EchoProvider";
import { acquireLockedComposerFocus } from "../components/lockedComposerFocus";
import { hasRunningWake, resolveHomeOrchestratorThreadId } from "../sidebar/EchoSidebar.logic";
import {
  BackgroundThreadContext,
  ChatView,
  ComposerHandleContext,
  ComposerSurface,
  HiddenThreadContext,
  Kbd,
  SharedTooltipTrigger,
  Spinner,
  cn,
  scopeThreadRef,
  toastManager,
  useQuietThreadShell,
  useThreadHasUnsentDraft,
  useThreadStatus,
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

export interface EchoFloatingOrchestratorComposerProps {
  readonly echoProjectId?: EchoProjectId | null | undefined;
  readonly placeholder: string;
  readonly variant: "board" | "orbit";
  readonly background?: boolean | undefined;
  readonly focusInputNonce?: number | undefined;
  readonly voiceInputNonce?: number | undefined;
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
export function EchoFloatingOrchestratorComposer({
  echoProjectId = null,
  placeholder,
  variant,
  background = false,
  focusInputNonce = 0,
  voiceInputNonce = 0,
  conversationActive = false,
  conversationExpanded = false,
  onOpenConversation,
  onSubmittedPrompt,
}: EchoFloatingOrchestratorComposerProps) {
  const { state, status, activeMasterEnvironmentId, mutate } = useEcho();

  const scopeKey = echoProjectId ?? "home";
  const project = echoProjectId ? (state.projects.get(echoProjectId) ?? null) : null;
  const projectReady = echoProjectId === null || project !== null;
  const masterEnv = [...state.environments.values()].find((e) => e.role === "master") ?? null;
  const scopeWakeRunning = hasRunningWake(state, echoProjectId);

  const [ensuredThreadsByScope, setEnsuredThreadsByScope] = useState<
    Readonly<Record<string, { readonly environmentId: EnvironmentId; readonly threadId: ThreadId }>>
  >({});
  const [ensureErrorByScope, setEnsureErrorByScope] = useState<Readonly<Record<string, string>>>(
    {},
  );
  const [expandedForScope, setExpandedForScope] = useState<string | null>(null);
  const [fallbackDraft, setFallbackDraft] = useState("");
  const [fallbackSending, setFallbackSending] = useState(false);

  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const fallbackInputRef = useRef<HTMLTextAreaElement | null>(null);
  const releaseLockedFocusRef = useRef<(() => void) | null>(null);
  const inFlightScopesRef = useRef<Set<string>>(new Set());
  const pendingVoiceStartRef = useRef(false);
  const handledFocusNonceRef = useRef(focusInputNonce);
  const handledVoiceNonceRef = useRef(voiceInputNonce);

  const hydratedRefKeyRef = useRef<string | null>(null);
  const seenUserItemIdsRef = useRef<Set<string>>(new Set());
  const baselineAssistantIdsRef = useRef<Set<string>>(new Set());
  const hadDraftWhileExpandedRef = useRef(false);
  const pendingSubmitAtRef = useRef(0);
  const pendingSubmitTextRef = useRef("");

  const syncedThreadId: ThreadId | null = project
    ? (project.orchestratorThreadId ?? null)
    : resolveHomeOrchestratorThreadId(state);

  const ensuredThread = ensuredThreadsByScope[scopeKey] ?? null;
  const effectiveEnvironmentId: EnvironmentId | null =
    syncedThreadId && masterEnv
      ? masterEnv.environmentId
      : (ensuredThread?.environmentId ?? masterEnv?.environmentId ?? activeMasterEnvironmentId);
  const effectiveThreadId: ThreadId | null = syncedThreadId ?? ensuredThread?.threadId ?? null;
  const liveThreadRef: ScopedThreadRef | null =
    effectiveEnvironmentId !== null && effectiveThreadId !== null
      ? scopeThreadRef(effectiveEnvironmentId, effectiveThreadId)
      : null;
  const liveRefKey = liveThreadRef
    ? `${liveThreadRef.environmentId}:${liveThreadRef.threadId}`
    : null;

  const threadShell = useQuietThreadShell(liveThreadRef);
  const threadStatus = useThreadStatus(liveThreadRef);
  const turnItems = useThreadVisibleTurnItems(liveThreadRef);
  const hasUnsentDraft = useThreadHasUnsentDraft(liveThreadRef);
  const ensureError = ensureErrorByScope[scopeKey] ?? null;

  const canMountLiveChat =
    liveThreadRef !== null &&
    threadShell !== null &&
    effectiveEnvironmentId !== null &&
    effectiveThreadId !== null;

  const hasAnyUnsentContent = hasUnsentDraft || fallbackDraft.trim().length > 0;
  const isExpanded = expandedForScope === scopeKey || hasAnyUnsentContent;

  // Eagerly warm the Master orchestrator thread while connected so expanding mounts T3's composer immediately.
  useEffect(() => {
    if (background || status !== "connected" || !projectReady) return;
    if (liveThreadRef !== null || ensureError !== null) return;
    if (inFlightScopesRef.current.has(scopeKey)) return;
    inFlightScopesRef.current.add(scopeKey);
    void mutate<{
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    }>(ECHO_RPC_METHODS.orchestratorEnsureThread, {
      echoProjectId,
    })
      .then((res) => {
        setEnsuredThreadsByScope((prev) => ({
          ...prev,
          [scopeKey]: {
            environmentId: res.environmentId,
            threadId: res.threadId,
          },
        }));
      })
      .catch((err: unknown) => {
        setEnsureErrorByScope((prev) => ({
          ...prev,
          [scopeKey]: err instanceof Error ? err.message : String(err),
        }));
      })
      .finally(() => {
        inFlightScopesRef.current.delete(scopeKey);
      });
  }, [background, status, projectReady, liveThreadRef, ensureError, scopeKey, echoProjectId, mutate]);

  const acquireLockedFocus = () => {
    if (releaseLockedFocusRef.current === null) {
      releaseLockedFocusRef.current = acquireLockedComposerFocus();
    }
  };

  const handleExpandForTyping = () => {
    pendingVoiceStartRef.current = false;
    setExpandedForScope(scopeKey);
  };

  const handleExpandForVoice = () => {
    pendingVoiceStartRef.current = true;
    setExpandedForScope(scopeKey);
  };

  // Respond to parent focus requests (e.g., `/` shortcut)
  const triggerExternalFocus = useEffectEvent(() => {
    pendingVoiceStartRef.current = false;
    setExpandedForScope(scopeKey);
    const editable = wrapperRef.current?.querySelector<HTMLElement>('[contenteditable="true"]');
    if (editable) {
      editable.focus();
    } else {
      fallbackInputRef.current?.focus();
    }
  });

  useEffect(() => {
    if (focusInputNonce !== handledFocusNonceRef.current) {
      handledFocusNonceRef.current = focusInputNonce;
      triggerExternalFocus();
    }
  }, [focusInputNonce]);

  // Respond to parent voice trigger requests (e.g., Orbit Spacebar voice shortcut)
  const triggerExternalVoice = useEffectEvent(() => {
    pendingVoiceStartRef.current = true;
    setExpandedForScope(scopeKey);
  });

  useEffect(() => {
    if (voiceInputNonce !== handledVoiceNonceRef.current) {
      handledVoiceNonceRef.current = voiceInputNonce;
      triggerExternalVoice();
    }
  }, [voiceInputNonce]);

  // Keep locked-composer focus attribute active while expanded so Model Picker portals hide permissions.
  useEffect(() => {
    if (!isExpanded) {
      releaseLockedFocusRefHandle(releaseLockedFocusRef);
      return;
    }
    if (releaseLockedFocusRef.current === null) {
      releaseLockedFocusRef.current = acquireLockedComposerFocus();
    }
    return () => {
      releaseLockedFocusRefHandle(releaseLockedFocusRef);
    };
  }, [isExpanded]);

  // Focus T3's composer editor (or trigger T3's native voice button) right after expanding.
  useEffect(() => {
    if (!isExpanded) return;
    if (!canMountLiveChat) {
      const raf = window.requestAnimationFrame(() => {
        fallbackInputRef.current?.focus();
      });
      return () => window.cancelAnimationFrame(raf);
    }

    let rafId = 0;
    let attempts = 0;
    const maxAttempts = 30;

    const focusOrStartVoice = () => {
      attempts += 1;
      const root = wrapperRef.current;
      if (!root) return;

      if (pendingVoiceStartRef.current) {
        const voiceBtn = root.querySelector<HTMLButtonElement>(
          'button[aria-label="Start voice input"]',
        );
        if (voiceBtn && !voiceBtn.disabled) {
          pendingVoiceStartRef.current = false;
          voiceBtn.click();
          return;
        }
        const editable = root.querySelector<HTMLElement>('[contenteditable="true"]');
        if (editable && attempts >= 12) {
          pendingVoiceStartRef.current = false;
          editable.focus();
          return;
        }
        if (attempts < maxAttempts) {
          rafId = window.requestAnimationFrame(focusOrStartVoice);
        }
        return;
      }

      const editable = root.querySelector<HTMLElement>('[contenteditable="true"]');
      if (editable) {
        if (!root.contains(document.activeElement)) {
          editable.focus();
        }
        return;
      }
      if (attempts < maxAttempts) {
        rafId = window.requestAnimationFrame(focusOrStartVoice);
      }
    };

    rafId = window.requestAnimationFrame(focusOrStartVoice);
    return () => window.cancelAnimationFrame(rafId);
  }, [isExpanded, canMountLiveChat]);

  // Collapse back to the resting pill when clicking outside (unless user has unsent text/attachments or an open popover/menu).
  const handleOutsidePointerDown = useEffectEvent((event: PointerEvent) => {
    if (!isExpanded || hasAnyUnsentContent) return;
    const target = event.target;
    const element =
      target instanceof Element
        ? target
        : target instanceof Node
          ? target.parentElement
          : null;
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

  // Detect live prompt submissions emitted from T3's mounted `<ChatView>` composer.
  const reportSubmittedPrompt = useEffectEvent((submission: FloatingOrchestratorSubmission) => {
    onSubmittedPrompt?.(submission);
  });

  useEffect(() => {
    if (!liveRefKey || !liveThreadRef) {
      hydratedRefKeyRef.current = null;
      seenUserItemIdsRef.current = new Set();
      baselineAssistantIdsRef.current = new Set();
      return;
    }

    const now = Date.now();
    const recentSubmitIntent = pendingSubmitAtRef.current > 0 && now - pendingSubmitAtRef.current < 15_000;

    if (hydratedRefKeyRef.current !== liveRefKey) {
      // Check if user submitted faster than initial hydration completed.
      if (isExpanded && recentSubmitIntent && pendingSubmitTextRef.current.length > 0) {
        for (let i = turnItems.length - 1; i >= 0; i -= 1) {
          const row = turnItems[i];
          if (
            row &&
            row.item.type === "user_message" &&
            !seenUserItemIdsRef.current.has(row.sourceItemId) &&
            row.item.text.trim() === pendingSubmitTextRef.current
          ) {
            const baselineSnapshot = new Set(baselineAssistantIdsRef.current);
            for (const item of turnItems) {
              if (item.item.type === "user_message") {
                seenUserItemIdsRef.current.add(item.sourceItemId);
              }
            }
            hydratedRefKeyRef.current = liveRefKey;
            hadDraftWhileExpandedRef.current = false;
            pendingSubmitAtRef.current = 0;
            pendingSubmitTextRef.current = "";
            setExpandedForScope(null);
            reportSubmittedPrompt({
              text: row.item.text.trim(),
              threadRef: liveThreadRef,
              baselineAssistantIds: baselineSnapshot,
            });
            return;
          }
        }
      }

      const nextSeenUsers = new Set<string>();
      const nextBaselineAssistants = new Set<string>();
      for (const row of turnItems) {
        if (row.item.type === "user_message") {
          nextSeenUsers.add(row.sourceItemId);
        } else if (row.item.type === "assistant_message") {
          nextBaselineAssistants.add(row.sourceItemId);
        }
      }
      seenUserItemIdsRef.current = nextSeenUsers;
      baselineAssistantIdsRef.current = nextBaselineAssistants;
      if (threadStatus === "live" || threadStatus === "cached") {
        hydratedRefKeyRef.current = liveRefKey;
      }
      return;
    }

    if (!isExpanded) {
      const nextSeenUsers = new Set(seenUserItemIdsRef.current);
      const nextBaselineAssistants = new Set<string>();
      for (const row of turnItems) {
        if (row.item.type === "user_message") {
          nextSeenUsers.add(row.sourceItemId);
        } else if (row.item.type === "assistant_message") {
          nextBaselineAssistants.add(row.sourceItemId);
        }
      }
      seenUserItemIdsRef.current = nextSeenUsers;
      baselineAssistantIdsRef.current = nextBaselineAssistants;
      hadDraftWhileExpandedRef.current = false;
      pendingSubmitAtRef.current = 0;
      pendingSubmitTextRef.current = "";
      return;
    }

    if (hasUnsentDraft) {
      hadDraftWhileExpandedRef.current = true;
    }

    let newestUnseenUserText: string | null = null;
    for (const row of turnItems) {
      if (row.item.type === "user_message" && !seenUserItemIdsRef.current.has(row.sourceItemId)) {
        seenUserItemIdsRef.current.add(row.sourceItemId);
        newestUnseenUserText = row.item.text.trim();
      }
    }

    if (
      newestUnseenUserText !== null &&
      (recentSubmitIntent || (hadDraftWhileExpandedRef.current && !hasUnsentDraft))
    ) {
      const baselineSnapshot = new Set(baselineAssistantIdsRef.current);
      hadDraftWhileExpandedRef.current = false;
      pendingSubmitAtRef.current = 0;
      pendingSubmitTextRef.current = "";
      setExpandedForScope(null);
      reportSubmittedPrompt({
        text: newestUnseenUserText,
        threadRef: liveThreadRef,
        baselineAssistantIds: baselineSnapshot,
      });
      return;
    }

    if (!recentSubmitIntent) {
      const nextBaselineAssistants = new Set<string>();
      for (const row of turnItems) {
        if (row.item.type === "assistant_message") {
          nextBaselineAssistants.add(row.sourceItemId);
        }
      }
      baselineAssistantIdsRef.current = nextBaselineAssistants;
    }
  }, [liveRefKey, liveThreadRef, threadStatus, turnItems, isExpanded, hasUnsentDraft]);

  const markSubmitIntent = () => {
    const nextBaselineAssistants = new Set<string>();
    for (const row of turnItems) {
      if (row.item.type === "assistant_message") {
        nextBaselineAssistants.add(row.sourceItemId);
      }
    }
    baselineAssistantIdsRef.current = nextBaselineAssistants;
    pendingSubmitAtRef.current = Date.now();
    const editable = wrapperRef.current?.querySelector<HTMLElement>('[contenteditable="true"]');
    pendingSubmitTextRef.current = (editable?.textContent ?? "").trim();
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
    if (!text || fallbackSending) return;
    const baselineSnapshot = new Set<string>();
    for (const row of turnItems) {
      if (row.item.type === "assistant_message") {
        baselineSnapshot.add(row.sourceItemId);
      }
    }
    setFallbackSending(true);
    setFallbackDraft("");
    try {
      const res = await mutate<{
        readonly environmentId: EnvironmentId;
        readonly threadId: ThreadId;
        readonly runId: string | null;
      }>(ECHO_RPC_METHODS.orchestratorSend, {
        echoProjectId,
        message: text,
      });
      setExpandedForScope(null);
      onSubmittedPrompt?.({
        text,
        threadRef: scopeThreadRef(res.environmentId, res.threadId),
        baselineAssistantIds: baselineSnapshot,
      });
    } catch (err) {
      setFallbackDraft(text);
      toastManager.add({
        title: "Could not send message",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setFallbackSending(false);
    }
  };

  return (
    <div
      ref={wrapperRef}
      data-echo-floating-composer=""
      data-echo-floating-composer-state={isExpanded ? "expanded" : "collapsed"}
      data-orbit-composer={variant === "orbit" ? "" : undefined}
      onPointerDownCapture={() => {
        if (isExpanded) acquireLockedFocus();
      }}
      onFocusCapture={() => {
        if (isExpanded) acquireLockedFocus();
      }}
      onKeyDownCapture={(event) => {
        if (
          isExpanded &&
          event.key === "Enter" &&
          !event.shiftKey &&
          !event.nativeEvent.isComposing
        ) {
          markSubmitIntent();
        }
      }}
      onClickCapture={(event) => {
        if (!isExpanded) return;
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest('button[type="submit"]')) {
          markSubmitIntent();
        }
      }}
      onKeyDown={handleWrapperKeyDown}
      className={cn(
        "pointer-events-auto mx-auto w-full transition-[max-width] duration-200 ease-out",
        isExpanded
          ? "max-w-[min(680px,calc(100vw-32px))]"
          : "max-w-[min(540px,calc(100vw-32px))]",
      )}
    >
      {isExpanded ? (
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
              </HiddenThreadContext>
            </BackgroundThreadContext>
          </div>
        ) : (
          <ComposerSurface.Shell className="max-w-full">
            <ComposerSurface.Host>
              <div className="relative z-10 flex flex-col">
                <textarea
                  ref={fallbackInputRef}
                  rows={2}
                  value={fallbackDraft}
                  disabled={fallbackSending}
                  aria-label={placeholder}
                  placeholder={placeholder}
                  onChange={(e) => setFallbackDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void handleFallbackSubmit();
                    }
                  }}
                  className="max-h-36 min-h-14 w-full resize-none bg-transparent px-4 pt-3.5 pb-2 text-sm leading-relaxed text-foreground placeholder:text-muted-foreground/75 focus:outline-none [field-sizing:content]"
                />
                <div className="flex items-center justify-between gap-2 px-2 pb-2">
                  <button
                    type="button"
                    disabled
                    aria-label="Attach file"
                    className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground/45"
                  >
                    <PaperclipIcon className="size-4" />
                  </button>
                  <div className="flex items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                      {status === "unavailable" ? (
                        "Echo Master offline"
                      ) : (
                        <>
                          <Spinner size="xs" />
                          <span>Connecting…</span>
                        </>
                      )}
                    </span>
                    <button
                      type="button"
                      aria-label="Send message"
                      disabled={!fallbackDraft.trim() || fallbackSending}
                      onClick={() => void handleFallbackSubmit()}
                      className="flex size-8 shrink-0 items-center justify-center rounded-full bg-message-action text-message-action-foreground transition-all enabled:cursor-pointer hover:bg-message-action-hover disabled:pointer-events-none disabled:bg-foreground/12 disabled:text-muted-foreground"
                    >
                      {fallbackSending ? <Spinner size="xs" /> : <SendArrowIcon />}
                    </button>
                  </div>
                </div>
              </div>
            </ComposerSurface.Host>
          </ComposerSurface.Shell>
        )
      ) : (
        <ComposerSurface.Shell className="max-w-full before:rounded-full">
          <ComposerSurface.Host className="rounded-full transition-colors duration-150 hover:after:border-foreground/15 dark:hover:after:border-white/14">
            <div
              data-echo-floating-composer-pill=""
              className="relative z-10 flex min-h-11 items-center gap-1.5 p-1.5"
            >
              <SharedTooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label="Start voice input"
                    data-echo-floating-composer-mic=""
                    onClick={handleExpandForVoice}
                    className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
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
                onClick={handleExpandForTyping}
                className="min-w-0 flex-1 cursor-text truncate bg-transparent px-1 py-1 text-left text-sm leading-5 text-muted-foreground/85 transition-colors hover:text-foreground/85 focus-visible:outline-none"
              >
                {placeholder}
              </button>

              <div className="flex shrink-0 items-center gap-1">
                <SharedTooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label="Open Orchestrator conversation"
                      aria-expanded={conversationExpanded}
                      data-board-orchestrator-open={variant === "board" ? "" : undefined}
                      data-orbit-conv-toggle={variant === "orbit" ? "" : undefined}
                      onClick={onOpenConversation}
                      className={cn(
                        "relative inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                        conversationActive && "bg-accent text-foreground",
                      )}
                    />
                  }
                  label={
                    <span className="inline-flex items-center gap-1.5">
                      <span>Open conversation</span>
                      <Kbd>C</Kbd>
                    </span>
                  }
                  side="top"
                >
                  <MessageSquareIcon className="size-3.5" />
                  {scopeWakeRunning ? (
                    <span
                      aria-hidden="true"
                      className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-info"
                    />
                  ) : null}
                </SharedTooltipTrigger>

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
          </ComposerSurface.Host>
        </ComposerSurface.Shell>
      )}
    </div>
  );
}
