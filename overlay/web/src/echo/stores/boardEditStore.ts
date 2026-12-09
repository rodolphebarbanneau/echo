import { create } from "zustand";

interface BoardEditState {
  readonly editing: boolean;
  readonly addWidgetRequestNonce: number;
  readonly newBoardRequestNonce: number;
  readonly pendingAddWidget: boolean;
  readonly pendingNewBoard: boolean;
  readonly setEditing: (editing: boolean) => void;
  readonly toggleEditing: () => void;
  readonly requestAddWidget: () => void;
  readonly requestNewBoard: () => void;
  readonly consumeAddWidget: () => boolean;
  readonly consumeNewBoard: () => boolean;
}

export const useBoardEditStore = create<BoardEditState>((set, get) => ({
  editing: false,
  addWidgetRequestNonce: 0,
  newBoardRequestNonce: 0,
  pendingAddWidget: false,
  pendingNewBoard: false,
  setEditing: (editing) => set({ editing }),
  toggleEditing: () => set((s) => ({ editing: !s.editing })),
  requestAddWidget: () =>
    set((s) => ({
      addWidgetRequestNonce: s.addWidgetRequestNonce + 1,
      pendingAddWidget: true,
    })),
  requestNewBoard: () =>
    set((s) => ({
      newBoardRequestNonce: s.newBoardRequestNonce + 1,
      pendingNewBoard: true,
    })),
  consumeAddWidget: () => {
    if (!get().pendingAddWidget) return false;
    set({ pendingAddWidget: false });
    return true;
  },
  consumeNewBoard: () => {
    if (!get().pendingNewBoard) return false;
    set({ pendingNewBoard: false });
    return true;
  },
}));
