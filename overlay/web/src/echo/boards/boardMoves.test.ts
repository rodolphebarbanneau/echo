import { type BoardWidgetId } from "@echo/contracts";
import { describe, expect, it } from "vite-plus/test";
import { type LayoutItem } from "./boardLayout";
import { moveBoardWidget } from "./boardMoves";

function tile(
  id: string,
  row: number,
  column: number,
  width: number,
  height = 0,
  stack = 0,
): LayoutItem {
  return {
    id: id as BoardWidgetId,
    layout: { row, column, width, height, ...(stack && { stack }) },
  };
}

describe("board move commands", () => {
  const brief = tile("brief", 0, 0, 3, 10);
  const table = tile("table", 0, 3, 7);
  const progress = tile("progress", 1, 0, 6, 4);
  const landed = tile("landed", 1, 6, 6);
  const items = [brief, table, progress, landed];

  it("stacks into a partial row and keeps each card's height", () => {
    const stacked = moveBoardWidget(items, progress.id, { kind: "after", target: table.id }, false);
    expect(stacked).toEqual([
      brief,
      table,
      tile("progress", 0, 3, 7, 4, 1),
      tile("landed", 1, 0, 6),
    ]);
    expect(moveBoardWidget(stacked, progress.id, "up", false)).toEqual([
      brief,
      tile("progress", 0, 3, 7, 4),
      tile("table", 0, 3, 7, 0, 1),
      tile("landed", 1, 0, 6),
    ]);
    expect(moveBoardWidget(stacked, progress.id, "row-below", false)).toEqual([
      brief,
      table,
      tile("progress", 1, 0, 7, 4),
      tile("landed", 2, 0, 6),
    ]);
  });

  it("moves a whole stack horizontally and stops at row edges", () => {
    const stacked = moveBoardWidget(items, progress.id, "stack-up", false);
    const left = moveBoardWidget(stacked, progress.id, "left", false);
    expect(left).toEqual([
      tile("table", 0, 0, 7),
      tile("progress", 0, 0, 7, 4, 1),
      tile("brief", 0, 7, 3, 10),
      tile("landed", 1, 0, 6),
    ]);
    expect(moveBoardWidget(left, progress.id, "left", false)).toBe(left);
    expect(moveBoardWidget(left, brief.id, "right", false)).toBe(left);
    expect(moveBoardWidget(left, table.id, "right", false)).toEqual(stacked);
  });

  it("swaps individual cards without exchanging stack widths", () => {
    const stacked = moveBoardWidget(items, progress.id, "stack-up", false);
    expect(
      moveBoardWidget(stacked, progress.id, { kind: "swap", target: brief.id }, false),
    ).toEqual([
      tile("progress", 0, 0, 3, 4),
      table,
      tile("brief", 0, 3, 7, 10, 1),
      tile("landed", 1, 0, 6),
    ]);
  });

  it("can join a stack that was widened to the full board width", () => {
    const expanded = [tile("brief", 0, 0, 12, 10), tile("table", 0, 0, 12, 0, 1), progress, landed];
    expect(moveBoardWidget(expanded, progress.id, "stack-up", false)).toEqual([
      ...expanded.slice(0, 2),
      tile("progress", 0, 0, 12, 4, 2),
      tile("landed", 1, 0, 6),
    ]);
  });

  it("places and reorders peers above a wider card without splitting the group", () => {
    const top = tile("top", 0, 3, 3);
    const below = tile("table", 0, 3, 8, 0, 1);
    const mixed = moveBoardWidget(
      [brief, top, below, progress],
      progress.id,
      { kind: "beside", target: top.id },
      false,
    );
    expect(mixed.map(({ layout }) => [layout.column, layout.width])).toEqual([
      [0, 3],
      [3, 3],
      [6, 6],
      [3, 8],
    ]);
    const left = moveBoardWidget(mixed, progress.id, "left", false);
    expect(left.map(({ id }) => id)).toEqual(["brief", "progress", "top", "table"]);
    expect(moveBoardWidget(left, progress.id, "right", false)).toEqual(mixed);
    const up = moveBoardWidget(mixed, below.id, "up", false);
    expect(up.map(({ id }) => id)).toEqual(["brief", "table", "top", "progress"]);
    expect(moveBoardWidget(up, below.id, "down", false)).toEqual(mixed);
  });

  it("reorders in phone reading order and leaves the desktop geometry intact", () => {
    const stacked = moveBoardWidget(items, progress.id, "stack-up", false);
    const first = moveBoardWidget(stacked, landed.id, "first", true);
    expect(first.map((item) => item.id)).toEqual(["landed", "brief", "table", "progress"]);
    expect(first.map((item) => item.layout.width)).toEqual([3, 7, 7, 6]);
    expect(moveBoardWidget(first, landed.id, "up", true)).toBe(first);
    expect(moveBoardWidget(first, landed.id, "last", true)).toEqual(stacked);
    expect(moveBoardWidget(stacked, landed.id, "right", true)).toBe(stacked);
  });
});
