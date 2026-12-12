import { useLayoutEffect, useRef } from "react";
import { survivingAnchor, type QueueAnchor } from "./queueAnchor";

/** Measure against the shared native viewport. Absolute scrollTop alone cannot survive
 * incoming cards, variable heights or removal of the row currently under the header. */
export function useQueueAnchor(
  key: string,
  order: readonly string[] | undefined,
  expanded: boolean,
  selectedAction: string | null | undefined,
) {
  const section = useRef<HTMLElement>(null);
  // Follow explicit navigation once. New feed entries and unrelated renders must
  // never drag someone reading older cards back to the currently open decision.
  useLayoutEffect(() => {
    if (!selectedAction) return;
    const node = section.current;
    const viewport = node?.closest("[data-slot=scroll-area-viewport]");
    if (!node || !viewport) return;
    const frame = requestAnimationFrame(() => {
      const button = node.querySelector('[aria-current="page"]');
      const header = node.firstElementChild;
      if (!button || !header) return;
      const row = button.getBoundingClientRect();
      const bounds = viewport.getBoundingClientRect();
      const top = bounds.top + header.getBoundingClientRect().height + 2;
      if (row.top < top) viewport.scrollTop += row.top - top;
      else if (row.bottom > bounds.bottom) viewport.scrollTop += row.bottom - bounds.bottom + 2;
    });
    return () => cancelAnimationFrame(frame);
  }, [selectedAction]);
  const saved = useRef(new Map<string, QueueAnchor>());
  const previous = useRef<{ key: string; expanded: boolean; order: readonly string[] } | null>(
    null,
  );
  useLayoutEffect(() => {
    const node = section.current;
    const viewport = node?.closest("[data-slot=scroll-area-viewport]");
    const header = node?.firstElementChild;
    if (!node || !viewport || !header || !order) return;
    const cards = node.lastElementChild?.children;
    const before = previous.current;
    previous.current = { key, expanded, order };
    const top = () => viewport.getBoundingClientRect().top;
    const start = () => node.getBoundingClientRect().top;
    const contentTop = () => top() + header.getBoundingClientRect().height;
    if (!expanded) {
      if (before?.expanded && before.key === key && start() < top())
        viewport.scrollTop += start() - top();
      return;
    }
    if (!cards?.length) return;
    const anchor = saved.current.get(key);
    if (
      anchor &&
      before?.key === key &&
      (!before.expanded ||
        before.order.length !== order.length ||
        before.order.some((id, i) => order[i] !== id))
    ) {
      const index = survivingAnchor(anchor, order);
      const target = index === null ? null : cards.item(index);
      if (target)
        viewport.scrollTop += target.getBoundingClientRect().top - contentTop() - anchor.offset;
    }
    function remember() {
      if (!node || !cards?.length || !node.isConnected) return;
      const edge = contentTop();
      if (start() > top() + 1 || node.getBoundingClientRect().bottom <= edge) {
        saved.current.delete(key);
        return;
      }
      let low = 0;
      let high = cards.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (cards[mid]!.getBoundingClientRect().bottom <= edge) low = mid + 1;
        else high = mid;
      }
      const row = cards.item(low);
      if (row && order)
        saved.current.set(key, {
          order,
          index: low,
          offset: row.getBoundingClientRect().top - edge,
        });
    }
    remember();
    viewport.addEventListener("scroll", remember, { passive: true });
    return () => viewport.removeEventListener("scroll", remember);
  }, [key, expanded, order]);
  return section;
}
