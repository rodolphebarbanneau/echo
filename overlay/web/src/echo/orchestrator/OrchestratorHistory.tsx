import {
  ECHO_RPC_METHODS,
  orchestratorHistoryUserText,
  type OrchestratorHistoryPage,
  type RunId,
  type OrchestratorHistoryItem,
  type ScopedThreadRef,
  type SpaceId,
  type ThreadId,
} from "@echo/contracts";
import { ArrowLeftIcon, ChevronRightIcon, HistoryIcon, SearchIcon, XIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useEcho } from "../EchoProvider";
import { useConversationActionLink } from "../actions/useActionOrigin";
import { isSideChatOf, type PreviousConversation } from "../routes/orchestratorThread";
import { resolveOrchestratorThreadId } from "../sidebar/scope";
import {
  Button,
  ChatMarkdown,
  Input,
  ScrollArea,
  Spinner,
  normalizeSearchText,
  scopeThreadRef,
  threadEnvironment,
  useAtomCommand,
  useQuietThreadProjection,
  useThreadError,
  useThreadHistory,
  useThreadStatus,
  useThreadVisibleTurnItems,
} from "../t3";
import { mergeConversations, conversationDate, shouldExtendSearch } from "./history";
import { clarificationQuestion } from "./clarificationQuestion";

function HistoryNotice({ children }: { readonly children: ReactNode }) {
  return (
    <div
      role="status"
      className="flex flex-col items-center gap-2 px-5 py-8 text-center text-xs text-muted-foreground"
    >
      {children}
    </div>
  );
}

export function OrchestratorHistory({
  spaceId,
  initialConversation,
  onReturnToLive,
}: {
  readonly spaceId: SpaceId | null;
  readonly initialConversation: PreviousConversation | null;
  readonly onReturnToLive: () => void;
}) {
  const { activeHostEnvironmentId, state, status, retryConnection } = useEcho();
  if (status === "unavailable") {
    return (
      <HistoryNotice>
        Connect to Echo Master to read previous conversations.
        <Button size="xs" variant="outline" onClick={() => void retryConnection()}>
          Retry
        </Button>
      </HistoryNotice>
    );
  }
  if (status !== "connected" || !activeHostEnvironmentId) {
    return (
      <HistoryNotice>
        <Spinner size="sm" />
        Connecting to Echo Master…
      </HistoryNotice>
    );
  }

  // Reset the cursor and invalidate outstanding reads when a conversation changes.
  const liveThreadId = resolveOrchestratorThreadId(state, spaceId);
  return (
    <HistoryBrowser
      key={JSON.stringify([activeHostEnvironmentId, spaceId, liveThreadId])}
      spaceId={spaceId}
      masterId={activeHostEnvironmentId}
      liveThreadId={liveThreadId}
      initialConversation={initialConversation}
      onReturnToLive={onReturnToLive}
    />
  );
}

function HistoryBrowser({
  spaceId,
  masterId,
  liveThreadId,
  initialConversation,
  onReturnToLive,
}: {
  readonly spaceId: SpaceId | null;
  readonly masterId: ScopedThreadRef["environmentId"];
  readonly liveThreadId: ThreadId | null;
  readonly initialConversation: PreviousConversation | null;
  readonly onReturnToLive: () => void;
}) {
  const { rpc } = useEcho();
  const openConversationAction = useConversationActionLink(spaceId);
  const [page, setPage] = useState<OrchestratorHistoryPage | null>(null);
  const [pagesLoaded, setPagesLoaded] = useState(0);
  const [request, setRequest] = useState<{ cursor: string | null } | null>({ cursor: null });
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<ThreadId | null>(initialConversation?.threadId ?? null);
  const sideChatParentId =
    selected === initialConversation?.threadId ? initialConversation.sideChatParentId : null;

  useEffect(() => {
    if (!request) return;
    let active = true;
    void rpc<OrchestratorHistoryPage>(ECHO_RPC_METHODS.orchestratorHistory, {
      spaceId,
      ...(request.cursor ? { cursor: request.cursor } : {}),
    }).then(
      (next) => {
        if (!active) return;
        setPage((current) => mergeConversations(current, next, liveThreadId));
        setPagesLoaded((count) => count + 1);
        setRequest(null);
      },
      () => {
        if (!active) return;
        setFailed(true);
        setRequest(null);
      },
    );
    return () => {
      active = false;
    };
  }, [liveThreadId, request, rpc, spaceId]);

  const cursor = page?.nextCursor ?? null;
  const busy = request !== null || selected !== null;
  const extending = shouldExtendSearch(query, pagesLoaded, cursor, busy, failed) ? query : null;
  useEffect(() => {
    if (!extending) return;
    const timer = window.setTimeout(() => setRequest({ cursor }), 300);
    return () => window.clearTimeout(timer);
  }, [extending, cursor]);

  const selectedItem = page?.conversations.find((item) => item.threadId === selected);
  const terms = normalizeSearchText(query).trim().split(/\s+/).filter(Boolean);
  const conversations = page?.conversations ?? [];
  const matches = !terms.length
    ? conversations
    : conversations.filter((item) => {
        const searchText = normalizeSearchText(
          [conversationDate(item), item.createdAt.slice(0, 10), item.preview].join(" "),
        );
        return terms.every((term) => searchText.includes(term));
      });
  return (
    <div
      data-echo-orchestrator-history=""
      onClickCapture={openConversationAction}
      className="flex min-h-0 flex-1 flex-col"
    >
      {selected && (selectedItem || selected === initialConversation?.threadId) ? (
        <>
          <div className="flex shrink-0 items-center justify-between gap-2 px-2.5 py-1.5">
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => setSelected(null)}
              aria-label="Back to history"
            >
              <ArrowLeftIcon className="size-3.5" />
              History
            </Button>
            <Button size="xs" variant="outline" onClick={onReturnToLive}>
              {sideChatParentId ? "Ask in current conversation" : "Return to live"}
            </Button>
          </div>
          <HistoryReader
            key={selected}
            threadRef={scopeThreadRef(masterId, selected)}
            conversation={selectedItem}
            sideChatParentId={sideChatParentId}
          />
        </>
      ) : (
        <>
          <div className="shrink-0 border-b border-border/60 px-3 pt-1 pb-2.5">
            <div className="relative">
              <SearchIcon
                aria-hidden
                className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                type="search"
                size="compact"
                aria-label="Search history"
                placeholder="Search dates and previews…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                className="w-full [&_input]:px-8"
              />
              {query && (
                <Button
                  aria-label="Clear search"
                  variant="ghost-muted"
                  size="icon-xs"
                  className="absolute top-1/2 right-1 -translate-y-1/2"
                  onClick={() => setQuery("")}
                >
                  <XIcon className="size-3.5" />
                </Button>
              )}
            </div>
          </div>
          <ScrollArea scrollFade focusRing={false} viewportTabIndex={-1} className="min-h-0 flex-1">
            {matches.length > 0 ? (
              <ul className="divide-y divide-border/70">
                {matches.map((item) => (
                  <li key={item.threadId}>
                    <button
                      type="button"
                      data-echo-history-conversation=""
                      onClick={() => setSelected(item.threadId)}
                      className="flex w-full cursor-pointer items-center gap-2 px-3.5 py-3 text-left hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
                    >
                      <span className="min-w-0 flex-1">
                        <time
                          dateTime={item.createdAt}
                          className="block text-2xs tabular-nums text-muted-foreground"
                        >
                          {conversationDate(item)}
                        </time>
                        <span className="mt-1 line-clamp-2 text-xs leading-relaxed wrap-anywhere">
                          {item.preview || "Orchestrator conversation"}
                        </span>
                      </span>
                      <ChevronRightIcon
                        aria-hidden
                        className="size-3.5 shrink-0 text-muted-foreground"
                      />
                    </button>
                  </li>
                ))}
              </ul>
            ) : !request && !failed && !extending ? (
              <HistoryNotice>
                <HistoryIcon className="size-5 opacity-60" />
                {query.trim()
                  ? page?.nextCursor
                    ? "No matches in loaded conversations."
                    : "No matching conversations."
                  : "No previous conversations yet."}
              </HistoryNotice>
            ) : null}
            {request || extending ? (
              <HistoryNotice>
                <Spinner size="sm" />
                {cursor && query.trim() ? "Searching older conversations…" : "Loading history…"}
              </HistoryNotice>
            ) : failed || page?.nextCursor ? (
              <div className="flex flex-col items-center gap-2 px-4 py-3 text-xs text-muted-foreground">
                {failed && <span role="alert">Couldn’t load history.</span>}
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => {
                    setFailed(false);
                    setRequest({ cursor: page?.nextCursor ?? null });
                  }}
                >
                  {failed
                    ? "Retry"
                    : query.trim()
                      ? "Search older conversations"
                      : "Load older conversations"}
                </Button>
              </div>
            ) : null}
          </ScrollArea>
        </>
      )}
    </div>
  );
}

// Subscribe directly to the native thread projection. Historical threads need
// neither a sidebar shell nor the live ChatView's composer, shortcuts or commands.
export function HistoryReader({
  threadRef,
  conversation,
  sideChatParentId,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly conversation: OrchestratorHistoryItem | undefined;
  readonly sideChatParentId: ThreadId | null;
}) {
  const rows = useThreadVisibleTurnItems(threadRef);
  const status = useThreadStatus(threadRef);
  const error = useThreadError(threadRef);
  const history = useThreadHistory(threadRef);
  const sideChat = useQuietThreadProjection(sideChatParentId ? threadRef : null)?.projection.thread;
  const loadEarlier = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    label: "load earlier thread history",
    reportFailure: false,
  });
  if (sideChatParentId && !isSideChatOf(sideChat?.lineage, sideChatParentId)) {
    return (
      <HistoryNotice>
        {sideChat || status === "deleted" || error ? (
          "This side chat is unavailable."
        ) : (
          <Spinner size="sm" />
        )}
      </HistoryNotice>
    );
  }
  const load = (target: { gapSeamItemId?: string; runId?: RunId }) => {
    void loadEarlier({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, ...target },
    });
  };

  const messages = rows.flatMap(({ item, sourceItemId, sourceThreadId }) => {
    const message = renderMessage(item, sourceThreadId);
    const gap = history.gaps?.find((entry) => entry.seamItemId === sourceItemId);
    const runId = item.deferredWork?.deferredTurn && item.runId;
    if (!message && !gap && !runId) return [];
    return [
      <div key={sourceItemId} className="flex min-w-0 flex-col gap-3">
        {gap && (
          <Button
            size="xs"
            variant="outline"
            className="self-center"
            disabled={history.loading}
            onClick={() => load({ gapSeamItemId: gap.seamItemId })}
          >
            Load missing messages
          </Button>
        )}
        {message}
        {runId && (
          <Button
            size="xs"
            variant="outline"
            className="self-center"
            disabled={history.loading}
            onClick={() => load({ runId })}
          >
            Show full turn
          </Button>
        )}
      </div>,
    ];
  });

  return (
    <div data-echo-history-reader="" className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-4 py-2 text-2xs text-muted-foreground">
        {conversation ? (
          <time dateTime={conversation.createdAt}>{conversationDate(conversation)}</time>
        ) : (
          <span>{sideChatParentId ? "Previous side chat" : "Previous conversation"}</span>
        )}
        <span>Read-only</span>
      </div>
      <ScrollArea scrollFade focusRing={false} className="min-h-0 flex-1">
        {status === "deleted" ? (
          <HistoryNotice>This conversation is no longer available.</HistoryNotice>
        ) : (
          <div className="mx-auto flex max-w-[780px] flex-col gap-5 px-4 py-4">
            {error && (
              <span role="alert" className="text-xs text-destructive-foreground">
                Couldn’t open this conversation. Check your connection and try again.
              </span>
            )}
            {history.error && (
              <span role="alert" className="text-xs text-destructive-foreground">
                Couldn’t load earlier messages. Try again.
              </span>
            )}
            {history.hasMoreHistory && (
              <Button
                variant="outline"
                size="xs"
                className="self-center"
                disabled={history.loading}
                onClick={() => load({})}
              >
                Load earlier messages
              </Button>
            )}
            {messages.length > 0
              ? messages
              : !error && (
                  <HistoryNotice>
                    {status === "live" ? (
                      "No messages in this conversation."
                    ) : (
                      <Spinner size="sm" />
                    )}
                  </HistoryNotice>
                )}
          </div>
        )}
      </ScrollArea>
    </div>
  );
}

function renderMessage(
  item: ReturnType<typeof useThreadVisibleTurnItems>[number]["item"],
  threadId: ThreadId,
) {
  if (
    item.type === "user_message" &&
    (item.createdBy !== "user" || item.scheduledTaskId || item.workflowScript)
  )
    return null;
  if (item.type === "notification")
    return <p className="text-xs text-muted-foreground wrap-anywhere">{item.summary}</p>;
  if (
    item.type !== "assistant_message" &&
    item.type !== "user_message" &&
    item.type !== "proposed_plan"
  )
    return null;
  const attachments = item.type === "proposed_plan" ? [] : (item.attachments ?? []);
  const text =
    item.type === "proposed_plan"
      ? item.markdown
      : item.type === "user_message"
        ? (orchestratorHistoryUserText(clarificationQuestion(threadId, item)) ?? "")
        : item.text;
  if (!text.trim() && !attachments.length) return null;
  return (
    <article className="min-w-0 space-y-1.5 text-sm wrap-anywhere">
      <h3 className="text-2xs font-medium text-muted-foreground">
        {item.type === "user_message"
          ? "You"
          : item.type === "proposed_plan"
            ? "Proposed plan"
            : "Orchestrator"}
      </h3>
      {item.type === "user_message" ? (
        <p className="whitespace-pre-wrap">{text}</p>
      ) : (
        <ChatMarkdown text={text} cwd={undefined} renderInsights={false} />
      )}
      {attachments.map(({ id, name }) => (
        <p key={id} className="text-xs text-muted-foreground">
          {name}
        </p>
      ))}
    </article>
  );
}
