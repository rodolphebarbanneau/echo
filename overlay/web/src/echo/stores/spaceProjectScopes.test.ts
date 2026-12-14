import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  SPACE_PROJECT_SCOPES_KEY,
  readPersistedSpaceProjectScopes,
  sanitizeSpaceProjectScopes,
  useSpaceProjectScopesStore,
} from "./spaceProjectScopes";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
}

describe("spaceProjectScopes", () => {
  beforeEach(() => {
    useSpaceProjectScopesStore.getState().replaceScopes({});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does not revive cleared filters or modify native settings after an upgrade", () => {
    const native = JSON.stringify({
      sidebarProjectScopeKeys: ["root"],
      spaceProjectScopes: { one: ["a"] },
    });
    const storage = memoryStorage({ "t3code:ui-state:v1": native });
    vi.stubGlobal("window", { localStorage: storage });
    const store = useSpaceProjectScopesStore.getState();
    store.replaceScopes(readPersistedSpaceProjectScopes());
    expect(useSpaceProjectScopesStore.getState().scopes).toEqual({ one: ["a"] });
    store.setScopeKeys("one", []);
    expect(readPersistedSpaceProjectScopes()).toEqual({});
    expect(storage.getItem("t3code:ui-state:v1")).toBe(native);
  });

  it("sanitizes per-Space project scope arrays and drops empty entries", () => {
    expect(
      sanitizeSpaceProjectScopes({
        one: ["a", "offline", "a", "", 42],
        two: ["b"],
        empty: [],
        "": ["ignored"],
      }),
    ).toEqual({
      one: ["a", "offline"],
      two: ["b"],
    });
  });

  it("migrates legacy spaceProjectScopes from t3code:ui-state:v1 when Echo storage is absent", () => {
    const storage = memoryStorage({
      "t3code:ui-state:v1": JSON.stringify({
        sidebarProjectScopeKeys: ["root-only"],
        spaceProjectScopes: { one: ["a", "offline"], two: ["b"] },
      }),
    });
    expect(readPersistedSpaceProjectScopes(storage)).toEqual({
      one: ["a", "offline"],
      two: ["b"],
    });
  });

  it("prefers Echo storage over legacy t3code:ui-state:v1 once saved", () => {
    const storage = memoryStorage({
      [SPACE_PROJECT_SCOPES_KEY]: JSON.stringify({ one: ["fresh"] }),
      "t3code:ui-state:v1": JSON.stringify({
        spaceProjectScopes: { one: ["stale"], two: ["old"] },
      }),
    });
    expect(readPersistedSpaceProjectScopes(storage)).toEqual({ one: ["fresh"] });
  });

  it("sets and clears per-Space project filters independently", () => {
    const store = useSpaceProjectScopesStore.getState();
    store.setScopeKeys("space-1", ["proj-a", "proj-b", "proj-a"]);
    store.setScopeKeys("space-2", ["proj-c"]);
    expect(useSpaceProjectScopesStore.getState().scopes).toEqual({
      "space-1": ["proj-a", "proj-b"],
      "space-2": ["proj-c"],
    });
    store.setScopeKeys("space-1", []);
    expect(useSpaceProjectScopesStore.getState().scopes).toEqual({
      "space-2": ["proj-c"],
    });
  });
});
