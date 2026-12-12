import type { Board, Space } from "@echo/contracts";
import { FolderRootIcon } from "lucide-react";
import { SpaceIcon } from "../components/SpaceIcon";

export interface BoardOption {
  readonly board: Board;
  readonly space: Space | null;
}

export function boardTargetLabel({ board, space }: BoardOption): string {
  const scope = board.spaceId === null ? "Root" : (space?.name ?? "Unavailable Space");
  return `${scope} · ${board.title}`;
}

/** Reuse the same destination identity in the picker, Studio and placement lists. */
export function BoardTarget({ board, space }: BoardOption) {
  const label = boardTargetLabel({ board, space });
  return (
    <span className="flex min-w-0 items-center gap-2" title={label}>
      {board.spaceId === null ? (
        <FolderRootIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
      ) : space ? (
        <SpaceIcon space={space} size={14} />
      ) : null}
      <span className="truncate">{label}</span>
    </span>
  );
}
