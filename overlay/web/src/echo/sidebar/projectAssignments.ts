import type { EchoClientState } from "@echo/client-runtime/sync";
import { selectSpaceProjects } from "@echo/client-runtime/state/spaces";
import type { EnvironmentId, ProjectId, SpaceId } from "@echo/contracts";
import type { EnvironmentConnectionPresentation } from "@t3tools/client-runtime/connection";
import type { CommandPaletteOpenIntent, CommandPaletteView } from "../t3";
import { filterWorkT3Projects, type SidebarT3Project, type SidebarThreadShell } from "./scope";
import { projectKey } from "./workspaces";

export type PickerEnvironment = {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connection: EnvironmentConnectionPresentation;
  readonly serverConfig?: { readonly scratchWorkspaceRoot?: string | null } | null | undefined;
};

export type PickerProject = SidebarT3Project & { environmentId: EnvironmentId; id: ProjectId };
export type PickerThread = Pick<SidebarThreadShell, "id" | "environmentId" | "projectId">;

/** Backing out to the root palette ends the assignment, even during the same session. */
export function assignmentTarget(
  intent: CommandPaletteOpenIntent | null,
  views: readonly { readonly view: CommandPaletteView }[],
): SpaceId | null {
  return intent?.kind === "add-project" &&
    !intent.draftId &&
    views[0]?.view.groups[0]?.value === "add-project"
    ? (intent.spaceId ?? null)
    : null;
}

/** The Space RPC needs an environment known to this Master, even when T3 can connect directly. */
export function isRegisteredMachine(state: EchoClientState, id: EnvironmentId) {
  const machine = state.environments.get(id);
  return !!machine && machine.status !== "removed";
}

export function projectChoices(
  state: EchoClientState,
  spaceId: SpaceId,
  projects: readonly PickerProject[],
  threads: readonly PickerThread[],
  environments: readonly PickerEnvironment[],
) {
  const machines = new Map(environments.map((e) => [e.environmentId, e]));
  const scratch = new Map<string, string>();
  for (const env of environments) {
    const path = env.serverConfig?.scratchWorkspaceRoot;
    if (path) scratch.set(env.environmentId, path);
  }
  const members = new Set(
    selectSpaceProjects(state, spaceId).map(({ project }) =>
      projectKey(project.environmentId, project.projectId),
    ),
  );
  return filterWorkT3Projects(state, projects, threads, scratch)
    .map((project) => {
      const { environmentId, id } = project;
      const key = projectKey(environmentId, id);
      const machine = machines.get(environmentId);
      return {
        key,
        project,
        linked: members.has(key),
        label: machine?.label ?? state.environments.get(environmentId)?.name ?? environmentId,
        registered: isRegisteredMachine(state, environmentId),
        connection: machine?.connection,
      };
    })
    .sort(
      (a, b) =>
        a.project.title.localeCompare(b.project.title) ||
        a.label.localeCompare(b.label) ||
        a.project.workspaceRoot.localeCompare(b.project.workspaceRoot),
    );
}
