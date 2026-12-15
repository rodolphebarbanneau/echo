import {
  resolveSidebarRowLayout,
  storedSidebarRowLayout,
  type SidebarCardField,
  type SidebarRowLayout,
  type SidebarRowLine,
  type SidebarRowVisibleLine,
} from "@t3tools/client-runtime/thread-row-layout";
import type { SidebarListItem, SidebarSection } from "../t3";

export type SidebarPreferences = Readonly<Record<string, readonly string[]>>;
export type RowKind = "orchestratorRow" | "spaceRow" | "goalRow" | "actionRow";
export type SectionKind = "root" | "space";
type CardItem = SidebarCardField | "title" | "spacer";
type CardDefaults = Readonly<Record<SidebarRowLine, readonly CardItem[]>>;
export const ROW_DEFAULTS: Readonly<Record<RowKind, CardDefaults>> = {
  orchestratorRow: {
    top: ["icon", "title", "spacer", "status", "pending"],
    middle: ["goals", "spacer", "working"],
    bottom: [],
    hidden: ["space", "age"],
  },
  spaceRow: {
    top: ["icon", "title", "spacer", "status", "pending"],
    middle: ["goals", "working", "progress"],
    bottom: [],
    hidden: ["activity", "projects", "age"],
  },
  actionRow: {
    top: ["space", "spacer", "type", "age"],
    middle: ["title"],
    bottom: ["thread", "spacer", "due"],
    hidden: ["urgency"],
  },
  goalRow: {
    top: ["type", "spacer", "progress"],
    middle: ["title", "spacer", "pending"],
    bottom: [],
    hidden: ["checks", "status"],
  },
};
const LEGACY_ROWS = ["spaceRow", "actionRow", "goalRow"] as const;
export const LINES = [
  "top",
  "middle",
  "bottom",
] as const satisfies readonly SidebarRowVisibleLine[];
const ROW_KEYS = [...LINES, "hidden", "keep"] as const;
const THREAD_SECTIONS = ["pinned", "active", "working", "snoozed", "settled"] as const;
export const SECTIONS = {
  root: ["orchestrator", "actions", "spaces", ...THREAD_SECTIONS],
  space: ["orchestrator", "actions", "goals", ...THREAD_SECTIONS],
} as const;
export type Field = (typeof SECTIONS)[SectionKind][number];

/** Native drag boundaries need Pinned before Active, and pagination belongs at the end.
 * The Working and Snoozed shelves can exchange positions without changing drop semantics. */
function groupIndex(field: Field) {
  switch (field) {
    case "orchestrator":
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
  }
}

export function orderedSections(scope: SectionKind, values: readonly string[]): readonly Field[] {
  const options: readonly Field[] = SECTIONS[scope];
  const known = values.filter((id): id is Field => options.some((option) => option === id));
  return [...new Set(known)].sort((a, b) => groupIndex(a) - groupIndex(b));
}

export function moveSection(
  scope: SectionKind,
  visible: readonly Field[],
  field: Field,
  index: number | null,
) {
  const next = visible.filter((id) => id !== field);
  if (index !== null) next.splice(Math.max(0, index), 0, field);
  return orderedSections(scope, next);
}

export function saveSections(
  stored: SidebarPreferences,
  scope: SectionKind,
  sections: readonly Field[],
): SidebarPreferences {
  const next = { ...stored };
  if (sections.join() === SECTIONS[scope].join()) delete next[scope];
  else next[scope] = sections;
  return next;
}

export function resetSections(stored: SidebarPreferences): SidebarPreferences {
  const next = { ...stored };
  for (const key of ["root", "space", "rootThreads", "activeHeader"]) delete next[key];
  return next;
}

// The device setting remains a flat record of string arrays, like the native thread
// setting. Namespacing the lines keeps each editor independently resettable.
export function rowLayout(stored: SidebarPreferences, kind: RowKind) {
  const lines = Object.fromEntries(ROW_KEYS.map((key) => [key, stored[kind + "." + key] ?? []]));
  return resolveSidebarRowLayout(lines, ROW_DEFAULTS[kind]);
}

export function saveRow(
  stored: SidebarPreferences,
  kind: RowKind,
  layout: SidebarRowLayout,
): SidebarPreferences {
  const next = { ...stored };
  const lines = storedSidebarRowLayout(layout, ROW_DEFAULTS[kind]);
  for (const key of ROW_KEYS) {
    const id = kind + "." + key;
    if (lines[key]) next[id] = lines[key];
    else delete next[id];
  }
  return next;
}

// Single-list row preferences infer line breaks around the title. Preserve
// those boundaries once. Later changes in available metadata never move a field.
function migrateRow(kind: RowKind, fields: readonly string[]) {
  const options = Object.values(ROW_DEFAULTS[kind])
    .flat()
    .filter((id) => id !== "spacer");
  const values = fields.map((id) => (id === "name" ? "title" : id));
  const visible = [...new Set(values.filter((value) => options.some((id) => id === value)))];
  if (!visible.includes("title")) visible.unshift("title");
  const title = visible.indexOf("title");
  const start = visible[title - 1] === "icon" ? title - 1 : title;
  const end = title + (visible[title + 1] === "pending" ? 2 : 1);
  const lines = [visible.slice(0, start), visible.slice(start, end), visible.slice(end)].filter(
    (line) => line.length > 0,
  );
  for (const line of lines) {
    const split = line.indexOf("title") + 1;
    if (split > 0 && line[split] === "pending") line.splice(split, 0, "spacer");
    else if (line[0] === "space" || line[0] === "thread" || line[0] === "type") {
      if (line.length > 1) line.splice(1, 0, "spacer");
    } else if (line.at(-1) === "age" && line.length > 1) line.splice(-1, 0, "spacer");
  }
  return resolveSidebarRowLayout(
    {
      top: lines[0] ?? [],
      middle: lines[1] ?? [],
      bottom: lines[2] ?? [],
      hidden: options.filter((id) => !visible.includes(id)),
    },
    ROW_DEFAULTS[kind],
  );
}

export function migrateSidebarPreferences(stored: SidebarPreferences): SidebarPreferences {
  if (
    !stored.home &&
    !stored.homeThreads &&
    !stored.preset &&
    !LEGACY_ROWS.some((key) => stored[key])
  ) {
    return stored;
  }
  // Old presets masked saved fields. Migrate what the user actually saw.
  const preset = stored.preset?.[0];
  const next = { ...stored };
  for (const key of ["preset", "home", "homeThreads", ...LEGACY_ROWS]) delete next[key];
  if (preset === "classic") {
    return {
      ...resetSections(next),
      root: THREAD_SECTIONS,
      space: THREAD_SECTIONS,
      activeHeader: ["hidden"],
    };
  }
  if (preset === "echo") return resetSections(next);
  const root = stored.root ?? stored.home;
  if (root) next.root = root;
  if ((stored.rootThreads ?? stored.homeThreads)?.[0] === "unassigned")
    next.rootThreads = ["unassigned"];
  else delete next.rootThreads;
  let result: SidebarPreferences = next;
  for (const key of LEGACY_ROWS) {
    const fields = stored[key];
    if (fields) result = saveRow(result, key, migrateRow(key, fields));
  }
  return result;
}

export function sidebarLayout(stored: SidebarPreferences, scope: SectionKind) {
  const prefs = migrateSidebarPreferences(stored);
  return {
    activeDisclosure: prefs.activeHeader?.[0] !== "hidden",
    sections: orderedSections(scope, prefs[scope] ?? SECTIONS[scope]),
    orchestratorRow: rowLayout(prefs, "orchestratorRow"),
    spaceRow: rowLayout(prefs, "spaceRow"),
    goalRow: rowLayout(prefs, "goalRow"),
    actionRow: rowLayout(prefs, "actionRow"),
    showAll: prefs.rootThreads?.[0] !== "unassigned",
  };
}
export type SidebarLayout = ReturnType<typeof sidebarLayout>;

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
