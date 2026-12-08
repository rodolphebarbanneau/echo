import { create } from "zustand";

export const ORCHESTRATOR_PANEL_DEFAULT_WIDTH = 380;
export const ORCHESTRATOR_PANEL_MIN_WIDTH = 300;
export const ORCHESTRATOR_PANEL_MAX_WIDTH = 640;

const WIDTH_STORAGE_KEY = "echo_orchestrator_panel_width_px";

function clampOrchestratorWidth(width: number): number {
  if (!Number.isFinite(width)) return ORCHESTRATOR_PANEL_DEFAULT_WIDTH;
  return Math.min(
    ORCHESTRATOR_PANEL_MAX_WIDTH,
    Math.max(ORCHESTRATOR_PANEL_MIN_WIDTH, Math.round(width)),
  );
}

function readPersistedWidth(): number {
  try {
    if (typeof window === "undefined") return ORCHESTRATOR_PANEL_DEFAULT_WIDTH;
    const raw = window.localStorage.getItem(WIDTH_STORAGE_KEY);
    if (!raw) return ORCHESTRATOR_PANEL_DEFAULT_WIDTH;
    return clampOrchestratorWidth(Number(raw));
  } catch {
    return ORCHESTRATOR_PANEL_DEFAULT_WIDTH;
  }
}

function persistWidth(width: number): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(WIDTH_STORAGE_KEY, String(width));
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

interface OrchestratorPanelState {
  readonly open: boolean;
  readonly widthPx: number;
  readonly draftPrompt: string | null;
  readonly setOpen: (open: boolean) => void;
  readonly toggle: () => void;
  readonly setWidthPx: (width: number) => void;
  readonly resetWidth: () => void;
  /** Prefills the orchestrator composer without auto-sending (Spec 8.2 / nav.askOrchestrator). */
  readonly prefillPrompt: (prompt: string) => void;
  readonly clearDraftPrompt: () => void;
}

export const useOrchestratorPanelStore = create<OrchestratorPanelState>((set) => ({
  open: false,
  widthPx: readPersistedWidth(),
  draftPrompt: null,
  setOpen: (open) => set({ open }),
  toggle: () => set((s) => ({ open: !s.open })),
  setWidthPx: (widthPx) => {
    const clamped = clampOrchestratorWidth(widthPx);
    persistWidth(clamped);
    set({ widthPx: clamped });
  },
  resetWidth: () => {
    persistWidth(ORCHESTRATOR_PANEL_DEFAULT_WIDTH);
    set({ widthPx: ORCHESTRATOR_PANEL_DEFAULT_WIDTH });
  },
  prefillPrompt: (prompt) => set({ open: true, draftPrompt: prompt }),
  clearDraftPrompt: () => set({ draftPrompt: null }),
}));
