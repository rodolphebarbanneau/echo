import type { BoardLayoutItem, BoardWidgetId } from "@echo/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  boardColumnTarget,
  boardPointerColumn,
  boardResizeCursor,
  boardResizeTarget,
  boardRowTarget,
  isBoardDropPoint,
  sameBoardSlots,
  type BoardCardBox,
} from "./boardDrop";

describe("board drop targets", () => {
  it("maps the actual centers of unequal cards and their gutter to grid units", () => {
    // At 1180px with 20px gutters, the first 3 columns span 280px and the
    // next 7 span 680px, from x=300 to x=980.
    expect(boardPointerColumn(140, 1180, 20)).toBe(1.5);
    expect(boardPointerColumn(290, 1180, 20)).toBe(3);
    expect(boardPointerColumn(640, 1180, 20)).toBe(6.5);
    expect(boardPointerColumn(390, 780, 0)).toBe(6);
  });

  it("uses the top margin and each gutter without taking space from the cards", () => {
    const target = boardRowTarget([143.5, 96, 238], 20, null);
    expect(target(-14)).toEqual({ row: 0, lineOffset: 0 });
    expect(target(0)).toEqual({ row: 0, lineOffset: null });
    expect(target(143)).toEqual({ row: 0, lineOffset: null });
    expect(target(143.5)).toEqual({ row: 1, lineOffset: -10 });
    expect(target(163.5)).toEqual({ row: 1, lineOffset: null });
    expect(target(260)).toEqual({ row: 2, lineOffset: -10 });
    expect(target(518)).toEqual({ row: 3, lineOffset: null });
  });

  it("centers the insertion line across the full width of a section break", () => {
    const target = boardRowTarget([144, 0, 208], 20, null);
    for (const y of [144, 150, 164, 183.5]) {
      expect(target(y)).toEqual({ row: 2, lineOffset: -20 });
    }
    expect(target(184)).toEqual({ row: 2, lineOffset: null });
  });

  it("waits for the pointer to cross the midpoint of each phone card", () => {
    const target = boardRowTarget([120, 144, 256, 96], 20, 1);
    expect(target(59)).toEqual({ row: 0, lineOffset: -10 });
    expect(target(61).row).toBe(1);
    expect(target(431).row).toBe(1);
    expect(target(433)).toEqual({ row: 2, lineOffset: 266 });
    expect(target(650)).toEqual({ row: 3, lineOffset: 106 });
  });

  it("rejects drops over chrome even after scrolling and keeps outer gutters usable", () => {
    const grid = { left: 260, right: 1300, top: 100, bottom: 740 };
    const valid = (x: number, y: number) => isBoardDropPoint(x, y, grid, 84, 800, 20);
    expect(valid(260, 85)).toBe(true);
    expect(valid(260, 83)).toBe(false);
    expect(valid(259, 105)).toBe(false);
    expect(valid(1301, 150)).toBe(false);
    expect(valid(400, 750)).toBe(true);
    expect(valid(400, 780)).toBe(false);
    const scrolled = { ...grid, top: -350, bottom: 1280 };
    expect(isBoardDropPoint(410, 80, scrolled, 84, 800, 20)).toBe(false);
    expect(isBoardDropPoint(410, 801, scrolled, 84, 800, 20)).toBe(false);
    expect(isBoardDropPoint(410, 799, scrolled, 84, 800, 20)).toBe(true);
  });

  it("ignores no-op drops without ignoring stack, size or placement changes", () => {
    const a: BoardLayoutItem = {
      id: "A" as BoardWidgetId,
      layout: { row: 0, column: 0, width: 5, height: 0 },
    };
    const b = { id: "B" as BoardWidgetId, layout: { ...a.layout, stack: 1 } };
    const items = [a, b];
    expect(sameBoardSlots(items, structuredClone(items))).toBe(true);
    expect(sameBoardSlots(items, [b, a])).toBe(false);
    expect(sameBoardSlots(items, [a])).toBe(false);
    for (const change of [
      { stack: 2 },
      { beside: true as const },
      { height: 3 },
      { row: 1 },
      { column: 1 },
      { width: 6 },
    ]) {
      expect(sameBoardSlots(items, [a, { ...b, layout: { ...b.layout, ...change } }])).toBe(false);
    }
  });
});

describe("mixed-width stacks", () => {
  const grid = { width: 1180, columnGap: 20, rowGap: 20 };
  const source = "Drag" as BoardWidgetId;
  const items: BoardLayoutItem[] = [
    { id: "Tall" as BoardWidgetId, layout: { row: 0, column: 0, width: 5, height: 10 } },
    { id: "Upper" as BoardWidgetId, layout: { row: 0, column: 5, width: 7, height: 4 } },
    { id: "Lower" as BoardWidgetId, layout: { row: 0, column: 5, width: 3, height: 0, stack: 1 } },
    { id: source, layout: { row: 1, column: 0, width: 6, height: 3 } },
  ];
  const boxes = new Map<string, BoardCardBox>([
    ["Tall", { left: 0, top: 0, width: 480, height: 480 }],
    ["Upper", { left: 500, top: 0, width: 680, height: 192 }],
    ["Lower", { left: 500, top: 212, width: 280, height: 120 }],
    [source, { left: 0, top: 500, width: 580, height: 144 }],
  ]);
  const target = boardColumnTarget(items, source, boxes, grid);

  it("shows the fitted card at the right edge and throughout the vacant part of a line", () => {
    for (const x of [772, 792, 1000, 1170]) {
      const drop = target(0, x, 260)!;
      expect(drop.slot).toEqual({
        id: "Lower",
        side: "right",
        rect: { top: 212, left: 800, width: 380, height: 144 },
      });
      expect(drop.preview.find((item) => item.id === source)?.layout).toEqual({
        row: 0,
        column: 8,
        width: 4,
        height: 3,
        stack: 2,
        beside: true,
      });
      expect(drop.preview.find((item) => item.id === "Lower")).toEqual(items[2]);
    }
  });

  it("supports inserting before an internal row and keeps the center for swapping", () => {
    expect(target(0, 508, 260)?.slot).toEqual({
      id: "Lower",
      side: "left",
      rect: { top: 212, left: 500, width: 380, height: 144 },
    });
    expect(target(0, 635, 260)?.slot).toEqual({
      id: "Lower",
      side: "swap",
      rect: boxes.get("Lower"),
    });
  });

  it("keeps the top, inter-card gutter and area below a short stack available for stacking", () => {
    expect(target(0, 550, 216)?.slot).toMatchObject({ side: "before", rect: { top: 202 } });
    expect(target(0, 980, 197)?.slot).toMatchObject({ side: "after", rect: { top: 202 } });
    expect(target(0, 650, 400)?.slot).toMatchObject({
      side: "after",
      rect: { top: 342, width: 280 },
    });
    expect(target(0, 505, 328)?.slot.side).toBe("after");
    expect(target(0, 800, 408)?.slot.side).toBe("after");
  });

  it("stacks below the whole internal row even under its shorter card", () => {
    const right: BoardLayoutItem = {
      id: "Right" as BoardWidgetId,
      layout: { row: 0, column: 8, width: 4, height: 4, stack: 2, beside: true },
    };
    const split = [...items.slice(0, 3), right, items[3]!];
    const measured = new Map(boxes);
    measured.set("Right", { left: 800, top: 212, width: 380, height: 192 });
    const resolve = boardColumnTarget(split, source, measured, grid);
    expect(resolve(0, 960, 270)?.slot).toMatchObject({ id: "Right", side: "swap" });
    const drop = resolve(0, 660, 350)!;
    expect(drop.slot).toMatchObject({ side: "after", rect: { top: 414, width: 680 } });
    expect(drop.preview.find((item) => item.id === source)?.layout).toEqual({
      row: 0,
      column: 5,
      width: 7,
      height: 3,
      stack: 3,
    });
  });

  it("finds space beside the head and hits the wider member underneath", () => {
    const flipped = items.map((item) => {
      if (item.id === "Upper") return { ...item, layout: { ...item.layout, width: 3 } };
      if (item.id === "Lower") return { ...item, layout: { ...item.layout, width: 7 } };
      return item;
    });
    const measured = new Map(boxes);
    measured.set("Upper", { ...boxes.get("Upper")!, width: 280 });
    measured.set("Lower", { ...boxes.get("Lower")!, width: 680 });
    const resolve = boardColumnTarget(flipped, source, measured, grid);
    expect(resolve(0, 980, 100)?.slot).toMatchObject({
      id: "Upper",
      side: "right",
      rect: { left: 800, top: 0 },
    });
    expect(resolve(0, 980, 260)?.slot).toMatchObject({ id: "Lower", side: "swap" });
    expect(sameBoardSlots(resolve(0, 1172, 260)!.preview, flipped)).toBe(true);
  });
});

describe("independent board resize handles", () => {
  const layout = { row: 0, column: 8, width: 3, height: 0, stack: 2, beside: true as const };

  it("restricts each edge to one dimension and stops at the last column", () => {
    expect(boardResizeCursor("width", false)).toBe("ew-resize");
    expect(boardResizeCursor("height", false)).toBe("ns-resize");
    expect(boardResizeTarget(layout, "ew-resize", 8, 144, 96)).toEqual({ ...layout, width: 4 });
    expect(boardResizeTarget(layout, "ew-resize", -9, 144, 96)).toEqual(layout);
    expect(boardResizeTarget(layout, "ns-resize", 1, 144, 48)).toEqual({ ...layout, height: 4 });
  });

  it("resizes both dimensions at a corner and preserves the desktop width on phones", () => {
    expect(boardResizeCursor("right", false)).toBe("nwse-resize");
    expect(boardResizeTarget(layout, "nwse-resize", 1, 144, 96)).toEqual({
      ...layout,
      width: 4,
      height: 5,
    });
    expect(boardResizeCursor("right", true)).toBe("ns-resize");
    expect(boardResizeCursor("width", true)).toBeNull();
    expect(boardResizeCursor(undefined, false)).toBeNull();
  });
});
