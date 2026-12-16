import {
  assistanceExpiresAt,
  type Action,
  type ManagedThread,
  type ScopedThreadRef,
} from "@echo/contracts";
import type { ThreadPreviewState } from "../t3";

export function approvedAssistance(action: Action) {
  return (
    assistanceExpiresAt(action) !== null &&
    action.status === "resolved" &&
    action.resolution?.optionId === "approve"
  );
}

// Match a recorded launch or a request made by that exact helper. Titles, URLs,
// and the last active browser are ambiguous across simultaneous sessions.
export function assistanceWorker(action: Action, threads: Iterable<ManagedThread>) {
  if (!action.spaceId || !action.environmentId) return null;
  const approval = approvedAssistance(action);
  if (!approval && !action.threadId) return null;
  for (const worker of threads) {
    if (
      !worker.managed ||
      !worker.launchedByEcho ||
      worker.purpose !== "helper" ||
      !worker.assistanceActionId ||
      worker.spaceId !== action.spaceId ||
      worker.environmentId !== action.environmentId
    )
      continue;
    if (approval ? worker.assistanceActionId === action.id : worker.threadId === action.threadId)
      return worker;
  }
  return null;
}

export type PreviewState = Pick<
  ThreadPreviewState,
  "listLoaded" | "serverEpoch" | "sessions" | "closingTabIds" | "suppressedTabIds"
>;

export type BrowserTab = PreviewState["sessions"][string];

export function isHelperTab(tab: BrowserTab, ref: ScopedThreadRef) {
  // The preview broker keys ownership by the MCP credential's session ID.
  // The thread projection carries a separate provider runtime session ID.
  const owner = tab.automationOwner?.split("\u0000");
  return (
    tab.threadId === ref.threadId &&
    tab.runtime === "server" &&
    owner?.length === 3 &&
    owner[0] === ref.environmentId &&
    !!owner[1]?.trim() &&
    owner[2] === ref.threadId &&
    tab.reveal !== false
  );
}

export function sharedTabs(state: PreviewState, ref: ScopedThreadRef, epoch: string | null) {
  if (!epoch || !state.listLoaded || state.serverEpoch !== epoch) return [];
  return Object.values(state.sessions).filter((tab) => {
    return (
      isHelperTab(tab, ref) &&
      !state.closingTabIds.has(tab.tabId) &&
      !state.suppressedTabIds.has(tab.tabId)
    );
  });
}
