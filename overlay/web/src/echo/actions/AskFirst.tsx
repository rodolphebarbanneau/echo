import { resolveEchoRouteTarget } from "../routes/echoRoutes";
import { orchestratorThreadDestination } from "../routes/orchestratorThread";
import { useOrchestratorPanelStore } from "../stores/orchestratorPanelStore";
import {
  DEFAULT_ACTION_LOCALE,
  ECHO_RPC_METHODS,
  type Action,
  type ActionId,
  type ActionLocale,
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
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type Ref } from "react";
import {
  useSideChatSessions,
  rememberSession,
  attachmentTarget,
  type SideChatSession,
  type SideChatExchange,
} from "./actionDiscussionState";
import { useEcho, type EchoContextValue } from "../EchoProvider";
import {
  actionQuestions,
  canAskAboutAction,
  canUseActionSideChat,
  resolveAttachedExchangeId,
} from "./ActionView.logic";
import { actionQuestionsCopy } from "./actionLocale";
import { useActionDecisionLocale } from "./useActionDecisionLocale";
import { waitForClarification } from "./clarification";
import { Button, ChatMarkdown, Spinner, cn, randomUUID, toastManager } from "../t3";

export type { SideChatExchange } from "./actionDiscussionState";

// A local attachment never appears in SQLite. Retain its place, replace RPC
// replies by their saved exchanges, then append newly observed questions.
function mergeHistory(
  persisted: readonly SideChatExchange[],
  local: readonly SideChatExchange[],
): readonly SideChatExchange[] {
  if (!local.length) return persisted;
  if (!persisted.length) return local;
  const saved = new Map(persisted.map((item) => [item.id, item]));
  const remaining = new Map(saved);
  for (const item of local) remaining.delete(item.id);
  const history = local.map((item) => {
    if (!item.temporaryId) return saved.get(item.id) ?? item;
    // Older hosts return the reply without its ID. Match each new exchange once.
    const match = persisted.find(
      (row) =>
        remaining.has(row.id) && row.question === item.question && row.answer === item.answer,
    );
    if (match) remaining.delete(match.id);
    return match ?? item;
  });
  return [...history, ...remaining.values()];
}

export function explainActionQuestion(
  action: Action,
  locale: ActionLocale = DEFAULT_ACTION_LOCALE,
): string {
  const copy = actionQuestionsCopy(locale);
  return action.kind === "input" ? copy.explainInput : copy.explainDecision;
}

function appendActionSideChatExchange(
  key: string,
  question: string,
  answer: string,
  sideChatThreadId?: ThreadId | null | undefined,
  exchangeId?: string,
  persistedHistory: ReadonlyArray<SideChatExchange> = [],
): SideChatSession {
  const existing = useSideChatSessions.getState().get(key);
  const history = mergeHistory(persistedHistory, existing?.history ?? []);
  const acknowledged = exchangeId && history.some((item) => item.id === exchangeId);
  const nextSession: SideChatSession = {
    history: acknowledged
      ? history
      : [
          ...history,
          { id: exchangeId ?? randomUUID(), question, answer, temporaryId: !exchangeId },
        ],
    sideChatThreadId: sideChatThreadId ?? existing?.sideChatThreadId ?? null,
    attachedId: attachedExchange(history, existing),
    attachedTo: existing?.attachedTo ?? null,
  };
  rememberSession(key, nextSession);
  return nextSession;
}

/** Stage the selected text locally. Only the user's Action submission sends it. */
export function attachClarification(masterId: string, action: Action, answer: string) {
  if (!canAskAboutAction(action)) return;
  const key = JSON.stringify([masterId, action.id]);
  const id = randomUUID();
  const session = appendActionSideChatExchange(
    key,
    "From your side chat",
    answer,
    action.sideChatThreadId,
    id,
    action.askHistory,
  );
  rememberSession(key, { ...session, attachedId: id, attachedTo: attachmentTarget(action) });
}

function attachedExchange(
  history: readonly SideChatExchange[],
  session: SideChatSession | undefined,
  note?: string | null,
) {
  const cached = session?.history.find((item) => item.id === session.attachedId);
  return resolveAttachedExchangeId(
    history,
    session?.attachedId ?? null,
    note === undefined && cached?.temporaryId ? cached.answer : note,
  );
}

export interface ActionSideChatController {
  readonly paused: boolean;
  readonly history: ReadonlyArray<SideChatExchange>;
  readonly sideChatThreadId: ThreadId | null;
  readonly attachedAnswer: string | null;
  readonly canOpenThreadSideChat: boolean;
  readonly openingSideChat: boolean;
  readonly pendingQuestion: string | null;
  readonly issue: { readonly question: string; readonly message: string } | null;
  readonly stopWaiting: () => void;
  readonly loading: boolean;
  readonly remainingSuggestions: ReadonlyArray<string>;
  readonly submitQuestion: (raw: string) => Promise<boolean>;
  readonly openInThreadSideChat: () => Promise<void>;
  readonly isExchangeAttached: (item: SideChatExchange) => boolean;
  readonly toggleAttach: (item: SideChatExchange) => void;
  readonly clearAttached: () => void;
}

interface SideChatInput {
  readonly actionId: ActionId | null;
  readonly attachedNote?: string | null | undefined;
  readonly onAttachNote?: ((note: string | null) => void) | undefined;
  readonly onAnswered?: (question: string) => void;
}

export function useActionSideChat(input: SideChatInput): ActionSideChatController {
  const { state, mutate, activeHostEnvironmentId } = useEcho();
  const action = input.actionId ? (state.actions.get(input.actionId) ?? null) : null;
  return useActionDiscussion({
    ...input,
    paused: Boolean(state.automationPause),
    action,
    mutate,
    activeHostEnvironmentId,
  });
}

export function useActionDiscussion({
  paused = false,
  actionId,
  action,
  attachedNote,
  onAttachNote,
  onAnswered,
  mutate,
  activeHostEnvironmentId,
}: SideChatInput &
  Pick<EchoContextValue, "mutate" | "activeHostEnvironmentId"> & {
    readonly action: Action | null;
    readonly paused?: boolean;
  }): ActionSideChatController {
  const navigate = useNavigate();
  const router = useRouter();
  const key = JSON.stringify([activeHostEnvironmentId, actionId]);
  const eligible = action !== null && canUseActionSideChat(action);
  const requestKey = JSON.stringify([
    key,
    action?.createdAt,
    action?.payloadDigest,
    action?.reviewRevision,
    action?.status,
    eligible,
  ]);
  const sessionRef = useRef<{ key: string | null; asking: AbortController | null }>({
    key: null,
    asking: null,
  });
  useLayoutEffect(() => {
    const active = sessionRef.current;
    active.key = requestKey;
    return () => {
      active.key = null;
      active.asking?.abort();
      active.asking = null;
    };
  }, [requestKey, sessionRef]);

  const session = useSideChatSessions((sessions) => sessions.get(key));

  const [request, setRequest] = useState<{
    readonly key: string;
    readonly question: string;
    readonly previousIds: ReadonlySet<string>;
    readonly message: string | null;
  } | null>(null);
  const [openingSideChat, setOpeningSideChat] = useState(false);
  const target =
    action && eligible && (action.status === "open" || action.status === "snoozed")
      ? attachmentTarget(action)
      : null;
  // A settled request or a different proposal must never inherit an attachment
  // on reopen. A snoozed request keeps its note until it becomes actionable.
  useLayoutEffect(() => {
    if (!session?.attachedId || session.attachedTo === target) return;
    if (useSideChatSessions.getState().get(key) === session) {
      rememberSession(key, { ...session, attachedId: null, attachedTo: null });
    }
  }, [key, session, target]);
  const persistedHistory: ReadonlyArray<SideChatExchange> = action?.askHistory ?? [];
  const history = mergeHistory(persistedHistory, session?.history ?? []);
  const sideChatThreadId: ThreadId | null =
    action?.sideChatThreadId ?? session?.sideChatThreadId ?? null;
  const canOpenThreadSideChat = eligible && Boolean(activeHostEnvironmentId);
  // The sync event can arrive before the RPC reply. A previous identical question
  // is not evidence that this attempt has been answered.
  const outstanding =
    request?.key === requestKey &&
    !persistedHistory.some(
      (exchange) => exchange.question === request.question && !request.previousIds.has(exchange.id),
    )
      ? request
      : null;
  // A committed exchange takes precedence over a delayed (or lost) RPC
  // response. Release the transport wait and clear only the matching draft.
  const acknowledge = useEffectEvent((question: string) => onAnswered?.(question));
  useLayoutEffect(() => {
    if (!request || outstanding || request.key !== requestKey) return;
    const controller = sessionRef.current.asking;
    sessionRef.current.asking = null;
    controller?.abort();
    acknowledge(request.question);
  }, [request, outstanding, requestKey, sessionRef]);
  const pendingQuestion = outstanding?.message === null ? outstanding.question : null;
  const issue = outstanding?.message
    ? { question: outstanding.question, message: outstanding.message }
    : null;
  const loading = pendingQuestion !== null;

  const persistSession = (next: SideChatSession) => {
    if (!actionId) return;
    rememberSession(key, next);
  };

  const { locale: decisionLocale } = useActionDecisionLocale(action);
  const askedSet = new Set<string>(history.map((item) => item.question));
  if (pendingQuestion) {
    askedSet.add(pendingQuestion);
  }
  const remainingSuggestions = actionQuestions(action, decisionLocale).filter(
    (chip) => !askedSet.has(chip),
  );

  const submitQuestion = async (raw: string): Promise<boolean> => {
    const trimmed = raw.trim();
    const active = sessionRef.current;
    if (paused || !actionId || !trimmed || loading || active.asking || !canAskAboutAction(action))
      return false;
    const controller = new AbortController();
    active.asking = controller;
    const attempt = {
      key: requestKey,
      question: trimmed,
      previousIds: new Set(history.map((exchange) => exchange.id)),
      message: null,
    };
    setRequest(attempt);
    try {
      const res = await waitForClarification(
        mutate<{
          readonly answer: string;
          readonly exchangeId?: string;
          readonly sideChatThreadId?: ThreadId | null;
        }>(ECHO_RPC_METHODS.actionsAskFirst, {
          actionId,
          ...(action?.reviewRevision && { expectedReviewRevision: action.reviewRevision }),
          question: trimmed,
        }),
        controller.signal,
      );
      if (active.key !== requestKey || active.asking !== controller || controller.signal.aborted)
        return false;
      if (!res.answer?.trim()) throw new Error("The agent returned an empty reply.");
      appendActionSideChatExchange(
        key,
        trimmed,
        res.answer,
        res.sideChatThreadId ?? sideChatThreadId,
        res.exchangeId,
        persistedHistory,
      );
      setRequest(null);
      onAnswered?.(trimmed);
      return true;
    } catch (err) {
      if (active.key === requestKey && active.asking === controller) {
        setRequest({
          ...attempt,
          message: (err instanceof Error ? err.message : String(err)) || "Couldn’t get a reply.",
        });
      }
      return false;
    } finally {
      if (active.asking === controller) active.asking = null;
    }
  };

  const openInThreadSideChat = async (): Promise<void> => {
    if (!action || !activeHostEnvironmentId || openingSideChat || !canOpenThreadSideChat) return;
    const sourceKey = router.state.location.state.__TSR_key;
    const stillHere = () =>
      sessionRef.current.key === requestKey && sourceKey === router.state.location.state.__TSR_key;
    setOpeningSideChat(true);
    try {
      // The Master owns the parent and the read-only fork, even for a remote worker.
      const linked = await mutate<{
        parentThreadId: ThreadId;
        sideChatThreadId: ThreadId;
        sideChatEnvironmentId: EnvironmentId;
      }>(ECHO_RPC_METHODS.actionsAttachSideChat, {
        actionId: action.id,
        ...(action.reviewRevision && { expectedReviewRevision: action.reviewRevision }),
      });
      const {
        sideChatEnvironmentId: sourceEnvId,
        parentThreadId: sourceThreadId,
        sideChatThreadId: targetThreadId,
      } = linked;
      if (!stillHere()) return;
      if (sourceEnvId !== activeHostEnvironmentId) {
        throw new Error("This conversation belongs to another workspace.");
      }
      const current = useSideChatSessions.getState().get(key);
      persistSession({
        history: current?.history ?? history,
        sideChatThreadId: targetThreadId,
        attachedId: current?.attachedId ?? null,
        attachedTo: current?.attachedTo ?? null,
      });
      const currentRoute = resolveEchoRouteTarget(router.state.location.pathname);
      if (currentRoute?.kind === "orchestrator" && currentRoute.spaceId === action.spaceId) {
        useOrchestratorPanelStore
          .getState()
          .openScopeSideChat(action.spaceId ?? "root", targetThreadId);
        return;
      }
      await navigate(
        orchestratorThreadDestination({
          environmentId: sourceEnvId,
          spaceId: action.spaceId,
          threadId: sourceThreadId,
          sideChatId: targetThreadId,
          fromAction: action.id,
        }),
      );
    } catch (err) {
      if (!stillHere()) return;
      toastManager.add({
        title: "Couldn't open side chat",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setOpeningSideChat(false);
    }
  };

  const resolvedAttachedId =
    action?.status === "open" && target && session?.attachedTo === target
      ? attachedExchange(history, session, attachedNote)
      : null;
  const attachedAnswer = history.find((item) => item.id === resolvedAttachedId)?.answer ?? null;
  const isExchangeAttached = (item: SideChatExchange): boolean => resolvedAttachedId === item.id;

  const toggleAttach = (item: SideChatExchange) => {
    if (!target || action?.status !== "open") return;
    const currentlyAttached = isExchangeAttached(item);
    if (currentlyAttached) {
      onAttachNote?.(null);
      persistSession({ history, sideChatThreadId, attachedId: null, attachedTo: null });
      toastManager.add({
        title: "Removed from your answer",
        description: "Detached side-chat note from your Action reply.",
      });
      return;
    }

    onAttachNote?.(item.answer);
    persistSession({ history, sideChatThreadId, attachedId: item.id, attachedTo: target });
    toastManager.add({
      title: "Added to your answer",
      description: "Attached as context to your Action reply.",
    });
  };

  const clearAttached = () => {
    const current = useSideChatSessions.getState().get(key);
    if (!current?.attachedId || current.attachedId !== session?.attachedId) return;
    onAttachNote?.(null);
    persistSession({ ...current, attachedId: null, attachedTo: null });
  };

  return {
    paused,
    attachedAnswer,
    history: eligible ? history : [],
    sideChatThreadId: eligible ? sideChatThreadId : null,
    canOpenThreadSideChat,
    openingSideChat,
    pendingQuestion,
    issue,
    stopWaiting: () => sessionRef.current.asking?.abort(),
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
 * in SQLite so past Actions preserve full audit context, and opens a side chat
 * beside the Orchestrator that owns this Action.
 */
export function AskFirst({
  sideChat,
  highlighted = false,
  canAttach = true,
  readOnly = false,
  sectionRef,
}: {
  readonly sideChat: ActionSideChatController;
  readonly highlighted?: boolean | undefined;
  readonly canAttach?: boolean | undefined;
  readonly readOnly?: boolean | undefined;
  readonly sectionRef?: Ref<HTMLElement | null> | undefined;
}) {
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollSignal = `${sideChat.history.length}:${sideChat.pendingQuestion ?? ""}:${sideChat.issue?.message ?? ""}`;
  const prevScrollSignalRef = useRef(scrollSignal);

  useEffect(() => {
    if (prevScrollSignalRef.current === scrollSignal) return;
    prevScrollSignalRef.current = scrollSignal;
    const raf = window.requestAnimationFrame(() => {
      bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [scrollSignal]);

  if (
    sideChat.history.length === 0 &&
    !sideChat.sideChatThreadId &&
    (readOnly ||
      (!highlighted &&
        !sideChat.pendingQuestion &&
        !sideChat.issue &&
        sideChat.remainingSuggestions.length === 0))
  ) {
    return null;
  }

  return (
    <section
      ref={sectionRef}
      data-action-side-chat=""
      aria-label={readOnly ? "Questions asked before deciding" : "Before you answer"}
      className="mt-6 min-w-0 wrap-anywhere"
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
          {!readOnly && highlighted && !sideChat.loading ? (
            <p className="text-xs text-muted-foreground">
              {sideChat.paused
                ? "Resume automation to ask a question."
                : "Asking a question keeps this Action open."}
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
            <span>{sideChat.sideChatThreadId ? "Open side chat" : "Ask in side chat"}</span>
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
                  <div className="max-w-[85%] rounded-2xl bg-message px-3.5 py-2 text-sm whitespace-pre-wrap wrap-anywhere text-message-foreground">
                    {item.question}
                  </div>
                </div>

                {/* Left-aligned inline thread reply */}
                <div className="min-w-0 max-w-[680px] overflow-x-auto rounded-xl border border-border bg-card px-3.5 py-2.5 text-sm">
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
                <div className="max-w-[85%] rounded-2xl bg-message px-3.5 py-2 text-sm whitespace-pre-wrap wrap-anywhere text-message-foreground">
                  {sideChat.pendingQuestion}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span role="status" className="inline-flex items-center gap-2">
                  <Spinner className="size-3.5 shrink-0" />
                  Waiting for the Orchestrator’s reply…
                </span>
                <Button variant="outline" size="xs" onClick={sideChat.stopWaiting}>
                  Stop waiting
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {!readOnly && sideChat.issue && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          <span role="status" className="text-muted-foreground">
            {sideChat.issue.message}
          </span>
          <Button
            variant="outline"
            size="xs"
            title={sideChat.issue.question}
            disabled={sideChat.paused}
            onClick={() => {
              if (sideChat.issue) void sideChat.submitQuestion(sideChat.issue.question);
            }}
          >
            Retry question
          </Button>
        </div>
      )}
      {!readOnly &&
      !sideChat.paused &&
      sideChat.remainingSuggestions.length > 0 &&
      !sideChat.loading &&
      !sideChat.issue ? (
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

      <div ref={bottomRef} />
    </section>
  );
}
