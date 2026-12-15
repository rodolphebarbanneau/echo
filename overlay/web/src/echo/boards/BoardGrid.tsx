import {
  BOARD_LAYOUT_COLUMNS,
  BOARD_LAYOUT_MAX_ROW,
  boardColumnRows,
  boardColumnWidth,
  groupBoardColumns,
  hasSpaceAbove,
  maximumWidgetWidth,
  toggleBoardSpacing,
  type BoardId,
  type BoardWidget,
  type BoardWidgetId,
  type BoardWidgetLayout,
  type WidgetSize,
} from "@echo/contracts";
import { BanIcon, EyeOffIcon, GripVerticalIcon, Rows2Icon, Trash2Icon } from "lucide-react";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { isEditableOrModalActive } from "../echoKeys";
import { cn } from "../t3";
import { BoardMoveMenu } from "./BoardMoveMenu";
import { moveBoardWidget, type BoardMove } from "./boardMoves";
import { BoardLayoutToolbar, BoardTool } from "./BoardLayoutToolbar";
import {
  compactBoardLayout,
  editBoardLayout,
  projectBoardLayout,
  type LayoutItem,
} from "./boardLayout";
import { HEIGHT_STEP, resizeHeight, useBoardGesture } from "./useBoardGesture";
import { useBoardLayout } from "./useBoardLayout";

interface WidgetDisplay {
  title: string;
  icon: ReactNode;
  bare: boolean;
  count: number | null;
  menu: ReactNode;
  content: ReactNode;
  onHide: () => void;
  onRemove: (() => void) | null;
}

interface BoardGridProps {
  boardId: BoardId;
  placements: readonly BoardWidget[];
  editing: boolean;
  selectedId: BoardWidgetId | null;
  onSelect: (id: BoardWidgetId | null) => void;
  describe: (widget: BoardWidget) => WidgetDisplay | null;
  getDefaultSize: (widget: BoardWidget) => WidgetSize;
}

function useBoardColumns() {
  const ref = useRef<HTMLDivElement>(null);
  const [minimum, setMinimum] = useState<number>(BOARD_LAYOUT_COLUMNS);
  useLayoutEffect(() => {
    const grid = ref.current!;
    function measure() {
      const width = grid.clientWidth;
      setMinimum(width >= 1040 ? 3 : width >= 800 ? 4 : width >= 600 ? 6 : BOARD_LAYOUT_COLUMNS);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    measure();
    return () => observer.disconnect();
  }, []);
  return { ref, minimum };
}

function heading(widget: Pick<WidgetDisplay, "title" | "icon" | "count">) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      {widget.icon}
      <h2 className="truncate text-sm font-medium text-foreground">{widget.title}</h2>
      {widget.count !== null && (
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{widget.count}</span>
      )}
    </div>
  );
}

export function WidgetHeader(widget: Pick<WidgetDisplay, "title" | "icon" | "count" | "menu">) {
  return (
    <header className="mb-1.5 flex h-7 shrink-0 items-center justify-between gap-2">
      {heading(widget)}
      {widget.menu}
    </header>
  );
}

function previewBody(widget: WidgetDisplay) {
  // At tablet sizes a quarter of the editing canvas may be narrower than the
  // smallest readable widget. Keep its title and controls instead of clipping it.
  return (
    <>
      <div className="flex items-start gap-2 text-sm font-medium @min-[200px]/tile:hidden">
        {widget.icon}
        <span className="min-w-0 wrap-anywhere">{widget.title}</span>
      </div>
      <div className="hidden @min-[200px]/tile:block">{widget.content}</div>
    </>
  );
}

function gridSlot(layout: BoardWidgetLayout) {
  return {
    gridColumn: layout.column + 1 + " / span " + layout.width,
    gridRow: layout.row + 1 + " / span 1",
  };
}

export function BoardGrid({
  boardId,
  placements,
  editing,
  selectedId,
  onSelect,
  describe,
  getDefaultSize,
}: BoardGridProps) {
  const instructions = useId();
  const { ref, minimum } = useBoardColumns();
  const singleColumn = minimum === BOARD_LAYOUT_COLUMNS;
  const editor = useBoardLayout(boardId, placements, getDefaultSize);
  const { items, commit } = editor;
  const tileNodes = useRef(new Map<BoardWidgetId, HTMLElement>());
  const moveTrigger = useRef<HTMLButtonElement>(null);
  // DOM moves can drop keyboard focus. A toolbar command that disables its own
  // button can do the same, leaving the next undo shortcut outside the editor.
  function reveal(id: BoardWidgetId | null) {
    if (!id) return;
    requestAnimationFrame(() => {
      const tile = tileNodes.current.get(id);
      if (!tile || tile.tabIndex < 0) return;
      const focused = document.activeElement;
      if (
        focused === document.body ||
        focused?.matches("[data-board-layout-toolbar] button:disabled")
      ) {
        tile.focus({ preventScroll: true });
      }
      tile.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  }
  // Always edit the real 12 columns. Reading mode may expand a narrow card or
  // wrap a row, but those derived coordinates cannot be used for dragging.
  const displayed = editing && !singleColumn ? items : projectBoardLayout(items, minimum);
  const { gesture, begin } = useBoardGesture({
    editing,
    items,
    singleColumn,
    onSelect,
    onCommit: (next, id) => {
      commit(next);
      reveal(id);
    },
  });
  const preview =
    gesture && singleColumn ? projectBoardLayout(gesture.preview, minimum) : gesture?.preview;
  const target = preview?.find((item) => item.id === gesture?.id)?.layout;
  // Moving the actual rows while dragging would change the hit targets under
  // the pointer whenever widgets have different heights. Only resize live.
  const tiles = gesture?.overlay ? displayed : (preview ?? displayed);
  const columns = groupBoardColumns(tiles);
  const selectedColumn = (gesture?.overlay && preview ? groupBoardColumns(preview) : columns).find(
    (group) => group.some((item) => item.id === selectedId),
  );
  const canonical = new Map(items.map((item) => [item.id, item.layout]));
  const widgets = new Map(editor.placements.map((bw) => [bw.id, describe(bw)]));
  const selected = selectedId && widgets.get(selectedId);
  const selection =
    selected && gesture
      ? gesture.preview.find((item) => item.id === selectedId)?.layout
      : selectedId && canonical.get(selectedId);
  const compact = editing ? compactBoardLayout(items) : items;
  const spaced = !!selection && hasSpaceAbove(items, selection.row);

  function update(id: BoardWidgetId, layout: BoardWidgetLayout) {
    commit(editBoardLayout(items, id, layout));
  }

  function resize(id: BoardWidgetId, dx: number, dy: number) {
    const layout = canonical.get(id);
    if (!layout) return;
    const pixels = tileNodes.current.get(id)?.offsetHeight ?? 0;
    update(id, {
      ...layout,
      width: layout.width + dx,
      height: resizeHeight(layout.height, pixels, dy),
    });
  }

  function move(id: BoardWidgetId, command: BoardMove) {
    commit(moveBoardWidget(items, id, command, singleColumn));
    reveal(id);
  }

  function keyDown(event: KeyboardEvent<HTMLElement>, id: BoardWidgetId) {
    if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey || gesture) return;
    if (event.key === "Enter" && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      moveTrigger.current?.click();
      return;
    }
    const dx = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    const dy = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if ((!dx && !dy) || (event.altKey && (!dy || singleColumn || event.shiftKey))) return;
    event.preventDefault();
    event.stopPropagation();
    if (singleColumn && dx) return;
    if (event.shiftKey) {
      resize(id, dx, dy);
      reveal(id);
    } else if (event.altKey) {
      move(id, dy < 0 ? "stack-up" : "stack-down");
    } else if (dx) {
      move(id, dx < 0 ? "left" : "right");
    } else {
      move(id, dy < 0 ? "up" : "down");
    }
  }

  function changeHistory(action: () => void) {
    action();
    reveal(selectedId);
  }

  function historyShortcut(event: KeyboardEvent<HTMLDivElement>) {
    if (
      !editing ||
      gesture ||
      !(event.metaKey || event.ctrlKey) ||
      isEditableOrModalActive(event.target)
    )
      return;
    const key = event.key.toLowerCase();
    if (key !== "z" && key !== "y") return;
    event.preventDefault();
    event.stopPropagation();
    changeHistory(event.shiftKey || key === "y" ? editor.redo : editor.undo);
  }

  function renderTile({ id, layout }: LayoutItem, localSlot?: BoardWidgetLayout) {
    const widget = widgets.get(id);
    if (!widget) return null;
    const original = canonical.get(id)!;
    const active = editing && selectedId === id;
    const placeholder = !!gesture?.overlay && gesture.id === id;
    const revealControls =
      !active &&
      "opacity-0 transition-opacity group-hover/widget:opacity-100 group-focus-within/widget:opacity-100 pointer-coarse:opacity-100";
    // Changing the width can rewrap the content. Hold the handle at the
    // original height until the user lets go or explicitly sets a height.
    const resizeHeightHint =
      gesture?.id === id && !gesture.overlay ? gesture.initialHeight : undefined;
    return (
      <article
        key={id}
        ref={(node) => {
          if (node) tileNodes.current.set(id, node);
          else tileNodes.current.delete(id);
        }}
        data-board-tile={id}
        data-stack={layout.stack ?? 0}
        data-beside={layout.beside || undefined}
        data-row={layout.row}
        data-column={layout.column}
        data-width={layout.width}
        data-height={layout.height}
        aria-label={widget.title}
        aria-describedby={editing ? instructions : undefined}
        tabIndex={editing ? 0 : undefined}
        onPointerDown={(event) => begin(event, id, original)}
        onFocus={() => {
          if (editing) onSelect(id);
        }}
        onKeyDown={(event) => {
          if (editing) keyDown(event, id);
        }}
        className={cn(
          "group/widget relative flex min-w-0 flex-col",
          editing &&
            "@container/card min-h-24 scroll-mt-28 cursor-grab select-none rounded-xl border border-border bg-background px-3.5 pb-4 outline-none transition-colors hover:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing",
          active && "border-primary/80 ring-1 ring-primary/50 hover:border-primary",
          placeholder && "border-dashed border-foreground/30 opacity-35 ring-0",
        )}
        style={{
          ...gridSlot(localSlot ?? layout),
          // In the phone reading view fixed heights are caps, so short content
          // doesn't leave a large blank panel in the single-column feed.
          [singleColumn && !editing ? "maxHeight" : "height"]: layout.height
            ? layout.height * HEIGHT_STEP
            : resizeHeightHint,
        }}
      >
        {editing ? (
          <header
            role="group"
            aria-label={"Arrange " + widget.title}
            className="mb-1.5 flex h-10 shrink-0 items-center gap-1"
          >
            <div
              data-board-drag=""
              className="-ml-2 flex h-9 min-w-0 flex-1 touch-none items-center gap-1.5 pl-1"
              title="Drag to move · Enter for more moves · Shift + arrows to resize"
            >
              <GripVerticalIcon className="size-4 shrink-0 text-muted-foreground" />
              <div className="hidden min-w-0 @min-[200px]/card:block">{heading(widget)}</div>
            </div>
            <div
              className={cn("flex shrink-0 items-center @min-[150px]/card:gap-1", revealControls)}
            >
              {localSlot && (
                <BoardTool
                  label={"Move " + widget.title + " to its own row"}
                  onClick={() => move(id, "row-below")}
                >
                  <Rows2Icon className="size-3.5" />
                </BoardTool>
              )}
              <BoardTool
                label={"Hide " + widget.title + " from board"}
                onClick={widget.onHide}
                disabled={editor.saving}
              >
                <EyeOffIcon className="size-3.5" />
              </BoardTool>
              {widget.onRemove && (
                <BoardTool
                  label={"Remove " + widget.title + " from board"}
                  onClick={widget.onRemove}
                  disabled={editor.saving}
                >
                  <Trash2Icon className="size-3.5" />
                </BoardTool>
              )}
            </div>
          </header>
        ) : (
          !widget.bare && <WidgetHeader {...widget} />
        )}
        <div
          inert={editing}
          className={cn(
            "@container/tile min-w-0 flex-1",
            (layout.height || resizeHeightHint) && "min-h-0 overflow-auto",
            singleColumn && !editing && "flex-auto",
            editing && "pointer-events-none overflow-clip select-none",
          )}
        >
          {editing ? previewBody(widget) : widget.content}
        </div>
        {editing && !singleColumn && (
          <span
            data-board-resize="width"
            title="Drag to change width"
            className="absolute inset-y-3 -right-1.5 w-3 touch-none cursor-ew-resize"
          />
        )}
        {editing && (
          <>
            <span
              data-board-resize="height"
              title="Drag to change height"
              className="absolute inset-x-3 -bottom-1.5 h-3 touch-none cursor-ns-resize"
            />
            <span
              data-board-resize="right"
              title={singleColumn ? "Drag to change height" : "Drag to resize"}
              className={cn(
                "absolute -right-1 -bottom-1 size-6 touch-none",
                singleColumn ? "cursor-ns-resize" : "cursor-nwse-resize",
              )}
            />
          </>
        )}
      </article>
    );
  }

  const pointer = gesture?.overlay;
  const overlay = gesture && pointer && widgets.get(gesture.id);
  function dropAction() {
    if (!gesture?.canDrop || singleColumn) return null;
    if (gesture.slot?.side === "before") return "Stack above";
    if (gesture.slot?.side === "after") return "Stack below";
    if (gesture.slot?.side === "left" || gesture.slot?.side === "right") return "Place beside";
    if (gesture.slot?.side === "swap") return "Swap";
    const row = gesture.dropRow;
    if (gesture.lineOffset !== null || !items.some((item) => item.layout.row === row))
      return "New row";
    const source = canonical.get(gesture.id)!;
    const occupied = columns.reduce(
      (width, group) => (group[0]!.layout.row === row ? width + boardColumnWidth(group) : width),
      0,
    );
    return source.row !== row && occupied + source.width > BOARD_LAYOUT_COLUMNS ? "Swap" : null;
  }
  const action = overlay && dropAction();
  return (
    <div onKeyDown={historyShortcut}>
      {editing && (
        <>
          <BoardLayoutToolbar
            singleColumn={singleColumn}
            measureRows={() => {
              const tile = selectedId && tileNodes.current.get(selectedId);
              return tile ? Math.round(tile.offsetHeight / HEIGHT_STEP) : 0;
            }}
            selection={
              selected && selection && selectedId
                ? {
                    moveMenu: (
                      <BoardMoveMenu
                        triggerRef={moveTrigger}
                        selectedTile={() => tileNodes.current.get(selectedId)}
                        items={items}
                        id={selectedId}
                        singleColumn={singleColumn}
                        titleFor={(id) => widgets.get(id)?.title}
                        onMove={(command) => move(selectedId, command)}
                      />
                    ),
                    layout: selection,
                    maxWidth: maximumWidgetWidth(selection),
                  }
                : null
            }
            saving={editor.saving}
            canUndo={editor.canUndo}
            canRedo={editor.canRedo}
            canCompact={
              !singleColumn &&
              compact.some(
                ({ layout }, i) =>
                  layout.row !== items[i]!.layout.row || layout.column !== items[i]!.layout.column,
              )
            }
            canReset={editor.placements.some(
              (widget) => widget.layout || widget.size !== getDefaultSize(widget),
            )}
            spaced={spaced}
            canSpace={
              !!selection &&
              selection.row > 0 &&
              (spaced || items.at(-1)!.layout.row < BOARD_LAYOUT_MAX_ROW)
            }
            onUndo={() => changeHistory(editor.undo)}
            onRedo={() => changeHistory(editor.redo)}
            onReset={() => changeHistory(editor.reset)}
            onCompact={() => changeHistory(() => commit(compact))}
            onToggleSpace={() => {
              if (selection) {
                commit(toggleBoardSpacing(items, selection.row));
                reveal(selectedId);
              }
            }}
            onResize={(size) => {
              if (!selectedId || !selection) return;
              update(selectedId, { ...selection, ...size });
              reveal(selectedId);
            }}
          />
          <span className="sr-only" id={instructions}>
            {singleColumn
              ? "Use up and down arrows to reorder. Hold Shift to change height."
              : "Use arrows to move, Shift and arrows to resize, or Alt and up or down to stack or separate cards."}{" "}
            Enter opens move options. Escape cancels a drag.
          </span>
          <span className="sr-only" role="status" aria-atomic="true">
            {selected &&
              selection &&
              [
                selected.title,
                ...(singleColumn
                  ? [
                      "position " +
                        ((target?.row ?? displayed.findIndex((item) => item.id === selectedId)) +
                          1),
                    ]
                  : [
                      "row " + (selection.row + 1),
                      "column " + (selection.column + 1),
                      ...(selectedColumn && selectedColumn.length > 1
                        ? [
                            "stack position " +
                              ((selection.stack ?? 0) + 1) +
                              " of " +
                              selectedColumn.length,
                          ]
                        : []),
                      selection.width + " columns wide",
                    ]),
                selection.height ? selection.height + " rows high" : "automatic height",
              ].join(", ")}
          </span>
        </>
      )}
      <div
        ref={ref}
        data-board-grid=""
        className={cn(
          "relative grid grid-cols-12 items-start",
          editing
            ? "gap-y-5 [overflow-anchor:none] @min-[600px]/board:gap-x-5"
            : "gap-y-10 max-sm:gap-y-8 @min-[600px]/board:gap-x-9",
        )}
        style={{ cursor: gesture?.cursor }}
        onPointerDown={(event) => {
          if (editing && event.target === event.currentTarget) onSelect(null);
        }}
      >
        {columns.map((group) => {
          const first = group[0]!;
          if (group.length === 1) return renderTile(first);
          return (
            <div
              key={first.id}
              data-board-stack=""
              className="grid min-w-0 grid-cols-subgrid items-start [gap:inherit]"
              style={gridSlot({ ...first.layout, width: boardColumnWidth(group) })}
            >
              {boardColumnRows(group).flatMap((line, row) =>
                line.map((item) =>
                  renderTile(item, {
                    ...item.layout,
                    row,
                    column: item.layout.column - first.layout.column,
                  }),
                ),
              )}
            </div>
          );
        })}
        {gesture?.overlay &&
          !singleColumn &&
          (tiles.at(-1)?.layout.row ?? -1) < BOARD_LAYOUT_MAX_ROW && (
            <div
              className="pointer-events-none relative col-span-full flex h-20 items-center justify-center rounded-xl border border-dashed border-border text-xs text-muted-foreground"
              style={{ gridRow: (tiles.at(-1)?.layout.row ?? -1) + 2 }}
            >
              Drag here to start a new row
            </div>
          )}
        {gesture?.overlay &&
          gesture.canDrop &&
          target &&
          (gesture.slot && (gesture.slot.side === "before" || gesture.slot.side === "after") ? (
            <div
              data-board-stack-target=""
              data-board-drop-target=""
              aria-hidden
              className="pointer-events-none absolute flex -translate-y-1/2 items-center rounded-full bg-primary"
              style={gesture.slot.rect}
            >
              <span className="size-2 rounded-full bg-primary" />
            </div>
          ) : gesture.lineOffset !== null ? (
            <div
              data-board-drop-target=""
              aria-hidden
              className="pointer-events-none absolute inset-x-0 col-span-full h-0.5 -translate-y-1/2 rounded-full bg-primary"
              style={{ gridRow: gesture.dropRow + 1, top: gesture.lineOffset }}
            />
          ) : (
            <div
              data-board-drop-target=""
              data-board-beside-target={
                gesture.slot?.side === "left" || gesture.slot?.side === "right" ? "" : undefined
              }
              aria-hidden
              className="pointer-events-none absolute inset-0 rounded-xl bg-primary/5 ring-2 ring-primary ring-offset-2 ring-offset-background"
              style={
                gesture.slot?.rect ??
                gridSlot(singleColumn ? target : { ...target, row: gesture.dropRow })
              }
            />
          ))}
      </div>
      {overlay &&
        pointer &&
        createPortal(
          <div
            data-drag-overlay-widget=""
            inert
            className={cn(
              "pointer-events-none fixed z-50 flex h-10 max-w-[min(16rem,80vw)] items-center gap-2 rounded-lg border bg-popover px-3 text-sm font-medium text-popover-foreground shadow-lg",
              pointer.outside ? "border-destructive/60" : "border-primary/60",
            )}
            style={{
              left: `clamp(0.75rem, ${pointer.x + 16}px, 100vw - min(16rem,80vw) - 0.75rem)`,
              top: pointer.y < 76 ? pointer.y + 26 : pointer.y - 66,
            }}
          >
            {pointer.outside ? (
              <>
                <BanIcon className="size-4 text-destructive-foreground" />
                Release to cancel
              </>
            ) : (
              <>
                {overlay.icon}
                <span className="truncate">{overlay.title}</span>
                {action && (
                  <span className="shrink-0 rounded-full bg-primary px-2 py-0.5 text-xs font-medium text-primary-foreground">
                    {action}
                  </span>
                )}
              </>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
