import { removeBoardLayoutItem, type BoardWidgetId, type BoardWidgetLayout } from "@echo/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  canStackInColumn,
  compactBoardLayout,
  projectBoardLayout,
  reorderStackedLayout,
  type LayoutItem,
} from "./boardLayout";

function slot(row: number, column: number, width: number, height = 0): BoardWidgetLayout {
  return { row, column, width, height };
}

function tile(id: string, layout: BoardWidgetLayout): LayoutItem {
  return { id: id as BoardWidgetId, layout };
}

function expectValid(items: readonly LayoutItem[]) {
  let lastRow = -1;
  let end = 0;
  for (const { layout } of items) {
    expect(layout.row).toBeGreaterThanOrEqual(lastRow);
    expect(layout.column).toBeGreaterThanOrEqual(layout.row === lastRow ? end : 0);
    expect(layout.width).toBeGreaterThanOrEqual(3);
    lastRow = layout.row;
    end = layout.column + layout.width;
    expect(end).toBeLessThanOrEqual(12);
  }
}

describe("board layout", () => {
  it("reserves room for a nested pair, wraps it in place, then flattens it on phones", () => {
    const items = [
      tile("Brief", slot(0, 0, 6, 8)),
      tile("Chart", slot(0, 6, 6, 4)),
      tile("Open", { ...slot(0, 6, 3), stack: 1 }),
      tile("Done", { ...slot(0, 9, 3, 5), stack: 2, beside: true }),
      tile("Goals", slot(2, 0, 12)),
    ];
    const tablet = projectBoardLayout(items, 4);
    expect(tablet).toEqual([
      tile("Brief", slot(0, 0, 4, 8)),
      tile("Chart", slot(0, 4, 8, 4)),
      tile("Open", { ...slot(0, 4, 4), stack: 1 }),
      tile("Done", { ...slot(0, 8, 4, 5), stack: 2, beside: true }),
      tile("Goals", slot(1, 0, 12)),
    ]);
    const narrow = projectBoardLayout(items, 6);
    expect(narrow).toEqual([
      items[0],
      items[1],
      tile("Open", { ...slot(0, 6, 6), stack: 1 }),
      tile("Done", { ...slot(0, 6, 6, 5), stack: 2 }),
      tile("Goals", slot(1, 0, 12)),
    ]);
    expect(projectBoardLayout(tablet, 4)).toEqual(tablet);
    expect(projectBoardLayout(narrow, 6)).toEqual(narrow);
    expect(projectBoardLayout(items, 12)).toEqual(
      items.map(({ id, layout }, row) => tile(id, slot(row, 0, 12, layout.height))),
    );
    expect(projectBoardLayout(items, 3)).toBe(items);
    expect(items[3]!.layout).toEqual({ ...slot(0, 9, 3, 5), stack: 2, beside: true });
  });

  it("wraps four neighbors into two pairs under a full-width panel", () => {
    const items = [
      tile("Chart", slot(0, 0, 12)),
      tile("A", { ...slot(0, 0, 3), stack: 1 }),
      tile("B", { ...slot(0, 3, 3), stack: 2, beside: true }),
      tile("C", { ...slot(0, 6, 3), stack: 3, beside: true }),
      tile("D", { ...slot(0, 9, 3), stack: 4, beside: true }),
    ];
    expect(canStackInColumn(items.slice(0, 1))).toBe(false);
    expect(canStackInColumn(items)).toBe(true);
    for (const minimum of [4, 6]) {
      expect(projectBoardLayout(items, minimum)).toEqual([
        items[0],
        tile("A", { ...slot(0, 0, 6), stack: 1 }),
        tile("B", { ...slot(0, 6, 6), stack: 2, beside: true }),
        tile("C", { ...slot(0, 0, 6), stack: 3 }),
        tile("D", { ...slot(0, 6, 6), stack: 4, beside: true }),
      ]);
    }
  });

  it("promotes a surviving line of peers to independent columns when the panel above is removed", () => {
    const items = [
      tile("Chart", slot(0, 0, 8)),
      tile("A", { ...slot(0, 0, 3), stack: 1 }),
      tile("B", { ...slot(0, 3, 5, 6), stack: 2, beside: true }),
      tile("C", slot(0, 8, 4)),
    ];
    const remaining = removeBoardLayoutItem(items, items[0]!.id);
    expect(remaining).toEqual([tile("A", slot(0, 0, 3)), tile("B", slot(0, 3, 5, 6)), items[3]]);
    expect(projectBoardLayout(remaining, 6)).toEqual([
      tile("A", slot(0, 0, 6)),
      tile("B", slot(0, 6, 6, 6)),
      tile("C", slot(1, 0, 12)),
    ]);
  });

  it("compacts by the widest internal line without stretching a narrow leading card", () => {
    const items = [
      tile("A", slot(0, 0, 4)),
      tile("B", slot(2, 0, 3)),
      tile("C", { ...slot(2, 0, 3), stack: 1 }),
      tile("D", { ...slot(2, 3, 5, 6), stack: 2, beside: true }),
      tile("E", slot(2, 8, 4)),
    ];
    const packed = compactBoardLayout(items);
    expect(packed).toEqual([
      items[0],
      tile("B", slot(0, 4, 3)),
      tile("C", { ...slot(0, 4, 3), stack: 1 }),
      tile("D", { ...slot(0, 7, 5, 6), stack: 2, beside: true }),
      tile("E", slot(1, 0, 4)),
    ]);
    expect(compactBoardLayout(packed)).toEqual(packed);
  });

  it("preserves mixed stack slots across phone moves inside and outside the group", () => {
    const items = [
      tile("A", slot(0, 0, 3, 8)),
      tile("B", { ...slot(0, 0, 3), stack: 1 }),
      tile("C", { ...slot(0, 3, 3, 4), stack: 2, beside: true }),
      tile("D", slot(0, 6, 3)),
      tile("E", slot(0, 9, 3, 6)),
    ];
    const move = (from: number, to: number) => reorderStackedLayout(items, items[from]!.id, to);
    expect(move(4, 3)).toEqual([
      ...items.slice(0, 3),
      tile("E", slot(0, 6, 3, 6)),
      tile("D", slot(0, 9, 3)),
    ]);
    const across = move(4, 1);
    expect(across).toEqual([
      items[0],
      tile("E", { ...slot(0, 0, 3, 6), stack: 1 }),
      tile("B", { ...slot(0, 3, 3), stack: 2, beside: true }),
      tile("C", slot(0, 6, 3, 4)),
      tile("D", slot(0, 9, 3)),
    ]);
    expect(reorderStackedLayout(across, items[4]!.id, 4)).toEqual(items);
  });

  it("keeps a tall card next to a stack on tablets and unfolds it in reading order on phones", () => {
    const items = [
      tile("Brief", slot(0, 0, 5, 9)),
      tile("In progress", slot(0, 5, 7)),
      tile("Landed", { ...slot(0, 5, 7, 4), stack: 1 }),
      tile("Checks", { ...slot(0, 5, 7, 5), stack: 2 }),
      tile("Goals", slot(2, 0, 12)),
    ];
    expect(projectBoardLayout(items, 3)).toBe(items);
    const tablet = projectBoardLayout(items, 6);
    expect(tablet).toEqual([
      tile("Brief", slot(0, 0, 6, 9)),
      tile("In progress", slot(0, 6, 6)),
      tile("Landed", { ...slot(0, 6, 6, 4), stack: 1 }),
      tile("Checks", { ...slot(0, 6, 6, 5), stack: 2 }),
      tile("Goals", slot(1, 0, 12)),
    ]);
    expect(projectBoardLayout(tablet, 6)).toEqual(tablet);
    expect(projectBoardLayout(items, 12)).toEqual([
      tile("Brief", slot(0, 0, 12, 9)),
      tile("In progress", slot(1, 0, 12)),
      tile("Landed", slot(2, 0, 12, 4)),
      tile("Checks", slot(3, 0, 12, 5)),
      tile("Goals", slot(4, 0, 12)),
    ]);
    expect(items[2]?.layout).toEqual({ ...slot(0, 5, 7, 4), stack: 1 });
  });

  it("wraps entire columns as units even when both sides contain multiple cards", () => {
    const items = [
      tile("A", slot(0, 0, 4)),
      tile("B", { ...slot(0, 0, 4), stack: 1 }),
      tile("C", slot(0, 4, 4)),
      tile("D", { ...slot(0, 4, 4), stack: 1 }),
      tile("E", slot(0, 8, 4)),
      tile("F", { ...slot(0, 8, 4), stack: 1 }),
    ];
    expect(projectBoardLayout(items, 4)).toEqual(items);
    expect(projectBoardLayout(items, 6)).toEqual([
      tile("A", slot(0, 0, 6)),
      tile("B", { ...slot(0, 0, 6), stack: 1 }),
      tile("C", slot(0, 6, 6)),
      tile("D", { ...slot(0, 6, 6), stack: 1 }),
      tile("E", slot(1, 0, 12)),
      tile("F", { ...slot(1, 0, 12), stack: 1 }),
    ]);
  });

  it("compacts whole columns without breaking stacks or counting their widths twice", () => {
    const items = [
      tile("A", slot(0, 0, 5, 8)),
      tile("B", slot(2, 0, 7)),
      tile("C", { ...slot(2, 0, 7, 3), stack: 1 }),
      tile("D", slot(2, 7, 5)),
    ];
    const compact = compactBoardLayout(items);
    expect(compact).toEqual([
      tile("A", slot(0, 0, 5, 8)),
      tile("B", slot(0, 5, 7)),
      tile("C", { ...slot(0, 5, 7, 3), stack: 1 }),
      tile("D", slot(1, 0, 5)),
    ]);
    expect(compactBoardLayout(compact)).toEqual(compact);
  });

  it("reorders across a stack on phones while preserving desktop slots, breaks and individual heights", () => {
    const items = [
      tile("A", slot(0, 0, 5, 8)),
      tile("B", slot(0, 5, 7, 3)),
      tile("C", { ...slot(0, 5, 7, 4), stack: 1 }),
      tile("D", slot(2, 0, 12)),
    ];
    for (const [from, source] of items.entries()) {
      for (let to = 0; to < items.length; to++) {
        const order = items.filter((item) => item !== source);
        order.splice(to, 0, source);
        const moved = reorderStackedLayout(items, source.id, to);
        expect(moved).toEqual(
          items.map(({ layout }, index) => {
            const item = order[index]!;
            return tile(item.id, { ...layout, height: item.layout.height });
          }),
        );
        expect(reorderStackedLayout(moved, source.id, from)).toEqual(items);
      }
    }
  });

  it("keeps card widths when moving outside an unrelated stack on a phone", () => {
    const items = [
      tile("A", slot(0, 0, 5, 8)),
      tile("B", { ...slot(0, 0, 5), stack: 1 }),
      tile("C", slot(2, 0, 4, 4)),
      tile("D", slot(2, 4, 8)),
    ];
    expect(reorderStackedLayout(items, items[3]!.id, 2)).toEqual([
      items[0],
      items[1],
      tile("D", slot(2, 0, 8)),
      tile("C", slot(2, 8, 4, 4)),
    ]);
  });

  it("only compacts the desktop layout on request, preserving widths, heights and order", () => {
    const items = [tile("A", slot(1, 6, 5, 6)), tile("B", slot(3, 3, 4)), tile("C", slot(3, 8, 4))];
    expect(projectBoardLayout(items, 3)).toBe(items);
    const compact = compactBoardLayout(items);
    expect(compact).toEqual([
      tile("A", slot(0, 0, 5, 6)),
      tile("B", slot(0, 5, 4)),
      tile("C", slot(1, 0, 4)),
    ]);
    expect(compactBoardLayout(compact)).toEqual(compact);
  });

  it("balances quarters into pairs and expands a lone card without leaving spacer rows", () => {
    const items = [
      tile("A", slot(0, 0, 3)),
      tile("B", slot(0, 3, 3)),
      tile("C", slot(0, 6, 3, 5)),
      tile("D", slot(0, 9, 3)),
      tile("E", slot(2, 9, 3)),
    ];
    expect(projectBoardLayout(items, 4)).toEqual([
      tile("A", slot(0, 0, 6)),
      tile("B", slot(0, 6, 6)),
      tile("C", slot(1, 0, 6, 5)),
      tile("D", slot(1, 6, 6)),
      tile("E", slot(2, 0, 12)),
    ]);
    expect(projectBoardLayout(items.slice(0, 3), 4)).toEqual([
      tile("A", slot(0, 0, 4)),
      tile("B", slot(0, 4, 4)),
      tile("C", slot(0, 8, 4, 5)),
    ]);
    expect(projectBoardLayout(items, 6)).toEqual([
      tile("A", slot(0, 0, 6)),
      tile("B", slot(0, 6, 6)),
      tile("C", slot(1, 0, 6, 5)),
      tile("D", slot(1, 6, 6)),
      tile("E", slot(2, 0, 12)),
    ]);
    expect(projectBoardLayout(items, 12)).toEqual([
      tile("A", slot(0, 0, 12)),
      tile("B", slot(1, 0, 12)),
      tile("C", slot(2, 0, 12, 5)),
      tile("D", slot(3, 0, 12)),
      tile("E", slot(4, 0, 12)),
    ]);
    expect(items[2]).toEqual(tile("C", slot(0, 6, 3, 5)));
  });

  it("removes leading gaps and uses the full available width for tablet pairs", () => {
    expect(projectBoardLayout([tile("A", slot(1, 1, 3)), tile("B", slot(1, 9, 3))], 6)).toEqual([
      tile("A", slot(0, 0, 6)),
      tile("B", slot(0, 6, 6)),
    ]);
  });

  it("keeps a wider leading panel above a pair of small columns when three columns wrap", () => {
    const items = [
      tile("Chart", slot(0, 0, 6, 8)),
      tile("Open", slot(0, 6, 3)),
      tile("Pending", { ...slot(0, 6, 3, 5), stack: 1 }),
      tile("Done", slot(0, 9, 3)),
      tile("Activity", slot(2, 0, 12)),
    ];
    const projected = projectBoardLayout(items, 6);
    expect(projected).toEqual([
      tile("Chart", slot(0, 0, 12, 8)),
      tile("Open", slot(1, 0, 6)),
      tile("Pending", { ...slot(1, 0, 6, 5), stack: 1 }),
      tile("Done", slot(1, 6, 6)),
      tile("Activity", slot(2, 0, 12)),
    ]);
    expect(projectBoardLayout(projected, 6)).toEqual(projected);
    expect(projectBoardLayout(items, 3)).toBe(items);
  });

  it("fills sparse rows proportionally even when all cards already meet the minimum", () => {
    const items = [
      tile("A", slot(2, 1, 4)),
      tile("B", slot(2, 7, 5, 8)),
      tile("C", slot(7, 6, 5)),
      tile("D", slot(9, 0, 7)),
      tile("E", slot(9, 7, 5)),
    ];
    expect(projectBoardLayout(items, 4)).toEqual([
      tile("A", slot(0, 0, 5)),
      tile("B", slot(0, 5, 7, 8)),
      tile("C", slot(1, 0, 12)),
      tile("D", slot(2, 0, 7)),
      tile("E", slot(2, 7, 5)),
    ]);
    expect(projectBoardLayout(items, 3)).toBe(items);
    expect(items[1]).toEqual(tile("B", slot(2, 7, 5, 8)));
  });

  it("borrows width from larger cards before wrapping mixed rows", () => {
    const items = [
      tile("A", slot(0, 0, 9, 7)),
      tile("B", slot(0, 9, 3)),
      tile("C", slot(2, 0, 3)),
      tile("D", slot(2, 3, 9)),
      tile("E", slot(3, 0, 3)),
      tile("F", slot(3, 3, 6)),
      tile("G", slot(3, 9, 3)),
    ];
    expect(projectBoardLayout(items, 4)).toEqual([
      tile("A", slot(0, 0, 8, 7)),
      tile("B", slot(0, 8, 4)),
      tile("C", slot(1, 0, 4)),
      tile("D", slot(1, 4, 8)),
      tile("E", slot(2, 0, 4)),
      tile("F", slot(2, 4, 4)),
      tile("G", slot(2, 8, 4)),
    ]);
    expect(projectBoardLayout(items, 6)).toEqual([
      tile("A", slot(0, 0, 6, 7)),
      tile("B", slot(0, 6, 6)),
      tile("C", slot(1, 0, 6)),
      tile("D", slot(1, 6, 6)),
      tile("E", slot(2, 0, 6)),
      tile("F", slot(2, 6, 6)),
      tile("G", slot(3, 0, 12)),
    ]);
    expect(projectBoardLayout(items, 3)).toBe(items);
    expect(items[0]).toEqual(tile("A", slot(0, 0, 9, 7)));
  });

  it("fills each pair at every tablet width without changing the desktop geometry", () => {
    for (let left = 3; left <= 9; left++) {
      for (let right = 3; left + right <= 12; right++) {
        const items = [tile("A", slot(4, 0, left, 7)), tile("B", slot(4, 12 - right, right))];
        for (const minimum of [4, 6]) {
          const view = projectBoardLayout(items, minimum);
          const width = view[0]!.layout.width;
          expect(width).toBeGreaterThanOrEqual(minimum);
          expect(width).toBeLessThanOrEqual(12 - minimum);
          expect(view).toEqual([
            tile("A", slot(0, 0, width, 7)),
            tile("B", slot(0, width, 12 - width)),
          ]);
          expect(projectBoardLayout(view, minimum)).toEqual(view);
        }
        expect(items).toEqual([
          tile("A", slot(4, 0, left, 7)),
          tile("B", slot(4, 12 - right, right)),
        ]);
      }
    }
  });

  it("inserts a stacked card at its final index while retaining one separator row", () => {
    const a = tile("A", slot(1, 1, 4));
    const b = tile("B", slot(3, 0, 4, 6));
    const c = tile("C", slot(3, 7, 3, 9));
    const items = [a, b, c];
    expect(reorderStackedLayout(items, c.id, -1)).toEqual([
      tile("C", slot(0, 0, 3, 9)),
      tile("A", slot(2, 0, 4)),
      tile("B", slot(2, 4, 4, 6)),
    ]);
    expect(reorderStackedLayout(items, b.id, 1)).toBe(items);
    expect(reorderStackedLayout(items, c.id, 3)).toBe(items);
    expect(reorderStackedLayout(items, "missing" as BoardWidgetId, 0)).toBe(items);
  });

  it("reverses unequal cards sharing a row without adding a desktop row", () => {
    const a = tile("A", slot(1, 0, 8, 4));
    const b = tile("B", slot(1, 8, 4, 9));
    expect(reorderStackedLayout([a, b], a.id, 1)).toEqual([
      tile("B", slot(0, 0, 4, 9)),
      tile("A", slot(0, 4, 8, 4)),
    ]);
  });

  it("fits two cards into the row vacated by a full-width card", () => {
    const a = tile("A", slot(2, 0, 12, 4));
    const b = tile("B", slot(3, 0, 5));
    const c = tile("C", slot(3, 5, 7, 8));
    const d = tile("D", slot(6, 3, 3));
    expect(reorderStackedLayout([a, b, c, d], a.id, 2)).toEqual([
      tile("B", slot(0, 0, 5)),
      tile("C", slot(0, 5, 7, 8)),
      tile("A", slot(1, 0, 12, 4)),
      tile("D", slot(3, 0, 3)),
    ]);
  });

  it("keeps a section break when a phone reorder forces a desktop row to wrap", () => {
    const a = tile("A", slot(0, 0, 6));
    const b = tile("B", slot(0, 6, 6));
    const c = tile("C", slot(2, 0, 12));
    const moved = reorderStackedLayout([a, b, c], c.id, 0);
    expect(moved).toEqual([
      tile("C", slot(0, 0, 12)),
      tile("A", slot(1, 0, 6)),
      tile("B", slot(3, 0, 6)),
    ]);
    expect(projectBoardLayout(moved, 12)).toEqual([
      tile("C", slot(0, 0, 12)),
      tile("A", slot(1, 0, 12)),
      tile("B", slot(2, 0, 12)),
    ]);
  });

  it("shifts unaffected desktop rows intact when a phone reorder forces a wrap", () => {
    const a = tile("A", slot(0, 0, 3));
    const b = tile("B", slot(0, 3, 3));
    const c = tile("C", slot(1, 0, 11));
    const d = tile("D", slot(2, 0, 4));
    const e = tile("E", slot(2, 4, 8));
    const f = tile("F", { ...slot(2, 4, 8, 6), stack: 1 });
    const g = tile("G", slot(4, 0, 12));
    const items = [a, b, c, d, e, f, g];
    for (const [source, index] of [
      [b, 2],
      [c, 1],
    ] as const) {
      expect(reorderStackedLayout(items, source.id, index)).toEqual([
        a,
        c,
        tile("B", slot(2, 0, 3)),
        tile("D", slot(3, 0, 4)),
        tile("E", slot(3, 4, 8)),
        tile("F", { ...slot(3, 4, 8, 6), stack: 1 }),
        tile("G", slot(5, 0, 12)),
      ]);
    }
  });

  it("makes room for a full-width insertion even at the last available row", () => {
    const a = tile("A", slot(4094, 0, 5));
    const b = tile("B", slot(4094, 5, 7));
    const c = tile("C", slot(4095, 0, 12));
    expect(reorderStackedLayout([a, b, c], c.id, 1)).toEqual([
      tile("A", slot(0, 0, 5)),
      tile("C", slot(1, 0, 12)),
      tile("B", slot(2, 0, 7)),
    ]);
  });

  it("preserves dimensions and reading order for every stacked move on a mixed board", () => {
    const items = [
      tile("A", slot(1, 4, 8, 5)),
      tile("B", slot(2, 0, 12)),
      tile("C", slot(4, 0, 3, 7)),
      tile("D", slot(4, 4, 4)),
      tile("E", slot(4, 8, 4, 5)),
      tile("F", slot(5, 0, 9)),
    ];
    for (const item of items) {
      for (let index = 0; index < items.length; index++) {
        const expected = items.filter((other) => other.id !== item.id);
        expected.splice(index, 0, item);
        const moved = reorderStackedLayout(items, item.id, index);
        expectValid(moved);
        expect(projectBoardLayout(moved, 12).map((card) => card.id)).toEqual(
          expected.map((card) => card.id),
        );
        expect(moved.map(({ layout }) => [layout.width, layout.height])).toEqual(
          expected.map(({ layout }) => [layout.width, layout.height]),
        );
      }
    }
  });
});
