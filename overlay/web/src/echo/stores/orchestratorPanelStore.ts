import { useSyncExternalStore } from "react";
import { create } from "zustand";

export const ORCHESTRATOR_PANEL_DEFAULT_WIDTH = 380;
export const ORCHESTRATOR_PANEL_MIN_WIDTH = 340;
export const ORCHESTRATOR_PANEL_MAX_WIDTH = 1400;
export const ORCHESTRATOR_PANEL_MIN_MAIN_WIDTH = 360;
export const ORCHESTRATOR_DESKTOP_BREAKPOINT_PX = 1280;

const DESKTOP_MEDIA_QUERY = `(min-width: ${ORCHESTRATOR_DESKTOP_BREAKPOINT_PX}px)`;

export const ORCHESTRATOR_PANEL_WIDTH_STORAGE_KEY = "echo_orchestrator_panel_width_px";
export const ORCHESTRATOR_PANEL_OPEN_STORAGE_KEY = "echo_orchestrator_panel_open";

function subscribeDesktopMedia(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const mql = window.matchMedia(DESKTOP_MEDIA_QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

function getDesktopSnapshot(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true;
  }
  return window.matchMedia(DESKTOP_MEDIA_QUERY).matches;
}

function getServerDesktopSnapshot(): boolean {
  return true;
}

/** Reactive media query hook for whether the viewport supports the docked desktop Orchestrator rail (`>= 1280px`). */
export function useIsOrchestratorDesktop(): boolean {
  return useSyncExternalStore(
    subscribeDesktopMedia,
    getDesktopSnapshot,
    getServerDesktopSnapshot,
  );
}

/** Routes where the Echo Orchestrator is available (standalone on `/echo/*`, merged into thread right panel on thread routes). */
export function isOrchestratorRouteAllowed(pathname: string): boolean {
  if (
    pathname === "/settings" ||
    pathname.startsWith("/settings/") ||
    pathname === "/pair" ||
    pathname.startsWith("/pair/") ||
    pathname === "/connect" ||
    pathname.startsWith("/connect/") ||
    pathname === "/connect-agent" ||
    pathname.startsWith("/connect-agent/") ||
    pathname === "/welcome" ||
    pathname.startsWith("/welcome/") ||
    pathname === "/usage" ||
    pathname.startsWith("/usage/")
  ) {
    return false;
  }
  return true;
}

/**
 * Routes where Echo renders its own standalone right-hand Orchestrator panel/sheet.
 * On thread routes (`/:env/:threadId`, `/draft/:draftId`), Echo merges directly into T3's
 * native thread right panel as the `Echo` surface tab so there is never a duplicate right panel.
 */
export function isStandaloneOrchestratorRoute(pathname: string): boolean {
  if (pathname === "/echo/orbit" || pathname.startsWith("/echo/orbit/")) {
    return false;
  }
  return pathname === "/echo" || pathname.startsWith("/echo/");
}

export function getOrchestratorMaxWidth(viewportWidth?: number): number {
  const vp =
    viewportWidth ??
    (typeof window !== "undefined" && typeof window.innerWidth === "number" && window.innerWidth > 0
      ? window.innerWidth
      : undefined);
  if (vp === undefined || !Number.isFinite(vp)) {
    return ORCHESTRATOR_PANEL_MAX_WIDTH;
  }
  return Math.max(
    ORCHESTRATOR_PANEL_MIN_WIDTH,
    Math.min(ORCHESTRATOR_PANEL_MAX_WIDTH, Math.floor(vp - ORCHESTRATOR_PANEL_MIN_MAIN_WIDTH)),
  );
}

export function clampOrchestratorWidth(width: number, viewportWidth?: number): number {
  if (!Number.isFinite(width)) return ORCHESTRATOR_PANEL_DEFAULT_WIDTH;
  const maxWidth = getOrchestratorMaxWidth(viewportWidth);
  return Math.min(maxWidth, Math.max(ORCHESTRATOR_PANEL_MIN_WIDTH, Math.round(width)));
}

export function isOrchestratorDesktopViewport(): boolean {
  if (typeof window === "undefined") return true;
  if (typeof window.matchMedia === "function") {
    return window.matchMedia(`(min-width: ${ORCHESTRATOR_DESKTOP_BREAKPOINT_PX}px)`).matches;
  }
  if (typeof window.innerWidth === "number") {
    return window.innerWidth >= ORCHESTRATOR_DESKTOP_BREAKPOINT_PX;
  }
  return true;
}

export function readPersistedOrchestratorOpen(): boolean {
  try {
    if (typeof window === "undefined") return false;
    const raw = window.localStorage?.getItem(ORCHESTRATOR_PANEL_OPEN_STORAGE_KEY);
    if (raw === "true" || raw === "1") return true;
    if (raw === "false" || raw === "0") return false;
    return isOrchestratorDesktopViewport();
  } catch {
    return false;
  }
}

function persistOpen(open: boolean): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage?.setItem(ORCHESTRATOR_PANEL_OPEN_STORAGE_KEY, String(open));
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

function readPersistedWidth(): number {
  try {
    if (typeof window === "undefined") return ORCHESTRATOR_PANEL_DEFAULT_WIDTH;
    const raw = window.localStorage?.getItem(ORCHESTRATOR_PANEL_WIDTH_STORAGE_KEY);
    if (!raw) return ORCHESTRATOR_PANEL_DEFAULT_WIDTH;
    return clampOrchestratorWidth(Number(raw));
  } catch {
    return ORCHESTRATOR_PANEL_DEFAULT_WIDTH;
  }
}

function persistWidth(width: number): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage?.setItem(ORCHESTRATOR_PANEL_WIDTH_STORAGE_KEY, String(width));
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

export interface OrchestratorPanelState {
  /** Desktop (>= 1280px) docked panel state (persisted). */
  readonly open: boolean;
  /** Narrow (< 1280px) slide-over sheet state (never persisted, starts closed). */
  readonly mobileOpen: boolean;
  readonly widthPx: number;
  readonly draftPrompt: string | null;
  readonly focusComposerNonce: number;
  readonly setOpen: (open: boolean) => void;
  readonly setMobileOpen: (open: boolean) => void;
  readonly toggle: () => void;
  readonly setWidthPx: (width: number) => void;
  readonly resetWidth: () => void;
  /** Prefills the orchestrator composer without auto-sending (Spec 8.2 / nav.askOrchestrator). */
  readonly prefillPrompt: (prompt: string) => void;
  readonly clearDraftPrompt: () => void;
  /** Opens the panel and focuses the orchestrator composer (triggered by `/` per Spec 5.5). */
  readonly requestFocusComposer: () => void;
}

export const useOrchestratorPanelStore = create<OrchestratorPanelState>((set) => ({
  open: readPersistedOrchestratorOpen(),
  mobileOpen: false,
  widthPx: readPersistedWidth(),
  draftPrompt: null,
  focusComposerNonce: 0,
  setOpen: (next) => {
    if (isOrchestratorDesktopViewport()) {
      persistOpen(next);
      set({ open: next });
    } else {
      set({ mobileOpen: next });
    }
  },
  setMobileOpen: (mobileOpen) => set({ mobileOpen }),
  toggle: () =>
    set((s) => {
      if (isOrchestratorDesktopViewport()) {
        const next = !s.open;
        persistOpen(next);
        return { open: next };
      }
      return { mobileOpen: !s.mobileOpen };
    }),
  setWidthPx: (widthPx) => {
    const clamped = clampOrchestratorWidth(widthPx);
    persistWidth(clamped);
    set({ widthPx: clamped });
  },
  resetWidth: () => {
    persistWidth(ORCHESTRATOR_PANEL_DEFAULT_WIDTH);
    set({ widthPx: ORCHESTRATOR_PANEL_DEFAULT_WIDTH });
  },
  prefillPrompt: (prompt) => {
    if (isOrchestratorDesktopViewport()) {
      persistOpen(true);
      set((s) => ({
        open: true,
        draftPrompt: prompt,
        focusComposerNonce: s.focusComposerNonce + 1,
      }));
    } else {
      set((s) => ({
        mobileOpen: true,
        draftPrompt: prompt,
        focusComposerNonce: s.focusComposerNonce + 1,
      }));
    }
  },
  clearDraftPrompt: () => set({ draftPrompt: null }),
  requestFocusComposer: () => {
    if (isOrchestratorDesktopViewport()) {
      persistOpen(true);
      set((s) => ({
        open: true,
        focusComposerNonce: s.focusComposerNonce + 1,
      }));
    } else {
      set((s) => ({
        mobileOpen: true,
        focusComposerNonce: s.focusComposerNonce + 1,
      }));
    }
  },
}));
