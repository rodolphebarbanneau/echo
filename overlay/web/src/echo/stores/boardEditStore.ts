import { create } from "zustand";

interface BoardEditState {
  readonly editing: boolean;
  readonly setEditing: (editing: boolean) => void;
  readonly toggleEditing: () => void;
}

export const useBoardEditStore = create<BoardEditState>((set) => ({
  editing: false,
  setEditing: (editing) => set({ editing }),
  toggleEditing: () => set((s) => ({ editing: !s.editing })),
}));
