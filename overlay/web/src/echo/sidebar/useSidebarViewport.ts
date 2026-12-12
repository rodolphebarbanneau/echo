import { useLayoutEffect, useRef, type RefObject } from "react";

/** Search replaces the list. Keep the viewport position for each workspace
 * independently of the shorter results page, even across a detail visit. */
export function useSidebarViewport(
  content: RefObject<HTMLElement | null>,
  scopeKey: string,
  searching: boolean,
) {
  const positions = useRef(new Map<string, number>());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restore and track the native scroll viewport when switching lists
  useLayoutEffect(() => {
    const viewport = content.current?.closest("[data-slot=scroll-area-viewport]");
    if (!viewport) return;
    const key = JSON.stringify([scopeKey, searching]);
    const remember = () => positions.current.set(key, viewport.scrollTop);
    const saved = positions.current.get(key);
    if (saved !== undefined) viewport.scrollTop = saved;
    else if (searching) viewport.scrollTop = 0;
    viewport.addEventListener("scroll", remember, { passive: true });
    return () => viewport.removeEventListener("scroll", remember);
  }, [content, scopeKey, searching]);
}
