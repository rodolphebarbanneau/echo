import type { EnvironmentId, ProjectId, ScopedProjectRef } from "@echo/contracts";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { SidebarProjectSnapshot } from "../t3";
import { isInternalProject } from "./internalProjects";
import type { SidebarT3Project } from "./scope";

/** Shift-click and "New in current project" are only shortcuts for a real current context.
 * Native last-used defaults can point to an unrelated project on a Space board. */
export function currentThreadProject(
  context: {
    readonly activeThread?:
      | Pick<ScopedProjectRef, "environmentId" | "projectId">
      | null
      | undefined;
    readonly activeDraftThread?:
      | Pick<ScopedProjectRef, "environmentId" | "projectId">
      | null
      | undefined;
  },
  projects: readonly SidebarT3Project[],
): ScopedProjectRef | null {
  const target = context.activeThread ?? context.activeDraftThread;
  if (!target) return null;
  const project = projects.find(
    (item) => item.environmentId === target.environmentId && item.id === target.projectId,
  );
  return project && project.archivedAt == null && !isInternalProject(project)
    ? scopeProjectRef(target.environmentId, target.projectId)
    : null;
}

function itemKey(environmentId: EnvironmentId, projectId: ProjectId) {
  return `new-thread-in:${environmentId}:${projectId}`;
}

export function linkedDestinations(refs: readonly ScopedProjectRef[]) {
  return new Set(refs.map((ref) => itemKey(ref.environmentId, ref.projectId)));
}

/** Preserve native grouping within a scope. A grouped project can have both linked and
 * unlinked checkouts, and the native preferred checkout must never cross that boundary. */
export function splitProjectGroups(
  groups: readonly SidebarProjectSnapshot[],
  linked: ReadonlySet<string> | null,
): readonly SidebarProjectSnapshot[] {
  if (!linked) return groups;
  return groups.flatMap((group) => {
    const isLinked = (environmentId: EnvironmentId, projectId: ProjectId) =>
      linked.has(itemKey(environmentId, projectId));
    const selected = group.memberProjects.filter((p) => isLinked(p.environmentId, p.id));
    if (selected.length === 0 || selected.length === group.memberProjects.length) return [group];
    return [true, false].map((included) => ({
      ...group,
      projectKey: JSON.stringify([group.projectKey, included]),
      memberProjects: group.memberProjects.filter(
        (p) => isLinked(p.environmentId, p.id) === included,
      ),
      memberProjectRefs: group.memberProjectRefs.filter(
        (ref) => isLinked(ref.environmentId, ref.projectId) === included,
      ),
    }));
  });
}

/** Keep scratch independent from any project, including a project currently pinned first. */
export function partitionDestinations<T extends { readonly value: string }>(
  items: readonly T[],
  orchestrator: T,
  linked: ReadonlySet<string> | null,
) {
  const scratch: T[] = [];
  const projects: T[] = [];
  const others: T[] = [];
  for (const item of items) {
    if (item.value === "new-thread-in:no-project") scratch.push(item);
    else if (!linked || linked.has(item.value)) projects.push(item);
    else others.push(item);
  }
  return { conversations: [orchestrator, ...scratch], projects, others };
}
