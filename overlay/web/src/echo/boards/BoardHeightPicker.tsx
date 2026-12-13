import { BOARD_LAYOUT_MAX_HEIGHT, BOARD_LAYOUT_MIN_HEIGHT } from "@echo/contracts";
import { CheckIcon, ChevronsUpDownIcon } from "lucide-react";
import { useId, useState } from "react";
import {
  Button,
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SelectButton,
} from "../t3";

const presets = [
  { label: "Fit content", rows: 0 },
  { label: "Compact", rows: 3 },
  { label: "Medium", rows: 6 },
  { label: "Tall", rows: 9 },
];

export function BoardHeightPicker({
  height,
  measureRows,
  onChange,
}: {
  height: number;
  measureRows: () => number;
  onChange: (rows: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState<number | null>(null);
  const rangeId = useId();
  const invalid =
    custom !== null &&
    (!Number.isInteger(custom) ||
      custom < BOARD_LAYOUT_MIN_HEIGHT ||
      custom > BOARD_LAYOUT_MAX_HEIGHT);
  const current = height ? height + " rows" : "Fit content";
  function choose(rows: number) {
    setOpen(false);
    if (rows !== height) onChange(rows);
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setCustom(
            height ||
              Math.min(BOARD_LAYOUT_MAX_HEIGHT, Math.max(BOARD_LAYOUT_MIN_HEIGHT, measureRows())),
          );
        }
        setOpen(next);
      }}
    >
      <PopoverTrigger
        aria-label={"Set widget height, " + current}
        render={<SelectButton size="compact" className="w-max min-w-0 shrink-0 gap-2" />}
      >
        <span className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">Height</span>
          <span data-board-height-value="" className="min-w-[8ch] font-medium tabular-nums">
            {current}
          </span>
        </span>
      </PopoverTrigger>
      <PopoverPopup aria-label="Widget height" align="end" padding="none" width="sm">
        <div className="flex flex-col gap-0.5 p-1">
          {presets.map(({ label, rows }) => (
            <Button
              key={rows}
              size="sm"
              variant="ghost"
              aria-pressed={height === rows}
              className="w-full justify-start gap-2 rounded-sm px-2 font-normal aria-pressed:bg-foreground/[0.08] [&_svg]:mx-0"
              onClick={() => choose(rows)}
            >
              <span
                aria-hidden
                className="flex size-4 items-end justify-center text-muted-foreground"
              >
                {rows ? (
                  <span
                    className="w-3 rounded-[2px] border border-current bg-foreground/10"
                    style={{ height: (rows / 9) * 100 + "%" }}
                  />
                ) : (
                  <ChevronsUpDownIcon className="size-4" />
                )}
              </span>
              {label}
              <span className="ml-auto text-xs tabular-nums text-muted-foreground">
                {rows ? rows + " rows" : null}
              </span>
              <span className="size-3.5">
                {height === rows && <CheckIcon className="size-3.5" />}
              </span>
            </Button>
          ))}
        </div>
        <form
          className="flex flex-col gap-2 border-t border-border p-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (custom !== null && !invalid) choose(custom);
          }}
        >
          <span
            id={rangeId}
            className={
              invalid ? "text-xs text-destructive" : "text-xs font-medium text-muted-foreground"
            }
          >
            {invalid ? "Enter a whole number" : "Custom height"} ({BOARD_LAYOUT_MIN_HEIGHT}–
            {BOARD_LAYOUT_MAX_HEIGHT} rows)
          </span>
          <div className="flex items-center gap-2">
            <NumberField
              size="sm"
              min={BOARD_LAYOUT_MIN_HEIGHT}
              max={BOARD_LAYOUT_MAX_HEIGHT}
              allowOutOfRange
              value={custom}
              onValueChange={setCustom}
              className="min-w-0 flex-1"
            >
              <NumberFieldGroup>
                <NumberFieldDecrement aria-label="Decrease height" />
                <NumberFieldInput
                  aria-label="Custom height in rows"
                  aria-describedby={rangeId}
                  aria-invalid={invalid}
                  inputMode="numeric"
                />
                <NumberFieldIncrement aria-label="Increase height" />
              </NumberFieldGroup>
            </NumberField>
            <Button
              size="sm"
              type="submit"
              disabled={invalid || custom === null || custom === height}
            >
              Apply
            </Button>
          </div>
        </form>
      </PopoverPopup>
    </Popover>
  );
}
