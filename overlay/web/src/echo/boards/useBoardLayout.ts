import { ECHO_RPC_METHODS, type BoardId, type BoardWidget, type WidgetSize } from "@echo/contracts";
import { useRef, useState } from "react";
import { useEcho } from "../EchoProvider";
import { toastManager } from "../t3";
import { sameBoardSlots } from "./boardDrop";
import { resolveBoardLayout, type LayoutItem } from "./boardLayout";
import {
  canKeepLayoutHistory,
  historySnapshot,
  layoutSnapshot,
  resetPlacements,
  resizedPlacements,
  sameLayout,
  saveLayoutBatch,
  type LayoutBatch,
  type LayoutHistory as History,
  type LayoutSnapshot as Snapshot,
} from "./boardPlacements";

function materialize(widgets: readonly BoardWidget[], draft: Snapshot) {
  const sources = new Map(widgets.map((widget) => [widget.id, widget]));
  return draft.flatMap(({ boardWidgetId, size, layout, position }) => {
    const source = sources.get(boardWidgetId);
    if (!source) return [];
    const { layout: _previous, ...rest } = source;
    return [{ ...rest, size, position, ...(layout && { layout }) }];
  });
}

/** Only layout fields participate in history. Live configuration and results always win. */
export function useBoardLayout(
  boardId: BoardId,
  widgets: readonly BoardWidget[],
  getDefaultSize: (widget: BoardWidget) => WidgetSize,
) {
  const { mutate, refreshSnapshot, state } = useEcho();
  const [history, setHistory] = useState<(History & { revision: number | null }) | null>(null);
  const queue = useRef<LayoutBatch | null>(null);
  const incoming = layoutSnapshot(widgets);
  if (
    history &&
    !canKeepLayoutHistory(history.present, history.revision, incoming, state.revision)
  ) {
    setHistory(null);
  }
  const { past, present, future } = history ?? { past: [], present: incoming, future: [] };
  const placements = history ? materialize(widgets, present) : widgets;
  const items = resolveBoardLayout(placements);

  async function save(change: History) {
    setHistory({ ...change, revision: null });
    if (queue.current && history) {
      queue.current.next = change;
      return;
    }
    const batch: LayoutBatch = {
      next: change,
      confirmed:
        history && history.revision !== null ? { ...history, revision: history.revision } : null,
    };
    queue.current = batch;
    try {
      await saveLayoutBatch(boardId, present, batch, (update) =>
        mutate(ECHO_RPC_METHODS.boardsSetLayout, update),
      );
    } catch (error) {
      if (queue.current !== batch) return;
      toastManager.add({
        type: "error",
        title: "Could not save board layout",
        description: error instanceof Error ? error.message : String(error),
      });
      void refreshSnapshot().catch(() => {
        // The connection's own retry loop will resume the feed if the Master is offline.
      });
    } finally {
      if (queue.current === batch) {
        queue.current = null;
        // A concurrent add, hide or removal may already have invalidated this history.
        const confirmed = batch.confirmed;
        setHistory((current) => current && confirmed);
      }
    }
  }

  function record(next: Snapshot) {
    if (sameLayout(present, next)) return;
    void save({
      past: [...past.slice(-49), historySnapshot(present, items)],
      present: next,
      future: [],
    });
  }

  function commit(next: readonly LayoutItem[]) {
    if (sameBoardSlots(items, next)) return;
    record(resizedPlacements(placements, next, state.widgets));
  }

  return {
    items,
    placements,
    saving: history?.revision === null,
    commit,
    canUndo: past.length > 0,
    canRedo: future.length > 0,
    undo() {
      const previous = past.at(-1);
      if (previous)
        void save({ past: past.slice(0, -1), present: previous, future: [present, ...future] });
    },
    redo() {
      const next = future[0];
      if (next) void save({ past: [...past, present], present: next, future: future.slice(1) });
    },
    reset() {
      record(resetPlacements(placements, items, getDefaultSize));
    },
  };
}
