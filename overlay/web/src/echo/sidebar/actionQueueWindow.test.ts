import { describe, expect, it } from "vite-plus/test";
import {
  moveSidebarRowToken,
  resolveSidebarRowLayout,
  setSidebarRowLineKept,
  setSidebarRowTokenForm,
} from "@t3tools/client-runtime/thread-row-layout";
import {
  ACTION_QUEUE_DEFAULT_INITIAL_COUNT,
  ACTION_QUEUE_HYSTERESIS,
  ACTION_QUEUE_OVERSCAN,
  ACTION_QUEUE_VIRTUALIZE_THRESHOLD,
  actionHeightBucket,
  actionRowLayoutSignature,
  clampOutlineWindow,
  computeOutlineWindow,
  createRowHeightSnapshot,
  dragBlockRange,
  estimateActionCardHeightPx,
  estimateGroupHeadingHeightPx,
  findVisibleRowRange,
  initialOutlineWindow,
  lookupRowHeight,
  mergeMeasuredRowHeights,
  needsImmediateHydration,
  shouldVirtualizeOutline,
} from "./actionQueueWindow";
import { ROW_DEFAULTS, rowLayout } from "./layout";
import { visibleOutline, type Outline, type SidebarGroup } from "./outline";

function flatRows(count: number) {
  const ids = Array.from({ length: count }, (_, i) => `act_${String(i).padStart(4, "0")}`);
  return visibleOutline(ids, null);
}

function group(name: string, children: Outline, collapsed = false): SidebarGroup {
  return { id: `group:${name}`, name, collapsed, children };
}

describe("action queue windowing", () => {
  it("virtualizes only large action queues above the threshold", () => {
    expect(shouldVirtualizeOutline(false, 500)).toBe(false);
    expect(shouldVirtualizeOutline(true, 0)).toBe(false);
    expect(shouldVirtualizeOutline(true, ACTION_QUEUE_VIRTUALIZE_THRESHOLD)).toBe(false);
    expect(shouldVirtualizeOutline(true, ACTION_QUEUE_VIRTUALIZE_THRESHOLD + 1)).toBe(true);
    expect(shouldVirtualizeOutline(true, 500)).toBe(true);
  });

  it("initializes and clamps windows for top loads, restored anchors, and cleared searches", () => {
    expect(initialOutlineWindow(20, null)).toEqual({ start: 0, end: 20 });
    expect(initialOutlineWindow(500, null)).toEqual({
      start: 0,
      end: ACTION_QUEUE_DEFAULT_INITIAL_COUNT,
    });
    expect(initialOutlineWindow(500, 250)).toEqual({
      start: 250 - ACTION_QUEUE_OVERSCAN,
      end: 250 + ACTION_QUEUE_DEFAULT_INITIAL_COUNT,
    });
    expect(initialOutlineWindow(500, 495)).toEqual({
      start: 495 - ACTION_QUEUE_OVERSCAN,
      end: 500,
    });

    // Clearing a 1-row search back to 500 rows expands immediately to a full initial window.
    expect(clampOutlineWindow({ start: 0, end: 1 }, 500, null)).toEqual({
      start: 0,
      end: ACTION_QUEUE_DEFAULT_INITIAL_COUNT,
    });
    // Preserves a mid-list window across search -> clear when still in bounds.
    const mid = { start: 238, end: 278 };
    expect(clampOutlineWindow(mid, 500, null)).toBe(mid);
    // Clamps cleanly if the queue shrank below the prior window end.
    expect(clampOutlineWindow({ start: 460, end: 500 }, 480, null)).toEqual({
      start: 460,
      end: 480,
    });
  });

  it("finds visible row ranges via binary search for uniform and variable heights", () => {
    const rowHeight = 78;
    const gap = 1;
    const stride = rowHeight + gap;
    const readTop = (index: number) => index * stride;
    const readHeight = () => rowHeight;

    expect(findVisibleRowRange(0, 0, 700, readTop, readHeight)).toEqual({ start: 0, end: 0 });
    expect(findVisibleRowRange(500, 0, 0, readTop, readHeight)).toEqual({ start: 0, end: 0 });
    expect(findVisibleRowRange(500, 0, 700, readTop, readHeight)).toEqual({ start: 0, end: 9 });
    expect(findVisibleRowRange(500, 250 * stride, 250 * stride + 700, readTop, readHeight)).toEqual(
      { start: 250, end: 259 },
    );
    expect(
      findVisibleRowRange(500, 500 * stride + 100, 500 * stride + 800, readTop, readHeight),
    ).toEqual({ start: 500, end: 500 });
    expect(findVisibleRowRange(500, -800, -100, readTop, readHeight)).toEqual({ start: 0, end: 0 });

    const heights = [36, 72, 98, 78, 78, 36, 72];
    const tops: number[] = [];
    let cursor = 0;
    for (const h of heights) {
      tops.push(cursor);
      cursor += h + 1;
    }
    expect(
      findVisibleRowRange(
        heights.length,
        40,
        220,
        (i) => tops[i]!,
        (i) => heights[i]!,
      ),
    ).toEqual({ start: 1, end: 4 });
  });

  it("retains the previous window via hysteresis and flags jump scrolls for immediate hydration", () => {
    const rows = flatRows(500);
    const initial = computeOutlineWindow({
      rows,
      visibleStart: 100,
      visibleEnd: 110,
      previous: null,
      pinnedRange: null,
    });
    expect(initial).toEqual({
      start: 100 - ACTION_QUEUE_OVERSCAN,
      end: 110 + ACTION_QUEUE_OVERSCAN,
    });

    // Moving 3 rows leaves 9 overscan rows (>= hysteresis 5) -> exact same object reference.
    const steady = computeOutlineWindow({
      rows,
      visibleStart: 103,
      visibleEnd: 113,
      previous: initial,
      pinnedRange: null,
    });
    expect(steady).toBe(initial);
    expect(needsImmediateHydration(initial, 103, 113)).toBe(false);

    // Approaching within hysteresis triggers a clean chunk shift.
    const nearEdgeEnd = initial.end - ACTION_QUEUE_HYSTERESIS + 1;
    const shifted = computeOutlineWindow({
      rows,
      visibleStart: nearEdgeEnd - 10,
      visibleEnd: nearEdgeEnd,
      previous: initial,
      pinnedRange: null,
    });
    expect(shifted).not.toBe(initial);
    expect(shifted).toEqual({
      start: nearEdgeEnd - 10 - ACTION_QUEUE_OVERSCAN,
      end: nearEdgeEnd + ACTION_QUEUE_OVERSCAN,
    });

    // Jumping directly to row 300 outside [88, 122) demands immediate hydration.
    expect(needsImmediateHydration(initial, 300, 310)).toBe(true);
  });

  it("pins dragged rows and full nested group blocks in a contiguous slice, then shrinks back", () => {
    const nested = group("outer", ["g1", group("inner", ["g2", "g3"]), "g4"]);
    const tail = Array.from({ length: 80 }, (_, i) => `t_${i}`);
    const rows = visibleOutline(["lead", nested, ...tail], null);

    expect(dragBlockRange(rows, "lead")).toEqual({ start: 0, end: 1 });
    expect(dragBlockRange(rows, "group:outer")).toEqual({ start: 1, end: 7 });
    expect(dragBlockRange(rows, "group:inner")).toEqual({ start: 3, end: 6 });
    expect(dragBlockRange(rows, "missing")).toBeNull();

    const pinned = dragBlockRange(rows, "group:outer");
    const duringAutoscroll = computeOutlineWindow({
      rows,
      visibleStart: 60,
      visibleEnd: 70,
      previous: { start: 0, end: 30 },
      pinnedRange: pinned,
    });
    expect(duringAutoscroll.start).toBe(1);
    expect(duringAutoscroll.end).toBe(70 + ACTION_QUEUE_OVERSCAN);

    // After release (pinnedRange = null), the bloated drag span shrinks back to the viewport window.
    const afterRelease = computeOutlineWindow({
      rows,
      visibleStart: 60,
      visibleEnd: 70,
      previous: duringAutoscroll,
      pinnedRange: null,
    });
    expect(afterRelease).toEqual({
      start: 60 - ACTION_QUEUE_OVERSCAN,
      end: 70 + ACTION_QUEUE_OVERSCAN,
    });
  });

  it("never terminates a sortable window on a group heading right before its first child", () => {
    const before = Array.from({ length: 20 }, (_, i) => `a_${i}`);
    const after = Array.from({ length: 40 }, (_, i) => `b_${i}`);
    const rows = visibleOutline([...before, group("edge", ["child_1", "child_2"]), ...after], null);
    // Index 20 is group:edge, index 21 is child_1.
    // With overscan 2 and visibleEnd 19, raw end = 21 (tail = rows[20] = group:edge).
    const range = computeOutlineWindow({
      rows,
      visibleStart: 10,
      visibleEnd: 19,
      previous: null,
      pinnedRange: null,
      overscan: 2,
    });
    expect(range).toEqual({ start: 8, end: 22 });
  });

  it("estimates action card heights accurately across layouts, folding, wrapping, and font sizes", () => {
    const defaultLayout = rowLayout({}, "actionRow");
    // top (20) + gap (2) + middle (20) + gap (2) + bottom (16) + py-1.5 (12) + border (2) = 74
    expect(estimateActionCardHeightPx(defaultLayout, { grouped: false, hasDue: false })).toBe(74);
    expect(estimateActionCardHeightPx(defaultLayout, { grouped: false, hasDue: true })).toBe(74);
    expect(estimateActionCardHeightPx(defaultLayout, { grouped: true, hasDue: false })).toBe(72);
    expect(estimateGroupHeadingHeightPx(16)).toBe(36);

    // Custom layout with only `due` on the bottom line folds bottom when an action has no due date.
    const dueOnlyBottom = resolveSidebarRowLayout(
      {
        top: ["space", "spacer", "type", "age"],
        middle: ["title"],
        bottom: ["due"],
        hidden: ["thread", "urgency"],
      },
      ROW_DEFAULTS.actionRow,
    );
    expect(estimateActionCardHeightPx(dueOnlyBottom, { grouped: false, hasDue: false })).toBe(56);
    expect(estimateActionCardHeightPx(dueOnlyBottom, { grouped: false, hasDue: true })).toBe(74);

    // Compact 1-line layout: top (20) + py-1.5 (12) + border (2) = 34.
    const singleLine = resolveSidebarRowLayout(
      {
        top: ["title", "spacer", "age"],
        middle: [],
        bottom: [],
        hidden: ["space", "type", "thread", "due", "urgency"],
      },
      ROW_DEFAULTS.actionRow,
    );
    expect(estimateActionCardHeightPx(singleLine, { grouped: false, hasDue: false })).toBe(34);
    expect(estimateActionCardHeightPx(singleLine, { grouped: true, hasDue: false })).toBe(32);

    // Wrapped title with keepLines reserves 2 title lines (+20px).
    const wrappedKept = setSidebarRowLineKept(
      setSidebarRowTokenForm(defaultLayout, "title", "wrap"),
      "middle",
      true,
    );
    expect(estimateActionCardHeightPx(wrappedKept, { grouped: false, hasDue: false })).toBe(94);

    // Scales cleanly with root font size while keeping the 2px border constant.
    expect(
      estimateActionCardHeightPx(defaultLayout, {
        grouped: false,
        hasDue: false,
        rootFontSize: 20,
      }),
    ).toBe(Math.round(4.5 * 20 + 2));
  });

  it("caches measured row height overrides without churn and invalidates on resize or layout edits", () => {
    const defaultLayout = rowLayout({}, "actionRow");
    const sig1 = actionRowLayoutSignature(defaultLayout);
    const sig2 = actionRowLayoutSignature(moveSidebarRowToken(defaultLayout, "due", "hidden", 0));
    expect(sig1).not.toBe(sig2);

    const bucket = actionHeightBucket(false, false, false);
    const initial = createRowHeightSnapshot(sig1);

    // Exact match to fallback produces zero state churn (same object reference).
    const unchanged = mergeMeasuredRowHeights(
      initial,
      { signature: sig1, width: 240, fontSize: 16 },
      [
        { key: "a1", bucket, height: 74, fallback: 74 },
        { key: "a2", bucket, height: 74, fallback: 74 },
      ],
    );
    expect(unchanged).toBe(initial);

    // Wrapped card stores only the diverging key while keeping the single-line baseline.
    const withWrapped = mergeMeasuredRowHeights(
      unchanged,
      { signature: sig1, width: 240, fontSize: 16 },
      [
        { key: "a1", bucket, height: 74, fallback: 74 },
        { key: "a2", bucket, height: 94, fallback: 74 },
      ],
    );
    expect(withWrapped).not.toBe(unchanged);
    expect(lookupRowHeight(withWrapped, sig1, "a1", bucket, 74)).toBe(74);
    expect(lookupRowHeight(withWrapped, sig1, "a2", bucket, 74)).toBe(94);
    expect(withWrapped.byKey.has("a1")).toBe(false);

    // Re-measuring the exact same heights causes zero churn.
    const sameAgain = mergeMeasuredRowHeights(
      withWrapped,
      { signature: sig1, width: 240, fontSize: 16 },
      [
        { key: "a1", bucket, height: 74, fallback: 74 },
        { key: "a2", bucket, height: 94, fallback: 74 },
      ],
    );
    expect(sameAgain).toBe(withWrapped);

    // Layout signature change immediately falls back before re-measurement completes.
    expect(lookupRowHeight(withWrapped, sig2, "a2", bucket, 56)).toBe(56);

    // Sidebar width change clears stale wrapped overrides and re-baselines.
    const resized = mergeMeasuredRowHeights(
      withWrapped,
      { signature: sig1, width: 320, fontSize: 16 },
      [{ key: "a2", bucket, height: 74, fallback: 74 }],
    );
    expect(resized.byKey.size).toBe(0);
    expect(lookupRowHeight(resized, sig1, "a2", bucket, 74)).toBe(74);
  });
});
