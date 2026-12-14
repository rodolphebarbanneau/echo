import { actionKindLabel } from "../actions/ActionView.logic";
import { attachComposerOverlay } from "../components/composerOverlay";
import {
  type Action,
  type ActionId,
  type SpaceId,
  type EnvironmentId,
  type ThreadId,
} from "@echo/contracts";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  CheckIcon,
  CircleIcon,
  HelpCircleIcon,
  Loader2Icon,
  MessageSquareIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { useEffect, useEffectEvent } from "react";
import { useEcho } from "../EchoProvider";

import { FloatingOrchestratorComposer } from "../orchestrator/FloatingOrchestratorComposer";
import { requestComposerEntry } from "../orchestrator/composerEntry";
import { sessionKey } from "../orchestrator/threadSession";
import { useHoldToTalk } from "../orchestrator/useHoldToTalk";
import { useOrchestratorPanelStore } from "../stores/orchestratorPanelStore";
import { Kbd, cn } from "../t3";
import type {
  OrbitActionModel,
  OrbitCheckModel,
  OrbitFace,
  OrbitMetrics,
  OrbitSpaceModel,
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

export interface OrbitComposerProps {
  readonly face: OrbitFace;
  readonly metrics: OrbitMetrics;
  readonly activeSpace: OrbitSpaceModel | null;
  readonly background?: boolean | undefined;
  readonly scopeSpaceId: SpaceId | null;
  readonly conversationOpen: boolean;
  readonly onConversationOpenChange: (open: boolean) => void;
  readonly focusedAction: OrbitActionModel | null;
  readonly focusedCheck: OrbitCheckModel | null;
  readonly focusedThread: OrbitThreadModel | null;
  readonly onOpenAction: (actionId: ActionId) => void;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
}

export function OrbitComposer({
  face,
  metrics,
  activeSpace,
  background = false,
  scopeSpaceId,
  conversationOpen,
  onConversationOpenChange,
  focusedAction,
  focusedCheck,
  focusedThread,
  onOpenAction,
  onOpenThread,
}: OrbitComposerProps) {
  const { state, activeMasterEnvironmentId } = useEcho();

  const draftPrompt = useOrchestratorPanelStore((s) =>
    s.masterEnvironmentId === activeMasterEnvironmentId && s.draftSpaceId === scopeSpaceId
      ? s.draftPrompt
      : null,
  );

  // Keep the hold listener mounted through the transition so keyup ends dictation.
  const key = sessionKey(activeMasterEnvironmentId, scopeSpaceId);
  useHoldToTalk(
    background ? null : key,
    (hold) => {
      requestComposerEntry(activeMasterEnvironmentId, scopeSpaceId, hold);
      onConversationOpenChange(true);
    },
    !conversationOpen,
  );

  // Open the conversation for a prompt prefilled by a widget.
  const openCanvasForDraftPrompt = useEffectEvent(() => {
    onConversationOpenChange(true);
  });

  useEffect(() => {
    if (background || !draftPrompt || conversationOpen) return;
    openCanvasForDraftPrompt();
  }, [background, draftPrompt, conversationOpen]);

  if (conversationOpen) return null;
  const placeholder =
    metrics.small || metrics.turn
      ? activeSpace && !activeSpace.isLoose
        ? `Ask about ${activeSpace.name}…`
        : "Ask Orchestrator…"
      : activeSpace && !activeSpace.isLoose
        ? `Ask Orchestrator about ${activeSpace.name}…`
        : "Ask Orchestrator anything across your spaces…";

  const showSuggestionBar =
    face === "orbit" && (focusedAction !== null || focusedCheck !== null || focusedThread !== null);

  return (
    <div
      ref={attachComposerOverlay}
      className="chat-composer-lane ob-voice-wrap"
      data-orbit-voice=""
      data-echo-board-composer={face === "board" ? "" : undefined}
    >
      <div className="ob-above">
        {showSuggestionBar ? (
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
                    <span>{actionKindLabel(focusedAction.action)}</span>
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
        onOpenConversation={() => onConversationOpenChange(true)}
      />
    </div>
  );
}
