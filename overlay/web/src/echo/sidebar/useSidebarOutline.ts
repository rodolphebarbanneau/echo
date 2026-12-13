import type { Action, Goal, Space, SpaceId } from "@echo/contracts";
import { useSyncExternalStore } from "react";
import { useEcho } from "../EchoProvider";
import { useOrbitLayoutStore } from "../stores/useOrbitLayoutStore";
import { isSpaceScope, sidebarOutlineKey as key } from "../stores/spaceGroups";
import {
  decodeOutline,
  leafIds,
  mergePausedGoalOutlines,
  reconcileOutline,
  type Outline,
} from "./outline";

export type OutlineSection = "actions" | "spaces" | "goals";
const empty: Outline = [];
const listeners = new Set<() => void>();

function read() {
  const values = new Map<string, Outline>();
  try {
    const data: unknown = JSON.parse(window.localStorage.getItem(key) ?? "{}");
    if (data && typeof data === "object") {
      for (const [scope, value] of Object.entries(data)) {
        if (isSpaceScope(scope)) continue;
        const tree = decodeOutline(value);
        if (tree.length) values.set(scope, tree);
      }
      mergePausedGoalOutlines(values);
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
    // A Master not opened yet can still have an unmigrated Space outline.
    const stored = JSON.parse(window.localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
    const pending = Object.entries(stored).filter(([scope]) => isSpaceScope(scope));
    if (outlines.size || pending.length)
      window.localStorage.setItem(
        key,
        JSON.stringify(Object.fromEntries([...pending, ...outlines])),
      );
    else window.localStorage.removeItem(key);
  } catch {
    // The in-memory version remains authoritative for this window.
  }
  for (const notify of listeners) notify();
}

export function useSidebarOutline(spaceId: SpaceId | null, section: OutlineSection) {
  const { activeMasterEnvironmentId } = useEcho();
  const scope = JSON.stringify([activeMasterEnvironmentId, spaceId, section]);
  const local = useSyncExternalStore(subscribe, () => outlines.get(scope) ?? empty);
  const spaces = useOrbitLayoutStore((layout) =>
    section === "spaces" ? layout.spaceOutline : empty,
  );
  const setSpaceOutline = useOrbitLayoutStore((layout) => layout.setSpaceOutline);
  const saved = section === "spaces" ? spaces : local;
  function save(next: Outline) {
    if (!activeMasterEnvironmentId) return;
    if (section === "spaces") return setSpaceOutline(next, saved);
    if ((outlines.get(scope) ?? empty) !== saved) return;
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
  const { saved } = useSidebarOutline(spaceId, "goals");
  if (!goals.length) return goals;
  const open: Goal[] = [];
  const achieved: Goal[] = [];
  for (const goal of goals) (goal.status === "achieved" ? achieved : open).push(goal);
  return [...orderByOutline(open, saved), ...achieved];
}
