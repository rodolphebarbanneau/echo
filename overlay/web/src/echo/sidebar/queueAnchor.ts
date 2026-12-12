export interface QueueAnchor {
  readonly order: readonly string[];
  readonly index: number;
  readonly offset: number;
}

/** Preserve the decision being read, then its nearest surviving successor or predecessor. */
export function survivingAnchor(anchor: QueueAnchor, order: readonly string[]) {
  const current = new Map(order.map((id, index) => [id, index]));
  for (let i = anchor.index; i < anchor.order.length; i++) {
    const next = current.get(anchor.order[i]!);
    if (next !== undefined) return next;
  }
  for (let i = anchor.index - 1; i >= 0; i--) {
    const previous = current.get(anchor.order[i]!);
    if (previous !== undefined) return previous;
  }
  return null;
}
