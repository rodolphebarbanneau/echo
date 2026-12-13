import { selectBoardWidgets } from "@echo/client-runtime/state/boards";
import {
  BOARD_LAYOUT_COLUMNS,
  BOARD_LAYOUT_MIN_WIDTH,
  ECHO_RPC_METHODS,
  maximumWidgetWidth,
  type BoardLayoutCommit,
  type BoardWidget,
} from "@echo/contracts";
import { useState } from "react";
import { useEcho } from "../EchoProvider";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectPopup,
  SelectItem,
  SelectGroup,
  SelectGroupLabel,
  toastManager,
} from "../t3";
import { editBoardLayout, placementWidth, resolveBoardLayout } from "./boardLayout";
import {
  boardLayoutUnavailable,
  layoutSnapshot,
  layoutUpdate,
  resizedPlacements,
} from "./boardPlacements";

const widths = Array.from(
  { length: BOARD_LAYOUT_COLUMNS - BOARD_LAYOUT_MIN_WIDTH + 1 },
  (_, i) => BOARD_LAYOUT_MIN_WIDTH + i,
);

export function BoardWidthSelect({
  placement,
  disabled,
  label,
}: {
  placement: BoardWidget;
  disabled: boolean;
  label: string;
}) {
  const { state, mutate, refreshSnapshot } = useEcho();
  const [pending, setPending] = useState<{
    id: BoardWidget["id"];
    width: number;
    revision: number | null;
  } | null>(null);
  const saving =
    pending?.id === placement.id &&
    (pending.revision === null || state.revision < pending.revision);
  const width = saving ? pending.width : placementWidth(placement);
  const unavailable = boardLayoutUnavailable(state.hello);
  if (unavailable) {
    return (
      <span
        className="text-sm tabular-nums text-muted-foreground"
        title={unavailable}
        aria-label={label}
      >
        {widthPercent(width)}
      </span>
    );
  }
  const board = selectBoardWidgets(state, placement.boardId);
  const items = resolveBoardLayout(board);
  const original = items.find((item) => item.id === placement.id);
  const maxWidth = original ? maximumWidgetWidth(original.layout) : BOARD_LAYOUT_COLUMNS;
  async function resize(nextWidth: number) {
    if (
      !original ||
      saving ||
      nextWidth === width ||
      nextWidth > maxWidth ||
      !widths.includes(nextWidth)
    )
      return;
    const next = editBoardLayout(items, placement.id, { ...original.layout, width: nextWidth });
    const update = layoutUpdate(
      placement.boardId,
      layoutSnapshot(board),
      resizedPlacements(board, next, state.widgets),
    );
    const change = { id: placement.id, width: nextWidth, revision: null };
    setPending(change);
    try {
      const { revision } = await mutate<BoardLayoutCommit>(
        ECHO_RPC_METHODS.boardsSetLayout,
        update,
      );
      setPending((current) => (current === change ? { ...change, revision } : current));
    } catch (error) {
      setPending((current) => (current === change ? null : current));
      toastManager.add({
        type: "error",
        title: "Could not change widget width",
        description: error instanceof Error ? error.message : String(error),
      });
      void refreshSnapshot().catch(() => {
        // An offline Master will be reconciled by the change feed on reconnect.
      });
    }
  }
  return (
    <BoardWidthPicker
      label={label}
      width={width}
      maxWidth={maxWidth}
      disabled={disabled || saving || !original}
      onChange={(value) => void resize(value)}
    />
  );
}

function widthPercent(columns: number) {
  return Math.round((columns / BOARD_LAYOUT_COLUMNS) * 100) + "%";
}

function WidthPreview({ columns }: { columns: number }) {
  return (
    <span className="h-1.5 w-10 shrink-0 rounded-full bg-muted-foreground/20" aria-hidden>
      <span
        className="block h-full rounded-full bg-current"
        style={{ width: widthPercent(columns) }}
      />
    </span>
  );
}

export function BoardWidthPicker({
  label,
  width,
  maxWidth,
  disabled = false,
  toolbar = false,
  onChange,
}: {
  label: string;
  width: number;
  maxWidth: number;
  disabled?: boolean;
  toolbar?: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <Select
      value={String(width)}
      disabled={disabled}
      onValueChange={(value) => {
        if (value !== null && Number(value) !== width) onChange(Number(value));
      }}
    >
      <SelectTrigger
        size="compact"
        className="w-max min-w-0 shrink-0 gap-2 tabular-nums"
        aria-label={label}
      >
        {toolbar ? (
          <span className="text-xs text-muted-foreground">Width</span>
        ) : (
          <WidthPreview columns={width} />
        )}
        <SelectValue className="min-w-[4.5ch] flex-none font-medium">
          {widthPercent(width)}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup alignItemWithTrigger={false} className="min-w-52">
        <SelectGroup>
          <SelectGroupLabel>
            {maxWidth < BOARD_LAYOUT_COLUMNS ? "Move left for wider sizes" : "Board width"}
          </SelectGroupLabel>
          {widths
            .filter((value) => value <= maxWidth)
            .map((value) => (
              <SelectItem key={value} value={String(value)} label={widthPercent(value)}>
                <span className="flex items-center gap-2.5 tabular-nums">
                  <WidthPreview columns={value} />
                  <span className="font-medium">{widthPercent(value)}</span>
                  <span className="ml-auto text-xs text-muted-foreground">{value} columns</span>
                </span>
              </SelectItem>
            ))}
        </SelectGroup>
      </SelectPopup>
    </Select>
  );
}
