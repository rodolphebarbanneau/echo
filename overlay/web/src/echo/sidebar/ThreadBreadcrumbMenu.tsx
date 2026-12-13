import { workerThreadTitle, type ScopedThreadRef, type ThreadId } from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import { EllipsisIcon, MessageSquareIcon, SquarePenIcon } from "lucide-react";
import { useState, type MouseEventHandler, type RefObject } from "react";
import { useEcho, useOptionalEcho } from "../EchoProvider";
import { BreadcrumbMenu, type BreadcrumbChoice } from "../components/BreadcrumbMenu";
import {
  composerDraftHasUserContent,
  filterSearchableThreads,
  formatShortTimestamp,
  useClientSettings,
  useComposerDraftStore,
  useGT,
  useThreadSearch,
  useVisibleThreadShells,
} from "../t3";
import { draftKey, intentFor, useDraftIntents } from "./draftAssignment";
import {
  matchesBreadcrumbDraft,
  threadBreadcrumbPeers,
  threadBreadcrumbScope,
  type ThreadBreadcrumbProject,
  type ThreadBreadcrumbScope,
} from "./threadBreadcrumbScope";
import { threadRouteState } from "./threadRouteState";

/** Leave T3's native title untouched outside the Echo workspace and during handoff. */
export function useThreadBreadcrumbScope(
  thread: ScopedThreadRef,
  project: ThreadBreadcrumbProject | null,
  isServerThread: boolean,
) {
  const echo = useOptionalEcho();
  const draft = useDraftIntents((s) =>
    isServerThread
      ? undefined
      : intentFor(s.drafts, echo?.activeMasterEnvironmentId ?? null, thread),
  );
  if (!echo || (!isServerThread && (!draft || draft.projectId !== project?.id))) return null;
  return threadBreadcrumbScope(echo.state, thread, project, draft?.spaceId);
}

interface ThreadBreadcrumbMenuProps {
  readonly scope: ThreadBreadcrumbScope;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly onDoubleClick?: MouseEventHandler<HTMLButtonElement> | undefined;
  readonly onOpenThread: (id: ThreadId) => void;
  readonly openActions?: ((point: { x: number; y: number }) => void) | undefined;
}

export function ThreadBreadcrumbMenu({
  scope,
  threadId,
  title,
  triggerRef,
  onDoubleClick,
  onOpenThread,
  openActions,
}: ThreadBreadcrumbMenuProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const { state, activeMasterEnvironmentId: master } = useEcho();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const timeFormat = useClientSettings((s) => s.timestampFormat);
  const threads = useVisibleThreadShells(open);
  // T3 mounts matching older threads into the shell. They go through exactly the
  // same Space membership and visibility checks as the initial set below.
  const search = useThreadSearch(open ? [scope.environmentId] : [], query, {
    titlesOnly: true,
    projectIdsByEnvironment: { [scope.environmentId]: [scope.projectId] },
  });
  const drafts = useComposerDraftStore((s) => (open ? s.draftThreadsByThreadKey : null));
  const content = useComposerDraftStore((s) => (open ? s.draftsByThreadKey : null));
  const intents = useDraftIntents((s) => (open ? s.drafts : null));
  const choices: (BreadcrumbChoice & { select?: () => void })[] = [];
  const currentId = openActions ? `thread:${threadId}` : `draft:${threadId}`;
  const draftIcon = <SquarePenIcon className="size-4" />;
  const threadIcon = <MessageSquareIcon className="size-4" />;
  if (open) {
    if (drafts && content && intents && master) {
      for (const [draftId, session] of Object.entries(drafts)) {
        if (
          session.promotedTo ||
          !matchesBreadcrumbDraft(scope, session, intents[draftKey(master, draftId)])
        ) {
          continue;
        }
        const draft = content[draftId];
        const current = !openActions && session.threadId === threadId;
        if (!current && !composerDraftHasUserContent(draft)) continue;
        choices.push({
          id: `draft:${session.threadId}`,
          label: current
            ? title
            : draft?.prompt.trim().split(/\r?\n/u, 1)[0]?.slice(0, 120) || gt`New thread`,
          detail: gt`Draft`,
          keywords: session.branch ?? undefined,
          icon: draftIcon,
          select: () =>
            void navigate({
              to: "/draft/$draftId",
              params: { draftId },
              state: threadRouteState(scope.spaceId),
            }),
        });
      }
    }
    for (const peer of threadBreadcrumbPeers(state, scope, filterSearchableThreads(threads))) {
      choices.push({
        id: `thread:${peer.id}`,
        label: workerThreadTitle(peer.title, peer.id) ?? gt`Untitled thread`,
        detail: peer.branch || formatShortTimestamp(peer.updatedAt, timeFormat),
        icon: threadIcon,
        select: () => onOpenThread(peer.id),
      });
    }
    // T3 may omit the current thread (a direct link to older settled work, for example).
    if (!choices.some(({ id }) => id === currentId)) {
      choices.unshift({
        id: currentId,
        label: title,
        icon: openActions ? threadIcon : draftIcon,
      });
    }
  }
  return (
    <BreadcrumbMenu
      threadTitle
      label={title}
      ariaLabel={gt`Switch thread: ${{ title }}`}
      placeholder={gt`Search threads...`}
      triggerRef={triggerRef}
      onDoubleClick={onDoubleClick}
      onOpenChange={setOpen}
      onSearchChange={setQuery}
      emptyMessage={
        search.isPending ? gt`Searching…` : search.failed ? gt`Thread search failed` : undefined
      }
      items={choices}
      selectedId={currentId}
      onSelect={(id) => choices.find((row) => row.id === id)?.select?.()}
      currentAction={
        openActions
          ? {
              label: gt`Thread actions…`,
              icon: <EllipsisIcon className="size-4" />,
              onSelect: () => {
                const rect = triggerRef.current?.getBoundingClientRect();
                if (rect) openActions({ x: rect.left, y: rect.bottom + 4 });
              },
            }
          : undefined
      }
    />
  );
}
