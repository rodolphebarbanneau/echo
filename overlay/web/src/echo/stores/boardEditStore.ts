import { create } from "zustand";

export type BoardDialog = "add-widget" | "new-board";

interface BoardEditState {
  readonly editing: boolean;
  readonly pendingDialog: BoardDialog | null;
  readonly startEditing: () => void;
  readonly stopEditing: () => void;
  readonly requestDialog: (dialog: BoardDialog | null) => void;
}

/** Orbit's header can request a new board before the Board face mounts. */
export const useBoardEditStore = create<BoardEditState>((set) => ({
  editing: false,
  pendingDialog: null,
  startEditing: () => set({ editing: true }),
  stopEditing: () => set({ editing: false }),
  requestDialog: (pendingDialog) => set({ pendingDialog }),
}));
