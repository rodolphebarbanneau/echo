import type { SidebarListItem, SidebarSection } from "../t3";

export type SidebarPreferences = Readonly<Record<string, readonly string[]>>;
export type SidebarPreset = "echo" | "classic" | "custom";
export type RowKind = "spaceRow" | "goalRow" | "actionRow";
export type SectionKind = "root" | "space";
export type LayoutKey = RowKind | SectionKind;

export function migrateSidebarPreferences(stored: SidebarPreferences): SidebarPreferences {
  if (!stored.home && !stored.homeThreads) return stored;
  const { home, homeThreads, ...next } = stored;
  return {
    ...(home ? { root: home } : {}),
    ...(homeThreads ? { rootThreads: homeThreads } : {}),
    ...next,
  };
}

const THREAD_SECTIONS = ["pinned", "active", "working", "snoozed", "settled"] as const;
export const OPTIONS = {
  root: ["actions", "spaces", ...THREAD_SECTIONS],
  space: ["actions", "goals", ...THREAD_SECTIONS],
  spaceRow: [
    "icon",
    "name",
    "goals",
    "progress",
    "pending",
    "working",
    "activity",
    "projects",
    "age",
  ],
  goalRow: ["name", "progress", "checks", "pending", "type", "status"],
  actionRow: ["type", "name", "space", "thread", "age", "urgency", "due"],
} as const;

export type Field = (typeof OPTIONS)[LayoutKey][number];
type Composition = Record<LayoutKey, readonly Field[]>;
const DEFAULTS: Composition = {
  root: OPTIONS.root,
  space: OPTIONS.space,
  spaceRow: ["icon", "name", "pending", "goals", "working", "progress"],
  goalRow: ["type", "progress", "name", "pending"],
  actionRow: ["space", "type", "age", "name", "thread", "due"],
};
const CLASSIC: Composition = {
  ...DEFAULTS,
  root: THREAD_SECTIONS,
  space: THREAD_SECTIONS,
};

export function sidebarPreset(stored: SidebarPreferences): SidebarPreset {
  const name = stored.preset?.[0];
  return name === "classic" || name === "custom" ? name : "echo";
}

/** Native drag boundaries need Pinned before Active, and pagination belongs at the end.
 * The Working and Snoozed shelves can exchange positions without changing drop semantics. */
function groupIndex(field: Field) {
  switch (field) {
    case "actions":
    case "spaces":
    case "goals":
      return 0;
    case "pinned":
      return 1;
    case "active":
      return 2;
    case "working":
    case "snoozed":
      return 3;
    case "settled":
      return 4;
    default:
      return 0;
  }
}

export function canSwap(key: LayoutKey, first: Field | undefined, second: Field | undefined) {
  if (!first || !second) return false;
  return (key !== "root" && key !== "space") || groupIndex(first) === groupIndex(second);
}

export function resolveFields(key: LayoutKey, stored: SidebarPreferences): readonly Field[] {
  const preset = sidebarPreset(stored);
  if (preset === "classic") return CLASSIC[key];
  const custom = stored[key];
  if (preset === "echo" || !custom) return DEFAULTS[key];
  const options: readonly Field[] = OPTIONS[key];
  const fields = [
    ...new Set(custom.filter((id): id is Field => options.some((value) => id === value))),
  ];
  if (key === "root" || key === "space") {
    return fields.sort((a, b) => groupIndex(a) - groupIndex(b));
  }
  if (!fields.includes("name")) fields.unshift("name");
  return fields;
}

export function sidebarLayout(stored: SidebarPreferences, scope: SectionKind) {
  const preset = sidebarPreset(stored);
  return {
    preset,
    activeDisclosure: preset !== "classic",
    sections: resolveFields(scope, stored),
    spaceRow: resolveFields("spaceRow", stored),
    goalRow: resolveFields("goalRow", stored),
    actionRow: resolveFields("actionRow", stored),
    showAll: preset !== "custom" || stored.rootThreads?.[0] !== "unassigned",
  };
}
export type SidebarLayout = ReturnType<typeof sidebarLayout>;

/** Split custom fields around the title without changing their order. A directly
 * adjacent pending count belongs on the title line. Empty lines take no space. */
export function cardLines(fields: readonly Field[]): Field[][] {
  const title = fields.indexOf("name");
  if (title < 0) return fields.length ? [fields.slice()] : [];
  const end = title + (fields[title + 1] === "pending" ? 2 : 1);
  const start = fields[title - 1] === "icon" ? title - 1 : title;
  return [fields.slice(0, start), fields.slice(start, end), fields.slice(end)].filter(
    (line) => line.length > 0,
  );
}

/** Switching presets never destroys a saved custom arrangement. Editing one starts
 * with the layout currently on screen, even when it came from Classic. */
export function editLayout(
  stored: SidebarPreferences,
  changes: SidebarPreferences,
): SidebarPreferences {
  const preset = sidebarPreset(stored);
  const old =
    preset === "custom" ? stored : preset === "classic" ? { ...CLASSIC, rootThreads: ["all"] } : {};
  return { ...old, ...changes, preset: ["custom"] };
}

function itemSection(item: SidebarListItem): SidebarSection {
  if (item.kind !== "marker") return item.section;
  switch (item.marker) {
    case "pinned-header":
      return "pinned";
    case "pinned-divider":
    case "active-placeholder":
      return "active";
    case "working-header":
      return "working";
    case "snoozed-header":
      return "snoozed";
    case "settled-header":
    case "settled-placeholder":
      return "settled";
  }
}

/** Order whole shelves as stable buckets. A native group header, hidden members and
 * its visible rows always move together; search still sees hidden sections. */
export function orderBySection<T>(
  sections: readonly Field[],
  items: readonly T[],
  sectionOf: (item: T) => SidebarSection | undefined,
): readonly T[] {
  if (THREAD_SECTIONS.every((section, i) => sections.at(i - THREAD_SECTIONS.length) === section)) {
    return items;
  }
  const buckets = new Map<Field, T[]>();
  for (const item of items) {
    const section = sectionOf(item);
    if (!section) continue;
    const bucket = buckets.get(section) ?? [];
    bucket.push(item);
    buckets.set(section, bucket);
  }
  return sections.flatMap((id) => buckets.get(id) ?? []);
}

export function orderItems(sections: readonly Field[], items: readonly SidebarListItem[]) {
  return orderBySection(sections, items, itemSection);
}
