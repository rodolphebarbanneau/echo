import {
  ECHO_RPC_METHODS,
  type Action,
  type ActionId,
  type EchoProjectId,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@echo/contracts";
import {
  AlertTriangleIcon,
  ArrowUpIcon,
  CheckCircle2Icon,
  CheckIcon,
  CircleIcon,
  HelpCircleIcon,
  Loader2Icon,
  Maximize2Icon,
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
import { ProjectMonogram } from "../components/EchoBrand";
import { EchoFloatingOrchestratorComposer } from "../orchestrator/EchoFloatingOrchestratorComposer";
import { EchoOrchestratorBody } from "../orchestrator/OrchestratorPanel";
import { resolveHomeOrchestratorThreadId } from "../sidebar/EchoSidebar.logic";
import { useOrchestratorPanelStore } from "../stores/orchestratorPanelStore";
import {
  Button,
  ChatMarkdown,
  ComposerControl,
  Kbd,
  SharedTooltipTrigger,
  Spinner,
  cn,
  scopeThreadRef,
  toastManager,
  useAssistantMessageText,
  useThreadShell,
  useThreadVisibleTurnItems,
} from "../t3";
import type { OrbitActionSession } from "./OrbitActionStage";
import type {
  OrbitActionModel,
  OrbitCheckModel,
  OrbitFace,
  OrbitLevel,
  OrbitMetrics,
  OrbitProjectModel,
  OrbitProjectNodeId,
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

function findReferencedProjects(
  text: string,
  projects: ReadonlyArray<OrbitProjectModel>,
): ReadonlyArray<OrbitProjectModel> {
  const lower = text.toLowerCase();
  if (!lower.trim()) return [];
  const matches: Array<OrbitProjectModel> = [];
  for (const project of projects) {
    if (project.isLoose) continue;
    const name = project.name.trim().toLowerCase();
    if (name.length < 2) continue;
    if (lower.includes(name)) {
      matches.push(project);
    }
  }
  return matches.slice(0, 4);
}

export interface OrbitComposerProps {
  readonly level: OrbitLevel;
  readonly face: OrbitFace;
  readonly metrics: OrbitMetrics;
  readonly projects: ReadonlyArray<OrbitProjectModel>;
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
  readonly onOpenProject: (projectId: OrbitProjectNodeId) => void;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
  readonly onActionResolved?: ((actionId: ActionId) => void) | undefined;
  readonly onAmbientStateChange?: (
    active: boolean,
    highlightedProjectIds: ReadonlySet<OrbitProjectNodeId>,
  ) => void;
  readonly dismissAmbientNonce?: number | undefined;
}

interface AmbientExchange {
  readonly scopeKey: string;
  readonly query: string;
  readonly threadRef: ScopedThreadRef | null;
  readonly baselineAssistantIds: ReadonlySet<string>;
  readonly sending: boolean;
}

const SPACE_SKIP_TARGET_SELECTOR =
  'input, textarea, select, button, a[href], [role="button"], [role="checkbox"], [role="radio"], [role="switch"], [role="menuitem"], [role="option"], [role="tab"], [role="link"], [data-slot="popover-popup"], [data-slot="menu-popup"], [role="dialog"], [data-app-modal]';

const SPACE_ACTIVE_OVERLAY_SELECTOR =
  '[data-app-modal], [role="dialog"]:not([aria-modal="false"]):not([data-slot="toast-popup"]):not([data-closed]):not([hidden]), [data-slot="popover-popup"]:not([data-closed]):not([hidden]), [data-slot="menu-popup"]:not([data-closed]):not([hidden])';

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
 * Floating bottom composer + Unboxed Two-Step Orchestrator Conversation (Variant A):
 * - Step 1 (Ambient Quick Reply): submitting from the pill displays a borderless live streaming
 *   reply directly above the anchored pill over a soft bottom fade while the galaxy remains visible
 *   and referenced projects softly highlight.
 * - Step 2 (Open-Canvas Takeover): clicking "Expand conversation", pressing `C`, or clicking the
 *   conversation toggle softens/blurs `.ob-main` and mounts the real T3 `<EchoOrchestratorBody />`
 *   borderlessly centered at `max-w-[740px]` with zero modal card frame.
 */
export function OrbitComposer({
  level,
  face,
  metrics,
  projects,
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
  onOpenProject,
  onOpenThread,
  onActionResolved,
  onAmbientStateChange,
  dismissAmbientNonce = 0,
}: OrbitComposerProps) {
  const { state, activeMasterEnvironmentId, mutate } = useEcho();
  const draftPrompt = useOrchestratorPanelStore((s) => s.draftPrompt);

  const actionScopeId = activeAction?.id ?? null;
  const ambientScopeKey = `${level}\0${activeAction?.id ?? ""}\0${activeProject?.id ?? ""}`;

  const [draftEntry, setDraftEntry] = useState<{
    readonly actionId: ActionId | null;
    readonly text: string;
  }>({ actionId: actionScopeId, text: "" });
  const [focused, setFocused] = useState(false);
  const [sending, setSending] = useState(false);
  const [listening, setListening] = useState(false);
  const [floatingVoiceNonce, setFloatingVoiceNonce] = useState(0);
  const [ambientEntry, setAmbientEntry] = useState<AmbientExchange | null>(null);

  const draft = draftEntry.actionId === actionScopeId ? draftEntry.text : "";
  const setDraft = (text: string) => {
    setDraftEntry({ actionId: actionScopeId, text });
  };

  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const handledFocusNonceRef = useRef(focusInputNonce);
  const handledDismissNonceRef = useRef(dismissAmbientNonce);

  const isActionLevel =
    level === "action" && activeAction !== null && activeAction.status === "open";
  const showConversationCanvas = sheetOpen && !isActionLevel;

  const scopeProjectId: EchoProjectId | null =
    activeProject && !activeProject.isLoose
      ? (activeProject.id as EchoProjectId)
      : (activeAction?.echoProjectId ?? null);

  // Resolve current orchestrator threadRef so we can snapshot existing assistant messages before send
  const masterEnv = [...state.environments.values()].find((e) => e.role === "master") ?? null;
  const scopeProject = scopeProjectId ? (state.projects.get(scopeProjectId) ?? null) : null;
  const syncedOrchThreadId: ThreadId | null = scopeProject
    ? (scopeProject.orchestratorThreadId ?? null)
    : resolveHomeOrchestratorThreadId(state);
  const syncedOrchEnvId: EnvironmentId | null =
    masterEnv?.environmentId ?? activeMasterEnvironmentId;
  const syncedOrchRef: ScopedThreadRef | null =
    syncedOrchEnvId && syncedOrchThreadId
      ? scopeThreadRef(syncedOrchEnvId, syncedOrchThreadId)
      : null;

  const activeAmbient =
    !showConversationCanvas &&
    !isActionLevel &&
    ambientEntry !== null &&
    ambientEntry.scopeKey === ambientScopeKey
      ? ambientEntry
      : null;

  const observedThreadRef = activeAmbient?.threadRef ?? syncedOrchRef;
  const turnItems = useThreadVisibleTurnItems(activeAmbient ? observedThreadRef : null);
  const threadShell = useThreadShell(activeAmbient ? observedThreadRef : null);

  // Find newest assistant message emitted after this ambient exchange began
  let latestAssistantItemId: string | undefined;
  let latestAssistantFallbackText = "";
  let latestAssistantStreaming = false;
  if (activeAmbient) {
    for (let i = turnItems.length - 1; i >= 0; i -= 1) {
      const projected = turnItems[i];
      if (!projected || projected.item.type !== "assistant_message") continue;
      if (activeAmbient.baselineAssistantIds.has(projected.sourceItemId)) continue;
      latestAssistantItemId = projected.sourceItemId;
      latestAssistantFallbackText = projected.item.text;
      latestAssistantStreaming = projected.item.streaming;
      break;
    }
  }
  const streamedAssistantText = useAssistantMessageText(
    activeAmbient ? observedThreadRef : null,
    latestAssistantItemId,
  );
  const ambientReplyText =
    activeAmbient !== null
      ? (streamedAssistantText ?? latestAssistantFallbackText).trim()
      : "";
  const ambientRuntimeRunning =
    threadShell?.runtime?.status === "running" ||
    threadShell?.runtime?.status === "starting" ||
    threadShell?.runtime?.status === "preparing" ||
    threadShell?.runtime?.status === "queued";
  const ambientThinking =
    activeAmbient !== null &&
    (activeAmbient.sending ||
      (ambientReplyText.length === 0 && (ambientRuntimeRunning || !latestAssistantItemId)) ||
      latestAssistantStreaming);

  const referencedProjects =
    activeAmbient && ambientReplyText.length > 0
      ? findReferencedProjects(ambientReplyText, projects)
      : [];
  const referencedProjectKey = referencedProjects.map((p) => p.id).join(",");

  const isAmbientOpen = activeAmbient !== null;

  // Notify parent OrbitView about ambient visibility & highlighted project nodes
  const reportAmbientState = useEffectEvent(
    (active: boolean, ids: ReadonlySet<OrbitProjectNodeId>) => {
      onAmbientStateChange?.(active, ids);
    },
  );

  useEffect(() => {
    const ids = new Set<OrbitProjectNodeId>(
      referencedProjectKey ? (referencedProjectKey.split(",") as Array<OrbitProjectNodeId>) : [],
    );
    reportAmbientState(isAmbientOpen, ids);
  }, [isAmbientOpen, referencedProjectKey]);

  // Dismiss ambient reply when parent increments dismissAmbientNonce (e.g. Escape key)
  useEffect(() => {
    if (dismissAmbientNonce !== handledDismissNonceRef.current) {
      handledDismissNonceRef.current = dismissAmbientNonce;
      setAmbientEntry(null);
    }
  }, [dismissAmbientNonce]);

  const attachedNote = isActionLevel ? (actionSession?.attachedNote ?? null) : null;
  const isAskLoading = isActionLevel && actionAskMode && Boolean(actionSession?.sideChat.loading);
  const isExpanded = focused || draft.trim().length > 0 || listening || attachedNote !== null;

  // Open Open-Canvas conversation when a widget prefilled a prompt while Orbit is active
  const openCanvasForDraftPrompt = useEffectEvent(() => {
    onSheetOpenChange(true);
  });

  useEffect(() => {
    if (background || !draftPrompt || isActionLevel || sheetOpen) return;
    openCanvasForDraftPrompt();
  }, [background, draftPrompt, isActionLevel, sheetOpen]);

  // Focus textarea (or live ChatView composer when Open-Canvas is active) when parent requests focus
  useEffect(() => {
    if (focusInputNonce !== handledFocusNonceRef.current) {
      handledFocusNonceRef.current = focusInputNonce;
      if (showConversationCanvas) {
        const editable = document.querySelector<HTMLElement>(
          '[data-orbit-conversation-canvas] [contenteditable="true"]',
        );
        editable?.focus();
      } else if (isActionLevel) {
        inputRef.current?.focus();
      }
    }
  }, [focusInputNonce, showConversationCanvas, isActionLevel]);

  // Sync textarea auto-grow height smoothly when expanded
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

  // Spacebar hold-to-talk listener
  const onSpaceKeyDown = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.code !== "Space" || event.repeat) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (showConversationCanvas) return;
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
    if (isActionLevel) {
      startVoice();
    } else {
      setFloatingVoiceNonce((n) => n + 1);
    }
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

  const handleActionSubmit = async () => {
    const text = draft.trim();
    if (!text || sending || isAskLoading || !isActionLevel || !activeAction) return;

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
  };

  const handleActionKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void handleActionSubmit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.currentTarget.blur();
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
    !showConversationCanvas &&
    !isActionLevel &&
    face === "orbit" &&
    activeAmbient === null &&
    (focusedAction !== null || focusedCheck !== null || focusedThread !== null);

  return (
    <>
      {/* Step 2: Unboxed Open-Canvas Takeover (zero modal card box, zero border, zero shadow) */}
      {showConversationCanvas ? (
        <section
          className="ob-chat-canvas-layer"
          aria-label="Orchestrator conversation"
          data-orbit-conversation-canvas=""
        >
          <EchoOrchestratorBody
            overrideProjectId={scopeProjectId}
            borderlessOrbit
            hideWaitingPill
            background={background}
            onNavigateToAction={() => onSheetOpenChange(false)}
          />
        </section>
      ) : null}

      {/* Step 1: Soft bottom gradient fade behind borderless Ambient Quick Reply */}
      {activeAmbient ? (
        <div
          aria-hidden="true"
          className="ob-ambient-backdrop"
          onClick={() => setAmbientEntry(null)}
        />
      ) : null}

      {!showConversationCanvas ? (
        <div className="ob-voice-wrap" data-orbit-voice="">
          {/* Area above the pill: borderless Ambient Quick Reply OR focused suggestion bar */}
          <div className="ob-above">
            {activeAmbient ? (
              <section
                data-orbit-ambient-reply=""
                aria-label="Orchestrator quick reply"
                className="ob-ambient-reply"
              >
                <div className="flex items-start justify-between gap-3">
                  <p className="text-xs font-medium text-muted-foreground">
                    {activeAmbient.query}
                  </p>
                  <button
                    type="button"
                    aria-label="Dismiss quick reply"
                    onClick={() => setAmbientEntry(null)}
                    className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
                  >
                    <XIcon className="size-3.5" />
                  </button>
                </div>

                <div className="ob-ambient-body">
                  {ambientReplyText ? (
                    <ChatMarkdown
                      text={ambientReplyText}
                      cwd={undefined}
                      isStreaming={ambientThinking}
                    />
                  ) : (
                    <p className="ob-ambient-shimmer">
                      Looking at what your projects know…
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {referencedProjects.map((proj) => (
                      <button
                        key={proj.id}
                        type="button"
                        onClick={() => {
                          setAmbientEntry(null);
                          onOpenProject(proj.id);
                        }}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-foreground/8 px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-foreground/14"
                      >
                        <ProjectMonogram name={proj.name} color={proj.color} size="xs" />
                        <span>Open {proj.name}</span>
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    data-orbit-expand-conversation=""
                    onClick={() => {
                      setAmbientEntry(null);
                      onSheetOpenChange(true);
                    }}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-foreground/8 px-3 py-1 text-xs font-medium text-foreground transition-colors hover:bg-foreground/14"
                  >
                    <Maximize2Icon className="size-3" />
                    <span>Expand conversation</span>
                    <Kbd variant="outline">C</Kbd>
                  </button>
                </div>
              </section>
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

          {isActionLevel ? (
            <div
              className={cn(
                "ob-voice-pill is-action",
                isExpanded && "is-open",
                listening && "is-listening",
              )}
              data-orbit-composer=""
              onMouseDown={(e) => {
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
                onKeyDown={handleActionKeyDown}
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

                <button
                  type="button"
                  className="ob-send-btn bg-message-action text-message-action-foreground hover:bg-message-action-hover disabled:bg-foreground/12 disabled:text-muted-foreground"
                  aria-label={actionAskMode ? "Ask question" : "Send"}
                  disabled={!draft.trim() || sending || isAskLoading}
                  onClick={() => void handleActionSubmit()}
                >
                  {isAskLoading || sending ? (
                    <Spinner className="size-3.5" />
                  ) : (
                    <ArrowUpIcon className="size-3.5" />
                  )}
                </button>
              </div>
            </div>
          ) : (
            <EchoFloatingOrchestratorComposer
              echoProjectId={scopeProjectId}
              placeholder={placeholder}
              variant="orbit"
              background={background}
              focusInputNonce={focusInputNonce}
              voiceInputNonce={floatingVoiceNonce}
              conversationActive={activeAmbient !== null}
              conversationExpanded={showConversationCanvas}
              onOpenConversation={() => {
                setAmbientEntry(null);
                onSheetOpenChange(true);
              }}
              onSubmittedPrompt={(submission) => {
                setAmbientEntry({
                  scopeKey: ambientScopeKey,
                  query: submission.text,
                  threadRef: submission.threadRef ?? syncedOrchRef,
                  baselineAssistantIds: submission.baselineAssistantIds,
                  sending: false,
                });
              }}
            />
          )}
        </div>
      ) : null}
    </>
  );
}
