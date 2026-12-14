import type { IsoDateTime } from "@echo/contracts";
import { CalendarIcon, FlagIcon } from "lucide-react";
import { Suspense, useState } from "react";
import {
  Button,
  Calendar,
  preloadCalendar,
  Popover,
  PopoverClose,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
  cn,
  formatShortTimestamp,
  toastManager,
  useClientSettings,
  useFormattingLocale,
  useGT,
  weekStartsOn,
} from "../t3";
import { goalDeadline } from "./GoalView.logic";

type Props = {
  readonly value: IsoDateTime | null;
  readonly onChange: (date: IsoDateTime | null) => void | Promise<void>;
  readonly disabled?: boolean;
} & (
  | { readonly variant: "field"; readonly id: string }
  | { readonly variant: "inline"; readonly overdue: boolean }
);

export function GoalDueDatePicker(props: Props) {
  const { value, onChange, disabled } = props;
  const gt = useGT();
  const locale = useFormattingLocale();
  const timeFormat = useClientSettings((s) => s.timestampFormat);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState(value);
  const selected = draft ? new Date(draft) : undefined;
  const field = props.variant === "field";
  const overdue = !field && props.overdue;
  const date =
    value &&
    new Date(value).toLocaleDateString(locale, {
      calendar: "gregory",
      month: "short",
      day: "numeric",
      ...(field ? { year: "numeric" } : {}),
    });

  const save = async (next: IsoDateTime | null) => {
    if (disabled || saving || next === value) return;
    setSaving(true);
    try {
      await onChange(next);
      setOpen(false);
    } catch (error) {
      toastManager.add({
        title: gt`Could not update the due date`,
        description: error instanceof Error ? error.message : String(error),
        type: "error",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setDraft(value);
        setOpen(next);
      }}
    >
      <PopoverTrigger
        onPointerEnter={preloadCalendar}
        onFocus={preloadCalendar}
        data-goal-due-date={value ?? ""}
        {...(field ? { id: props.id } : {})}
        render={
          <Button
            type="button"
            disabled={disabled || saving}
            variant={field ? "outline" : "ghost"}
            size={field ? "default" : "compact"}
            className={cn(
              field ? "w-full justify-between font-normal sm:w-52" : "-ms-2 h-6 px-1.5",
              !value && "font-normal text-muted-foreground hover:text-foreground",
              overdue && "text-destructive-foreground",
            )}
          />
        }
      >
        {field ? (
          <>
            {date || gt`Choose a date`}
            <CalendarIcon className="size-4 text-muted-foreground" />
          </>
        ) : (
          <>
            <FlagIcon
              className={cn("size-3.5", overdue ? "text-destructive" : value && "text-warning")}
            />
            <span className="tabular-nums">
              {!date ? gt`Set due date` : overdue ? gt`Overdue · ${{ date }}` : gt`Due ${{ date }}`}
            </span>
          </>
        )}
      </PopoverTrigger>
      <Suspense fallback={null}>
        <PopoverPopup align="start" touchBackdrop>
          <div data-goal-due-editor="" className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-3 px-2 pt-2 pb-1">
              <PopoverTitle>{gt`Due date`}</PopoverTitle>
              {draft && (
                <span className="text-xs text-muted-foreground tabular-nums">
                  {gt`${{ time: formatShortTimestamp(draft, timeFormat, locale) }} local`}
                </span>
              )}
            </div>
            <Calendar
              className="[--cell-size:min(--spacing(10),calc((100vw_-_3rem)/7))] sm:[--cell-size:--spacing(9)]"
              mode="single"
              required
              selected={selected}
              {...(selected ? { defaultMonth: selected } : {})}
              {...(weekStartsOn === undefined ? {} : { weekStartsOn })}
              disabled={saving}
              onSelect={(day) => setDraft(goalDeadline(day, value))}
            />
            <div className="flex items-center justify-between gap-2 border-t border-border pt-2">
              {value ? (
                <Button
                  type="button"
                  variant="ghost-muted"
                  disabled={saving}
                  onClick={() => void save(null)}
                >
                  {gt`Clear`}
                </Button>
              ) : (
                <PopoverClose render={<Button type="button" variant="ghost-muted" />}>
                  {gt`Cancel`}
                </PopoverClose>
              )}
              <Button
                type="button"
                disabled={saving || !draft || draft === value}
                onClick={() => void save(draft)}
              >
                {gt`Save`}
              </Button>
            </div>
          </div>
        </PopoverPopup>
      </Suspense>
    </Popover>
  );
}
