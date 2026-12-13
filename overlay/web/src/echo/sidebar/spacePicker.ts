import type { Action, SpaceId } from "@echo/contracts";

export const ADD = "add";
export const ROOT = "root";
export const ORCHESTRATOR = "orchestrator";
export const SET_UP_BOARD = "set-up-board";
export const NEW_GOAL = "new-goal";
export const SETTINGS = "settings";

/** Count the Root queue and the per-Space queues in one pass, without sorting them. */
export function pendingActionCounts(actions: Iterable<Pick<Action, "status" | "spaceId">>) {
  const counts = new Map<SpaceId | null, number>();
  let total = 0;
  for (const action of actions) {
    if (action.status !== "open") continue;
    total++;
    if (action.spaceId !== null) {
      counts.set(action.spaceId, (counts.get(action.spaceId) ?? 0) + 1);
    }
  }
  counts.set(null, total);
  return counts;
}

/** A null board list is Root. An empty list still belongs to the current Space. */
export function spacePickerItems(
  spaceKeys: Iterable<string>,
  boardKeys: Iterable<string> | null,
  matches: ((key: string) => boolean) | null,
  mode: "sidebar" | "orchestrator" = "sidebar",
) {
  const spaces = [...spaceKeys];
  if (mode === "orchestrator") {
    const keys = [ROOT, ...spaces];
    return {
      keys,
      filtered: matches ? keys.filter(matches) : keys,
      firstBoard: undefined,
      firstAction: undefined,
      shortcutCount: 0,
    };
  }
  const conversation = boardKeys ? [ORCHESTRATOR] : [];
  const boards = boardKeys ? [...boardKeys] : [];
  if (boardKeys && boards.length === 0) boards.push(SET_UP_BOARD);
  const actions = boardKeys ? [NEW_GOAL, SETTINGS] : [];
  const keys = [...conversation, ...boards, ...actions, ADD, ROOT, ...spaces];
  if (!matches) {
    return {
      keys,
      filtered: keys,
      firstBoard: boards[0],
      firstAction: actions[0],
      shortcutCount: conversation.length + boards.length + actions.length,
    };
  }

  // Keep the first matching Space on Enter, even if a board or command also matches.
  const matchingBoards = boards.filter(matches);
  const matchingActions = actions.filter(matches);
  return {
    keys,
    filtered: [
      ...spaces.filter(matches),
      ...conversation.filter(matches),
      ...matchingBoards,
      ...matchingActions,
    ],
    firstBoard: matchingBoards[0],
    firstAction: matchingActions[0],
    shortcutCount: 0,
  };
}
