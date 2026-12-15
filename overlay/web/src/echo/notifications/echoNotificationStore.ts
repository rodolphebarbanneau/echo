import type { EchoClientState } from "@echo/client/sync";
import type { EnvironmentId } from "@echo/contracts";
import { useEffect, useState } from "react";

export interface EchoNotificationSnapshot {
  readonly sessionToken: symbol;
  readonly workspaceId: EnvironmentId | null;
  readonly serverOffsetMs?: number;
  readonly state: EchoClientState;
}

const listeners = new Set<(snapshot: EchoNotificationSnapshot | null) => void>();
let currentSnapshot: EchoNotificationSnapshot | null = null;
let currentOwner: symbol | null = null;

function notifyListeners(): void {
  for (const listener of listeners) {
    try {
      listener(currentSnapshot);
    } catch {
      // A notification subscriber error must never break workspace rendering.
    }
  }
}

export function getEchoNotificationSnapshot(): EchoNotificationSnapshot | null {
  return currentSnapshot;
}

export function subscribeEchoNotificationSnapshot(
  listener: (snapshot: EchoNotificationSnapshot | null) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function publishEchoNotificationSnapshot(
  owner: symbol,
  snapshot: Omit<EchoNotificationSnapshot, "sessionToken"> | null,
): void {
  if (snapshot === null) {
    if (currentOwner !== owner) return;
    currentOwner = null;
    currentSnapshot = null;
    notifyListeners();
    return;
  }
  currentOwner = owner;
  currentSnapshot = { ...snapshot, sessionToken: owner };
  notifyListeners();
}

/**
 * Publishes the active Echo workspace session state to the global notification coordinator
 * without flashing null across state deltas or racing unmount during workspace switches.
 */
export function useEchoNotificationSync(
  workspaceId: EnvironmentId | null,
  state: EchoClientState,
  serverOffsetMs: number,
): void {
  const [owner] = useState(() => Symbol("echo-notification-session"));
  useEffect(() => {
    publishEchoNotificationSnapshot(owner, { workspaceId, state, serverOffsetMs });
  }, [owner, workspaceId, state, serverOffsetMs]);
  useEffect(
    () => () => {
      publishEchoNotificationSnapshot(owner, null);
    },
    [owner],
  );
}
