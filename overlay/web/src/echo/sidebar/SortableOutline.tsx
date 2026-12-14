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
  memo,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import {
  animateSidebarLayoutChanges,
  cn,
  createSidebarCollisionDetection,
  createSidebarListMotion,
  createSidebarSortingStrategy,
  observeResize,
  resolveSidebarDropTarget,
  restrictCarriedRowsToScrollContent,
  SIDEBAR_GROUP_DRAG_OFFSET,
  SIDEBAR_SORTABLE_DRAG_DISABLED,
  SIDEBAR_SORTABLE_DRAG_ENABLED,
  SidebarPointerSensor,
  type SidebarListItem,
} from "../t3";
import {
  clampOutlineWindow,
  computeOutlineWindow,
  dragBlockRange,
  findVisibleRowRange,
  initialOutlineWindow,
  needsImmediateHydration,
  sameWindowRange,
  shouldVirtualizeOutline,
  type ActionHeightBucket,
  type WindowRange,
} from "./actionQueueWindow";
import type { OutlineRow } from "./outline";
import { outlineItems, outlineSlot, type OutlineMove } from "./outlineSort";

type SortableListeners = ReturnType<typeof useSortable>["listeners"];

const BASE_ITEM_CLASS =
  "group/outline relative min-w-0 shrink-0 list-none data-[echo-dragging]:z-20";
const ACTION_ITEM_CLASS = `${BASE_ITEM_CLASS} py-0.5`;

export interface SortableOutlineHeightModel {
  readonly estimateHeight: (row: OutlineRow) => number;
  readonly getBucket: (row: OutlineRow) => ActionHeightBucket;
  readonly getFallbackHeight: (row: OutlineRow) => number;
  readonly signature: string;
  readonly onMeasure: (
    context: { readonly signature: string; readonly width: number; readonly fontSize: number },
    measurements: ReadonlyArray<{
      readonly key: string;
      readonly bucket: ActionHeightBucket;
      readonly height: number;
      readonly fallback: number;
    }>,
  ) => void;
}

interface WindowSyncState {
  rows: readonly OutlineRow[];
  effectiveWindow: WindowRange;
  activeBlock: WindowRange | null;
  virtualized: boolean;
  active: string | null;
  selected: string | null | undefined;
  heightModel: SortableOutlineHeightModel | undefined;
}

interface HydratedMeasurementCache {
  signature: string;
  width: number;
  keys: Set<string>;
}

function findRowSurface(li: HTMLElement): HTMLElement | null {
  const last = li.lastElementChild;
  if (last instanceof HTMLElement && last.hasAttribute("data-echo-row-surface")) {
    return last;
  }
  return li.querySelector<HTMLElement>("[data-echo-row-surface]");
}

function measureHydratedRowsFrom(
  list: RefObject<HTMLUListElement | null>,
  stateRef: RefObject<WindowSyncState>,
  lastMeasuredWidthRef: RefObject<number>,
  hydratedCacheRef: RefObject<HydratedMeasurementCache>,
) {
  const node = list.current;
  const state = stateRef.current;
  const model = state.heightModel;
  if (!node || !state.virtualized || !model) return;
  const width = Math.round(node.clientWidth);
  if (width <= 0) return;
  lastMeasuredWidthRef.current = width;
  const prevCache = hydratedCacheRef.current;
  const layoutInvalidated =
    prevCache.signature !== model.signature ||
    (prevCache.width > 0 && Math.abs(prevCache.width - width) > 1);
  const fontSize = parseFloat(getComputedStyle(node.ownerDocument.documentElement).fontSize) || 16;
  const viewport = node.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
  const viewTop =
    viewport && viewport.scrollTop > 0 && state.active === null
      ? viewport.getBoundingClientRect().top - node.getBoundingClientRect().top
      : null;
  const children = node.children;
  const end = Math.min(state.effectiveWindow.end, state.rows.length, children.length);
  const measurements: Array<{
    readonly key: string;
    readonly bucket: ActionHeightBucket;
    readonly height: number;
    readonly fallback: number;
  }> = [];
  const nextKeys = new Set<string>();
  if (state.selected) nextKeys.add(state.selected);
  let aboveDelta = 0;
  for (let index = state.effectiveWindow.start; index < end; index += 1) {
    const li = children[index];
    const row = state.rows[index];
    if (!(li instanceof HTMLElement) || !row || !li.hasAttribute("data-echo-hydrated")) continue;
    const surface = findRowSurface(li);
    const measured = surface ? Math.round(surface.offsetHeight) : 0;
    if (measured <= 0) continue;
    nextKeys.add(row.key);
    const previousEstimate = model.estimateHeight(row);
    const heightJustChanged = layoutInvalidated || !prevCache.keys.has(row.key);
    if (
      heightJustChanged &&
      viewTop !== null &&
      li.offsetTop + li.offsetHeight <= viewTop &&
      measured !== previousEstimate
    ) {
      aboveDelta += measured - previousEstimate;
    }
    measurements.push({
      key: row.key,
      bucket: model.getBucket(row),
      height: measured,
      fallback: model.getFallbackHeight(row),
    });
  }
  hydratedCacheRef.current = { signature: model.signature, width, keys: nextKeys };
  if (aboveDelta !== 0 && viewport && viewport.scrollTop > 0) {
    viewport.scrollTop = Math.max(0, viewport.scrollTop + aboveDelta);
  }
  if (measurements.length > 0) {
    model.onMeasure({ signature: model.signature, width, fontSize }, measurements);
  }
}

function syncWindowFrom(
  list: RefObject<HTMLUListElement | null>,
  stateRef: RefObject<WindowSyncState>,
  frameRef: RefObject<number | null>,
  pendingWindowRef: RefObject<WindowRange | null>,
  setWindowRange: Dispatch<SetStateAction<WindowRange>>,
  immediate: boolean,
) {
  const node = list.current;
  const state = stateRef.current;
  if (!node || !state.virtualized) return;
  const viewport = node.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
  if (!viewport) return;
  const viewportRect = viewport.getBoundingClientRect();
  if (viewportRect.height <= 0) return;
  const listRect = node.getBoundingClientRect();
  const viewTop = viewportRect.top - listRect.top;
  const viewBottom = viewportRect.bottom - listRect.top;
  const children = node.children;
  const maxIndex = Math.min(state.rows.length, children.length);
  if (maxIndex === 0) return;
  const visible = findVisibleRowRange(
    maxIndex,
    viewTop,
    viewBottom,
    (index) => {
      const child = children[index];
      return child instanceof HTMLElement ? child.offsetTop : 0;
    },
    (index) => {
      const child = children[index];
      return child instanceof HTMLElement ? child.offsetHeight : 0;
    },
  );
  const next = computeOutlineWindow({
    rows: state.rows,
    visibleStart: visible.start,
    visibleEnd: visible.end,
    previous: state.effectiveWindow,
    pinnedRange: state.activeBlock,
  });
  if (sameWindowRange(next, state.effectiveWindow)) return;
  if (immediate || needsImmediateHydration(state.effectiveWindow, visible.start, visible.end)) {
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
    pendingWindowRef.current = null;
    setWindowRange((current) => (sameWindowRange(current, next) ? current : next));
    return;
  }
  pendingWindowRef.current = next;
  if (frameRef.current === null) {
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      const queued = pendingWindowRef.current;
      pendingWindowRef.current = null;
      if (queued) {
        setWindowRange((current) => (sameWindowRange(current, queued) ? current : queued));
      }
    });
  }
}

function SortableAttachment({
  id,
  isGroup,
  carried,
  enabled,
  liRef,
  onListenersChange,
}: {
  readonly id: string;
  readonly isGroup: boolean;
  readonly carried: boolean;
  readonly enabled: boolean;
  readonly liRef: RefObject<HTMLLIElement | null>;
  readonly onListenersChange: (listeners: SortableListeners) => void;
}) {
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
    disabled: enabled ? SIDEBAR_SORTABLE_DRAG_ENABLED : SIDEBAR_SORTABLE_DRAG_DISABLED,
    animateLayoutChanges: animateSidebarLayoutChanges,
  });

  useLayoutEffect(() => {
    setNodeRef(liRef.current);
    return () => {
      setNodeRef(null);
    };
  }, [liRef, setNodeRef]);

  useLayoutEffect(() => {
    onListenersChange(listeners);
    return () => {
      onListenersChange(undefined);
    };
  }, [listeners, onListenersChange]);

  const translate = carried
    ? `translate3d(0, var(${SIDEBAR_GROUP_DRAG_OFFSET}, 0px), 0)`
    : (CSS.Translate.toString(transform) ?? "");
  const nextTransition = carried ? "none" : (transition ?? "");
  const hidden = !isDragging && !carried && transform?.scaleY === 0;
  const offset = isDragging && isGroup ? (transform?.y ?? 0) : null;

  useLayoutEffect(() => {
    const el = liRef.current;
    if (!el) return;
    if (isDragging) el.setAttribute("data-echo-dragging", "");
    else el.removeAttribute("data-echo-dragging");
    el.style.transform = translate;
    el.style.transition = nextTransition;
    el.style.visibility = hidden ? "hidden" : "";
    const list = el.parentElement;
    if (list && offset !== null) {
      list.style.setProperty(SIDEBAR_GROUP_DRAG_OFFSET, offset + "px");
    }
    return () => {
      if (list && offset !== null) {
        list.style.removeProperty(SIDEBAR_GROUP_DRAG_OFFSET);
      }
    };
  }, [liRef, isDragging, translate, nextTransition, hidden, offset]);

  useLayoutEffect(() => {
    const el = liRef.current;
    return () => {
      if (!el) return;
      el.removeAttribute("data-echo-dragging");
      el.style.removeProperty("transform");
      el.style.removeProperty("transition");
      el.style.removeProperty("visibility");
    };
  }, [liRef]);

  return null;
}

interface OutlineRowItemProps {
  readonly row: OutlineRow;
  readonly depth: number;
  readonly last: boolean;
  readonly activeGroup: boolean;
  readonly carried: boolean;
  readonly enabled: boolean;
  readonly actions: boolean;
  readonly count: number;
  readonly hydrated: boolean;
  readonly inSortable: boolean;
  readonly placeholderHeight: number;
  readonly onRowContextMenu: (event: MouseEvent<HTMLLIElement>, row: OutlineRow) => void;
  readonly onRowKeyDown: (event: KeyboardEvent<HTMLLIElement>, row: OutlineRow) => void;
  readonly renderRow: (row: OutlineRow, hydrated: boolean, placeholderHeight: number) => ReactNode;
}

const OutlineRowItem = memo(function OutlineRowItem({
  row,
  depth,
  last,
  activeGroup,
  carried,
  enabled,
  actions,
  count,
  hydrated,
  inSortable,
  placeholderHeight,
  onRowContextMenu,
  onRowKeyDown,
  renderRow,
}: OutlineRowItemProps) {
  const liRef = useRef<HTMLLIElement | null>(null);
  const listenersRef = useRef<SortableListeners>(undefined);
  const handleListenersChange = (next: SortableListeners) => {
    listenersRef.current = next;
  };
  const isActionItem = actions && !row.group;
  const className =
    !row.group && !row.parent && !carried
      ? ACTION_ITEM_CLASS
      : cn(
          BASE_ITEM_CLASS,
          !row.group && !row.parent && "py-0.5",
          row.group &&
            "data-[echo-dragging]:rounded-md data-[echo-dragging]:bg-sidebar data-[echo-dragging]:shadow-lg",
          carried && "z-20 bg-sidebar",
        );

  // React commits child layout effects before attaching the parent's ref. Keep
  // the sortable registration after the row so it always receives a mounted node,
  // including when the row is already in the visible window on its first render.
  return (
    <>
      <li
        ref={liRef}
        role={isActionItem ? "listitem" : "presentation"}
        aria-posinset={isActionItem ? row.ordinal : undefined}
        aria-setsize={isActionItem ? count : undefined}
        onContextMenu={row.group ? undefined : (event) => onRowContextMenu(event, row)}
        onKeyDown={(event) => onRowKeyDown(event, row)}
        data-echo-outline-key={row.key}
        data-echo-grouped={row.parent ? "" : undefined}
        data-echo-carried={carried ? "" : undefined}
        data-echo-hydrated={hydrated ? "" : undefined}
        className={className}
        style={depth ? { paddingInlineStart: depth * 1.25 + "rem" } : undefined}
        onPointerDown={(event) => {
          // React bubbles events from portaled menus. Only the card or heading is a handle.
          const handle = (event.target as Element).closest("[data-sidebar-row]");
          if (handle && event.currentTarget.contains(handle)) {
            listenersRef.current?.onPointerDown?.(event);
          }
        }}
      >
        {hydrated && row.parent && depth > 0 && (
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
        {renderRow(row, hydrated, placeholderHeight)}
      </li>
      {inSortable && (
        <SortableAttachment
          id={row.key}
          isGroup={!!row.group}
          carried={carried}
          enabled={enabled}
          liRef={liRef}
          onListenersChange={handleListenersChange}
        />
      )}
    </>
  );
});

// Building the sorting strategy in a dedicated component lets React Compiler preserve
// SortableContext's value when unrelated outline state changes.
function OutlineSortableContext({
  items,
  children,
}: {
  readonly items: readonly Exclude<SidebarListItem, { kind: "marker" }>[];
  readonly children: ReactNode;
}) {
  const strategy = createSidebarSortingStrategy({
    items,
    settledOrder: [],
    settledExpanded: false,
  });
  return (
    <SortableContext items={items.map((item) => item.key)} strategy={strategy}>
      {children}
    </SortableContext>
  );
}

interface Props {
  list: RefObject<HTMLUListElement | null>;
  rows: readonly OutlineRow[];
  activeGroups: ReadonlySet<string>;
  enabled: boolean;
  actions: boolean;
  count: number;
  selected?: string | null | undefined;
  pinnedKey?: string | null | undefined;
  anchorHint?: number | null | undefined;
  onRegisterScrollSync?: ((fn: (() => void) | null) => void) | undefined;
  heightModel?: SortableOutlineHeightModel | undefined;
  canMove: (move: OutlineMove) => boolean;
  move: (move: OutlineMove) => void;
  onRowContextMenu: (event: MouseEvent<HTMLLIElement>, row: OutlineRow) => void;
  onRowKeyDown: (event: KeyboardEvent<HTMLLIElement>, row: OutlineRow) => void;
  renderRow: (row: OutlineRow, hydrated: boolean, placeholderHeight: number) => ReactNode;
}

const autoScroll = { threshold: { x: 0, y: 0.05 }, acceleration: 3 };

export function SortableOutline({
  list,
  rows,
  activeGroups,
  enabled,
  actions,
  count,
  selected,
  pinnedKey,
  anchorHint,
  onRegisterScrollSync,
  heightModel,
  canMove,
  move,
  onRowContextMenu,
  onRowKeyDown,
  renderRow,
}: Props) {
  const sensor = useRef<SidebarPointerSensor | null>(null);
  const motion = useRef<ReturnType<typeof createSidebarListMotion> | null>(null);
  const carried = useRef<{ height: number; contentHeight: number } | null>(null);
  const hydrateFocusRef = useRef<string | null>(null);
  const frameRef = useRef<number | null>(null);
  const pendingWindowRef = useRef<WindowRange | null>(null);
  const lastMeasuredWidthRef = useRef(0);
  const hydratedCacheRef = useRef<HydratedMeasurementCache>({
    signature: "",
    width: 0,
    keys: new Set(),
  });
  const deferAnchorSyncRef = useRef(anchorHint != null);

  const [active, setActive] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);

  const virtualized = shouldVirtualizeOutline(actions, rows.length);
  const [windowRange, setWindowRange] = useState<WindowRange>(() =>
    initialOutlineWindow(rows.length, anchorHint ?? null),
  );
  const baseWindow = virtualized
    ? clampOutlineWindow(windowRange, rows.length, anchorHint ?? null)
    : { start: 0, end: rows.length };
  const activeBlock = virtualized ? dragBlockRange(rows, active) : null;
  const effectiveWindow =
    virtualized && activeBlock !== null
      ? {
          start: Math.min(baseWindow.start, activeBlock.start),
          end: Math.max(baseWindow.end, activeBlock.end),
        }
      : baseWindow;

  const byKey = active ? new Map(rows.map((row) => [row.key, row])) : null;
  const source = active && byKey ? byKey.get(active) : undefined;
  const heading = source?.group ? source : undefined;
  const sortableRows = virtualized ? rows.slice(effectiveWindow.start, effectiveWindow.end) : rows;
  const items = outlineItems(sortableRows, heading);

  const plan = (id: string) => {
    if (!source || !byKey || id === source.key || !enabled) return null;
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

  const windowSyncState = useRef<WindowSyncState>({
    rows,
    effectiveWindow,
    activeBlock,
    virtualized,
    active,
    selected,
    heightModel,
  });

  useLayoutEffect(() => {
    windowSyncState.current = {
      rows,
      effectiveWindow,
      activeBlock,
      virtualized,
      active,
      selected,
      heightModel,
    };
  });

  useLayoutEffect(() => {
    if (!onRegisterScrollSync) return;
    onRegisterScrollSync(() => {
      deferAnchorSyncRef.current = false;
      syncWindowFrom(list, windowSyncState, frameRef, pendingWindowRef, setWindowRange, true);
    });
    return () => {
      onRegisterScrollSync(null);
    };
  }, [list, onRegisterScrollSync]);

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

  const measuredWindow = useRef<{
    readonly list: RefObject<HTMLUListElement | null>;
    readonly range: WindowRange;
    readonly layout: string;
    readonly signature: string;
  } | null>(null);
  const layout = rows.map((row) => row.depth + ":" + row.key).join("\n");
  useLayoutEffect(() => {
    if (!enabled || (active && !source)) sensor.current?.cancel();
    if (!active) motion.current?.update(enabled && layout.length > 0);
  }, [layout, active, enabled, source]);

  useLayoutEffect(() => {
    if (!virtualized) return;
    const node = list.current;
    const viewport = node?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
    if (!node || !viewport) return;
    let disposed = false;
    const onScroll = () => {
      deferAnchorSyncRef.current = false;
      syncWindowFrom(list, windowSyncState, frameRef, pendingWindowRef, setWindowRange, false);
    };
    const stopResize = observeResize([viewport, node], () => {
      const nextWidth = Math.round(node.clientWidth);
      if (nextWidth > 0 && Math.abs(nextWidth - lastMeasuredWidthRef.current) > 1) {
        measureHydratedRowsFrom(list, windowSyncState, lastMeasuredWidthRef, hydratedCacheRef);
      }
      syncWindowFrom(list, windowSyncState, frameRef, pendingWindowRef, setWindowRange, true);
    });
    viewport.addEventListener("scroll", onScroll, { passive: true });
    if (deferAnchorSyncRef.current) {
      // Wait for parent useQueueAnchor's layout effect in the same commit to restore scrollTop
      // before checking viewport bounds, while still finishing before browser paint.
      queueMicrotask(() => {
        if (disposed || !deferAnchorSyncRef.current) return;
        deferAnchorSyncRef.current = false;
        syncWindowFrom(list, windowSyncState, frameRef, pendingWindowRef, setWindowRange, true);
      });
    } else {
      syncWindowFrom(list, windowSyncState, frameRef, pendingWindowRef, setWindowRange, true);
    }
    return () => {
      disposed = true;
      stopResize();
      measuredWindow.current = null;
      viewport.removeEventListener("scroll", onScroll);
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
      pendingWindowRef.current = null;
    };
  }, [list, virtualized]);

  // Measure hydrated cards whenever the visible window, row order, or card layout changes.
  useLayoutEffect(() => {
    if (!virtualized) {
      measuredWindow.current = null;
      return;
    }
    const signature = heightModel?.signature ?? "";
    const previous = measuredWindow.current;
    if (
      previous?.list === list &&
      previous.layout === layout &&
      previous.signature === signature &&
      sameWindowRange(previous.range, effectiveWindow)
    ) {
      return;
    }
    measuredWindow.current = { list, range: effectiveWindow, layout, signature };
    measureHydratedRowsFrom(list, windowSyncState, lastMeasuredWidthRef, hydratedCacheRef);
    if (!deferAnchorSyncRef.current) {
      syncWindowFrom(list, windowSyncState, frameRef, pendingWindowRef, setWindowRange, false);
    }
  });

  // Keep keyboard focus attached when jumping directly onto an unhydrated shell (e.g. Home/End).
  useLayoutEffect(() => {
    const key = hydrateFocusRef.current;
    if (!key) return;
    const button = list.current?.querySelector<HTMLElement>(
      `li:not([inert])[data-echo-outline-key="${globalThis.CSS.escape(key)}"][data-echo-hydrated] [data-sidebar-row]`,
    );
    if (!button) return;
    hydrateFocusRef.current = null;
    if (document.activeElement !== button) {
      button.focus({ preventScroll: true });
    }
  });

  const handleFocusCapture = (event: FocusEvent<HTMLUListElement>) => {
    if (!virtualized) return;
    const target = event.target instanceof Element ? event.target : null;
    const li = target?.closest<HTMLLIElement>("li[data-echo-outline-key]");
    const key = li?.dataset.echoOutlineKey;
    if (!key) return;
    if (!li.hasAttribute("data-echo-hydrated")) {
      hydrateFocusRef.current = key;
    }
    setFocusedKey(key);
    syncWindowFrom(list, windowSyncState, frameRef, pendingWindowRef, setWindowRange, true);
  };

  const handleBlurCapture = (event: FocusEvent<HTMLUListElement>) => {
    if (!virtualized) return;
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) return;
    setFocusedKey(null);
  };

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
      <OutlineSortableContext items={items}>
        <ul
          ref={list}
          data-echo-outline=""
          role={actions ? "list" : "presentation"}
          className={cn(
            "relative flex min-w-0 flex-col gap-px",
            active && "**:pointer-events-none",
          )}
          onFocusCapture={handleFocusCapture}
          onBlurCapture={handleBlurCapture}
        >
          {rows.map((row, index) => {
            const inSortable =
              !virtualized || (index >= effectiveWindow.start && index < effectiveWindow.end);
            const hydrated =
              inSortable || row.key === selected || row.key === focusedKey || row.key === pinnedKey;
            const item = heading && inSortable ? items[index - effectiveWindow.start] : undefined;
            const placeholderHeight =
              !hydrated && heightModel ? heightModel.estimateHeight(row) : 0;
            return (
              <OutlineRowItem
                key={row.key}
                row={row}
                depth={row.key === active ? (depth ?? row.depth) : row.depth}
                last={rows[index + 1]?.parent !== row.parent}
                activeGroup={!!row.parent && activeGroups.has(row.parent)}
                carried={!!heading && item?.kind === "thread" && item.group === heading.key}
                enabled={enabled}
                actions={actions}
                count={count}
                hydrated={hydrated}
                inSortable={inSortable}
                placeholderHeight={placeholderHeight}
                onRowContextMenu={onRowContextMenu}
                onRowKeyDown={onRowKeyDown}
                renderRow={renderRow}
              />
            );
          })}
        </ul>
      </OutlineSortableContext>
    </DndContext>
  );
}
