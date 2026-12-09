/**
 * Ref-counted focus tracker for Echo-owned locked ChatView panes (Orchestrator & Widget Builder).
 * Prevents sibling panes from racing over `document.documentElement.dataset.echoLockedComposerFocus`.
 */
let activeLockedFocusCount = 0;

function syncDocumentLockedFocus(): void {
  if (typeof document === "undefined") return;
  if (activeLockedFocusCount > 0) {
    document.documentElement.dataset.echoLockedComposerFocus = "true";
  } else {
    delete document.documentElement.dataset.echoLockedComposerFocus;
  }
}

export function acquireLockedComposerFocus(): () => void {
  activeLockedFocusCount += 1;
  syncDocumentLockedFocus();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeLockedFocusCount = Math.max(0, activeLockedFocusCount - 1);
    syncDocumentLockedFocus();
  };
}
