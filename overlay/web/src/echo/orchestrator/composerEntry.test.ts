import type { EnvironmentId, SpaceId } from "@echo/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { useOrchestratorPanelStore } from "../stores/orchestratorPanelStore";
import { requestComposerEntry, takeComposerEntry } from "./composerEntry";
import { sessionKey } from "./threadSession";

const master = "master" as EnvironmentId;
const space = "studio" as SpaceId;
const key = sessionKey(master, space);

describe("Orchestrator composer handoff", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "window",
      Object.assign(new EventTarget(), {
        innerWidth: 981,
        matchMedia: (query: string) => ({
          matches: query === "(max-width: 980px)" && window.innerWidth <= 980,
        }),
        setTimeout: globalThis.setTimeout,
        clearTimeout: globalThis.clearTimeout,
      }),
    );
    useOrchestratorPanelStore.setState({ hostEnvironmentId: master, panelsByScope: {} });
  });

  afterEach(() => {
    window.dispatchEvent(new Event("blur"));
    vi.useRealTimers();
    vi.unstubAllGlobals();
    useOrchestratorPanelStore.setState(useOrchestratorPanelStore.getInitialState(), true);
  });

  it("only lets the destination in the selected workspace consume a gesture once", () => {
    requestComposerEntry(master, space, true);
    expect(takeComposerEntry(sessionKey(master, null))).toBeNull();
    expect(takeComposerEntry(sessionKey("elsewhere" as EnvironmentId, space))).toBeNull();
    expect(takeComposerEntry(key)?.voice).toBe(true);
    expect(takeComposerEntry(key)).toBeNull();
  });

  it.each(["blur", "pointerdown", "keydown", "popstate"])(
    "cancels delayed dictation on %s",
    (event) => {
      requestComposerEntry(master, space, true);
      window.dispatchEvent(new Event(event));
      expect(takeComposerEntry(key)).toBeNull();
    },
  );

  it("replaces a stale voice intent with plain focus and expires unused requests", () => {
    requestComposerEntry(master, space, true);
    requestComposerEntry(master, space);
    expect(takeComposerEntry(key)?.voice).toBe(false);
    requestComposerEntry(master, space, true);
    vi.advanceTimersByTime(6000);
    expect(takeComposerEntry(key)).toBeNull();
  });

  it("waits for the native speech probe only for voice, without renewing a gesture", () => {
    requestComposerEntry(master, space);
    expect(takeComposerEntry(key, true)?.voice).toBe(false);
    requestComposerEntry(master, space, true);
    expect(takeComposerEntry(key, true)).toBeNull();
    expect(takeComposerEntry(key, false)?.voice).toBe(true);
    expect(takeComposerEntry(key)).toBeNull();
    requestComposerEntry(master, space, true);
    vi.advanceTimersByTime(4500);
    expect(takeComposerEntry(key, true)).toBeNull();
    vi.advanceTimersByTime(501);
    expect(takeComposerEntry(key)).toBeNull();
  });

  it("reveals the editor without losing a docked panel's tabs", () => {
    const panels = useOrchestratorPanelStore.getState();
    panels.openScopePanel(space, { surface: { id: "goals", kind: "goals" } });
    panels.setScopeMaximized(space, true);
    requestComposerEntry(master, space);
    const panel = () => useOrchestratorPanelStore.getState().panelsByScope[space];
    expect(panel()).toMatchObject({ open: true, maximized: false, activeSurfaceId: "goals" });
    window.innerWidth = 980;
    requestComposerEntry(master, space);
    expect(panel()).toMatchObject({ open: false, activeSurfaceId: "goals" });
  });
});
