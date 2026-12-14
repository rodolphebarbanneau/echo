import { describe, expect, it, vi } from "vite-plus/test";
import {
  SHORTCUT_ITEMS,
  dispatchEchoKey,
  isEditableOrModalActive,
  shouldIgnoreEchoKey,
  type EchoKeyHandlers,
} from "./echoKeys";

interface MockTarget {
  readonly tagName?: string;
  readonly isContentEditable?: boolean;
  readonly getAttribute?: (name: string) => string | null;
  readonly closest?: (selector: string) => unknown;
}

function makeKeyEvent(
  key: string,
  overrides: {
    readonly metaKey?: boolean;
    readonly ctrlKey?: boolean;
    readonly altKey?: boolean;
    readonly shiftKey?: boolean;
    readonly defaultPrevented?: boolean;
    readonly isComposing?: boolean;
    readonly repeat?: boolean;
    readonly keyCode?: number;
    readonly target?: MockTarget | null;
  } = {},
): KeyboardEvent {
  return {
    key,
    metaKey: overrides.metaKey ?? false,
    ctrlKey: overrides.ctrlKey ?? false,
    altKey: overrides.altKey ?? false,
    shiftKey: overrides.shiftKey ?? false,
    defaultPrevented: overrides.defaultPrevented ?? false,
    isComposing: overrides.isComposing ?? false,
    repeat: overrides.repeat ?? false,
    keyCode: overrides.keyCode ?? 0,
    target: overrides.target ?? { tagName: "BODY", closest: () => null },
  } as unknown as KeyboardEvent;
}

describe("echoKeys", () => {
  it("dispatches all triage and navigation shortcuts on /echo/* routes", () => {
    const handlers: Required<Omit<EchoKeyHandlers, "onToggleEvidence">> = {
      onNextAction: vi.fn(),
      onPrevAction: vi.fn(),
      onPickOption: vi.fn(),
      onConfirmRecommended: vi.fn(),
      onFocusReply: vi.fn(),
      onToggleAskFirst: vi.fn(),
      onExplainAction: vi.fn(),
      onSnooze: vi.fn(),
      onOpenThread: vi.fn(),
      onOpenBoard: vi.fn(),
      onToggleOrbit: vi.fn(),
      onToggleOrchestrator: vi.fn(),
      onFocusOrchestrator: vi.fn(),
      onToggleHelp: vi.fn(),
    };

    const route = "/echo/actions/act_1";

    expect(dispatchEchoKey(makeKeyEvent("j"), route, handlers)).toBe(true);
    expect(dispatchEchoKey(makeKeyEvent("J"), route, handlers)).toBe(true);
    expect(handlers.onNextAction).toHaveBeenCalledTimes(2);

    expect(dispatchEchoKey(makeKeyEvent("k"), route, handlers)).toBe(true);
    expect(handlers.onPrevAction).toHaveBeenCalledTimes(1);

    // 1 through 9 map to 0..8
    for (let n = 1; n <= 9; n += 1) {
      expect(dispatchEchoKey(makeKeyEvent(String(n)), route, handlers)).toBe(true);
      expect(handlers.onPickOption).toHaveBeenLastCalledWith(n - 1);
    }
    expect(handlers.onPickOption).toHaveBeenCalledTimes(9);

    expect(dispatchEchoKey(makeKeyEvent("Enter"), route, handlers)).toBe(true);
    expect(handlers.onConfirmRecommended).toHaveBeenCalledTimes(1);

    expect(dispatchEchoKey(makeKeyEvent("r"), route, handlers)).toBe(true);
    expect(handlers.onFocusReply).toHaveBeenCalledTimes(1);

    expect(dispatchEchoKey(makeKeyEvent("a"), route, handlers)).toBe(true);
    expect(handlers.onToggleAskFirst).toHaveBeenCalledTimes(1);

    expect(dispatchEchoKey(makeKeyEvent("X"), route, handlers)).toBe(true);
    expect(handlers.onExplainAction).toHaveBeenCalledTimes(1);

    // E is primary snooze shortcut; S stays as secondary alias
    expect(dispatchEchoKey(makeKeyEvent("e"), route, handlers)).toBe(true);
    expect(dispatchEchoKey(makeKeyEvent("s"), route, handlers)).toBe(true);
    expect(handlers.onSnooze).toHaveBeenCalledTimes(2);

    expect(dispatchEchoKey(makeKeyEvent("o"), route, handlers)).toBe(true);
    expect(handlers.onOpenThread).toHaveBeenCalledTimes(1);

    expect(dispatchEchoKey(makeKeyEvent("b"), route, handlers)).toBe(true);
    expect(handlers.onOpenBoard).toHaveBeenCalledTimes(1);

    expect(dispatchEchoKey(makeKeyEvent("v"), route, handlers)).toBe(true);
    expect(dispatchEchoKey(makeKeyEvent("V"), route, handlers)).toBe(true);
    expect(handlers.onToggleOrbit).toHaveBeenCalledTimes(2);

    expect(dispatchEchoKey(makeKeyEvent("c"), route, handlers)).toBe(true);
    expect(handlers.onToggleOrchestrator).toHaveBeenCalledTimes(1);

    expect(dispatchEchoKey(makeKeyEvent("/"), route, handlers)).toBe(true);
    expect(handlers.onFocusOrchestrator).toHaveBeenCalledTimes(1);

    expect(dispatchEchoKey(makeKeyEvent("?"), route, handlers)).toBe(true);
    expect(handlers.onToggleHelp).toHaveBeenCalledTimes(1);
  });

  it("suppresses shortcuts inside editable fields, modals, sheets, and command palettes", () => {
    const onToggleOrchestrator = vi.fn();
    const handlers: EchoKeyHandlers = { onToggleOrchestrator };

    const editableTargets: ReadonlyArray<MockTarget> = [
      { tagName: "INPUT", closest: () => null },
      { tagName: "TEXTAREA", closest: () => null },
      { tagName: "SELECT", closest: () => null },
      { tagName: "DIV", isContentEditable: true, closest: () => null },
      { tagName: "DIV", closest: (sel) => (sel.includes('[role="textbox"]') ? {} : null) },
      { tagName: "DIV", closest: (sel) => (sel.includes('[role="alertdialog"]') ? {} : null) },
      {
        tagName: "DIV",
        getAttribute: (name) => (name === "contenteditable" ? "true" : null),
        closest: () => null,
      },
      { tagName: "DIV", closest: (sel) => (sel.includes('[role="dialog"]') ? {} : null) },
      { tagName: "DIV", closest: (sel) => (sel.includes('[data-slot="sheet-popup"]') ? {} : null) },
      {
        tagName: "DIV",
        closest: (sel) => (sel.includes('[data-slot="combobox-popup"]') ? {} : null),
      },
      { tagName: "DIV", closest: (sel) => (sel.includes("[cmdk-root]") ? {} : null) },
    ];

    for (const target of editableTargets) {
      expect(isEditableOrModalActive(target as unknown as EventTarget)).toBe(true);
      expect(dispatchEchoKey(makeKeyEvent("c", { target }), "/echo", handlers)).toBe(false);
    }
    expect(onToggleOrchestrator).not.toHaveBeenCalled();
  });

  it("allows held navigation keys but never confirms another action from a held or IME key", () => {
    const handlers = {
      onConfirmRecommended: vi.fn(),
      onPickOption: vi.fn(),
      onNextAction: vi.fn(),
    };
    const route = "/echo/actions/a1";
    for (const key of ["Enter", "1"]) {
      expect(dispatchEchoKey(makeKeyEvent(key, { repeat: true }), route, handlers)).toBe(false);
      expect(dispatchEchoKey(makeKeyEvent(key, { keyCode: 229 }), route, handlers)).toBe(false);
    }
    expect(handlers.onConfirmRecommended).not.toHaveBeenCalled();
    expect(handlers.onPickOption).not.toHaveBeenCalled();
    expect(dispatchEchoKey(makeKeyEvent("j", { repeat: true }), route, handlers)).toBe(true);
    expect(shouldIgnoreEchoKey(makeKeyEvent("ArrowDown", { repeat: true }))).toBe(false);
  });

  it("does not fire Enter when focus is on an interactive button or link", () => {
    const onConfirmRecommended = vi.fn();
    const buttonTarget: MockTarget = {
      tagName: "BUTTON",
      closest: (sel) => (sel.includes("button") ? {} : null),
    };

    expect(
      dispatchEchoKey(makeKeyEvent("Enter", { target: buttonTarget }), "/echo/actions/a1", {
        onConfirmRecommended,
      }),
    ).toBe(false);
    expect(onConfirmRecommended).not.toHaveBeenCalled();
  });

  it("never collides with T3 Code default routes or modifier-key bindings", () => {
    const onToggleOrchestrator = vi.fn();
    const onOpenBoard = vi.fn();
    const onFocusOrchestrator = vi.fn();
    const handlers: EchoKeyHandlers = {
      onToggleOrchestrator,
      onOpenBoard,
      onFocusOrchestrator,
    };

    // Native T3 Code thread & settings routes are untouched
    expect(dispatchEchoKey(makeKeyEvent("c"), "/env_1/thr_1", handlers)).toBe(false);
    expect(dispatchEchoKey(makeKeyEvent("c"), "/echo-worker/thr_1", handlers)).toBe(false);
    expect(dispatchEchoKey(makeKeyEvent("b"), "/settings/general", handlers)).toBe(false);
    expect(dispatchEchoKey(makeKeyEvent("/"), "/draft/draft_1", handlers)).toBe(false);

    // Modifier chords (Cmd+B sidebar, Ctrl+K palette, Alt+Left, etc.) are untouched
    expect(dispatchEchoKey(makeKeyEvent("b", { metaKey: true }), "/echo", handlers)).toBe(false);
    expect(dispatchEchoKey(makeKeyEvent("c", { ctrlKey: true }), "/echo", handlers)).toBe(false);
    expect(dispatchEchoKey(makeKeyEvent("b", { altKey: true }), "/echo", handlers)).toBe(false);

    // Already-handled or IME-composing events are ignored
    expect(dispatchEchoKey(makeKeyEvent("c", { defaultPrevented: true }), "/echo", handlers)).toBe(
      false,
    );
    expect(dispatchEchoKey(makeKeyEvent("c", { isComposing: true }), "/echo", handlers)).toBe(
      false,
    );

    expect(onToggleOrchestrator).not.toHaveBeenCalled();
    expect(onOpenBoard).not.toHaveBeenCalled();
    expect(onFocusOrchestrator).not.toHaveBeenCalled();
  });

  it("publishes accurate shortcut reference copy using Echo Action vocabulary", () => {
    const enterItem = SHORTCUT_ITEMS.find((item) => item.keys.includes("Enter"));
    expect(enterItem?.label).toBe("Take recommended / first option");

    for (const item of SHORTCUT_ITEMS) {
      expect(item.label.toLowerCase()).not.toContain("decision");
      expect(item.label.toLowerCase()).not.toContain("decided");
    }
  });
});
