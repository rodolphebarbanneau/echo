import {
  BOARD_LAYOUT_COLUMNS as COLUMNS,
  BOARD_LAYOUT_MAX_ROW as LAST_ROW,
  BOARD_LAYOUT_MIN_WIDTH,
  boardColumnRows,
  boardColumnWidth,
  clampBoardUnit as clamp,
  flattenBoardColumns,
  groupBoardColumns,
  normalizeBoardLayout,
  type BoardLayoutItem as LayoutItem,
  type BoardWidgetId,
} from "@echo/contracts";

export { editBoardLayout, placementWidth, resolveBoardLayout } from "@echo/contracts";
export type { LayoutItem };

// Two full-width neighbors already read as consecutive rows. Only offer
// stacking at full width when the user has widened an existing stack.
export function canStackInColumn(group: readonly LayoutItem[]) {
  return group.length > 1 || (group.length === 1 && boardColumnWidth(group) < COLUMNS);
}

function positionColumn(cards: readonly LayoutItem[], row: number, column: number) {
  const head = cards[0]!;
  return [{ id: head.id, layout: { ...head.layout, row, column } }, ...cards.slice(1)];
}

type Track<T> = { item: T; width: number; maxAcross?: number };

/** Apply the same wrapping and proportional fill to outer columns and to
 * cards sharing one line inside a stack. Keep four quarters in two pairs. */
function fitLines<T>(tracks: Track<T>[], span: number, minimum: number) {
  const capacity = Math.floor(span / minimum);
  const result: Track<T>[][] = [];
  for (let start = 0; start < tracks.length;) {
    const count = tracks.length - start;
    const lines = Math.ceil(count / capacity);
    // At two columns, give a wide leading panel its own line (6/3/3 -> 12 then 6/6).
    const wideFirst =
      capacity === 2 &&
      count === 3 &&
      tracks[start]!.width > Math.max(tracks[start + 1]!.width, tracks[start + 2]!.width);
    const line = tracks.slice(start, start + (wideFirst ? 1 : Math.ceil(count / lines)));
    // Preserve side-by-side cards when all of them fit. Otherwise wrap
    // inside each column rather than squeezing one below the minimum.
    const keepNeighbors = line.reduce((n, track) => n + (track.maxAcross ?? 1), 0) <= capacity;
    const floors = line.map((track) => minimum * (keepNeighbors ? (track.maxAcross ?? 1) : 1));
    let reserved = floors.reduce((sum, width) => sum + width, 0);
    let remaining = span;
    let weight = line.reduce((sum, track) => sum + track.width, 0);
    result.push(
      line.map((track, i) => {
        reserved -= floors[i]!;
        const width = clamp((track.width * remaining) / weight, floors[i]!, remaining - reserved);
        remaining -= width;
        weight -= track.width;
        return { item: track.item, width };
      }),
    );
    start += line.length;
  }
  return result;
}

function projectColumn(
  lines: readonly LayoutItem[][],
  row: number,
  column: number,
  span: number,
  minimum: number,
): LayoutItem[] {
  const group: LayoutItem[] = [];
  for (const cards of lines) {
    const tracks = cards.map((item) => ({ item, width: item.layout.width }));
    for (const wrapped of fitLines(tracks, span, minimum)) {
      for (const [index, { item, width }] of wrapped.entries()) {
        group.push({
          id: item.id,
          layout: {
            row,
            column,
            width,
            height: item.layout.height,
            ...(index > 0 && { beside: true as const }),
          },
        });
      }
    }
  }
  return group;
}

/** Derive a reading layout from canonical positions. Never feed projected slots back into storage. */
export function projectBoardLayout(
  items: readonly LayoutItem[],
  minWidth: number,
): readonly LayoutItem[] {
  const minimum = clamp(minWidth, BOARD_LAYOUT_MIN_WIDTH, COLUMNS);
  if (minimum === COLUMNS) {
    return items.map(({ id, layout: { height } }, row) => ({
      id,
      layout: { row, column: 0, width: COLUMNS, height },
    }));
  }
  if (minimum === BOARD_LAYOUT_MIN_WIDTH) return items;

  const columns = groupBoardColumns(items);
  const projected: LayoutItem[][] = [];
  let row = 0;
  for (let start = 0; start < columns.length;) {
    const sourceRow = columns[start]![0]!.layout.row;
    let end = start + 1;
    while (columns[end]?.[0]?.layout.row === sourceRow) end++;
    const tracks = columns.slice(start, end).map((group) => {
      const lines = boardColumnRows(group);
      return {
        item: lines,
        width: boardColumnWidth(group),
        maxAcross: lines.reduce((max, line) => Math.max(max, line.length), 1),
      };
    });
    for (const line of fitLines(tracks, COLUMNS, minimum)) {
      let column = 0;
      for (const { item: lines, width: span } of line) {
        projected.push(projectColumn(lines, row, column, span, minimum));
        column += span;
      }
      row++;
    }
    start = end;
  }
  return flattenBoardColumns(projected);
}

// Use a linear cell index for reading order, skipping any unusable tail of a row.
function nextStart(cursor: number, width: number): number {
  const remaining = COLUMNS - (cursor % COLUMNS);
  return width <= remaining ? cursor : cursor + remaining;
}

function moveCard(items: readonly LayoutItem[], from: number, to: number) {
  const ordered = [...items];
  ordered.splice(from, 1);
  ordered.splice(to, 0, items[from]!);
  return ordered;
}

/** Reorder by final reading index without saving the phone's full-width projection. */
export function reorderStackedLayout(
  items: readonly LayoutItem[],
  id: BoardWidgetId,
  targetIndex: number,
): readonly LayoutItem[] {
  const from = items.findIndex((item) => item.id === id);
  const to = clamp(targetIndex, 0, items.length - 1);
  if (from < 0 || from === to) return items;

  const columns = groupBoardColumns(items);
  const source = columns.findIndex((cards) => cards.includes(items[from]!));
  const target = columns.findIndex((cards) => cards.includes(items[to]!));
  const affected = columns.slice(Math.min(source, target), Math.max(source, target) + 1);
  if (affected.some((cards) => cards.length > 1)) {
    // A phone can't express which side of a stack a card should move to.
    // Keep the desktop slots in place and carry each card's height with it.
    return moveCard(items, from, to).map(({ id, layout }, index) => ({
      id,
      layout: { ...items[index]!.layout, height: layout.height },
    }));
  }
  if (items.length === columns.length) return reorderColumns(items, source, target);
  // Untouched mixed stacks still reserve the width of their widest line.
  const slots = columns.map((cards) => {
    const head = cards[0]!;
    return { id: head.id, layout: { ...head.layout, width: boardColumnWidth(cards) } };
  });
  const moved = reorderColumns(slots, source, target);
  return flattenBoardColumns(
    moved.map((item, index) => {
      const cards = columns[index]!;
      if (cards.length === 1) return [item];
      return positionColumn(cards, item.layout.row, item.layout.column);
    }),
  );
}

function reorderColumns(items: readonly LayoutItem[], from: number, to: number) {
  const ordered = moveCard(items, from, to);
  const first = Math.min(from, to);
  const last = Math.max(from, to);
  // Keep section breaks at their reading index. If a wider card forces a wrap,
  // shift subsequent desktop rows together instead of splitting their columns.
  const boundaries = items.map(({ layout }, index) => {
    if (!index) return 0;
    const gap = layout.row - items[index - 1]!.layout.row;
    if (gap > 1) return 2;
    return index > last && gap === 1 ? 1 : 0;
  });
  const afterBreak = (cursor: number, index: number) => {
    const boundary = boundaries[index]!;
    return boundary ? (Math.ceil(cursor / COLUMNS) + boundary - 1) * COLUMNS : cursor;
  };

  // Measure the smallest space the reordered run needs. Keep surrounding slots
  // fixed unless a wider card forces a spill into the next row.
  let cursor = 0;
  const limits = ordered.map(({ layout: { width } }, index) => {
    const anchor = items[index]!.layout;
    const unchanged = index < first || index > last;
    cursor = afterBreak(cursor, index);
    if (unchanged) cursor = Math.max(cursor, anchor.row * COLUMNS + anchor.column);
    if (index === first) cursor = Math.max(cursor, anchor.row * COLUMNS);
    const start = nextStart(cursor, width);
    cursor = start + width;
    if (unchanged) return start;
    if (index === last) return Math.max(start, (anchor.row + 1) * COLUMNS - width);
    return Infinity;
  });

  // Reserve room from the right so, for example, moving a wide card behind a
  // narrow one can slide the narrow one left instead of breaking their row.
  let end = (LAST_ROW + 1) * COLUMNS;
  for (let i = ordered.length - 1; i >= 0; i--) {
    const width = ordered[i]!.layout.width;
    const boundary = boundaries[i + 1];
    if (boundary) end = (Math.floor(end / COLUMNS) - boundary + 1) * COLUMNS;
    const tail = end % COLUMNS;
    if (tail < width) end -= tail;
    end = Math.min(limits[i]!, end - width);
    if (end < 0) return items;
    limits[i] = end;
  }

  // Within those bounds, reuse each original slot whenever the new card fits.
  cursor = 0;
  const moved = ordered.map(({ id, layout }, index) => {
    const anchor = items[index]!.layout;
    const min = nextStart(afterBreak(cursor, index), layout.width);
    const max = limits[index]!;
    const row = clamp(anchor.row, Math.floor(min / COLUMNS), Math.floor(max / COLUMNS));
    const column = clamp(
      anchor.column,
      Math.max(0, min - row * COLUMNS),
      Math.min(COLUMNS - layout.width, max - row * COLUMNS),
    );
    cursor = row * COLUMNS + column + layout.width;
    return { id, layout: { ...layout, row, column } };
  });
  return normalizeBoardLayout(moved);
}

/** Close gaps explicitly without changing the order, width or height of any tile. */
export function compactBoardLayout(items: readonly LayoutItem[]): readonly LayoutItem[] {
  const columns = groupBoardColumns(items);
  let column = 0;
  let row = 0;
  const packed = columns.map((cards) => {
    const width = boardColumnWidth(cards);
    if (column + width > COLUMNS) {
      row++;
      column = 0;
    }
    const group = positionColumn(cards, row, column);
    column += width;
    return group;
  });
  return flattenBoardColumns(packed);
}
