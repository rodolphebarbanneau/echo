import type { Board, BoardId, BoardSlug, BoardWidget, BoardWidgetId, WidgetId } from "@echo/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  WIDGET_SIZE_LABELS,
  WIDGET_SIZE_ORDER,
  WIDGET_SIZE_SHORT,
  applyOptimisticWidgetOrder,
  dedupeBoardSlug,
  isDefaultBoard,
  nextWidgetSize,
  reorderWidgetIds,
  slugifyBoardTitle,
  slugifyWidgetTitle,
  widgetSizeColSpanClass,
} from "./BoardView.logic";

function makeBoard(slug: string): Board {
  return {
    id: "brd_1" as BoardId,
    echoProjectId: null,
    slug: slug as BoardSlug,
    title: "Board",
    position: 0,
  };
}

function makeBoardWidget(id: string, position: number): BoardWidget {
  return {
    id: id as BoardWidgetId,
    boardId: "brd_1" as BoardId,
    widgetId: `wdg_${id}` as WidgetId,
    size: "l",
    position,
    hidden: false,
    config: {},
  };
}

describe("BoardView.logic", () => {
  describe("widgetSizeColSpanClass", () => {
    it("uses col-span-12 at mobile widths for every size so 12-col grids never overflow", () => {
      for (const size of WIDGET_SIZE_ORDER) {
        const cls = widgetSizeColSpanClass(size);
        expect(cls.split(/\s+/)).toContain("col-span-12");
      }
    });

    it("pairs Wide and Small tiles cleanly across 600-1039px containers without 8+4 voids", () => {
      const small = widgetSizeColSpanClass("s");
      const wide = widgetSizeColSpanClass("l");
      const full = widgetSizeColSpanClass("xl");

      expect(small).toBe("col-span-12 @min-[600px]/board:col-span-6 @min-[1040px]/board:col-span-3");
      expect(small).not.toContain("col-span-4");

      expect(wide).toBe("col-span-12 @min-[600px]/board:col-span-6");
      expect(wide).not.toContain("col-span-8");

      expect(full).toBe("col-span-12");
    });
  });

  describe("human size labels and cycling", () => {
    it("uses human labels Small, Wide, Full", () => {
      expect(WIDGET_SIZE_SHORT).toEqual({ s: "Small", l: "Wide", xl: "Full" });
      expect(WIDGET_SIZE_LABELS).toEqual({ s: "Small", l: "Wide", xl: "Full width" });
    });

    it("cycles through s -> l -> xl -> s", () => {
      expect(nextWidgetSize("s")).toBe("l");
      expect(nextWidgetSize("l")).toBe("xl");
      expect(nextWidgetSize("xl")).toBe("s");
    });
  });

  describe("slugifyBoardTitle and slugifyWidgetTitle", () => {
    it("slugifies titles cleanly and handles empty or symbol-only input", () => {
      expect(slugifyBoardTitle("Release Ops & Metrics!")).toBe("release-ops-metrics");
      expect(slugifyBoardTitle("  ---  ")).toBe("custom-board");
      expect(slugifyBoardTitle("A".repeat(80)).length).toBeLessThanOrEqual(48);

      expect(slugifyWidgetTitle("Pull Request Tracker #1")).toBe("pull-request-tracker-1");
      expect(slugifyWidgetTitle("!!!")).toBe("custom-widget");
      expect(slugifyWidgetTitle("w".repeat(80)).length).toBeLessThanOrEqual(63);
    });
  });

  describe("dedupeBoardSlug", () => {
    it("always reserves 'board' even when existingSlugs is empty", () => {
      expect(dedupeBoardSlug("Board", [])).toBe("board-2");
      expect(dedupeBoardSlug("Board", ["board", "board-2"])).toBe("board-3");
    });

    it("deduplicates colliding slugs case-insensitively and preserves <= 48 char length", () => {
      expect(dedupeBoardSlug("Release Ops", [])).toBe("release-ops");
      expect(dedupeBoardSlug("Release Ops", ["release-ops"])).toBe("release-ops-2");
      expect(dedupeBoardSlug("Release Ops", ["Release-Ops", "release-ops-2"])).toBe(
        "release-ops-3",
      );

      const longTitle = "a".repeat(60);
      const first = dedupeBoardSlug(longTitle, []);
      expect(first.length).toBeLessThanOrEqual(48);
      const second = dedupeBoardSlug(longTitle, [first]);
      expect(second.length).toBeLessThanOrEqual(48);
      expect(second).not.toBe(first);
      expect(second.endsWith("-2")).toBe(true);
    });
  });

  describe("isDefaultBoard", () => {
    it("identifies the default board strictly by slug === 'board'", () => {
      expect(isDefaultBoard(makeBoard("board"))).toBe(true);
      expect(isDefaultBoard(makeBoard("releases"))).toBe(false);
      expect(isDefaultBoard(makeBoard("board-2"))).toBe(false);
    });
  });

  describe("optimistic drag ordering", () => {
    it("reorders ids cleanly and ignores invalid or no-op moves", () => {
      const ids = ["bw_1", "bw_2", "bw_3"] as Array<BoardWidgetId>;
      expect(reorderWidgetIds(ids, "bw_1" as BoardWidgetId, "bw_3" as BoardWidgetId)).toEqual([
        "bw_2",
        "bw_3",
        "bw_1",
      ]);
      expect(reorderWidgetIds(ids, "bw_2" as BoardWidgetId, "bw_2" as BoardWidgetId)).toBeNull();
      expect(
        reorderWidgetIds(ids, "bw_missing" as BoardWidgetId, "bw_1" as BoardWidgetId),
      ).toBeNull();
    });

    it("applies optimistic order while preserving newly added widgets", () => {
      const widgets = [
        makeBoardWidget("bw_1", 0),
        makeBoardWidget("bw_2", 1),
        makeBoardWidget("bw_3", 2),
        makeBoardWidget("bw_4", 3),
      ];
      const result = applyOptimisticWidgetOrder(widgets, [
        "bw_3" as BoardWidgetId,
        "bw_1" as BoardWidgetId,
        "bw_2" as BoardWidgetId,
      ]);
      expect(result.map((w) => w.id)).toEqual(["bw_3", "bw_1", "bw_2", "bw_4"]);
      expect(applyOptimisticWidgetOrder(widgets, null)).toBe(widgets);
    });
  });
});
