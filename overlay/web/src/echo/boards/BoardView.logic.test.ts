import { BUILTIN_WIDGET_DEFS, EMPTY_WIDGET_CONFIG_DIGEST } from "@echo/contracts";
import type {
  Board,
  BoardId,
  BoardSlug,
  BoardWidget,
  BoardWidgetId,
  WidgetId,
  WidgetRecord,
} from "@echo/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  WIDGET_SIZE_LABELS,
  WIDGET_SIZE_SHORT,
  dedupeBoardSlug,
  filterVisibleBoardWidgets,
  indexBoardPlacements,
  isDefaultBoard,
  selectOnboardingPlacements,
  slugifyBoardTitle,
  slugifyWidgetTitle,
} from "./BoardView.logic";

function makeBoard(slug: string, overrides?: Partial<Board>): Board {
  return {
    id: "brd_1" as BoardId,
    spaceId: null,
    slug: slug as BoardSlug,
    title: "Board",
    position: 0,
    ...overrides,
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
    configDigest: EMPTY_WIDGET_CONFIG_DIGEST,
  };
}

describe("BoardView.logic", () => {
  describe("human size labels", () => {
    it("uses human labels Small, Wide, Full", () => {
      expect(WIDGET_SIZE_SHORT).toEqual({ s: "Small", l: "Wide", xl: "Full" });
      expect(WIDGET_SIZE_LABELS).toEqual({ s: "Small", l: "Wide", xl: "Full width" });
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

  describe("filterVisibleBoardWidgets", () => {
    it("does not render a blank grid or a placeholder for a missing widget", () => {
      expect(filterVisibleBoardWidgets([makeBoardWidget("missing", 0)], new Map())).toEqual([]);
    });

    it("excludes hidden placements and building custom widgets while preserving ready widgets", () => {
      const ready = makeBoardWidget("bw_ready", 0);
      const building = makeBoardWidget("bw_building", 1);
      const hidden = { ...makeBoardWidget("bw_hidden", 2), hidden: true };
      const needsApproval = makeBoardWidget("bw_approval", 3);
      const invalid = makeBoardWidget("bw_invalid", 4);

      const widgetsById = new Map<WidgetId, Pick<WidgetRecord, "status">>([
        [ready.widgetId, { status: "ok" }],
        [building.widgetId, { status: "building" }],
        [hidden.widgetId, { status: "ok" }],
        [needsApproval.widgetId, { status: "needs_approval" }],
        [invalid.widgetId, { status: "invalid" }],
      ]);

      const visible = filterVisibleBoardWidgets(
        [ready, building, hidden, needsApproval, invalid],
        widgetsById,
      );

      expect(visible.map((bw) => bw.id)).toEqual(["bw_ready", "bw_approval", "bw_invalid"]);
    });

    it("reveals a widget once its status transitions from building to ok", () => {
      const bw = makeBoardWidget("bw_custom", 0);
      const whileBuilding = new Map<WidgetId, Pick<WidgetRecord, "status">>([
        [bw.widgetId, { status: "building" }],
      ]);
      const afterComplete = new Map<WidgetId, Pick<WidgetRecord, "status">>([
        [bw.widgetId, { status: "ok" }],
      ]);

      expect(filterVisibleBoardWidgets([bw], whileBuilding)).toEqual([]);
      expect(filterVisibleBoardWidgets([bw], afterComplete).map((item) => item.id)).toEqual([
        "bw_custom",
      ]);
    });
  });

  it("shows a widget as placed when any copy is visible, in either order", () => {
    const visible = makeBoardWidget("visible", 0);
    const hidden = { ...visible, id: "other" as BoardWidgetId, hidden: true };
    for (const placements of [
      [hidden, visible],
      [visible, hidden],
    ]) {
      expect(indexBoardPlacements(placements, "widgetId").get(visible.widgetId)).toBe(visible);
    }
    expect(indexBoardPlacements([hidden], "widgetId").get(visible.widgetId)).toBe(hidden);
  });

  it("counts each board once and targets its first visible copy in widget settings", () => {
    const first = makeBoardWidget("first", 1);
    const later = { ...first, id: "later" as BoardWidgetId, position: 2 };
    const hidden = { ...first, id: "hidden" as BoardWidgetId, position: 0, hidden: true };
    const other = { ...hidden, id: "other" as BoardWidgetId, boardId: "brd_2" as BoardId };
    const placements = [later, other, first, hidden];
    for (const entries of [placements, placements.toReversed()]) {
      const byBoard = indexBoardPlacements(entries, "boardId");
      expect(byBoard.size).toBe(2);
      expect(byBoard.get(first.boardId)).toBe(first);
      expect(byBoard.get(other.boardId)).toBe(other);
    }
  });

  describe("Root onboarding", () => {
    const defaults = BUILTIN_WIDGET_DEFS.filter((def) => def.rootDefault);
    const placements = defaults.map(({ slug, defaultSize }, position) => ({
      ...makeBoardWidget(slug, position),
      size: defaultSize,
    }));
    const records = new Map(
      placements.map(({ widgetId }, i) => [
        widgetId,
        { kind: "builtin" as const, slug: defaults[i]!.slug, status: "ok" as const },
      ]),
    );
    const layout = { row: 1, column: 3, width: 5, height: 0 };

    it("restores the onboarding card after hiding the only customized placement", () => {
      const changed = placements.map((item, i) => (i === 1 ? { ...item, layout } : item));
      expect(selectOnboardingPlacements(changed, records)).toBeNull();
      const hidden = changed.map((item, i) => (i === 1 ? { ...item, hidden: true } : item));
      const result = selectOnboardingPlacements(
        filterVisibleBoardWidgets(hidden, records),
        records,
      );
      expect(result?.brief?.placement).toBe(placements[0]);
      expect(result?.usage?.placement).toBe(placements.at(-1));
    });

    it("never substitutes onboarding for reordered, duplicated, resized or empty content", () => {
      const first = placements[0]!;
      expect(selectOnboardingPlacements(placements.toReversed(), records)).toBeNull();
      expect(selectOnboardingPlacements([first, ...placements], records)).toBeNull();
      expect(selectOnboardingPlacements([{ ...first, size: "s" }], records)).toBeNull();
      expect(selectOnboardingPlacements([], records)).toBeNull();
    });
  });
});
