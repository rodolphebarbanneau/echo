import {
  isOperationApproval,
  type Action,
  type ActionResolution,
  type ActionStep,
} from "@echo/contracts";
import {
  ArrowLeftIcon,
  ArrowUpIcon,
  MessageCircleQuestionIcon,
  PaperclipIcon,
  ReplyIcon,
  XIcon,
} from "lucide-react";
import { useRef, type SetStateAction } from "react";
import { create } from "zustand";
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
  useMediaQuery,
  type TextFieldSpeech,
} from "../t3";
import type { ActionSideChatController } from "./AskFirst";
import { initialStepDrafts, stepAnswers, type StepDrafts } from "./actionSteps";
import type { useStepWizard } from "./useStepWizard";
import { isOrdinaryReviewDecision } from "./reportItems";
import { WrittenReplyPreview } from "./ReportDecisionReceipt";
import { useActionDecisionLocale } from "./useActionDecisionLocale";

interface Draft {
  readonly question: string;
  readonly answer: string;
  readonly answerRevision?: number;
  readonly edits: StepDrafts;
  readonly stepIndex: number;
  readonly stepRevision?: number;
}

const emptyDraft: Draft = { question: "", answer: "", edits: {}, stepIndex: 0 };
// In-memory only. Share edits between layouts, including acknowledgements
// that arrive after the submitting view unmounts.
const useDraftCache = create<ReadonlyMap<string, Draft>>(() => new Map());

function updateDraft(key: string, change: (current: Draft) => Draft) {
  useDraftCache.setState((cache) => {
    const current = cache.get(key) ?? emptyDraft;
    const next = change(current);
    if (current === next) return cache;
    const drafts = new Map(cache);
    drafts.delete(key);
    if (next.question || next.answer || next.stepIndex || Object.keys(next.edits).length) {
      drafts.set(key, next);
    }
    if (drafts.size > 100) drafts.delete(drafts.keys().next().value!);
    return drafts;
  }, true);
}

function stepKey(step: ActionStep, revision: number) {
  return JSON.stringify([step.id, step.kind, step.question, revision]);
}

export function useActionDrafts(action: Action | null) {
  const { activeHostEnvironmentId } = useEcho();
  return useHostActionDrafts(activeHostEnvironmentId, action);
}

export function useHostActionDrafts(host: string | null, action: Action | null) {
  // Echo adds an effect digest when it answers a native question. Recover the
  // old draft only in the settled view. Live proposals always use their own key.
  const handled =
    action?.status === "resolved" &&
    action.resolvedBy === "echo" &&
    (action.source === "t3_request" || action.source === "t3_workflow");
  const key = JSON.stringify([
    host,
    action?.id,
    action?.createdAt,
    handled ? null : action?.payloadDigest,
  ]);
  const {
    question,
    answer: written,
    answerRevision = 0,
    edits,
    stepIndex,
    stepRevision = 0,
  } = useDraftCache((cache) => cache.get(key) ?? emptyDraft);
  // Keep the person's writing recoverable, but require a deliberate choice
  // before sending it against the revised question.
  const revision = action?.reviewRevision ?? 0;
  const answer = answerRevision === revision ? written : "";
  const fields = action?.steps ?? [];
  // Derive defaults from the latest projection. A deliberate edit (including
  // clearing the field) wins over later suggestions for the same question.
  const stepDrafts = initialStepDrafts(fields);
  for (const step of fields) {
    const edit = edits[stepKey(step, revision)];
    if (edit) stepDrafts[step.id] = edit;
  }
  const setStepDrafts = (update: SetStateAction<StepDrafts>) => {
    const next = typeof update === "function" ? update(stepDrafts) : update;
    const changes: StepDrafts = {};
    for (const step of fields) {
      if (step.kind === "secret" || step.kind === "native" || !Object.hasOwn(next, step.id))
        continue;
      const id = stepKey(step, revision);
      if (edits[id] || next[step.id] !== stepDrafts[step.id]) changes[id] = next[step.id]!;
    }
    updateDraft(key, (current) => ({ ...current, edits: changes }));
  };
  const setStepIndex = (index: number) => {
    updateDraft(key, (current) =>
      current.stepIndex === index && current.stepRevision === revision
        ? current
        : { ...current, stepIndex: index, stepRevision: revision },
    );
  };
  const clearAnswer = (sent: ActionResolution) => {
    // Choosing an option sends neither the text in the composer nor form edits.
    if (sent.note === undefined && sent.answers === undefined) return;
    updateDraft(key, (current) => ({
      ...current,
      ...(sent.note !== undefined &&
      current.answer === answer &&
      (current.answerRevision ?? 0) === revision
        ? { answer: "" }
        : {}),
      ...(sent.answers !== undefined && current.edits === edits
        ? { edits: emptyDraft.edits, stepIndex: 0 }
        : {}),
    }));
  };
  const inputRef = useRef<HTMLTextAreaElement>(null);
  return {
    question,
    setQuestion: (value: string) =>
      updateDraft(key, (current) => ({ ...current, question: value })),
    clearSentQuestion: (sent: string) =>
      updateDraft(key, (current) =>
        current.question.trim() === sent ? { ...current, question: "" } : current,
      ),
    answer,
    previousAnswer: answerRevision === revision ? "" : written,
    setAnswer: (value: string) =>
      updateDraft(key, (current) => ({ ...current, answer: value, answerRevision: revision })),
    steps: stepAnswers(fields, stepDrafts),
    stepDrafts,
    setStepDrafts,
    stepIndex: stepRevision === revision ? stepIndex : 0,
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
  attachedNote = sideChat.attachedAnswer,
  busy,
  disabled: blocked,
  onAnswer,
  orbit = false,
}: {
  readonly action: Action;
  readonly drafts: ReturnType<typeof useActionDrafts>;
  readonly editor: ReturnType<typeof useStepWizard>["editor"];
  readonly asking: boolean;
  readonly onToggle: (() => void) | undefined;
  readonly sideChat: ActionSideChatController;
  readonly attachedNote?: string | null;
  readonly busy: boolean;
  readonly disabled: boolean;
  readonly onAnswer: (text: string) => Promise<void>;
  readonly orbit?: boolean;
}) {
  const { activeHostEnvironmentId } = useEcho();
  const french = useActionDecisionLocale(action).locale === "fr";
  const rows = useMediaQuery("(max-width: 40rem), (max-height: 34rem)") ? 1 : 2;
  const environmentId = activeHostEnvironmentId ?? action.environmentId;
  const step = asking ? null : editor;
  // Keep the draft recoverable while showing the sent question only once, in the thread.
  const draft = asking
    ? sideChat.pendingQuestion === drafts.question.trim()
      ? ""
      : drafts.question
    : (step?.text ?? drafts.answer);
  const edit = asking ? drafts.setQuestion : (step?.edit ?? drafts.setAnswer);
  const disabled =
    busy || blocked || !!step?.waitingForFacts || (asking && (sideChat.loading || sideChat.paused));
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
  const attachment = attachedNote && (
    <div className="mx-3 mt-2.5 flex items-center gap-2 rounded-lg border border-border bg-muted px-2.5 py-1 text-xs">
      <PaperclipIcon className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">{attachedNote}</span>
      <Button
        variant="ghost-muted"
        size="icon-micro"
        aria-label="Remove attached side-chat note"
        disabled={busy || blocked}
        onClick={sideChat.clearAttached}
      >
        <XIcon className="size-3" />
      </Button>
    </div>
  );
  // An operation always requires an explicit choice. A side-chat note can accompany it.
  if (!asking && isOperationApproval(action)) {
    return (
      <>
        {attachment}
        <div className="flex items-center justify-between gap-2 p-2">
          {onToggle && (
            <ActionModeToggle asking={false} onToggle={onToggle} disabled={busy || blocked} />
          )}
          <span className="px-2 text-xs text-muted-foreground">
            {french ? "Choisissez une option pour répondre." : "Choose an option to respond."}
          </span>
        </div>
      </>
    );
  }
  const render = (speech?: TextFieldSpeech) => (
    <div
      className={composerMainSurfaceClassName()}
      data-action-reply=""
      data-chat-composer-main-surface="true"
    >
      {!asking && !step && drafts.previousAnswer && (
        <div className="mx-3 mt-2.5 space-y-1 rounded-lg border border-border p-2 text-xs">
          <p role="status">
            {french
              ? "La question a changé. Vérifiez votre brouillon avant de le réutiliser."
              : "The review changed. Check your earlier draft before reusing it."}
          </p>
          <p className="max-h-24 overflow-auto whitespace-pre-wrap text-muted-foreground wrap-anywhere">
            {drafts.previousAnswer}
          </p>
          <Button
            size="xs"
            disabled={busy || blocked}
            onClick={() => drafts.setAnswer(drafts.previousAnswer)}
          >
            {french ? "Reprendre le brouillon" : "Restore draft"}
          </Button>
        </div>
      )}
      {attachment}
      <div className="relative px-4 pt-3.5 pb-2 sm:pt-4">
        <TextFieldDictationCover speech={speech} inset="flush">
          <Textarea
            ref={drafts.inputRef}
            unstyled
            rows={rows}
            style={{ minHeight: `round(up, ${rows}lh, 1px)` }}
            aria-label={asking ? "Question about this Action" : "Answer in your own words"}
            aria-describedby={step?.questionId}
            placeholder={
              asking
                ? sideChat.paused
                  ? "Resume automation to ask a question."
                  : sideChat.loading
                    ? ""
                    : "Ask about it first…"
                : step?.waitingForFacts
                  ? "Worker details are needed to answer."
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
      {!asking && draft.trim() && isOrdinaryReviewDecision(action) && (
        <WrittenReplyPreview action={action} />
      )}
      <div className="flex min-w-0 flex-nowrap items-center gap-2 overflow-visible px-2 pb-2">
        {onToggle && (
          <ActionModeToggle
            asking={asking}
            onToggle={onToggle}
            disabled={busy || blocked || Boolean(speech?.blocksSubmission)}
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
                disabled={busy || blocked || Boolean(speech?.blocksSubmission)}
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
