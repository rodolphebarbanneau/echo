import type { EnvironmentId, ProjectId, ScopedProjectRef } from "@echo/contracts";
import { inferProjectTitleFromPath } from "@t3tools/client-runtime/state/projects";
import type { SidebarThreadShell } from "../sidebar/scope";
import { currentThreadProject } from "../sidebar/threadDestinations";
import type { AssignmentContext } from "../sidebar/useProjectAssignment";
import { useSpaceCommands } from "../sidebar/useSpaceCommands";
import {
  scopeProjectRef,
  type CommandPaletteActionItem,
  type CommandPaletteGroup,
  type CommandPaletteView,
  type SidebarProjectSnapshot,
} from "../t3";

const ADD_PROJECT_ENTRY_GROUP = "add-project";
const NEW_THREAD_IN_GROUP = "projects";

export function useCommandPaletteIntegration(input: {
  readonly threads: ReadonlyArray<Pick<SidebarThreadShell, "id" | "environmentId" | "projectId">>;
  readonly activeThread: Pick<ScopedProjectRef, "environmentId" | "projectId"> | null | undefined;
  readonly activeDraftThread:
    | Pick<ScopedProjectRef, "environmentId" | "projectId">
    | null
    | undefined;
  readonly projectGroups: readonly SidebarProjectSnapshot[];
  readonly context: AssignmentContext;
}) {
  const spaceCommands = useSpaceCommands(input.threads, input.projectGroups, input.context);
  const hasCurrentProject =
    currentThreadProject(
      { activeThread: input.activeThread, activeDraftThread: input.activeDraftThread },
      input.context.projects,
    ) !== null;

  function extraActionItems(
    addProjectAction: CommandPaletteActionItem,
    deferredQuery: string,
  ): Array<CommandPaletteActionItem> {
    return [
      spaceCommands.addProjectAction(addProjectAction),
      ...spaceCommands.actions,
      ...(deferredQuery.trim() ? spaceCommands.searchItems : []),
    ];
  }

  function resolveActiveGroups(options: {
    readonly currentView: CommandPaletteView | null;
    readonly baseGroups: ReadonlyArray<CommandPaletteGroup>;
    readonly addProjectEntryGroups: () => ReadonlyArray<CommandPaletteGroup>;
    readonly environments: ReadonlyArray<{
      readonly environmentId: EnvironmentId;
      readonly label: string;
    }>;
    readonly browse: (environmentId: EnvironmentId) => Promise<void>;
    readonly clone: (environmentId: EnvironmentId) => void;
    readonly create: (() => void) | null;
    readonly projectThreadItems: ReadonlyArray<CommandPaletteActionItem>;
    readonly addProjectAction: CommandPaletteActionItem;
  }): ReadonlyArray<CommandPaletteGroup> {
    const firstGroupValue = options.currentView?.groups[0]?.value;
    if (firstGroupValue === ADD_PROJECT_ENTRY_GROUP) {
      return spaceCommands.addProjectGroups(options.addProjectEntryGroups, options.environments, {
        browse: options.browse,
        clone: options.clone,
        create: options.create,
      });
    }
    if (firstGroupValue === NEW_THREAD_IN_GROUP) {
      return spaceCommands.threadGroups(options.projectThreadItems, options.addProjectAction);
    }
    return options.baseGroups;
  }

  async function tryLinkProject(
    environmentId: EnvironmentId,
    projectId: ProjectId,
    workspaceRoot: string,
    closeView: (accept?: () => void) => void,
  ): Promise<boolean> {
    const { spaceFolder } = spaceCommands;
    if (spaceFolder) {
      // Only the latest submission in the still-open native view can deliver a result.
      closeView(() => {
        const title = inferProjectTitleFromPath(workspaceRoot);
        spaceFolder.select({ environmentId, id: projectId, workspaceRoot, title });
      });
      return true;
    }
    if (
      await spaceCommands.linkAddedProject(scopeProjectRef(environmentId, projectId), workspaceRoot)
    ) {
      closeView();
      return true;
    }
    return false;
  }

  return {
    ...spaceCommands,
    extraActionItems,
    hasCurrentProject,
    resolveActiveGroups,
    tryLinkProject,
  };
}
