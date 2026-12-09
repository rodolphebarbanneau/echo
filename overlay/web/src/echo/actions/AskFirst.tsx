import { ECHO_RPC_METHODS, type ActionId, type ThreadId } from "@echo/contracts";
import { CheckIcon, MessageCircleQuestionIcon, PaperclipIcon } from "lucide-react";
import { useEffect, useRef, useState, type Ref } from "react";
import { useEcho } from "../EchoProvider";
import { Button, ChatMarkdown, Spinner, cn, toastManager } from "../t3";

export interface SideChatExchange {
  readonly id: string;
  readonly question: string;
  readonly answer: string;
}

export interface SideChatSession {
  readonly history: ReadonlyArray<SideChatExchange>;
  readonly sideChatThreadId: ThreadId | null;
  readonly attachedId: string | null;
}

// Preserves side-chat conversation & thread reference per Action across back/forward navigation
// and between Overview (Orbit) and Dashboard Action views.
const sideChatSessions = new Map<ActionId, SideChatSession>();

export const ACTION_SUGGESTED_QUESTIONS: ReadonlyArray<string> = [
  "Why do you recommend this?",
  "What happens if I snooze or decline?",
  "What files or side effects does this touch?",
];

export function appendActionSideChatExchange(
  actionId: ActionId,
  question: string,
  answer: string,
  sideChatThreadId?: ThreadId | null | undefined,
): SideChatSession {
  const existing = sideChatSessions.get(actionId);
  const nextIndex = (existing?.history.length ?? 0) + 1;
  const nextSession: SideChatSession = {
    history: [
      ...(existing?.history ?? []),
      { id: `side-chat-${actionId}-${nextIndex}`, question, answer },
    ],
    sideChatThreadId: sideChatThreadId ?? existing?.sideChatThreadId ?? null,
    attachedId: existing?.attachedId ?? null,
  };
  sideChatSessions.set(actionId, nextSession);
  return nextSession;
}

export function getActionSideChatSession(actionId: ActionId): SideChatSession | undefined {
  return sideChatSessions.get(actionId);
}

export interface ActionSideChatController {
  readonly history: ReadonlyArray<SideChatExchange>;
  readonly pendingQuestion: string | null;
  readonly loading: boolean;
  readonly remainingSuggestions: ReadonlyArray<string>;
  readonly submitQuestion: (raw: string) => Promise<boolean>;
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
  const { mutate } = useEcho();
  const initialSession = actionId ? sideChatSessions.get(actionId) : undefined;
  const [pendingQuestion, setPendingQuestion] = useState<string | null>(null);
  const [history, setHistory] = useState<ReadonlyArray<SideChatExchange>>(
    () => initialSession?.history ?? [],
  );
  const [sideChatThreadId, setSideChatThreadId] = useState<ThreadId | null>(
    () => initialSession?.sideChatThreadId ?? null,
  );
  const [attachedId, setAttachedId] = useState<string | null>(
    () => initialSession?.attachedId ?? null,
  );
  const nextExchangeIdRef = useRef(initialSession?.history.length ?? 0);

  const loading = pendingQuestion !== null;

  const persistSession = (next: SideChatSession) => {
    if (!actionId) return;
    sideChatSessions.set(actionId, next);
  };

  const askedSet = new Set<string>(history.map((item) => item.question));
  if (pendingQuestion) {
    askedSet.add(pendingQuestion);
  }
  const remainingSuggestions = ACTION_SUGGESTED_QUESTIONS.filter((chip) => !askedSet.has(chip));

  const submitQuestion = async (raw: string): Promise<boolean> => {
    const trimmed = raw.trim();
    if (!actionId || !trimmed || loading) return false;
    setPendingQuestion(trimmed);
    try {
      const res = await mutate<{
        readonly answer: string;
        readonly sideChatThreadId?: ThreadId | null;
      }>(ECHO_RPC_METHODS.actionsAskFirst, {
        actionId,
        question: trimmed,
      });
      nextExchangeIdRef.current += 1;
      const exchangeId = `side-chat-${actionId}-${nextExchangeIdRef.current}`;
      const nextThreadId = res.sideChatThreadId ?? sideChatThreadId;
      setSideChatThreadId(nextThreadId);
      setHistory((prev) => {
        const nextHistory = [...prev, { id: exchangeId, question: trimmed, answer: res.answer }];
        persistSession({
          history: nextHistory,
          sideChatThreadId: nextThreadId,
          attachedId,
        });
        return nextHistory;
      });
      return true;
    } catch (err) {
      toastManager.add({
        title: "Couldn't get an answer",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
      return false;
    } finally {
      setPendingQuestion(null);
    }
  };

  const isExchangeAttached = (item: SideChatExchange): boolean => {
    if (attachedNote !== undefined) {
      if (attachedNote === null) return false;
      return attachedId === item.id ? attachedNote === item.answer : attachedNote === item.answer;
    }
    return attachedId === item.id;
  };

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
    pendingQuestion,
    loading,
    remainingSuggestions,
    submitQuestion,
    isExchangeAttached,
    toggleAttach,
    clearAttached,
  };
}

/**
 * Inline "Before you answer" side-chat thread rendered directly below an Action's content.
 * Questions what the thread knows without committing a resolution or overlapping the Orchestrator
 * panel, and lets the user attach (or detach) any reply back into their Action answer composer.
 */
export function AskFirst({
  sideChat,
  highlighted = false,
  canAttach = true,
  scrollMarginBottom,
  sectionRef,
}: {
  readonly sideChat: ActionSideChatController;
  readonly highlighted?: boolean | undefined;
  readonly canAttach?: boolean | undefined;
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

  const scrollMarginStyle = scrollMarginBottom
    ? { scrollMarginBottom: `${scrollMarginBottom}px` }
    : undefined;

  return (
    <section
      ref={sectionRef}
      data-action-side-chat=""
      aria-label="Before you answer"
      style={scrollMarginStyle}
      className="mt-9 border-t border-border pt-6"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <MessageCircleQuestionIcon
            className={cn(
              "size-4 shrink-0 transition-colors",
              highlighted ? "text-primary" : "text-muted-foreground",
            )}
          />
          <span>Before you answer</span>
        </h2>
        <p className="text-xs text-muted-foreground">
          Side chat. The thread keeps waiting unless you attach a reply.
        </p>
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
                  {canAttach ? (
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

      {sideChat.remainingSuggestions.length > 0 && !sideChat.loading ? (
        <div
          className={cn(
            "flex flex-wrap gap-1.5",
            sideChat.history.length > 0 ? "mt-4" : "mt-3",
          )}
        >
          {sideChat.remainingSuggestions.map((chip) => (
            <Button
              key={chip}
              variant="outline"
              size="xs-pill"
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
