import { arrayMove } from "@dnd-kit/sortable";

export const DETAIL_IDS = [
  "orchestrator",
  "workers",
  "actions",
  "goals",
  "sideChats",
  "tasks",
  "usage",
  "context",
  "automation",
] as const;
export type DetailId = (typeof DETAIL_IDS)[number];
export type DetailsSettings = Readonly<Record<string, readonly string[]>>;

function known(key: string): key is DetailId {
  return DETAIL_IDS.some((id) => id === key);
}

// Like T3's thread details, retain customized order when an item is hidden or
// temporarily unavailable. New items follow their nearest default neighbor.
export function detailsLayout(stored: DetailsSettings) {
  const order = [...new Set((stored.order ?? []).filter(known))];
  for (const [index, id] of DETAIL_IDS.entries()) {
    if (order.includes(id)) continue;
    const previous = DETAIL_IDS[index - 1];
    order.splice(previous ? order.indexOf(previous) + 1 : 0, 0, id);
  }
  return { order, hidden: new Set((stored.hidden ?? []).filter(known)) };
}

export function editDetails(
  stored: DetailsSettings,
  edit: { id: DetailId; visible: boolean } | { from: string; to: string },
): DetailsSettings {
  const { order, hidden } = detailsLayout(stored);
  let next = order;
  if ("visible" in edit) {
    if (edit.visible) hidden.delete(edit.id);
    else hidden.add(edit.id);
  } else if (known(edit.from) && known(edit.to)) {
    next = arrayMove(order, order.indexOf(edit.from), order.indexOf(edit.to));
  }
  return {
    ...(next.some((id, i) => DETAIL_IDS[i] !== id) ? { order: next } : {}),
    ...(hidden.size ? { hidden: [...hidden] } : {}),
  };
}
