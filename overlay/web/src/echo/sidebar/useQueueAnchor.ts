import { useInsertionEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { survivingAnchor, type QueueAnchor } from "./queueAnchor";

export interface QueueAnchorHandle {
  readonly ref: RefObject<HTMLElement | null>;
  /** Safe to call from event handlers (e.g. header toggle) to seed the initial virtual window. */
  readonly peekAnchorIndex: (order: readonly string[]) => number | null;
}

/** Measure against the shared native viewport. Absolute scrollTop alone cannot survive
 * incoming cards, variable heights or removal of the row currently under the header. */
export function useQueueAnchor(
  key: string,
  order: readonly string[] | undefined,
  expanded: boolean,
  selectedAction: string | null | undefined,
  arrangement: readonly unknown[],
  onScrollRestored?: () => void,
): QueueAnchorHandle {
  const section = useRef<HTMLElement>(null);
  const latestOnRestored = useRef(onScrollRestored);
  useInsertionEffect(() => {
    latestOnRestored.current = onScrollRestored;
  });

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
      if (row.top < top) {
        viewport.scrollTop += row.top - top;
        latestOnRestored.current?.();
      } else if (row.bottom > bounds.bottom) {
        viewport.scrollTop += row.bottom - bounds.bottom + 2;
        latestOnRestored.current?.();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [selectedAction]);

  const saved = useRef(new Map<string, QueueAnchor>());
  const previous = useRef<{
    key: string;
    expanded: boolean;
    order: readonly string[];
    arrangement: readonly unknown[];
  } | null>(null);

  useLayoutEffect(() => {
    const node = section.current;
    const viewport = node?.closest("[data-slot=scroll-area-viewport]");
    const header = node?.firstElementChild;
    if (!node || !viewport || !header || !order) return;
    const list = node.querySelector<HTMLElement>("[data-echo-outline]");
    const cards = list?.querySelectorAll<HTMLElement>(":scope > li:not([inert])");
    const before = previous.current;
    previous.current = { key, expanded, order, arrangement };
    if (!expanded) {
      if (before?.expanded && before.key === key) {
        const viewTop = viewport.getBoundingClientRect().top;
        const startTop = node.getBoundingClientRect().top;
        if (startTop < viewTop) viewport.scrollTop += startTop - viewTop;
      }
      return;
    }
    if (!list || !cards?.length) return;
    const activeNode = node;
    const activeViewport = viewport;
    const activeHeader = header;
    const activeList = list;
    const activeCards = cards;
    const activeOrder = order;
    // Ignore temporary transforms during native list motion. Anchor to the
    // committed layout and let a manual drag own the scroll position on release.
    const anchor = saved.current.get(key);
    if (
      anchor &&
      before?.key === key &&
      before.arrangement === arrangement &&
      (!before.expanded ||
        before.order.length !== activeOrder.length ||
        before.order.some((id, i) => activeOrder[i] !== id))
    ) {
      const index = survivingAnchor(anchor, activeOrder);
      const target = index === null ? null : activeCards.item(index);
      if (target) {
        const viewTop = activeViewport.getBoundingClientRect().top;
        const contentEdge = viewTop + activeHeader.getBoundingClientRect().height;
        const targetTop = activeList.getBoundingClientRect().top + target.offsetTop;
        activeViewport.scrollTop += targetTop - contentEdge - anchor.offset;
        latestOnRestored.current?.();
      }
    }
    function remember() {
      if (!activeNode.isConnected) return;
      const viewTop = activeViewport.getBoundingClientRect().top;
      const nodeRect = activeNode.getBoundingClientRect();
      if (nodeRect.top > viewTop + 1) {
        saved.current.delete(key);
        return;
      }
      const edge = viewTop + activeHeader.getBoundingClientRect().height;
      if (nodeRect.bottom <= edge) {
        saved.current.delete(key);
        return;
      }
      const listTop = activeList.getBoundingClientRect().top;
      const relativeEdge = edge - listTop;
      let low = 0;
      let high = activeCards.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        const card = activeCards[mid]!;
        if (card.offsetTop + card.offsetHeight <= relativeEdge) low = mid + 1;
        else high = mid;
      }
      const row = activeCards.item(low);
      if (row) {
        saved.current.set(key, {
          order: activeOrder,
          index: low,
          offset: row.offsetTop - relativeEdge,
        });
      }
    }
    remember();
    activeViewport.addEventListener("scroll", remember, { passive: true });
    return () => activeViewport.removeEventListener("scroll", remember);
  }, [key, expanded, order, arrangement]);

  return {
    ref: section,
    peekAnchorIndex: (nextOrder) => {
      const anchor = saved.current.get(key);
      return anchor ? survivingAnchor(anchor, nextOrder) : null;
    },
  };
}
