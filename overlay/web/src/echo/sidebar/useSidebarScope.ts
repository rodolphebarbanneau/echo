import { useLayoutEffect, useRef } from "react";
import { useEcho } from "../EchoProvider";
import { useEffectiveSpaceId } from "./useEffectiveSpaceId";
import { useDraftIntents } from "./draftAssignment";
import { useSidebarScopeStore } from "../stores/sidebarScopeStore";
import type { SidebarListItem, SidebarSection } from "../t3";
import { useSidebarPreferences } from "./useSidebarPreferences";
import { orderBySection, orderItems, sidebarLayout } from "./layout";
import { type SidebarT3Project, type SidebarDraftRef, type SidebarThreadShell } from "./scope";
import { threadMetadata, type ThreadLines } from "./threadMetadata";
import { openAddProject } from "./newThread";
import { projectVisibility } from "./projectVisibility";

export function useSidebarScope<T extends SidebarThreadShell>(
  allThreads: readonly T[],
  projects: readonly SidebarT3Project[],
  clearSelection: () => void,
  _draft: SidebarDraftRef | null | undefined,
) {
  const { state, activeHostEnvironmentId } = useEcho();
  const drafts = useDraftIntents((s) => s.drafts);
  const sticky = useSidebarScopeStore((s) => s.activeSpaceId);
  const setScope = useSidebarScopeStore((s) => s.setActiveSpaceId);
  const spaceId = useEffectiveSpaceId();
  const settings = useSidebarPreferences();
  const layout = sidebarLayout(settings, spaceId === null ? "root" : "space");

  const selectionKey = JSON.stringify([
    activeHostEnvironmentId,
    spaceId,
    layout.showAll,
    layout.sections,
  ]);
  const previous = useRef(selectionKey);

  // A native bulk action must never act on a selection left behind by a scope switch.
  useLayoutEffect(() => {
    if (previous.current !== selectionKey) clearSelection();
    previous.current = selectionKey;
    if (state.hydrated && sticky !== spaceId) setScope(spaceId);
  }, [clearSelection, previous, selectionKey, spaceId, state.hydrated, setScope, sticky]);

  const visibility = projectVisibility(
    state,
    allThreads,
    projects,
    spaceId,
    layout.showAll,
    Object.values(drafts).filter((d) => d.master === activeHostEnvironmentId),
  );
  return {
    ...visibility,
    hydrated: state.hydrated,
    projectFilterKey: spaceId === null ? null : JSON.stringify([activeHostEnvironmentId, spaceId]),
    openAddProject: () => openAddProject(spaceId),
    spaceId,
    layout,
    hasSpaceSections: layout.sections.some(
      (id) => id === "orchestrator" || id === "spaces" || id === "goals" || id === "actions",
    ),
    allThreads,
    listKey: (projectScope: string | null) =>
      JSON.stringify([activeHostEnvironmentId, spaceId, projectScope]),
    orderItems: (items: readonly SidebarListItem[]) => orderItems(layout.sections, items),
    orderKeys: (keys: readonly string[], sections: ReadonlyMap<string, SidebarSection>) =>
      orderBySection(layout.sections, keys, (key) => sections.get(key)),
    firstShelf: (working: number, snoozed: number) =>
      layout.sections.find(
        (id) =>
          id === "settled" ||
          (id === "working" && working > 0) ||
          (id === "snoozed" && snoozed > 0),
      ),
  };
}

// A hook boundary keeps the native row layout immutable for React Compiler. Passing it
// to a method on a changing scope object invalidates every memoized row on navigation.
export function useThreadMetadata(
  lines: ThreadLines,
  { allThreads, spaceId }: Pick<ReturnType<typeof useSidebarScope>, "allThreads" | "spaceId">,
) {
  const { state } = useEcho();
  return threadMetadata(state, allThreads, spaceId, lines);
}
