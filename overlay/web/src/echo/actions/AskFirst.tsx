import { ECHO_RPC_METHODS, type ActionId } from "@echo/contracts";
import {
  CheckIcon,
  MessageCircleQuestionIcon,
  PaperclipIcon,
  SendIcon,
} from "lucide-react";
import { useState } from "react";
import { useEcho } from "../EchoProvider";
import { EchoMark } from "../components/EchoBrand";
import {
  Button,
  ChatMarkdown,
  Input,
  ScrollArea,
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPopup,
  SheetTitle,
  Spinner,
  cn,
  toastManager,
} from "../t3";

interface SideChatExchange {
  readonly question: string;
  readonly answer: string;
}

const SUGGESTED_QUESTIONS: ReadonlyArray<string> = [
  "Why do you recommend this?",
  "What happens if I snooze or decline?",
  "What files or side effects does this touch?",
];

/**
 * Ask-first slide-over side drawer on an Action (Spec 6.2).
 * Lets the developer question what the thread knows without committing a resolution,
 * and optionally attach any reply back to their answer composer as `sideChatNote`.
 */
export function AskFirst({
  actionId,
  actionAsk,
  open,
  onOpenChange,
  onAttachNote,
}: {
  readonly actionId: ActionId;
  readonly actionAsk?: string | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onAttachNote?: ((note: string) => void) | undefined;
}) {
  const { mutate } = useEcho();
  const [question, setQuestion] = useState("");
  const [pendingQuestion, setPendingQuestion] = useState<string | null>(null);
  const [history, setHistory] = useState<ReadonlyArray<SideChatExchange>>([]);
  const [attachedIndex, setAttachedIndex] = useState<number | null>(null);

  const loading = pendingQuestion !== null;

  const submitQuestion = async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed || loading) return;
    setQuestion("");
    setPendingQuestion(trimmed);
    try {
      const res = await mutate<{ readonly answer: string }>(ECHO_RPC_METHODS.actionsAskFirst, {
        actionId,
        question: trimmed,
      });
      setHistory((prev) => [...prev, { question: trimmed, answer: res.answer }]);
    } catch (err) {
      setQuestion(trimmed);
      toastManager.add({
        title: "Side chat request failed",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setPendingQuestion(null);
    }
  };

  const handleAttach = (answer: string, idx: number) => {
    onAttachNote?.(answer);
    setAttachedIndex(idx);
    toastManager.add({
      title: "Added to your answer",
      description: "Attached as context to your Action reply.",
    });
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetPopup side="right" className="flex w-full max-w-md flex-col p-0">
        <SheetHeader className="shrink-0 border-b border-border px-5 py-4 pr-12">
          <SheetTitle className="flex items-center gap-2 text-base font-semibold">
            <MessageCircleQuestionIcon className="size-4 shrink-0 text-primary" />
            <span>Ask before answering</span>
          </SheetTitle>
          <SheetDescription className="text-xs leading-relaxed">
            Side chat — the worker thread keeps waiting and sees nothing here unless you attach it.
          </SheetDescription>
          {actionAsk ? (
            <div className="mt-1.5 truncate rounded-md border border-border/70 bg-muted/40 px-2.5 py-1 text-xs text-muted-foreground">
              {actionAsk}
            </div>
          ) : null}
        </SheetHeader>

        <ScrollArea className="min-h-0 flex-1">
          <div className="space-y-4 px-5 py-4">
            {history.length === 0 && !loading ? (
              <div className="space-y-3 py-2">
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Ask a clarifying question about the diff, checks, or trade-offs before deciding.
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {SUGGESTED_QUESTIONS.map((chip) => (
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
              </div>
            ) : null}

            {history.map((item, idx) => {
              const isAttached = attachedIndex === idx;
              return (
                <div key={idx} className="space-y-3">
                  {/* Right-aligned user bubble */}
                  <div className="flex justify-end">
                    <div className="max-w-[85%] rounded-2xl bg-secondary px-3.5 py-2 text-sm whitespace-pre-wrap text-secondary-foreground">
                      {item.question}
                    </div>
                  </div>

                  {/* Left-aligned Echo reply */}
                  <div className="space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                      <EchoMark size={13} />
                      <span>Echo</span>
                    </div>
                    <div className="rounded-xl border border-border/80 bg-card/80 px-3.5 py-2.5 text-sm">
                      <ChatMarkdown text={item.answer} cwd={undefined} />
                    </div>
                    {onAttachNote ? (
                      <div className="flex items-center gap-1">
                        <Button
                          variant={isAttached ? "secondary" : "ghost-muted"}
                          size="xs"
                          onClick={() => handleAttach(item.answer, idx)}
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
                  <div className="max-w-[85%] rounded-2xl bg-secondary px-3.5 py-2 text-sm whitespace-pre-wrap text-secondary-foreground">
                    {pendingQuestion}
                  </div>
                </div>
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <EchoMark size={14} working />
                  <Spinner className="size-3.5" />
                  <span>Looking at what the thread knows...</span>
                </div>
              </div>
            ) : null}
          </div>
        </ScrollArea>

        <form
          className="flex shrink-0 items-center gap-2 border-t border-border bg-background/80 px-4 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            void submitQuestion(question);
          }}
        >
          <Input
            size="compact"
            placeholder="Ask a question..."
            value={question}
            disabled={loading}
            onChange={(e) => setQuestion(e.target.value)}
            className="flex-1"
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
