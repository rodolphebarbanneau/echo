import type { EchoClientState } from "@echo/client/sync";
import {
  ECHO_RPC_METHODS,
  echoProviderReady,
  type EchoProviderCandidate,
  type EnvironmentId,
  type SpaceId,
  type ThreadId,
} from "@echo/contracts";
import {
  resolveThreadListRowStatus,
  type ThreadListRowStatusInput,
} from "@t3tools/client-runtime/state/thread-status";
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

// Only a loaded provider list on this Master can rule out starting a conversation.
// The server still owns account selection and validation of a Space's saved profile.
export function hostProviderReady(
  providers: ReadonlyMap<EnvironmentId, readonly EchoProviderCandidate[]>,
  masterId: EnvironmentId | null,
) {
  return masterId ? providers.get(masterId)?.some(echoProviderReady) : undefined;
}

export function sessionStartError(
  ready: boolean | undefined,
  result: {
    readonly error?: string;
    readonly startedReady?: boolean;
    readonly retry?: boolean;
  } | null,
) {
  if (result?.retry) return null;
  // A manual retry or startup before provider discovery can fail. Retry once
  // when the Master first reports a usable account, without polling on pushes.
  if (result?.error && (result.startedReady || !ready)) return result.error;
  return ready === false
    ? "Choose an enabled, signed-in Claude Code or Codex account in Settings → Providers on the Master."
    : null;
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

export const conversationBadges = {
  offline: ["Offline", "warning"],
  connecting: ["Connecting", "secondary"],
  reconnecting: ["Reconnecting", "secondary"],
  unavailable: ["Unavailable", "error"],
  approval: ["Approval", "warning"],
  input: ["Needs input", "warning"],
  request: ["Request", "warning"],
  preparing: ["Setting up", "info"],
  working: ["Working", "info"],
  limited: ["Limited", "warning"],
  failed: ["Failed", "error"],
  waiting: ["Waiting", "secondary"],
  paused: ["Paused", "warning"],
  ready: ["Idle", "secondary"],
} as const;

/** Use the native status priority. A delivered wake can precede its thread update,
 * but cannot supersede a request, blocked run or connection failure. */
export function conversationStatus(
  shell: ThreadListRowStatusInput | null,
  runningWake: boolean,
  connection: EchoClientState["status"] = "connected",
  unavailable = false,
  automationPaused = false,
) {
  if (connection === "unavailable" || connection === "disconnected") return "offline";
  if (unavailable) return "unavailable";
  if (connection !== "connected") return "connecting";
  const status = shell && resolveThreadListRowStatus(shell);
  if (
    runningWake &&
    (status === null || status === "ready" || (status === "waiting" && !shell?.blockedOnThreadWait))
  )
    return "working";
  if (automationPaused && (status === null || status === "ready")) return "paused";
  return status ?? "connecting";
}

/** Requests open the native response UI in the full conversation. */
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
