import type { SpaceId } from "@echo/contracts";
import { create } from "zustand";

const SCOPE_STORAGE_KEY = "echo_sidebar_scope_space_id";

/** Scope belongs to one tab. A saved Space selection takes precedence over its original project key. */
export function migrateTabScope(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
): string | null {
  const priorKey = "echo_sidebar_scope_project_id";
  const current = storage.getItem(SCOPE_STORAGE_KEY);
  const old = storage.getItem(priorKey);
  if (old && current === null) {
    storage.setItem(SCOPE_STORAGE_KEY, old);
    if (storage.getItem(SCOPE_STORAGE_KEY) !== old) return old;
  }
  if (old !== null) storage.removeItem(priorKey);
  return current ?? old;
}

function readPersistedScope(): SpaceId | null {
  try {
    if (typeof window === "undefined") return null;
    const raw = migrateTabScope(window.sessionStorage);
    return raw ? (raw as SpaceId) : null;
  } catch {
    return null;
  }
}

function persistScope(spaceId: SpaceId | null): void {
  try {
    if (typeof window === "undefined") return;
    if (spaceId === null) {
      window.sessionStorage?.removeItem(SCOPE_STORAGE_KEY);
    } else {
      window.sessionStorage?.setItem(SCOPE_STORAGE_KEY, spaceId);
    }
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

interface SidebarScopeState {
  readonly activeSpaceId: SpaceId | null;
  readonly setActiveSpaceId: (spaceId: SpaceId | null) => void;
  readonly clearScope: () => void;
}

/**
 * Sticky Space scope for the sidebar & orchestrator panel.
 * Keeps the active Space pinned when opening an Action (`/echo/actions/$actionId`),
 * Goal, or Thread belonging to a Space, and resets cleanly back to Root when the user
 * selects Echo.
 */
export const useSidebarScopeStore = create<SidebarScopeState>((set) => ({
  activeSpaceId: readPersistedScope(),
  setActiveSpaceId: (activeSpaceId) => {
    persistScope(activeSpaceId);
    set({ activeSpaceId });
  },
  clearScope: () => {
    persistScope(null);
    set({ activeSpaceId: null });
  },
}));
