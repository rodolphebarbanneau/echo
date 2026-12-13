import {
  EMPTY_WIDGET_CONFIG_DIGEST,
  hasSpaceAbove,
  insertBoardRow,
  maximumWidgetWidth,
  normalizeBoardLayout,
  placeBoardWidgetBeside,
  removeBoardLayoutItem,
  stackBoardWidget,
  swapBoardWidgets,
  toggleBoardSpacing,
  type BoardId,
  type BoardWidget,
  type BoardWidgetId,
  type BoardWidgetLayout,
  type WidgetId,
  type WidgetSize,
} from "@echo/contracts";
import { describe, expect, it } from "vite-plus/test";
import { layoutSnapshot, layoutUpdate, resizedPlacements } from "./boardPlacements";
import {
  editBoardLayout,
  projectBoardLayout,
  resolveBoardLayout,
  type LayoutItem,
} from "./boardLayout";

function slot(row: number, column: number, width: number, height = 0): BoardWidgetLayout {
  return { row, column, width, height };
}

function tile(id: string, layout: BoardWidgetLayout): LayoutItem {
  return { id: id as BoardWidgetId, layout };
}

function placement(
  id: string,
  position: number,
  size: WidgetSize,
  layout?: BoardWidgetLayout,
): BoardWidget {
  return {
    id: id as BoardWidgetId,
    boardId: "board_test" as BoardId,
    widgetId: id as WidgetId,
    position,
    size,
    hidden: false,
    config: {},
    configDigest: EMPTY_WIDGET_CONFIG_DIGEST,
    ...(layout && { layout }),
  };
}

function expectPacked(items: readonly LayoutItem[]) {
  let row = -1;
  let end = 0;
  for (const { layout } of items) {
    if (row !== layout.row) {
      expect(layout.row - row).toBeGreaterThanOrEqual(1);
      expect(layout.row - row).toBeLessThanOrEqual(row < 0 ? 1 : 2);
      row = layout.row;
      end = 0;
    }
    expect(layout.column).toBe(end);
    expect(layout.width).toBeGreaterThanOrEqual(3);
    end += layout.width;
    expect(end).toBeLessThanOrEqual(12);
  }
}

describe("board placements", () => {
  it("lays out existing size presets in saved order without backfilling gaps", () => {
    const items = resolveBoardLayout([
      placement("C", 2, "l"),
      placement("A", 0, "s"),
      placement("B", 1, "l"),
      placement("D", 3, "s"),
      placement("E", 4, "xl"),
    ]);
    expect(items).toEqual([
      tile("A", slot(0, 0, 3)),
      tile("B", slot(0, 3, 6)),
      tile("C", slot(1, 0, 6)),
      tile("D", slot(1, 6, 3)),
      tile("E", slot(2, 0, 12)),
    ]);
  });

  it("removes leading and interior holes and limits section breaks to one row", () => {
    const items = [
      tile("A", slot(4, 2, 3)),
      tile("B", slot(4, 8, 4, 6)),
      tile("C", slot(9, 5, 3)),
      tile("D", slot(10, 4, 6)),
    ];
    const packed = normalizeBoardLayout(items);
    expect(packed).toEqual([
      tile("A", slot(0, 0, 3)),
      tile("B", slot(0, 3, 4, 6)),
      tile("C", slot(2, 0, 3)),
      tile("D", slot(3, 0, 6)),
    ]);
    expect(normalizeBoardLayout(packed)).toEqual(packed);
    expect(items[1]).toEqual(tile("B", slot(4, 8, 4, 6)));
  });

  it("appends new cards after packing saved rows and skips hidden placements", () => {
    expect(
      resolveBoardLayout([
        placement("restored", 0, "s"),
        placement("B", 1, "l", slot(4, 5, 7, 5)),
        { ...placement("hidden", 2, "xl", slot(8, 0, 12)), hidden: true },
        placement("A", 3, "s", slot(1, 5, 4)),
        placement("new", 4, "xl"),
      ]),
    ).toEqual([
      tile("A", slot(0, 0, 4)),
      tile("B", slot(2, 0, 7, 5)),
      tile("restored", slot(2, 7, 3)),
      tile("new", slot(3, 0, 12)),
    ]);
  });

  it("keeps a saved last-row card ahead of automatic additions", () => {
    expect(
      resolveBoardLayout([
        placement("A", 0, "xl", slot(4095, 0, 12)),
        placement("B", 1, "l"),
        placement("C", 2, "s"),
      ]),
    ).toEqual([tile("A", slot(0, 0, 12)), tile("B", slot(1, 0, 6)), tile("C", slot(1, 6, 3))]);
  });

  it("keeps the dimensions of an overlapping restored card", () => {
    expect(
      resolveBoardLayout([
        placement("A", 0, "l", slot(0, 0, 6)),
        placement("B", 1, "l", slot(0, 4, 5, 8)),
      ]),
    ).toEqual([tile("A", slot(0, 0, 6)), tile("B", slot(0, 6, 5, 8))]);
  });
});

describe("board resizing", () => {
  it("saves the wrapped neighbor at its original width with the prior snapshot", () => {
    const a = placement("A", 3, "s", slot(0, 0, 4, 8));
    const b = placement("B", 5, "l", slot(0, 4, 6, 4));
    const source = [a, b];
    const next = editBoardLayout(resolveBoardLayout(source), a.id, slot(0, 0, 7, 8));
    const update = layoutUpdate(
      a.boardId,
      layoutSnapshot(source),
      resizedPlacements(source, next, new Map()),
    );
    expect(update.expected.map((item) => item.position)).toEqual([3, 5]);
    expect(update.placements).toEqual([
      { boardWidgetId: a.id, layout: slot(0, 0, 7, 8), size: "l" },
      { boardWidgetId: b.id, layout: slot(1, 0, 6, 4), size: "l" },
    ]);
  });

  it("wraps right neighbors, keeps section breaks and stops at the board edge", () => {
    const a = tile("A", slot(0, 0, 5, 8));
    const b = tile("B", slot(0, 5, 7, 4));
    const c = tile("C", slot(2, 0, 12));
    const items = [a, b, c];
    expect(editBoardLayout(items, a.id, slot(0, 0, 7, 8))).toEqual([
      tile("A", slot(0, 0, 7, 8)),
      tile("B", slot(1, 0, 7, 4)),
      tile("C", slot(3, 0, 12)),
    ]);
    expect(editBoardLayout(items, b.id, slot(0, 5, 8, 4))).toBe(items);
    expect(editBoardLayout(items, a.id, slot(0, 0, 4, 8))).toEqual([
      tile("A", slot(0, 0, 4, 8)),
      tile("B", slot(0, 4, 7, 4)),
      c,
    ]);
  });

  it("uses trailing space and respects the readable width of every neighbor", () => {
    const a = tile("A", slot(0, 0, 3));
    const b = tile("B", slot(0, 3, 3));
    const c = tile("C", slot(0, 6, 5, 8));
    const items = [a, b, c];
    expect(maximumWidgetWidth(a.layout)).toBe(12);
    expect(maximumWidgetWidth(c.layout)).toBe(6);
    expect(editBoardLayout(items, a.id, slot(0, 0, 4))).toEqual([
      tile("A", slot(0, 0, 4)),
      tile("B", slot(0, 4, 3)),
      tile("C", slot(0, 7, 5, 8)),
    ]);
    expect(editBoardLayout(items, a.id, slot(0, 0, 12))).toEqual([
      tile("A", slot(0, 0, 12)),
      tile("B", slot(1, 0, 3)),
      tile("C", slot(1, 3, 5, 8)),
    ]);
  });

  it("clamps dimensions and restores automatic height without leaving a leading hole", () => {
    const a = tile("A", slot(0, 0, 6, 7));
    expect(editBoardLayout([a], a.id, slot(-3, 20, 2, 1))).toEqual([tile("A", slot(0, 0, 3, 3))]);
    expect(editBoardLayout([a], a.id, slot(0, 0, 20, 40))).toEqual([tile("A", slot(0, 0, 12, 24))]);
    expect(editBoardLayout([a], a.id, slot(0, 0, 6))).toEqual([tile("A", slot(0, 0, 6))]);
  });
});

describe("board drops", () => {
  it("uses the pointer to insert wide cards on either side of narrow ones", () => {
    const wide = tile("Chart", slot(0, 0, 8, 7));
    const narrow = tile("Open", slot(1, 0, 4));
    const request = slot(1, 0, 8, 7);
    expect(editBoardLayout([wide, narrow], wide.id, request, 1.9)).toEqual([
      wide,
      tile("Open", slot(0, 8, 4)),
    ]);
    expect(editBoardLayout([wide, narrow], wide.id, request, 2.1)).toEqual([
      tile("Open", slot(0, 0, 4)),
      tile("Chart", slot(0, 4, 8, 7)),
    ]);
    const anchored = tile("Pending", { ...slot(0, 0, 8, 5), stack: 1 });
    expect(editBoardLayout([wide, anchored, narrow], wide.id, request, 1.9)).toEqual([
      tile("Pending", slot(0, 0, 8, 5)),
      tile("Chart", request),
      tile("Open", slot(1, 8, 4)),
    ]);
  });

  it("waits for the pointer to cross the midpoint of a same-row neighbor", () => {
    const a = tile("A", slot(0, 0, 8));
    const b = tile("B", slot(0, 8, 4));
    const moved = [tile("B", slot(0, 0, 4)), tile("A", slot(0, 4, 8))];
    expect(editBoardLayout([a, b], a.id, slot(0, 4, 8), 9.9)).toEqual([a, b]);
    expect(editBoardLayout([a, b], a.id, slot(0, 4, 8), 10.1)).toEqual(moved);
    expect(editBoardLayout([a, b], b.id, slot(0, 2, 4), 4.1)).toEqual([a, b]);
    expect(editBoardLayout([a, b], b.id, slot(0, 2, 4), 3.9)).toEqual(moved);
  });

  it("exchanges just the targeted card if that frees enough space", () => {
    const a = tile("A", slot(0, 0, 6, 8));
    const b = tile("B", slot(1, 0, 6, 4));
    const c = tile("C", slot(1, 6, 6));
    const request = slot(1, 3, 6, 8);
    expect(editBoardLayout([a, b, c], a.id, request, 5.9)).toEqual([
      tile("B", slot(0, 0, 6, 4)),
      tile("A", slot(1, 0, 6, 8)),
      c,
    ]);
    expect(editBoardLayout([a, b, c], a.id, request, 6.1)).toEqual([
      tile("C", slot(0, 0, 6)),
      b,
      tile("A", slot(1, 6, 6, 8)),
    ]);
  });

  it("does not swap an unrelated card when dropping into an insufficient trailing gap", () => {
    const a = tile("A", slot(0, 0, 8));
    const b = tile("B", slot(1, 0, 7));
    const c = tile("C", { ...slot(0, 0, 8, 5), stack: 1 });
    expect(editBoardLayout([a, b], a.id, slot(1, 6, 8), 10)).toEqual([a, b]);
    const stack = [a, c, b];
    expect(editBoardLayout(stack, c.id, slot(0, 6, 8, 5), 10)).toEqual(stack);
    expect(editBoardLayout(stack, c.id, slot(1, 6, 8, 5), 10)).toEqual(stack);
  });

  it("reorders at a neighbor's midpoint in both directions without leaving a gap", () => {
    const a = tile("A", slot(0, 0, 4));
    const b = tile("B", slot(0, 4, 4, 7));
    const c = tile("C", slot(0, 8, 4));
    const items = [a, b, c];
    const swapped = [tile("B", slot(0, 0, 4, 7)), tile("A", slot(0, 4, 4)), c];
    expect(editBoardLayout(items, a.id, slot(0, 1, 4))).toEqual(items);
    expect(editBoardLayout(items, a.id, slot(0, 2, 4))).toEqual(swapped);
    expect(editBoardLayout(items, b.id, slot(0, 3, 4, 7))).toEqual(items);
    expect(editBoardLayout(items, b.id, slot(0, 2, 4, 7))).toEqual(swapped);
    expect(editBoardLayout(items, a.id, a.layout)).toBe(items);
    expect(editBoardLayout(items, "missing" as BoardWidgetId, a.layout)).toBe(items);
  });

  it("inserts into a row with room and closes the old slot", () => {
    const a = tile("A", slot(0, 0, 3));
    const b = tile("B", slot(0, 3, 9));
    const c = tile("C", slot(1, 0, 4));
    const d = tile("D", slot(1, 4, 4));
    expect(editBoardLayout([a, b, c, d], a.id, slot(1, 4, 3))).toEqual([
      tile("B", slot(0, 0, 9)),
      c,
      tile("A", slot(1, 4, 3)),
      tile("D", slot(1, 7, 4)),
    ]);
  });

  it("exchanges a wide card with the ordered group it covers", () => {
    const brief = tile("Brief", slot(0, 0, 12, 4));
    const a = tile("A", slot(1, 0, 5));
    const b = tile("B", slot(1, 5, 7, 6));
    const c = tile("C", slot(3, 0, 8));
    const items = [brief, a, b, c];
    const moved = editBoardLayout(items, brief.id, slot(1, 0, 12, 4));
    expect(moved).toEqual([
      tile("A", slot(0, 0, 5)),
      tile("B", slot(0, 5, 7, 6)),
      tile("Brief", slot(1, 0, 12, 4)),
      c,
    ]);
    expect(editBoardLayout(moved, brief.id, brief.layout)).toEqual(items);
  });

  it("keeps the cards' individual widths when an unequal swap fits both rows", () => {
    const a = tile("A", slot(0, 0, 3, 7));
    const b = tile("B", slot(0, 3, 5));
    const c = tile("C", slot(1, 0, 6, 4));
    const d = tile("D", slot(1, 6, 6));
    expect(editBoardLayout([a, b, c, d], a.id, slot(1, 0, 3, 7))).toEqual([
      tile("C", slot(0, 0, 6, 4)),
      tile("B", slot(0, 6, 5)),
      tile("A", slot(1, 0, 3, 7)),
      tile("D", slot(1, 3, 6)),
    ]);
  });

  it("exchanges only the centered slot on a drop across two cards in a full row", () => {
    const a = tile("A", slot(0, 0, 4, 7));
    const b = tile("B", slot(0, 4, 8));
    const c = tile("C", slot(1, 0, 6));
    const d = tile("D", slot(1, 6, 6, 4));
    expect(editBoardLayout([a, b, c, d], a.id, slot(1, 5, 4, 7))).toEqual([
      tile("D", slot(0, 0, 4, 4)),
      b,
      c,
      tile("A", slot(1, 6, 6, 7)),
    ]);
  });
});

describe("independent vertical stacks", () => {
  const tall = tile("Brief", slot(0, 0, 5, 7));
  const upper = tile("In progress", slot(0, 5, 7));
  const lower = tile("Landed", slot(1, 0, 6, 3));
  const following = tile("Usage", slot(2, 0, 12));
  const board = [tall, upper, lower, following];
  const stacked = stackBoardWidget(board, lower.id, upper.id, "after");
  const stackedLower = tile("Landed", { ...slot(0, 5, 7, 3), stack: 1 });
  const last = tile("Usage", slot(1, 0, 12));

  it("fills the short column and closes the source row without disturbing its tall neighbor", () => {
    expect(stacked).toEqual([tall, upper, stackedLower, last]);
    expect(maximumWidgetWidth(stackedLower.layout)).toBe(7);
    expect(
      resolveBoardLayout(stacked.map(({ id, layout }, i) => placement(id, i, "l", layout))),
    ).toEqual(stacked);
    expect(removeBoardLayoutItem(stacked, upper.id)).toEqual([
      tall,
      tile("Landed", slot(0, 5, 7, 3)),
      last,
    ]);
  });

  it("resizes just the selected card and wraps neighboring stacks intact", () => {
    expect(editBoardLayout(stacked, lower.id, slot(0, 5, 3, 5))).toEqual([
      tall,
      upper,
      tile("Landed", { ...slot(0, 5, 3, 5), stack: 1 }),
      last,
    ]);
    expect(editBoardLayout(stacked, tall.id, slot(0, 0, 6, 7))).toEqual([
      tile("Brief", slot(0, 0, 6, 7)),
      tile("In progress", slot(1, 0, 7)),
      tile("Landed", { ...slot(1, 0, 7, 3), stack: 1 }),
      following,
    ]);
  });

  it("fits two small cards above wider ones and wraps only overflowing peers", () => {
    const side = tile("By space", slot(0, 0, 4, 10));
    const first = tile("Landed", slot(0, 4, 3, 3));
    const decisions = tile("Decisions", { ...slot(0, 4, 8), stack: 1 });
    const prs = tile("Pull requests", { ...slot(0, 4, 6), stack: 2 });
    const other = tile("Progress", slot(1, 0, 6));
    const mixed = placeBoardWidgetBeside([side, first, decisions, prs, other], other.id, first.id);
    expect(mixed).toEqual([
      side,
      first,
      tile("Progress", { ...slot(0, 7, 5), stack: 1, beside: true }),
      tile("Decisions", { ...decisions.layout, stack: 2 }),
      tile("Pull requests", { ...prs.layout, stack: 3 }),
    ]);
    expect(
      resolveBoardLayout(mixed.map(({ id, layout }, i) => placement(id, i, "l", layout))),
    ).toEqual(mixed);
    expect(editBoardLayout(mixed, other.id, { ...mixed[2]!.layout })).toBe(mixed);
    expect(editBoardLayout(mixed, first.id, slot(0, 4, 4, 3))).toEqual([
      side,
      tile("Landed", slot(0, 4, 4, 3)),
      tile("Progress", { ...slot(0, 4, 5), stack: 1 }),
      ...mixed.slice(3),
    ]);
    expect(editBoardLayout(mixed, prs.id, slot(0, 4, 8))).toEqual([
      ...mixed.slice(0, 4),
      tile("Pull requests", { ...slot(0, 4, 8), stack: 3 }),
    ]);
  });

  it("supports inserting, exchanging and removing individual cards from a deep stack", () => {
    const deep = stackBoardWidget(stacked, last.id, lower.id, "before");
    expect(deep.map(({ id, layout }) => [id, layout.stack])).toEqual([
      ["Brief", undefined],
      ["In progress", undefined],
      ["Usage", 1],
      ["Landed", 2],
    ]);
    expect(stackBoardWidget(deep, lower.id, upper.id, "before").map(({ id }) => id)).toEqual([
      "Brief",
      "Landed",
      "In progress",
      "Usage",
    ]);
    expect(swapBoardWidgets(deep, tall.id, lower.id)).toEqual([
      tile("Landed", slot(0, 0, 5, 3)),
      upper,
      tile("Usage", { ...slot(0, 5, 7), stack: 1 }),
      tile("Brief", { ...slot(0, 5, 7, 7), stack: 2 }),
    ]);
    expect(insertBoardRow(deep, last.id, 1)).toEqual([
      ...stacked.slice(0, 3),
      tile("Usage", slot(1, 0, 7)),
    ]);
  });

  it("separates a card horizontally when there is room beside its stack", () => {
    const pair = stackBoardWidget([tall, upper], upper.id, tall.id, "after");
    expect(editBoardLayout(pair, upper.id, slot(0, 7, 5))).toEqual([
      tall,
      tile("In progress", slot(0, 5, 5)),
    ]);
  });

  it("moves a single member to an open row, including when it was the head", () => {
    expect(editBoardLayout(stacked, upper.id, slot(2, 5, 7))).toEqual([
      tall,
      tile("Landed", slot(0, 5, 7, 3)),
      last,
      tile("In progress", slot(2, 0, 7)),
    ]);
    const moved = editBoardLayout(stacked, lower.id, slot(1, 5, 7, 3));
    expect(moved).toEqual(swapBoardWidgets(stacked, lower.id, last.id));
  });
});

describe("board rows and section breaks", () => {
  const a = tile("A", slot(0, 0, 4));
  const b = tile("B", slot(0, 4, 8));
  const c = tile("C", slot(1, 0, 12, 7));
  const d = tile("D", slot(2, 0, 6));
  const items = [a, b, c, d];

  it("closes a removed slot or row without manufacturing a section break", () => {
    expect(removeBoardLayoutItem(items, a.id)).toEqual([tile("B", slot(0, 0, 8)), c, d]);
    expect(removeBoardLayoutItem(items, c.id)).toEqual([a, b, tile("D", slot(1, 0, 6))]);
    expect(removeBoardLayoutItem([a], a.id)).toEqual([]);
    expect(removeBoardLayoutItem(items, "missing" as BoardWidgetId)).toBe(items);
  });

  it("toggles a single break above a populated row and never before the first row", () => {
    expect(toggleBoardSpacing(items, 0)).toEqual(items);
    expect(toggleBoardSpacing(items, 10)).toEqual(items);
    expect(hasSpaceAbove(items, 1)).toBe(false);
    const separated = toggleBoardSpacing(items, 1);
    expect(separated).toEqual([a, b, tile("C", slot(2, 0, 12, 7)), tile("D", slot(3, 0, 6))]);
    expect(hasSpaceAbove(separated, 2)).toBe(true);
    expect(toggleBoardSpacing(separated, 2)).toEqual(items);
  });

  it("inserts a new row from a shared row and reuses a separator where available", () => {
    const expected = [
      tile("B", slot(0, 0, 8)),
      tile("A", slot(1, 0, 4)),
      tile("C", slot(2, 0, 12, 7)),
      tile("D", slot(3, 0, 6)),
    ];
    expect(insertBoardRow(items, a.id, 1)).toEqual(expected);
    expect(insertBoardRow(toggleBoardSpacing(items, 1), a.id, 2)).toEqual(expected);
  });

  it("closes the old row on an upward or downward gutter drop", () => {
    expect(insertBoardRow(items, c.id, 0)).toEqual([
      tile("C", slot(0, 0, 12, 7)),
      tile("A", slot(1, 0, 4)),
      tile("B", slot(1, 4, 8)),
      d,
    ]);
    expect(insertBoardRow(items, c.id, 3)).toEqual([
      a,
      b,
      tile("D", slot(1, 0, 6)),
      tile("C", slot(2, 0, 12, 7)),
    ]);
    expect(insertBoardRow(items, d.id, -1)).toEqual(items);
    expect(insertBoardRow(items, c.id, 4)).toEqual(items);
  });

  it("keeps every card packed through mixed moves, resizes, section changes and reflows", () => {
    const ids = ["A", "B", "C", "D", "E"];
    let board = resolveBoardLayout(ids.map((id, i) => placement(id, i, i % 2 ? "l" : "s")));
    for (let i = 0; i < 40; i++) {
      const selected = board[i % board.length]!;
      const target = board[(i + 2) % board.length]!.layout;
      switch (i % 4) {
        case 0:
          board = editBoardLayout(board, selected.id, {
            ...selected.layout,
            width: 3 + (i % 10),
            height: i % 8,
          });
          break;
        case 1:
          board = editBoardLayout(board, selected.id, {
            ...selected.layout,
            row: target.row,
            column: target.column,
          });
          break;
        case 2:
          board = toggleBoardSpacing(board, target.row);
          break;
        case 3:
          board = insertBoardRow(board, selected.id, target.row);
          break;
      }
      expect(board.map((item) => item.id).toSorted((a, b) => a.localeCompare(b))).toEqual(ids);
      expect(normalizeBoardLayout(board)).toEqual(board);
      for (const span of [3, 4, 6, 12]) {
        const view = projectBoardLayout(board, span);
        expectPacked(view);
        expect(view.map((item) => item.id)).toEqual(board.map((item) => item.id));
        expect(projectBoardLayout(view, span)).toEqual(view);
      }
    }
  });
});
