import type {
  Space,
  SpaceId,
  EnvironmentId,
  ManagedThread,
  ProjectId,
  SpaceProject,
  ThreadAssignment,
  ThreadId,
} from "@echo/contracts";
import { managedThreadKey, threadAssignmentKey, type EchoClientState } from "../sync/changeFeed.ts";

export function selectActiveSpaces(state: EchoClientState): ReadonlyArray<Space> {
  const out: Array<Space> = [];
  for (const space of state.spaces.values()) {
    if (space.status === "active") out.push(space);
  }
  return out.sort(
    (a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      a.position - b.position ||
      a.name.localeCompare(b.name),
  );
}

export function selectSpaceProjects(
  state: EchoClientState,
  spaceId: SpaceId,
): ReadonlyArray<SpaceProject> {
  return state.members.filter((m) => m.spaceId === spaceId);
}

export function selectSpaceForProject(
  state: EchoClientState,
  environmentId: EnvironmentId,
  projectId: ProjectId,
  preferredSpaceId?: SpaceId | null,
): Space | null {
  let single: Space | null = null;
  let ambiguous = false;
  for (const member of state.members) {
    if (member.project.environmentId !== environmentId || member.project.projectId !== projectId)
      continue;
    const space = state.spaces.get(member.spaceId);
    if (space?.status !== "active") continue;
    if (preferredSpaceId === space.id) return space;
    if (single && single.id !== space.id) ambiguous = true;
    single = space;
  }
  return ambiguous || preferredSpaceId ? null : single;
}

export function selectThreadAssignment(
  state: Pick<EchoClientState, "threadAssignments">,
  environmentId: string,
  threadId: string,
): ThreadAssignment | null {
  return state.threadAssignments.get(threadAssignmentKey(environmentId, threadId)) ?? null;
}

export function selectThreadSpaceId(
  state: Pick<EchoClientState, "threadAssignments">,
  environmentId: string,
  threadId: string,
): SpaceId | null {
  return selectThreadAssignment(state, environmentId, threadId)?.spaceId ?? null;
}

export function selectManagedThread(
  state: EchoClientState,
  environmentId: EnvironmentId,
  threadId: ThreadId,
): ManagedThread | null {
  return state.managedThreads.get(managedThreadKey(environmentId, threadId)) ?? null;
}
