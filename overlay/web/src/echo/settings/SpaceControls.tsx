import type { EchoRpcMethod, Space } from "@echo/contracts";
import { ECHO_RPC_METHODS as methods } from "@echo/contracts";
import { selectSpaceProjects } from "@echo/client/state/spaces";
import { selectBoardsForScope } from "@echo/client/state/boards";
import { useNavigate } from "@tanstack/react-router";
import { ArrowDownIcon, ArrowUpIcon, FolderPlusIcon, SettingsIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { connectionStatusText } from "@t3tools/client-runtime/connection";
import { useEcho } from "../EchoProvider";
import { dedupeBoardSlug, isDefaultBoard } from "../boards/BoardView.logic";
import { openAddProject } from "../sidebar/newThread";
import { projectKey as scopedKey } from "../sidebar/internalProjects";
import { ProjectAccessButton } from "./ProjectAccessButton";
import {
  Button,
  Input,
  SettingsRow,
  SettingsSection,
  requestConfirmDialog,
  useGT,
  useMessages,
  useSettingsProjectGroups,
  useEnvironments,
} from "../t3";

export interface SpaceControls {
  space: Space;
  busy: boolean;
  save: (method: EchoRpcMethod, payload: Record<string, unknown>) => Promise<boolean>;
}

export function LinkedProjects({ space, busy, save }: SpaceControls) {
  const gt = useGT();
  const messages = useMessages();
  const { state } = useEcho();
  const navigate = useNavigate();
  const groups = useSettingsProjectGroups();
  const { environments, isReady } = useEnvironments();
  const machines = new Map(environments.map((entry) => [entry.environmentId, entry]));
  const checkouts = new Map(
    groups.flatMap(({ memberProjects, projectKey }) =>
      memberProjects.map((p) => [scopedKey(p.environmentId, p.id), { projectKey, ...p }] as const),
    ),
  );
  // Membership lives on the Master. A disconnected machine may have no local snapshot.
  const members = selectSpaceProjects(state, space.id);
  return (
    <SettingsSection
      title={gt`Projects`}
      id="space-projects"
      description={gt`Linked Projects allow read-only Orchestrator file access on authorized machines by default. Use File access on any Project to restrict paths or turn it off. Unlinking keeps files and threads.`}
      headerAction={
        <Button
          size="sm"
          variant="outline"
          disabled={busy || space.status !== "active"}
          onClick={() => openAddProject(space.id)}
        >
          <FolderPlusIcon /> {gt`Add project`}
        </Button>
      }
    >
      {members.length === 0 && (
        <SettingsRow
          title={gt`No linked Projects`}
          description={gt`Add an existing Project, open a folder, or create a new Project.`}
        />
      )}
      {members.map(({ project: { environmentId, projectId } }) => {
        const key = scopedKey(environmentId, projectId);
        const checkout = checkouts.get(key);
        const title = checkout?.title ?? projectId;
        const machine = machines.get(environmentId);
        const connection = machine?.connection;
        const loading =
          !isReady || connection?.phase === "connecting" || connection?.phase === "reconnecting";
        const label =
          machine?.label ?? state.environments.get(environmentId)?.name ?? environmentId;
        return (
          <SettingsRow
            key={key}
            title={<span className="wrap-anywhere">{title}</span>}
            description={
              <span className="break-all">
                {label}
                {checkout ? " · " + checkout.workspaceRoot : !loading && gt` · Project unavailable`}
                {checkout?.archivedAt != null && gt` · Archived`}
                {connection &&
                  connection.phase !== "connected" &&
                  " · " + connectionStatusText(connection, messages)}
                {!connection && isReady && gt` · Offline`}
              </span>
            }
            control={
              <div className="flex flex-wrap items-center justify-end gap-1">
                {state.hello?.supportsProjectFileAccess && (
                  <ProjectAccessButton
                    key={JSON.stringify([space.id, environmentId, projectId])}
                    target={{ spaceId: space.id, environmentId, projectId }}
                    project={title}
                    machine={label}
                    disabled={busy || space.status !== "active"}
                  />
                )}
                {checkout && (
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={gt`Project settings for ${title}`}
                    onClick={() =>
                      void navigate({
                        to: "/settings/projects",
                        search: { project: checkout.projectKey, machine: environmentId },
                      })
                    }
                  >
                    <SettingsIcon />
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={gt`Unlink ${title}`}
                  disabled={busy}
                  onClick={() =>
                    void save(methods.spacesUnlinkProject, {
                      spaceId: space.id,
                      environmentId,
                      projectId,
                    })
                  }
                >
                  {gt`Unlink`}
                </Button>
              </div>
            }
          />
        );
      })}
    </SettingsSection>
  );
}

export function SpaceBoards({ space, busy, save }: SpaceControls) {
  const gt = useGT();
  const { state } = useEcho();
  const navigate = useNavigate();
  const boards = selectBoardsForScope(state, space.id);
  const [newTitle, setNewTitle] = useState("");
  const [edit, setEdit] = useState<{ id: string; title: string } | null>(null);
  if (boards.length === 0) {
    return (
      <SettingsSection title={gt`Boards`} id="space-boards">
        <SettingsRow
          title={gt`No boards yet`}
          description={gt`Choose the default board or start with a blank canvas.`}
          control={
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                void navigate({ to: "/echo/spaces/$spaceId", params: { spaceId: space.id } })
              }
            >
              {gt`Set up board`}
            </Button>
          }
        />
      </SettingsSection>
    );
  }
  const move = (from: number, to: number) => {
    const boardIds = boards.map((b) => b.id);
    boardIds.splice(to, 0, ...boardIds.splice(from, 1));
    void save(methods.boardsReorder, { spaceId: space.id, boardIds });
  };
  return (
    <SettingsSection
      title={gt`Boards`}
      id="space-boards"
      description={gt`The first board opens by default.`}
    >
      {boards.map((board, index) => (
        <SettingsRow
          key={board.id}
          title={
            <button
              type="button"
              className="wrap-anywhere text-start hover:underline"
              onClick={() =>
                void navigate({
                  to: "/echo/spaces/$spaceId/boards/$slug",
                  params: { spaceId: space.id, slug: board.slug },
                })
              }
            >
              {board.title}
            </button>
          }
          description={index === 0 ? gt`Default board` : undefined}
          control={
            edit?.id === board.id ? (
              <form
                className="flex min-w-0 items-center gap-2"
                onSubmit={async (event) => {
                  event.preventDefault();
                  if (
                    edit.title.trim() &&
                    (await save(methods.boardsRename, {
                      boardId: board.id,
                      title: edit.title.trim(),
                    }))
                  )
                    setEdit(null);
                }}
              >
                <Input
                  size="sm"
                  autoFocus
                  aria-label={gt`Board name`}
                  value={edit.title}
                  onChange={(e) => setEdit({ id: board.id, title: e.target.value })}
                />
                <Button
                  type="submit"
                  size="sm"
                  disabled={busy || !edit.title.trim()}
                >{gt`Save`}</Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setEdit(null)}
                >{gt`Cancel`}</Button>
              </form>
            ) : (
              <div className="flex flex-wrap gap-1">
                {index > 0 && (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => move(index, 0)}
                  >{gt`Make default`}</Button>
                )}
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setEdit({ id: board.id, title: board.title })}
                >{gt`Rename`}</Button>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Move ${board.title} up`}
                  disabled={busy || index === 0}
                  onClick={() => move(index, index - 1)}
                >
                  <ArrowUpIcon />
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Move ${board.title} down`}
                  disabled={busy || index === boards.length - 1}
                  onClick={() => move(index, index + 1)}
                >
                  <ArrowDownIcon />
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Delete ${board.title}`}
                  disabled={busy || isDefaultBoard(board)}
                  title={
                    isDefaultBoard(board) ? gt`The built-in board cannot be deleted.` : undefined
                  }
                  onClick={async () => {
                    if (
                      await requestConfirmDialog(
                        gt`Delete board “${board.title}” and its layout? Widgets remain in the library.`,
                      )
                    )
                      await save(methods.boardsDelete, { boardId: board.id });
                  }}
                >
                  <Trash2Icon />
                </Button>
              </div>
            )
          }
        />
      ))}
      <SettingsRow
        title={gt`New board`}
        control={
          <form
            className="flex min-w-0 items-center gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              const title = newTitle.trim();
              if (
                title &&
                (await save(methods.boardsCreate, {
                  spaceId: space.id,
                  title,
                  slug: dedupeBoardSlug(
                    title,
                    boards.map((b) => b.slug),
                  ),
                }))
              )
                setNewTitle("");
            }}
          >
            <Input
              size="sm"
              aria-label={gt`New board name`}
              placeholder={gt`Board name`}
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
            />
            <Button
              type="submit"
              size="sm"
              variant="outline"
              disabled={busy || !newTitle.trim()}
            >{gt`Create board`}</Button>
          </form>
        }
      />
    </SettingsSection>
  );
}
