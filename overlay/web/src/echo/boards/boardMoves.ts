import {
  boardColumnRows,
  boardColumnWidth,
  groupBoardColumns,
  insertBoardRow,
  placeBoardWidgetBeside,
  stackBoardWidget,
  swapBoardWidgets,
  type BoardWidgetId,
} from "@echo/contracts";
import {
  canStackInColumn,
  editBoardLayout,
  reorderStackedLayout,
  type LayoutItem,
} from "./boardLayout";

export type BoardMove =
  | "up"
  | "down"
  | "left"
  | "right"
  | "first"
  | "last"
  | "row-above"
  | "row-below"
  | "stack-up"
  | "stack-down"
  | { kind: "before" | "after" | "beside" | "swap"; target: BoardWidgetId };

/** Click, tap and keyboard commands operate on the same saved slots as a drag. */
export function moveBoardWidget(
  items: readonly LayoutItem[],
  id: BoardWidgetId,
  move: BoardMove,
  singleColumn: boolean,
): readonly LayoutItem[] {
  const index = items.findIndex((item) => item.id === id);
  const source = items[index];
  if (!source) return items;
  if (singleColumn) {
    if (move === "first" || move === "last")
      return reorderStackedLayout(items, id, move === "first" ? 0 : items.length - 1);
    if (move !== "up" && move !== "down") return items;
    return reorderStackedLayout(items, id, index + (move === "up" ? -1 : 1));
  }
  if (typeof move === "object") {
    if (move.kind === "beside") return placeBoardWidgetBeside(items, id, move.target);
    return move.kind === "swap"
      ? swapBoardWidgets(items, id, move.target)
      : stackBoardWidget(items, id, move.target, move.kind);
  }
  if (move === "first" || move === "last") return items;
  const { layout } = source;
  const columns = groupBoardColumns(items);
  const column = columns.findIndex((group) => group.includes(source));
  const group = columns[column]!;
  const lines = boardColumnRows(group);
  const y = lines.findIndex((line) => line.includes(source));
  const line = lines[y]!;
  if (move === "left" || move === "right") {
    const dx = move === "left" ? -1 : 1;
    if (line.length > 1) {
      const peer = line[line.indexOf(source) + dx];
      return peer ? placeBoardWidgetBeside(items, id, peer.id, dx < 0 ? "before" : "after") : items;
    }
    const neighbor = columns[column + dx];
    if (neighbor?.[0]?.layout.row !== layout.row) return items;
    return editBoardLayout(items, id, {
      ...layout,
      column: layout.column + dx * boardColumnWidth(neighbor),
    });
  }
  const up = move === "up" || move === "stack-up" || move === "row-above";
  if (
    move === "row-above" ||
    move === "row-below" ||
    ((move === "stack-up" || move === "stack-down") && group.length > 1)
  ) {
    return insertBoardRow(items, id, layout.row + Number(!up));
  }
  const dy = up ? -1 : 1;
  if (move === "stack-up" || move === "stack-down") {
    const center = layout.column + layout.width / 2;
    const candidates = columns
      .filter((cards) => {
        const slot = cards[0]!.layout;
        return (
          (slot.row - layout.row) * dy > 0 &&
          slot.column <= center &&
          center < slot.column + boardColumnWidth(cards) &&
          canStackInColumn(cards)
        );
      })
      .flat();
    const target = up ? candidates.at(-1) : candidates[0];
    return target ? stackBoardWidget(items, id, target.id, up ? "after" : "before") : items;
  }

  const sibling = lines[y + dy]?.[0];
  if (sibling) return stackBoardWidget(items, id, sibling.id, up ? "before" : "after");
  const adjacent = columns.filter(([head]) => (head!.layout.row - layout.row) * dy > 0);
  const destination = up ? adjacent.at(-1) : adjacent[0];
  if (!destination) {
    // At an outer edge a card can still leave its neighbors for its own row.
    const shared = items.some((item) => item !== source && item.layout.row === layout.row);
    return shared ? insertBoardRow(items, id, layout.row + Number(!up)) : items;
  }
  return editBoardLayout(items, id, { ...layout, row: destination[0]!.layout.row });
}
