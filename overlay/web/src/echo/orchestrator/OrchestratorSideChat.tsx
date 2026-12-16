import type { GoalId, OrchestratorWork, ScopedThreadRef, SpaceId, ThreadId } from "@echo/contracts";
import { useRouter } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  MessagesSquareIcon,
  PlusIcon,
  ShareIcon,
} from "lucide-react";
import { useState } from "react";
import { useEcho } from "../EchoProvider";
import { attachClarification } from "../actions/AskFirst";
import {
  actionDecision,
  canUseActionSideChat,
  isAssistanceHistory,
} from "../actions/ActionView.logic";
import { useOpenAction } from "../actions/useActionOrigin";
import { isSideChatOf, orchestratorThreadEntry } from "../routes/orchestratorThread";
import { useOrchestratorPanelStore } from "../stores/orchestratorPanelStore";
import { ComposerHost } from "./composerHost";
import { HistoryReader } from "./OrchestratorHistory";
import {
  BackgroundThreadContext,
  Button,
  ChatView,
  CommandId,
  ComposerHandleContext,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  SharedTooltipTrigger,
  Spinner,
  newThreadId,
  randomUUID,
  scopeThreadRef,
  threadEnvironment,
  useAtomCommand,
  useOpenThreadFamily,
  useQuietThreadProjection,
  useThreadError,
  useThreadRelationshipShells,
  useThreadStatus,
  useThreadVisibleTurnItems,
} from "../t3";

interface ChatProps {
  parent: ScopedThreadRef | null;
  picked: ThreadId | null;
  onPick: (id: ThreadId) => void;
  spaceId: SpaceId | null;
  onDiscuss: (message: string) => void;
  onOpenWorker: (ref: ScopedThreadRef) => void;
  onOpenGoal: (space: SpaceId, id: GoalId) => void;
  work: OrchestratorWork | null;
}

function ChatTools({
  threadRef,
  spaceId,
  onDiscuss,
  onOpenGoal,
  onOpenWorker,
  work,
}: ChatProps & { threadRef: ScopedThreadRef }) {
  const rows = useThreadVisibleTurnItems(threadRef);
  const { state } = useEcho();
  const openAction = useOpenAction();
  const answer = rows.findLast(
    ({ item }) => item.type === "assistant_message" && item.text.trim(),
  )?.item;
  const actions = [...state.actions.values()].filter(
    (a) => a.spaceId === spaceId && a.status === "open" && !actionDecision(a),
  );
  const goals = [...state.goals.values()].filter((g) => !spaceId || g.spaceId === spaceId);
  return (
    <Menu>
      <MenuTrigger
        render={<Button variant="ghost-muted" size="icon-xs" aria-label="Use side chat reply" />}
      >
        <ShareIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        {answer?.type === "assistant_message" && (
          <>
            <MenuItem onClick={() => onDiscuss(answer.text)}>Send to Orchestrator draft</MenuItem>
            {actions.map((action) => (
              <MenuItem
                key={action.id}
                onClick={() => {
                  attachClarification(threadRef.environmentId, action, answer.text);
                  openAction(action.id, {
                    spaceId,
                    fromPanel: true,
                    collection: { kind: "workspace" },
                  });
                }}
              >
                <span className="truncate">Attach to answer · {action.ask}</span>
              </MenuItem>
            ))}
          </>
        )}
        {work?.workers.map((w) => (
          <MenuItem
            key={JSON.stringify([w.environmentId, w.threadId])}
            onClick={() => onOpenWorker(scopeThreadRef(w.environmentId, w.threadId))}
          >
            <span className="truncate">Open worker · {w.title}</span>
          </MenuItem>
        ))}
        {goals.map((goal) => (
          <MenuItem key={goal.id} onClick={() => onOpenGoal(goal.spaceId, goal.id)}>
            <span className="truncate">Open goal · {goal.title}</span>
          </MenuItem>
        ))}
        {answer?.type !== "assistant_message" && (
          <MenuItem disabled>Share a reply once it arrives</MenuItem>
        )}
      </MenuPopup>
    </Menu>
  );
}

export function OrchestratorSideChat(props: ChatProps) {
  if (!props.parent) return <Spinner size="sm" />;
  return <SideChats {...props} parent={props.parent} />;
}

function SideChats(props: ChatProps & { parent: ScopedThreadRef }) {
  const { parent, picked, onPick: setPicked, spaceId } = props;
  const { state, status } = useEcho();
  const router = useRouter();
  const related = useThreadRelationshipShells(parent).filter(
    (t) => isSideChatOf(t.lineage, parent.threadId) && !t.archivedAt && !t.deletedAt,
  );
  const listed = picked ? related.find((t) => t.id === picked) : related[0];
  // A linked chat may be outside the settled window or still arriving after the RPC.
  // Never substitute a different Action's conversation while waiting for it.
  const pickedRef = picked ? scopeThreadRef(parent.environmentId, picked) : null;
  const missing = listed ? null : pickedRef;
  useOpenThreadFamily(pickedRef, !!missing);
  const detail = useQuietThreadProjection(missing)?.projection.thread;
  const missingStatus = useThreadStatus(missing);
  const missingError = useThreadError(missing);
  const selectedId = listed?.id ?? picked;
  const action = selectedId
    ? [...state.actions.values()].find(
        (a) => a.spaceId === spaceId && a.sideChatThreadId === selectedId,
      )
    : undefined;
  // Expired links are lookups only. The current conversation may have
  // changed, so verify the saved fork against the Space's earlier wakes.
  const archivedEntry =
    missing && detail && action && isAssistanceHistory(action)
      ? orchestratorThreadEntry(state, parent.environmentId, missing, detail.lineage)
      : null;
  const expectedParent =
    archivedEntry?.spaceId === spaceId && archivedEntry.sideChatId === selectedId
      ? archivedEntry.threadId
      : parent.threadId;
  const selected =
    listed ??
    (detail &&
    detail.id === picked &&
    !detail.deletedAt &&
    !detail.archivedAt &&
    isSideChatOf(detail.lineage, expectedParent)
      ? detail
      : null);
  const target = selected ? scopeThreadRef(parent.environmentId, selected.id) : null;
  const scope = spaceId ? state.spaces.get(spaceId)?.name : "Root";
  // The host can expire an Action while its side chat is open. Until the
  // Action link arrives, a clarification fork has no authority for a new turn.
  const historyOnly = action
    ? isAssistanceHistory(action) || !canUseActionSideChat(action)
    : target?.threadId.startsWith("thr_clarification_");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const fork = useAtomCommand(threadEnvironment.forkSideChat, { reportFailure: false });
  const create = async () => {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      const targetThreadId = newThreadId();
      const result = await fork({
        environmentId: parent.environmentId,
        input: {
          commandId: CommandId.make(randomUUID()),
          sourceThreadId: parent.threadId,
          targetThreadId,
          title: "Side chat",
        },
      });
      if (result._tag === "Failure") {
        setError("Couldn’t open the side chat. Check the Master connection and try again.");
        return;
      }
      setPicked(targetThreadId);
    } catch {
      setError("Couldn’t open the side chat. Check the Master connection and try again.");
    } finally {
      setPending(false);
    }
  };
  return (
    <div
      data-echo-side-chat=""
      data-echo-locked-composer=""
      data-side-chat-pane={target?.threadId}
      className="flex min-h-0 flex-1 flex-col [&_[data-chat-provider-model-picker]]:!hidden [&_[data-composer-permissions-trigger]]:!hidden"
    >
      {error && (
        <p className="p-3 text-xs text-destructive-foreground" role="alert">
          {error}
        </p>
      )}
      {target && selected ? (
        <>
          <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border/60 px-2">
            {action && (
              <SharedTooltipTrigger
                label="Back to Action"
                render={
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label="Back to Action"
                    onClick={() => {
                      const source = router.state.location.state.echoOrchestrator;
                      if (source?.fromAction === action.id && router.history.canGoBack()) {
                        router.history.back();
                      } else {
                        useOrchestratorPanelStore
                          .getState()
                          .openScopeActionDetail(spaceId ?? "root", action.id);
                      }
                    }}
                  />
                }
              >
                <ArrowLeftIcon />
              </SharedTooltipTrigger>
            )}
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    variant="ghost"
                    size="xs"
                    className="min-w-0 shrink"
                    title={selected.title}
                  />
                }
              >
                <span className="truncate">{selected.title}</span>
                <ChevronDownIcon />
              </MenuTrigger>
              <MenuPopup align="start" className="max-w-[min(24rem,90vw)] [overflow-wrap:anywhere]">
                {!listed && <MenuItem disabled>{selected.title}</MenuItem>}
                {related.map((t) => (
                  <MenuItem key={t.id} onClick={() => setPicked(t.id)}>
                    {t.title}
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
            {!historyOnly && (
              <>
                <span
                  className="ml-auto shrink-0 text-2xs text-muted-foreground"
                  title="You can ask questions here. This side chat can’t change files or make decisions for you."
                >
                  Read only
                </span>
                <ChatTools {...props} threadRef={target} />
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  disabled={pending}
                  aria-label="New side chat"
                  onClick={() => void create()}
                >
                  <PlusIcon />
                </Button>
              </>
            )}
          </div>
          {historyOnly ? (
            <>
              {action && isAssistanceHistory(action) && (
                <p className="px-4 pt-3 text-xs text-muted-foreground">
                  This approval expired. Ask the Orchestrator for a fresh request.
                </p>
              )}
              <HistoryReader
                key={target.threadId}
                threadRef={target}
                sideChatParentId={expectedParent}
                conversation={undefined}
              />
            </>
          ) : (
            <BackgroundThreadContext value>
              <ComposerHandleContext value={null}>
                <ComposerHost
                  value={{
                    sideChatParentTitle: scope ? `${scope} / Orchestrator` : "Orchestrator",
                  }}
                >
                  <ChatView
                    key={target.threadId}
                    environmentId={target.environmentId}
                    threadId={target.threadId}
                    routeKind="server"
                    embedded={{
                      hostRef: parent,
                      openToolDiff: () => {},
                      runShellCommand: () => {},
                    }}
                  />
                </ComposerHost>
              </ComposerHandleContext>
            </BackgroundThreadContext>
          )}
        </>
      ) : missing &&
        !detail &&
        !missingError &&
        missingStatus !== "deleted" &&
        status !== "unavailable" ? (
        <div className="m-auto" role="status">
          <Spinner size="sm" /> Opening side chat…
        </div>
      ) : missing ? (
        <div className="m-auto flex flex-col items-center gap-3 p-5 text-center" role="status">
          <p className="text-sm">This side chat is unavailable.</p>
          {related[0] && (
            <Button size="sm" variant="outline" onClick={() => setPicked(related[0]!.id)}>
              <span className="truncate">Open {related[0].title}</span>
            </Button>
          )}
          <Button size="sm" variant="outline" disabled={pending} onClick={() => void create()}>
            Start side chat
          </Button>
        </div>
      ) : (
        <div className="m-auto flex max-w-xs flex-col items-center gap-3 p-5 text-center">
          <MessagesSquareIcon className="size-5 text-muted-foreground" />
          <p className="text-sm font-medium">Ask a question in private</p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Explore this conversation without interrupting work. Side chats can read context. Only
            replies you choose to share reach the Orchestrator.
          </p>
          <Button variant="outline" size="sm" disabled={pending} onClick={() => void create()}>
            <PlusIcon />
            Start side chat
          </Button>
        </div>
      )}
    </div>
  );
}
