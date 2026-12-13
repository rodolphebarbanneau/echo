import { describe, expect, it } from "vite-plus/test";
import { moveEntry, visibleOutline, type Outline, type SidebarGroup } from "./outline";
import { outlineItems, outlineSlot } from "./outlineSort";

const group = (name: string, children: Outline, collapsed = false): SidebarGroup => ({
  id: "group:" + name,
  name,
  children,
  collapsed,
});

function drop(
  tree: Outline,
  source: string,
  over: string,
  projected: string[],
  parent: string | null,
) {
  const rows = new Map(visibleOutline(tree, null).map((row) => [row.key, row]));
  const move = outlineSlot(rows, rows.get(source)!, { rows: projected, group: parent }, over);
  return move && moveEntry(tree, move.source, move.target, move.side);
}

describe("native sidebar sort adapter", () => {
  it("uses the crossed neighbor at a pin boundary in either direction", () => {
    const tree = ["p1", "p2", "a", "b"];
    const rows = new Map(visibleOutline(tree, null).map((row) => [row.key, row]));
    expect(
      outlineSlot(rows, rows.get("p1")!, { rows: ["p2", "p1", "a", "b"], group: null }, "p2"),
    ).toEqual({ source: "p1", target: "p2", side: "after" });
    expect(
      outlineSlot(rows, rows.get("b")!, { rows: ["p1", "p2", "b", "a"], group: null }, "a"),
    ).toEqual({ source: "b", target: "a", side: "before" });
  });

  it("carries a heading, nested headings and their members as one native block", () => {
    const outer = group("team", [group("release", ["a", "b"]), "c"]);
    const rows = visibleOutline(["d", outer], null);
    const members = outlineItems(rows, rows[1]).slice(2);
    expect(members.map((row) => row.key)).toEqual(["group:release", "a", "b", "c"]);
    expect(members.every((row) => row.kind === "thread" && row.group === outer.id)).toBe(true);
    expect(
      drop(["d", outer], outer.id, "d", [outer.id, "group:release", "a", "b", "c", "d"], outer.id),
    ).toEqual([outer, "d"]);
    expect(
      drop([outer, "d"], outer.id, "d", ["d", outer.id, "group:release", "a", "b", "c"], outer.id),
    ).toEqual(["d", outer]);
  });

  it("preserves hidden members and resolves insertion inside and outside a group", () => {
    const closed = group("hidden", ["d", "e"], true);
    const pair = group("pair", ["a", "b"]);
    expect(drop([closed, "c"], "c", closed.id, [closed.id, "c"], closed.id)).toEqual([
      group("hidden", ["c", "d", "e"], true),
    ]);
    expect(
      drop([closed, pair, "c"], "c", "b", [closed.id, pair.id, "a", "c", "b"], pair.id),
    ).toEqual([closed, group("pair", ["a", "c", "b"])]);
    expect(drop([pair, "c"], "a", "c", [pair.id, "b", "c", "a"], null)).toEqual([
      group("pair", ["b"]),
      "c",
      "a",
    ]);
    expect(drop(["c", pair], "c", "b", [pair.id, "a", "b", "c"], null)).toEqual([pair, "c"]);
  });
});
