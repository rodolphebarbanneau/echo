import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  EllipsisIcon,
  ListTreeIcon,
  PencilIcon,
  Undo2Icon,
  UngroupIcon,
  type LucideIcon,
} from "lucide-react";
import { createElement, Fragment, useState } from "react";
import {
  Button,
  buildGroupMenuItems,
  cn,
  contextMenuSourceOf,
  LucideLookup,
  Menu,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
  textDirection,
  useGT,
} from "../t3";
import type { OutlineRow } from "./outline";
import type { RowCommands } from "./SidebarOutline";
import type { OutlineSection } from "./useSidebarOutline";

/** Share T3's add, move and remove commands between sidebar cards and Arrange Spaces. */
export function outlineGroupItems(
  { allowNew, ...scope }: Parameters<typeof buildGroupMenuItems>[0] & { allowNew: boolean },
  messages: Parameters<typeof buildGroupMenuItems>[1],
): RowCommands["items"] {
  const items: RowCommands["items"] = [];
  for (const item of buildGroupMenuItems(scope, messages)) {
    if (item.id === "group" && !allowNew) continue;
    if (item.children && !allowNew)
      items.push({ ...item, children: item.children.filter((child) => child.id !== "group") });
    else items.push(item);
  }
  return items;
}

// These commands have fixed icons. Opening the menu needn't fetch the picker catalogue.
const commandIcons = new Map<string, LucideIcon>([
  ["arrow-down", ArrowDownIcon],
  ["arrow-up", ArrowUpIcon],
  ["list-tree", ListTreeIcon],
  ["pencil", PencilIcon],
  ["undo-2", Undo2Icon],
  ["ungroup", UngroupIcon],
]);

function CommandIcon({ name }: { readonly name: string }) {
  const glyph = commandIcons.get(name);
  if (glyph) return createElement(glyph);
  return <LucideLookup name={name}>{(icon) => (icon ? createElement(icon) : null)}</LucideLookup>;
}

export function GroupCommands({ commands }: Pick<Props, "commands">) {
  const { items, run } = commands();
  function renderCommand({
    id,
    label,
    icon,
    disabled,
    separatorBefore,
    children,
  }: RowCommands["items"][number]) {
    const content = (
      <>
        {icon && <CommandIcon name={icon} />}
        <MenuItemLabel dir={textDirection(label)}>{label}</MenuItemLabel>
      </>
    );
    return (
      <Fragment key={id}>
        {separatorBefore && <MenuSeparator />}
        {children ? (
          <MenuSub>
            <MenuSubTrigger disabled={disabled}>{content}</MenuSubTrigger>
            <MenuSubPopup>{children.map(renderCommand)}</MenuSubPopup>
          </MenuSub>
        ) : (
          <MenuItem disabled={disabled} onClick={() => run(id)}>
            {content}
          </MenuItem>
        )}
      </Fragment>
    );
  }
  return items.map(renderCommand);
}

interface Props {
  row: OutlineRow;
  section: OutlineSection;
  active: boolean;
  searching: boolean;
  commands: () => RowCommands;
  toggle: () => void;
  onMenuOpenChange?: ((open: boolean) => void) | undefined;
}

export function OutlineGroup({
  row,
  section,
  active,
  searching,
  commands,
  toggle,
  onMenuOpenChange,
}: Props) {
  const gt = useGT();
  const [menuOpen, setMenuOpen] = useState(false);
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const setOpen = (open: boolean) => {
    setMenuOpen(open);
    onMenuOpenChange?.(open);
  };
  const { group, key, parent, count } = row;
  if (!group) return null;
  const collapsed = group.collapsed && !searching;
  return (
    <div
      data-echo-row-surface=""
      className="group/thread-group relative flex h-9 min-w-0 shrink-0 items-center pt-1"
      onContextMenu={(event) => {
        if (searching || !event.currentTarget.contains(event.target as Node)) return;
        event.preventDefault();
        const bounds = event.currentTarget.getBoundingClientRect();
        setPoint(
          contextMenuSourceOf(event) === "keyboard" || (event.clientX === 0 && event.clientY === 0)
            ? { x: bounds.left, y: bounds.bottom }
            : { x: event.clientX, y: event.clientY },
        );
        setOpen(true);
      }}
    >
      <button
        type="button"
        data-sidebar-row={key}
        data-sidebar-parent={parent ?? "section:" + section}
        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight"
        aria-expanded={!collapsed}
        onClick={toggle}
        disabled={searching}
        className={cn(
          "flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md ps-1.5 pe-2.5 text-left text-sm font-medium outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring any-pointer-coarse:pe-9",
          active
            ? "text-sidebar-foreground"
            : "text-sidebar-foreground/75 hover:text-sidebar-foreground",
        )}
      >
        <ChevronDownIcon
          className={cn("size-3 shrink-0 text-icon-muted", collapsed && "-rotate-90")}
        />
        <span className="min-w-0 flex-1 truncate" dir={textDirection(group.name)}>
          {group.name}
        </span>
        <span
          className={cn(
            "min-w-3 text-center text-xs font-normal text-secondary-label tabular-nums",
            !searching &&
              "not-any-pointer-coarse:group-has-[[data-sidebar-action-for]:focus-visible]/thread-group:opacity-0 not-any-pointer-coarse:group-any-hover/thread-group:opacity-0",
            menuOpen && "not-any-pointer-coarse:opacity-0",
          )}
        >
          {count}
        </span>
      </button>
      {!searching && (
        <Menu
          open={menuOpen}
          onOpenChange={(open) => {
            if (open) setPoint(null);
            setOpen(open);
          }}
        >
          <span
            className={cn(
              "absolute top-1 end-0.5 bottom-0 flex items-center opacity-0 group-any-hover/thread-group:opacity-100 has-[:focus-visible]:opacity-100 any-pointer-coarse:opacity-100 sm:end-1",
              menuOpen && "opacity-100",
            )}
          >
            <MenuTrigger
              render={
                <Button
                  data-sidebar-action-for={key}
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`Group actions for ${{ name: group.name }}`}
                />
              }
            >
              <EllipsisIcon />
            </MenuTrigger>
          </span>
          <MenuPopup
            align={point ? "start" : "end"}
            {...(point
              ? { sideOffset: 0, anchor: { getBoundingClientRect: () => DOMRect.fromRect(point) } }
              : {})}
          >
            <GroupCommands commands={commands} />
          </MenuPopup>
        </Menu>
      )}
    </div>
  );
}
