import { threadRouteState } from "../sidebar/threadRouteState";
import { useEffectiveSpaceId } from "../sidebar/useEffectiveSpaceId";
import {
  ECHO_RPC_METHODS,
  type Action,
  type ActionId,
  type EnvironmentId,
  type ThreadId,
} from "@echo/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import {
  CheckIcon,
  ExternalLinkIcon,
  MessageCircleQuestionIcon,
  PaperclipIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type Ref } from "react";
import { useEcho } from "../EchoProvider";
import { resolveAttachedExchangeId } from "./ActionView.logic";
import {
  Button,
  ChatMarkdown,
  CommandId,
  Spinner,
  cn,
  newThreadId,
  randomUUID,
  scopeThreadRef,
  threadEnvironment,
  toastManager,
  useAtomCommand,
  useRightPanelStore,
  waitForThreadShell,
} from "../t3";

export interface SideChatExchange {
  readonly id: string;
  readonly question: string;
  readonly answer: string;
  readonly createdAt?: string | undefined;
}

export interface SideChatSession {
  readonly history: ReadonlyArray<SideChatExchange>;
  readonly sideChatThreadId: ThreadId | null;
  readonly attachedId: string | null;
}

// Preserves ephemeral UI attachment state & fallback cache per Action across navigation
// while persisted history lives on `action.askHistory` and `action.sideChatThreadId` in SQLite.
const sideChatSessions = new Map<string, SideChatSession>();

function rememberSession(key: string, value: SideChatSession) {
  sideChatSessions.delete(key);
  sideChatSessions.set(key, value);
  if (sideChatSessions.size > 80) sideChatSessions.delete(sideChatSessions.keys().next().value!);
}

export const ACTION_SUGGESTED_QUESTIONS: ReadonlyArray<string> = [
  "Why do you recommend this?",
  "What happens if I snooze or decline?",
  "What files or side effects does this touch?",
];

export function explainActionQuestion(action: Action): string {
  return `Explain this Action in plain terms and what happens if I approve or decline it: "${action.ask}"`;
}

function appendActionSideChatExchange(
  key: string,
  question: string,
  answer: string,
  sideChatThreadId?: ThreadId | null | undefined,
  exchangeId?: string,
  persistedHistory: ReadonlyArray<SideChatExchange> = [],
): SideChatSession {
  const existing = sideChatSessions.get(key);
  const cachedHistory = existing?.history ?? [];
  const history =
    persistedHistory.length >= cachedHistory.length ? persistedHistory : cachedHistory;
  const acknowledged = exchangeId && history.some((item) => item.id === exchangeId);
  const nextSession: SideChatSession = {
    history: acknowledged
      ? history
      : [...history, { id: exchangeId ?? randomUUID(), question, answer }],
    sideChatThreadId: sideChatThreadId ?? existing?.sideChatThreadId ?? null,
    attachedId: existing?.attachedId ?? null,
  };
  rememberSession(key, nextSession);
  return nextSession;
}

export function getActionSideChatSession(
  masterId: string | null,
  actionId: ActionId,
): SideChatSession | undefined {
  return sideChatSessions.get(JSON.stringify([masterId, actionId]));
}

export interface ActionSideChatController {
  readonly history: ReadonlyArray<SideChatExchange>;
  readonly sideChatThreadId: ThreadId | null;
  readonly canOpenThreadSideChat: boolean;
  readonly openingSideChat: boolean;
  readonly pendingQuestion: string | null;
  readonly loading: boolean;
  readonly remainingSuggestions: ReadonlyArray<string>;
  readonly submitQuestion: (raw: string) => Promise<boolean>;
  readonly openInThreadSideChat: () => Promise<void>;
  readonly isExchangeAttached: (item: SideChatExchange) => boolean;
  readonly toggleAttach: (item: SideChatExchange) => void;
  readonly clearAttached: () => void;
}

export function useActionSideChat({
  actionId,
  attachedNote,
  onAttachNote,
}: {
  readonly actionId: ActionId | null;
  readonly attachedNote?: string | null | undefined;
  readonly onAttachNote?: ((note: string | null) => void) | undefined;
}): ActionSideChatController {
  const { state, mutate, activeMasterEnvironmentId } = useEcho();
  const navigate = useNavigate();
  const router = useRouter();
  const key = JSON.stringify([activeMasterEnvironmentId, actionId]);
  const activeKey = useRef<string | null>(null);
  const asking = useRef(false);
  useLayoutEffect(() => {
    activeKey.current = key;
    return () => {
      activeKey.current = null;
    };
  }, [key]);
  const originSpaceId = useEffectiveSpaceId();
  const forkSideChat = useAtomCommand(threadEnvironment.forkSideChat, { reportFailure: false });

  const action = actionId ? (state.actions.get(actionId) ?? null) : null;
  const initialSession = actionId ? sideChatSessions.get(key) : undefined;

  const [pendingQuestion, setPendingQuestion] = useState<string | null>(null);
  const [openingSideChat, setOpeningSideChat] = useState(false);
  const [localHistory, setLocalHistory] = useState<ReadonlyArray<SideChatExchange>>(
    () => initialSession?.history ?? [],
  );
  const [localSideChatThreadId, setLocalSideChatThreadId] = useState<ThreadId | null>(
    () => initialSession?.sideChatThreadId ?? null,
  );
  const [attachedId, setAttachedId] = useState<string | null>(
    () => initialSession?.attachedId ?? null,
  );

  const persistedHistory: ReadonlyArray<SideChatExchange> = action?.askHistory ?? [];
  const history: ReadonlyArray<SideChatExchange> =
    persistedHistory.length >= localHistory.length ? persistedHistory : localHistory;
  const sideChatThreadId: ThreadId | null =
    action?.sideChatThreadId ?? localSideChatThreadId ?? null;
  const canOpenThreadSideChat = Boolean(action?.environmentId && action?.threadId);
  const loading = pendingQuestion !== null;

  const persistSession = (next: SideChatSession) => {
    if (!actionId) return;
    rememberSession(key, next);
  };

  const askedSet = new Set<string>(history.map((item) => item.question));
  if (pendingQuestion) {
    askedSet.add(pendingQuestion);
  }
  const remainingSuggestions = ACTION_SUGGESTED_QUESTIONS.filter((chip) => !askedSet.has(chip));

  const submitQuestion = async (raw: string): Promise<boolean> => {
    const trimmed = raw.trim();
    if (!actionId || !trimmed || loading || asking.current || action?.status !== "open")
      return false;
    asking.current = true;
    setPendingQuestion(trimmed);
    try {
      const res = await mutate<{
        readonly answer: string;
        readonly exchangeId?: string;
        readonly sideChatThreadId?: ThreadId | null;
      }>(ECHO_RPC_METHODS.actionsAskFirst, {
        actionId,
        question: trimmed,
      });
      const session = appendActionSideChatExchange(
        key,
        trimmed,
        res.answer,
        res.sideChatThreadId ?? sideChatThreadId,
        res.exchangeId,
        persistedHistory,
      );
      if (activeKey.current !== key) return false;
      setLocalSideChatThreadId(session.sideChatThreadId);
      setLocalHistory(session.history);
      return true;
    } catch (err) {
      toastManager.add({
        title: "Couldn't get an answer",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
      return false;
    } finally {
      asking.current = false;
      setPendingQuestion(null);
    }
  };

  const openInThreadSideChat = async (): Promise<void> => {
    if (!action?.environmentId || !action.threadId || openingSideChat) return;
    const sourceKey = router.state.location.state.__TSR_key;
    const stillHere = () =>
      activeKey.current === key && sourceKey === router.state.location.state.__TSR_key;
    const sourceEnvId: EnvironmentId = action.environmentId;
    const sourceThreadId: ThreadId = action.threadId;
    const sourceRef = scopeThreadRef(sourceEnvId, sourceThreadId);

    if (sideChatThreadId) {
      useRightPanelStore.getState().openThread(sourceRef, sideChatThreadId);
      void navigate({
        to: "/$environmentId/$threadId",
        state: threadRouteState(originSpaceId),
        params: { environmentId: sourceEnvId, threadId: sourceThreadId },
      });
      return;
    }

    setOpeningSideChat(true);
    try {
      const targetThreadId = newThreadId();
      const commandId = CommandId.make(randomUUID());
      const fork = await forkSideChat({
        environmentId: sourceEnvId,
        input: {
          commandId,
          sourceThreadId,
          targetThreadId,
          title: `Action: ${action.ask.slice(0, 48)}`,
        },
      });
      if (fork._tag === "Failure") {
        if (!stillHere()) return;
        toastManager.add({
          title: "Couldn't open thread side chat",
          description: "Opening the originating thread instead.",
          type: "warning",
        });
        void navigate({
          to: "/$environmentId/$threadId",
          state: threadRouteState(originSpaceId),
          params: { environmentId: sourceEnvId, threadId: sourceThreadId },
        });
        return;
      }
      const targetRef = scopeThreadRef(sourceEnvId, targetThreadId);
      await waitForThreadShell(targetRef, 4_000);
      await mutate<Action>(ECHO_RPC_METHODS.actionsAttachSideChat, {
        actionId: action.id,
        sideChatThreadId: targetThreadId,
      });
      if (!stillHere()) return;
      setLocalSideChatThreadId(targetThreadId);
      persistSession({ history, sideChatThreadId: targetThreadId, attachedId });
      useRightPanelStore.getState().openThread(sourceRef, targetThreadId);
      void navigate({
        to: "/$environmentId/$threadId",
        state: threadRouteState(originSpaceId),
        params: { environmentId: sourceEnvId, threadId: sourceThreadId },
      });
    } catch (err) {
      toastManager.add({
        title: "Couldn't link thread side chat",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setOpeningSideChat(false);
    }
  };

  const resolvedAttachedId = resolveAttachedExchangeId(history, attachedId, attachedNote);
  const isExchangeAttached = (item: SideChatExchange): boolean => resolvedAttachedId === item.id;

  const toggleAttach = (item: SideChatExchange) => {
    const currentlyAttached = isExchangeAttached(item);
    if (currentlyAttached) {
      onAttachNote?.(null);
      setAttachedId(null);
      persistSession({ history, sideChatThreadId, attachedId: null });
      toastManager.add({
        title: "Removed from your answer",
        description: "Detached side-chat note from your Action reply.",
      });
      return;
    }

    onAttachNote?.(item.answer);
    setAttachedId(item.id);
    persistSession({ history, sideChatThreadId, attachedId: item.id });
    toastManager.add({
      title: "Added to your answer",
      description: "Attached as context to your Action reply.",
    });
  };

  const clearAttached = () => {
    onAttachNote?.(null);
    setAttachedId(null);
    persistSession({ history, sideChatThreadId, attachedId: null });
  };

  return {
    history,
    sideChatThreadId,
    canOpenThreadSideChat,
    openingSideChat,
    pendingQuestion,
    loading,
    remainingSuggestions,
    submitQuestion,
    openInThreadSideChat,
    isExchangeAttached,
    toggleAttach,
    clearAttached,
  };
}

/**
 * Inline "Before you answer" side-chat thread rendered directly below an Action's content.
 * Questions what the thread knows without committing a resolution, persists every Q&A exchange
 * in SQLite so past Actions preserve full audit context, and links to a real T3 side chat on
 * the originating worker thread when available.
 */
export function AskFirst({
  sideChat,
  highlighted = false,
  canAttach = true,
  readOnly = false,
  scrollMarginBottom,
  sectionRef,
}: {
  readonly sideChat: ActionSideChatController;
  readonly highlighted?: boolean | undefined;
  readonly canAttach?: boolean | undefined;
  readonly readOnly?: boolean | undefined;
  readonly scrollMarginBottom?: number | undefined;
  readonly sectionRef?: Ref<HTMLElement | null> | undefined;
}) {
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollSignal = `${sideChat.history.length}:${sideChat.pendingQuestion ?? ""}`;
  const prevScrollSignalRef = useRef(scrollSignal);

  useEffect(() => {
    if (prevScrollSignalRef.current === scrollSignal) return;
    prevScrollSignalRef.current = scrollSignal;
    const raf = window.requestAnimationFrame(() => {
      bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [scrollSignal]);

  if (readOnly && sideChat.history.length === 0 && !sideChat.sideChatThreadId) {
    return null;
  }

  const scrollMarginStyle = scrollMarginBottom
    ? { scrollMarginBottom: `${scrollMarginBottom}px` }
    : undefined;

  return (
    <section
      ref={sectionRef}
      data-action-side-chat=""
      aria-label={readOnly ? "Questions asked before deciding" : "Before you answer"}
      style={scrollMarginStyle}
      className="mt-8"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <MessageCircleQuestionIcon
              className={cn(
                "size-4 shrink-0 transition-colors",
                highlighted ? "text-primary" : "text-muted-foreground",
              )}
            />
            <span>{readOnly ? "Questions asked before deciding" : "Before you answer"}</span>
          </h2>
          {!readOnly ? (
            <p className="text-xs text-muted-foreground">
              Asking a question keeps this Action open.
            </p>
          ) : null}
        </div>

        {sideChat.canOpenThreadSideChat && (!readOnly || sideChat.sideChatThreadId) ? (
          <Button
            variant="ghost-muted"
            size="xs"
            disabled={sideChat.openingSideChat}
            onClick={() => void sideChat.openInThreadSideChat()}
          >
            {sideChat.openingSideChat ? (
              <Spinner size="xs" />
            ) : (
              <ExternalLinkIcon className="size-3" />
            )}
            <span>
              {sideChat.sideChatThreadId ? "Open in thread side-chat" : "Ask in thread side-chat"}
            </span>
          </Button>
        ) : null}
      </div>

      {sideChat.history.length > 0 || sideChat.pendingQuestion ? (
        <div className="mt-4 space-y-4">
          {sideChat.history.map((item) => {
            const isAttached = sideChat.isExchangeAttached(item);
            return (
              <div key={item.id} className="space-y-3">
                {/* Right-aligned user bubble (native T3 bg-message token) */}
                <div className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl bg-message px-3.5 py-2 text-sm whitespace-pre-wrap text-message-foreground">
                    {item.question}
                  </div>
                </div>

                {/* Left-aligned inline thread reply */}
                <div className="max-w-[680px] rounded-xl border border-border bg-card px-3.5 py-2.5 text-sm">
                  <ChatMarkdown text={item.answer} cwd={undefined} />
                  {canAttach && !readOnly ? (
                    <div className="mt-2 -mb-1 -ml-2 flex flex-wrap items-center gap-1">
                      <Button
                        variant={isAttached ? "secondary" : "ghost-muted"}
                        size="xs"
                        aria-pressed={isAttached}
                        onClick={() => sideChat.toggleAttach(item)}
                      >
                        {isAttached ? (
                          <>
                            <CheckIcon className="size-3.5 text-success" />
                            <span>Added to your answer</span>
                          </>
                        ) : (
                          <>
                            <PaperclipIcon className="size-3.5" />
                            <span>Add to my answer</span>
                          </>
                        )}
                      </Button>
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}

          {sideChat.pendingQuestion ? (
            <div className="space-y-3">
              <div className="flex justify-end">
                <div className="max-w-[85%] rounded-2xl bg-message px-3.5 py-2 text-sm whitespace-pre-wrap text-message-foreground">
                  {sideChat.pendingQuestion}
                </div>
              </div>
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Spinner className="size-3.5 shrink-0" />
                <span>Looking at what the thread knows…</span>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {!readOnly && sideChat.remainingSuggestions.length > 0 && !sideChat.loading ? (
        <div
          className={cn("flex flex-wrap gap-1.5", sideChat.history.length > 0 ? "mt-4" : "mt-3")}
        >
          {sideChat.remainingSuggestions.map((chip) => (
            <Button
              key={chip}
              variant="outline"
              size="xs"
              className="h-auto min-h-7 max-w-full py-1 text-start whitespace-normal"
              onClick={() => void sideChat.submitQuestion(chip)}
            >
              {chip}
            </Button>
          ))}
        </div>
      ) : null}

      <div ref={bottomRef} style={scrollMarginStyle} />
    </section>
  );
}
