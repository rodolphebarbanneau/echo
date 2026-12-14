import { create } from "zustand";

export const SPACE_PROJECT_SCOPES_KEY = "echo.sidebar.project-scopes.v1";
const T3_UI_STATE_KEY = "t3code:ui-state:v1";

function sanitizeProjectScopeKeys(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0),
    ),
  ];
}

export function sanitizeSpaceProjectScopes(value: unknown): Record<string, string[]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([scopeKey, rawKeys]) => {
      const keys = sanitizeProjectScopeKeys(rawKeys);
      return scopeKey.length && keys.length ? [[scopeKey, keys]] : [];
    }),
  );
}

export function readPersistedSpaceProjectScopes(
  source?: Pick<Storage, "getItem">,
): Record<string, string[]> {
  try {
    const storage = source ?? (typeof window !== "undefined" ? window.localStorage : undefined);
    if (!storage) return {};
    const raw = storage.getItem(SPACE_PROJECT_SCOPES_KEY);
    if (raw !== null) {
      return sanitizeSpaceProjectScopes(JSON.parse(raw));
    }
    // A previous Echo integration saved Space filters in T3's UI state.
    // Read that field only until the user first saves an Echo-owned selection.
    const nativeRaw = storage.getItem(T3_UI_STATE_KEY);
    if (!nativeRaw) return {};
    return sanitizeSpaceProjectScopes(JSON.parse(nativeRaw)?.spaceProjectScopes);
  } catch {
    return {};
  }
}

function persistSpaceProjectScopes(scopes: Record<string, string[]>): void {
  if (typeof window === "undefined") return;
  try {
    // An empty selection is authoritative. Removing the key resurrects
    // old filters from native UI state on reload or in another window.
    window.localStorage.setItem(SPACE_PROJECT_SCOPES_KEY, JSON.stringify(scopes));
  } catch {
    // Keep filters usable in memory if this device disables storage.
  }
}

interface SpaceProjectScopesStore {
  readonly scopes: Record<string, string[]>;
  readonly setScopeKeys: (scopeKey: string, keys: readonly string[]) => void;
  readonly replaceScopes: (scopes: Record<string, string[]>) => void;
}

export const useSpaceProjectScopesStore = create<SpaceProjectScopesStore>((set) => ({
  scopes: readPersistedSpaceProjectScopes(),
  setScopeKeys: (scopeKey, projectKeys) =>
    set((state) => {
      const keys = sanitizeProjectScopeKeys(projectKeys);
      const next = { ...state.scopes, [scopeKey]: keys };
      if (!keys.length) delete next[scopeKey];
      persistSpaceProjectScopes(next);
      return { scopes: next };
    }),
  replaceScopes: (scopes) => set({ scopes }),
}));

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("storage", (event) => {
    if (event.key !== SPACE_PROJECT_SCOPES_KEY && event.key !== null) return;
    useSpaceProjectScopesStore.getState().replaceScopes(readPersistedSpaceProjectScopes());
  });
}
