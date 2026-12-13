import {
  BOARD_LAYOUT_COLUMNS,
  BOARD_LAYOUT_MAX_HEIGHT,
  BOARD_LAYOUT_MAX_ROW,
  BOARD_LAYOUT_MIN_HEIGHT,
  BOARD_LAYOUT_MIN_WIDTH,
  boardColumnRows,
  boardColumnWidth,
  groupBoardColumns,
  placeBoardWidgetBeside,
  sameBoardWidgetLayout,
  stackBoardWidget,
  swapBoardWidgets,
  type BoardLayoutItem,
  type BoardWidgetId,
  type BoardWidgetLayout,
} from "@echo/contracts";
import { canStackInColumn } from "./boardLayout";

export const HEIGHT_STEP = 48;

export function resizeHeight(initial: number, pixels: number, delta: number) {
  if (!delta) return initial;
  const height = initial || pixels / HEIGHT_STEP;
  const next = Math.min(
    BOARD_LAYOUT_MAX_HEIGHT,
    Math.max(BOARD_LAYOUT_MIN_HEIGHT, Math.round(height) + delta),
  );
  // An auto-sized card can already be shorter or taller than the fixed-size range.
  // A nudge at that limit must not resize it in the opposite direction.
  return (next - height) * delta > 0 ? next : initial;
}

export type BoardResizeCursor = "ns-resize" | "ew-resize" | "nwse-resize";

export function boardResizeCursor(
  handle: string | undefined,
  singleColumn: boolean,
): BoardResizeCursor | null {
  if (handle === "height") return "ns-resize";
  if (handle === "width") return singleColumn ? null : "ew-resize";
  if (handle === "right") return singleColumn ? "ns-resize" : "nwse-resize";
  return null;
}

export function boardResizeTarget(
  layout: BoardWidgetLayout,
  cursor: BoardResizeCursor,
  deltaColumns: number,
  initialHeight: number,
  dy: number,
): BoardWidgetLayout {
  return {
    ...layout,
    width:
      cursor === "ns-resize"
        ? layout.width
        : Math.max(
            BOARD_LAYOUT_MIN_WIDTH,
            Math.min(BOARD_LAYOUT_COLUMNS - layout.column, layout.width + deltaColumns),
          ),
    height:
      cursor === "ew-resize"
        ? layout.height
        : resizeHeight(layout.height, initialHeight, Math.round(dy / HEIGHT_STEP)),
  };
}

/** CSS grid tracks share one gutter. A widget's physical center must also
 * be its logical center, independently of the card's original grip point. */
export function boardPointerColumn(offset: number, width: number, gap: number) {
  return ((offset + gap / 2) * BOARD_LAYOUT_COLUMNS) / (width + gap);
}

export type BoardCardBox = Pick<DOMRect, "top" | "left" | "width" | "height">;

export type BoardDropSlot = {
  id: BoardWidgetId;
  side: "before" | "after" | "left" | "right" | "swap";
  rect: BoardCardBox;
};

/** Resolve the internal row before testing its cards. A narrow row in a stack
 * leaves a horizontal insertion target even if a wider row sits above it. */
export function boardColumnTarget(
  items: readonly BoardLayoutItem[],
  sourceId: BoardWidgetId,
  boxes: ReadonlyMap<string, BoardCardBox>,
  grid: { width: number; columnGap: number; rowGap: number },
) {
  const { width, columnGap, rowGap } = grid;
  const step = (width + columnGap) / BOARD_LAYOUT_COLUMNS;
  const groups = groupBoardColumns(items);
  const fromStack = groups.some(
    (group) => group.length > 1 && group.some((item) => item.id === sourceId),
  );
  const columns = groups.map((group, index) => {
    const { row, column } = group[0]!.layout;
    const stacked = group.length > 1;
    const left = column * step;
    const span = boardColumnWidth(group) * step - columnGap;
    const last = groups[index + 1]?.[0]?.layout.row !== row;
    const right = stacked && last ? width : left + span;
    const lines = boardColumnRows(group).flatMap((line) => {
      const cards = line.flatMap(({ id }) => {
        const box = boxes.get(id);
        return box ? [{ id, box }] : [];
      });
      if (!cards.length) return [];
      const top = cards[0]!.box.top;
      const bottom = Math.max(...cards.map(({ box }) => box.top + box.height));
      return [{ cards, top, bottom }];
    });
    return { row, left, right, stacked, lines, allowStack: canStackInColumn(group) };
  });
  return (
    row: number,
    x: number,
    y: number,
  ): {
    slot: BoardDropSlot;
    preview: readonly BoardLayoutItem[];
  } | null => {
    const group = columns.find((col) => col.row === row && x >= col.left && x < col.right);
    if (!group) return null;
    const line = group.lines.find(({ bottom }) => y < bottom + rowGap / 2) ?? group.lines.at(-1);
    if (!line) return null;
    const { id, box } =
      line.cards.find(({ box }) => x < box.left + box.width + columnGap / 2) ?? line.cards.at(-1)!;
    if (sourceId === id) return null;
    const inside = x >= box.left && x < box.left + box.width;
    const edge = Math.min(20, box.height / 5);
    const above = y < line.top || (inside && y < box.top + edge);
    const below = y >= line.bottom || (inside && y >= box.top + box.height - edge);
    if (group.allowStack && (above || below)) {
      const side = above ? "before" : "after";
      const top = above ? line.top - rowGap / 2 : line.bottom + rowGap / 2;
      const preview = stackBoardWidget(items, sourceId, id, side);
      const placed = preview.find((item) => item.id === sourceId)!.layout;
      const rect = { top, left: group.left, width: placed.width * step - columnGap, height: 2 };
      return { slot: { id, side, rect }, preview };
    }

    if (group.stacked && (x < box.left + edge || x >= box.left + box.width - edge)) {
      const side = x < box.left + edge ? "left" : "right";
      const preview = placeBoardWidgetBeside(
        items,
        sourceId,
        id,
        side === "left" ? "before" : "after",
      );
      const placed = preview.find((item) => item.id === sourceId)!.layout;
      // The contract may narrow the dragged widget to fit a vacant slot.
      // Project that exact result instead of guessing from the target width.
      const rect = {
        top: line.top,
        left: placed.column * step,
        width: placed.width * step - columnGap,
        height: boxes.get(sourceId)!.height,
      };
      return { slot: { id, side, rect }, preview };
    }
    if ((fromStack || group.stacked) && inside && y < box.top + box.height) {
      return {
        slot: { id, side: "swap", rect: box },
        preview: swapBoardWidgets(items, sourceId, id),
      };
    }
    return null;
  };
}

/** Snapshot the tracks before dragging. The extra drop row mounts during the gesture. */
export function boardRowTarget(heights: readonly number[], gap: number, listIndex: number | null) {
  let next = 0;
  const rows = heights.map((height, index) => {
    const top = next;
    next += height + gap;
    return { top, bottom: top + height, index };
  });
  if (listIndex !== null) {
    // On a phone the widgets form a list. Indicate the actual insertion gap
    // in the stationary list, accounting for removal of the dragged item.
    return (offset: number) => {
      const before = rows.find((row) => offset < (row.top + row.bottom) / 2)?.index ?? rows.length;
      const downward = before > listIndex;
      const row = downward ? before - 1 : before;
      return { row, lineOffset: downward ? heights[row]! + gap / 2 : -gap / 2 };
    };
  }
  return (offset: number) => {
    // A section separator is an empty track with a gutter on either side.
    // Treat both gutters as one target, including fractional track heights.
    let bottom = -gap;
    for (const row of rows) {
      if (row.bottom === row.top) continue;
      if (offset >= bottom && offset < row.top) {
        return { row: row.index, lineOffset: row.index ? (bottom - row.top) / 2 : 0 };
      }
      if (offset < row.bottom) return { row: row.index, lineOffset: null };
      bottom = row.bottom;
    }
    return { row: Math.min(rows.length, BOARD_LAYOUT_MAX_ROW), lineOffset: null };
  };
}

type Bounds = Pick<DOMRect, "top" | "bottom" | "left" | "right">;

/** Pointer capture keeps firing over the sidebar, toolbar and outside the
 * window. Keep just the outer gutters and the visible canvas droppable. */
export function isBoardDropPoint(
  x: number,
  y: number,
  grid: Bounds,
  top: number,
  bottom: number,
  gap: number,
) {
  return (
    x >= grid.left &&
    x < grid.right &&
    y >= Math.max(top, grid.top - gap) &&
    y < Math.min(bottom, grid.bottom + gap)
  );
}

/** Some moves normalize back to the original slots. Do not offer a drop or
 * persist a change when that happens, even if the operation allocated a new array. */
export function sameBoardSlots(a: readonly BoardLayoutItem[], b: readonly BoardLayoutItem[]) {
  return (
    a === b ||
    (a.length === b.length &&
      a.every(({ id, layout }, index) => {
        const other = b[index]!;
        return id === other.id && sameBoardWidgetLayout(layout, other.layout);
      }))
  );
}
