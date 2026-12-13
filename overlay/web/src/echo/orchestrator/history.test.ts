import type { OrchestratorHistoryItem, ThreadId } from "@echo/contracts";
import { describe, expect, it } from "vite-plus/test";
import { conversationDate, mergeConversations, shouldExtendSearch } from "./history";

function conversation(id: string): OrchestratorHistoryItem {
  return {
    threadId: id as ThreadId,
    createdAt: "2026-03-10T12:15:00Z",
    updatedAt: "2026-03-11T12:15:00Z",
    preview: "Check in with the team",
  };
}

describe("Orchestrator history", () => {
  it("searches older previews within a fixed budget and never loops on errors", () => {
    expect(shouldExtendSearch("  ", 1, "next", false, false)).toBe(false);
    expect(shouldExtendSearch("review", 1, "next", false, false)).toBe(true);
    expect(shouldExtendSearch("review", 2, "next", false, false)).toBe(true);
    expect(shouldExtendSearch("review", 3, "next", false, false)).toBe(false);
    expect(shouldExtendSearch("review", 1, null, false, false)).toBe(false);
    expect(shouldExtendSearch("review", 1, "next", true, false)).toBe(false);
    expect(shouldExtendSearch("review", 1, "next", false, true)).toBe(false);
  });
  it("keeps the active thread out of the reader and reconciles overlapping pages in order", () => {
    const live = conversation("live");
    const recent = conversation("recent");
    const first = mergeConversations(
      null,
      { conversations: [live, recent], nextCursor: "earlier" },
      live.threadId,
    );
    expect(first).toEqual({ conversations: [recent], nextCursor: "earlier" });
    const updated = { ...recent, preview: "Recheck the budget" };
    const old = conversation("old");
    expect(
      mergeConversations(
        first,
        { conversations: [updated, old, live], nextCursor: null },
        live.threadId,
      ),
    ).toEqual({ conversations: [updated, old], nextCursor: null });
  });

  it("dates by start time and handles incomplete metadata without exposing internal IDs", () => {
    const entry = conversation("internal");
    const format = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
    expect(conversationDate(entry)).toEqual(format.format(new Date(entry.createdAt)));
    expect(conversationDate({ ...entry, createdAt: "" })).toEqual(
      format.format(new Date(entry.updatedAt)),
    );
    expect(conversationDate({ ...entry, createdAt: "", updatedAt: "" })).toBe(
      "Previous conversation",
    );
  });
});
