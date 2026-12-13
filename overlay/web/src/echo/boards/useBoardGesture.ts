import {
  BOARD_LAYOUT_COLUMNS,
  insertBoardRow,
  type BoardWidgetId,
  type BoardWidgetLayout,
} from "@echo/contracts";
import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  boardColumnTarget,
  boardPointerColumn,
  boardResizeCursor,
  boardResizeTarget,
  boardRowTarget,
  isBoardDropPoint,
  sameBoardSlots,
  type BoardDropSlot,
  type BoardResizeCursor,
} from "./boardDrop";
import { editBoardLayout, reorderStackedLayout, type LayoutItem } from "./boardLayout";

export { HEIGHT_STEP, resizeHeight } from "./boardDrop";

type Gesture = {
  id: BoardWidgetId;
  dropRow: number;
  lineOffset: number | null;
  slot: BoardDropSlot | null;
  preview: readonly LayoutItem[];
  overlay: { x: number; y: number; outside: boolean } | null;
  canDrop: boolean;
  cursor: "grabbing" | "not-allowed" | BoardResizeCursor;
  initialHeight: number;
};

type Options = {
  editing: boolean;
  items: readonly LayoutItem[];
  singleColumn: boolean;
  onSelect: (id: BoardWidgetId) => void;
  onCommit: (next: readonly LayoutItem[], id: BoardWidgetId) => void;
};

/** Capture card edges relative to the grid so edge scrolling keeps the same targets. */
function measureCards(grid: HTMLElement, bounds: DOMRect) {
  return new Map(
    Array.from(grid.querySelectorAll<HTMLElement>("article[data-board-tile]"), (node) => {
      const { left, top, width, height } = node.getBoundingClientRect();
      return [
        node.dataset.boardTile!,
        { left: left - bounds.left, top: top - bounds.top, width, height },
      ] as const;
    }),
  );
}

export function useBoardGesture({ editing, items, singleColumn, onSelect, onCommit }: Options) {
  const [gesture, setGesture] = useState<Gesture | null>(null);
  const session = useRef<{
    cancel: () => void;
    origin: readonly LayoutItem[];
    singleColumn: boolean;
  } | null>(null);
  useLayoutEffect(() => () => session.current?.cancel(), []);
  useLayoutEffect(() => {
    if (
      session.current &&
      (!editing ||
        session.current.singleColumn !== singleColumn ||
        !sameBoardSlots(session.current.origin, items))
    ) {
      session.current.cancel();
    }
  });

  function begin(
    event: ReactPointerEvent<HTMLElement>,
    id: BoardWidgetId,
    layout: BoardWidgetLayout,
  ) {
    if (!editing || !event.isPrimary || event.button !== 0 || session.current) return;
    const target = event.target as HTMLElement;
    if (target.closest("button")) return;
    const handle = target.closest<HTMLElement>("[data-board-resize]");
    const resizing = boardResizeCursor(handle?.dataset.boardResize, singleColumn);
    // Let a body tap focus the article normally after touchend. A swipe that
    // the browser takes over for scrolling must not focus or select a tile.
    if (event.pointerType === "touch" && !resizing && !target.closest("[data-board-drag]")) return;
    const tile = event.currentTarget;
    const grid = tile.closest<HTMLElement>("[data-board-grid]")!;
    onSelect(id);
    tile.focus({ preventScroll: true });
    event.preventDefault();
    const viewport = grid.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
    const toolbar = grid.parentElement?.querySelector("[data-board-layout-toolbar]");
    const box = tile.getBoundingClientRect();
    const bounds = grid.getBoundingClientRect();
    const style = getComputedStyle(grid);
    const columnGap = parseFloat(style.columnGap) || 0;
    const step = (bounds.width + columnGap) / BOARD_LAYOUT_COLUMNS;
    const gap = parseFloat(style.rowGap) || 0;
    const rowAt = boardRowTarget(
      style.gridTemplateRows.split(" ").map((track) => parseFloat(track)),
      gap,
      singleColumn ? items.findIndex((item) => item.id === id) : null,
    );
    const slotAt =
      !singleColumn && !resizing
        ? boardColumnTarget(items, id, measureCards(grid, bounds), {
            width: bounds.width,
            columnGap,
            rowGap: gap,
          })
        : null;
    const startX = event.clientX;
    const startY = event.clientY;
    const startScroll = viewport?.scrollTop ?? 0;
    const pointerId = event.pointerId;
    // The card itself can move in the DOM during a resize. The grid stays mounted.
    grid.setPointerCapture(pointerId);
    let x = startX;
    let y = startY;
    let preview = items;
    let frame = 0;
    let active = false;
    const controller = new AbortController();
    const { signal } = controller;

    function finish(accept: boolean) {
      controller.abort();
      cancelAnimationFrame(frame);
      if (grid.hasPointerCapture(pointerId)) grid.releasePointerCapture(pointerId);
      session.current = null;
      setGesture(null);
      if (accept && active && !sameBoardSlots(preview, items)) onCommit(preview, id);
    }

    function update() {
      const current = grid.getBoundingClientRect();
      if (Math.abs(current.width - bounds.width) > 1) return finish(false);
      const { row, lineOffset } = rowAt(y - current.top);
      const visible = viewport?.getBoundingClientRect();
      const top = toolbar?.getBoundingClientRect().bottom ?? visible?.top ?? 0;
      const bottom = visible?.bottom ?? window.innerHeight;
      const outside = !resizing && !isBoardDropPoint(x, y, current, top, bottom, gap);
      const drop =
        !outside && lineOffset === null
          ? (slotAt?.(row, x - current.left, y - current.top) ?? null)
          : null;
      if (outside) {
        preview = items;
      } else if (resizing) {
        const columns = Math.round((x - startX) / step);
        const dy = y - startY + (viewport?.scrollTop ?? 0) - startScroll;
        preview = editBoardLayout(
          items,
          id,
          boardResizeTarget(layout, resizing, columns, box.height, dy),
        );
      } else if (singleColumn) {
        preview = reorderStackedLayout(items, id, row);
      } else if (lineOffset !== null) {
        preview = insertBoardRow(items, id, row);
      } else if (drop) {
        preview = drop.preview;
      } else {
        const pointerColumn = boardPointerColumn(x - current.left, current.width, columnGap);
        preview = editBoardLayout(
          items,
          id,
          { ...layout, column: Math.round(pointerColumn - layout.width / 2), row },
          pointerColumn,
        );
      }
      setGesture({
        id,
        dropRow: row,
        lineOffset,
        slot: drop?.slot ?? null,
        preview,
        canDrop: !sameBoardSlots(preview, items),
        cursor: outside ? "not-allowed" : (resizing ?? "grabbing"),
        initialHeight: box.height,
        overlay: resizing ? null : { x, y, outside },
      });
      if (!outside && !resizing) return { top, bottom };
    }

    function renderFrame() {
      frame = 0;
      const visible = update();
      // Growing the board also grows its scroll range. Auto-scrolling during a
      // resize would keep feeding the scroll delta back into the new height.
      if (!visible || !viewport) return;
      const distance =
        y < startY - 4
          ? Math.min(0, y - visible.top - 32)
          : y > startY + 4
            ? Math.max(0, y - visible.bottom + 44)
            : 0;
      if (!distance) return;
      const before = viewport.scrollTop;
      viewport.scrollTop += Math.sign(distance) * Math.min(18, Math.ceil(Math.abs(distance) / 4));
      if (viewport.scrollTop !== before) scheduleFrame();
    }

    function scheduleFrame() {
      if (active && !frame) frame = requestAnimationFrame(renderFrame);
    }

    session.current = { cancel: () => finish(false), origin: items, singleColumn };
    viewport?.addEventListener("scroll", scheduleFrame, { signal });
    window.addEventListener(
      "pointermove",
      (e) => {
        if (e.pointerId !== pointerId) return;
        x = e.clientX;
        y = e.clientY;
        if (!active && Math.hypot(x - startX, y - startY) < 4) return;
        active = true;
        scheduleFrame();
      },
      { signal },
    );
    window.addEventListener(
      "pointerup",
      (e) => {
        if (e.pointerId !== pointerId) return;
        if (active) {
          x = e.clientX;
          y = e.clientY;
          update();
        }
        if (!signal.aborted) finish(true);
      },
      { signal },
    );
    const cancelPointer = (e: PointerEvent) => {
      if (e.pointerId === pointerId) finish(false);
    };
    window.addEventListener("pointercancel", cancelPointer, { signal });
    grid.addEventListener(
      "lostpointercapture",
      (e) => {
        if (e.target === grid) cancelPointer(e);
      },
      { signal },
    );
    window.addEventListener("blur", () => finish(false), { signal });
    window.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopImmediatePropagation();
        finish(false);
      },
      { signal, capture: true },
    );
  }
  return { gesture, begin };
}
