import {
  DndContext,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
  type Modifier,
} from "@dnd-kit/core";
import {
  restrictToFirstScrollableAncestor,
  restrictToParentElement,
  restrictToVerticalAxis,
} from "@dnd-kit/modifiers";
import { SortableContext, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  useLayoutEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
} from "react";
import {
  animateSidebarLayoutChanges,
  cn,
  createSidebarCollisionDetection,
  createSidebarListMotion,
  createSidebarSortingStrategy,
  resolveSidebarDropTarget,
  restrictCarriedRowsToScrollContent,
  SIDEBAR_GROUP_DRAG_OFFSET,
  SIDEBAR_SORTABLE_DRAG_DISABLED,
  SIDEBAR_SORTABLE_DRAG_ENABLED,
  SidebarPointerSensor,
} from "../t3";
import type { OutlineRow } from "./outline";
import { outlineItems, outlineSlot, type OutlineMove } from "./outlineSort";

interface RowProps {
  row: OutlineRow;
  depth: number;
  last: boolean;
  activeGroup: boolean;
  carried: boolean;
  enabled: boolean;
  attributes: HTMLAttributes<HTMLLIElement>;
  children: ReactNode;
}

function SortableRow({
  row,
  depth,
  last,
  activeGroup,
  carried,
  enabled,
  attributes,
  children,
}: RowProps) {
  const { listeners, node, setNodeRef, transform, transition, isDragging } = useSortable({
    id: row.key,
    disabled: enabled ? SIDEBAR_SORTABLE_DRAG_ENABLED : SIDEBAR_SORTABLE_DRAG_DISABLED,
    animateLayoutChanges: animateSidebarLayoutChanges,
  });
  const offset = isDragging && row.group ? (transform?.y ?? 0) : null;
  // One lifted heading per list. Inherit its offset on every carried row in the same frame.
  useLayoutEffect(() => {
    const list = node.current?.parentElement;
    if (!list || offset === null) return;
    list.style.setProperty(SIDEBAR_GROUP_DRAG_OFFSET, offset + "px");
    return () => {
      list.style.removeProperty(SIDEBAR_GROUP_DRAG_OFFSET);
    };
  }, [node, offset]);

  return (
    <li
      {...attributes}
      ref={setNodeRef}
      data-echo-outline-key={row.key}
      data-echo-grouped={row.parent ? "" : undefined}
      data-echo-dragging={isDragging ? "" : undefined}
      data-echo-carried={carried ? "" : undefined}
      className={cn(
        "group/outline relative min-w-0 shrink-0 list-none",
        !row.group && !row.parent && "py-0.5",
        isDragging && "z-20",
        isDragging && row.group && "rounded-md bg-sidebar shadow-lg",
        carried && "z-20 bg-sidebar",
      )}
      style={{
        paddingInlineStart: depth ? depth * 1.25 + "rem" : undefined,
        transform: carried
          ? `translate3d(0, var(${SIDEBAR_GROUP_DRAG_OFFSET}, 0px), 0)`
          : CSS.Translate.toString(transform),
        transition: carried ? "none" : transition,
        visibility: !isDragging && !carried && transform?.scaleY === 0 ? "hidden" : undefined,
      }}
      onPointerDown={(event) => {
        // React bubbles events from portaled menus. Only the card or heading is a handle.
        const handle = (event.target as Element).closest("[data-sidebar-row]");
        if (handle && event.currentTarget.contains(handle)) listeners?.onPointerDown?.(event);
      }}
    >
      {row.parent && depth > 0 && (
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute -top-px bottom-0 w-2 text-sidebar-foreground",
            activeGroup ? "opacity-40" : "opacity-20",
          )}
          style={{ insetInlineStart: depth * 1.25 - 0.5 + "rem" }}
        >
          {!last && <span className="absolute inset-y-0 start-0 w-px bg-current" />}
          <span className="absolute start-0 top-0 h-[calc(--spacing(4.5)+1px)] w-full rounded-es border-s border-b border-current" />
        </span>
      )}
      {children}
    </li>
  );
}

interface Props {
  list: RefObject<HTMLUListElement | null>;
  rows: readonly OutlineRow[];
  activeGroups: ReadonlySet<string>;
  enabled: boolean;
  actions: boolean;
  canMove: (move: OutlineMove) => boolean;
  move: (move: OutlineMove) => void;
  attributes: (row: OutlineRow) => HTMLAttributes<HTMLLIElement>;
  children: ReactNode[];
}

const autoScroll = { threshold: { x: 0, y: 0.05 }, acceleration: 3 };

export function SortableOutline({
  list,
  rows,
  activeGroups,
  enabled,
  actions,
  canMove,
  move,
  attributes,
  children,
}: Props) {
  const sensor = useRef<SidebarPointerSensor | null>(null);
  const motion = useRef<ReturnType<typeof createSidebarListMotion> | null>(null);
  const carried = useRef<{ height: number; contentHeight: number } | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const source = active ? byKey.get(active) : undefined;
  const heading = source?.group ? source : undefined;
  const items = outlineItems(rows, heading);
  const strategy = createSidebarSortingStrategy({
    items,
    settledOrder: [],
    settledExpanded: false,
  });
  const plan = (id: string) => {
    if (!source || id === source.key || !enabled) return null;
    const slot = resolveSidebarDropTarget(items, source.key, id);
    const drop = slot && outlineSlot(byKey, source, slot, id);
    if (!drop || !canMove(drop)) return null;
    const target = byKey.get(drop.target)!;
    if (heading && (target.parent !== heading.parent || drop.side === "inside")) return null;
    return { drop, depth: target.depth + Number(drop.side === "inside") };
  };
  const collisionDetection = createSidebarCollisionDetection((id) => plan(id) !== null, { items });
  const depth = over && source ? plan(over)?.depth : undefined;
  const sensors = useSensors(
    useSensor(SidebarPointerSensor, {
      distance: 6,
      commitReleasePosition: true,
      onAttach: (instance) => {
        sensor.current = instance;
      },
      onFinish: (started) => {
        sensor.current = null;
        if (started) {
          motion.current?.release(0);
          setActive(null);
          setOver(null);
        }
      },
    }),
  );
  useLayoutEffect(() => {
    const node = list.current;
    if (!node) return;
    const controller = createSidebarListMotion(node);
    motion.current = controller;
    return () => {
      sensor.current?.cancel();
      controller.dispose();
      motion.current = null;
    };
  }, [list]);
  const layout = rows.map((row) => row.depth + ":" + row.key).join("\n");
  useLayoutEffect(() => {
    if (!enabled || (active && !source)) sensor.current?.cancel();
    if (!active) motion.current?.update(enabled && layout.length > 0);
  }, [layout, active, enabled, source]);

  const start = (event: DragStartEvent) => {
    const key = String(event.active.id);
    motion.current?.suspend();
    setActive(key);
    carried.current = null;
    const node = list.current;
    const viewport = node?.closest("[data-slot=scroll-area-viewport]");
    const index = rows.findIndex((row) => row.key === key);
    const row = rows[index];
    const first = node?.children[index];
    if (!node || !viewport || !row?.group || !first) return;
    let end = index;
    while ((rows[end + 1]?.depth ?? 0) > row.depth) end++;
    const last = node.children[end] ?? first;
    carried.current = {
      height: last.getBoundingClientRect().bottom - first.getBoundingClientRect().bottom,
      contentHeight: viewport.scrollHeight,
    };
  };
  const finish = (event: DragEndEvent) => {
    // The sensor commits the release coordinates before dnd-kit publishes its next over event.
    const id = event.collisions?.[0]?.id ?? event.over?.id;
    const result = id == null ? null : plan(String(id));
    if (result && result.drop.source === event.active.id) move(result.drop);
  };
  const restrictGroup: Modifier = (args) =>
    restrictCarriedRowsToScrollContent(args, carried.current);
  const modifiers = [
    restrictToVerticalAxis,
    restrictToParentElement,
    restrictToFirstScrollableAncestor,
    restrictGroup,
  ];
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collisionDetection}
      autoScroll={autoScroll}
      modifiers={modifiers}
      onDragStart={start}
      onDragOver={(event) => setOver(event.over ? String(event.over.id) : null)}
      onDragEnd={finish}
    >
      <SortableContext items={items.map((item) => item.key)} strategy={strategy}>
        <ul
          ref={list}
          data-echo-outline=""
          role={actions ? "list" : "presentation"}
          className={cn(
            "relative flex min-w-0 flex-col gap-px",
            active && "**:pointer-events-none",
          )}
        >
          {rows.map((row, i) => {
            const item = items[i]!;
            return (
              <SortableRow
                key={row.key}
                row={row}
                depth={row.key === active ? (depth ?? row.depth) : row.depth}
                last={rows[i + 1]?.parent !== row.parent}
                activeGroup={!!row.parent && activeGroups.has(row.parent)}
                carried={!!heading && item.kind === "thread" && item.group === heading.key}
                enabled={enabled}
                attributes={attributes(row)}
              >
                {children[i]}
              </SortableRow>
            );
          })}
        </ul>
      </SortableContext>
    </DndContext>
  );
}
