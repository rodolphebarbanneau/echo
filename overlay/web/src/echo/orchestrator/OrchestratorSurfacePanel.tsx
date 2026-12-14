import { type CSSProperties, type KeyboardEvent, type ReactNode, useState } from "react";
import {
  RESIZABLE_WIDTH_PROPERTY,
  RightPanelResizeHandle,
  cn,
  observeResize,
  useResizableWidth,
} from "../t3";

// ChatRightPanel's usePreviewPanelInlineSize doesn't expose setWidth or the
// separator bounds. Use the same native resize hook and limits so Echo's
// keyboard controls can share the pointer drag's bounds and storage.
const DEFAULT_WIDTH = 540;
const MIN_WIDTH = 360;
const CHAT_MIN_WIDTH = 360;

function panelLimit(viewportWidth: number, rowWidth = Infinity) {
  return Math.max(
    MIN_WIDTH,
    Math.min(Math.floor(viewportWidth * 0.7), Math.floor(rowWidth) - CHAT_MIN_WIDTH),
  );
}

export function OrchestratorSurfacePanel({
  storageKey,
  maximized,
  children,
}: {
  readonly storageKey: string;
  readonly maximized: boolean;
  readonly children: ReactNode;
}) {
  const [maxWidth, setMaxWidth] = useState(() =>
    panelLimit(typeof window === "undefined" ? 1280 : window.innerWidth),
  );
  const { width, setWidth, handlers } = useResizableWidth({
    storageKey,
    defaultWidth: DEFAULT_WIDTH,
    minWidth: MIN_WIDTH,
    maxWidth,
    edge: "left",
  });

  const observeRow = (panel: HTMLElement | null) => {
    const row = panel?.parentElement;
    if (!row) return;
    const view = row.ownerDocument.defaultView ?? window;
    const measure = () => setMaxWidth(panelLimit(view.innerWidth, row.clientWidth));
    measure();
    // The sidebar can resize the row independently of the viewport.
    return observeResize([row, row.ownerDocument.documentElement], measure);
  };
  const reset = () => setWidth(DEFAULT_WIDTH);
  const resizeHandlers = { ...handlers, onDoubleClick: reset };
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "ArrowLeft") setWidth(width + 24);
    else if (event.key === "ArrowRight") setWidth(width - 24);
    else if (event.key === "Home" || event.key === "0") reset();
    else return;
    event.preventDefault();
  };
  const style = {
    [RESIZABLE_WIDTH_PROPERTY]: `${width}px`,
    width: maximized ? "100%" : `var(${RESIZABLE_WIDTH_PROPERTY})`,
  } as CSSProperties;

  return (
    <aside
      ref={observeRow}
      aria-label="Orchestrator surfaces"
      className={cn(
        "relative flex h-full min-h-0 min-w-0 max-w-full flex-col self-stretch bg-background",
        maximized ? "flex-1" : "shrink-0 border-l border-sidebar-border",
      )}
      style={style}
    >
      {!maximized && (
        <RightPanelResizeHandle
          handlers={resizeHandlers}
          className="echo-surface-resizer text-sidebar-border focus-visible:outline-none"
          label="Resize surface panel"
          aria-valuemin={MIN_WIDTH}
          aria-valuemax={maxWidth}
          aria-valuenow={width}
          tabIndex={0}
          onKeyDown={handleKeyDown}
        />
      )}
      {children}
    </aside>
  );
}
