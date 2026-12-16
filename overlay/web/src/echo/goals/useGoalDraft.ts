import type { GoalId } from "@echo/contracts";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useEcho } from "../EchoProvider";

import { createGoalDraftStore } from "./goalDraftStore";
const stores = new WeakMap<object, ReturnType<typeof createGoalDraftStore>>();
function storeFor(connection: object) {
  let store = stores.get(connection);
  if (!store) {
    store = createGoalDraftStore();
    stores.set(connection, store);
  }
  return store;
}

export function useGoalDraft(goalId: GoalId | undefined, field: "schedule" | "title") {
  const { mutate, activeHostEnvironmentId } = useEcho();
  const key = JSON.stringify([activeHostEnvironmentId, goalId, field]);
  const store = storeFor(mutate);
  const draft = useSyncExternalStore(
    store.subscribe,
    () => store.read(key),
    () => undefined,
  );
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (draft?.error) inputRef.current?.focus();
  }, [draft]);
  return {
    draft,
    edit: (value: string) => store.edit(key, value),
    finish: (ok = true) => store.finish(key, draft, ok),
    inputRef,
  };
}
