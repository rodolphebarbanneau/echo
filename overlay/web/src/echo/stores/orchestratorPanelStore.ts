import type { WorkerTarget } from "../orchestrator/workerNavigation";
import { useSidebarScopeStore } from "./sidebarScopeStore";
import type { ActionId, EnvironmentId, SpaceId, ThreadId } from "@echo/contracts";
import { create } from "zustand";

export type ActionsSurfaceFilter = "all" | "open" | "snoozed" | "by_you" | "by_echo" | "dismissed";

export type OrchestratorRightSurface =
  | { readonly id: "workers"; readonly kind: "workers" }
  | { readonly id: "activity"; readonly kind: "activity" }
  | { readonly id: "side-chat"; readonly kind: "side-chat" }
  | { readonly id: `worker:${string}`; readonly kind: "worker"; readonly threadRef: WorkerTarget }
  | { readonly id: "actions"; readonly kind: "actions" }
  | { readonly id: "goals"; readonly kind: "goals" }
  | { readonly id: "history"; readonly kind: "history" }
  | { readonly id: `action:${ActionId}`; readonly kind: "action"; readonly actionId: ActionId };

interface OrchestratorScopePanelState {
  readonly open: boolean;
  readonly maximized: boolean;
  readonly surfaces: ReadonlyArray<OrchestratorRightSurface>;
  readonly activeSurfaceId: string | null;
  readonly actionsFilter: ActionsSurfaceFilter;
  readonly sideChatId?: ThreadId;
}

export const DEFAULT_SCOPE_PANEL_STATE: OrchestratorScopePanelState = {
  open: false,
  maximized: false,
  surfaces: [],
  activeSurfaceId: null,
  actionsFilter: "all",
};

/** Routes where the Echo Orchestrator is available (full-stage `/echo/orchestrator*`, floating board composer, or merged into thread right panel). */
export function isOrchestratorRouteAllowed(pathname: string): boolean {
  if (
    pathname === "/settings" ||
    pathname.startsWith("/settings/") ||
    pathname === "/pair" ||
    pathname.startsWith("/pair/") ||
    pathname === "/connect" ||
    pathname.startsWith("/connect/") ||
    pathname === "/connect-agent" ||
    pathname.startsWith("/connect-agent/") ||
    pathname === "/welcome" ||
    pathname.startsWith("/welcome/") ||
    pathname === "/usage" ||
    pathname.startsWith("/usage/")
  ) {
    return false;
  }
  return true;
}

/**
 * Returns true when `pathname` is a dedicated Echo route (`/echo/*` excluding `/echo/orbit*`).
 * Echo routes use a clean 2-column layout (sidebar + full stage) with NO permanent docked right-hand
 * Orchestrator rail. On worker thread routes (`/:env/:threadId`), Echo mounts inside T3's native
 * thread right panel as opt-in surfaces (`Orchestrator` and `Actions`).
 */
export function isStandaloneOrchestratorRoute(pathname: string): boolean {
  if (pathname === "/echo/orbit" || pathname.startsWith("/echo/orbit/")) {
    return false;
  }
  return pathname === "/echo" || pathname.startsWith("/echo/");
}

export function isFullStageOrchestratorRoute(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, "");
  return (
    normalized === "/echo/orchestrator" || /^\/echo\/spaces\/[^/]+\/orchestrator$/.test(normalized)
  );
}

function getScopePanel(
  panelsByScope: Readonly<Record<string, OrchestratorScopePanelState>>,
  scopeKey: string,
): OrchestratorScopePanelState {
  return Object.hasOwn(panelsByScope, scopeKey)
    ? (panelsByScope[scopeKey] ?? DEFAULT_SCOPE_PANEL_STATE)
    : DEFAULT_SCOPE_PANEL_STATE;
}

interface OrchestratorPanelState {
  readonly hostEnvironmentId: EnvironmentId | null;
  readonly bindHost: (hostEnvironmentId: EnvironmentId) => void;
  readonly draftPrompt: string | null;
  readonly draftSpaceId: SpaceId | null;
  readonly focusComposerNonce: number;
  /** Scope-keyed (`"root"` or `spaceId`) right-panel surfaces inside full-stage OrchestratorView. */
  readonly panelsByScope: Readonly<Record<string, OrchestratorScopePanelState>>;
  /** Stage a prompt for the selected Space without sending it. */
  readonly prefillPrompt: (prompt: string, spaceId?: SpaceId | null) => void;
  readonly clearDraftPrompt: () => void;
  /** Focuses the active orchestrator composer (triggered by `/`). */
  readonly requestFocusComposer: () => void;
  /** Opens the right panel for `scopeKey`, optionally activating/adding a specific surface and Actions filter. */
  readonly openScopePanel: (
    scopeKey: string,
    options?: {
      readonly surface?: OrchestratorRightSurface | undefined;
      readonly actionsFilter?: ActionsSurfaceFilter | undefined;
    },
  ) => void;
  readonly closeScopePanel: (scopeKey: string) => void;
  readonly toggleScopePanel: (scopeKey: string) => void;
  readonly activateScopeSurface: (scopeKey: string, surfaceId: string) => void;
  readonly openScopeActionDetail: (scopeKey: string, actionId: ActionId) => void;
  readonly closeScopeSurface: (scopeKey: string, surfaceId: string) => void;
  readonly setScopeMaximized: (scopeKey: string, maximized: boolean) => void;
  readonly openScopeSideChat: (scopeKey: string, id: ThreadId) => void;
  readonly pickSideChat: (scopeKey: string, id: ThreadId) => void;
  readonly setScopeActionsFilter: (scopeKey: string, filter: ActionsSurfaceFilter) => void;
}

export const useOrchestratorPanelStore = create<OrchestratorPanelState>((set, get) => ({
  hostEnvironmentId: null,
  bindHost: (hostEnvironmentId) => {
    set((state) => {
      if (state.hostEnvironmentId === hostEnvironmentId) return state;
      if (state.hostEnvironmentId === null) return { hostEnvironmentId };
      // Scope IDs, including "root", are local to a Master. Native drafts already
      // use scoped thread refs and must not be cleared when changing Masters.
      return { hostEnvironmentId, panelsByScope: {}, draftPrompt: null, draftSpaceId: null };
    });
  },
  draftPrompt: null,
  draftSpaceId: null,
  focusComposerNonce: 0,
  panelsByScope: {},
  prefillPrompt: (prompt, spaceId = useSidebarScopeStore.getState().activeSpaceId) => {
    set((s) => ({
      draftPrompt: prompt,
      draftSpaceId: spaceId,
      focusComposerNonce: s.focusComposerNonce + 1,
    }));
  },
  clearDraftPrompt: () => set({ draftPrompt: null, draftSpaceId: null }),
  requestFocusComposer: () => {
    set((s) => ({
      focusComposerNonce: s.focusComposerNonce + 1,
    }));
  },
  openScopePanel: (scopeKey, options) => {
    set((s) => {
      const current = getScopePanel(s.panelsByScope, scopeKey);
      let nextSurfaces = current.surfaces;
      let nextActiveId = current.activeSurfaceId;

      if (options?.surface) {
        const target = options.surface;
        const exists = nextSurfaces.some((item) => item.id === target.id);
        if (!exists) {
          nextSurfaces = [...nextSurfaces, target];
        }
        nextActiveId = target.id;
      } else if (
        nextSurfaces.length > 0 &&
        (!nextActiveId || !nextSurfaces.some((item) => item.id === nextActiveId))
      ) {
        nextActiveId = nextSurfaces[0]?.id ?? null;
      }

      return {
        panelsByScope: {
          ...s.panelsByScope,
          [scopeKey]: {
            ...current,
            open: true,
            surfaces: nextSurfaces,
            activeSurfaceId: nextActiveId,
            actionsFilter: options?.actionsFilter ?? current.actionsFilter,
          },
        },
      };
    });
  },
  closeScopePanel: (scopeKey) => {
    set((s) => {
      const current = getScopePanel(s.panelsByScope, scopeKey);
      return {
        panelsByScope: {
          ...s.panelsByScope,
          [scopeKey]: {
            ...current,
            open: false,
            maximized: false,
          },
        },
      };
    });
  },
  toggleScopePanel: (scopeKey) => {
    set((s) => {
      const current = getScopePanel(s.panelsByScope, scopeKey);
      const nextOpen = !current.open;
      return {
        panelsByScope: {
          ...s.panelsByScope,
          [scopeKey]: {
            ...current,
            open: nextOpen,
            maximized: nextOpen ? current.maximized : false,
          },
        },
      };
    });
  },
  activateScopeSurface: (scopeKey, surfaceId) => {
    set((s) => {
      const current = getScopePanel(s.panelsByScope, scopeKey);
      if (!current.surfaces.some((item) => item.id === surfaceId)) return s;
      return {
        panelsByScope: {
          ...s.panelsByScope,
          [scopeKey]: {
            ...current,
            open: true,
            activeSurfaceId: surfaceId,
          },
        },
      };
    });
  },
  openScopeActionDetail: (scopeKey, actionId) =>
    get().openScopePanel(scopeKey, {
      surface: { id: `action:${actionId}`, kind: "action", actionId },
    }),
  closeScopeSurface: (scopeKey, surfaceId) => {
    set((s) => {
      const current = getScopePanel(s.panelsByScope, scopeKey);
      const idx = current.surfaces.findIndex((item) => item.id === surfaceId);
      if (idx < 0) return s;
      const nextSurfaces = current.surfaces.filter((item) => item.id !== surfaceId);
      let nextActiveId = current.activeSurfaceId;
      if (nextActiveId === surfaceId) {
        nextActiveId = nextSurfaces[Math.max(0, idx - 1)]?.id ?? nextSurfaces[0]?.id ?? null;
      }
      return {
        panelsByScope: {
          ...s.panelsByScope,
          [scopeKey]: {
            ...current,
            open: nextSurfaces.length > 0 ? current.open : false,
            maximized: nextSurfaces.length > 0 ? current.maximized : false,
            surfaces: nextSurfaces,
            activeSurfaceId: nextActiveId,
          },
        },
      };
    });
  },
  setScopeMaximized: (scopeKey, maximized) => {
    set((s) => {
      const current = getScopePanel(s.panelsByScope, scopeKey);
      return {
        panelsByScope: {
          ...s.panelsByScope,
          [scopeKey]: {
            ...current,
            open: true,
            maximized,
          },
        },
      };
    });
  },
  openScopeSideChat: (scopeKey, sideChatId) => {
    get().pickSideChat(scopeKey, sideChatId);
    get().openScopePanel(scopeKey, { surface: { id: "side-chat", kind: "side-chat" } });
  },
  pickSideChat: (scopeKey, sideChatId) =>
    set((s) => ({
      panelsByScope: {
        ...s.panelsByScope,
        [scopeKey]: { ...getScopePanel(s.panelsByScope, scopeKey), sideChatId },
      },
    })),
  setScopeActionsFilter: (scopeKey, filter) => {
    set((s) => {
      const current = getScopePanel(s.panelsByScope, scopeKey);
      return {
        panelsByScope: {
          ...s.panelsByScope,
          [scopeKey]: {
            ...current,
            actionsFilter: filter,
          },
        },
      };
    });
  },
}));
