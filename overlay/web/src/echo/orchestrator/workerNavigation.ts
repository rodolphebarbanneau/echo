import type { ScopedThreadRef } from "@echo/contracts";
import type { LinkedThreadTarget } from "@t3tools/client-runtime/linked-thread";
import { useLayoutEffect } from "react";

// Keep this module independent of t3.ts. It is also imported by the native
// panel store and must not initialize a second copy of the router or chat UI.
export type WorkerTarget = ScopedThreadRef & { readonly linked?: LinkedThreadTarget };
type Open = (ref: WorkerTarget) => void;
const hosts = new Map<string, Open>();
const key = (ref: ScopedThreadRef) => JSON.stringify([ref.environmentId, ref.threadId]);

export function registerWorkerNavigation(ref: ScopedThreadRef, open: Open) {
  const id = key(ref);
  hosts.set(id, open);
  return () => {
    if (hosts.get(id) === open) hosts.delete(id);
  };
}

export function useWorkerNavigation(ref: ScopedThreadRef | null, open: Open) {
  useLayoutEffect(() => {
    if (ref) return registerWorkerNavigation(ref, open);
  }, [ref, open]);
}

/** The native click resolver has already applied the user's modifier and preference. */
export function routeWorkerChild(parent: ScopedThreadRef, child: WorkerTarget) {
  const open = hosts.get(key(parent));
  if (!open || key(child) === key(parent)) return false;
  open(child);
  return true;
}
