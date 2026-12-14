import { threadAssignmentKey, type EchoClientState } from "@echo/client-runtime/sync";
import type { SpaceId } from "@echo/contracts";
import type { SidebarProjectSnapshot } from "../t3";
import { initialDraftOwner, type DraftIntent } from "./draftAssignment";
import {
  filterThreadsForSpace,
  indexSpaces,
  type SidebarT3Project,
  type SidebarThreadShell,
} from "./scope";
import { projectKey } from "./workspaces";

type Ref = { readonly environmentId: string; readonly projectId: string };

/** Thread assignment controls history. Project membership controls new work.
 * Native Project filters are always applied after workspace scoping. */
export function projectVisibility<T extends SidebarThreadShell>(
  state: EchoClientState,
  allThreads: readonly T[],
  projects: readonly SidebarT3Project[],
  spaceId: SpaceId | null,
  showAll: boolean,
  intents: readonly DraftIntent[] = [],
) {
  const index = indexSpaces(state);
  const scoped = filterThreadsForSpace(state, allThreads, spaceId, showAll);
  const history = new Set(
    spaceId === null ? [] : scoped.map((t) => projectKey(t.environmentId, t.projectId)),
  );
  const owners = new Map(
    intents.map((draft) => [
      threadAssignmentKey(draft.environmentId, draft.threadId),
      draft.spaceId,
    ]),
  );
  const isDestination = (ref: Ref) =>
    !state.otherWorkspaceHosts?.has(ref.environmentId) &&
    (spaceId === null || !!index.get(projectKey(ref.environmentId, ref.projectId))?.has(spaceId));
  const visible = (ref: Ref) =>
    isDestination(ref) || history.has(projectKey(ref.environmentId, ref.projectId));
  const includesProject = (p: Pick<SidebarT3Project, "id" | "environmentId">) =>
    visible({ environmentId: p.environmentId, projectId: p.id });
  const includesGroup = (group: Pick<SidebarProjectSnapshot, "memberProjectRefs">) =>
    group.memberProjectRefs.some(visible);
  return {
    isDestination,
    includesGroup,
    includesProject,
    threadsFor: (_scope: ReadonlySet<string> | null) => scoped,
    includesDraft: (draft: Ref & { readonly threadId: string }) => {
      if (state.otherWorkspaceHosts?.has(draft.environmentId)) return false;
      if (!spaceId && showAll) return true;
      const owner = owners.get(threadAssignmentKey(draft.environmentId, draft.threadId));
      const candidates = index.get(projectKey(draft.environmentId, draft.projectId));
      return (owner === undefined ? initialDraftOwner(candidates, null, false) : owner) === spaceId;
    },
    folderGroups: (groups: readonly SidebarProjectSnapshot[]) =>
      spaceId === null && !state.otherWorkspaceHosts?.size
        ? groups
        : groups.flatMap((group) => {
            const members = group.memberProjects.filter(includesProject);
            if (!members.length) return [];
            if (members.length === group.memberProjects.length) return [group];
            const labels = new Set(members.map((p) => p.environmentLabel));
            const remoteEnvironmentLabels = group.remoteEnvironmentLabels.filter((l) =>
              labels.has(l),
            );
            const hasRemote = remoteEnvironmentLabels.length > 0;
            const hasLocal = members.some(
              (m) => !m.environmentLabel || !remoteEnvironmentLabels.includes(m.environmentLabel),
            );
            return [
              {
                ...group,
                ...members[0],
                projectKey: group.projectKey,
                pinned: group.pinned,
                archived: group.archived,
                memberProjects: members,
                memberProjectRefs: group.memberProjectRefs.filter(visible),
                groupedProjectCount: members.length,
                remoteEnvironmentLabels,
                environmentPresence: hasRemote
                  ? hasLocal
                    ? "mixed"
                    : "remote-only"
                  : "local-only",
              } satisfies SidebarProjectSnapshot,
            ];
          }),
    draftKeys: (scope: ReadonlySet<string> | null) => {
      const keys = new Set<string>();
      for (const project of projects) {
        const key = `${project.environmentId}:${project.id}`;
        if ((!scope || scope.has(key)) && includesProject(project)) keys.add(key);
      }
      return keys;
    },
  };
}
