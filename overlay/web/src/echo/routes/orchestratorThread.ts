import type { EchoClientState } from "@echo/client/sync";
import type { ActionId, EnvironmentId, ScopedThreadRef, SpaceId, ThreadId } from "@echo/contracts";
import { resolveOrchestratorThreadId } from "../sidebar/scope";
import { orchestratorDestination } from "./echoRoutes";

interface OrchestratorEntry extends ScopedThreadRef {
  readonly spaceId: SpaceId | null;
  readonly sideChatId?: ThreadId;
  readonly fromAction?: ActionId;
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    echoOrchestrator?: OrchestratorEntry;
  }
}

/** Preserve the exact conversation on Back, Forward and reload without exposing
 * the native coordination project in the address or the workspace breadcrumb. */
export function orchestratorThreadDestination(entry: OrchestratorEntry) {
  return { ...orchestratorDestination(entry.spaceId), state: { echoOrchestrator: entry } };
}

interface Lineage {
  readonly sideChat?: boolean | undefined;
  readonly parentThreadId: ThreadId | null;
}

export function isSideChatOf(lineage: Lineage | undefined, parentId: ThreadId) {
  return lineage?.sideChat === true && lineage.parentThreadId === parentId;
}

export interface PreviousConversation {
  readonly threadId: ThreadId;
  readonly sideChatParentId: ThreadId | null;
}

/** Once a new parent takes over, neither the old parent nor its children
 * accept turns. Keep both in the transcript reader, away from the live picker. */
export function previousConversation(
  state: EchoClientState,
  host: EnvironmentId | null,
  entry: OrchestratorEntry | null,
): PreviousConversation | null {
  if (
    !entry ||
    entry.threadId === resolveOrchestratorThreadId(state, entry.spaceId) ||
    orchestratorThreadEntry(state, host, entry)?.spaceId !== entry.spaceId
  )
    return null;
  return {
    threadId: entry.sideChatId ?? entry.threadId,
    sideChatParentId: entry.sideChatId ? entry.threadId : null,
  };
}

/** A title, a project path, or a matching ID on a different machine is not
 * evidence of ownership. Old wake conversations belong to the history reader. */
export function orchestratorThreadEntry(
  state: EchoClientState,
  host: EnvironmentId | null,
  ref: ScopedThreadRef,
  lineage?: Lineage,
): OrchestratorEntry | null {
  if (!state.hydrated || ref.environmentId !== host) return null;
  const parentId = lineage?.sideChat ? lineage.parentThreadId : null;
  const threadId = parentId ?? ref.threadId;
  const entry = {
    environmentId: host,
    threadId,
    ...(parentId && { sideChatId: ref.threadId }),
  };
  if (resolveOrchestratorThreadId(state, null) === threadId) return { ...entry, spaceId: null };
  for (const space of state.spaces.values()) {
    if (space.orchestratorThreadId === threadId) return { ...entry, spaceId: space.id };
  }
  for (const wake of state.wakes.values()) {
    if (wake.orchestratorThreadId === threadId && (!wake.spaceId || state.spaces.has(wake.spaceId)))
      return { ...entry, spaceId: wake.spaceId };
  }
  return null;
}
