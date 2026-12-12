import { describe, expect, it } from "vite-plus/test";
import { normalizeWidgetAppearance, widgetDescription } from "./WidgetAppearance.logic";

describe("Widget appearance drafts", () => {
  it("uses the builder defaults when the name is blank or the last override is removed", () => {
    expect(normalizeWidgetAppearance(null)).toBeNull();
    expect(normalizeWidgetAppearance({ title: "   " })).toBeNull();
    expect(normalizeWidgetAppearance({})).toBeNull();
  });

  it("keeps explicitly hidden descriptions distinct from missing ones", () => {
    const widget = { manifest: null, buildPrompt: "Build a weather widget" };
    expect(widgetDescription(widget)).toBe(widget.buildPrompt);
    const appearance = normalizeWidgetAppearance({ title: " Forecast ", description: "  " });
    expect(appearance).toEqual({ title: "Forecast", description: "" });
    expect(widgetDescription({ ...widget, appearance })).toBe("");
  });

  it("preserves native icon kinds even without a custom title", () => {
    for (const icon of [
      { kind: "emoji", emoji: "🌦️" },
      { kind: "monogram", text: "WX", color: "sky" },
      { kind: "lucide", name: "cloud-rain", color: "blue" },
    ] as const) {
      expect(normalizeWidgetAppearance({ icon, title: "" })).toEqual({ icon });
    }
  });
});
