import { describe, expect, it } from "vite-plus/test";
import { migrateTabScope } from "../stores/sidebarScopeStore";
import type { SidebarListItem } from "../t3";
import {
  canSwap,
  cardLines,
  editLayout,
  migrateSidebarPreferences,
  orderBySection,
  orderItems,
  sidebarLayout,
  sidebarPreset,
} from "./layout";

describe("sidebar preferences", () => {
  it("moves only the root settings once and preserves more recent changes", () => {
    const stored = {
      preset: ["custom"],
      home: ["spaces", "pinned"],
      homeThreads: ["all"],
      space: ["goals"],
    };
    const migrated = migrateSidebarPreferences(stored);
    expect(migrated).toEqual({
      preset: ["custom"],
      root: ["spaces", "pinned"],
      rootThreads: ["all"],
      space: ["goals"],
    });
    expect(sidebarLayout(migrated, "root").showAll).toBe(true);
    expect(migrateSidebarPreferences(migrated)).toBe(migrated);
    expect(migrateSidebarPreferences({ ...stored, root: [], rootThreads: ["unassigned"] })).toEqual(
      { ...migrated, root: [], rootThreads: ["unassigned"] },
    );
  });

  it("keeps context above the title, summary below and pending counts beside it", () => {
    const layout = sidebarLayout({}, "root");
    expect(cardLines(layout.spaceRow)).toEqual([
      ["icon", "name", "pending"],
      ["goals", "working", "progress"],
    ]);
    expect(cardLines(layout.actionRow)).toEqual([
      ["space", "type", "age"],
      ["name"],
      ["thread", "due"],
    ]);
    expect(cardLines(layout.goalRow)).toEqual([
      ["type", "progress"],
      ["name", "pending"],
    ]);
    expect(cardLines(["name"])).toEqual([["name"]]);
    expect(cardLines(["progress", "pending", "name", "icon"])).toEqual([
      ["progress", "pending"],
      ["name"],
      ["icon"],
    ]);
  });

  it("uses the same native shelves on Root and in a Space", () => {
    const shelves = ["pinned", "active", "working", "snoozed", "settled"];
    expect(sidebarLayout({}, "root").sections).toEqual(["actions", "spaces", ...shelves]);
    expect(sidebarLayout({}, "space").sections).toEqual(["actions", "goals", ...shelves]);
    expect(sidebarLayout({}, "root").showAll).toBe(true);
    expect(sidebarLayout({ preset: ["custom"] }, "root").showAll).toBe(true);
    expect(sidebarLayout({ preset: ["custom"], rootThreads: ["unassigned"] }, "root").showAll).toBe(
      false,
    );
    expect(sidebarLayout({ preset: ["classic"] }, "root").sections).toEqual(shelves);
    expect(sidebarLayout({ preset: ["classic"] }, "root").showAll).toBe(true);
  });

  it("retains a saved layout while switching presets and seeds new edits from the visible preset", () => {
    const custom = editLayout({}, { goalRow: ["pending", "name"] });
    const classic = { ...custom, preset: ["classic"] };
    expect(sidebarPreset(custom)).toBe("custom");
    expect(sidebarLayout(classic, "space").goalRow).toEqual([
      "type",
      "progress",
      "name",
      "pending",
    ]);
    expect(sidebarLayout({ ...classic, preset: ["custom"] }, "space").goalRow).toEqual(
      custom.goalRow,
    );
    const edited = editLayout(classic, { actionRow: ["name"] });
    expect(sidebarLayout(edited, "root").showAll).toBe(true);
    expect(sidebarLayout(edited, "space").sections).not.toContain("goals");
  });

  it("drops obsolete fields, restores required labels and enforces native drag boundaries", () => {
    const layout = sidebarLayout(
      editLayout(
        {},
        {
          spaceRow: ["icon", "icon", "unknown"],
          actionRow: ["urgency"],
          root: ["settled", "active", "spaces", "snoozed", "working", "pinned", "goals"],
        },
      ),
      "root",
    );
    expect(layout.spaceRow).toEqual(["name", "icon"]);
    expect(layout.actionRow).toEqual(["name", "urgency"]);
    expect(layout.sections).toEqual([
      "spaces",
      "pinned",
      "active",
      "snoozed",
      "working",
      "settled",
    ]);
    expect(canSwap("space", "pinned", "active")).toBe(false);
    expect(canSwap("space", "snoozed", "working")).toBe(true);
    expect(canSwap("root", "actions", "spaces")).toBe(true);
  });

  it("keeps collapsed groups intact and keyboard order aligned with visible shelves", () => {
    const items: SidebarListItem[] = [
      { kind: "marker", marker: "pinned-header" },
      { kind: "thread", key: "p", section: "pinned" },
      { kind: "marker", marker: "pinned-divider" },
      { kind: "group", key: "g", section: "active", group: "grp", collapsed: true },
      { kind: "thread", key: "a", section: "active", group: "grp", hidden: true },
      { kind: "marker", marker: "working-header" },
      { kind: "thread", key: "w", section: "working" },
      { kind: "marker", marker: "snoozed-header" },
      { kind: "thread", key: "s", section: "snoozed" },
    ];
    expect(orderItems(sidebarLayout({}, "root").sections, items)).toBe(items);
    const sections = ["active", "snoozed", "working"] as const;
    expect(orderItems(sections, items)).toEqual([
      ...items.slice(2, 5),
      ...items.slice(7),
      ...items.slice(5, 7),
    ]);
    expect(
      orderBySection(sections, items, (item) =>
        item.kind === "marker" ? undefined : item.section,
      ),
    ).toEqual([items[3], items[4], items[8], items[6]]);
  });

  it("migrates each tab once and leaves an explicit Space selection intact", () => {
    const old = "echo_sidebar_scope_project_id";
    const current = "echo_sidebar_scope_space_id";
    const map = new Map([[old, "A"]]);
    const storage = {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, value);
      },
      removeItem: (key: string) => {
        map.delete(key);
      },
    };
    expect(migrateTabScope(storage)).toBe("A");
    expect(map.has(old)).toBe(false);
    expect(map.get(current)).toBe("A");
    map.set(old, "B");
    expect(migrateTabScope(storage)).toBe("A");
    expect(map.has(old)).toBe(false);
  });
});
