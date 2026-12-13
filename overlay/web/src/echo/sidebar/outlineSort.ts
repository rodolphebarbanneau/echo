import type { SidebarListItem, resolveSidebarDropTarget } from "../t3";
import type { OutlineRow, Side } from "./outline";

export interface OutlineMove {
  source: string;
  target: string;
  side: Side;
}

type Row = Exclude<SidebarListItem, { kind: "marker" }>;

// Each Echo section is an independent ordered list. T3's single-shelf (pinned)
// order permits headings and loose cards to interleave, without a section divider.
// "pinned" here is a layout role only. Actual Space pins remain a hard boundary.
export function outlineItems(rows: readonly OutlineRow[], heading?: OutlineRow): Row[] {
  let block: OutlineRow | undefined;
  return rows.map((row) => {
    // T3 carries a heading's contiguous members. At the level being sorted,
    // a subgroup and all its descendants are members of the same block.
    if (block && row.depth > block.depth)
      return { kind: "thread", key: row.key, section: "pinned", group: block.key };
    block = undefined;
    if (row.group) {
      if (heading && heading.parent === row.parent) block = row;
      return {
        kind: "group",
        key: row.key,
        group: row.key,
        section: "pinned",
        ...(row.group.collapsed ? { collapsed: true } : {}),
      };
    }
    return {
      kind: "thread",
      key: row.key,
      section: "pinned",
      ...(row.parent ? { group: row.parent } : {}),
    };
  });
}

// Persist the same slot T3 projected. Anchor to a sibling rather than replacing
// the list with the visible order, which would discard collapsed or snoozed rows.
export function outlineSlot(
  rows: ReadonlyMap<string, OutlineRow>,
  source: OutlineRow,
  slot: Pick<NonNullable<ReturnType<typeof resolveSidebarDropTarget>>, "rows" | "group" | "stays">,
  over: string,
): OutlineMove | null {
  if (slot.stays) return null;
  const index = slot.rows.indexOf(source.key);
  if (index < 0) return null;
  let after = index + 1;
  if (source.group) {
    while ((rows.get(slot.rows[after]!)?.depth ?? 0) > source.depth) after++;
  }
  const next = rows.get(slot.rows[after]!);
  let prev = rows.get(slot.rows[index - 1]!);
  // A heading changes order only among its siblings. A card at the boundary
  // between nested groups takes the depth of the following sibling.
  const parent = source.group ? source.parent : (slot.group ?? next?.parent ?? null);
  while (prev && prev.key !== parent && prev.parent !== parent) {
    prev = prev.parent ? rows.get(prev.parent) : undefined;
  }
  // Use the crossed sibling as the anchor. Its neighbor may be a Space on
  // the other side of a pin boundary, or separated by a retained snoozed item.
  if (prev && prev.parent === parent && slot.rows.indexOf(over) < index)
    return { source: source.key, target: prev.key, side: "after" };
  if (next && next.parent === parent)
    return { source: source.key, target: next.key, side: "before" };
  if (!prev) return null;
  return { source: source.key, target: prev.key, side: prev.key === parent ? "inside" : "after" };
}
