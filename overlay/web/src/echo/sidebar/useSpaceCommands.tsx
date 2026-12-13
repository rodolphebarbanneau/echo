import { selectActiveSpaces, selectSpaceProjects } from "@echo/client-runtime/state/spaces";
import { useNavigate } from "@tanstack/react-router";
import { BrainIcon, AlarmClockIcon, Settings2Icon } from "lucide-react";
import type { MouseEventHandler, RefObject } from "react";
import { openAddProject } from "./newThread";
import { useProjectAssignment, type AssignmentContext } from "./useProjectAssignment";
import { projectKey } from "./workspaces";
import { useEcho } from "../EchoProvider";
import { SpaceIcon } from "../components/SpaceIcon";
import { useShownWorkspacePathname } from "../routes/EchoRouteView";
import { useEffectiveSpaceId } from "./useEffectiveSpaceId";
import { useOrchestratorPanelStore } from "../stores/orchestratorPanelStore";
import {
  type CommandPaletteActionItem,
  type CommandPaletteGroup,
  type CommandPaletteSubmenuItem,
  type SidebarProjectSnapshot,
  useGT,
} from "../t3";
import { type SidebarDraftRef, type SidebarThreadShell } from "./scope";
import {
  linkedDestinations,
  partitionDestinations,
  splitProjectGroups,
} from "./threadDestinations";

/** Pinning uses the original native group even for checkouts split by Space membership. */
function indexPinGroups(projectGroups: readonly SidebarProjectSnapshot[]) {
  const groups = new Map<string, SidebarProjectSnapshot>();
  for (const group of projectGroups) {
    for (const ref of group.memberProjectRefs) {
      groups.set(projectKey(ref.environmentId, ref.projectId), group);
    }
  }
  return groups;
}

/** The native palette owns focus, ranking, keyboard shortcuts,
 * environment selection, checkout preferences, pinning and the actual draft lifecycle. */
export function useSpaceCommands(
  threads: ReadonlyArray<Pick<SidebarThreadShell, "id" | "environmentId" | "projectId">>,
  _draft: SidebarDraftRef | null | undefined,
  projectGroups: readonly SidebarProjectSnapshot[],
  context: AssignmentContext,
) {
  const assignment = useProjectAssignment(context, threads);
  const pinGroups = indexPinGroups(projectGroups);
  const gt = useGT();
  const { state } = useEcho();
  const { modalOpen } = useShownWorkspacePathname();
  const spaceId = useEffectiveSpaceId();
  const space = spaceId === null ? null : state.spaces.get(spaceId);
  const linked =
    spaceId === null
      ? null
      : linkedDestinations(selectSpaceProjects(state, spaceId).map((entry) => entry.project));
  const navigate = useNavigate();

  // Base UI already points at the first result when T3 clears its visible highlight
  // on submenu entry or search. Moving onto that same row emits no highlight change.
  function initialHover(
    cleared: RefObject<boolean>,
    first: string | undefined,
    highlight: (value: string) => void,
  ): MouseEventHandler<HTMLElement> | undefined {
    if (!context.views.length || !first) return;
    return ({ target }) => {
      if (!cleared.current || !(target instanceof Element)) return;
      if (!target.closest('[data-slot="command-item"][data-highlighted]')) return;
      cleared.current = false;
      highlight(first);
    };
  }

  const settings: CommandPaletteActionItem = {
    kind: "action",
    value: "action:space-settings",
    title: gt`Space settings`,
    searchTerms: ["spaces", "configure", "settings", "projects", space?.name ?? ""],
    icon: <Settings2Icon className="size-4" />,
    run: () => navigate({ to: "/settings/spaces", search: spaceId ? { spaceId } : {} }),
  };
  const orchestrator: CommandPaletteActionItem = {
    kind: "action",
    value: "new-thread-in:orchestrator",
    title: gt`Orchestrator`,
    description: space
      ? gt`Coordinate work in ${{ space: space.name }}`
      : spaceId === null
        ? gt`Coordinate work across your Spaces`
        : gt`Open Space conversation`,
    searchTerms: ["orchestrator", "conversation", "coordinate", space?.name ?? ""],
    icon: <BrainIcon className="size-4" />,
    run: () =>
      spaceId === null
        ? navigate({ to: "/echo/orchestrator" })
        : navigate({ to: "/echo/spaces/$spaceId/orchestrator", params: { spaceId } }),
  };
  const searchItems = selectActiveSpaces(state).map((entry): CommandPaletteActionItem => ({
    kind: "action",
    value: `space:${entry.id}`,
    title: entry.name,
    description: gt`Open Space`,
    icon: <SpaceIcon space={entry} size={16} />,
    searchTerms: ["space", entry.name, entry.description],
    run: () => navigate({ to: "/echo/spaces/$spaceId", params: { spaceId: entry.id } }),
  }));

  const addProjectAction = (native: CommandPaletteActionItem): CommandPaletteActionItem =>
    !spaceId || modalOpen
      ? native
      : {
          ...native,
          searchTerms: [...native.searchTerms, "link", space?.name ?? ""],
          description: space?.name,
          run: async () => openAddProject(spaceId),
        };

  const threadGroups = (
    items: readonly CommandPaletteActionItem[],
    addProject: CommandPaletteActionItem,
  ): CommandPaletteGroup[] => {
    const { conversations, projects } = partitionDestinations(items, orchestrator, linked);
    const options: Array<CommandPaletteActionItem | CommandPaletteSubmenuItem> = [];
    options.push(addProjectAction(addProject));
    const groups: CommandPaletteGroup[] = [
      { value: "conversation", label: gt`New thread`, items: conversations },
    ];
    if (projects.length) {
      groups.push({
        value: "projects",
        label: spaceId === null ? gt`Projects` : gt`Linked projects`,
        items: projects,
      });
    }
    groups.push({ value: "project-options", label: gt`More`, items: options });
    return groups;
  };

  return {
    ...assignment,
    initialHover,
    addProjectAction,
    actions: [
      settings,
      {
        kind: "action",
        value: "action:snoozed-actions",
        title: gt`Snoozed actions`,
        icon: <AlarmClockIcon className="size-4" />,
        searchTerms: ["snooze", "actions", space?.name ?? ""],
        run: () => {
          useOrchestratorPanelStore.getState().openScopePanel(spaceId ?? "root", {
            surface: { id: "actions", kind: "actions" },
            actionsFilter: "snoozed",
          });
          return orchestrator.run();
        },
      } satisfies CommandPaletteActionItem,
    ],
    pinGroup: (project: { environmentId: string; id: string }) =>
      pinGroups.get(projectKey(project.environmentId, project.id)),
    searchItems,
    splitGroups: (groups: readonly SidebarProjectSnapshot[]) => splitProjectGroups(groups, linked),
    threadGroups,
  };
}
