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
  placeholder,
  scoped,
  filtered,
  onSelect,
  onKeyDown,
  onSearchChange,
  emptyMessage,
  children,
}: {
  readonly picker: ReturnType<typeof useScopePicker>;
  readonly kind: "space" | "orchestrator" | "goal" | "breadcrumb";
  readonly placeholder?: string;
  readonly scoped?: boolean;
  readonly filtered: readonly string[];
  readonly onSelect: (key: string) => void;
  readonly onSearchChange?: ((query: string) => void) | undefined;
  readonly emptyMessage?: string | undefined;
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
      data-breadcrumb-picker={kind === "breadcrumb" ? "" : undefined}
      align="start"
      collisionAvoidance={{ side: "flip", align: "shift" }}
      className={
        kind === "breadcrumb"
          ? "w-[min(24rem,var(--available-width))] overflow-hidden"
          : "w-[min(18rem,var(--available-width))] overflow-hidden"
      }
      style={scoped ? { maxHeight: "var(--available-height)" } : undefined}
      finalFocus={(closeType) => closeType === "keyboard"}
      render={<TooltipScrollDismissArea holdPositionOnExit />}
    >
      <ComboboxSearchInput
        aria-label={
          placeholder?.replace(/(?:\.{3}|…)$/u, "") ??
          (goals ? gt`Search goals` : gt`Search spaces`)
        }
        placeholder={placeholder ?? (goals ? gt`Search goals...` : gt`Search spaces...`)}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          onSearchChange?.(event.target.value);
        }}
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
        {emptyMessage ??
          (goals
            ? gt`No matching goals.`
            : scoped || kind === "breadcrumb"
              ? gt`No matches.`
              : gt`No matching spaces.`)}
      </ComboboxEmpty>
      {children}
    </ComboboxPopup>
  );
}
