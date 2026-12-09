import {
  ECHO_RPC_METHODS,
  type Action,
  type ActionId,
  type EchoProjectId,
  type EnvironmentId,
  type ThreadId,
} from "@echo/contracts";
import {
  AlertTriangleIcon,
  ArrowUpIcon,
  BrainIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  CircleIcon,
  HelpCircleIcon,
  Loader2Icon,
  MessageCircleQuestionIcon,
  MessageSquareIcon,
  MicIcon,
  MicOffIcon,
  PaperclipIcon,
  ShieldAlertIcon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { useEcho } from "../EchoProvider";
import { EchoOrchestratorBody } from "../orchestrator/OrchestratorPanel";
import { useOrchestratorPanelStore } from "../stores/orchestratorPanelStore";
import {
  Button,
  ComposerControl,
  Kbd,
  SharedTooltipTrigger,
  Spinner,
  cn,
  toastManager,
} from "../t3";
import type { OrbitActionSession } from "./OrbitActionStage";
import type {
  OrbitActionModel,
  OrbitCheckModel,
  OrbitFace,
  OrbitLevel,
  OrbitMetrics,
  OrbitProjectModel,
  OrbitThreadModel,
} from "./orbitTypes";

interface SpeechRecognitionAlternativeLike {
  readonly transcript: string;
}

interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly 0?: SpeechRecognitionAlternativeLike | undefined;
}

interface SpeechRecognitionEventLike {
  readonly results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface WindowWithSpeech extends Window {
  readonly SpeechRecognition?: (new () => SpeechRecognitionLike) | undefined;
  readonly webkitSpeechRecognition?: (new () => SpeechRecognitionLike) | undefined;
}

function formatActionKindLabel(kind: Action["kind"]): string {
  switch (kind) {
    case "approval":
      return "Approval";
    case "input":
      return "Needs input";
    case "review":
      return "Review";
    case "failed":
      return "Failed";
  }
}

function ActionSuggestionIcon({ kind }: { readonly kind: Action["kind"] }) {
  switch (kind) {
    case "approval":
      return <ShieldAlertIcon aria-hidden="true" />;
    case "input":
      return <HelpCircleIcon aria-hidden="true" />;
    case "review":
      return <CheckCircle2Icon aria-hidden="true" />;
    case "failed":
      return <AlertTriangleIcon aria-hidden="true" />;
  }
}

function formatCheckStateLabel(tone: OrbitCheckModel["tone"], met: boolean): string {
  if (met || tone === "ok") return "Done";
  switch (tone) {
    case "run":
      return "Working";
    case "you":
      return "Waiting on you";
    case "bad":
      return "Stopped";
    case "wait":
      return "Not yet";
  }
}

function CheckSuggestionIcon({
  tone,
  met,
}: {
  readonly tone: OrbitCheckModel["tone"];
  readonly met: boolean;
}) {
  if (met || tone === "ok") return <CheckIcon aria-hidden="true" />;
  if (tone === "run") return <Loader2Icon aria-hidden="true" />;
  return <CircleIcon aria-hidden="true" />;
}

function formatSuggestionDue(
  dueAt: string | null | undefined,
): { readonly label: string; readonly overdue: boolean } | null {
  if (!dueAt) return null;
  const dueTs = Date.parse(dueAt);
  if (Number.isNaN(dueTs)) return null;
  const nowDate = new Date();
  const dueDate = new Date(dueTs);
  const nowDay = Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), nowDate.getUTCDate());
  const dueDay = Date.UTC(dueDate.getUTCFullYear(), dueDate.getUTCMonth(), dueDate.getUTCDate());
  const diffDays = Math.round((dueDay - nowDay) / (24 * 60 * 60 * 1000));
  if (diffDays < 0) return { label: "Overdue", overdue: true };
  if (diffDays === 0) return { label: "Due today", overdue: false };
  if (diffDays === 1) return { label: "Due tomorrow", overdue: false };
  if (diffDays <= 6) {
    const weekday = dueDate.toLocaleDateString(undefined, { weekday: "long", timeZone: "UTC" });
    return { label: `Due ${weekday}`, overdue: false };
  }
  const shortDate = dueDate.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  return { label: `Due ${shortDate}`, overdue: false };
}

function formatThreadStatusShort(thread: OrbitThreadModel): string {
  if (thread.actionId) return "Waiting on you";
  switch (thread.status) {
    case "working":
      return "Working";
    case "waiting":
      return "Waiting";
    case "failed":
      return "Failed";
    case "idle":
      return thread.settled ? "Settled" : "Idle";
  }
}

export interface OrbitComposerProps {
  readonly level: OrbitLevel;
  readonly face: OrbitFace;
  readonly metrics: OrbitMetrics;
  readonly activeProject: OrbitProjectModel | null;
  readonly activeAction: Action | null;
  readonly actionSession?: OrbitActionSession | null | undefined;
  readonly background?: boolean | undefined;
  readonly sheetOpen: boolean;
  readonly onSheetOpenChange: (open: boolean) => void;
  readonly actionAskMode: boolean;
  readonly onActionAskModeChange: (ask: boolean) => void;
  readonly focusedAction: OrbitActionModel | null;
  readonly focusedCheck: OrbitCheckModel | null;
  readonly focusedThread: OrbitThreadModel | null;
  readonly focusInputNonce: number;
  readonly onOpenAction: (actionId: ActionId) => void;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
  readonly onActionResolved?: ((actionId: ActionId) => void) | undefined;
}

interface ExchangeCaption {
  readonly query: string;
  readonly reply: string | null;
  readonly sending: boolean;
}

const SPACE_SKIP_TARGET_SELECTOR =
  'input, textarea, select, button, a[href], [role="button"], [role="checkbox"], [role="radio"], [role="switch"], [role="menuitem"], [role="option"], [role="tab"], [role="link"], [data-slot="popover-popup"], [data-slot="menu-popup"], [role="dialog"], [data-app-modal]';

const SPACE_ACTIVE_OVERLAY_SELECTOR =
  '[data-app-modal], [role="dialog"], [data-slot="popover-popup"]:not([data-closed]):not([hidden]), [data-slot="menu-popup"]:not([data-closed]):not([hidden])';

function syncTextareaHeight(
  el: HTMLTextAreaElement | null,
  expanded: boolean,
  text: string,
): void {
  if (!el) return;
  if (!expanded || text.length === 0) {
    el.style.height = "";
    return;
  }
  const computed = window.getComputedStyle(el);
  if (computed.getPropertyValue("field-sizing").trim() === "content") {
    el.style.height = "";
    return;
  }
  el.style.height = "auto";
  const maxH = Number.parseFloat(computed.maxHeight);
  const nextHeight =
    Number.isFinite(maxH) && maxH > 0 ? Math.min(el.scrollHeight, maxH) : el.scrollHeight;
  el.style.height = `${Math.ceil(nextHeight)}px`;
}

/**
 * Floating bottom composer & rising Orchestrator conversation sheet (`#obVoice` + `#obScrim`).
 * - Rests as a compact 1-line frosted pill; expands smoothly upward on focus or text entry.
 * - On Home / Cluster / Project / Goal / Loose: talks directly to Echo's live Orchestrator
 *   and mounts the full `<EchoOrchestratorBody />` inside the rising `.ob-sheet` (`C`).
 * - On open Action Stage: switches into Answer / Ask first (`A`) wired to `actionsResolve`
 *   and inline `<AskFirst />` side-chat below Evidence.
 * - Supports push-to-talk via Mic button or holding `Space` when no input/control/overlay is active.
 */
export function OrbitComposer({
  level,
  face,
  metrics,
  activeProject,
  activeAction,
  actionSession = null,
  background = false,
  sheetOpen,
  onSheetOpenChange,
  actionAskMode,
  onActionAskModeChange,
  focusedAction,
  focusedCheck,
  focusedThread,
  focusInputNonce,
  onOpenAction,
  onOpenThread,
  onActionResolved,
}: OrbitComposerProps) {
  const { state, mutate } = useEcho();
  const draftPrompt = useOrchestratorPanelStore((s) => s.draftPrompt);
  const prefillPrompt = useOrchestratorPanelStore((s) => s.prefillPrompt);

  const actionScopeId = activeAction?.id ?? null;
  const captionScopeKey = `${level}\0${activeAction?.id ?? ""}\0${activeProject?.id ?? ""}`;

  const [draftEntry, setDraftEntry] = useState<{
    readonly actionId: ActionId | null;
    readonly text: string;
  }>({ actionId: actionScopeId, text: "" });
  const [focused, setFocused] = useState(false);
  const [sending, setSending] = useState(false);
  const [listening, setListening] = useState(false);
  const [captionEntry, setCaptionEntry] = useState<{
    readonly scopeKey: string;
    readonly value: ExchangeCaption;
  } | null>(null);

  const draft = draftEntry.actionId === actionScopeId ? draftEntry.text : "";
  const setDraft = (text: string) => {
    setDraftEntry({ actionId: actionScopeId, text });
  };
  const caption =
    captionEntry !== null && captionEntry.scopeKey === captionScopeKey ? captionEntry.value : null;
  const setCaption = (value: ExchangeCaption | null, scopeKey: string = captionScopeKey) => {
    setCaptionEntry(value === null ? null : { scopeKey, value });
  };

  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const handledFocusNonceRef = useRef(focusInputNonce);

  const isActionLevel =
    level === "action" && activeAction !== null && activeAction.status === "open";
  const showSheet = sheetOpen && !isActionLevel;

  const scopeProjectId: EchoProjectId | null =
    activeProject && !activeProject.isLoose
      ? (activeProject.id as EchoProjectId)
      : (activeAction?.echoProjectId ?? null);

  const attachedNote = isActionLevel ? (actionSession?.attachedNote ?? null) : null;
  const isAskLoading = isActionLevel && actionAskMode && Boolean(actionSession?.sideChat.loading);
  const isExpanded = focused || draft.trim().length > 0 || listening || attachedNote !== null;

  // Open the rising Orchestrator sheet when a custom widget prefilled a prompt while Orbit is active
  const openSheetForDraftPrompt = useEffectEvent(() => {
    onSheetOpenChange(true);
  });

  useEffect(() => {
    if (background || !draftPrompt || isActionLevel || sheetOpen) return;
    openSheetForDraftPrompt();
  }, [background, draftPrompt, isActionLevel, sheetOpen]);

  // Focus textarea (or live ChatView composer when sheet is open) when parent requests focus (`/` or `A` or `R`)
  useEffect(() => {
    if (focusInputNonce !== handledFocusNonceRef.current) {
      handledFocusNonceRef.current = focusInputNonce;
      if (showSheet) {
        const editable = document.querySelector<HTMLElement>(
          '[data-orbit-conversation-sheet] [contenteditable="true"]',
        );
        editable?.focus();
      } else {
        inputRef.current?.focus();
      }
    }
  }, [focusInputNonce, showSheet]);

  // Sync textarea auto-grow height smoothly when expanded (JS fallback when CSS field-sizing is absent)
  useLayoutEffect(() => {
    syncTextareaHeight(inputRef.current, isExpanded, draft);
  }, [draft, isExpanded]);

  // Clean up speech recognition on unmount
  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.stop();
      } catch {
        // Ignore stop errors
      }
      recognitionRef.current = null;
    };
  }, []);

  const startVoice = () => {
    if (listening) return;
    const w = window as unknown as WindowWithSpeech;
    const SpeechCtor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!SpeechCtor) {
      toastManager.add({
        title: "Voice input unavailable in this browser",
        description: "Type your message below instead.",
        type: "info",
      });
      inputRef.current?.focus();
      return;
    }
    try {
      const rec = new SpeechCtor();
      rec.continuous = false;
      rec.interimResults = true;
      rec.lang = navigator.language || "en-US";
      rec.onresult = (event) => {
        let text = "";
        for (let idx = 0; idx < event.results.length; idx += 1) {
          const item = event.results[idx];
          if (item?.[0]?.transcript) {
            text += item[0].transcript;
          }
        }
        if (text.trim()) {
          setDraft(text.trim());
        }
      };
      rec.onerror = () => {
        setListening(false);
        recognitionRef.current = null;
      };
      rec.onend = () => {
        setListening(false);
        recognitionRef.current = null;
      };
      recognitionRef.current = rec;
      setListening(true);
      rec.start();
    } catch {
      setListening(false);
    }
  };

  const stopVoice = () => {
    if (!recognitionRef.current) {
      setListening(false);
      return;
    }
    try {
      recognitionRef.current.stop();
    } catch {
      // Ignore stop errors
    }
    recognitionRef.current = null;
    setListening(false);
  };

  // Spacebar hold-to-talk listener (stable mount/unmount, skips interactive controls & overlays)
  const onSpaceKeyDown = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.code !== "Space" || event.repeat) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (showSheet) return;
    if (
      typeof document !== "undefined" &&
      document.querySelector(SPACE_ACTIVE_OVERLAY_SELECTOR) !== null
    ) {
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    if (
      target &&
      ((target instanceof HTMLElement && target.isContentEditable) ||
        target.matches(SPACE_SKIP_TARGET_SELECTOR) ||
        target.closest(SPACE_SKIP_TARGET_SELECTOR) !== null)
    ) {
      return;
    }
    event.preventDefault();
    startVoice();
  });

  const onSpaceKeyUp = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (event.code !== "Space") return;
    if (listening) {
      event.preventDefault();
      stopVoice();
      inputRef.current?.focus();
    }
  });

  useEffect(() => {
    window.addEventListener("keydown", onSpaceKeyDown);
    window.addEventListener("keyup", onSpaceKeyUp);
    return () => {
      window.removeEventListener("keydown", onSpaceKeyDown);
      window.removeEventListener("keyup", onSpaceKeyUp);
    };
  }, []);

  const handleSubmit = async () => {
    const text = draft.trim();
    if (!text || sending || isAskLoading) return;

    if (isActionLevel && activeAction) {
      if (actionAskMode) {
        if (!actionSession) return;
        setDraft("");
        actionSession.scrollAskIntoView();
        const ok = await actionSession.sideChat.submitQuestion(text);
        if (!ok) {
          setDraft(text);
        }
        return;
      }

      const ruleCheck = actionSession?.validateRuleSelection(activeAction) ?? { ok: true, text: "" };
      if (!ruleCheck.ok) return;

      const targetAction = activeAction;
      const sideChatNote = actionSession?.attachedNote ?? null;
      setSending(true);
      setDraft("");
      try {
        await mutate<Action>(ECHO_RPC_METHODS.actionsResolve, {
          actionId: targetAction.id,
          resolution: {
            note: text,
            ...(sideChatNote ? { sideChatNote } : {}),
          },
          ...(ruleCheck.text ? { saveRuleText: ruleCheck.text } : {}),
        });
        actionSession?.resetAfterResolve();
        const toastId = toastManager.add({
          title: "Answer sent",
          description: targetAction.ask,
          type: "success",
          actionProps: {
            children: "Undo",
            onClick: () => {
              toastManager.close(toastId);
              void mutate<Action>(ECHO_RPC_METHODS.actionsReopen, {
                actionId: targetAction.id,
                sendUndoToThread: Boolean(targetAction.undo?.instruction),
              })
                .then(() => {
                  onOpenAction(targetAction.id);
                  toastManager.add({
                    title: "Action reopened",
                    description: targetAction.ask,
                  });
                })
                .catch((undoErr) => {
                  toastManager.add({
                    title: "Couldn't undo action",
                    description: undoErr instanceof Error ? undoErr.message : String(undoErr),
                    type: "error",
                  });
                });
            },
          },
        });
        onActionResolved?.(targetAction.id);
      } catch (err) {
        setDraft(text);
        toastManager.add({
          title: "Could not send answer",
          description: err instanceof Error ? err.message : String(err),
          type: "error",
        });
      } finally {
        setSending(false);
      }
      return;
    }

    // General Orbit orchestrator send
    setSending(true);
    setCaption({ query: text, reply: null, sending: true });
    setDraft("");
    try {
      await mutate(ECHO_RPC_METHODS.orchestratorSend, {
        echoProjectId: scopeProjectId,
        message: text,
      });
      setCaption(null);
      onSheetOpenChange(true);
    } catch {
      // Fallback: open live Orchestrator ChatView sheet prefilled with prompt
      prefillPrompt(text);
      setCaption(null);
      onSheetOpenChange(true);
    } finally {
      setSending(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void handleSubmit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.currentTarget.blur();
      if (showSheet) {
        onSheetOpenChange(false);
      }
    }
  };

  const placeholder = listening
    ? "Listening…"
    : isActionLevel
      ? actionAskMode
        ? "Ask about it first"
        : "Answer in your own words"
      : metrics.small || metrics.turn
        ? activeProject && !activeProject.isLoose
          ? `Ask about ${activeProject.name}…`
          : "Ask Orchestrator…"
        : activeProject && !activeProject.isLoose
          ? `Ask Orchestrator about ${activeProject.name}…`
          : "Ask Orchestrator anything across your projects…";

  const showSuggestionBar =
    !showSheet &&
    !isActionLevel &&
    face === "orbit" &&
    caption === null &&
    (focusedAction !== null || focusedCheck !== null || focusedThread !== null);

  return (
    <>
      {/* Scrim behind the rising conversation sheet (strictly gated on showSheet) */}
      {showSheet ? (
        <button
          type="button"
          className="ob-scrim"
          aria-label="Close the conversation"
          onClick={() => onSheetOpenChange(false)}
        />
      ) : null}

      <div className="ob-voice-wrap" data-orbit-voice="">
        {/* Area above the pill: rising live Orchestrator sheet, exchange caption, or focused suggestion bar */}
        <div className="ob-above">
          {showSheet ? (
            <section
              className="ob-sheet"
              aria-label="Orchestrator conversation"
              data-orbit-conversation-sheet=""
            >
              <header className="ob-sh-head">
                <span className="inline-flex min-w-0 items-center gap-2">
                  <BrainIcon className="size-4 shrink-0 text-muted-foreground" />
                  <b className="truncate text-xs font-semibold text-foreground">Orchestrator</b>
                  {activeProject && !activeProject.isLoose ? (
                    <em className="truncate text-xs not-italic text-muted-foreground">
                      {activeProject.name}
                    </em>
                  ) : null}
                </span>
                <SharedTooltipTrigger
                  render={
                    <Button
                      variant="ghost-muted"
                      size="icon-sm"
                      aria-label="Close the conversation"
                      onClick={() => onSheetOpenChange(false)}
                    />
                  }
                  label={
                    <span className="inline-flex items-center gap-1.5">
                      <span>Close</span>
                      <Kbd>Esc</Kbd>
                    </span>
                  }
                  side="left"
                >
                  <ChevronDownIcon className="size-4" />
                </SharedTooltipTrigger>
              </header>
              <div className="ob-sheet-body">
                <EchoOrchestratorBody
                  overrideProjectId={scopeProjectId}
                  hideWaitingPill
                  onNavigateToAction={() => onSheetOpenChange(false)}
                />
              </div>
            </section>
          ) : caption && !isActionLevel ? (
            <button
              type="button"
              className="ob-cap tap"
              onClick={() => onSheetOpenChange(true)}
            >
              <span className="ob-cap-hint">
                Open the conversation <Kbd>C</Kbd>
              </span>
              <p className="q">{caption.query}</p>
              <p className={cn("a", caption.sending && "shimmer")}>
                {caption.sending ? "Looking at what your projects know…" : caption.reply}
              </p>
            </button>
          ) : showSuggestionBar ? (
            focusedAction ? (
              (() => {
                const linkedGoal = focusedAction.goalId
                  ? (state.goals.get(focusedAction.goalId) ?? null)
                  : null;
                const due = formatSuggestionDue(linkedGoal?.dueAt);
                return (
                  <button
                    type="button"
                    className="ob-sug"
                    onClick={() => onOpenAction(focusedAction.id)}
                  >
                    <span className={cn("ob-sug-kind", `t-${focusedAction.tone}`)}>
                      <ActionSuggestionIcon kind={focusedAction.kind} />
                      <span>{formatActionKindLabel(focusedAction.kind)}</span>
                    </span>
                    <b className="truncate">{focusedAction.ask}</b>
                    {due ? (
                      <span className={cn("ob-sug-due", due.overdue && "is-overdue")}>
                        {due.label}
                      </span>
                    ) : null}
                    <Kbd>Enter</Kbd>
                  </button>
                );
              })()
            ) : focusedCheck ? (
              <button
                type="button"
                className="ob-sug"
                onClick={() => {
                  if (focusedCheck.actionId) {
                    onOpenAction(focusedCheck.actionId);
                  } else if (focusedCheck.linkedThreadIds[0]) {
                    onOpenThread(
                      focusedCheck.linkedThreadIds[0].environmentId,
                      focusedCheck.linkedThreadIds[0].threadId,
                    );
                  }
                }}
              >
                <span className={cn("ob-sug-kind", `s-${focusedCheck.tone}`)}>
                  <CheckSuggestionIcon tone={focusedCheck.tone} met={focusedCheck.met} />
                  <span>{formatCheckStateLabel(focusedCheck.tone, focusedCheck.met)}</span>
                </span>
                <b className="truncate">{focusedCheck.text}</b>
                {focusedCheck.proofText ? (
                  <span className="ob-sug-due is-plain max-w-[22ch] truncate">
                    {focusedCheck.proofText}
                  </span>
                ) : null}
                {focusedCheck.actionId || focusedCheck.linkedThreadIds.length > 0 ? (
                  <Kbd>Enter</Kbd>
                ) : null}
              </button>
            ) : focusedThread ? (
              <button
                type="button"
                className="ob-sug"
                onClick={() => {
                  if (focusedThread.actionId) {
                    onOpenAction(focusedThread.actionId);
                  } else {
                    onOpenThread(focusedThread.environmentId, focusedThread.threadId);
                  }
                }}
              >
                <span className="ob-sug-kind s-run">
                  <MessageSquareIcon aria-hidden="true" />
                  <span>Thread</span>
                </span>
                <b className="truncate">{focusedThread.title}</b>
                <span className="ob-sug-due is-plain">{formatThreadStatusShort(focusedThread)}</span>
                <Kbd>Enter</Kbd>
              </button>
            ) : null
          ) : null}
        </div>

        {/* Single frosted floating pill composer (hidden when full live Orchestrator sheet is open, since ChatView has its own composer) */}
        {!showSheet ? (
          <div
            className={cn(
              "ob-voice-pill",
              isActionLevel && "is-action",
              isExpanded && "is-open",
              listening && "is-listening",
            )}
            data-orbit-composer=""
            onMouseDown={(e) => {
              // Keep focus inside textarea when clicking composer buttons (strictly scoped to the pill, never .ob-sheet)
              const el =
                e.target instanceof Element
                  ? e.target
                  : e.target instanceof Node
                    ? e.target.parentElement
                    : null;
              if (el?.closest("button")) {
                e.preventDefault();
              }
            }}
          >
            {attachedNote && actionSession ? (
              <div className="mx-2.5 mt-2 flex items-center gap-2 rounded-lg border border-primary/25 bg-primary/[0.06] px-2.5 py-1 text-xs text-foreground">
                <PaperclipIcon className="size-3 shrink-0 text-primary" />
                <span className="min-w-0 flex-1 truncate">{attachedNote}</span>
                <Button
                  variant="ghost-muted"
                  size="icon-micro"
                  aria-label="Remove attached side-chat note"
                  onClick={() => actionSession.sideChat.clearAttached()}
                >
                  <XIcon className="size-3" />
                </Button>
              </div>
            ) : null}

            <textarea
              ref={inputRef}
              rows={1}
              value={draft}
              aria-label={placeholder}
              placeholder={placeholder}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              onChange={(e) => {
                setDraft(e.target.value);
                syncTextareaHeight(e.currentTarget, true, e.target.value);
              }}
              onKeyDown={handleKeyDown}
              className="ob-voice-input"
            />

            <div className="ob-voice-foot">
              <SharedTooltipTrigger
                render={
                  <button
                    type="button"
                    className={cn("ob-voice-btn", listening && "on")}
                    aria-label={listening ? "Stop voice input" : "Hold to talk"}
                    onClick={() => (listening ? stopVoice() : startVoice())}
                  />
                }
                label={
                  <span className="inline-flex items-center gap-1.5">
                    <span>{listening ? "Stop listening" : "Hold to talk"}</span>
                    <Kbd>Space</Kbd>
                  </span>
                }
                side="top"
              >
                {listening ? (
                  <MicOffIcon className="size-3.5" />
                ) : (
                  <MicIcon className="size-3.5" />
                )}
              </SharedTooltipTrigger>

              <span className="flex-1" />

              {isActionLevel ? (
                <SharedTooltipTrigger
                  render={
                    <ComposerControl
                      size="xs"
                      aria-pressed={actionAskMode}
                      data-action-composer-mode={actionAskMode ? "ask" : "answer"}
                      className={cn(
                        "rounded-full px-2.5",
                        actionAskMode &&
                          "bg-primary/15 text-primary hover:bg-primary/20 dark:text-primary",
                      )}
                      onClick={() => {
                        const next = !actionAskMode;
                        onActionAskModeChange(next);
                        if (next) {
                          actionSession?.scrollAskIntoView();
                        }
                        inputRef.current?.focus();
                      }}
                    />
                  }
                  label={
                    <span className="inline-flex items-center gap-1.5">
                      <span>{actionAskMode ? "Back to answering" : "Ask about it first"}</span>
                      <Kbd>A</Kbd>
                    </span>
                  }
                  side="top"
                >
                  <MessageCircleQuestionIcon className="size-3.5" />
                  <span>Ask first</span>
                  <Kbd variant="outline">A</Kbd>
                </SharedTooltipTrigger>
              ) : (
                <SharedTooltipTrigger
                  render={
                    <button
                      type="button"
                      className={cn("ob-voice-btn", showSheet && "on")}
                      aria-label="Conversation"
                      aria-expanded={showSheet}
                      data-orbit-conv-toggle=""
                      onClick={() => onSheetOpenChange(!sheetOpen)}
                    />
                  }
                  label={
                    <span className="inline-flex items-center gap-1.5">
                      <span>{showSheet ? "Close conversation" : "Conversation"}</span>
                      <Kbd>C</Kbd>
                    </span>
                  }
                  side="top"
                >
                  <MessageSquareIcon className="size-3.5" />
                </SharedTooltipTrigger>
              )}

              <button
                type="button"
                className="ob-send-btn bg-message-action text-message-action-foreground hover:bg-message-action-hover disabled:bg-foreground/12 disabled:text-muted-foreground"
                aria-label={isActionLevel && actionAskMode ? "Ask question" : "Send"}
                disabled={!draft.trim() || sending || isAskLoading}
                onClick={() => void handleSubmit()}
              >
                {isAskLoading ? (
                  <Spinner className="size-3.5" />
                ) : (
                  <ArrowUpIcon className="size-3.5" />
                )}
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </>
  );
}
