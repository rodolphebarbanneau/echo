import { boardColumnRows, groupBoardColumns, type BoardWidgetId } from "@echo/contracts";
import type { Ref } from "react";
import {
  ArrowDownIcon,
  ArrowDownToLineIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  ArrowUpToLineIcon,
  ArrowLeftRightIcon,
  ChevronDownIcon,
  Columns2Icon,
  MoveIcon,
  Rows2Icon,
  type LucideIcon,
} from "lucide-react";
import {
  Button,
  Menu,
  MenuTrigger,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
} from "../t3";
import { sameBoardSlots } from "./boardDrop";
import { canStackInColumn, type LayoutItem } from "./boardLayout";
import { moveBoardWidget, type BoardMove } from "./boardMoves";

interface Props {
  items: readonly LayoutItem[];
  id: BoardWidgetId;
  singleColumn: boolean;
  titleFor: (id: BoardWidgetId) => string | undefined;
  onMove: (move: BoardMove) => void;
}

function MoveCommands({ items, id, singleColumn, titleFor, onMove }: Props) {
  const source = items.find((item) => item.id === id);
  if (!source) return null;
  const { row } = source.layout;
  const groups = groupBoardColumns(items);
  const group = groups.find((cards) => cards.includes(source))!;
  const stacked =
    group.length > 1 &&
    boardColumnRows(group).some((line) => line.length === 1 && line[0] === source);
  const shared = items.some((item) => item !== source && item.layout.row === row);
  const stackTargets = new Set(groups.filter(canStackInColumn).flat());
  const titles = new Map<string, number>();
  for (const item of items) {
    const title = titleFor(item.id);
    if (title) titles.set(title, (titles.get(title) ?? 0) + 1);
  }
  function command(move: BoardMove, Icon: LucideIcon, label: string) {
    return (
      <MenuItem
        disabled={sameBoardSlots(moveBoardWidget(items, id, move, singleColumn), items)}
        onClick={() => onMove(move)}
      >
        <Icon />
        {label}
      </MenuItem>
    );
  }
  function targets(kind: "before" | "after" | "beside" | "swap", Icon: LucideIcon, label: string) {
    const choices = items.filter((item) => {
      if (item.id === id || !titleFor(item.id)) return false;
      if (kind === "swap") return true;
      if (kind !== "beside" && !stackTargets.has(item)) return false;
      return !sameBoardSlots(moveBoardWidget(items, id, { kind, target: item.id }, false), items);
    });
    if (!choices.length) return null;
    return (
      <MenuSub>
        <MenuSubTrigger>
          <Icon />
          {label}
        </MenuSubTrigger>
        <MenuSubPopup className="w-60">
          {choices.map(({ id: target, layout }) => {
            const title = titleFor(target)!;
            return (
              <MenuItem key={target} title={title} onClick={() => onMove({ kind, target })}>
                <span className="min-w-0 flex-1 truncate">{title}</span>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                  Row {layout.row + 1}
                  {titles.get(title)! > 1 &&
                    ` · Col ${layout.column + 1} · #${(layout.stack ?? 0) + 1}`}
                </span>
              </MenuItem>
            );
          })}
        </MenuSubPopup>
      </MenuSub>
    );
  }
  return (
    <>
      {command("up", ArrowUpIcon, "Move up")}
      {command("down", ArrowDownIcon, "Move down")}
      {singleColumn ? (
        <>
          <MenuSeparator />
          {command("first", ArrowUpToLineIcon, "Move to top")}
          {command("last", ArrowDownToLineIcon, "Move to bottom")}
        </>
      ) : (
        <>
          {command("left", ArrowLeftIcon, stacked ? "Move column left" : "Move left")}
          {command("right", ArrowRightIcon, stacked ? "Move column right" : "Move right")}
          <MenuSeparator />
          {targets("before", ArrowUpToLineIcon, "Stack above")}
          {targets("after", ArrowDownToLineIcon, "Stack below")}
          {targets("beside", Columns2Icon, "Place beside")}
          {targets("swap", ArrowLeftRightIcon, "Swap with")}
          {shared && (
            <>
              <MenuSeparator />
              {command("row-above", Rows2Icon, "New row above")}
              {command("row-below", Rows2Icon, "New row below")}
            </>
          )}
        </>
      )}
    </>
  );
}

export function BoardMoveMenu({
  triggerRef,
  selectedTile,
  ...props
}: Props & {
  triggerRef: Ref<HTMLButtonElement>;
  selectedTile: () => HTMLElement | undefined;
}) {
  const title = props.titleFor(props.id);
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            ref={triggerRef}
            aria-label={"Move " + title}
            data-board-move=""
            variant="ghost"
            size="sm"
            disabled={props.items.length < 2}
            className="-ml-1 max-w-full min-w-0 shrink gap-1.5 px-1.5 data-popup-open:bg-accent"
          />
        }
      >
        <MoveIcon className="size-3.5 text-muted-foreground" />
        <span className="min-w-0 truncate">{title}</span>
        <ChevronDownIcon className="size-3 text-muted-foreground" />
      </MenuTrigger>
      <MenuPopup
        align="start"
        className="w-52"
        finalFocus={(type) => (type === "keyboard" ? selectedTile() : true)}
      >
        <MoveCommands {...props} />
      </MenuPopup>
    </Menu>
  );
}
