import type { Board, BoardSlug, WidgetSize } from "@echo/contracts";

export const WIDGET_SIZE_ORDER: ReadonlyArray<WidgetSize> = ["s", "l", "xl"];

export const WIDGET_SIZE_SHORT: Record<WidgetSize, string> = {
  s: "S",
  l: "L",
  xl: "XL",
};

export const WIDGET_SIZE_LABELS: Record<WidgetSize, string> = {
  s: "Small",
  l: "Wide",
  xl: "Full width",
};

/**
 * Container-query responsive 12-column dense bento grid spans (`@container/board`).
 */
export function widgetSizeColSpanClass(size: WidgetSize): string {
  switch (size) {
    case "s":
      return "col-span-12 @min-[620px]/board:col-span-6 @min-[800px]/board:col-span-4 @min-[1120px]/board:col-span-3";
    case "l":
      return "col-span-12 @min-[800px]/board:col-span-8 @min-[1120px]/board:col-span-6";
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
