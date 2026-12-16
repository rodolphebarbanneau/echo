import { useState } from "react";
import { createStore, useStore } from "zustand";

const createPending = () => createStore<ReadonlySet<string>>(() => new Set());
const connections = new WeakMap<object, ReturnType<typeof createPending>>();

function pendingFor(connection: object) {
  const existing = connections.get(connection);
  if (existing) return existing;
  const store = createPending();
  connections.set(connection, store);
  return store;
}

/** Synchronize submissions before React commits and across route remounts. */
export function usePendingMutations(connection?: object) {
  const [local] = useState(createPending);
  const store = connection ? pendingFor(connection) : local;
  const pending = useStore(store);
  const isPending = (key: string) => pending.has(key);
  async function runWithPending(key: string, operation: () => Promise<void>) {
    if (store.getState().has(key)) return;
    store.setState(new Set(store.getState()).add(key), true);
    try {
      await operation();
    } finally {
      const next = new Set(store.getState());
      next.delete(key);
      store.setState(next, true);
    }
  }
  return { isPending, runWithPending };
}
