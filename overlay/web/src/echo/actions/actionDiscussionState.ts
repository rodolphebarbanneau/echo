import type { Action, ActionId, ThreadId } from "@echo/contracts";
import { create } from "zustand";

export interface SideChatExchange {
  readonly id: string;
  readonly question: string;
  readonly answer: string;
  readonly createdAt?: string | undefined;
  readonly temporaryId?: boolean;
}

export interface SideChatSession {
  readonly history: ReadonlyArray<SideChatExchange>;
  readonly sideChatThreadId: ThreadId | null;
  readonly attachedId: string | null;
  readonly attachedTo: string | null;
}

export function attachmentTarget(action: Action) {
  return JSON.stringify([action.createdAt, action.payloadDigest, action.reviewRevision]);
}

// Preserves ephemeral UI attachment state & fallback cache per Action across navigation
// while persisted history lives on `action.askHistory` and `action.sideChatThreadId` in SQLite.
export const useSideChatSessions = create<ReadonlyMap<string, SideChatSession>>(() => new Map());

export function rememberSession(key: string, value: SideChatSession) {
  const sessions = new Map(useSideChatSessions.getState());
  sessions.delete(key);
  sessions.set(key, value);
  if (sessions.size > 80) sessions.delete(sessions.keys().next().value!);
  useSideChatSessions.setState(sessions, true);
}

// Observe the workspace even when the discussion is not mounted. A decision
// settled on another device must not reattach an old answer if reopened.
export function reconcileActionAttachments(host: string, actions: ReadonlyMap<ActionId, Action>) {
  useSideChatSessions.setState((sessions) => {
    let updated: Map<string, SideChatSession> | undefined;
    for (const [key, session] of sessions) {
      if (!session.attachedId) continue;
      const [master, id] = JSON.parse(key) as [string, ActionId];
      if (master !== host) continue;
      const action = actions.get(id);
      if (
        action &&
        (action.status === "open" || action.status === "snoozed") &&
        session.attachedTo === attachmentTarget(action)
      )
        continue;
      updated ??= new Map(sessions);
      updated.set(key, { ...session, attachedId: null, attachedTo: null });
    }
    return updated ?? sessions;
  }, true);
}
