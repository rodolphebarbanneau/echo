import { describe, expect, it } from "vite-plus/test";
import {
  decodeOutline,
  filterOutline,
  groupDepthLimit,
  leafIds,
  locate,
  mergePausedGoalOutlines,
  moveEntry,
  reconcileOutline,
  replaceEntry,
  swapSiblings,
  visibleOutline,
  type Outline,
  type SidebarGroup,
} from "./outline";

function group(name: string, children: Outline, collapsed = false): SidebarGroup {
  return { id: `group:${name}`, name, collapsed, children };
}

describe("sidebar outline", () => {
  it("merges paused placements into Goals by master and Space, preserving nested groups", () => {
    const key = (master: string, space: string, section = "goals") =>
      JSON.stringify([master, space, section]);
    const nested = group("roadmap", [group("later", ["b", "c"], true)], true);
    const stored = new Map<string, Outline>([
      [key("m", "s", "paused"), [nested, "d"]],
      [key("m", "s"), ["a", "b", group("first", ["e", "d"])]],
      [key("m", "s", "actions"), ["open"]],
      [key("m", "other", "paused"), ["other"]],
      [key("other", "s", "paused"), ["another"]],
    ]);
    const expected = new Map<string, Outline>([
      [key("m", "s"), ["a", group("first", ["e", "d"]), nested]],
      [key("m", "s", "actions"), ["open"]],
      [key("m", "other"), ["other"]],
      [key("other", "s"), ["another"]],
    ]);
    mergePausedGoalOutlines(stored);
    expect(stored).toEqual(expected);
    mergePausedGoalOutlines(stored);
    expect(stored).toEqual(expected);
  });

  it("keeps a single saved order when a goal moves between active and paused", () => {
    const scope = JSON.stringify(["master", "space", "goals"]);
    const stored = new Map<string, Outline>([
      [scope, [group("shared", ["a", "b"]), "c"]],
      [JSON.stringify(["master", "space", "paused"]), [group("old", ["a", "d"]), "b"]],
    ]);
    mergePausedGoalOutlines(stored);
    const tree = stored.get(scope)!;
    expect(tree).toEqual([group("shared", ["a", "b"]), "c", group("old", ["d"])]);
    const mixed = moveEntry(tree, "d", "b", "before");
    expect(reconcileOutline(mixed, ["b", "c", "a", "d"])).toEqual([
      group("shared", ["a", "d", "b"]),
      "c",
    ]);
  });

  it("swaps filtered Space siblings without disturbing hidden rows or crossing groups", () => {
    const tree = [group("team", ["a", "b", "c"]), "d"];
    expect(swapSiblings(tree, "a", "c")).toEqual([group("team", ["c", "b", "a"]), "d"]);
    expect(swapSiblings(tree, "a", "d")).toBe(tree);
  });
  it("recovers valid entries from malformed storage without duplicating leaves or groups", () => {
    expect(decodeOutline({ children: ["a"] })).toEqual([]);
    const saved = [
      null,
      false,
      1,
      [],
      "",
      "group:invalid",
      { id: "x", name: "invalid", children: ["lost"] },
      group(" ", ["lost"]),
      { id: "group:empty", name: "Empty", children: {} },
      { ...group("one", ["a", "a", group("nested", ["b"])]), name: "  One  ", collapsed: 1 },
      group("one", ["ignored"]),
      group("two", ["b", "c"], true),
      "c",
    ];
    const decoded = decodeOutline(saved);
    expect(decoded).toEqual([
      { ...group("one", ["a", group("nested", ["b"])]), name: "One" },
      group("two", ["c"], true),
    ]);
    expect(decodeOutline(JSON.parse(JSON.stringify(decoded)))).toEqual(decoded);
  });

  it("moves rows up and down and groups a drop on another row without changing the source", () => {
    const tree = ["a", "b", "c"];
    const up = moveEntry(tree, "c", "a", "before");
    expect(up).toEqual(["c", "a", "b"]);
    expect(moveEntry(up, "c", "b", "after")).toEqual(tree);
    expect(moveEntry(tree, "a", "b", "inside", group("pair", []))).toEqual([
      group("pair", ["b", "a"]),
      "c",
    ]);
    expect(tree).toEqual(["a", "b", "c"]);
  });

  it("moves whole subgroups, preserves collapse and prunes empty ancestors", () => {
    const nested = group("inner", ["a", "b"], true);
    const tree = [group("old", [nested]), group("destination", ["c"], true)];
    const moved = moveEntry(tree, nested.id, "group:destination", "inside");
    expect(moved).toEqual([group("destination", [nested, "c"], true)]);
    expect(locate(moved, "b")).toMatchObject({ depth: 2, siblings: ["a", "b"], index: 1 });
    expect(moveEntry(moved, "a", "c", "before")).toEqual([
      group("destination", [group("inner", ["b"], true), "a", "c"], true),
    ]);
    expect(moveEntry(["a", group("solo", ["b"]), "c"], "b", "group:solo", "after")).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("rejects stale targets, a cancelled group prompt and cycles on every drop edge", () => {
    const tree = [group("outer", [group("inner", ["a"])]), "b"];
    expect(moveEntry(tree, "missing", "a", "after")).toBe(tree);
    expect(moveEntry(tree, "a", "missing", "before")).toBe(tree);
    expect(moveEntry(tree, "b", "a", "inside")).toBe(tree);
    for (const edge of ["before", "after", "inside"] as const) {
      for (const target of ["group:outer", "group:inner", "a"]) {
        expect(moveEntry(tree, "group:outer", target, edge, group("new", []))).toBe(tree);
      }
    }
  });

  it("enforces the depth limit for the full subtree during drops and decoding", () => {
    let path: Outline = ["a"];
    for (let i = groupDepthLimit; i > 0; i--) path = [group(String(i), path)];
    const tree = [...path, "b", group("pair", ["c", "d"])];
    expect(locate(moveEntry(tree, "b", "a", "after"), "b")?.depth).toBe(groupDepthLimit);
    expect(moveEntry(tree, "b", "a", "inside", group("new", []))).toBe(tree);
    expect(moveEntry(tree, "group:pair", "a", "before")).toBe(tree);
    expect(moveEntry(tree, "group:pair", `group:${groupDepthLimit}`, "inside")).toBe(tree);
    expect(decodeOutline(tree)).toEqual(tree);
    expect(decodeOutline([group("extra", path), "b"])).toEqual(["b"]);
  });

  it("keeps the selected row and ancestors visible with their true ordinals and counts", () => {
    const tree = [
      "a",
      group("outer", ["b", group("inner", ["c", "d"], true), group("other", ["e"])], true),
      "f",
    ];
    expect(visibleOutline(tree, null).map((r) => r.key)).toEqual(["a", "group:outer", "f"]);
    const selected = visibleOutline(tree, "d");
    expect(selected.map((r) => r.key)).toEqual(["a", "group:outer", "group:inner", "d", "f"]);
    expect(selected[1]).toMatchObject({ count: 4, parent: null, depth: 0 });
    expect(selected[2]).toMatchObject({ count: 2, parent: "group:outer", depth: 1 });
    expect(selected[3]).toMatchObject({ ordinal: 4, parent: "group:inner", depth: 2 });
    expect(selected[4]?.ordinal).toBe(6);
    expect(
      visibleOutline(tree, null, true)
        .filter((r) => !r.group)
        .map((r) => r.key),
    ).toEqual(leafIds(tree));
    expect(visibleOutline(tree, null)).toHaveLength(3);
  });

  it("ungroups in place and prunes whole branches when their last member disappears", () => {
    const inner = group("inner", ["b", "c"]);
    const tree = [group("parent", ["a", inner]), "d"];
    expect(replaceEntry(tree, inner.id, () => inner.children)).toEqual([
      group("parent", ["a", "b", "c"]),
      "d",
    ]);
    expect(filterOutline(tree, (id) => id === "d")).toEqual(["d"]);
    expect(reconcileOutline(tree, ["c"])).toEqual([group("parent", [group("inner", ["c"])])]);
  });

  it("inserts new arrivals by rank outside saved groups and preserves manual order", () => {
    const pair = group("pair", ["a", "b"], true);
    const saved = ["c", pair, "gone"];
    const live = ["first", "second", "a", "between", "b", "c", "last"];
    expect(reconcileOutline([], live)).toEqual(live);
    const next = reconcileOutline(saved, live);
    expect(next).toEqual(["c", "first", "second", "between", pair, "last"]);
    expect(reconcileOutline(next, live)).toEqual(next);
    expect(reconcileOutline(saved, [])).toEqual([]);
  });

  it("keeps pinned groups together and never pins their unrelated siblings", () => {
    const pinned = group("team", ["p2", "p1"], true);
    const saved = ["a", pinned, group("mixed", ["b", "p3", "c"])];
    const result = reconcileOutline(
      saved,
      ["p1", "p2", "p3", "a", "b", "c"],
      new Set(["p1", "p2", "p3"]),
    );
    expect(result).toEqual([pinned, group("mixed", ["p3", "b", "c"]), "a"]);
    expect(leafIds(result)).toEqual(["p2", "p1", "p3", "b", "c", "a"]);
  });
});
