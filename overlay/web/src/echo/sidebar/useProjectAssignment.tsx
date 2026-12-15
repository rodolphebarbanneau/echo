import { ECHO_RPC_METHODS, type EnvironmentId, type ScopedProjectRef } from "@echo/contracts";
import { CheckIcon, FolderIcon, FolderPlusIcon, GitForkIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { connectionStatusText } from "@t3tools/client-runtime/connection";
import { useEcho } from "../EchoProvider";
import { normalizeWorkspacePathForCompare } from "./scope";
import {
  type CommandPaletteActionItem,
  type CommandPaletteGroup,
  type CommandPaletteOpenIntent,
  type CommandPaletteSubmenuItem,
  type CommandPaletteView,
  toastManager,
  useGT,
  useMessages,
} from "../t3";
import {
  assignmentTarget,
  projectChoices,
  isRegisteredMachine,
  type PickerEnvironment,
  type PickerProject,
  type PickerThread,
} from "./projectAssignments";

export interface AssignmentContext {
  readonly intent: CommandPaletteOpenIntent | null;
  readonly views: readonly { readonly view: CommandPaletteView }[];
  readonly projects: readonly PickerProject[];
  readonly environments: readonly PickerEnvironment[];
}

type Machine = Pick<PickerEnvironment, "environmentId" | "label">;
type Item = CommandPaletteActionItem | CommandPaletteSubmenuItem;

export function useProjectAssignment(context: AssignmentContext, threads: readonly PickerThread[]) {
  const gt = useGT();
  const messages = useMessages();
  const { state, mutate } = useEcho();
  // Native palette sessions are keyed. Capture the target once, including while closing.
  const [intent] = useState(context.intent);
  const spaceFolder = intent?.kind === "space-folder" ? intent.target : null;
  const target = assignmentTarget(intent, context.views);
  const space = target ? state.spaces.get(target) : null;
  const pickingProject = target !== null && context.views.length === 1;
  const choices =
    pickingProject && target
      ? projectChoices(state, target, context.projects, threads, context.environments)
      : [];

  async function linkAddedProject(ref: ScopedProjectRef, workspaceRoot: string) {
    if (target === null) return false;
    const { environmentId, projectId } = ref;
    if (
      state.members.some(
        (m) =>
          m.spaceId === target &&
          m.project.environmentId === environmentId &&
          m.project.projectId === projectId,
      )
    )
      return true;
    try {
      const project = context.projects.find(
        (p) => p.environmentId === environmentId && p.id === projectId,
      );
      const machine = context.environments.find((e) => e.environmentId === environmentId);
      const scratch = machine?.serverConfig?.scratchWorkspaceRoot;
      if (
        project?.isScratch ||
        (scratch &&
          normalizeWorkspacePathForCompare(workspaceRoot) ===
            normalizeWorkspacePathForCompare(scratch))
      ) {
        throw new Error(gt`Choose a Project outside the scratch workspace.`);
      }
      await mutate(ECHO_RPC_METHODS.spacesLinkProject, {
        spaceId: target,
        environmentId,
        projectId,
      });
      toastManager.add({
        type: "success",
        title: gt`Project linked to ${{ space: space?.name ?? target }}`,
      });
    } catch (reason) {
      toastManager.add({
        type: "error",
        title: gt`Could not link the Project`,
        description: reason instanceof Error ? reason.message : String(reason),
      });
    }
    // A failed link must not fall through and start a draft in this Project.
    return true;
  }

  function addProjectGroups(
    native: () => readonly CommandPaletteGroup[],
    machines: readonly Machine[],
    actions: {
      browse: (id: EnvironmentId) => Promise<void>;
      create: (() => void) | null;
      clone: (id: EnvironmentId) => void;
    },
  ): readonly CommandPaletteGroup[] {
    if (!target) return native();
    if (!space || space.status !== "active" || state.status !== "connected") {
      return [
        {
          value: "space-unavailable",
          label: gt`Add project`,
          items: [
            {
              kind: "action",
              value: "space-unavailable",
              title: gt`Space unavailable`,
              description: gt`Reconnect to an active Space to add Projects.`,
              icon: <FolderIcon className="size-4" />,
              disabled: true,
              searchTerms: [],
              run: async () => {},
            },
          ],
        },
      ];
    }
    const groups: CommandPaletteGroup[] = [];
    if (choices.length) {
      groups.push({
        value: "space-projects",
        label: gt`Add to ${{ space: space.name }}`,
        items: choices.map(
          ({ project, label, key, linked, connection, registered }): CommandPaletteActionItem => ({
            kind: "action",
            value: "link-project:" + key,
            title: project.title,
            description: (
              <span className="flex min-w-0 items-center gap-1" title={project.workspaceRoot}>
                <span className="max-w-[45%] shrink-0 truncate">{label}</span>
                <span>·</span>
                <span className="min-w-0 truncate text-start" dir="rtl">
                  <bdi dir="ltr">{project.workspaceRoot}</bdi>
                </span>
                {!registered ? (
                  <span className="shrink-0">{gt`Not in fleet`}</span>
                ) : (
                  connection?.phase !== "connected" && (
                    <span className="max-w-[40%] shrink-0 truncate">
                      {connection ? connectionStatusText(connection, messages) : gt`Offline`}
                    </span>
                  )
                )}
              </span>
            ),
            descriptionBelow: true,
            searchTerms: [project.title, project.workspaceRoot, label, project.environmentId],
            icon: <FolderIcon className="size-4" />,
            disabled: linked || connection?.phase !== "connected" || !registered,
            titleTrailingContent: linked && (
              <CheckIcon
                className="ml-auto size-4 shrink-0 text-foreground"
                aria-label={gt`Already linked`}
              />
            ),
            run: async () => {
              await linkAddedProject(
                { environmentId: project.environmentId, projectId: project.id },
                project.workspaceRoot,
              );
            },
          }),
        ),
      });
    }
    if (!machines.length) return [...groups, ...native()];

    function onMachine(
      action: "browse" | "clone",
      title: string,
      icon: Item["icon"],
      searchTerms: string[],
    ): Item {
      const value = "space-project:" + action;
      const run = async (id: EnvironmentId) => actions[action](id);
      const single = machines.length === 1 ? machines[0] : null;
      if (single) {
        return {
          kind: "action",
          value,
          title,
          icon,
          searchTerms,
          keepOpen: true,
          run: () => run(single.environmentId),
        };
      }
      return {
        kind: "submenu",
        value,
        title,
        searchTerms,
        icon,
        addonIcon: icon,
        groups: [
          {
            value: value + ":machines",
            label: gt`Choose a machine`,
            items: machines.map(({ environmentId, label }) => ({
              kind: "action",
              value: value + ":" + environmentId,
              title: label,
              searchTerms: [label, environmentId],
              icon,
              keepOpen: true,
              run: () => run(environmentId),
            })),
          },
        ],
      };
    }

    const items: Item[] = [
      onMachine("browse", gt`Open local folder…`, <FolderPlusIcon className="size-4" />, [
        "open",
        "directory",
        "local",
        "folder",
        "browse",
      ]),
    ];
    if (actions.create) {
      const create = actions.create;
      items.push({
        kind: "action",
        value: "space-project:create",
        title: gt`Create new project…`,
        icon: <PlusIcon className="size-4" />,
        searchTerms: ["new", "create", "project"],
        keepOpen: true,
        run: async () => create(),
      });
    }
    items.push(
      onMachine("clone", gt`Clone repository…`, <GitForkIcon className="size-4" />, [
        "clone",
        "git",
        "repository",
        "github",
        "gitlab",
        "url",
      ]),
    );
    groups.push({
      value: "space-project-import",
      label: choices.length ? gt`Create or import` : gt`Add to ${{ space: space.name }}`,
      items,
    });
    return groups;
  }

  // The native source list refreshes as provider discovery completes. The two
  // non-clone actions already live next to the existing Projects in the picker.
  function cloneSources(
    environmentId: EnvironmentId,
    items: readonly Item[],
  ): CommandPaletteGroup[] {
    const prefix = "action:add-project:" + environmentId + ":";
    return [
      {
        value: "sources:" + environmentId,
        label: gt`Clone repository`,
        items: items.filter(
          (item) => item.value !== prefix + "new" && item.value !== prefix + "local",
        ),
      },
    ];
  }

  return {
    spaceFolder,
    assigning: target !== null || spaceFolder !== null,
    allowsMachine: (id: EnvironmentId) =>
      spaceFolder
        ? spaceFolder.environmentId === id && isRegisteredMachine(state, id)
        : target === null || isRegisteredMachine(state, id),
    pickingProject,
    addProjectGroups,
    linkAddedProject,
    cloneSources,
  };
}
