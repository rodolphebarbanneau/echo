import { describe, expect, it } from "vite-plus/test";
import {
  findSidebarRowToken,
  insertSidebarRowSpacer,
  moveSidebarRowToken,
  resolveSidebarRowLayout,
  setSidebarRowLineKept,
  setSidebarRowTokenForm,
} from "@t3tools/client-runtime/thread-row-layout";
import { migrateTabScope } from "../stores/sidebarScopeStore";
import type { SidebarListItem } from "../t3";
import {
  LINES,
  SECTIONS,
  migrateSidebarPreferences,
  moveSection,
  orderBySection,
  orderItems,
  resetSections,
  rowLayout,
  saveRow,
  saveSections,
  sidebarLayout,
  type RowKind,
} from "./layout";

const ids = (layout: ReturnType<typeof rowLayout>) =>
  LINES.map((line) => layout[line].map((item) => item.id));

describe("sidebar preferences", () => {
  it("migrates the former Home keys once, respecting explicit Root preferences", () => {
    const stored = {
      preset: ["custom"],
      home: ["spaces", "pinned"],
      homeThreads: ["unassigned"],
      space: ["goals"],
    };
    const migrated = migrateSidebarPreferences(stored);
    expect(migrated).toEqual({
      root: stored.home,
      rootThreads: ["unassigned"],
      space: stored.space,
    });
    expect(sidebarLayout(migrated, "root").showAll).toBe(false);
    expect(migrateSidebarPreferences(migrated)).toBe(migrated);
    expect(migrateSidebarPreferences({ ...stored, root: [], rootThreads: ["all"] })).toEqual({
      root: [],
      space: stored.space,
    });
  });

  it("preserves effective Classic sections and header even when old customizations were masked", () => {
    const masked = {
      preset: ["classic"],
      root: ["spaces"],
      space: ["goals"],
      rootThreads: ["unassigned"],
      actionRow: ["name"],
      goalRow: ["type", "name"],
    };
    const shelves = ["pinned", "active", "working", "snoozed", "settled"];
    const classic = migrateSidebarPreferences(masked);
    expect(classic).toEqual({ root: shelves, space: shelves, activeHeader: ["hidden"] });
    const updated = saveRow(
      classic,
      "spaceRow",
      moveSidebarRowToken(rowLayout(classic, "spaceRow"), "icon", "hidden", 0),
    );
    for (const scope of ["root", "space"] as const) {
      expect(sidebarLayout(updated, scope)).toMatchObject({
        activeDisclosure: false,
        sections: shelves,
        showAll: true,
      });
    }
    expect(migrateSidebarPreferences({ ...masked, preset: ["echo"] })).toEqual({});
    expect(resetSections(classic)).toEqual({});
  });

  it("keeps all default fields in their existing positions with flexible spacing", () => {
    const layout = sidebarLayout({}, "root");
    expect(ids(layout.orchestratorRow)).toEqual([
      ["icon", "title", "spacer", "status", "pending"],
      ["goals", "spacer", "working"],
      [],
    ]);
    expect(layout.orchestratorRow.hidden.map(({ id }) => id)).toEqual(["space", "age"]);
    expect(ids(layout.spaceRow)).toEqual([
      ["icon", "title", "spacer", "status", "pending"],
      ["goals", "working", "progress"],
      [],
    ]);
    expect(ids(layout.actionRow)).toEqual([
      ["space", "spacer", "type", "age"],
      ["title"],
      ["thread", "spacer", "due"],
    ]);
    expect(ids(layout.goalRow)).toEqual([
      ["type", "spacer", "progress"],
      ["title", "spacer", "pending"],
      [],
    ]);
    expect(layout.sections).toEqual(SECTIONS.root);
    expect(sidebarLayout({}, "space").sections).toEqual(SECTIONS.space);
  });

  it("allows moving, compacting and hiding the Space Orchestrator independently of workers", () => {
    const layout = rowLayout({}, "spaceRow");
    const moved = moveSidebarRowToken(layout, "status", "bottom", 0);
    const compact = setSidebarRowTokenForm(moved, "status", "compact");
    const restored = rowLayout(saveRow({}, "spaceRow", compact), "spaceRow");
    expect(restored.bottom[0]).toMatchObject({ id: "status", form: "compact" });
    const hidden = moveSidebarRowToken(restored, "status", "hidden", 0);
    const visible = ids(rowLayout(saveRow({}, "spaceRow", hidden), "spaceRow")).flat();
    expect(visible).not.toContain("status");
    expect(visible).toContain("working");
  });

  it("converts legacy rows into independent lines, removes invalid entries and hides omitted fields", () => {
    const layout = sidebarLayout(
      {
        preset: ["custom"],
        spaceRow: ["progress", "pending", "name", "icon", "icon", "removed"],
        goalRow: ["name"],
        actionRow: ["urgency"],
      },
      "root",
    );
    expect(ids(layout.spaceRow)).toEqual([["progress", "pending"], ["title"], ["icon"]]);
    expect(ids(layout.goalRow)).toEqual([["title"], [], []]);
    expect(ids(layout.actionRow)).toEqual([["title"], ["urgency"], []]);
    expect(layout.goalRow.hidden.map((item) => item.id)).toContain("type");
    expect(layout.actionRow.hidden.map((item) => item.id)).not.toContain("title");
  });

  it.each(["orchestratorRow", "spaceRow", "actionRow", "goalRow"] as const)(
    "round-trips movements, forms, spacers and height in %s",
    (kind: RowKind) => {
      const original = rowLayout({}, kind);
      const hidden = original.hidden[0]!;
      let next = moveSidebarRowToken(original, hidden.key, "bottom", 0);
      next = setSidebarRowTokenForm(next, "title", "wrap");
      next = insertSidebarRowSpacer(next, "bottom", 1).layout;
      next = insertSidebarRowSpacer(next, "bottom", 2).layout;
      next = setSidebarRowLineKept(next, "middle", true);
      const preferences = { root: ["spaces"], space: ["goals"] };
      const saved = saveRow(preferences, kind, next);
      const restored = rowLayout(JSON.parse(JSON.stringify(saved)), kind);
      expect(ids(restored)).toEqual(ids(next));
      expect(restored.keepLines).toEqual(["middle", "bottom"]);
      expect(findSidebarRowToken(restored, "title")?.token.form).toBe("wrap");
      expect(moveSidebarRowToken(restored, "title", "hidden", 0)).toBe(restored);
      expect(restored.bottom.slice(1, 3).map((token) => token.key)).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^spacer-/),
          expect.stringMatching(/^spacer-/),
        ]),
      );
      expect(restored.bottom[1]!.key).not.toBe(restored.bottom[2]!.key);
      expect(saveRow(saved, kind, original)).toEqual(preferences);
      expect(resetSections(saved)).toEqual(saveRow({}, kind, next));
    },
  );

  it("isolates native thread tokens and other row kinds even with corrupt preferences", () => {
    const thread = resolveSidebarRowLayout({ top: ["type", "urgency", "icon", "title"] });
    expect(ids(thread).flat()).not.toContain("type");
    expect(ids(thread).flat()).not.toContain("urgency");
    expect(ids(thread).flat()).not.toContain("icon");
    const action = rowLayout(
      { "actionRow.top": ["branch", "type:compact", "goals", "title:bad", "type:wide"] },
      "actionRow",
    );
    expect(action.top.map(({ id, form }) => [id, form])).toEqual([
      ["type", "compact"],
      ["title", "truncate"],
      ["space", "wide"],
      ["age", null],
    ]);
    expect(action.middle).toEqual([]);
    const stored = saveRow({ "spaceRow.top": ["working"] }, "actionRow", action);
    expect(rowLayout(stored, "actionRow")).toEqual(action);
    expect(saveRow(stored, "actionRow", rowLayout({}, "actionRow"))).toEqual({
      "spaceRow.top": ["working"],
    });
  });

  it("constrains native drop targets while allowing section visibility and independent scope ordering", () => {
    const root = sidebarLayout(
      { root: ["settled", "active", "spaces", "snoozed", "working", "pinned", "goals", "active"] },
      "root",
    );
    expect(root.sections).toEqual(["spaces", "pinned", "active", "snoozed", "working", "settled"]);
    expect(moveSection("root", root.sections, "active", 0)).toEqual(root.sections);
    expect(moveSection("root", root.sections, "settled", 1)).toEqual(root.sections);
    const hide = moveSection("root", root.sections, "working", null);
    expect(hide).not.toContain("working");
    const show = moveSection("root", hide, "working", 0);
    expect(show).toEqual(["spaces", "pinned", "active", "working", "snoozed", "settled"]);
    const defaults = moveSection(
      "root",
      moveSection("root", show, "actions", 0),
      "orchestrator",
      0,
    );
    expect(saveSections({ space: [] }, "root", defaults)).toEqual({ space: [] });
  });

  it("defaults the Orchestrator before Actions and respects saved layouts independently", () => {
    for (const scope of ["root", "space"] as const) {
      const { sections } = sidebarLayout({}, scope);
      expect(sections.slice(0, 2)).toEqual(["orchestrator", "actions"]);
      const hidden = moveSection(scope, sections, "orchestrator", null);
      const saved = saveSections({}, scope, hidden);
      expect(sidebarLayout(saved, scope).sections).toEqual(hidden);
      expect(sidebarLayout(saved, scope === "root" ? "space" : "root").sections[0]).toBe(
        "orchestrator",
      );
      expect(sidebarLayout(resetSections(saved), scope).sections).toEqual(sections);
    }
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
    expect(migrateTabScope({ ...storage, setItem: () => {} })).toBe("A");
    expect(map.get(old)).toBe("A");
    expect(migrateTabScope(storage)).toBe("A");
    expect(map.has(old)).toBe(false);
    expect(map.get(current)).toBe("A");
    map.set(old, "B");
    expect(migrateTabScope(storage)).toBe("A");
    expect(map.has(old)).toBe(false);
  });
});
