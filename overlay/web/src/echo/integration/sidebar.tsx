import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedProjectRef } from "@t3tools/contracts";
import { type MouseEvent as ReactMouseEvent, type RefObject } from "react";
import {
  activeRows as disclosedRows,
  hasNativeRequest,
  sidebarLineage,
} from "../sidebar/nativeRows";
import type { SidebarDraftRef, SidebarT3Project } from "../sidebar/scope";
import { SidebarSections } from "../sidebar/SidebarSections";
import { useSidebarDisclosure } from "../sidebar/sidebarDisclosure";
import { SidebarScopeButton, SpaceSwitcher } from "../sidebar/SpaceSwitcher";
import { currentThreadProject } from "../sidebar/threadDestinations";
import type { ThreadLines } from "../sidebar/threadMetadata";
import { threadRouteState } from "../sidebar/threadRouteState";
import { useSidebarScope, useThreadMetadata } from "../sidebar/useSidebarScope";
import { useSidebarSearch } from "../sidebar/useSidebarSearch";
import { useSidebarViewport } from "../sidebar/useSidebarViewport";
import { useThreadSpaceMenu } from "../sidebar/useThreadSpaceMenu";
import {
  cn,
  openCommandPalette,
  scopeProjectRef,
  shortcutLabelForCommand,
  T,
  useGT,
  type ResolvedKeybindingsConfig,
  type SidebarListItem,
  type SidebarProjectSnapshot,
  type SidebarSection,
} from "../t3";
import {
  discloseSidebarShelves,
  disclosedThreadsIn,
  pruneHiddenSelection,
  resolveNavigationThread,
  resolveScopedHistory,
  selectionIncludesAll,
  type EchoSidebarThreadsConfig,
} from "./sidebarThreads";
import { useScopedProjectFilterKeys } from "./spaceProjectScopes";

export {
  SidebarScopeButton,
  SidebarSections,
  SpaceSwitcher,
  discloseSidebarShelves,
  disclosedThreadsIn,
  hasNativeRequest,
  pruneHiddenSelection,
  resolveNavigationThread,
  resolveScopedHistory,
  selectionIncludesAll,
  useSidebarSearch,
  type EchoSidebarThreadsConfig,
};

export function useEchoSidebar(input: {
  readonly allThreads: readonly EnvironmentThreadShell[];
  readonly projects: readonly SidebarT3Project[];
  readonly projectGroups: readonly SidebarProjectSnapshot[];
  readonly clearSelection: () => void;
  readonly routeDraftThread: SidebarDraftRef | null | undefined;
  readonly dragState: {
    readonly contextDrag: boolean;
    readonly activeSection: SidebarSection;
  } | null;
  readonly boringSidebarEnabled: boolean;
}) {
  const gt = useGT();
  const spaceScope = useSidebarScope(
    input.allThreads,
    input.projects,
    input.clearSelection,
    input.routeDraftThread,
  );
  const { persistedProjectScopeKeys, setPersistedProjectScopeKeys } = useScopedProjectFilterKeys(
    spaceScope.projectFilterKey,
  );
  const threadSpaceMenu = useThreadSpaceMenu();
  const [disclosed, setDisclosed] = useSidebarDisclosure(spaceScope.spaceId, "active");
  const activeHeader = spaceScope.layout.activeDisclosure;
  const activeExpanded =
    !activeHeader ||
    disclosed ||
    (input.dragState !== null &&
      !input.dragState.contextDrag &&
      input.dragState.activeSection !== "working" &&
      !input.boringSidebarEnabled);
  const outsideSpaces = spaceScope.spaceId === null && !spaceScope.layout.showAll;
  const visibleGroups = spaceScope.folderGroups(input.projectGroups);
  const threadsConfig: EchoSidebarThreadsConfig = {
    activeExpanded,
    showWorking: spaceScope.layout.sections.includes("working"),
    assignmentFiltered: outsideSpaces || spaceScope.spaceId !== null,
    allThreads: spaceScope.allThreads,
  };

  function scopeThreads(
    resolvedProjectKeys: ReadonlySet<string> | null,
    delegated: ReadonlySet<string>,
  ) {
    const unavailableFilter = persistedProjectScopeKeys.length > 0 && resolvedProjectKeys === null;
    const chosenScopeProjectKeys = unavailableFilter ? new Set<string>() : resolvedProjectKeys;
    const threads = spaceScope.threadsFor(chosenScopeProjectKeys);
    const { eligible, delegated: delegatedUnderParent } = sidebarLineage(
      threads,
      chosenScopeProjectKeys,
      delegated,
    );
    const scopedRouteThreads =
      chosenScopeProjectKeys === null
        ? threads
        : threads.filter((thread) =>
            chosenScopeProjectKeys.has(`${thread.environmentId}:${thread.projectId}`),
          );
    return {
      unavailableFilter,
      chosenScopeProjectKeys,
      threads,
      eligible,
      delegatedUnderParent,
      scopedRouteThreads,
    };
  }

  function folderDestination(
    group: SidebarProjectSnapshot,
    target: {
      readonly environmentId: ScopedProjectRef["environmentId"];
      readonly id: ScopedProjectRef["projectId"];
    },
  ): ScopedProjectRef | undefined {
    const preferred = scopeProjectRef(target.environmentId, target.id);
    return spaceScope.isDestination(preferred)
      ? preferred
      : group.memberProjectRefs.find(spaceScope.isDestination);
  }

  function newThreadHeader(options: {
    readonly newThreadContext: {
      readonly activeThread?:
        | Pick<ScopedProjectRef, "environmentId" | "projectId">
        | null
        | undefined;
      readonly activeDraftThread?:
        | Pick<ScopedProjectRef, "environmentId" | "projectId">
        | null
        | undefined;
    };
    readonly keybindings: ResolvedKeybindingsConfig;
    readonly isMobile: boolean;
    readonly setOpenMobile: (open: boolean) => void;
    readonly handleNewThread: (projectRef: ScopedProjectRef) => Promise<unknown>;
  }) {
    const contextProject = currentThreadProject(options.newThreadContext, input.projects);
    const currentProject =
      contextProject && spaceScope.isDestination(contextProject) ? contextProject : null;
    return {
      onClick: (event?: ReactMouseEvent) => {
        if (options.isMobile) options.setOpenMobile(false);
        if (event?.shiftKey && currentProject) void options.handleNewThread(currentProject);
        else openCommandPalette({ open: "new-thread-in" });
      },
      shortcutLabel: shortcutLabelForCommand(options.keybindings, "chat.new"),
      showCurrentProjectHint: currentProject !== null,
    };
  }

  return {
    scope: spaceScope,
    spaceId: spaceScope.spaceId,
    layout: spaceScope.layout,
    hydrated: spaceScope.hydrated,
    allThreads: spaceScope.allThreads,
    persistedProjectScopeKeys,
    setPersistedProjectScopeKeys,
    threadSpaceMenu,
    disclosed,
    setDisclosed,
    activeHeader,
    activeExpanded,
    outsideSpaces,
    visibleGroups,
    threadsConfig,
    routeState: threadRouteState(spaceScope.spaceId),
    openAddProject: spaceScope.openAddProject,
    isDestination: spaceScope.isDestination,
    includesDraft: spaceScope.includesDraft,
    draftKeys: spaceScope.draftKeys,
    listKey: spaceScope.listKey,
    orderItems: spaceScope.orderItems,
    orderKeys: spaceScope.orderKeys,
    scopeThreads,
    folderDestination,
    newThreadHeader,
    canCreateInGroup: (group: SidebarProjectSnapshot) =>
      group.memberProjectRefs.some(spaceScope.isDestination),
    keepEmptyFolder: (
      group: SidebarProjectSnapshot,
      unavailableFilter: boolean,
      hasScopedGroups: boolean,
    ) =>
      !unavailableFilter &&
      spaceScope.includesGroup(group) &&
      (hasScopedGroups || (group.pinned && !group.archived)),
    requiredKeys: (threadByKey: ReadonlyMap<string, EnvironmentThreadShell>) =>
      new Set(
        [...threadByKey].filter(([, thread]) => hasNativeRequest(thread)).map(([key]) => key),
      ),
    canShowEmptyState: (unavailableFilter: boolean, hasScopedGroups: boolean) =>
      !unavailableFilter && (hasScopedGroups || !spaceScope.hasSpaceSections),
    hasActiveHeader: (activeCount: number, hasProjectFolders: boolean) =>
      activeHeader &&
      spaceScope.layout.sections.includes("active") &&
      (activeCount > 0 || hasProjectFolders),
    visibleActiveRows: (rows: readonly SidebarListItem[], visibleActiveKeys: ReadonlySet<string>) =>
      activeExpanded ? rows : disclosedRows(rows, visibleActiveKeys),
    activeShelfHeader: (count: number) => ({
      marker: "pinned-divider" as const,
      className: "mt-auto",
      label: gt({ context: "sidebar section" })`Active`,
      count,
      toggle: { expanded: disclosed, onToggle: () => setDisclosed(!disclosed) },
    }),
    shelfClassName: (
      section: "working" | "snoozed" | "settled",
      hasActiveHeader: boolean,
      workingCount: number,
      snoozedCount: number,
    ) =>
      cn(
        !hasActiveHeader &&
          spaceScope.firstShelf(workingCount, snoozedCount) === section &&
          "mt-auto",
      ),
    settledCountLabel: (
      settledCount: number,
      loadedCount: number,
      historyContinuation: boolean,
    ): number | string =>
      historyContinuation ? (loadedCount ? `${loadedCount}+` : "…") : settledCount,
  };
}

export function useEchoSidebarEffects(
  rowLayout: ThreadLines,
  scope: Pick<ReturnType<typeof useSidebarScope>, "allThreads" | "spaceId" | "listKey">,
  sidebarContentRef: RefObject<HTMLDivElement | null>,
  projectScopeKey: string | null,
  isSearchingThreads: boolean,
) {
  useSidebarViewport(sidebarContentRef, scope.listKey(projectScopeKey), isSearchingThreads);
  return useThreadMetadata(rowLayout, scope);
}

export function useProjectScopeTriggerProps(
  scopedProjectGroups: ReadonlyArray<{ readonly displayName: string }>,
  projectScopeKeys: readonly string[],
) {
  const gt = useGT();
  const description = scopedProjectGroups.length
    ? gt`Conversations and drafts in ${{
        projects: scopedProjectGroups.map((project) => project.displayName).join(", "),
      }}`
    : projectScopeKeys.length
      ? gt`Conversations and drafts in an unavailable project`
      : gt`Filter conversations and drafts by project`;
  return {
    "aria-description": description,
    className: projectScopeKeys.length ? "bg-sidebar-row-hover" : undefined,
    tooltip: description,
  };
}

export function EchoSidebarScopeStatus(props: {
  readonly unavailableFilter: boolean;
  readonly outsideSpaces: boolean;
  readonly onClearFilter: () => void;
}) {
  return (
    <>
      {props.unavailableFilter && (
        <button
          type="button"
          className="px-2 py-1 text-xs text-sidebar-muted-foreground hover:text-sidebar-foreground"
          onClick={props.onClearFilter}
        >
          <T>Project unavailable · Clear filter</T>
        </button>
      )}
      {props.outsideSpaces && (
        <span className="px-2 py-1 text-2xs text-sidebar-muted-foreground">
          <T>Outside Spaces</T>
        </span>
      )}
    </>
  );
}

export function EchoSearchFilterReset(props: {
  readonly show: boolean;
  readonly onClearFilter: () => void;
}) {
  if (!props.show) return null;
  return (
    <button
      type="button"
      className="mx-auto mt-2 block rounded-md px-2 py-1 hover:bg-sidebar-row-hover"
      onClick={props.onClearFilter}
    >
      <T>Show all projects</T>
    </button>
  );
}
