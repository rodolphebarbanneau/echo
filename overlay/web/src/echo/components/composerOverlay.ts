import {
  createPageScrollController,
  forwardWheelToTimeline,
  getTimelinePageScrollKey,
  isTimelineScrollTarget,
} from "../t3";

// The dock and the reading pane are siblings, as in ChatView. Keep the viewport
// full height and reserve only the current dock height at the end of its content.
function readingPane(scope: HTMLElement) {
  return scope.querySelector<HTMLElement>(
    '[data-action-scroll] > [data-slot="scroll-area-viewport"], ' +
      '[data-board-scroll] > [data-slot="scroll-area-viewport"], ' +
      ".ob-stage-wrap[data-stacked] > .ob-stage, " +
      ".ob-stage-wrap:not([data-stacked]) .ob-stage-left, .ob-list",
  );
}

/** React callback ref for Action, Board and Orbit overlays. */
export function attachComposerOverlay(dock: HTMLElement | null) {
  const scope = dock?.parentElement;
  if (!dock || !scope) return;

  // Follow the latest evidence like a thread, without moving a reader who
  // scrolled up, a Board restored from history, or a wizard on its first step.
  const follow = dock.hasAttribute("data-follow-replies") ? readingPane(scope) : null;
  const controls = dock.querySelector<HTMLElement>("[data-action-controls]");
  // A new Action starts at its question. Follow subsequent dock resizes only
  // if the reader actually scrolled to the end of the evidence.
  let atEnd = false;
  const rememberPosition = () => {
    if (follow) atEnd = follow.scrollHeight - follow.clientHeight - follow.scrollTop <= 2;
  };
  let inset = 0;
  let controlsInset = 0;
  const measure = () => {
    const height = Math.ceil(dock.getBoundingClientRect().height);
    const controlsHeight = controls ? Math.ceil(controls.getBoundingClientRect().height) : 0;
    if (height !== inset) {
      inset = height;
      scope.style.setProperty("--echo-composer-inset", height + "px");
    }
    if (controlsHeight !== controlsInset) {
      controlsInset = controlsHeight;
      scope.style.setProperty("--echo-action-controls-height", controlsHeight + "px");
    }
    if (follow && atEnd) follow.scrollTop = follow.scrollHeight;
  };
  measure();
  const observer = new ResizeObserver(measure);
  observer.observe(dock, { box: "border-box" });
  if (controls) observer.observe(controls, { box: "border-box" });
  if (follow) {
    follow.addEventListener("scroll", rememberPosition, { passive: true });
    observer.observe(follow);
    if (follow.firstElementChild) observer.observe(follow.firstElementChild);
  }

  // Let a multiline draft or a tall options list consume the gesture first.
  // Outside those nested scrollers the same gesture should move the page.
  const wheel = (event: WheelEvent) => {
    if (!isTimelineScrollTarget(event.target, dock, event.deltaY, event)) return;
    const pane = readingPane(scope);
    if (pane) forwardWheelToTimeline(event, pane);
  };
  const paging = createPageScrollController({
    getContainer: () => readingPane(scope),
    getScrollPaddingBottomPx: () => inset,
  });
  const page = (event: KeyboardEvent) => {
    if (event.key !== "PageUp" && event.key !== "PageDown") return;
    const pane = readingPane(scope);
    const target = event.target;
    if (!pane || !(target instanceof HTMLElement)) return;
    const key = getTimelinePageScrollKey({
      key: event.key,
      keyCode: event.keyCode,
      defaultPrevented: event.defaultPrevented,
      isComposing: event.isComposing,
      altKey: event.altKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
      scrollTop: target.scrollTop,
      scrollHeight: target.scrollHeight,
      clientHeight: target.clientHeight,
    });
    if (!key || !isTimelineScrollTarget(target, dock, key === "PageUp" ? -1 : 1)) return;
    event.preventDefault();
    paging.handleKeyDown(key);
  };
  const release = (event: KeyboardEvent) => paging.handleKeyUp(event.key);
  dock.addEventListener("wheel", wheel, { passive: false });
  dock.addEventListener("keydown", page);
  dock.addEventListener("keyup", release);
  dock.addEventListener("focusout", paging.releaseActiveKey);
  return () => {
    observer.disconnect();
    follow?.removeEventListener("scroll", rememberPosition);
    dock.removeEventListener("wheel", wheel);
    dock.removeEventListener("keydown", page);
    dock.removeEventListener("keyup", release);
    dock.removeEventListener("focusout", paging.releaseActiveKey);
    paging.dispose();
    scope.style.removeProperty("--echo-composer-inset");
    if (controls) scope.style.removeProperty("--echo-action-controls-height");
  };
}
