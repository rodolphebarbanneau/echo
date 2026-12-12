import { ECHO_RPC_METHODS, type EnvironmentId, type SpaceId, type ThreadId } from "@echo/contracts";
import { create } from "zustand";

type ThreadIdentity = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
type EnsureThread = (
  method: typeof ECHO_RPC_METHODS.orchestratorEnsureThread,
  payload: { readonly spaceId: SpaceId | null },
) => Promise<ThreadIdentity>;
const requests = new WeakMap<EnsureThread, Map<string, Promise<ThreadIdentity>>>();

export function sessionKey(environmentId: EnvironmentId | null, spaceId: SpaceId | null) {
  return JSON.stringify([environmentId, spaceId]);
}

/** A composer and a newly opened conversation may initialize the same thread concurrently. */
export function ensureSession(mutate: EnsureThread, key: string, spaceId: SpaceId | null) {
  const active = requests.get(mutate) ?? new Map<string, Promise<ThreadIdentity>>();
  const existing = active.get(key);
  if (existing) return existing;
  const request = mutate(ECHO_RPC_METHODS.orchestratorEnsureThread, { spaceId }).finally(() =>
    active.delete(key),
  );
  active.set(key, request);
  requests.set(mutate, active);
  return request;
}

type PendingText = { readonly draft: string; readonly sending: boolean };
interface ConnectingDrafts {
  readonly pending: ReadonlyMap<string, PendingText>;
  readonly edit: (key: string, draft: string) => void;
  readonly take: (key: string, draft: string) => boolean;
  readonly finish: (key: string, sent: boolean) => void;
}

/** Only text written before a server thread is available lives here. The native store owns
 * every established thread, including its attachments, model selection and queued sends. */
export const useConnectingDrafts = create<ConnectingDrafts>((set, get) => {
  const write = (key: string, draft: string, sending: boolean) => {
    const pending = new Map(get().pending);
    if (draft) pending.set(key, { draft, sending });
    else pending.delete(key);
    set({ pending });
  };
  return {
    pending: new Map(),
    edit(key, draft) {
      if (!get().pending.get(key)?.sending) write(key, draft, false);
    },
    take(key, draft) {
      const current = get().pending.get(key);
      if (!current || current.sending || current.draft !== draft) return false;
      write(key, draft, true);
      return true;
    },
    finish(key, sent) {
      const current = get().pending.get(key);
      if (current?.sending) write(key, sent ? "" : current.draft, false);
    },
  };
});

export function appendDraft(previous: string | null, text: string) {
  if (!previous || previous === text) return text;
  return previous + "\n\n" + text;
}

/** A floating composer is for new prompts only. Keep the native response UI and its
 * keyboard shortcuts in the full conversation, where the related messages are visible. */
export function pendingConversationRequest(
  shell: {
    readonly hasPendingApprovals: boolean;
    readonly hasPendingUserInput: boolean;
    readonly pendingSubagentRequest?: "approval" | "user_input" | null | undefined;
  } | null,
) {
  if (shell?.hasPendingApprovals || shell?.pendingSubagentRequest === "approval") return "approval";
  if (shell?.hasPendingUserInput || shell?.pendingSubagentRequest === "user_input") return "input";
  return null;
}
