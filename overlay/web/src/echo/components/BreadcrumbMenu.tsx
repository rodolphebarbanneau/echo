import { ChevronDownIcon } from "lucide-react";
import type { MouseEventHandler, ReactNode, Ref } from "react";
import { ScopePickerPopup, useScopePicker } from "../sidebar/ScopePickerPopup";
import {
  Combobox,
  ComboboxItem,
  ComboboxTrigger,
  ScopeRowIcon,
  SharedTooltipTrigger,
  VirtualizedComboboxList,
  WorkspaceBreadcrumbText,
  textDirection,
  useComboboxFilter,
  useOrderWhileOpen,
} from "../t3";

export const BREADCRUMB_TITLE_CLASS =
  "group/crumb inline-flex min-h-7 min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-sm text-left font-medium text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [-webkit-app-region:no-drag]";
export const BREADCRUMB_CHEVRON_CLASS =
  "size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/crumb:opacity-100 group-focus-visible/crumb:opacity-100 group-aria-expanded/crumb:opacity-100 group-data-popup-open/crumb:opacity-100 [@media(hover:none)]:opacity-100 [@media(any-pointer:coarse)]:opacity-100";

interface TitleProps {
  readonly label: string;
  readonly ariaLabel: string;
  readonly icon?: ReactNode;
  readonly triggerRef?: Ref<HTMLButtonElement> | undefined;
  readonly onDoubleClick?: MouseEventHandler<HTMLButtonElement> | undefined;
  readonly threadTitle?: boolean;
  readonly orchestrator?: boolean;
}

/** Match the native thread title. The chevron always occupies its slot, even while hidden. */
export function BreadcrumbTrigger({
  label,
  ariaLabel,
  icon,
  threadTitle,
  orchestrator,
  triggerRef,
  onDoubleClick,
}: TitleProps) {
  const Title = threadTitle ? "h2" : "span";
  return (
    <SharedTooltipTrigger
      label={label}
      side="bottom"
      render={
        <ComboboxTrigger
          render={
            <button
              type="button"
              ref={triggerRef}
              onDoubleClick={onDoubleClick}
              aria-label={ariaLabel}
              data-echo-title-switcher=""
              data-echo-orchestrator-switcher={orchestrator ? "" : undefined}
              className={BREADCRUMB_TITLE_CLASS}
            />
          }
        />
      }
    >
      {icon && <span className="me-0.5 shrink-0 [&>svg]:size-4">{icon}</span>}
      <Title className="min-w-0" dir={textDirection(label)}>
        <WorkspaceBreadcrumbText>{label}</WorkspaceBreadcrumbText>
      </Title>
      <ChevronDownIcon
        aria-hidden
        data-thread-title-chevron={threadTitle ? "" : undefined}
        className={BREADCRUMB_CHEVRON_CLASS}
      />
    </SharedTooltipTrigger>
  );
}

export interface BreadcrumbChoice {
  readonly id: string;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly detail?: string | undefined;
  readonly keywords?: string | undefined;
}

interface BreadcrumbMenuProps extends TitleProps {
  readonly placeholder: string;
  readonly items: readonly BreadcrumbChoice[];
  readonly selectedId: string;
  readonly onSelect: (id: string) => void;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly onSearchChange?: ((query: string) => void) | undefined;
  readonly emptyMessage?: string | undefined;
  readonly currentAction?: { label: string; icon: ReactNode; onSelect: () => void } | undefined;
}

// Keep native commands in the same keyboard sequence, outside the identifier namespace.
const COMMAND = "command";
const choiceKey = (row: BreadcrumbChoice) => "item:" + row.id;

export function BreadcrumbMenu({
  placeholder,
  items,
  selectedId,
  onSelect,
  onOpenChange,
  currentAction,
  onSearchChange,
  emptyMessage,
  ...title
}: BreadcrumbMenuProps) {
  const picker = useScopePicker();
  const { open, query, combobox } = picker;
  const filter = useComboboxFilter();
  const ordered = useOrderWhileOpen(items, choiceKey, open);
  const rows = new Map(ordered.map((item) => [choiceKey(item), item]));
  const selected = "item:" + selectedId;
  // Keep the current thread and its native commands together above the siblings.
  // The keyboard order matches the visible rows even in long virtualized lists.
  const keys = [...rows.keys()];
  if (currentAction && rows.has(selected)) {
    keys.splice(keys.indexOf(selected), 1);
    keys.unshift(selected, COMMAND);
  }
  const search = query.trim().normalize("NFC");
  function label(key: string) {
    return key === COMMAND ? (currentAction?.label ?? "") : (rows.get(key)?.label ?? "");
  }
  const filtered = !search
    ? keys
    : keys.filter((key) => {
        const row = rows.get(key);
        return [label(key), row?.detail, row?.keywords].some(
          (value) => value && filter.contains(value.normalize("NFC"), search),
        );
      });
  function changeOpen(next: boolean) {
    picker.changeOpen(next);
    onSearchChange?.("");
    onOpenChange?.(next);
  }
  function select(key: string | null) {
    if (!key) return;
    changeOpen(false);
    if (key === COMMAND) {
      currentAction?.onSelect();
      return;
    }
    const row = rows.get(key);
    if (row && row.id !== selectedId) onSelect(row.id);
  }
  return (
    <Combobox
      items={keys}
      filteredItems={filtered}
      itemToStringLabel={label}
      virtualized
      autoHighlight
      modal={false}
      open={open}
      onOpenChange={(next, details) => {
        if (!details.isCanceled) changeOpen(next);
      }}
      onItemHighlighted={(key, details) => combobox.onItemHighlighted(open, key, details)}
      value={selected}
      onValueChange={select}
    >
      <BreadcrumbTrigger {...title} />
      <ScopePickerPopup
        kind="breadcrumb"
        picker={picker}
        placeholder={placeholder}
        filtered={filtered}
        onSelect={select}
        onSearchChange={onSearchChange}
        emptyMessage={emptyMessage}
      >
        <VirtualizedComboboxList
          items={filtered}
          controller={combobox}
          extraData={{ ordered, selected, currentAction }}
          initialSelectedIndex={keys.indexOf(selected)}
          searchQuery={query}
          renderItem={(key, index) => {
            const row = rows.get(key);
            const name = label(key);
            return (
              <ComboboxItem
                key={key}
                value={key}
                index={index}
                aria-posinset={index + 1}
                aria-setsize={filtered.length}
                aria-selected={key === selected}
                hideIndicator
                data-selected={undefined}
                className={filtered[index - 1] === COMMAND ? "border-t border-border" : undefined}
              >
                <ScopeRowIcon isSelected={key === selected}>
                  {row?.icon ?? currentAction?.icon}
                </ScopeRowIcon>
                <span title={name} dir={textDirection(name)} className="min-w-0 truncate text-sm">
                  {name}
                </span>
                {row?.detail && (
                  <span className="ms-auto max-w-[36%] truncate text-xs text-muted-foreground">
                    {row.detail}
                  </span>
                )}
              </ComboboxItem>
            );
          }}
        />
      </ScopePickerPopup>
    </Combobox>
  );
}
