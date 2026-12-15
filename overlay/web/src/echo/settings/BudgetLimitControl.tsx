import { useEffect, useState } from "react";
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

// Suggestions are local editing aids. Only an explicit switch changes the host policy.
export const SUGGESTED_LIMITS = {
  orchestratorRunsPerHour: 120,
  orchestratorRunsPerDay: 1_000,
  maxToolCallsPerRun: 250,
  maxAutoFollowUpsWithoutProgress: 5,
  reviewMaxRounds: 5,
} as const;

function previousValue(key: string | null, suggestion: number): number {
  if (!key) return suggestion;
  try {
    const saved = Number(window.localStorage.getItem(key));
    if (Number.isSafeInteger(saved) && saved > 0) return saved;
  } catch {
    // Storage is optional on paired devices.
  }
  return suggestion;
}

type LimitProps = {
  readonly id: string;
  readonly hostId: string | null;
  readonly spaceId: string | null;
  readonly field: keyof typeof SUGGESTED_LIMITS;
  readonly ariaLabel: string;
  /** A confirmed host value. Pending writes must never replace a remembered value. */
  readonly value: number | null;
  readonly disabled: boolean;
  readonly onCommit: (next: number | null) => void;
};

export function BudgetLimitControl(props: LimitProps) {
  const { hostId, spaceId, field } = props;
  const scope = JSON.stringify([hostId, spaceId, field]);
  return (
    <LimitEditor key={scope} {...props} storageKey={hostId ? "echo.limit.v1:" + scope : null} />
  );
}

function LimitEditor({
  id,
  ariaLabel,
  field,
  value,
  storageKey,
  disabled,
  onCommit,
}: LimitProps & { readonly storageKey: string | null }) {
  const gt = useGT();
  const [edit, setEdit] = useState<{ base: number | null; amount: number | null }>(() => ({
    base: value,
    amount: value ?? previousValue(storageKey, SUGGESTED_LIMITS[field]),
  }));
  // A feed update, including Turn all off on another client, supersedes the draft.
  if (edit.base !== value) setEdit({ base: value, amount: value ?? edit.base });

  useEffect(() => {
    if (value === null || !storageKey) return;
    try {
      window.localStorage.setItem(storageKey, String(value));
    } catch {
      // Keep using the in-memory preview when browser storage is unavailable.
    }
  }, [storageKey, value]);

  const enabled = value !== null;
  const valid = edit.amount !== null && Number.isSafeInteger(edit.amount) && edit.amount > 0;
  return (
    <div className="flex min-w-0 items-center gap-2">
      <NumberField
        id={id}
        size="sm"
        min={1}
        max={Number.MAX_SAFE_INTEGER}
        step={1}
        disabled={disabled}
        value={edit.amount}
        onValueChange={(amount) => setEdit({ base: value, amount })}
        onValueCommitted={(amount) => {
          if (!enabled) {
            setEdit({ base: value, amount });
            return;
          }
          setEdit({ base: value, amount: value });
          if (amount !== null && Number.isSafeInteger(amount) && amount > 0 && amount !== value)
            onCommit(amount);
        }}
        className="w-44 min-w-0"
      >
        <NumberFieldGroup>
          <NumberFieldDecrement aria-label={`Decrease ${ariaLabel}`} />
          <NumberFieldInput
            aria-label={ariaLabel}
            aria-description={
              enabled ? undefined : gt`Preview only. Turn on the limit to apply it.`
            }
            onKeyDown={commitNumberFieldOnEnter}
          />
          <NumberFieldIncrement aria-label={`Increase ${ariaLabel}`} />
        </NumberFieldGroup>
      </NumberField>
      <span className="w-6 shrink-0 text-right text-xs text-muted-foreground" aria-hidden="true">
        {enabled ? gt`On` : gt`Off`}
      </span>
      <Switch
        checked={enabled}
        disabled={disabled || (!enabled && !valid)}
        aria-label={`Limit ${ariaLabel}`}
        onCheckedChange={(checked) => onCommit(checked ? edit.amount : null)}
      />
    </div>
  );
}
