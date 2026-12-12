import { describe, expect, it } from "vite-plus/test";
import { mergeWidgetFiles, selectWidgetSourceFile } from "./WidgetView.logic";

describe("Widget Studio source updates", () => {
  it("preserves local edits while accepting builder additions, changes and deletions", () => {
    const previous = { "index.ts": "old", "config.ts": "v1", "removed.ts": "v1" };
    const draft = { ...previous, "index.ts": "mine" };
    const incoming = { "index.ts": "old", "config.ts": "v2", "new.ts": "v2" };
    expect(mergeWidgetFiles(previous, draft, incoming, [])).toEqual({
      files: { ...incoming, "index.ts": "mine" },
      conflicts: [],
    });
  });

  it("blocks silent replacement of edits and deletions to the same file", () => {
    const previous = { a: "old", b: "old", c: "old" };
    const draft = { a: "mine", b: "mine", c: "mine" };
    const incoming = { a: "theirs", c: "mine" };
    const first = mergeWidgetFiles(previous, draft, incoming, []);
    expect(first).toEqual({ files: draft, conflicts: ["a", "b"] });
    const second = mergeWidgetFiles(incoming, first.files, incoming, first.conflicts);
    expect(second.conflicts).toEqual(["a", "b"]);
    expect(mergeWidgetFiles(incoming, first.files, draft, second.conflicts).conflicts).toEqual([]);
  });

  it("selects a real source file after switching commits", () => {
    const files = { "widget.json": "{}", "index.tsx": "source" };
    expect(selectWidgetSourceFile(files, "deleted.ts")).toBe("index.tsx");
    expect(selectWidgetSourceFile(files, "widget.json")).toBe("widget.json");
  });
});
