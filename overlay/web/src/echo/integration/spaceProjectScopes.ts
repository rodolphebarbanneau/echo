import { useInsertionEffect, useRef, useState } from "react";
import { useSpaceProjectScopesStore } from "../stores/spaceProjectScopes";
import { useUiStateStore } from "../t3";

const EMPTY_PROJECT_SCOPE_KEYS: readonly string[] = [];

/**
 * Root scope continues using T3 Code's native `uiStateStore` key while each Echo Space
 * keeps its own project filter keys in Echo-owned local storage (migrating any prior
 * `spaceProjectScopes` stored in `t3code:ui-state:v1`).
 */
export function useScopedProjectFilterKeys(projectFilterKey: string | null) {
  const rootKeys = useUiStateStore((store) => store.sidebarProjectScopeKeys);
  const setRootKeys = useUiStateStore((store) => store.setSidebarProjectScopeKeys);
  const spaceKeys = useSpaceProjectScopesStore((store) =>
    projectFilterKey === null || !Object.hasOwn(store.scopes, projectFilterKey)
      ? EMPTY_PROJECT_SCOPE_KEYS
      : (store.scopes[projectFilterKey] ?? EMPTY_PROJECT_SCOPE_KEYS),
  );
  const setSpaceKeys = useSpaceProjectScopesStore((store) => store.setScopeKeys);

  const latestWriter = useRef((keys: readonly string[]) => {
    if (projectFilterKey === null) setRootKeys(keys);
    else setSpaceKeys(projectFilterKey, keys);
  });
  useInsertionEffect(() => {
    latestWriter.current = (keys: readonly string[]) => {
      if (projectFilterKey === null) setRootKeys(keys);
      else setSpaceKeys(projectFilterKey, keys);
    };
  });
  const [setKeys] = useState(() => (keys: readonly string[]) => latestWriter.current(keys));

  return {
    persistedProjectScopeKeys: projectFilterKey === null ? rootKeys : spaceKeys,
    setPersistedProjectScopeKeys: setKeys,
  };
}
