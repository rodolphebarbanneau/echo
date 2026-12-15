import { useState } from "react";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
  Switch,
  commitNumberFieldOnEnter,
  useGT,
} from "../t3";

const MAX_SAFE_BUDGET = Number.MAX_SAFE_INTEGER;

/**
 * Explicit opt-in control for an optional positive-integer automation budget.
 * `null` means Off (unlimited); any positive safe integer up to `Number.MAX_SAFE_INTEGER` is valid.
 */
export function BudgetLimitControl({
  id,
  ariaLabel,
  value,
  defaultEnabledValue,
  step = 1,
  disabled = false,
  onCommit,
}: {
  readonly id?: string;
  readonly ariaLabel: string;
  readonly value: number | null;
  readonly defaultEnabledValue: number;
  readonly step?: number;
  readonly disabled?: boolean;
  readonly onCommit: (next: number | null) => void;
}) {
  const gt = useGT();
  const [lastEnabledValue, setLastEnabledValue] = useState<number | null>(value);
  const [edit, setEdit] = useState<{ readonly base: number; readonly val: number | null } | null>(
    null,
  );
  const displayValue = value !== null && edit && edit.base === value ? edit.val : value;

  return (
    <div className="flex shrink-0 items-center gap-3">
      {value !== null ? (
        <NumberField
          id={id}
          size="sm"
          min={1}
          max={MAX_SAFE_BUDGET}
          step={step}
          disabled={disabled}
          value={displayValue}
          onValueChange={(next) => {
            setEdit({ base: value, val: next });
          }}
          onValueCommitted={(next) => {
            setEdit(null);
            if (next === null || !Number.isFinite(next)) return;
            const normalized = Math.min(MAX_SAFE_BUDGET, Math.max(1, Math.round(next)));
            if (Number.isSafeInteger(normalized) && normalized >= 1 && normalized !== value) {
              setLastEnabledValue(normalized);
              onCommit(normalized);
            }
          }}
          className="w-44 shrink-0"
        >
          <NumberFieldGroup>
            <NumberFieldDecrement aria-label={`Decrease ${ariaLabel}`} />
            <NumberFieldInput aria-label={ariaLabel} onKeyDown={commitNumberFieldOnEnter} />
            <NumberFieldIncrement aria-label={`Increase ${ariaLabel}`} />
          </NumberFieldGroup>
        </NumberField>
      ) : (
        <span className="text-xs text-muted-foreground">{gt`Off`}</span>
      )}
      <Switch
        id={value === null ? id : undefined}
        checked={value !== null}
        disabled={disabled}
        aria-label={value === null ? ariaLabel : `Limit ${ariaLabel}`}
        onCheckedChange={(checked) => {
          setEdit(null);
          if (checked) {
            onCommit(lastEnabledValue ?? defaultEnabledValue);
          } else {
            if (value !== null) setLastEnabledValue(value);
            onCommit(null);
          }
        }}
      />
    </div>
  );
}
