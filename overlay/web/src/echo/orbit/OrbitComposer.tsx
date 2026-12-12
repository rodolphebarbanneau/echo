import { actionKindLabel } from "../actions/ActionView.logic";
import { SpaceIcon } from "../components/SpaceIcon";
import {
  type Action,
  type ActionId,
  type SpaceId,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@echo/contracts";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  CheckIcon,
  CircleIcon,
  HelpCircleIcon,
  Loader2Icon,
  Maximize2Icon,
  MessageSquareIcon,
  ShieldAlertIcon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { useEcho } from "../EchoProvider";

import { FloatingOrchestratorComposer } from "../orchestrator/FloatingOrchestratorComposer";
import { EchoOrchestratorBody } from "../orchestrator/OrchestratorPanel";
import { resolveOrchestratorThreadId } from "../sidebar/scope";
import { useOrchestratorPanelStore } from "../stores/orchestratorPanelStore";
import {
  ChatMarkdown,
  Kbd,
  cn,
  scopeThreadRef,
  useAssistantMessageText,
  useThreadShell,
  useThreadVisibleTurnItems,
} from "../t3";
import type {
  OrbitActionModel,
  OrbitCheckModel,
  OrbitFace,
  OrbitLevel,
  OrbitMetrics,
  OrbitSpaceModel,
  OrbitSpaceNodeId,
  OrbitThreadModel,
} from "./orbitTypes";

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

function findReferencedSpaces(
  text: string,
  spaces: ReadonlyArray<OrbitSpaceModel>,
): ReadonlyArray<OrbitSpaceModel> {
  const lower = text.toLowerCase();
  if (!lower.trim()) return [];
  const matches: Array<OrbitSpaceModel> = [];
  for (const space of spaces) {
    if (space.isLoose) continue;
    const name = space.name.trim().toLowerCase();
    if (name.length < 2) continue;
    if (lower.includes(name)) {
      matches.push(space);
    }
  }
  return matches.slice(0, 4);
}

export interface OrbitComposerProps {
  readonly level: OrbitLevel;
  readonly face: OrbitFace;
  readonly metrics: OrbitMetrics;
  readonly spaces: ReadonlyArray<OrbitSpaceModel>;
  readonly activeSpace: OrbitSpaceModel | null;
  readonly activeAction: Action | null;
  readonly background?: boolean | undefined;
  readonly sheetOpen: boolean;
  readonly onSheetOpenChange: (open: boolean) => void;
  readonly focusedAction: OrbitActionModel | null;
  readonly focusedCheck: OrbitCheckModel | null;
  readonly focusedThread: OrbitThreadModel | null;
  readonly focusInputNonce: number;
  readonly onOpenAction: (actionId: ActionId) => void;
  readonly onOpenSpace: (spaceId: OrbitSpaceNodeId) => void;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
  readonly onAmbientStateChange?: (
    active: boolean,
    highlightedSpaceIds: ReadonlySet<OrbitSpaceNodeId>,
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

/**
 * Floating bottom composer + Unboxed Two-Step Orchestrator Conversation (Variant A):
 * - Step 1 (Ambient Quick Reply): submitting from the pill displays a borderless live streaming
 *   reply directly above the anchored pill over a soft bottom fade while the galaxy remains visible
 *   and referenced spaces softly highlight.
 * - Step 2 (Open-Canvas Takeover): clicking "Expand conversation", pressing `C`, or clicking the
 *   conversation toggle softens/blurs `.ob-main` and mounts the real T3 `<EchoOrchestratorBody />`
 *   borderlessly centered at `max-w-[740px]` with zero modal card frame.
 */
export function OrbitComposer({
  level,
  face,
  metrics,
  spaces,
  activeSpace,
  activeAction,
  background = false,
  sheetOpen,
  onSheetOpenChange,
  focusedAction,
  focusedCheck,
  focusedThread,
  focusInputNonce,
  onOpenAction,
  onOpenSpace,
  onOpenThread,
  onAmbientStateChange,
  dismissAmbientNonce = 0,
}: OrbitComposerProps) {
  const { state, activeMasterEnvironmentId } = useEcho();

  const ambientScopeKey = `${level}\0${activeAction?.id ?? ""}\0${activeSpace?.id ?? ""}`;

  const [ambientEntry, setAmbientEntry] = useState<AmbientExchange | null>(null);

  const handledFocusNonceRef = useRef(focusInputNonce);
  const handledDismissNonceRef = useRef(dismissAmbientNonce);

  const showConversationCanvas = sheetOpen;

  const scopeSpaceId: SpaceId | null =
    activeSpace && !activeSpace.isLoose
      ? (activeSpace.id as SpaceId)
      : (activeAction?.spaceId ?? null);

  const draftPrompt = useOrchestratorPanelStore((s) => s.draftSpaceId === scopeSpaceId ? s.draftPrompt : null);

  // Resolve current orchestrator threadRef so we can snapshot existing assistant messages before send
  const syncedOrchThreadId = resolveOrchestratorThreadId(state, scopeSpaceId);
  const syncedOrchRef: ScopedThreadRef | null =
    activeMasterEnvironmentId && syncedOrchThreadId
      ? scopeThreadRef(activeMasterEnvironmentId, syncedOrchThreadId)
      : null;

  const activeAmbient =
    !showConversationCanvas &&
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

  const referencedSpaces =
    activeAmbient && ambientReplyText.length > 0
      ? findReferencedSpaces(ambientReplyText, spaces)
      : [];
  const referencedSpaceKey = referencedSpaces.map((p) => p.id).join(",");

  const isAmbientOpen = activeAmbient !== null;

  // Notify parent OrbitView about ambient visibility & highlighted space nodes
  const reportAmbientState = useEffectEvent(
    (active: boolean, ids: ReadonlySet<OrbitSpaceNodeId>) => {
      onAmbientStateChange?.(active, ids);
    },
  );

  useEffect(() => {
    const ids = new Set<OrbitSpaceNodeId>(
      referencedSpaceKey ? (referencedSpaceKey.split(",") as Array<OrbitSpaceNodeId>) : [],
    );
    reportAmbientState(isAmbientOpen, ids);
  }, [isAmbientOpen, referencedSpaceKey]);

  // Dismiss ambient reply when parent increments dismissAmbientNonce (e.g. Escape key)
  useEffect(() => {
    if (dismissAmbientNonce !== handledDismissNonceRef.current) {
      handledDismissNonceRef.current = dismissAmbientNonce;
      setAmbientEntry(null);
    }
  }, [dismissAmbientNonce]);

  // Open Open-Canvas conversation when a widget prefilled a prompt while Orbit is active
  const openCanvasForDraftPrompt = useEffectEvent(() => {
    onSheetOpenChange(true);
  });

  useEffect(() => {
    if (background || !draftPrompt || sheetOpen) return;
    openCanvasForDraftPrompt();
  }, [background, draftPrompt, sheetOpen]);

  // Focus textarea (or live ChatView composer when Open-Canvas is active) when parent requests focus
  useEffect(() => {
    if (focusInputNonce !== handledFocusNonceRef.current) {
      handledFocusNonceRef.current = focusInputNonce;
      if (showConversationCanvas) {
        const editable = document.querySelector<HTMLElement>(
          '[data-orbit-conversation-canvas] [contenteditable="true"]',
        );
        editable?.focus();
      }
    }
  }, [focusInputNonce, showConversationCanvas]);

  const placeholder = metrics.small || metrics.turn
    ? activeSpace && !activeSpace.isLoose
      ? `Ask about ${activeSpace.name}…`
      : "Ask Orchestrator…"
    : activeSpace && !activeSpace.isLoose
      ? `Ask Orchestrator about ${activeSpace.name}…`
      : "Ask Orchestrator anything across your spaces…";

  const showSuggestionBar =
    !showConversationCanvas &&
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
            overrideSpaceId={scopeSpaceId}
            borderlessOrbit
            hideWaitingPill
            background={background}
            onCloseConversation={() => onSheetOpenChange(false)}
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
        <div
          className="ob-voice-wrap"
          data-orbit-voice=""
          data-echo-board-composer={face === "board" ? "" : undefined}
        >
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
                      Looking at what your spaces know…
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {referencedSpaces.map((spaceRecord) => (
                      <button
                        key={spaceRecord.id}
                        type="button"
                        onClick={() => {
                          setAmbientEntry(null);
                          onOpenSpace(spaceRecord.id);
                        }}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-foreground/8 px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-foreground/14"
                      >
                        {spaceRecord.record && <SpaceIcon space={spaceRecord.record} size={16} />}
                        <span>Open {spaceRecord.name}</span>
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
                        <span>{actionKindLabel(focusedAction.kind)}</span>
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

          <FloatingOrchestratorComposer
            spaceId={scopeSpaceId}
            placeholder={placeholder}
            variant="orbit"
            background={background}
            focusInputNonce={focusInputNonce}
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
        </div>
      ) : null}
    </>
  );
}
