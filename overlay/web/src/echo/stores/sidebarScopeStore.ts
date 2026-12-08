import type { EchoProjectId } from "@echo/contracts";
import { create } from "zustand";

const SCOPE_STORAGE_KEY = "echo_sidebar_scope_project_id";

function readPersistedScope(): EchoProjectId | null {
  try {
    if (typeof window === "undefined") return null;
    const raw = window.sessionStorage?.getItem(SCOPE_STORAGE_KEY);
    return raw ? (raw as EchoProjectId) : null;
  } catch {
    return null;
  }
}

function persistScope(projectId: EchoProjectId | null): void {
  try {
    if (typeof window === "undefined") return;
    if (projectId === null) {
      window.sessionStorage?.removeItem(SCOPE_STORAGE_KEY);
    } else {
      window.sessionStorage?.setItem(SCOPE_STORAGE_KEY, projectId);
    }
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

export interface SidebarScopeState {
  readonly activeProjectId: EchoProjectId | null;
  readonly setActiveProjectId: (projectId: EchoProjectId | null) => void;
  readonly clearScope: () => void;
}

/**
 * Sticky Echo project scope for the sidebar & orchestrator panel.
 * Keeps the active project pinned when opening an Action (`/echo/actions/$actionId`),
 * Goal, or Thread belonging to a project, and resets cleanly back to Home when the user
 * clicks the Echo logo or "Home (all projects)".
 */
export const useSidebarScopeStore = create<SidebarScopeState>((set) => ({
  activeProjectId: readPersistedScope(),
  setActiveProjectId: (activeProjectId) => {
    persistScope(activeProjectId);
    set({ activeProjectId });
  },
  clearScope: () => {
    persistScope(null);
    set({ activeProjectId: null });
  },
}));
