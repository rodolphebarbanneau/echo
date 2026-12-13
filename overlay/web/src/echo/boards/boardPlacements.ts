import type {
  BoardId,
  BoardLayoutCommit,
  BoardLayoutUpdate,
  BoardWidget,
  EchoHello,
  WidgetId,
  WidgetRecord,
  WidgetSize,
} from "@echo/contracts";
import { sameBoardWidgetLayout } from "@echo/contracts";
import { placementWidth, type LayoutItem } from "./boardLayout";

export type LayoutSnapshot = BoardLayoutUpdate["expected"];

export type LayoutHistory = {
  past: readonly LayoutSnapshot[];
  present: LayoutSnapshot;
  future: readonly LayoutSnapshot[];
};

export type LayoutBatch = {
  next: LayoutHistory;
  confirmed: (LayoutHistory & BoardLayoutCommit) | null;
};

/** The Master must preserve stack positions when it validates and saves the grid. */
export function boardLayoutUnavailable(hello: EchoHello | null): string | null {
  if (!hello) return "Connect to the Echo Master to edit board layouts.";
  return hello.capabilities.includes("boards.layout.rows")
    ? null
    : "Update or restart the Echo Master, then reload this page to edit board layouts.";
}

export function sameLayout(a: LayoutSnapshot, b: LayoutSnapshot): boolean {
  return (
    a === b ||
    (a.length === b.length &&
      a.every((entry, index) => {
        const other = b[index]!;
        return (
          entry.boardWidgetId === other.boardWidgetId &&
          entry.position === other.position &&
          entry.size === other.size &&
          sameBoardWidgetLayout(entry.layout, other.layout)
        );
      }))
  );
}

/** Interim feed events can reflect older writes, including an undo back to the same layout. */
export function canKeepLayoutHistory(
  present: LayoutSnapshot,
  committedRevision: number | null,
  incoming: LayoutSnapshot,
  revision: number,
): boolean {
  if (committedRevision !== null && revision >= committedRevision)
    return sameLayout(present, incoming);
  // Layout writes cannot add, hide or remove a placement. Invalidate those changes immediately.
  if (present.length !== incoming.length) return false;
  const ids = new Set(present.map((entry) => entry.boardWidgetId));
  return incoming.every((entry) => ids.has(entry.boardWidgetId));
}

/** Coalesce rapid edits, comparing each write with the last acknowledged layout. */
export async function saveLayoutBatch(
  boardId: BoardId,
  expected: LayoutSnapshot,
  batch: LayoutBatch,
  save: (update: BoardLayoutUpdate) => Promise<BoardLayoutCommit>,
): Promise<BoardLayoutCommit> {
  for (;;) {
    const requested = batch.next;
    const result = await save(layoutUpdate(boardId, expected, requested.present));
    const done = sameLayout(requested.present, batch.next.present);
    // Keep an acknowledged rollback point if the next write fails. A quick
    // undo can restore this same layout with a different redo stack.
    batch.confirmed = { ...(done ? batch.next : requested), revision: result.revision };
    if (done) return result;
    expected = requested.present;
  }
}

export function layoutSnapshot(widgets: readonly BoardWidget[]): LayoutSnapshot {
  return widgets.map(({ id, size, position, layout }) => ({
    boardWidgetId: id,
    position,
    size,
    layout: layout ?? null,
  }));
}

/** Undo restores the visible slots, even when the first write compares against
 * sparse saved coordinates. Automatic placements must stay automatic. */
export function historySnapshot(
  snapshot: LayoutSnapshot,
  items: readonly LayoutItem[],
): LayoutSnapshot {
  const byId = new Map(snapshot.map((entry) => [entry.boardWidgetId, entry]));
  return items.map(({ id, layout }, position) => {
    const source = byId.get(id)!;
    return { ...source, position, layout: source.layout ? layout : null };
  });
}

/** Automatic placements can have earlier stored positions than the manual
 * cards they follow on screen. Reset dimensions without moving those cards. */
export function resetPlacements(
  placements: readonly BoardWidget[],
  items: readonly LayoutItem[],
  getDefaultSize: (widget: BoardWidget) => WidgetSize,
): LayoutSnapshot {
  const sources = new Map(placements.map((widget) => [widget.id, widget]));
  return items.map(({ id }, position) => ({
    boardWidgetId: id,
    size: getDefaultSize(sources.get(id)!),
    position,
    layout: null,
  }));
}

/** Widget code still chooses from its declared render sizes. The placement owns its actual width. */
export function resizedPlacements(
  placements: readonly BoardWidget[],
  next: readonly LayoutItem[],
  widgets: ReadonlyMap<WidgetId, Pick<WidgetRecord, "manifest">>,
): LayoutSnapshot {
  const sources = new Map(placements.map((widget) => [widget.id, widget]));
  return next.map(({ id, layout }, position) => {
    const widget = sources.get(id)!;
    let size = widget.size;
    if (placementWidth(widget) !== layout.width) {
      const manifest = widgets.get(widget.widgetId)?.manifest;
      const preferred = layout.width <= 4 ? "s" : layout.width <= 8 ? "l" : "xl";
      size = manifest && !manifest.sizes.includes(preferred) ? manifest.defaultSize : preferred;
    }
    return { boardWidgetId: id, size, layout, position };
  });
}

export function layoutUpdate(
  boardId: BoardId,
  expected: LayoutSnapshot,
  next: LayoutSnapshot,
): BoardLayoutUpdate {
  return {
    boardId,
    expected,
    placements: next.map(({ boardWidgetId, size, layout }) => ({ boardWidgetId, size, layout })),
  };
}
