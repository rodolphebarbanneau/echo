import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { cn } from "../t3";

interface ScrollBarState {
  readonly visible: boolean;
  readonly thumbHeight: number;
  readonly thumbOffset: number;
  readonly fadeTop: number;
  readonly fadeBottom: number;
}

function computeScrollBarState(el: HTMLDivElement, u: number): ScrollBarState {
  const room = el.clientHeight;
  const total = el.scrollHeight;
  const maxScroll = Math.max(0, total - room);
  const scrollTop = Math.max(0, Math.min(maxScroll, el.scrollTop));
  const visible = maxScroll > 1 && room > 0;
  const thumbHeight = visible
    ? Math.max(Math.min(room * 0.5, 3.2 * u), (room * room) / Math.max(1, total))
    : 0;
  const thumbOffset = visible ? (scrollTop / maxScroll) * Math.max(0, room - thumbHeight) : 0;
  const fadeTop = Math.min(1.4 * u, scrollTop);
  const fadeBottom = Math.min(3 * u, maxScroll - scrollTop);
  return { visible, thumbHeight, thumbOffset, fadeTop, fadeBottom };
}

function isSameScrollBarState(prev: ScrollBarState, next: ScrollBarState): boolean {
  return (
    prev.visible === next.visible &&
    Math.abs(prev.thumbHeight - next.thumbHeight) < 0.5 &&
    Math.abs(prev.thumbOffset - next.thumbOffset) < 0.5 &&
    Math.abs(prev.fadeTop - next.fadeTop) < 0.5 &&
    Math.abs(prev.fadeBottom - next.fadeBottom) < 0.5
  );
}

/**
 * Custom smooth scroll container `#obList` paired with draggable right-edge scrollbar `#obBar`
 * and dynamic top/bottom scroll-fade masks (`--ft` / `--fb`).
 */
export function OrbitScrollPane({
  u,
  resetKey,
  onScrollTopChange,
  children,
}: {
  readonly u: number;
  readonly resetKey: string;
  readonly onScrollTopChange?: ((scrollTop: number, el: HTMLDivElement) => void) | undefined;
  readonly children: ReactNode;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const lastResetKeyRef = useRef<string | null>(null);
  const dragStateRef = useRef<{
    readonly pointerId: number;
    readonly gripOffset: number;
    readonly thumbHeight: number;
  } | null>(null);

  const [dragging, setDragging] = useState(false);
  const [barState, setBarState] = useState<ScrollBarState>({
    visible: false,
    thumbHeight: 32,
    thumbOffset: 0,
    fadeTop: 0,
    fadeBottom: 0,
  });

  const syncMetrics = (unit: number) => {
    const el = listRef.current;
    if (!el) return;
    const next = computeScrollBarState(el, unit);
    setBarState((prev) => (isSameScrollBarState(prev, next) ? prev : next));
  };

  const onObservedResize = useEffectEvent(() => {
    syncMetrics(u);
  });

  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (lastResetKeyRef.current !== resetKey) {
      lastResetKeyRef.current = resetKey;
      el.scrollTop = 0;
    }
    const frameId = window.requestAnimationFrame(() => {
      const current = listRef.current;
      if (!current) return;
      const next = computeScrollBarState(current, u);
      setBarState((prev) => (isSameScrollBarState(prev, next) ? prev : next));
    });
    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [resetKey, u]);

  useEffect(() => {
    const el = listRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => onObservedResize());
    ro.observe(el);
    if (el.firstElementChild) {
      ro.observe(el.firstElementChild);
    }
    return () => ro.disconnect();
  }, []);

  const handleScroll = () => {
    syncMetrics(u);
    const el = listRef.current;
    if (el) {
      onScrollTopChange?.(el.scrollTop, el);
    }
  };

  const scrubToClientY = (clientY: number, gripOffset: number, thumbHeight: number) => {
    const el = listRef.current;
    const track = trackRef.current;
    if (!el || !track) return;
    const rect = track.getBoundingClientRect();
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
    if (maxScroll <= 0) return;
    const usable = Math.max(1, rect.height - thumbHeight);
    const ratio = Math.max(0, Math.min(1, (clientY - rect.top - gripOffset) / usable));
    el.scrollTop = ratio * maxScroll;
  };

  const handleTrackPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !barState.visible) return;
    const track = trackRef.current;
    if (!track) return;
    event.preventDefault();
    event.stopPropagation();

    const rect = track.getBoundingClientRect();
    const thumbTop = rect.top + barState.thumbOffset;
    const thumbBottom = thumbTop + barState.thumbHeight;
    const gripOffset =
      event.clientY >= thumbTop && event.clientY <= thumbBottom
        ? event.clientY - thumbTop
        : barState.thumbHeight / 2;

    dragStateRef.current = {
      pointerId: event.pointerId,
      gripOffset,
      thumbHeight: barState.thumbHeight,
    };
    setDragging(true);
    try {
      track.setPointerCapture(event.pointerId);
    } catch {
      // Ignore pointer capture errors when pointer leaves early
    }
    scrubToClientY(event.clientY, gripOffset, barState.thumbHeight);
  };

  const handleTrackPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    scrubToClientY(event.clientY, drag.gripOffset, drag.thumbHeight);
  };

  const handleTrackPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragStateRef.current = null;
    setDragging(false);
    try {
      trackRef.current?.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore release errors
    }
  };

  const maskStyle = {
    "--ft": `${barState.fadeTop.toFixed(1)}px`,
    "--fb": `${barState.fadeBottom.toFixed(1)}px`,
  } as CSSProperties;

  return (
    <div className="ob-list-wrap">
      <div
        id="obList"
        ref={listRef}
        className="ob-list"
        style={{ ...maskStyle, position: "relative" }}
        onScroll={handleScroll}
      >
        <div>{children}</div>
      </div>
      <div
        id="obBar"
        ref={trackRef}
        aria-hidden="true"
        className={cn("ob-scrollbar", barState.visible && "on", dragging && "held")}
        onPointerDown={handleTrackPointerDown}
        onPointerMove={handleTrackPointerMove}
        onPointerUp={handleTrackPointerEnd}
        onPointerCancel={handleTrackPointerEnd}
      >
        <i
          className="ob-scrollbar-thumb"
          style={{
            height: `${barState.thumbHeight.toFixed(1)}px`,
            transform: `translateY(${barState.thumbOffset.toFixed(1)}px)`,
          }}
        />
      </div>
    </div>
  );
}
