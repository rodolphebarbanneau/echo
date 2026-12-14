import type { SpaceId } from "@echo/contracts";
import { ORBIT_LOOSE_SPACE_ID, type OrbitCluster, type OrbitPlace } from "../orbit/orbitTypes";
import {
  entryId,
  filterOutline,
  leafIds,
  locate,
  replaceEntry,
  type Entry,
  type Outline,
  type SidebarGroup,
} from "../sidebar/outline";

export const sidebarOutlineKey = "echo.sidebar.outlines.v1";
export const spaceGroupKey = (id: string) => "group:" + id;
export const unitId = (row: Entry) =>
  typeof row === "string" ? row : row.id.slice("group:".length);
export const clusterScope = (id: string) => "cluster:" + id;
export const isSpaceScope = (scope: string) => {
  try {
    const parts: unknown = JSON.parse(scope);
    return Array.isArray(parts) && parts[2] === "spaces";
  } catch {
    return false;
  }
};

type Places = Readonly<Record<string, Readonly<Record<string, OrbitPlace>>>>;
type Orders = Readonly<Record<string, readonly string[]>>;

// A sidebar group owns the saved Space membership and nesting. Its Orbit cluster
// is the same group projected onto the canvas with position and parent ID.
export function spaceClusters(tree: Outline, places: Places): OrbitCluster[] {
  const result: OrbitCluster[] = [];
  function visit(rows: Outline, parentId?: string) {
    for (const row of rows) {
      if (typeof row === "string") continue;
      const id = unitId(row);
      const place = places[parentId ? clusterScope(parentId) : "root"]?.[id];
      result.push({
        id,
        name: row.name,
        spaces: leafIds(row.children) as SpaceId[],
        ...(parentId ? { parentId } : {}),
        ...(place ? { at: { x: place.x, y: place.y }, t: place.t } : {}),
      });
      visit(row.children, id);
    }
  }
  visit(tree);
  return result;
}

// Adopt non-conflicting Orbit groups once. If both views already grouped
// the same Spaces, retain the Orbit id (links and positions) and sidebar name,
// nesting, collapse state and order. Explicit sidebar membership wins a conflict.
export function mergeSpaceGroups(sidebar: Outline, clusters: readonly OrbitCluster[]): Outline {
  let tree = sidebar;
  const assigned = new Set(
    tree.flatMap((row) => (typeof row === "string" ? [] : leafIds(row.children))),
  );
  for (const cluster of clusters) {
    const id = spaceGroupKey(cluster.id);
    if (locate(tree, id)) continue;
    const available = cluster.spaces.filter((space) => !assigned.has(space));
    if (!available.length) {
      const match = spaceClusters(tree, {}).find(
        (item) =>
          item.spaces.length === cluster.spaces.length &&
          item.spaces.every((s) => cluster.spaces.includes(s)),
      );
      if (match)
        tree = replaceEntry(tree, spaceGroupKey(match.id), (row) =>
          typeof row === "string" ? [row] : [{ ...row, id }],
        );
      continue;
    }
    const group: SidebarGroup = {
      id,
      name: cluster.name.slice(0, 80),
      children: available,
      collapsed: false,
    };
    const position = tree.findIndex(
      (row) => typeof row === "string" && available.includes(row as SpaceId),
    );
    tree = tree.filter((row) => typeof row !== "string" || !available.includes(row as SpaceId));
    tree = tree.toSpliced(position < 0 ? tree.length : position, 0, group);
    for (const space of available) assigned.add(space);
  }
  return tree;
}

function editScope(tree: Outline, scope: string, edit: (rows: Outline) => Outline): Outline {
  if (scope === "root") return edit(tree);
  if (!scope.startsWith("cluster:")) return tree;
  return replaceEntry(tree, spaceGroupKey(scope.slice("cluster:".length)), (group) =>
    typeof group === "string" ? [group] : [{ ...group, children: edit(group.children) }],
  );
}

export function reorderSpaceUnits(tree: Outline, scope: string, ids: readonly string[]): Outline {
  const ranks = new Map(ids.map((id, i) => [id, i]));
  return editScope(tree, scope, (rows) => {
    // An Orbit page may show only part of a group. Keep off-page and archived slots.
    const shown = rows
      .filter((row) => ranks.has(unitId(row)))
      .sort((a, b) => ranks.get(unitId(a))! - ranks.get(unitId(b))!);
    let i = 0;
    return rows.map((row) => (ranks.has(unitId(row)) ? shown[i++]! : row));
  });
}

export function spaceOrders(tree: Outline, previous: Orders): Orders {
  const result: Record<string, readonly string[]> = {};
  function visit(rows: Outline, scope: string) {
    const units = rows.map(unitId);
    const loose = previous[scope]?.indexOf(ORBIT_LOOSE_SPACE_ID) ?? -1;
    if (loose >= 0) units.splice(loose, 0, ORBIT_LOOSE_SPACE_ID);
    if (units.length) result[scope] = units;
    for (const row of rows)
      if (typeof row !== "string") visit(row.children, clusterScope(unitId(row)));
  }
  visit(tree, "root");
  return result;
}

// Insert before pruning the source. Otherwise moving the last member of a
// group within that group would delete its own destination.
export function putSpaceUnit(
  tree: Outline,
  scope: string,
  unit: Entry,
  beforeSpaceId?: SpaceId,
): Outline {
  const ids = new Set(leafIds([unit]));
  const key = entryId(unit);
  const target = scope === "root" ? null : spaceGroupKey(scope.slice("cluster:".length));
  if (target && !locate(tree, target)) return tree;
  function visit(rows: Outline, parent: string | null): Outline {
    const result: Entry[] = [];
    let first = -1;
    for (const row of rows) {
      if (typeof row === "string") {
        if (!ids.has(row)) result.push(row);
        else if (first < 0) first = result.length;
      } else {
        const children = visit(row.children, row.id);
        if (children.length) result.push({ ...row, children });
      }
    }
    if (parent === target) {
      // Orbit omits archived Spaces and flattens subgroups. Anchor to the
      // visible neighbor's entire sibling unit after removing the dragged Space.
      const before = beforeSpaceId
        ? result.findIndex((row) => leafIds([row]).includes(beforeSpaceId))
        : -1;
      const fallback = typeof unit !== "string" && first >= 0 ? first : result.length;
      result.splice(before >= 0 ? before : fallback, 0, unit);
    }
    return result;
  }
  if (key === target) return tree;
  return visit(tree, null);
}

export function removeGroupedSpace(tree: Outline, id: string, spaceId: SpaceId): Outline {
  const key = spaceGroupKey(id);
  const target = locate(tree, key)?.row;
  if (!target || typeof target === "string" || !locate(target.children, spaceId)) return tree;
  const children = filterOutline(target.children, (key) => key !== spaceId);
  return replaceEntry(tree, key, () =>
    children.length ? [{ ...target, children }, spaceId] : [spaceId],
  );
}
