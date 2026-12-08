import type {
  EchoProject,
  EchoProjectId,
  EnvironmentId,
  ManagedThread,
  ProjectId,
  ProjectMember,
  ThreadId,
} from "@echo/contracts";
import { managedThreadKey, type EchoClientState } from "../sync/changeFeed.ts";

export function selectActiveProjects(state: EchoClientState): ReadonlyArray<EchoProject> {
  const out: Array<EchoProject> = [];
  for (const project of state.projects.values()) {
    if (project.status === "active") out.push(project);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function selectProjectMembers(
  state: EchoClientState,
  echoProjectId: EchoProjectId,
): ReadonlyArray<ProjectMember> {
  return state.members.filter((m) => m.echoProjectId === echoProjectId);
}

export function selectEchoProjectForT3Project(
  state: EchoClientState,
  environmentId: EnvironmentId,
  t3ProjectId: ProjectId,
): EchoProject | null {
  const member = state.members.find(
    (m) => m.environmentId === environmentId && m.t3ProjectId === t3ProjectId,
  );
  if (!member) return null;
  return state.projects.get(member.echoProjectId) ?? null;
}

export function selectManagedThread(
  state: EchoClientState,
  environmentId: EnvironmentId,
  threadId: ThreadId,
): ManagedThread | null {
  return state.managedThreads.get(managedThreadKey(environmentId, threadId)) ?? null;
}
