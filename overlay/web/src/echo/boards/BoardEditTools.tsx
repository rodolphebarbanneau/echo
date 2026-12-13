import type { Board } from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import { BlocksIcon, Grid2x2PlusIcon, Trash2Icon } from "lucide-react";
import { useEcho } from "../EchoProvider";
import { useBoardEditStore } from "../stores/boardEditStore";
import { Button, MenuItem, SharedTooltipTrigger, cn, toastManager, useGT } from "../t3";
import { isDefaultBoard } from "./BoardView.logic";
import { boardLayoutUnavailable } from "./boardPlacements";

export function useBoardEditing() {
  const { state } = useEcho();
  const editing = useBoardEditStore((s) => s.editing);
  const startEditing = useBoardEditStore((s) => s.startEditing);
  const stopEditing = useBoardEditStore((s) => s.stopEditing);
  const reason = boardLayoutUnavailable(state.hello);
  return {
    editing: editing && !reason,
    startEditing() {
      if (reason) {
        toastManager.add({
          type: "warning",
          title: "Board editor unavailable",
          description: reason,
        });
        return false;
      }
      startEditing();
      return true;
    },
    stopEditing,
  };
}

interface Props {
  board: Board | null;
  onAdd: () => void;
  onExit: () => void;
  onDelete: (board: Board) => void;
  menu?: boolean;
}

/** The same commands appear in both board headers and their compact overflow menus. */
export function BoardEditTools({ board, onAdd, onExit, onDelete, menu }: Props) {
  const gt = useGT();
  const navigate = useNavigate();
  const tools = [
    { label: gt`Add a widget`, icon: Grid2x2PlusIcon, action: onAdd, destructive: false },
    {
      label: gt`All widgets`,
      icon: BlocksIcon,
      action: () => {
        onExit();
        void navigate({ to: "/settings/widgets" });
      },
      destructive: false,
    },
    ...(board && !isDefaultBoard(board)
      ? [
          {
            label: gt`Delete board`,
            icon: Trash2Icon,
            action: () => onDelete(board),
            destructive: true,
          },
        ]
      : []),
  ];
  return tools.map(({ label, icon: Icon, action, destructive }) =>
    menu ? (
      <MenuItem key={label} variant={destructive ? "destructive" : "default"} onClick={action}>
        <Icon className="size-3.5" />
        <span>{label}</span>
      </MenuItem>
    ) : (
      <SharedTooltipTrigger
        key={label}
        label={label}
        side="bottom"
        render={
          <Button
            variant="ghost-muted"
            size="icon-sm"
            aria-label={label}
            className={cn(destructive && "hover:text-destructive-foreground")}
            onClick={action}
          />
        }
      >
        <Icon className="size-4" />
      </SharedTooltipTrigger>
    ),
  );
}
