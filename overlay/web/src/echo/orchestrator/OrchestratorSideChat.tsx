import type { GoalId, OrchestratorWork, ScopedThreadRef, SpaceId, ThreadId } from "@echo/contracts";
import { ChevronDownIcon, MessagesSquareIcon, PlusIcon, ShareIcon } from "lucide-react";
import { useState } from "react";
import { useEcho } from "../EchoProvider";
import { attachClarification } from "../actions/AskFirst";
import { actionDecision } from "../actions/ActionView.logic";
import { useOpenAction } from "../actions/useActionOrigin";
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
  Spinner,
  newThreadId,
  randomUUID,
  scopeThreadRef,
  threadEnvironment,
  useAtomCommand,
  useT3ThreadShells,
  useThreadVisibleTurnItems,
  waitForThreadShell,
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
  const { parent } = props;
  const shells = useT3ThreadShells();
  const related = shells.filter(
    (t) =>
      parent &&
      t.environmentId === parent.environmentId &&
      t.lineage.sideChat &&
      t.lineage.parentThreadId === parent.threadId,
  );
  const { picked, onPick: setPicked } = props;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const fork = useAtomCommand(threadEnvironment.forkSideChat, { reportFailure: false });
  if (!parent) return <Spinner size="sm" />;
  const selected = related.find((t) => t.id === picked) ?? related[0];
  const target = selected ? scopeThreadRef(parent.environmentId, selected.id) : null;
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
      if (
        result._tag === "Failure" ||
        !(await waitForThreadShell(scopeThreadRef(parent.environmentId, targetThreadId)))
      ) {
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
    <div data-echo-side-chat="" className="flex min-h-0 flex-1 flex-col">
      {error && (
        <p className="p-3 text-xs text-destructive-foreground" role="alert">
          {error}
        </p>
      )}
      {target && selected ? (
        <>
          <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border/60 px-2">
            <Menu>
              <MenuTrigger render={<Button variant="ghost" size="xs" className="min-w-0" />}>
                <span className="truncate">{selected.title}</span>
                <ChevronDownIcon />
              </MenuTrigger>
              <MenuPopup align="start">
                {related.map((t) => (
                  <MenuItem key={t.id} onClick={() => setPicked(t.id)}>
                    {t.title}
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
            <span className="ml-auto shrink-0 text-2xs text-muted-foreground">Read only</span>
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
          </div>
          <BackgroundThreadContext value>
            <ComposerHandleContext value={null}>
              <ChatView
                key={target.threadId}
                environmentId={target.environmentId}
                threadId={target.threadId}
                routeKind="server"
                embedded={{ hostRef: parent, openToolDiff: () => {}, runShellCommand: () => {} }}
              />
            </ComposerHandleContext>
          </BackgroundThreadContext>
        </>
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
