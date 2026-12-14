import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Toggle,
  ToggleGroup,
} from "../t3";

// Keep each set of choices on one row, even in a narrow split pane.
export function GoalOptions<Value extends string>({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly value: Value;
  readonly options: readonly { value: Value; label: string }[];
  readonly disabled: boolean;
  readonly onChange: (value: Value) => void;
}) {
  const change = (next: string | null | undefined) => {
    const option = options.find((entry) => entry.value === next);
    if (option && option.value !== value) onChange(option.value);
  };
  return (
    <>
      <Select value={value} disabled={disabled} onValueChange={change}>
        <SelectTrigger aria-label={label} size="sm" className="min-w-0 @min-[34rem]/goal:hidden">
          <SelectValue>{options.find((entry) => entry.value === value)?.label}</SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      <ToggleGroup
        aria-label={label}
        variant="segmented"
        className="hidden @min-[34rem]/goal:flex"
        value={[value]}
        disabled={disabled}
        onValueChange={(values) => change(values[0])}
      >
        {options.map((option) => (
          <Toggle key={option.value} value={option.value}>
            {option.label}
          </Toggle>
        ))}
      </ToggleGroup>
    </>
  );
}
