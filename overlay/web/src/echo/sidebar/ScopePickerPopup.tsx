import { useState, type KeyboardEvent, type ReactNode } from "react";
import {
  ComboboxEmpty,
  ComboboxPopup,
  ComboboxSearchInput,
  TooltipScrollDismissArea,
  useGT,
  useVirtualizedCombobox,
} from "../t3";

export function useScopePicker() {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const combobox = useVirtualizedCombobox();
  function changeOpen(next: boolean) {
    if (!next) combobox.clearHighlight();
    setOpen(next);
    setQuery("");
  }
  return { open, query, setQuery, combobox, changeOpen };
}

export function ScopePickerPopup({
  picker,
  kind,
  scoped,
  filtered,
  onSelect,
  onKeyDown,
  children,
}: {
  readonly picker: ReturnType<typeof useScopePicker>;
  readonly kind: "space" | "orchestrator" | "goal";
  readonly scoped?: boolean;
  readonly filtered: readonly string[];
  readonly onSelect: (key: string) => void;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLInputElement>, key: string | null) => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const { query, setQuery, combobox, changeOpen } = picker;
  const goals = kind === "goal";
  return (
    <ComboboxPopup
      data-space-scope-picker={kind === "space" ? "" : undefined}
      data-orchestrator-scope-picker={kind === "orchestrator" ? "" : undefined}
      data-goal-scope-picker={goals ? "" : undefined}
      align="start"
      collisionAvoidance={{ side: "flip", align: "shift" }}
      className="w-[min(18rem,var(--available-width))] overflow-hidden"
      style={scoped ? { maxHeight: "var(--available-height)" } : undefined}
      finalFocus={(closeType) => closeType === "keyboard"}
      render={<TooltipScrollDismissArea holdPositionOnExit />}
    >
      <ComboboxSearchInput
        aria-label={goals ? gt`Search goals` : gt`Search spaces`}
        placeholder={goals ? gt`Search goals...` : gt`Search spaces...`}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229)
            return;
          const highlighted = combobox.getHighlightedKey();
          // A recycled row can lose its highlight when filtering under the pointer.
          if (
            event.key === "Enter" &&
            !event.ctrlKey &&
            !event.altKey &&
            !event.metaKey &&
            !event.shiftKey &&
            query.trim() &&
            filtered.length === 1 &&
            !highlighted
          ) {
            event.preventDefault();
            event.stopPropagation();
            changeOpen(false);
            onSelect(filtered[0]!);
            return;
          }
          onKeyDown?.(event, highlighted);
        }}
      />
      <ComboboxEmpty>
        {goals ? gt`No matching goals.` : scoped ? gt`No matches.` : gt`No matching spaces.`}
      </ComboboxEmpty>
      {children}
    </ComboboxPopup>
  );
}
