import { managedThreadKey } from "@echo/client/sync";
import { ECHO_RPC_METHODS, type GoalCheck, type ThreadLink } from "@echo/contracts";
import { AuthOrchestrationReadScope } from "@t3tools/contracts";
import { MessageSquareIcon, SparklesIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { relativeTime } from "../components/EchoBrand";
import { threadRouteState } from "../sidebar/threadRouteState";
import {
  Button,
  cn,
  useEnvironment,
  useEnvironmentScope,
  useEnvironmentScopeDenied,
  useOpenThreadFamily,
  useThreadFamilyRead,
  useThreadVisibleTurnItems,
  useThreadStatus,
  useThreadError,
} from "../t3";
import type { CheckContext } from "./checkContext";
import type { CheckNavigation } from "./GoalCheckRow";
import { describeThread } from "./goalThreads";
import { UnlinkThreadButton } from "./UnlinkThreadButton";
import type { GoalMutations } from "./useGoalMutations";

function MissingThread({ link }: { readonly link: ThreadLink }) {
  return <ThreadFamilyStatus {...useThreadFamilyRead(link)} />;
}

export function ThreadFamilyStatus({ status, retry }: ReturnType<typeof useThreadFamilyRead>) {
  return (
    <span role="status" className="font-medium">
      {status === "pending" ? "Loading thread…" : "Thread unavailable"}
      {status === "failed" && (
        <Button size="xs" variant="ghost-muted" onClick={retry}>
          Retry loading thread
        </Button>
      )}
    </span>
  );
}

interface LinkProps {
  readonly link: ThreadLink;
  readonly check: GoalCheck;
  readonly context: CheckContext;
  readonly mutations: GoalMutations;
  readonly navigate: CheckNavigation["navigate"];
}

export function CheckThreadLink(props: LinkProps) {
  const [preview, setPreview] = useState(false);
  const [attempt, setAttempt] = useState(0);
  return (
    <LinkRow
      key={attempt}
      {...props}
      preview={preview}
      togglePreview={() => setPreview((value) => !value)}
      retry={() => setAttempt((value) => value + 1)}
    />
  );
}

interface RowProps extends LinkProps {
  readonly preview: boolean;
  readonly togglePreview: () => void;
  readonly retry: () => void;
}

export function threadLinkRead(
  { link, context, preview }: Pick<RowProps, "link" | "context" | "preview">,
  session: {
    readonly phase: string | undefined;
    readonly granted: boolean;
    readonly denied: boolean;
  },
) {
  const { phase, granted, denied } = session;
  const { state } = context;
  const key = managedThreadKey(link.environmentId, link.threadId);
  const fleet = state.environments.get(link.environmentId);
  const inaccessible =
    denied ||
    state.otherWorkspaceHosts?.has(link.environmentId) ||
    fleet?.status === "auth_failed" ||
    fleet?.status === "removed" ||
    fleet?.status === "revocation_pending";
  const disconnected =
    fleet?.status === "retrying" ||
    phase === "offline" ||
    phase === "error" ||
    phase === "reconnecting";
  const allowed = granted && phase === "connected" && !inaccessible && !disconnected;
  const shell = allowed ? context.threadShellMap.get(key) : undefined;
  const unavailable = inaccessible
    ? "Access unavailable"
    : disconnected
      ? "Machine offline"
      : phase === "connecting" || (phase === "connected" && !granted)
        ? "Loading thread…"
        : "Thread unavailable";
  const target = allowed && preview && shell && !shell.deletedAt ? link : null;
  return { key, family: allowed ? link : null, shell, target, unavailable };
}

function LinkRow(props: RowProps) {
  const { link } = props;
  const machine = useEnvironment(link.environmentId);
  const granted = useEnvironmentScope(link.environmentId, AuthOrchestrationReadScope);
  const denied = useEnvironmentScopeDenied(link.environmentId, AuthOrchestrationReadScope);
  const read = threadLinkRead(props, { phase: machine?.connection.phase, granted, denied });
  const { family, shell, target } = read;
  // Keep the family's shell mounted for as long as this row is visible.
  // Subscribe to the actual conversation only while the person previews it.
  useOpenThreadFamily(family, !shell);
  const status = useThreadStatus(target);
  const error = useThreadError(target);
  const rows = useThreadVisibleTurnItems(target);
  const item =
    target && status === "live" && !error
      ? rows.findLast(({ item }) => item.type === "assistant_message" && item.text.trim())?.item
      : null;
  const excerpt = item?.type === "assistant_message" ? item.text.trim() : null;
  return (
    <CheckThreadLinkView
      {...props}
      read={read}
      status={status}
      error={error}
      excerpt={excerpt}
      missing={<MissingThread link={link} />}
    />
  );
}

export function CheckThreadLinkView({
  link,
  check,
  context,
  mutations,
  navigate,
  preview,
  togglePreview,
  retry,
  read,
  status,
  error,
  excerpt,
  missing,
}: RowProps & {
  readonly read: ReturnType<typeof threadLinkRead>;
  readonly status: ReturnType<typeof useThreadStatus>;
  readonly error: ReturnType<typeof useThreadError>;
  readonly excerpt: string | null;
  readonly missing: ReactNode;
}) {
  const id = useId();
  const { key, shell, family, target, unavailable } = read;
  const { state, spaceId } = context;
  const goal = state.goals.get(check.goalId);
  const display =
    shell && !shell.deletedAt && !(target && status === "deleted")
      ? describeThread(shell, context)
      : null;
  const suggested = link.status === "suggested";
  const pending = mutations.isPending("suggest:" + link.id);
  const decide = (accept: boolean) =>
    void mutations.runMutation(
      "suggest:" + link.id,
      accept ? "Thread linked" : "Suggestion dismissed",
      () =>
        mutations.mutate(
          accept ? ECHO_RPC_METHODS.linksAcceptSuggestion : ECHO_RPC_METHODS.linksDismissSuggestion,
          { linkId: link.id, role: link.role },
        ),
    );
  const untitled = display?.title === "Untitled thread";
  const canAccept = !!display && !shell?.archivedAt && (!untitled || !!excerpt);
  const caution =
    suggested && display && !canAccept
      ? shell?.archivedAt
        ? "Restore the thread before linking it."
        : preview && status === "live" && !excerpt
          ? "Name this thread before linking it. There is no reply to identify it by."
          : "Preview the reply before linking this untitled thread."
      : null;
  return (
    <div
      className={cn(
        "space-y-2 rounded-lg border border-border/70 bg-muted/40 px-2.5 py-2 text-xs",
        suggested && "border-dashed",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-[1_1_12rem]">
          <div className="flex items-center gap-1.5">
            {suggested ? (
              <SparklesIcon className="size-3.5 shrink-0 text-primary" />
            ) : (
              <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            {display ? (
              <button
                type="button"
                className="min-w-0 cursor-pointer truncate text-left font-medium hover:underline"
                data-thread-key={key}
                title={display.title}
                aria-description={display.context}
                onClick={() =>
                  void navigate({
                    to: "/$environmentId/$threadId",
                    state: threadRouteState(spaceId),
                    params: { environmentId: link.environmentId, threadId: link.threadId },
                  })
                }
              >
                <span className="sr-only">Open thread </span>
                {display.title}
              </button>
            ) : family && !shell ? (
              missing
            ) : (
              <span className="font-medium">{unavailable}</span>
            )}
          </div>
          <p className="mt-1 text-muted-foreground wrap-anywhere">
            {display && (
              <>
                {display.context} · {relativeTime(display.updatedAt)} ·{" "}
              </>
            )}
            {shell?.archivedAt && "Archived · "}
            {link.role === "proof" ? "Proof" : "Works for"}
            {suggested && " suggested by Echo"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <Button
            variant="ghost-muted"
            size="xs"
            aria-description={display ? display.title + " · " + display.context : undefined}
            aria-expanded={preview}
            aria-controls={id}
            onClick={togglePreview}
          >
            {preview ? "Hide preview" : "Preview"}
          </Button>
          {suggested ? (
            <>
              <Button size="xs" disabled={pending || !canAccept} onClick={() => decide(true)}>
                {link.role === "proof" ? "Link as proof" : "Link as work"}
              </Button>
              <Button
                variant="ghost-muted"
                size="xs"
                disabled={pending}
                onClick={() => decide(false)}
              >
                Dismiss
              </Button>
            </>
          ) : (
            goal && <UnlinkThreadButton check={check} goal={goal} link={link} />
          )}
        </div>
      </div>
      {caution && <p className="text-muted-foreground">{caution}</p>}
      <div id={id} hidden={!preview} className="space-y-1.5 text-muted-foreground wrap-anywhere">
        {preview && (
          <>
            <p>
              For “{check.text}” ·{" "}
              {link.role === "proof"
                ? "This thread supplies evidence. Linking it alone cannot mark the check met."
                : "This thread tracks work toward the check."}
            </p>
            {suggested && (
              <p>
                No reason supplied. Dismissing prevents another automatic suggestion for this thread
                and check.
              </p>
            )}
            {display && target ? (
              error ? (
                <p role="status">
                  Preview unavailable.{" "}
                  <Button variant="ghost-muted" size="xs" onClick={retry}>
                    Retry preview
                  </Button>
                </p>
              ) : status !== "live" ? (
                <p role="status">Loading preview…</p>
              ) : excerpt ? (
                <blockquote className="border-s-2 border-border ps-2 text-foreground">
                  Latest reply · {excerpt.length > 360 ? excerpt.slice(0, 360) + "…" : excerpt}
                </blockquote>
              ) : (
                <p>No assistant excerpt available.</p>
              )
            ) : family && !shell ? null : (
              <p>No excerpt available.</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
