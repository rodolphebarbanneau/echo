import type { Action } from "@echo/contracts";
import {
  ArrowLeftIcon,
  ArrowUpIcon,
  MessageCircleQuestionIcon,
  PaperclipIcon,
  ReplyIcon,
  XIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { useEcho } from "../EchoProvider";
import { shouldIgnoreEchoKey } from "../echoKeys";
import { useHoldToTalk } from "../orchestrator/useHoldToTalk";
import {
  Button,
  ComposerControl,
  Kbd,
  SharedTooltipTrigger,
  SpeechTextField,
  Spinner,
  TextFieldDictationCover,
  TextFieldSpeechControls,
  Textarea,
  composerMainSurfaceClassName,
  type TextFieldSpeech,
} from "../t3";
import type { ActionSideChatController } from "./AskFirst";
import { initialStepDrafts, stepAnswers, type StepDrafts } from "./actionSteps";
import type { useStepWizard } from "./useStepWizard";

interface Draft {
  readonly question: string;
  readonly answer: string;
  readonly stepDrafts: StepDrafts;
  readonly stepIndex: number;
}

// In-memory only. A worker's private input is never echoed into a draft.
const drafts = new Map<string, Draft>();

export function useActionDrafts(action: Action | null) {
  const { activeHostEnvironmentId } = useEcho();
  const key = JSON.stringify([activeHostEnvironmentId, action?.id, action?.payloadDigest]);
  const [question, setQuestion] = useState(() => drafts.get(key)?.question ?? "");
  const [answer, setAnswer] = useState(() => drafts.get(key)?.answer ?? "");
  const [stepIndex, setStepIndex] = useState(() => drafts.get(key)?.stepIndex ?? 0);
  const [stepDrafts, setStepDrafts] = useState<StepDrafts>(
    () => drafts.get(key)?.stepDrafts ?? initialStepDrafts(action?.steps ?? []),
  );
  const steps = stepAnswers(action?.steps ?? [], stepDrafts);
  const actionId = action?.id;
  useLayoutEffect(() => {
    drafts.delete(key);
    if (actionId && (question || answer || stepIndex || Object.keys(stepDrafts).length)) {
      drafts.set(key, { question, answer, stepDrafts, stepIndex });
    }
    if (drafts.size > 100) drafts.delete(drafts.keys().next().value!);
  }, [key, actionId, question, answer, stepDrafts, stepIndex]);
  const clearAnswer = () => {
    drafts.delete(key);
    setAnswer("");
    setStepDrafts({});
    setStepIndex(0);
  };
  const inputRef = useRef<HTMLTextAreaElement>(null);
  return {
    question,
    setQuestion,
    clearSentQuestion: (sent: string) =>
      setQuestion((current) => (current.trim() === sent ? "" : current)),
    answer,
    setAnswer,
    steps,
    stepDrafts,
    setStepDrafts,
    stepIndex,
    setStepIndex,
    clearAnswer,
    inputRef,
  };
}

export function ActionModeToggle({
  asking,
  onToggle,
  disabled,
}: {
  readonly asking: boolean;
  readonly onToggle: () => void;
  readonly disabled?: boolean;
}) {
  const Icon = asking ? ReplyIcon : MessageCircleQuestionIcon;
  return (
    <SharedTooltipTrigger
      side="top"
      label={asking ? "Return to your answer" : "Ask a question without resolving this Action"}
      render={
        <ComposerControl
          disabled={disabled}
          data-action-composer-mode={asking ? "ask" : "answer"}
          onClick={onToggle}
        />
      }
    >
      <Icon aria-hidden="true" className="size-4" />
      <span>{asking ? "Back to answer" : "Ask first"}</span>
      <Kbd className="max-sm:hidden">{asking ? "Esc" : "A"}</Kbd>
    </SharedTooltipTrigger>
  );
}

function OrbitDictation({ speech }: { readonly speech: TextFieldSpeech }) {
  useHoldToTalk(speech.ownerKey, (hold) => {
    if (speech.available && !speech.busyElsewhere && speech.state.phase === "idle") {
      hold.start(speech);
    }
  });
  return null;
}

export function ActionReply({
  action,
  drafts,
  editor,
  asking,
  onToggle,
  sideChat,
  attachedNote,
  busy,
  onAnswer,
  orbit = false,
}: {
  readonly action: Action;
  readonly drafts: ReturnType<typeof useActionDrafts>;
  readonly editor: ReturnType<typeof useStepWizard>["editor"];
  readonly asking: boolean;
  readonly onToggle: (() => void) | undefined;
  readonly sideChat: ActionSideChatController;
  readonly attachedNote: string | null;
  readonly busy: boolean;
  readonly onAnswer: (text: string) => Promise<void>;
  readonly orbit?: boolean;
}) {
  const { activeHostEnvironmentId } = useEcho();
  const environmentId = activeHostEnvironmentId ?? action.environmentId;
  const step = asking ? null : editor;
  // Keep the draft recoverable while showing the sent question only once, in the thread.
  const draft = asking
    ? sideChat.pendingQuestion === drafts.question.trim()
      ? ""
      : drafts.question
    : (step?.text ?? drafts.answer);
  const edit = asking ? drafts.setQuestion : (step?.edit ?? drafts.setAnswer);
  const disabled = busy || (asking && (sideChat.loading || sideChat.paused));
  const submit = async () => {
    if (disabled) return;
    if (step) return step.advance();
    const text = draft.trim();
    if (!text) return;
    if (asking) {
      await sideChat.submitQuestion(text);
    } else if (action.steps.length === 0) {
      await onAnswer(text);
    }
  };
  const render = (speech?: TextFieldSpeech) => (
    <div
      className={composerMainSurfaceClassName()}
      data-action-reply=""
      data-chat-composer-main-surface="true"
    >
      {attachedNote && (
        <div className="mx-3 mt-2.5 flex items-center gap-2 rounded-lg border border-border bg-muted px-2.5 py-1 text-xs">
          <PaperclipIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">{attachedNote}</span>
          <Button
            variant="ghost-muted"
            size="icon-micro"
            aria-label="Remove attached side-chat note"
            onClick={sideChat.clearAttached}
          >
            <XIcon className="size-3" />
          </Button>
        </div>
      )}
      <div className="relative px-4 pt-3.5 pb-2 sm:pt-4">
        <TextFieldDictationCover speech={speech} inset="flush">
          <Textarea
            ref={drafts.inputRef}
            unstyled
            rows={2}
            style={{ minHeight: "round(up, 2lh, 1px)" }}
            aria-label={asking ? "Question about this Action" : "Answer in your own words"}
            aria-describedby={step?.questionId}
            placeholder={
              asking
                ? sideChat.paused
                  ? "Resume automation to ask a question."
                  : sideChat.loading
                    ? ""
                    : "Ask about it first…"
                : (step?.placeholder ?? "Answer in your own words…")
            }
            value={draft}
            disabled={disabled}
            readOnly={speech?.freezesEditor}
            onFocus={step?.onFocus}
            onChange={(event) => edit(event.target.value)}
            onKeyDown={(event) => {
              if (shouldIgnoreEchoKey(event.nativeEvent)) return;
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                if (speech && speech.state.phase !== "idle") speech.cancel();
                else if (asking) onToggle?.();
                else event.currentTarget.blur();
              } else if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
                event.preventDefault();
                if (!speech?.blocksSubmission) void submit();
              }
            }}
            className="flex w-full min-w-0 font-(family-name:--font-composer,var(--font-sans)) text-(length:--font-size-prompt,var(--text-sm)) text-foreground max-sm:pointer-coarse:text-(length:--font-size-prompt-touch) [&_textarea]:block [&_textarea]:max-h-[min(13rem,25dvh)] [&_textarea]:resize-none [&_textarea]:p-0 [&_textarea]:leading-relaxed [&_textarea]:placeholder:text-placeholder"
          />
        </TextFieldDictationCover>
      </div>
      <div className="flex min-w-0 flex-nowrap items-center gap-2 overflow-visible px-2 pb-2">
        {onToggle && (
          <ActionModeToggle
            asking={asking}
            onToggle={onToggle}
            disabled={busy || Boolean(speech?.blocksSubmission)}
          />
        )}
        <span className="flex-1" />
        {speech && orbit && !disabled && <OrbitDictation speech={speech} />}
        {speech && <TextFieldSpeechControls speech={speech} disabled={disabled} />}
        {step ? (
          <>
            {step.back && (
              <Button
                size="icon-sm"
                variant="ghost-muted"
                aria-label="Previous question"
                disabled={disabled || Boolean(speech?.blocksSubmission)}
                onClick={step.back}
              >
                <ArrowLeftIcon className="size-4" />
              </Button>
            )}
            <Button
              size="sm"
              className="rounded-full"
              disabled={disabled || !step.canContinue || Boolean(speech?.blocksSubmission)}
              onClick={() => void submit()}
            >
              {step.allStepsComplete ? "Submit" : "Next"}
            </Button>
          </>
        ) : (
          <button
            type="button"
            aria-label={asking ? "Ask question" : "Send reply"}
            disabled={disabled || !draft.trim() || speech?.blocksSubmission}
            onClick={() => void submit()}
            className="flex size-8 shrink-0 items-center justify-center rounded-full bg-message-action text-message-action-foreground shadow-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring enabled:cursor-pointer hover:bg-message-action-hover disabled:pointer-events-none disabled:bg-foreground/12 disabled:text-muted-foreground disabled:shadow-none"
          >
            {busy ? <Spinner size="sm" /> : <ArrowUpIcon className="size-4" aria-hidden="true" />}
          </button>
        )}
      </div>
    </div>
  );
  if (!environmentId) return render();
  const ownerKey = JSON.stringify([
    "action",
    environmentId,
    action.id,
    asking ? "ask" : "answer",
    step?.id,
  ]);
  return (
    <SpeechTextField
      key={ownerKey}
      environmentId={environmentId}
      ownerKey={ownerKey}
      label={action.ask}
      text={draft}
      textareaRef={drafts.inputRef}
      onTextChange={edit}
      disabled={disabled}
    >
      {render}
    </SpeechTextField>
  );
}
