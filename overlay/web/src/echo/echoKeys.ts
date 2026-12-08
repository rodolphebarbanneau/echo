/**
 * Keyboard triage shortcuts for `/echo/*` routes (Spec 6.7).
 * Active ONLY when the current route starts with `/echo` AND no editable element,
 * dialog, sheet, or command palette has focus — never hijacks T3 Code thread shortcuts.
 */
export interface EchoKeyHandlers {
  readonly onNextAction?: (() => void) | undefined;
  readonly onPrevAction?: (() => void) | undefined;
  readonly onPickOption?: ((index: number) => void) | undefined;
  readonly onConfirmRecommended?: (() => void) | undefined;
  readonly onFocusReply?: (() => void) | undefined;
  readonly onToggleAskFirst?: (() => void) | undefined;
  readonly onSnooze?: (() => void) | undefined;
  readonly onToggleEvidence?: (() => void) | undefined;
  readonly onOpenThread?: (() => void) | undefined;
  readonly onOpenBoard?: (() => void) | undefined;
  readonly onToggleOrchestrator?: (() => void) | undefined;
  readonly onFocusSearch?: (() => void) | undefined;
  readonly onToggleHelp?: (() => void) | undefined;
}

const MODAL_OR_PALETTE_SELECTOR =
  '[role="dialog"], [data-slot="dialog-popup"], [data-slot="sheet-popup"], [cmdk-root]';

const INTERACTIVE_ENTER_SELECTOR =
  'button, a[href], [role="button"], [role="menuitem"], [role="checkbox"], [role="option"], [role="tab"]';

export function isEditableOrModalActive(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  ) {
    return true;
  }
  if (target.closest(MODAL_OR_PALETTE_SELECTOR)) {
    return true;
  }
  return false;
}

export function dispatchEchoKey(
  event: KeyboardEvent,
  pathname: string,
  handlers: EchoKeyHandlers,
): boolean {
  if (!pathname.startsWith("/echo")) return false;
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  if (isEditableOrModalActive(event.target)) return false;

  const key = event.key;
  switch (key) {
    case "j":
    case "J":
      if (!handlers.onNextAction) return false;
      handlers.onNextAction();
      return true;
    case "k":
    case "K":
      if (!handlers.onPrevAction) return false;
      handlers.onPrevAction();
      return true;
    case "1":
      if (!handlers.onPickOption) return false;
      handlers.onPickOption(0);
      return true;
    case "2":
      if (!handlers.onPickOption) return false;
      handlers.onPickOption(1);
      return true;
    case "3":
      if (!handlers.onPickOption) return false;
      handlers.onPickOption(2);
      return true;
    case "Enter":
      if (
        event.target instanceof Element &&
        event.target.closest(INTERACTIVE_ENTER_SELECTOR)
      ) {
        return false;
      }
      if (!handlers.onConfirmRecommended) return false;
      handlers.onConfirmRecommended();
      return true;
    case "r":
    case "R":
      if (!handlers.onFocusReply) return false;
      handlers.onFocusReply();
      return true;
    case "a":
    case "A":
      if (!handlers.onToggleAskFirst) return false;
      handlers.onToggleAskFirst();
      return true;
    case "s":
    case "S":
      if (!handlers.onSnooze) return false;
      handlers.onSnooze();
      return true;
    case "e":
    case "E":
      if (!handlers.onToggleEvidence) return false;
      handlers.onToggleEvidence();
      return true;
    case "o":
    case "O":
      if (!handlers.onOpenThread) return false;
      handlers.onOpenThread();
      return true;
    case "b":
    case "B":
      if (!handlers.onOpenBoard) return false;
      handlers.onOpenBoard();
      return true;
    case "c":
    case "C":
      if (!handlers.onToggleOrchestrator) return false;
      handlers.onToggleOrchestrator();
      return true;
    case "/":
      if (!handlers.onFocusSearch) return false;
      handlers.onFocusSearch();
      return true;
    case "?":
      if (!handlers.onToggleHelp) return false;
      handlers.onToggleHelp();
      return true;
    default:
      return false;
  }
}
