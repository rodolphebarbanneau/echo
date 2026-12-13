import type { OrchestratorHistoryItem, OrchestratorHistoryPage, ThreadId } from "@echo/contracts";

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/** Search up to three recent pages automatically. Reading further is always explicit. */
export function shouldExtendSearch(
  query: string,
  pagesLoaded: number,
  cursor: string | null,
  busy: boolean,
  failed: boolean,
): boolean {
  return !busy && !failed && !!cursor && pagesLoaded < 3 && query.trim().length >= 2;
}

export function conversationDate(item: OrchestratorHistoryItem): string {
  const started = Date.parse(item.createdAt);
  const date = Number.isFinite(started) ? started : Date.parse(item.updatedAt);
  return Number.isFinite(date) ? dateFormat.format(date) : "Previous conversation";
}

/** Pages arrive in display order. A turn can finish between reads, so keep each conversation once. */
export function mergeConversations(
  current: OrchestratorHistoryPage | null,
  next: OrchestratorHistoryPage,
  liveThreadId: ThreadId | null,
): OrchestratorHistoryPage {
  const entries = new Map<ThreadId, OrchestratorHistoryItem>();
  for (const page of [current, next]) {
    for (const item of page?.conversations ?? []) {
      if (item.threadId !== liveThreadId) entries.set(item.threadId, item);
    }
  }
  return { conversations: [...entries.values()], nextCursor: next.nextCursor };
}
