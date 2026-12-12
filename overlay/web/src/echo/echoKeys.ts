/**
 * Keyboard triage and navigation shortcuts for `/echo/*` routes (Spec 5.5).
 * Active ONLY when the current route starts with `/echo` AND no editable element,
 * dialog, sheet, or command palette has focus — never collides with T3 Code's
 * modifier-key default bindings or native thread views.
 */
export interface EchoKeyHandlers {
  readonly onNextAction?: (() => void) | undefined;
  readonly onPrevAction?: (() => void) | undefined;
  readonly onPickOption?: ((index: number) => void) | undefined;
  readonly onConfirmRecommended?: (() => void) | undefined;
  readonly onFocusReply?: (() => void) | undefined;
  readonly onToggleAskFirst?: (() => void) | undefined;
  readonly onExplainAction?: (() => void) | undefined;
  readonly onSnooze?: (() => void) | undefined;
  readonly onToggleEvidence?: (() => void) | undefined;
  readonly onOpenThread?: (() => void) | undefined;
  readonly onOpenBoard?: (() => void) | undefined;
  readonly onToggleOrbit?: (() => void) | undefined;
  readonly onToggleOrchestrator?: (() => void) | undefined;
  readonly onFocusOrchestrator?: (() => void) | undefined;
  readonly onToggleHelp?: (() => void) | undefined;
}

export interface EchoShortcutReferenceItem {
  readonly keys: ReadonlyArray<string>;
  readonly label: string;
  readonly group: "Triage" | "Navigate" | "Overview";
}

export const ECHO_SPEC_SHORTCUT_ITEMS: ReadonlyArray<EchoShortcutReferenceItem> = [
  { keys: ["J", "K"], label: "Next / previous Action", group: "Triage" },
  { keys: ["1–9"], label: "Pick option", group: "Triage" },
  { keys: ["Enter"], label: "Take recommended / first option", group: "Triage" },
  { keys: ["R"], label: "Answer in your own words", group: "Triage" },
  { keys: ["A"], label: "Ask first", group: "Triage" },
  { keys: ["X"], label: "Explain Action", group: "Triage" },
  { keys: ["E"], label: "Snooze (set it for later)", group: "Triage" },
  { keys: ["O"], label: "Open thread", group: "Triage" },
  { keys: ["B"], label: "Open board", group: "Navigate" },
  { keys: ["V"], label: "Toggle Overview", group: "Navigate" },
  { keys: ["C"], label: "Toggle Orchestrator conversation", group: "Navigate" },
  { keys: ["/"], label: "Focus Orchestrator composer", group: "Navigate" },
  { keys: ["Space"], label: "Hold to talk", group: "Navigate" },
  { keys: ["?"], label: "Toggle keyboard shortcuts", group: "Navigate" },
  { keys: ["W"], label: "Switch between Overview and Board", group: "Overview" },
  { keys: ["F"], label: "Toggle full screen", group: "Overview" },
  { keys: ["Arrow keys"], label: "Navigate Orbit", group: "Overview" },
  { keys: ["Esc"], label: "Step out / Calm", group: "Overview" },
];

const POPUP_SELECTOR =
  '[data-slot="popover-popup"], [data-slot="menu-popup"], [data-slot="select-popup"], [data-slot="combobox-popup"]';

const MODAL_OR_PALETTE_SELECTOR =
  `[data-app-modal], [role="dialog"], [role="alertdialog"], [data-slot="dialog-popup"], [data-slot="sheet-popup"], ${POPUP_SELECTOR}, [cmdk-root]`;

const ACTIVE_OVERLAY_SELECTOR =
  `[data-app-modal], :is(${POPUP_SELECTOR}):not([data-closed]):not([hidden])`;

const INTERACTIVE_ENTER_SELECTOR =
  'button, a[href], summary, [role="button"], [role="menuitem"], [role="checkbox"], [role="option"], [role="tab"], [role="switch"], [role="radio"]';

const EDITABLE_TAG_NAMES = new Set(["INPUT", "TEXTAREA", "SELECT"]);

interface ElementLike {
  readonly tagName?: string;
  readonly isContentEditable?: boolean;
  readonly getAttribute?: (name: string) => string | null;
  readonly closest?: (selector: string) => unknown;
}

function asElementLike(target: EventTarget | null): ElementLike | null {
  if (!target || typeof target !== "object") return null;
  if (typeof Element !== "undefined" && target instanceof Element) {
    return target;
  }
  if ("tagName" in target || "closest" in target || "isContentEditable" in target) {
    return target as ElementLike;
  }
  return null;
}

export function isEditableOrModalActive(target: EventTarget | null): boolean {
  if (typeof document !== "undefined" && document.querySelector(ACTIVE_OVERLAY_SELECTOR) !== null) {
    return true;
  }
  const el = asElementLike(target);
  if (!el) return false;

  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (EDITABLE_TAG_NAMES.has(tag)) {
    return true;
  }
  if (el.isContentEditable === true) {
    return true;
  }
  const contentEditableAttr = el.getAttribute?.("contenteditable");
  if (contentEditableAttr === "" || contentEditableAttr === "true" || contentEditableAttr === "plaintext-only") {
    return true;
  }
  if (el.closest?.('[role="textbox"], [role="combobox"], [role="searchbox"]') || el.closest?.(MODAL_OR_PALETTE_SELECTOR)) {
    return true;
  }
  return false;
}

export function isInteractiveEnterTarget(target: EventTarget | null): boolean {
  return Boolean(asElementLike(target)?.closest?.(INTERACTIVE_ENTER_SELECTOR));
}

// Holding Enter or an option key must never submit the next Action or wizard step.
// keyCode 229 covers the final IME keydown in browsers that already cleared isComposing.
export function shouldIgnoreEchoKey(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return true;
  return event.repeat && !/^(?:[jk]|Arrow(?:Left|Right|Up|Down))$/iu.test(event.key);
}

export function dispatchEchoKey(
  event: KeyboardEvent,
  pathname: string,
  handlers: EchoKeyHandlers,
): boolean {
  if (shouldIgnoreEchoKey(event)) return false;
  if (pathname !== "/echo" && !pathname.startsWith("/echo/")) return false;
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  if (isEditableOrModalActive(event.target)) return false;

  const key = event.key;
  if (key.length === 1 && key >= "1" && key <= "9") {
    if (!handlers.onPickOption) return false;
    handlers.onPickOption(Number(key) - 1);
    return true;
  }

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
    case "Enter": {
      if (isInteractiveEnterTarget(event.target)) {
        return false;
      }
      if (!handlers.onConfirmRecommended) return false;
      handlers.onConfirmRecommended();
      return true;
    }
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
    case "x":
    case "X":
      if (!handlers.onExplainAction) return false;
      handlers.onExplainAction();
      return true;
    case "e":
    case "E":
      // Spec 5.5: E is primary shortcut for snooze ("Set it for later").
      if (handlers.onSnooze) {
        handlers.onSnooze();
        return true;
      }
      if (handlers.onToggleEvidence) {
        handlers.onToggleEvidence();
        return true;
      }
      return false;
    case "s":
    case "S":
      // Secondary snooze alias for compatibility.
      if (!handlers.onSnooze) return false;
      handlers.onSnooze();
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
    case "v":
    case "V":
      if (!handlers.onToggleOrbit) return false;
      handlers.onToggleOrbit();
      return true;
    case "c":
    case "C":
      if (!handlers.onToggleOrchestrator) return false;
      handlers.onToggleOrchestrator();
      return true;
    case "/": {
      const focusHandler = handlers.onFocusOrchestrator;
      if (!focusHandler) return false;
      focusHandler();
      return true;
    }
    case "?":
      if (!handlers.onToggleHelp) return false;
      handlers.onToggleHelp();
      return true;
    default:
      return false;
  }
}
