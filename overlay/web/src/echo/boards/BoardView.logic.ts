import { BUILTIN_WIDGET_DEFS } from "@echo/contracts";
import type {
  Board,
  BoardSlug,
  BoardWidget,
  WidgetId,
  WidgetRecord,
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

/**
 * Filters a board's placements down to visible, ready widgets: hides explicitly hidden tiles
 * and excludes custom widgets whose initial build is still in progress (`status === "building"`).
 */
export function filterVisibleBoardWidgets(
  boardWidgets: ReadonlyArray<BoardWidget>,
  widgetsById: ReadonlyMap<WidgetId, Pick<WidgetRecord, "status">>,
): ReadonlyArray<BoardWidget> {
  return boardWidgets.filter((bw) => {
    if (bw.hidden) return false;
    const widget = widgetsById.get(bw.widgetId);
    return widget !== undefined && widget.status !== "building";
  });
}

/** The board gallery and widget details each show one entry per board/widget pair.
 * Prefer the first visible copy in board order, even after the change feed reorders entries. */
export function indexBoardPlacements<K extends "boardId" | "widgetId">(
  placements: readonly BoardWidget[],
  by: K,
) {
  const index = new Map<BoardWidget[K], BoardWidget>();
  for (const placement of placements) {
    const current = index.get(placement[by]);
    if (
      !current ||
      (current.hidden && !placement.hidden) ||
      (current.hidden === placement.hidden &&
        (placement.position < current.position ||
          (placement.position === current.position && placement.id < current.id)))
    ) {
      index.set(placement[by], placement);
    }
  }
  return index;
}

const rootDefaults = BUILTIN_WIDGET_DEFS.filter((def) => def.rootDefault);

/** Only collapse empty status panels while the visible board follows the seed layout. */
export function selectOnboardingPlacements<T extends Pick<WidgetRecord, "kind" | "slug">>(
  visible: readonly BoardWidget[],
  widgets: ReadonlyMap<WidgetId, T>,
) {
  let brief: { placement: BoardWidget; widget: T } | undefined;
  let usage: { placement: BoardWidget; widget: T } | undefined;
  let previous = -1;
  for (const placement of visible) {
    const widget = widgets.get(placement.widgetId);
    if (placement.layout || widget?.kind !== "builtin") return null;
    const index = rootDefaults.findIndex((def) => def.slug === widget.slug);
    if (index <= previous || rootDefaults[index]?.defaultSize !== placement.size) return null;
    previous = index;
    if (widget.slug === "brief") brief = { placement, widget };
    if (widget.slug === "usage_and_limits") usage = { placement, widget };
  }
  return brief || usage ? { brief, usage } : null;
}
