/** Device-local presentation only. Never change a Goal status, Action owner or Space membership. */
export interface SidebarGroup {
  readonly id: string;
  readonly name: string;
  readonly collapsed: boolean;
  readonly children: Outline;
}
export type Entry = string | SidebarGroup;
export type Outline = readonly Entry[];
export type Side = "before" | "after" | "inside";
export const entryId = (row: Entry) => (typeof row === "string" ? row : row.id);
export const groupDepthLimit = 4;

export function decodeOutline(value: unknown): Outline {
  const seen = new Set<string>();
  function visit(rows: unknown, depth: number): Entry[] {
    const result: Entry[] = [];
    if (!Array.isArray(rows)) return result;
    for (const row of rows) {
      if (typeof row === "string" && row.trim() && !row.startsWith("group:") && !seen.has(row)) {
        seen.add(row);
        result.push(row);
      } else if (
        row &&
        typeof row === "object" &&
        depth < groupDepthLimit &&
        typeof row.id === "string" &&
        row.id.startsWith("group:") &&
        row.id.slice(6).trim() &&
        !seen.has(row.id) &&
        typeof row.name === "string" &&
        row.name.trim()
      ) {
        seen.add(row.id);
        const children = visit(row.children, depth + 1);
        if (children.length)
          result.push({
            id: row.id,
            name: row.name.trim().slice(0, 80),
            collapsed: row.collapsed === true,
            children,
          });
      }
    }
    return result;
  }
  return visit(value, 0);
}

export function leafIds(tree: Outline): string[] {
  return tree.flatMap((row) => (typeof row === "string" ? [row] : leafIds(row.children)));
}

/** Older clients saved a separate outline and disclosure for paused goals. */
export function goalsScopeForPaused(scope: string): string | null {
  try {
    const parts: unknown = JSON.parse(scope);
    if (Array.isArray(parts) && parts.length === 3 && parts[2] === "paused") {
      return JSON.stringify([parts[0], parts[1], "goals"]);
    }
  } catch {
    // Ignore a malformed scope without losing the rest of the sidebar.
  }
  return null;
}

/** Combine both trees on read. The next local save writes only the unified scope. */
export function mergePausedGoalOutlines(outlines: Map<string, Outline>) {
  for (const [scope, paused] of outlines) {
    const target = goalsScopeForPaused(scope);
    if (!target) continue;
    const goals = outlines.get(target) ?? [];
    // An item may have changed status since the last edit in either section.
    // Prefer a group over a loose duplicate, then the main Goals placement.
    const grouped = new Set(leafIds(paused.filter((row) => typeof row !== "string")));
    const kept = goals.filter((row) => typeof row !== "string" || !grouped.has(row));
    outlines.set(target, decodeOutline([...kept, ...paused]));
    outlines.delete(scope);
  }
}

export function filterOutline(tree: Outline, keep: (id: string) => boolean): Outline {
  const result: Entry[] = [];
  for (const row of tree) {
    if (typeof row === "string") {
      if (keep(row)) result.push(row);
    } else {
      const children = filterOutline(row.children, keep);
      if (children.length) result.push({ ...row, children });
    }
  }
  return result;
}

/** Preserve the user's order, inserting new arrivals before their next ranked
 * neighbor. A new item never joins a group implicitly. */
export function reconcileOutline(
  saved: Outline,
  ids: readonly string[],
  pinned?: ReadonlySet<string>,
): Outline {
  if (!saved.length) return ids;
  const live = new Set(ids);
  const tree = filterOutline(saved, (id) => live.has(id));
  const owner = new Map<string, string>();
  for (const row of tree) for (const id of leafIds([row])) owner.set(id, entryId(row));
  const additions = new Map<string | null, string[]>();
  let next: string | null = null;
  for (let i = ids.length - 1; i >= 0; i--) {
    const id = ids[i]!;
    const known = owner.get(id);
    if (known) next = known;
    else {
      const bucket = additions.get(next) ?? [];
      bucket.push(id);
      additions.set(next, bucket);
    }
  }
  const result: Entry[] = [];
  for (const row of tree) result.push(...(additions.get(entryId(row)) ?? []).reverse(), row);
  result.push(...(additions.get(null) ?? []).reverse());
  if (!pinned?.size) return result;
  // Like native pinned thread groups, elevate the group and list its pinned
  // members first. Pinning never removes a Space from its Orbit cluster.
  const pins = pinned;
  function partition(rows: Outline): Entry[] {
    const top: Entry[] = [];
    const rest: Entry[] = [];
    for (const row of rows) {
      if (typeof row === "string") {
        (pins.has(row) ? top : rest).push(row);
      } else {
        const children = partition(row.children);
        const list = pins.has(leafIds(children)[0]!) ? top : rest;
        list.push({ ...row, children });
      }
    }
    return [...top, ...rest];
  }
  return partition(result);
}

export interface OutlineRow {
  readonly key: string;
  readonly group: SidebarGroup | null;
  readonly parent: string | null;
  readonly depth: number;
  readonly count: number;
  readonly ordinal: number;
}

/** Like T3 threads, the selected row stays reachable under a collapsed group. */
export function visibleOutline(tree: Outline, selected: string | null, searching = false) {
  const result: OutlineRow[] = [];
  let ordinal = 0;
  function walk(rows: Outline, parent: string | null, depth: number, hidden: boolean) {
    for (const row of rows) {
      if (typeof row === "string") {
        ordinal++;
        if (!hidden || row === selected)
          result.push({ key: row, group: null, parent, depth, count: 1, ordinal });
      } else {
        const members = leafIds(row.children);
        if (!hidden || (selected && members.includes(selected)))
          result.push({ key: row.id, group: row, parent, depth, count: members.length, ordinal });
        walk(row.children, row.id, depth + 1, hidden || (row.collapsed && !searching));
      }
    }
  }
  walk(tree, null, 0, false);
  return result;
}

export function locate(
  tree: Outline,
  key: string,
  depth = 0,
): { row: Entry; depth: number; siblings: Outline; index: number } | null {
  for (const [index, row] of tree.entries()) {
    if (entryId(row) === key) return { row, depth, siblings: tree, index };
    if (typeof row !== "string") {
      const match = locate(row.children, key, depth + 1);
      if (match) return match;
    }
  }
  return null;
}

export function groupHeight(row: Entry): number {
  return typeof row === "string" ? 0 : 1 + Math.max(0, ...row.children.map(groupHeight));
}

export function replaceEntry(tree: Outline, key: string, edit: (row: Entry) => Outline): Outline {
  const result: Entry[] = [];
  for (const row of tree) {
    if (entryId(row) === key) result.push(...edit(row));
    else if (typeof row === "string") result.push(row);
    else {
      const children = replaceEntry(row.children, key, edit);
      if (children.length) result.push({ ...row, children });
    }
  }
  return result;
}

export function moveEntry(
  tree: Outline,
  source: string,
  target: string,
  side: Side,
  group?: { id: string; name: string },
): Outline {
  const from = locate(tree, source);
  const to = locate(tree, target);
  if (!from || !to || source === target || locate([from.row], target)) return tree;
  const nesting = side === "inside";
  if (to.depth + groupHeight(from.row) + Number(nesting) > groupDepthLimit) return tree;
  if (nesting && typeof to.row === "string" && !group) return tree;
  // Insert before pruning an empty parent so dragging its only child out
  // immediately above/below that parent remains a valid operation.
  const relocate = (rows: Outline): Entry[] => {
    const result: Entry[] = [];
    for (const row of rows) {
      if (entryId(row) === source) continue;
      const match = entryId(row) === target;
      if (match && side === "before") result.push(from.row);
      if (typeof row === "string") {
        if (match && nesting && group)
          result.push({ ...group, collapsed: false, children: [row, from.row] });
        else result.push(row);
      } else {
        const children = relocate(row.children);
        if (match && nesting) {
          // A collapsed T3 heading accepts the drop just below the heading,
          // ahead of its hidden members, without opening the whole group.
          if (row.collapsed) children.unshift(from.row);
          else children.push(from.row);
        }
        if (children.length) result.push({ ...row, children });
      }
      if (match && side === "after") result.push(from.row);
    }
    return result;
  };
  return relocate(tree);
}

export function swapSiblings(tree: Outline, first: string, second: string): Outline {
  const a = locate(tree, first);
  const b = locate(tree, second);
  if (!a || !b || a.siblings !== b.siblings) return tree;
  const swap = (rows: Outline): Outline =>
    rows.map((row) => {
      if (row === a.row) return b.row;
      if (row === b.row) return a.row;
      return typeof row === "string" ? row : { ...row, children: swap(row.children) };
    });
  return swap(tree);
}
