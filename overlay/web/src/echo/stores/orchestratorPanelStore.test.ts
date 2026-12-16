import type { ActionId, EnvironmentId, ThreadId } from "@echo/contracts";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_SCOPE_PANEL_STATE,
  isFullStageOrchestratorRoute,
  isOrchestratorRouteAllowed,
  isStandaloneOrchestratorRoute,
  useOrchestratorPanelStore,
} from "./orchestratorPanelStore";

describe("orchestratorPanelStore", () => {
  beforeEach(() => {
    useOrchestratorPanelStore.setState(useOrchestratorPanelStore.getInitialState(), true);
  });

  it("prefills prompts and increments focusComposerNonce", () => {
    const store = useOrchestratorPanelStore.getState();

    store.prefillPrompt("Summarize open Actions");
    expect(useOrchestratorPanelStore.getState().draftPrompt).toBe("Summarize open Actions");
    expect(useOrchestratorPanelStore.getState().focusComposerNonce).toBe(1);

    store.clearDraftPrompt();
    expect(useOrchestratorPanelStore.getState().draftPrompt).toBeNull();

    store.requestFocusComposer();
    expect(useOrchestratorPanelStore.getState().focusComposerNonce).toBe(2);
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

    const actionId = "act_42" as ActionId;
    store.openScopeActionDetail("root", actionId);
    store.openScopeActionDetail("root", actionId);
    const withPeer = useOrchestratorPanelStore.getState().panelsByScope.root!;
    expect(withPeer.actionsFilter).toBe("by_you");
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
    store.bindHost(first);
    store.openScopePanel("root", { surface: { id: "history", kind: "history" } });
    store.pickSideChat("root", "root-chat" as ThreadId);
    store.pickSideChat("space", "space-chat" as ThreadId);
    store.prefillPrompt("First Master draft", null);
    store.bindHost(first);
    const read = useOrchestratorPanelStore.getState;
    expect(read().panelsByScope.root?.activeSurfaceId).toBe("history");
    expect(read().draftPrompt).toBe("First Master draft");
    expect(read().panelsByScope.root?.sideChatId).toBe("root-chat");
    expect(read().panelsByScope.space?.sideChatId).toBe("space-chat");
    store.bindHost("other" as EnvironmentId);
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

  it("opens each requested side chat in the owning scope without replacing Action tabs", () => {
    const store = useOrchestratorPanelStore.getState();
    store.openScopeActionDetail("space", "request" as ActionId);
    store.openScopeSideChat("root", "root-chat" as ThreadId);
    store.openScopeSideChat("space", "first" as ThreadId);
    store.closeScopePanel("space");
    store.openScopeSideChat("space", "second" as ThreadId);
    const panels = useOrchestratorPanelStore.getState().panelsByScope;
    expect(panels.space?.surfaces.map((surface) => surface.id)).toEqual([
      "action:request",
      "side-chat",
    ]);
    expect(panels.space).toMatchObject({
      open: true,
      activeSurfaceId: "side-chat",
      sideChatId: "second",
    });
    expect(panels.root?.sideChatId).toBe("root-chat");
  });
});
