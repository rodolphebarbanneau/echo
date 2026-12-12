import { useLayoutEffect, useRef, type PointerEvent } from "react";
import { SidebarPointerSensor } from "../t3";
import type { Side } from "./outline";

interface Drop {
  readonly source: string;
  readonly target: string;
  readonly side: Side;
}

interface DragOptions {
  readonly scope: string;
  readonly enabled: boolean;
  readonly canMove: (drop: Drop) => boolean;
  readonly move: (drop: Drop) => void;
  readonly groupLabel: string;
  readonly joinLabel: string;
}

const rowSelector = "[data-echo-outline-key]";

/** Use the thread sensor's threshold, release coordinates, click suppression
 * and cancellation. One sensor per list, including very long Action queues. */
export function useOutlineDrag(options: DragOptions) {
  const latest = useRef(options);
  const sensor = useRef<SidebarPointerSensor | null>(null);
  useLayoutEffect(() => {
    if (!options.enabled || options.scope !== latest.current.scope) sensor.current?.cancel();
    latest.current = options;
  });
  useLayoutEffect(() => () => sensor.current?.cancel(), []);

  return (event: PointerEvent<HTMLDivElement>) => {
    if (!options.enabled || !event.isPrimary || event.button !== 0 || sensor.current) return;
    const element = event.target as Element;
    const button = element.closest<HTMLElement>("[data-sidebar-row]");
    const origin = button?.closest<HTMLElement>(rowSelector);
    const source = origin?.dataset.echoOutlineKey;
    if (!origin || !source || !button || !event.currentTarget.contains(origin)) return;
    const list = event.currentTarget;
    const viewport = list.closest<HTMLElement>("[data-slot=scroll-area-viewport]");
    if (!viewport) return;
    const doc = list.ownerDocument;
    const startX = event.clientX;
    const rtl = getComputedStyle(list).direction === "rtl";
    let marker: HTMLElement | null = null;
    let ghost: HTMLElement | null = null;
    let frame = 0;
    let point = { x: event.clientX, y: event.clientY };
    let hovered: string | null = null;
    let since = 0;
    let result: Drop | null = null;
    const clear = () => {
      marker?.removeAttribute("data-echo-drop");
      marker = null;
      result = null;
    };
    const caption =
      button.dataset.echoDragLabel || button.title || button.innerText.trim().split("\n")[0] || "";
    const update = () => {
      if (!origin.isConnected || !list.contains(origin)) {
        sensor.current?.cancel();
        return;
      }
      const { x, y } = point;
      const bounds = viewport.getBoundingClientRect();
      let over = doc.elementFromPoint(x, y)?.closest<HTMLElement>(rowSelector);
      // The visual gap between cards is also a valid insertion point.
      if (!over && x >= bounds.left && x < bounds.right && y > bounds.top && y < bounds.bottom)
        over =
          doc.elementFromPoint(x, y - 4)?.closest<HTMLElement>(rowSelector) ??
          doc.elementFromPoint(x, y + 4)?.closest<HTMLElement>(rowSelector);
      const target = over?.dataset.echoOutlineKey;
      const now = performance.now();
      if (target !== hovered) {
        hovered = target ?? null;
        since = now;
      }
      let hint = caption;
      if (!over || !target || target === source || !list.contains(over)) clear();
      else {
        const rect = over.getBoundingClientRect();
        const fraction = (y - rect.top) / rect.height;
        const group = target.startsWith("group:");
        const indent = (x - startX) * (rtl ? -1 : 1);
        const inside =
          fraction > 0.24 && fraction < 0.76 && (group || indent > 26 || now - since > 500);
        const follows = Boolean(
          origin.compareDocumentPosition(over) & Node.DOCUMENT_POSITION_FOLLOWING,
        );
        const side = inside
          ? "inside"
          : fraction < 0.4 || (fraction <= 0.6 && !follows)
            ? "before"
            : "after";
        const drop: Drop = { source, target, side };
        if (!latest.current.canMove(drop)) clear();
        else {
          if (over !== marker || marker.dataset.echoDrop !== side) {
            clear();
            marker = over;
            marker.dataset.echoDrop = side;
          }
          result = drop;
          if (inside) hint = group ? options.joinLabel : options.groupLabel;
        }
      }
      if (ghost) {
        if (ghost.textContent !== hint) ghost.textContent = hint;
        ghost.style.transform =
          "translate3d(" +
          Math.max(4, Math.min(x + 12, doc.documentElement.clientWidth - 220)) +
          "px," +
          (y + 12) +
          "px,0)";
      }
    };
    const tick = () => {
      if (!ghost) return;
      const bounds = viewport.getBoundingClientRect();
      if (
        point.x >= bounds.left &&
        point.x <= bounds.right &&
        point.y >= bounds.top &&
        point.y <= bounds.bottom
      ) {
        const edge = Math.min(48, bounds.height * 0.12);
        const above = Math.max(0, bounds.top + edge - point.y);
        const below = Math.max(0, point.y - bounds.bottom + edge);
        if (above || below) viewport.scrollTop += (below - above) * 0.32;
      }
      update();
      if (ghost) frame = requestAnimationFrame(tick);
    };
    sensor.current = new SidebarPointerSensor({
      active: source,
      event: event.nativeEvent,
      options: {
        distance: 6,
        commitReleasePosition: true,
        onAttach: () => {},
        onFinish: () => {
          sensor.current = null;
          cancelAnimationFrame(frame);
          origin.removeAttribute("data-echo-dragging");
          marker?.removeAttribute("data-echo-drop");
          ghost?.remove();
          ghost = null;
        },
      },
      onPending: () => {},
      onAbort: () => {},
      onCancel: () => {},
      onStart: () => {
        origin.setAttribute("data-echo-dragging", "");
        ghost = doc.createElement("div");
        ghost.setAttribute("aria-hidden", "true");
        ghost.className =
          "pointer-events-none fixed left-0 top-0 z-[100] w-max max-w-52 truncate rounded-lg border border-sidebar-border bg-popover px-3 py-1.5 text-xs text-popover-foreground shadow-lg";
        doc.body.append(ghost);
        frame = requestAnimationFrame(tick);
      },
      onMove: (next) => {
        point = next;
        update();
      },
      onEnd: () => {
        if (result && latest.current.canMove(result)) latest.current.move(result);
      },
    });
  };
}
