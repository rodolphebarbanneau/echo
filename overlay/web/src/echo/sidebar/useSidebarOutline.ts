import type { Action, Goal, Space, SpaceId } from "@echo/contracts";
import { useSyncExternalStore } from "react";
import { useEcho } from "../EchoProvider";
import { decodeOutline, leafIds, reconcileOutline, type Outline } from "./outline";

export type OutlineSection = "actions" | "spaces" | "goals" | "paused";
const key = "echo.sidebar.outlines.v1";
const empty: Outline = [];
const listeners = new Set<() => void>();

function read() {
  const values = new Map<string, Outline>();
  try {
    const data: unknown = JSON.parse(window.localStorage.getItem(key) ?? "{}");
    if (data && typeof data === "object") {
      for (const [scope, value] of Object.entries(data)) {
        const tree = decodeOutline(value);
        if (tree.length) values.set(scope, tree);
      }
    }
  } catch {
    // Storage may be disabled or corrupt. The session can still arrange rows.
  }
  return values;
}

let outlines = read();
function refresh(event: StorageEvent) {
  if (event.key !== key && event.key !== null) return;
  outlines = read();
  for (const notify of listeners) notify();
}

function subscribe(notify: () => void) {
  if (!listeners.size) window.addEventListener("storage", refresh);
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
    if (!listeners.size) window.removeEventListener("storage", refresh);
  };
}

function persist() {
  try {
    if (outlines.size)
      window.localStorage.setItem(key, JSON.stringify(Object.fromEntries(outlines)));
    else window.localStorage.removeItem(key);
  } catch {
    // The in-memory version remains authoritative for this window.
  }
  for (const notify of listeners) notify();
}

export function resetSidebarOutlines() {
  outlines.clear();
  persist();
}

export function useHasSidebarOutlines() {
  return useSyncExternalStore(subscribe, () => outlines.size > 0);
}

export function useSidebarOutline(spaceId: SpaceId | null, section: OutlineSection) {
  const { activeMasterEnvironmentId } = useEcho();
  const scope = JSON.stringify([activeMasterEnvironmentId, spaceId, section]);
  const saved = useSyncExternalStore(subscribe, () => outlines.get(scope) ?? empty);
  function save(next: Outline) {
    if (!activeMasterEnvironmentId || (outlines.get(scope) ?? empty) !== saved) return;
    if (next.length) outlines.set(scope, next);
    else outlines.delete(scope);
    persist();
  }
  return { scope, saved, save };
}

function orderByOutline<T extends { readonly id: string }>(
  items: readonly T[],
  saved: Outline,
  pinned?: ReadonlySet<string>,
) {
  if (!saved.length || !items.length) return items;
  const byId = new Map(items.map((item) => [item.id, item]));
  return leafIds(reconcileOutline(saved, [...byId.keys()], pinned)).map((id) => byId.get(id)!);
}

/** A manual sidebar order is also the triage order. Narrower collections
 * intersect the workspace order without adding items to their queue. */
export function useOrderedActions(actions: readonly Action[], spaceId: SpaceId | null) {
  const { saved } = useSidebarOutline(spaceId, "actions");
  return orderByOutline(actions, saved);
}

export function useOrderedSpaces(spaces: readonly Space[]) {
  const { saved } = useSidebarOutline(null, "spaces");
  if (!saved.length) return spaces;
  const pinned = new Set<string>(spaces.filter((space) => space.pinned).map((space) => space.id));
  return orderByOutline(spaces, saved, pinned);
}

/** Include collapsed groups in the picker, in the same order as the sidebar. */
export function useOrderedGoals(goals: readonly Goal[], spaceId: SpaceId) {
  const active = useSidebarOutline(spaceId, "goals");
  const paused = useSidebarOutline(spaceId, "paused");
  if (!goals.length) return goals;
  const groups: Record<Goal["status"], Goal[]> = { active: [], paused: [], achieved: [] };
  for (const goal of goals) groups[goal.status].push(goal);
  return [
    ...orderByOutline(groups.active, active.saved),
    ...orderByOutline(groups.paused, paused.saved),
    ...groups.achieved,
  ];
}
