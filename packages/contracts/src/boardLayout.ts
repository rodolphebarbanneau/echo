import {
  BOARD_LAYOUT_COLUMNS as COLUMNS,
  BOARD_LAYOUT_MAX_HEIGHT,
  BOARD_LAYOUT_MAX_ROW as LAST_ROW,
  BOARD_LAYOUT_MIN_HEIGHT,
  BOARD_LAYOUT_MIN_WIDTH,
  type BoardWidget,
  type BoardWidgetLayout,
  type WidgetSize,
} from "./board.ts";
import type { BoardWidgetId } from "./ids.ts";

export type BoardLayoutItem = {
  readonly id: BoardWidgetId;
  readonly layout: BoardWidgetLayout;
};

const DEFAULT_WIDTH: Record<WidgetSize, number> = { s: 3, l: 6, xl: 12 };

export function placementWidth(widget: Pick<BoardWidget, "layout" | "size">) {
  return widget.layout?.width ?? DEFAULT_WIDTH[widget.size];
}

/** Keep saved coordinates and responsive projections on whole grid units. */
export function clampBoardUnit(value: number, min: number, max: number): number {
  return Number.isNaN(value) ? min : Math.max(min, Math.min(max, Math.round(value)));
}

function constrained(layout: BoardWidgetLayout): BoardWidgetLayout {
  const width = clampBoardUnit(layout.width, BOARD_LAYOUT_MIN_WIDTH, COLUMNS);
  return {
    row: clampBoardUnit(layout.row, 0, LAST_ROW),
    column: clampBoardUnit(layout.column, 0, COLUMNS - width),
    width,
    height:
      layout.height > 0
        ? clampBoardUnit(layout.height, BOARD_LAYOUT_MIN_HEIGHT, BOARD_LAYOUT_MAX_HEIGHT)
        : 0,
  };
}

export function sameBoardWidgetLayout(
  a: BoardWidgetLayout | null | undefined,
  b: BoardWidgetLayout | null | undefined,
): boolean {
  if (!a || !b) return !a && !b;
  return (
    a === b ||
    (a.row === b.row &&
      a.column === b.column &&
      a.stack === b.stack &&
      a.beside === b.beside &&
      a.width === b.width &&
      a.height === b.height)
  );
}

/** A group is stored in reading order. Its first card is anchored to the board.
 * Each later card either starts a new line or follows its left neighbor. */
export function groupBoardColumns(items: readonly BoardLayoutItem[]): BoardLayoutItem[][] {
  const groups: BoardLayoutItem[][] = [];
  for (const item of items) {
    const group = groups.at(-1);
    if (group && item.layout.stack && item.layout.row === group[0]!.layout.row) group.push(item);
    else groups.push([item]);
  }
  return groups;
}

export function boardColumnRows(group: readonly BoardLayoutItem[]): BoardLayoutItem[][] {
  const lines: BoardLayoutItem[][] = [];
  for (const item of group) {
    const line = lines.at(-1);
    if (item.layout.beside && line) line.push(item);
    else lines.push([item]);
  }
  return lines;
}

/** Reserve the widest line, even when the first card is narrower. */
export function boardColumnWidth(group: readonly BoardLayoutItem[]): number {
  let width = 0;
  let line = 0;
  for (const { layout } of group) {
    line = (layout.beside ? line : 0) + layout.width;
    width = Math.max(width, line);
  }
  return width;
}

type Lines = readonly (readonly BoardLayoutItem[])[];
type Origin = Pick<BoardWidgetLayout, "row" | "column">;

function positionColumn(lines: Lines, origin: Origin): BoardLayoutItem[] {
  const result: BoardLayoutItem[] = [];
  for (const line of lines) {
    let column = origin.column;
    for (const item of line) {
      const layout: BoardWidgetLayout = {
        row: origin.row,
        column,
        width: item.layout.width,
        height: item.layout.height,
        ...(result.length && { stack: result.length }),
        ...(column !== origin.column && { beside: true as const }),
      };
      result.push(sameBoardWidgetLayout(item.layout, layout) ? item : { id: item.id, layout });
      column += layout.width;
    }
  }
  return result;
}

export function flattenBoardColumns(columns: Lines): BoardLayoutItem[] {
  return columns.flatMap((group) =>
    group.length ? positionColumn(boardColumnRows(group), group[0]!.layout) : [],
  );
}

function footprint(group: readonly BoardLayoutItem[]): BoardLayoutItem {
  const { id, layout } = group[0]!;
  return { id, layout: { ...layout, width: boardColumnWidth(group) } };
}

/** Close holes in reading order. When a group grows past the board's right
 * edge, move the trailing groups intact and preserve later section breaks. */
function packGroups(columns: Lines): BoardLayoutItem[] {
  const result: BoardLayoutItem[] = [];
  let originalRow = -1;
  let row = -1;
  let column = 0;
  for (const group of columns) {
    if (!group.length) continue;
    const sourceRow = group[0]!.layout.row;
    const width = boardColumnWidth(group);
    if (originalRow !== sourceRow) {
      row += originalRow >= 0 && sourceRow > originalRow + 1 ? 2 : 1;
      originalRow = sourceRow;
      column = 0;
    } else if (column + width > COLUMNS) {
      row++;
      column = 0;
    }
    const lines = boardColumnRows(group);
    // With no other line to span, peers are ordinary board siblings again.
    if (lines.length === 1 && group.length > 1) {
      for (const item of group) {
        result.push(...positionColumn([[item]], { row, column }));
        column += item.layout.width;
      }
      continue;
    }
    result.push(...positionColumn(lines, { row, column }));
    column += width;
  }
  return result;
}

export function normalizeBoardLayout(
  items: readonly BoardLayoutItem[],
): readonly BoardLayoutItem[] {
  return packGroups(groupBoardColumns(items));
}

function packColumns(items: readonly BoardLayoutItem[]): BoardLayoutItem[] {
  return packGroups(items.map((item) => [item]));
}

function overlaps(a: BoardWidgetLayout, b: BoardWidgetLayout): boolean {
  return a.row === b.row && a.column < b.column + b.width && b.column < a.column + a.width;
}

/** Reserve complete groups before appending automatic placements. Sorting
 * cards by x would interleave a wide lower line with its upper neighbors. */
export function resolveBoardLayout(widgets: readonly BoardWidget[]): readonly BoardLayoutItem[] {
  const visible = widgets
    .filter((item) => !item.hidden)
    .toSorted((a, b) => a.position - b.position);
  const manual = visible.flatMap(({ id, layout }) =>
    layout ? [{ id, layout: { ...layout, ...constrained(layout) } }] : [],
  );
  const rows = new Map<number, BoardWidgetLayout[]>();
  const placed: BoardLayoutItem[][] = [];
  const pending = new Map<BoardWidgetId, BoardLayoutItem[]>();
  for (const group of groupBoardColumns(manual)) {
    const { id, layout } = footprint(group);
    const row = rows.get(layout.row) ?? [];
    if (row.some((other) => overlaps(layout, other))) {
      pending.set(id, group);
      continue;
    }
    row.push(layout);
    rows.set(layout.row, row);
    placed.push(group);
  }
  placed.sort(([a], [b]) => a!.layout.row - b!.layout.row || a!.layout.column - b!.layout.column);
  const columns = groupBoardColumns(packGroups(placed));
  const last = columns.at(-1);
  let row = last?.[0]?.layout.row ?? 0;
  let column = last ? last[0]!.layout.column + boardColumnWidth(last) : 0;
  for (const widget of visible) {
    const group = widget.layout
      ? pending.get(widget.id)
      : [
          {
            id: widget.id,
            layout: { row: 0, column: 0, width: placementWidth(widget), height: 0 },
          },
        ];
    if (!group) continue;
    const width = boardColumnWidth(group);
    if (column + width > COLUMNS) {
      row++;
      column = 0;
    }
    if (row > LAST_ROW) {
      // Prefer a free tail on an existing row at the addressable row limit.
      const end = columns.findLastIndex(
        ([head], i) =>
          columns[i + 1]?.[0]?.layout.row !== head!.layout.row &&
          head!.layout.column + boardColumnWidth(columns[i]!) + width <= COLUMNS,
      );
      if (end >= 0) {
        const previous = columns[end]!;
        const slot = previous[0]!.layout;
        columns.splice(
          end + 1,
          0,
          positionColumn(boardColumnRows(group), {
            row: slot.row,
            column: slot.column + boardColumnWidth(previous),
          }),
        );
        continue;
      }
    }
    columns.push(positionColumn(boardColumnRows(group), { row, column }));
    column += width;
  }
  return columns.flat();
}

/** Delete within the line first so removing a head cannot attach the next
 * card to an unrelated group or the line above it. */
function detach(items: readonly BoardLayoutItem[], id: BoardWidgetId) {
  return groupBoardColumns(items).flatMap((group) => {
    if (!group.some((item) => item.id === id)) return group;
    const lines = boardColumnRows(group).map((line) => line.filter((item) => item.id !== id));
    return positionColumn(lines, group[0]!.layout);
  });
}

function insertInColumn(
  items: readonly BoardLayoutItem[],
  id: BoardWidgetId,
  targetId: BoardWidgetId,
  side: "before" | "after",
  mode: "beside" | "stack" | "restore",
): readonly BoardLayoutItem[] {
  if (id === targetId) return items;
  const source = items.find((item) => item.id === id);
  if (!source) return items;
  // Keep the remaining line together until the move is complete.
  const groups = groupBoardColumns(closeVacancy(detach(items, id), source.layout.row));
  const index = groups.findIndex((group) => group.some((item) => item.id === targetId));
  const destination = groups[index];
  if (!destination) return items;
  const origin = destination[0]!.layout;
  const lines = boardColumnRows(destination);
  const lineIndex = lines.findIndex((line) => line.some((item) => item.id === targetId));
  const line = lines[lineIndex]!;
  const offset = Number(side === "after");
  const width = totalWidth(line);
  const available =
    COLUMNS -
    groups.reduce(
      (sum, group) =>
        group !== destination && group[0]!.layout.row === origin.row
          ? sum + boardColumnWidth(group)
          : sum,
      0,
    );
  if (mode === "beside") {
    const room = available - width;
    if (room < BOARD_LAYOUT_MIN_WIDTH) return items;
    const insert = line.findIndex((item) => item.id === targetId) + offset;
    line.splice(insert, 0, {
      id,
      layout: { ...source.layout, width: Math.min(room, source.layout.width) },
    });
  } else {
    const sameGroup = groupBoardColumns(items).some(
      (group) => group.includes(source) && group.some((item) => item.id === targetId),
    );
    const requested = mode === "restore" || sameGroup ? source.layout.width : width;
    if (requested > available) return items;
    lines.splice(lineIndex + offset, 0, [{ id, layout: { ...source.layout, width: requested } }]);
  }
  groups[index] = positionColumn(lines, origin);
  return packGroups(groups);
}

export function stackBoardWidget(
  items: readonly BoardLayoutItem[],
  id: BoardWidgetId,
  targetId: BoardWidgetId,
  side: "before" | "after",
  preserveWidth = false,
): readonly BoardLayoutItem[] {
  return insertInColumn(items, id, targetId, side, preserveWidth ? "restore" : "stack");
}

/** Only the dropped card may need to fit a smaller space. */
export function placeBoardWidgetBeside(
  items: readonly BoardLayoutItem[],
  id: BoardWidgetId,
  targetId: BoardWidgetId,
  side: "before" | "after" = "after",
): readonly BoardLayoutItem[] {
  return insertInColumn(items, id, targetId, side, "beside");
}

/** Removing the only card in a row must not turn its absence into a section break. */
export function removeBoardLayoutItem(
  items: readonly BoardLayoutItem[],
  id: BoardWidgetId,
): readonly BoardLayoutItem[] {
  const source = items.find((item) => item.id === id);
  if (!source) return items;
  const rest = detach(items, id);
  return normalizeBoardLayout(closeVacancy(rest, source.layout.row));
}

function closeVacancy(items: readonly BoardLayoutItem[], row: number) {
  if (items.some((item) => item.layout.row === row)) return items;
  return shiftRows(items, row + 1, -1);
}

export function hasSpaceAbove(items: readonly BoardLayoutItem[], row: number) {
  return row > 0 && !items.some((item) => item.layout.row === row - 1);
}

function shiftRows(items: readonly BoardLayoutItem[], from: number, by: number) {
  return items.map((item) =>
    item.layout.row < from
      ? item
      : {
          ...item,
          layout: { ...item.layout, row: item.layout.row + by },
        },
  );
}

export function toggleBoardSpacing(items: readonly BoardLayoutItem[], row: number) {
  if (!row || !items.some((item) => item.layout.row === row)) return items;
  const remove = hasSpaceAbove(items, row);
  if (!remove && items.at(-1)!.layout.row >= LAST_ROW) return items;
  return shiftRows(items, row, remove ? -1 : 1);
}

/** A drop in a gutter inserts one occupied row. Reuse an existing separator if present. */
export function insertBoardRow(
  items: readonly BoardLayoutItem[],
  id: BoardWidgetId,
  beforeRow: number,
): readonly BoardLayoutItem[] {
  const source = items.find((item) => item.id === id);
  const last = items.at(-1)?.layout.row ?? -1;
  if (!source || beforeRow < 0 || beforeRow > last + 1) return items;
  if (hasSpaceAbove(items, beforeRow)) {
    return editBoardLayout(items, id, { ...source.layout, row: beforeRow - 1 });
  }
  const rest = shiftRows(detach(items, id), beforeRow, 1);
  const vacancy = source.layout.row + Number(source.layout.row >= beforeRow);
  const moved = { id, layout: { ...constrained(source.layout), row: beforeRow, column: 0 } };
  const next = normalizeBoardLayout(
    closeVacancy(
      [...rest, moved].sort((a, b) => a.layout.row - b.layout.row),
      vacancy,
    ),
  );
  return next.at(-1)!.layout.row <= LAST_ROW ? next : items;
}

function totalWidth(items: readonly BoardLayoutItem[]) {
  return items.reduce((sum, item) => sum + item.layout.width, 0);
}

export function maximumWidgetWidth(layout: Pick<BoardWidgetLayout, "column">) {
  return COLUMNS - layout.column;
}

/** The left edge stays anchored. Cards on the right can move or wrap,
 * but a resize never spends another card's width. */
function resizeWidget(
  items: readonly BoardLayoutItem[],
  source: BoardLayoutItem,
  request: BoardWidgetLayout,
): readonly BoardLayoutItem[] {
  const width = Math.min(request.width, maximumWidgetWidth(source.layout));
  const resized = { id: source.id, layout: { ...source.layout, width, height: request.height } };
  if (sameBoardWidgetLayout(resized.layout, source.layout)) return items;
  if (width === source.layout.width) return items.map((item) => (item === source ? resized : item));
  const groups = groupBoardColumns(items);
  const index = groups.findIndex((group) => group.includes(source));
  const group = groups[index]!;
  const origin = group[0]!.layout;
  const lines = boardColumnRows(group);
  const lineIndex = lines.findIndex((line) => line.includes(source));
  const line = lines[lineIndex]!;
  line[line.indexOf(source)] = resized;
  let end = origin.column;
  const overflow = line.findIndex((item) => (end += item.layout.width) > COLUMNS);
  if (overflow >= 0) lines.splice(lineIndex + 1, 0, line.splice(overflow));
  groups[index] = positionColumn(lines, origin);
  const result = packGroups(groups);
  return result.at(-1)!.layout.row > LAST_ROW ? items : result;
}

/** Keep the slot in place and exchange the individual cards, including their heights. */
export function swapBoardWidgets(
  items: readonly BoardLayoutItem[],
  id: BoardWidgetId,
  targetId: BoardWidgetId,
): readonly BoardLayoutItem[] {
  const source = items.find((item) => item.id === id);
  const target = items.find((item) => item.id === targetId);
  if (!source || !target || source === target) return items;
  return items.map((item) => {
    const other = item === source ? target : item === target ? source : null;
    return other ? { id: other.id, layout: { ...item.layout, height: other.layout.height } } : item;
  });
}

/** Treat each group as one horizontal slot for board moves. A vertical
 * move or a move into free space can take a single card out of a group. */
export function editBoardLayout(
  items: readonly BoardLayoutItem[],
  id: BoardWidgetId,
  layout: BoardWidgetLayout,
  pointerColumn?: number,
): readonly BoardLayoutItem[] {
  const source = items.find((item) => item.id === id);
  if (!source || (pointerColumn === undefined && sameBoardWidgetLayout(source.layout, layout)))
    return items;
  const next = constrained(layout);
  if (
    source.layout.row === next.row &&
    (layout.width !== source.layout.width || layout.height !== source.layout.height)
  )
    return resizeWidget(items, source, next);
  if (!items.some((item) => item.layout.stack))
    return editColumns(items, id, layout, pointerColumn);
  const groups = groupBoardColumns(items);
  const group = groups.find((column) => column.includes(source))!;
  const heads = groups.map(footprint);
  const destination = heads.filter((item) => item.layout.row === next.row);
  const used = totalWidth(destination);
  const leavingForOpenSpace = (pointerColumn ?? next.column) >= used;
  if (group.length > 1 && (source.layout.row !== next.row || leavingForOpenSpace)) {
    const center = pointerColumn ?? next.column + next.width / 2;
    if (used + next.width > COLUMNS) {
      if (leavingForOpenSpace) return items;
      const hit =
        destination.find(({ layout }) => layout.column + layout.width > center) ??
        destination.at(-1)!;
      return swapBoardWidgets(items, id, hit.id);
    }
    const before = destination.find(({ layout }) => layout.column + layout.width / 2 > center);
    const rest = detach(items, id);
    const index = before
      ? rest.findIndex((item) => item.id === before.id)
      : rest.findIndex((item) => item.layout.row > next.row);
    rest.splice(index < 0 ? rest.length : index, 0, { id, layout: next });
    return normalizeBoardLayout(rest);
  }

  const byHead = new Map(groups.map((column) => [column[0]!.id, column]));
  const head = group[0]!;
  const moved = editColumns(
    heads,
    head.id,
    {
      ...layout,
      width: boardColumnWidth(group),
      height: head.layout.height,
    },
    pointerColumn,
  );
  // A swap that changes slot widths exchanges two individual occupants.
  // Never stretch the other lines of an entire group to match one card.
  const exchanged = moved.find(
    (item) => item.id !== head.id && item.layout.width !== boardColumnWidth(byHead.get(item.id)!),
  );
  if (exchanged) return swapBoardWidgets(items, id, exchanged.id);
  return moved.flatMap((item) =>
    positionColumn(boardColumnRows(byHead.get(item.id)!), item.layout),
  );
}

/** Reorder a row once the pointer or a commanded edge passes the midpoint of its neighbor.
 * A drop into another row uses the available space or exchanges occupied slots. */
function editColumns(
  items: readonly BoardLayoutItem[],
  id: BoardWidgetId,
  layout: BoardWidgetLayout,
  pointerColumn?: number,
): readonly BoardLayoutItem[] {
  const source = items.find((item) => item.id === id);
  if (!source) return items;
  const current = source.layout;
  const next = constrained(layout);
  const sourceRow = items.filter((item) => item.layout.row === current.row);
  const index = sourceRow.indexOf(source);
  const rest = items.filter(
    (item) => item.layout.row !== current.row && item.layout.row !== next.row,
  );
  const finish = (targetRow: readonly BoardLayoutItem[] = []) => {
    // Stable row sort retains the chosen insertion order within each row.
    const rows = [...rest, ...sourceRow, ...targetRow].sort((a, b) => a.layout.row - b.layout.row);
    return packColumns(closeVacancy(rows, current.row));
  };

  if (current.row === next.row) {
    if (pointerColumn === undefined && next.column === current.column) return items;
    const left = (pointerColumn ?? next.column) < current.column;
    const edge = pointerColumn ?? (left ? next.column : next.column + next.width);
    sourceRow.splice(index, 1);
    const before = sourceRow.findIndex(({ layout }) => {
      const center = layout.column + layout.width / 2;
      return left ? center >= edge : center > edge;
    });
    sourceRow.splice(before < 0 ? sourceRow.length : before, 0, source);
    return finish();
  }

  const targetRow = items.filter((item) => item.layout.row === next.row);
  const moved = { id, layout: next };
  const used = totalWidth(targetRow);
  const center = pointerColumn ?? next.column + next.width / 2;
  if (used + next.width <= COLUMNS) {
    sourceRow.splice(index, 1);
    const before = targetRow.findIndex(({ layout }) => layout.column + layout.width / 2 > center);
    targetRow.splice(before < 0 ? targetRow.length : before, 0, moved);
    return finish(targetRow);
  }

  // An insufficient gap isn't a card. Swap just the hovered slot when that
  // suffices, even if the dragged widget clips another card. A full-width
  // widget can still exchange with two halves.
  if (pointerColumn !== undefined && pointerColumn >= used) return items;
  const hovered =
    pointerColumn === undefined
      ? undefined
      : targetRow.find(({ layout }) => layout.column + layout.width > center);
  const hits =
    hovered && next.width <= COLUMNS - used + hovered.layout.width
      ? [hovered]
      : targetRow.filter(({ layout }) => overlaps(layout, next));
  const start = targetRow.indexOf(hits[0]!);
  const freed = COLUMNS - totalWidth(sourceRow) + current.width;
  const available = COLUMNS - used + totalWidth(hits);
  if (totalWidth(hits) <= freed && next.width <= available) {
    sourceRow.splice(
      index,
      1,
      ...hits.map((item) => ({
        ...item,
        layout: { ...item.layout, row: current.row },
      })),
    );
    targetRow.splice(start, hits.length, moved);
  } else {
    // A glancing overlap must not scatter cards to unrelated rows. Exchange
    // the two closest slots, retaining their widths when both rows are full.
    const target =
      hovered ?? hits.find(({ layout }) => layout.column + layout.width > center) ?? hits.at(-1)!;
    sourceRow[index] = { id: target.id, layout: { ...current, height: target.layout.height } };
    targetRow[targetRow.indexOf(target)] = {
      id,
      layout: { ...target.layout, height: next.height },
    };
  }
  return finish(targetRow);
}
