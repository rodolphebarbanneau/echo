import {
  EMPTY_WIDGET_CONFIG_DIGEST,
  type BoardId,
  type BoardLayoutCommit,
  type BoardLayoutUpdate,
  type BoardWidget,
  type BoardWidgetId,
  type WidgetId,
} from "@echo/contracts";
import { describe, expect, it } from "vite-plus/test";
import { resolveBoardLayout } from "./boardLayout";
import {
  canKeepLayoutHistory,
  historySnapshot,
  layoutUpdate,
  resetPlacements,
  saveLayoutBatch,
  type LayoutBatch,
  type LayoutHistory,
  type LayoutSnapshot,
} from "./boardPlacements";

const boardId = "board" as BoardId;

function snapshot(row: number, id = "tile"): LayoutSnapshot {
  return [
    {
      boardWidgetId: id as BoardWidgetId,
      position: 0,
      size: "l",
      layout: { row, column: 0, width: 6, height: 0 },
    },
  ];
}

function history(row: number): LayoutHistory {
  return { past: [snapshot(0)], present: snapshot(row), future: [] };
}

describe("board layout saves", () => {
  it("resets default widths in reading order when a restored automatic placement has an earlier saved position", () => {
    const restored: BoardWidget = {
      id: "restored" as BoardWidgetId,
      boardId,
      widgetId: "restored" as WidgetId,
      size: "l",
      position: 0,
      hidden: false,
      config: {},
      configDigest: EMPTY_WIDGET_CONFIG_DIGEST,
    };
    const placed = {
      ...restored,
      id: "placed" as BoardWidgetId,
      position: 4,
      layout: { column: 0, row: 0, width: 3, height: 7 },
    };
    const widgets = [restored, placed];
    expect(
      resetPlacements(widgets, resolveBoardLayout(widgets), (card) =>
        card.id === placed.id ? "xl" : "s",
      ),
    ).toEqual([
      { boardWidgetId: placed.id, size: "xl", layout: null, position: 0 },
      { boardWidgetId: restored.id, size: "s", layout: null, position: 1 },
    ]);
  });

  it("invalidates history when a remote edit changes only the stack order", () => {
    const original = snapshot(0);
    const moved = original.map((item) => ({ ...item, layout: { ...item.layout!, stack: 1 } }));
    expect(canKeepLayoutHistory(original, 10, moved, 11)).toBe(false);
  });

  it("undo restores normalized positions without changing automatic placements or the expected version", () => {
    const old = snapshot(42)[0]!;
    const auto = { ...snapshot(0, "auto")[0]!, layout: null, position: 2 };
    const first = snapshot(0)[0]!;
    expect(
      historySnapshot(
        [old, auto],
        [
          { id: old.boardWidgetId, layout: first.layout! },
          { id: auto.boardWidgetId, layout: { ...first.layout!, column: 6 } },
        ],
      ),
    ).toEqual([first, { ...auto, position: 1 }]);
    expect(old.layout?.row).toBe(42);
  });

  it("uses the last committed placement as the base for coalesced edits", async () => {
    const calls: BoardLayoutUpdate[] = [];
    const first = Promise.withResolvers<BoardLayoutCommit>();
    const batch: LayoutBatch = { next: history(1), confirmed: null };
    const saved = saveLayoutBatch(boardId, snapshot(0), batch, async (update) => {
      calls.push(update);
      return calls.length === 1 ? first.promise : { revision: 14 };
    });
    batch.next = history(2);
    batch.next = history(3);
    expect(calls).toHaveLength(1);
    first.resolve({ revision: 11 });
    await expect(saved).resolves.toEqual({ revision: 14 });
    expect(calls).toEqual([
      layoutUpdate(boardId, snapshot(0), snapshot(1)),
      layoutUpdate(boardId, snapshot(1), snapshot(3)),
    ]);
  });

  it("avoids a second write when undo returns to the layout already in flight", async () => {
    const calls: BoardLayoutUpdate[] = [];
    const batch: LayoutBatch = { next: history(1), confirmed: null };
    const saved = saveLayoutBatch(boardId, snapshot(0), batch, async (update) => {
      calls.push(update);
      return { revision: 2 };
    });
    batch.next = history(2);
    batch.next = { ...history(1), future: [snapshot(2)] };
    await expect(saved).resolves.toEqual({ revision: 2 });
    expect(calls).toHaveLength(1);
    expect(batch.confirmed).toEqual({ ...history(1), future: [snapshot(2)], revision: 2 });
  });

  it("retains the last accepted undo and redo stacks when a queued save fails", async () => {
    const accepted = { ...history(1), future: [snapshot(2)] };
    const batch: LayoutBatch = { next: accepted, confirmed: null };
    const saved = saveLayoutBatch(boardId, snapshot(0), batch, async ({ expected }) => {
      if (expected[0]!.layout?.row === 0) return { revision: 23 };
      throw new Error("offline");
    });
    batch.next = history(3);
    await expect(saved).rejects.toThrow("offline");
    expect(batch.confirmed).toEqual({ ...accepted, revision: 23 });
  });

  it("stops a queued edit on conflict instead of replaying it on another layout", async () => {
    const calls: BoardLayoutUpdate[] = [];
    const previous = { ...history(1), revision: 7 };
    const batch: LayoutBatch = { next: history(2), confirmed: previous };
    const saved = saveLayoutBatch(boardId, previous.present, batch, async (update) => {
      calls.push(update);
      throw new Error("conflict");
    });
    batch.next = history(3);
    await expect(saved).rejects.toThrow("conflict");
    expect(calls).toHaveLength(1);
    expect(batch.confirmed).toBe(previous);
    expect(canKeepLayoutHistory(previous.present, previous.revision, snapshot(4), 8)).toBe(false);
  });

  it("accepts delayed feed events but respects later external edits after a batched undo", () => {
    const original = snapshot(0);
    const moved = snapshot(1);
    expect(canKeepLayoutHistory(original, null, moved, 11)).toBe(true);
    expect(canKeepLayoutHistory(original, 12, moved, 11)).toBe(true);
    expect(canKeepLayoutHistory(original, 12, snapshot(0), 12)).toBe(true);
    expect(canKeepLayoutHistory(original, 12, snapshot(0), 13)).toBe(true);
    expect(canKeepLayoutHistory(original, 12, moved, 14)).toBe(false);
  });

  it("invalidates undo immediately when placements change, even during a save", () => {
    expect(canKeepLayoutHistory(snapshot(0), null, [], 11)).toBe(false);
    expect(canKeepLayoutHistory(snapshot(0), 12, snapshot(0, "other"), 11)).toBe(false);
  });
});
