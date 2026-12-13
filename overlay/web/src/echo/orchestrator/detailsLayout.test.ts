import { describe, expect, it } from "vite-plus/test";
import { DETAIL_IDS, detailsLayout, editDetails } from "./detailsLayout";

describe("Orchestrator details preferences", () => {
  it("preserves order through visibility changes and stores no default overrides", () => {
    const moved = editDetails({}, { from: "workers", to: "actions" });
    const hidden = editDetails(moved, { id: "workers", visible: false });
    expect(detailsLayout(hidden).order.slice(0, 4)).toEqual([
      "orchestrator",
      "actions",
      "workers",
      "goals",
    ]);
    expect(editDetails(hidden, { id: "workers", visible: true })).toEqual(moved);
    expect(editDetails(moved, { from: "workers", to: "actions" })).toEqual({});
  });

  it("adds missing sections exactly once and ignores unsupported native workspace controls", () => {
    const layout = detailsLayout({
      order: ["actions", "workers", "workers", "branch"],
      hidden: ["usage", "branch"],
    });
    expect(layout.order).toHaveLength(DETAIL_IDS.length);
    expect(new Set(layout.order)).toEqual(new Set(DETAIL_IDS));
    expect(layout.order.indexOf("actions")).toBeLessThan(layout.order.indexOf("workers"));
    expect(layout.hidden).toEqual(new Set(["usage"]));
  });
});
