import { ECHO_RPC_METHODS, type ActionId, type ThreadId } from "@echo/contracts";
import {
  CheckIcon,
  MessageCircleQuestionIcon,
  PaperclipIcon,
  SendIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useEcho } from "../EchoProvider";
import { EchoMark } from "../components/EchoBrand";
import {
  Button,
  ChatMarkdown,
  ScrollArea,
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPopup,
  SheetTitle,
  Textarea,
  cn,
  toastManager,
} from "../t3";

interface SideChatExchange {
  readonly id: string;
  readonly question: string;
  readonly answer: string;
}

interface SideChatSession {
  readonly history: ReadonlyArray<SideChatExchange>;
  readonly sideChatThreadId: ThreadId | null;
  readonly attachedId: string | null;
}

// Preserves side-chat conversation & thread reference per Action across back/forward navigation.
const sideChatSessions = new Map<ActionId, SideChatSession>();

const SUGGESTED_QUESTIONS: ReadonlyArray<string> = [
  "Why do you recommend this?",
  "What happens if I snooze or decline?",
  "What files or side effects does this touch?",
];

/**
 * Ask-first slide-over side drawer on an Action.
 * Lets the developer question what the thread knows without committing a resolution,
 * and optionally attach (or detach) any reply back to their answer composer as `sideChatNote`.
 */
export function AskFirst({
  actionId,
  actionAsk,
  open,
  onOpenChange,
  attachedNote,
  onAttachNote,
}: {
  readonly actionId: ActionId;
  readonly actionAsk?: string | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly attachedNote?: string | null | undefined;
  readonly onAttachNote?: ((note: string | null) => void) | undefined;
}) {
  const { mutate } = useEcho();
  const initialSession = sideChatSessions.get(actionId);
  const [question, setQuestion] = useState("");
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
  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const nextExchangeIdRef = useRef(initialSession?.history.length ?? 0);

  const loading = pendingQuestion !== null;

  const persistSession = (next: SideChatSession) => {
    sideChatSessions.set(actionId, next);
  };

  const askedSet = new Set<string>(history.map((item) => item.question));
  if (pendingQuestion) {
    askedSet.add(pendingQuestion);
  }
  const remainingSuggestions = SUGGESTED_QUESTIONS.filter((chip) => !askedSet.has(chip));

  useEffect(() => {
    if (!open || (history.length === 0 && pendingQuestion === null)) return;
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [open, history.length, pendingQuestion]);

  useEffect(() => {
    if (!open) return;
    const raf = window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open]);

  const submitQuestion = async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed || loading) return;
    setQuestion("");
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
    } catch (err) {
      setQuestion(trimmed);
      toastManager.add({
        title: "Couldn't get an answer",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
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

  const handleToggleAttach = (item: SideChatExchange) => {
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

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetPopup side="right" className="z-[60] flex w-full max-w-md flex-col p-0">
        <SheetHeader className="shrink-0 border-b border-border px-5 py-4 pr-12">
          <SheetTitle className="flex items-center gap-2 text-base font-semibold">
            <MessageCircleQuestionIcon className="size-4 shrink-0 text-primary" />
            <span>Ask before answering</span>
          </SheetTitle>
          <SheetDescription className="text-xs leading-relaxed">
            Side chat — the worker thread keeps waiting and sees nothing here unless you attach it.
          </SheetDescription>
          {actionAsk ? (
            <div className="mt-1.5 truncate rounded-md border border-border bg-muted px-2.5 py-1 text-xs text-muted-foreground">
              {actionAsk}
            </div>
          ) : null}
        </SheetHeader>

        <ScrollArea
          scrollFade
          focusRing={false}
          viewportTabIndex={-1}
          className="min-h-0 flex-1"
        >
          <div className="space-y-4 px-5 py-4">
            {history.length === 0 && !loading ? (
              <p className="py-1 text-xs leading-relaxed text-muted-foreground">
                Ask a clarifying question about the diff, checks, or trade-offs before answering.
              </p>
            ) : null}

            {history.map((item) => {
              const isAttached = isExchangeAttached(item);
              return (
                <div key={item.id} className="space-y-3">
                  {/* Right-aligned user bubble (native T3 bg-message token) */}
                  <div className="flex justify-end">
                    <div className="max-w-[85%] rounded-2xl bg-message px-3.5 py-2 text-sm whitespace-pre-wrap text-message-foreground">
                      {item.question}
                    </div>
                  </div>

                  {/* Left-aligned Echo reply */}
                  <div className="space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                      <EchoMark size={13} />
                      <span>Echo</span>
                    </div>
                    <div className="rounded-xl border border-border bg-card px-3.5 py-2.5 text-sm">
                      <ChatMarkdown text={item.answer} cwd={undefined} />
                    </div>
                    {onAttachNote ? (
                      <div className="flex items-center gap-1">
                        <Button
                          variant={isAttached ? "secondary" : "ghost-muted"}
                          size="xs"
                          aria-pressed={isAttached}
                          onClick={() => handleToggleAttach(item)}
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

            {pendingQuestion ? (
              <div className="space-y-3">
                <div className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl bg-message px-3.5 py-2 text-sm whitespace-pre-wrap text-message-foreground">
                    {pendingQuestion}
                  </div>
                </div>
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <EchoMark size={14} working />
                  <span>Looking at what the thread knows...</span>
                </div>
              </div>
            ) : null}

            {remainingSuggestions.length > 0 && !loading ? (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {remainingSuggestions.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => void submitQuestion(chip)}
                    className="cursor-pointer rounded-full border border-border bg-card px-3 py-1.5 text-left text-xs text-foreground transition-colors hover:border-input hover:bg-accent"
                  >
                    {chip}
                  </button>
                ))}
              </div>
            ) : null}

            <div ref={bottomRef} />
          </div>
        </ScrollArea>

        <form
          className="surface-glass flex shrink-0 items-end gap-2 border-t border-border px-4 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            void submitQuestion(question);
          }}
        >
          <Textarea
            ref={textareaRef}
            autoFocus
            size="sm"
            rows={1}
            placeholder="Ask a question..."
            value={question}
            disabled={loading}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void submitQuestion(question);
              }
            }}
            className="min-w-0 flex-1 [&_textarea]:max-h-32 [&_textarea]:[field-sizing:content]"
          />
          <Button
            type="submit"
            size="sm"
            disabled={!question.trim() || loading}
            className={cn("shrink-0")}
          >
            <SendIcon className="size-3.5" />
            <span>Send</span>
          </Button>
        </form>
      </SheetPopup>
    </Sheet>
  );
}
