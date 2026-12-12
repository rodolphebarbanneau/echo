import type { Board, BoardId, BoardWidget, SpaceId } from "@echo/contracts";
import type { EchoClientState } from "../sync/changeFeed.ts";

export function selectBoardsForScope(
  state: EchoClientState,
  spaceId: SpaceId | null,
): ReadonlyArray<Board> {
  const out: Array<Board> = [];
  for (const board of state.boards.values()) {
    if (board.spaceId === spaceId) out.push(board);
  }
  return out.sort((a, b) => a.position - b.position);
}

export function selectBoardWidgets(
  state: EchoClientState,
  boardId: BoardId,
  includeHidden = false,
): ReadonlyArray<BoardWidget> {
  const out: Array<BoardWidget> = [];
  for (const bw of state.boardWidgets.values()) {
    if (bw.boardId !== boardId) continue;
    if (!includeHidden && bw.hidden) continue;
    out.push(bw);
  }
  return out.sort((a, b) => a.position - b.position);
}
