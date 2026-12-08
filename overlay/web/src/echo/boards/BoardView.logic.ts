import type {
  Board,
  BoardSlug,
  BoardWidget,
  BoardWidgetId,
  WidgetSize,
  WidgetSlug,
} from "@echo/contracts";

export const WIDGET_SIZE_ORDER: ReadonlyArray<WidgetSize> = ["s", "l", "xl"];

export const WIDGET_SIZE_SHORT: Record<WidgetSize, string> = {
  s: "Small",
  l: "Wide",
  xl: "Full",
};

export const WIDGET_SIZE_LABELS: Record<WidgetSize, string> = {
  s: "Small",
  l: "Wide",
  xl: "Full width",
};

/**
 * Container-query responsive 12-column dense bento grid spans (`@container/board`).
 * Keeps `grid-cols-12` at all viewport widths:
 * - mobile (< 600px): all tiles span 12/12
 * - standard desktop with sidebars open (600–1039px container, e.g. 1280–1440px viewport): Small & Wide span 6/12 (2-up balanced pairs, zero 8+4 voids)
 * - ultra-wide (>= 1040px container): Small = 3/12 (4-up), Wide = 6/12 (2-up), Full = 12/12
 */
export function widgetSizeColSpanClass(size: WidgetSize): string {
  switch (size) {
    case "s":
      return "col-span-12 @min-[600px]/board:col-span-6 @min-[1040px]/board:col-span-3";
    case "l":
      return "col-span-12 @min-[600px]/board:col-span-6";
    case "xl":
      return "col-span-12";
  }
}

export function nextWidgetSize(current: WidgetSize): WidgetSize {
  if (current === "s") return "l";
  if (current === "l") return "xl";
  return "s";
}

export function isDefaultBoard(board: Board): boolean {
  return board.slug === "board";
}

export function slugifyBoardTitle(title: string): BoardSlug {
  const cleaned = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return (cleaned || "custom-board") as BoardSlug;
}

/**
 * Generates a unique board slug within a scope, always reserving `"board"` for the default board.
 */
export function dedupeBoardSlug(title: string, existingSlugs: Iterable<string>): BoardSlug {
  const taken = new Set<string>(["board"]);
  for (const slug of existingSlugs) {
    taken.add(slug.toLowerCase());
  }
  const base = slugifyBoardTitle(title);
  if (!taken.has(base)) {
    return base;
  }
  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const tail = `-${suffix}`;
    const trimmedBase = base.slice(0, Math.max(1, 48 - tail.length)).replace(/-+$/g, "") || "board";
    const candidate = `${trimmedBase}${tail}`;
    if (!taken.has(candidate)) {
      return candidate as BoardSlug;
    }
  }
  return `${base.slice(0, 38)}-${Date.now().toString(36)}` as BoardSlug;
}

export function slugifyWidgetTitle(title: string): WidgetSlug {
  const cleaned = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63);
  return (cleaned || "custom-widget") as WidgetSlug;
}

export function reorderWidgetIds(
  ids: ReadonlyArray<BoardWidgetId>,
  activeId: BoardWidgetId,
  overId: BoardWidgetId,
): ReadonlyArray<BoardWidgetId> | null {
  if (activeId === overId) return null;
  const oldIndex = ids.indexOf(activeId);
  const newIndex = ids.indexOf(overId);
  if (oldIndex === -1 || newIndex === -1) return null;
  const next = [...ids];
  const [moved] = next.splice(oldIndex, 1);
  if (!moved) return null;
  next.splice(newIndex, 0, moved);
  return next;
}

export function applyOptimisticWidgetOrder(
  widgets: ReadonlyArray<BoardWidget>,
  optimisticIds: ReadonlyArray<BoardWidgetId> | null,
): ReadonlyArray<BoardWidget> {
  if (!optimisticIds || optimisticIds.length === 0) return widgets;
  const byId = new Map<BoardWidgetId, BoardWidget>();
  for (const bw of widgets) {
    byId.set(bw.id, bw);
  }
  const ordered: Array<BoardWidget> = [];
  const seen = new Set<BoardWidgetId>();
  for (const id of optimisticIds) {
    const bw = byId.get(id);
    if (bw) {
      ordered.push(bw);
      seen.add(id);
    }
  }
  for (const bw of widgets) {
    if (!seen.has(bw.id)) {
      ordered.push(bw);
    }
  }
  return ordered;
}
