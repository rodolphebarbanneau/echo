import type { SpaceId } from "@echo/contracts";
import { describe, expect, it } from "vite-plus/test";
import { pendingActionCounts, spacePickerItems } from "./spacePicker";

describe("Space picker", () => {
  const spaces = ["space:a", "space:b"];
  const boards = ["board:default", "board:operations"];

  it("only switches conversations in the Orchestrator header, including when searching", () => {
    const menu = spacePickerItems(spaces, boards, null, "orchestrator");
    expect(menu.keys).toEqual(["root", ...spaces]);
    expect(menu.filtered).toEqual(menu.keys);
    expect(spacePickerItems([], null, null, "orchestrator").filtered).toEqual(["root"]);
    expect(
      spacePickerItems(spaces, null, (key) => key === "root", "orchestrator").filtered,
    ).toEqual(["root"]);
    expect(
      spacePickerItems(spaces, boards, (key) => key === "settings", "orchestrator").filtered,
    ).toEqual([]);
  });

  it("counts open Actions once for Root and only in their assigned Space", () => {
    const a = "a" as SpaceId;
    const b = "b" as SpaceId;
    const counts = pendingActionCounts([
      { status: "open", spaceId: null },
      { status: "open", spaceId: a },
      { status: "open", spaceId: a },
      { status: "snoozed", spaceId: a },
      { status: "dismissed", spaceId: b },
      { status: "resolved", spaceId: b },
      { status: "expired", spaceId: b },
    ]);
    expect(counts.get(null)).toBe(3);
    expect(counts.get(a)).toBe(2);
    expect(counts.has(b)).toBe(false);
  });

  it("keeps the compact Root menu in native Project picker order", () => {
    const menu = spacePickerItems(spaces, null, null);
    expect(menu.filtered).toEqual(["add", "root", ...spaces]);
    expect(menu.firstBoard).toBeUndefined();
    expect(menu.shortcutCount).toBe(0);
    expect(menu.firstAction).toBeUndefined();
  });

  it("opens with scoped shortcuts before switching destinations, even with many Spaces", () => {
    const longList = Array.from({ length: 200 }, (_, i) => `space:${i}`);
    const menu = spacePickerItems(longList.values(), boards.values(), null);
    expect(menu.filtered).toEqual([
      "orchestrator",
      ...boards,
      "new-goal",
      "settings",
      "add",
      "root",
      ...longList,
    ]);
    expect(menu.firstBoard).toBe(boards[0]);
    expect(menu.firstAction).toBe("new-goal");
    expect(menu.filtered.slice(0, menu.shortcutCount)).toEqual([
      "orchestrator",
      ...boards,
      "new-goal",
      "settings",
    ]);
    expect(menu.filtered.slice(menu.shortcutCount)).toEqual(["add", "root", ...longList]);
    expect(spacePickerItems([], [], null).filtered).toEqual([
      "orchestrator",
      "set-up-board",
      "new-goal",
      "settings",
      "add",
      "root",
    ]);
  });

  it("keeps Enter on matching Spaces, with filtered board and command groups following", () => {
    const menu = spacePickerItems(spaces, boards, (key) =>
      ["space:b", "orchestrator", "board:operations", "settings"].includes(key),
    );
    expect(menu.filtered).toEqual(["space:b", "orchestrator", "board:operations", "settings"]);
    expect(menu.firstBoard).toBe("board:operations");
    expect(menu.firstAction).toBe("settings");
    expect(menu.shortcutCount).toBe(0);
    expect(spacePickerItems(spaces, boards, () => false).filtered).toEqual([]);
    expect(spacePickerItems(spaces, null, () => true).filtered).toEqual(spaces);
  });
});
