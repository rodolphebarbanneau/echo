import type { EnvironmentId, ThreadId } from "@echo/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  DEFAULT_SCOPE_PANEL_STATE,
  ORCHESTRATOR_PANEL_DEFAULT_WIDTH,
  ORCHESTRATOR_PANEL_MAX_WIDTH,
  ORCHESTRATOR_PANEL_MIN_WIDTH,
  ORCHESTRATOR_PANEL_OPEN_STORAGE_KEY,
  ORCHESTRATOR_PANEL_WIDTH_STORAGE_KEY,
  clampOrchestratorWidth,
  getOrchestratorMaxWidth,
  isFullStageOrchestratorRoute,
  isOrchestratorRouteAllowed,
  isStandaloneOrchestratorRoute,
  readPersistedOrchestratorOpen,
  useOrchestratorPanelStore,
} from "./orchestratorPanelStore";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe("orchestratorPanelStore", () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    const localStorage = createMemoryStorage();
    vi.stubGlobal("window", {
      localStorage,
      innerWidth: 1440,
      matchMedia: (query: string) => ({
        matches: query.includes("1280"),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    });

    useOrchestratorPanelStore.setState({
      masterEnvironmentId: null,
      open: false,
      mobileOpen: false,
      widthPx: ORCHESTRATOR_PANEL_DEFAULT_WIDTH,
      draftPrompt: null,
      focusComposerNonce: 0,
      panelsByScope: {},
    });
  });

  afterEach(() => {
    if (originalWindow === undefined) {
      vi.unstubAllGlobals();
    } else {
      vi.stubGlobal("window", originalWindow);
    }
  });

  it("defaults open to false and respects persisted localStorage preference", () => {
    expect(readPersistedOrchestratorOpen()).toBe(false);

    vi.stubGlobal("window", {
      localStorage: createMemoryStorage(),
      innerWidth: 1024,
      matchMedia: () => ({
        matches: false,
        media: "(min-width: 1280px)",
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    });
    expect(readPersistedOrchestratorOpen()).toBe(false);

    // Persisted preference wins when explicitly stored
    window.localStorage.setItem(ORCHESTRATOR_PANEL_OPEN_STORAGE_KEY, "true");
    expect(readPersistedOrchestratorOpen()).toBe(true);
    window.localStorage.setItem(ORCHESTRATOR_PANEL_OPEN_STORAGE_KEY, "false");
    expect(readPersistedOrchestratorOpen()).toBe(false);
  });

  it("clamps width dynamically to viewport space up to 1400px and supports resetWidth", () => {
    expect(ORCHESTRATOR_PANEL_MIN_WIDTH).toBe(340);
    expect(ORCHESTRATOR_PANEL_DEFAULT_WIDTH).toBe(420);
    expect(ORCHESTRATOR_PANEL_MAX_WIDTH).toBe(1400);

    // At 1440px viewport, max width is 1440 - 360 = 1080px
    expect(getOrchestratorMaxWidth(1440)).toBe(1080);
    expect(getOrchestratorMaxWidth(2560)).toBe(1400);

    expect(clampOrchestratorWidth(200)).toBe(340);
    expect(clampOrchestratorWidth(900)).toBe(900);
    expect(clampOrchestratorWidth(1500)).toBe(1080);
    expect(clampOrchestratorWidth(1500, 2560)).toBe(1400);
    expect(clampOrchestratorWidth(412.6)).toBe(413);
    expect(clampOrchestratorWidth(Number.NaN)).toBe(420);

    useOrchestratorPanelStore.getState().setWidthPx(250);
    expect(useOrchestratorPanelStore.getState().widthPx).toBe(340);
    expect(window.localStorage.getItem(ORCHESTRATOR_PANEL_WIDTH_STORAGE_KEY)).toBe("340");

    useOrchestratorPanelStore.getState().setWidthPx(860);
    expect(useOrchestratorPanelStore.getState().widthPx).toBe(860);

    useOrchestratorPanelStore.getState().setWidthPx(1600);
    expect(useOrchestratorPanelStore.getState().widthPx).toBe(1080);

    useOrchestratorPanelStore.getState().resetWidth();
    expect(useOrchestratorPanelStore.getState().widthPx).toBe(420);
    expect(window.localStorage.getItem(ORCHESTRATOR_PANEL_WIDTH_STORAGE_KEY)).toBe("420");
  });

  it("toggles open state, prefills prompt, and increments focusComposerNonce", () => {
    const store = useOrchestratorPanelStore.getState();

    store.toggle();
    expect(useOrchestratorPanelStore.getState().open).toBe(true);
    expect(window.localStorage.getItem(ORCHESTRATOR_PANEL_OPEN_STORAGE_KEY)).toBe("true");

    store.toggle();
    expect(useOrchestratorPanelStore.getState().open).toBe(false);
    expect(window.localStorage.getItem(ORCHESTRATOR_PANEL_OPEN_STORAGE_KEY)).toBe("false");

    store.prefillPrompt("Summarize open Actions");
    expect(useOrchestratorPanelStore.getState().draftPrompt).toBe("Summarize open Actions");
    expect(useOrchestratorPanelStore.getState().focusComposerNonce).toBe(1);

    store.clearDraftPrompt();
    expect(useOrchestratorPanelStore.getState().draftPrompt).toBeNull();

    store.requestFocusComposer();
    expect(useOrchestratorPanelStore.getState().focusComposerNonce).toBe(2);
  });

  it("keeps narrow-viewport sheet state isolated from desktop persisted open state", () => {
    useOrchestratorPanelStore.setState({ open: true, mobileOpen: false });
    vi.stubGlobal("window", {
      localStorage: createMemoryStorage(),
      innerWidth: 390,
      matchMedia: () => ({
        matches: false,
        media: "(min-width: 1280px)",
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    });

    // Mobile sheet starts closed even when desktop open was true
    expect(useOrchestratorPanelStore.getState().mobileOpen).toBe(false);
    useOrchestratorPanelStore.getState().toggle();
    expect(useOrchestratorPanelStore.getState().mobileOpen).toBe(true);
    expect(useOrchestratorPanelStore.getState().open).toBe(true);
    useOrchestratorPanelStore.getState().setMobileOpen(false);
    expect(useOrchestratorPanelStore.getState().mobileOpen).toBe(false);
  });

  it("allows Orchestrator on Echo and thread routes and hides it on settings, pairing, welcome, and usage routes", () => {
    expect(isOrchestratorRouteAllowed("/echo")).toBe(true);
    expect(isOrchestratorRouteAllowed("/echo/spaces/proj_1")).toBe(true);
    expect(isOrchestratorRouteAllowed("/echo/actions/act_1")).toBe(true);
    expect(isOrchestratorRouteAllowed("/echo/widgets")).toBe(true);
    expect(isOrchestratorRouteAllowed("/echo/widgets/handled_for_you")).toBe(true);
    expect(isOrchestratorRouteAllowed("/env_master/thr_1")).toBe(true);
    expect(isOrchestratorRouteAllowed("/draft/draft_1")).toBe(true);

    expect(isStandaloneOrchestratorRoute("/echo")).toBe(true);
    expect(isStandaloneOrchestratorRoute("/echo/spaces/proj_1")).toBe(true);
    expect(isStandaloneOrchestratorRoute("/echo/actions/act_1")).toBe(true);
    expect(isStandaloneOrchestratorRoute("/echo/orbit")).toBe(false);
    expect(isStandaloneOrchestratorRoute("/echo/orbit/spaces/proj_1")).toBe(false);
    expect(isStandaloneOrchestratorRoute("/echo/orbit/actions/act_1")).toBe(false);
    expect(isStandaloneOrchestratorRoute("/env_master/thr_1")).toBe(false);
    expect(isStandaloneOrchestratorRoute("/draft/draft_1")).toBe(false);
    expect(isStandaloneOrchestratorRoute("/settings/widgets")).toBe(false);

    expect(isOrchestratorRouteAllowed("/settings")).toBe(false);
    expect(isOrchestratorRouteAllowed("/settings/general")).toBe(false);
    expect(isOrchestratorRouteAllowed("/settings/connections")).toBe(false);
    expect(isOrchestratorRouteAllowed("/settings/widgets")).toBe(false);
    expect(isOrchestratorRouteAllowed("/settings/widgets/fip-radio")).toBe(false);
    expect(isOrchestratorRouteAllowed("/pair")).toBe(false);
    expect(isOrchestratorRouteAllowed("/pair/complete")).toBe(false);
    expect(isOrchestratorRouteAllowed("/connect")).toBe(false);
    expect(isOrchestratorRouteAllowed("/connect/abc")).toBe(false);
    expect(isOrchestratorRouteAllowed("/connect-agent")).toBe(false);
    expect(isOrchestratorRouteAllowed("/connect-agent/token")).toBe(false);
    expect(isOrchestratorRouteAllowed("/welcome")).toBe(false);
    expect(isOrchestratorRouteAllowed("/usage")).toBe(false);
    expect(isOrchestratorRouteAllowed("/usage/details")).toBe(false);

    expect(isFullStageOrchestratorRoute("/echo/orchestrator")).toBe(true);
    expect(isFullStageOrchestratorRoute("/echo/orchestrator/")).toBe(true);
    expect(isFullStageOrchestratorRoute("/echo/spaces/proj_1/orchestrator")).toBe(true);
    expect(isFullStageOrchestratorRoute("/echo")).toBe(false);
    expect(isFullStageOrchestratorRoute("/echo/orbit")).toBe(false);
  });

  it("manages scope-keyed right panel surfaces, peer Action detail tabs, and actions filters independently", () => {
    const store = useOrchestratorPanelStore.getState();

    expect(useOrchestratorPanelStore.getState().panelsByScope.root).toBeUndefined();
    expect(DEFAULT_SCOPE_PANEL_STATE.open).toBe(false);

    store.openScopePanel("root", {
      surface: { id: "actions", kind: "actions" },
      actionsFilter: "by_you",
    });
    const rootState = useOrchestratorPanelStore.getState().panelsByScope.root!;
    expect(rootState.open).toBe(true);
    expect(rootState.activeSurfaceId).toBe("actions");
    expect(rootState.actionsFilter).toBe("by_you");
    expect(rootState.surfaces.map((s) => s.id)).toEqual(["actions"]);

    store.openScopeActionDetail("root", "act_42" as never);
    const withPeer = useOrchestratorPanelStore.getState().panelsByScope.root!;
    expect(withPeer.activeSurfaceId).toBe("action:act_42");
    expect(withPeer.surfaces.map((s) => s.id)).toEqual(["actions", "action:act_42"]);

    store.setScopeMaximized("root", true);
    expect(useOrchestratorPanelStore.getState().panelsByScope.root!.maximized).toBe(true);

    // Closing the peer Action tab falls back cleanly to Actions tab
    store.closeScopeSurface("root", "action:act_42");
    const afterClosePeer = useOrchestratorPanelStore.getState().panelsByScope.root!;
    expect(afterClosePeer.open).toBe(true);
    expect(afterClosePeer.activeSurfaceId).toBe("actions");
    expect(afterClosePeer.surfaces.map((s) => s.id)).toEqual(["actions"]);

    // Closing the last surface closes the panel cleanly
    store.closeScopeSurface("root", "actions");
    expect(useOrchestratorPanelStore.getState().panelsByScope.root!.open).toBe(false);
    expect(useOrchestratorPanelStore.getState().panelsByScope.root!.maximized).toBe(false);

    // Other scopes remain independent — toggling an empty scope opens the surface launcher without auto-adding tabs
    store.toggleScopePanel("proj_1");
    expect(useOrchestratorPanelStore.getState().panelsByScope.proj_1?.open).toBe(true);
    expect(useOrchestratorPanelStore.getState().panelsByScope.proj_1?.surfaces).toEqual([]);
    expect(useOrchestratorPanelStore.getState().panelsByScope.proj_1?.activeSurfaceId).toBeNull();
    expect(useOrchestratorPanelStore.getState().panelsByScope.root?.open).toBe(false);
  });

  it("retains panel state and prefills on reconnect but clears them on a confirmed change of Master", () => {
    const store = useOrchestratorPanelStore.getState();
    const first = "first" as EnvironmentId;
    store.bindMaster(first);
    store.openScopePanel("root", { surface: { id: "history", kind: "history" } });
    store.pickSideChat("root", "root-chat" as ThreadId);
    store.pickSideChat("space", "space-chat" as ThreadId);
    store.prefillPrompt("First Master draft", null);
    store.bindMaster(first);
    const read = useOrchestratorPanelStore.getState;
    expect(read().panelsByScope.root?.activeSurfaceId).toBe("history");
    expect(read().draftPrompt).toBe("First Master draft");
    expect(read().panelsByScope.root?.sideChatId).toBe("root-chat");
    expect(read().panelsByScope.space?.sideChatId).toBe("space-chat");
    store.bindMaster("other" as EnvironmentId);
    expect(read().panelsByScope).toEqual({});
    expect(read().draftPrompt).toBeNull();
    expect(read().draftSpaceId).toBeNull();
  });

  it("keeps History independent per scope, with one tab per scope and no draft changes", () => {
    const store = useOrchestratorPanelStore.getState();
    const history = { id: "history", kind: "history" } as const;
    store.prefillPrompt("Keep this draft", null);
    store.openScopePanel("root", {
      surface: { id: "actions", kind: "actions" },
      actionsFilter: "snoozed",
    });
    store.openScopePanel("space", { surface: history });
    store.openScopePanel("root", { surface: history });
    store.openScopePanel("root", { surface: history });
    const panels = () => useOrchestratorPanelStore.getState().panelsByScope;
    expect(panels().root?.surfaces.map((s) => s.id)).toEqual(["actions", "history"]);
    expect(panels().root?.activeSurfaceId).toBe("history");
    store.closeScopeSurface("root", "history");
    expect(panels().root?.activeSurfaceId).toBe("actions");
    expect(panels().root?.actionsFilter).toBe("snoozed");
    expect(panels().space?.activeSurfaceId).toBe("history");
    store.closeScopePanel("space");
    expect(panels().space?.open).toBe(false);
    expect(useOrchestratorPanelStore.getState().draftPrompt).toBe("Keep this draft");
  });
});
