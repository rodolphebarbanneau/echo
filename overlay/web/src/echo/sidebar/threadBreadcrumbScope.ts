import { selectThreadSpaceId } from "@echo/client-runtime/state/spaces";
import type { EchoClientState } from "@echo/client-runtime/sync";
import type { EnvironmentId, ProjectId, ScopedThreadRef, Space, SpaceId } from "@echo/contracts";
import {
  filterThreadsForSpace,
  internalThreadPredicate,
  isInternalProject,
  resolveThreadSpaceId,
  type SidebarDraftRef,
  type SidebarT3Project,
  type SidebarThreadShell,
} from "./scope";

/** Match the sidebar even in a collapsed window, a draft or a direct thread link.
 * A missing Project during navigation must not borrow another machine's membership. */
export function resolveThreadBreadcrumbSpace(
  state: EchoClientState,
  thread: ScopedThreadRef,
  project: Pick<SidebarT3Project, "id" | "environmentId" | "isScratch"> | null | undefined,
  draftOwner?: SpaceId | null,
): Space | null {
  const id =
    draftOwner !== undefined &&
    project?.environmentId === thread.environmentId &&
    !project.isScratch
      ? draftOwner
      : resolveThreadSpaceId(state, { environmentId: thread.environmentId, id: thread.threadId });
  const space = id && state.spaces.get(id);
  return space && space.status === "active" ? space : null;
}

export type ThreadBreadcrumbProject = SidebarT3Project & { readonly id: ProjectId };

export interface ThreadBreadcrumbScope {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly spaceId: SpaceId | null;
}

/** The switcher follows the breadcrumb, even when the sidebar shows all Spaces.
 * A missing or archived owner must never broaden the picker to unrelated work. */
export function threadBreadcrumbScope(
  state: EchoClientState,
  thread: ScopedThreadRef,
  project: ThreadBreadcrumbProject | null,
  draftOwner?: SpaceId | null,
): ThreadBreadcrumbScope | null {
  if (
    !state.hydrated ||
    !project ||
    project.environmentId !== thread.environmentId ||
    project.archivedAt != null ||
    isInternalProject(project) ||
    internalThreadPredicate(state)({ environmentId: thread.environmentId, id: thread.threadId })
  ) {
    return null;
  }
  const spaceId =
    draftOwner === undefined
      ? selectThreadSpaceId(state, thread.environmentId, thread.threadId)
      : draftOwner;
  if (spaceId !== null && (project.isScratch || state.spaces.get(spaceId)?.status !== "active")) {
    return null;
  }
  return { environmentId: thread.environmentId, projectId: project.id, spaceId };
}

function sameProject(
  scope: ThreadBreadcrumbScope,
  thread: Pick<SidebarDraftRef, "environmentId" | "projectId">,
) {
  return thread.environmentId === scope.environmentId && thread.projectId === scope.projectId;
}

/** Input is T3's visible, searchable set (already excludes private child threads). */
export function threadBreadcrumbPeers<
  T extends Pick<
    SidebarThreadShell,
    "id" | "environmentId" | "projectId" | "deletedAt" | "updatedAt"
  >,
>(state: EchoClientState, scope: ThreadBreadcrumbScope, searchable: readonly T[]): T[] {
  return filterThreadsForSpace(
    state,
    searchable.filter((thread) => thread.deletedAt == null && sameProject(scope, thread)),
    scope.spaceId,
    false,
  ).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function matchesBreadcrumbDraft(
  scope: ThreadBreadcrumbScope,
  session: SidebarDraftRef,
  intent: (SidebarDraftRef & { readonly spaceId: SpaceId | null }) | undefined,
): boolean {
  return (
    !!intent &&
    intent.threadId === session.threadId &&
    sameProject(scope, session) &&
    sameProject(scope, intent) &&
    intent.spaceId === scope.spaceId
  );
}
