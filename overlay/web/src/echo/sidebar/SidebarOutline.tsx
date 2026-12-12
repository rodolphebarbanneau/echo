import { selectActiveSpaces } from "@echo/client-runtime/state/spaces";
import type { ActionId, SpaceId } from "@echo/contracts";
import { ChevronDownIcon, MoreHorizontalIcon } from "lucide-react";
import { useRef, useState, type MouseEvent, type ReactNode } from "react";
import {
  Button,
  cn,
  contextMenuSourceOf,
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  ensureLocalApi,
  Input,
  randomUUID,
  useGT,
} from "../t3";
import { useEcho } from "../EchoProvider";
import {
  entryId,
  filterOutline,
  groupDepthLimit,
  groupHeight,
  leafIds,
  locate,
  moveEntry,
  reconcileOutline,
  replaceEntry,
  swapSiblings,
  visibleOutline,
  type Outline,
  type OutlineRow,
  type Side,
} from "./outline";
import { useOutlineDrag } from "./useOutlineDrag";
import { useSidebarOutline, type OutlineSection } from "./useSidebarOutline";

interface MenuItem {
  id: string;
  label: string;
  icon?: string;
  disabled?: boolean;
  separatorBefore?: boolean;
  children?: MenuItem[];
}

export interface RowCommands {
  items: MenuItem[];
  run: (id: string) => void;
  swap?: { up?: string | undefined; down?: string | undefined };
}

export type RowRenderer = (row: OutlineRow, menu: () => RowCommands) => ReactNode;

interface Props {
  name: OutlineSection;
  spaceId: SpaceId | null;
  ids: readonly string[];
  selected?: string | null | undefined;
  searching: boolean;
}

export function useSectionRows({ name, spaceId, ids, selected, searching }: Props) {
  const { state } = useEcho();
  const storage = useSidebarOutline(spaceId, name);
  const pinned =
    name === "spaces"
      ? new Set(
          Array.from(state.spaces.values())
            .filter((s) => s.pinned)
            .map((s) => String(s.id)),
        )
      : undefined;
  const visible = new Set(ids);
  // A scoped detail queue or a snooze must not erase the other saved placements.
  const stored =
    storage.saved.length && name === "actions"
      ? filterOutline(storage.saved, (id) => {
          const action = state.actions.get(id as ActionId);
          return (
            !!action &&
            (action.status === "open" || action.status === "snoozed") &&
            (spaceId === null || action.spaceId === spaceId)
          );
        })
      : storage.saved;
  const retained = name === "actions" ? leafIds(stored).filter((id) => !visible.has(id)) : [];
  const sourceIds =
    name === "spaces" && searching
      ? selectActiveSpaces(state).map((space) => space.id)
      : [...ids, ...retained];
  const tree = reconcileOutline(stored, sourceIds, pinned);
  const filtered =
    retained.length || searching ? filterOutline(tree, (id) => visible.has(id)) : tree;
  const rows = visibleOutline(filtered, selected ?? null, searching);
  return { ...storage, tree, rows, pinned, name, searching };
}

type Edit = { source: string; target?: string; rename?: boolean; name: string };
type Drop = { source: string; target: string; side: Side };

export function SidebarOutline({
  model,
  children,
}: {
  model: ReturnType<typeof useSectionRows>;
  children: RowRenderer;
}) {
  const gt = useGT();
  const { name, tree, rows, pinned, scope, save, searching, saved } = model;
  const [dialog, setDialog] = useState<Edit | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const visible = new Map(rows.map((row) => [row.key, row]));
  const allRows = visibleOutline(tree, null, true);
  const groups = allRows.filter((row) => row.group);
  const byKey = new Map(allRows.map((row) => [row.key, row]));
  const isPinned = (row: OutlineRow) =>
    pinned?.has(row.group ? leafIds(row.group.children)[0]! : row.key);
  const canMove = ({ source, target, side }: Drop) => {
    const from = byKey.get(source);
    const to = byKey.get(target);
    if (!from || !to || source === target || isPinned(from) !== isPinned(to)) return false;
    if (from.group && locate(from.group.children, target)) return false;
    return (
      to.depth + (from.group ? groupHeight(from.group) : 0) + Number(side === "inside") <=
      groupDepthLimit
    );
  };
  const focusRow = (key: string) => {
    requestAnimationFrame(() =>
      list.current
        ?.querySelector<HTMLElement>(
          '[data-echo-outline-key="' + CSS.escape(key) + '"] [data-sidebar-row]',
        )
        ?.focus({ preventScroll: true }),
    );
  };
  const commit = (next: Outline, key: string) => {
    if (next === tree) return;
    save(next);
    focusRow(key);
  };
  const move = (drop: Drop) => {
    if (!canMove(drop)) return;
    const { source, target, side } = drop;
    if (side === "inside" && !byKey.get(target)?.group) {
      setDialog({ source, target, name: "" });
    } else commit(moveEntry(tree, source, target, side), source);
  };
  const onPointerDown = useOutlineDrag({
    scope,
    enabled: !searching && !dialog,
    canMove: (drop) => visible.has(drop.source) && visible.has(drop.target) && canMove(drop),
    move,
    groupLabel: gt`New group`,
    joinLabel: gt`Move into group`,
  });
  const neighbor = (key: string, delta: number) => {
    const found = locate(tree, key);
    if (!found) return;
    const sibling = found.siblings[found.index + delta];
    return sibling && entryId(sibling);
  };
  const step = (key: string, delta: number) => {
    const target = neighbor(key, delta);
    if (target) move({ source: key, target, side: delta < 0 ? "before" : "after" });
  };
  const changeGroup = (key: string, edit: "toggle" | "ungroup") => {
    commit(
      replaceEntry(tree, key, (row) =>
        typeof row === "string"
          ? [row]
          : edit === "toggle"
            ? [{ ...row, collapsed: !row.collapsed }]
            : row.children,
      ),
      key,
    );
  };
  const commands = (row: OutlineRow): RowCommands => {
    const { key, group, parent } = row;
    const items: MenuItem[] = [];
    // A filtered Space move swaps only the matching siblings, keeping the
    // positions of non-matches intact. The default order lives on the Master.
    const swapSpaces = name === "spaces" && !group && (!saved.length || searching);
    const siblings = swapSpaces
      ? rows.filter(
          (entry) => !entry.group && entry.parent === parent && isPinned(entry) === isPinned(row),
        )
      : [];
    const index = siblings.findIndex((entry) => entry.key === key);
    const up = swapSpaces ? siblings[index - 1]?.key : neighbor(key, -1);
    const down = swapSpaces ? siblings[index + 1]?.key : neighbor(key, 1);
    if (!searching || swapSpaces) {
      const destinations = groups.filter(
        (dest) => dest.key !== parent && canMove({ source: key, target: dest.key, side: "inside" }),
      );
      if (group) items.push({ id: "rename", label: gt`Rename group`, icon: "pencil" });
      items.push(
        {
          id: "up",
          label: gt`Move up`,
          icon: "arrow-up",
          disabled: !up || !canMove({ source: key, target: up, side: "before" }),
        },
        {
          id: "down",
          label: gt`Move down`,
          icon: "arrow-down",
          disabled: !down || !canMove({ source: key, target: down, side: "after" }),
        },
      );
      if (searching) {
        return {
          items,
          ...(!saved.length ? { swap: { up, down } } : {}),
          run(command) {
            const target = command === "up" ? up : command === "down" ? down : undefined;
            if (saved.length && target) commit(swapSiblings(tree, key, target), key);
          },
        };
      }
      if (!group && row.depth < groupDepthLimit)
        items.push({ id: "new-group", label: gt`New group…`, icon: "folder-plus" });
      if (destinations.length)
        items.push({
          id: "group",
          label: gt`Move to group`,
          icon: "folder",
          children: destinations.map((dest) => ({ id: dest.key, label: dest.group!.name })),
        });
      if (parent) items.push({ id: "out", label: gt`Move out of group`, icon: "folder-up" });
      if (group) items.push({ id: "ungroup", label: gt`Ungroup`, icon: "ungroup" });
      if (saved.length)
        items.push({
          id: "reset",
          label: gt`Reset order and groups`,
          separatorBefore: true,
          icon: "undo-2",
        });
    }
    return {
      items,
      ...(swapSpaces ? { swap: { up, down } } : {}),
      run(command) {
        if (searching || (swapSpaces && (command === "up" || command === "down"))) return;
        if (command === "up" || command === "down") step(key, command === "up" ? -1 : 1);
        if (command === "new-group") setDialog({ source: key, name: "" });
        if (command === "rename" && group)
          setDialog({ source: key, name: group.name, rename: true });
        if (command === "ungroup") changeGroup(key, "ungroup");
        if (command === "out" && parent) move({ source: key, target: parent, side: "after" });
        if (command.startsWith("group:")) move({ source: key, target: command, side: "inside" });
        if (command === "reset") save([]);
      },
    };
  };
  const openMenu = async (e: MouseEvent, row: OutlineRow) => {
    if (e.defaultPrevented || searching) return;
    e.preventDefault();
    const menu = commands(row);
    const rect = e.currentTarget.getBoundingClientRect();
    const source = contextMenuSourceOf(e);
    const choice = await ensureLocalApi().contextMenu.show(
      menu.items,
      source === "keyboard" ? { x: rect.left, y: rect.bottom } : { x: e.clientX, y: e.clientY },
      source,
    );
    if (choice) menu.run(choice);
  };
  const submit = (edit: Edit) => {
    const title = edit.name.trim();
    if (!title) return;
    setDialog(null);
    const { source, target } = edit;
    if (
      !visible.has(source) ||
      (target && (!visible.has(target) || !canMove({ source, target, side: "inside" })))
    )
      return;
    const group = { name: title, id: "group:" + randomUUID() };
    const next = target
      ? moveEntry(tree, source, target, "inside", group)
      : replaceEntry(tree, source, (row) =>
          typeof row === "string"
            ? [{ ...group, children: [row], collapsed: false }]
            : [{ ...row, name: title }],
        );
    commit(next, source);
  };
  return (
    <>
      <div
        ref={list}
        role={name === "actions" ? "list" : undefined}
        className="flex min-w-0 flex-col gap-1.5"
        onPointerDown={onPointerDown}
      >
        {rows.map((row) => {
          const { key, group, depth, parent } = row;
          return (
            <div
              key={key}
              data-echo-outline-key={key}
              role="presentation"
              className="relative min-w-0 rounded-lg data-[echo-dragging]:opacity-40 data-[echo-drop=inside]:ring-2 data-[echo-drop=inside]:ring-primary"
              style={depth ? { marginInlineStart: depth * 12 } : undefined}
              onContextMenu={(e) => void openMenu(e, row)}
              onKeyDown={(e) => {
                if (
                  searching ||
                  !e.altKey ||
                  e.ctrlKey ||
                  e.metaKey ||
                  e.shiftKey ||
                  !e.key.startsWith("Arrow")
                )
                  return;
                e.preventDefault();
                e.stopPropagation();
                if (e.key === "ArrowUp") step(key, -1);
                if (e.key === "ArrowDown") step(key, 1);
                if (e.key === "ArrowLeft" && parent)
                  move({ source: key, target: parent, side: "after" });
                const prev = neighbor(key, -1);
                if (e.key === "ArrowRight" && prev)
                  move({ source: key, target: prev, side: "inside" });
              }}
            >
              {group ? (
                <div className="group/outline relative flex h-7 min-w-0 items-center">
                  <button
                    type="button"
                    data-sidebar-row={key}
                    aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight"
                    data-sidebar-parent={parent ?? "section:" + name}
                    aria-expanded={!group.collapsed || searching}
                    disabled={searching}
                    onClick={() => changeGroup(key, "toggle")}
                    className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md ps-1.5 pe-2.5 text-left text-sm font-medium text-sidebar-foreground/75 hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none any-pointer-coarse:pe-9"
                  >
                    <ChevronDownIcon
                      className={cn(
                        "size-3 shrink-0 text-icon-muted",
                        group.collapsed && !searching && "-rotate-90",
                      )}
                    />
                    <span className="min-w-0 flex-1 truncate">{group.name}</span>
                    <span className="text-xs font-normal text-secondary-label tabular-nums not-any-pointer-coarse:group-any-hover/outline:opacity-0 not-any-pointer-coarse:group-has-[[data-sidebar-action-for]:focus-visible]/outline:opacity-0">
                      {row.count}
                    </span>
                  </button>
                  {!searching && (
                    <Button
                      data-sidebar-action-for={key}
                      variant="ghost-muted"
                      size="icon-xs"
                      aria-label={gt`Group actions for ${{ name: group.name }}`}
                      aria-haspopup="menu"
                      className="absolute end-1 opacity-0 group-any-hover/outline:opacity-100 focus-visible:opacity-100 any-pointer-coarse:opacity-100"
                      onClick={(event) => void openMenu(event, row)}
                    >
                      <MoreHorizontalIcon />
                    </Button>
                  )}
                </div>
              ) : (
                children(row, () => commands(row))
              )}
            </div>
          );
        })}
      </div>
      {dialog && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setDialog(null);
          }}
        >
          <DialogPopup className="max-w-sm">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submit(dialog);
              }}
            >
              <DialogHeader>
                <DialogTitle>{dialog.rename ? gt`Rename group` : gt`New group`}</DialogTitle>
                <DialogDescription>{gt`Organize this section on this device.`}</DialogDescription>
              </DialogHeader>
              <DialogPanel>
                <Input
                  autoFocus
                  aria-label={gt`Group name`}
                  placeholder={gt`Group name`}
                  maxLength={80}
                  value={dialog.name}
                  onChange={(e) => setDialog({ ...dialog, name: e.target.value })}
                />
              </DialogPanel>
              <DialogFooter>
                <DialogClose
                  render={<Button type="button" variant="outline">{gt`Cancel`}</Button>}
                />
                <Button type="submit" disabled={!dialog.name.trim()}>
                  {dialog.rename ? gt`Save` : gt`Create group`}
                </Button>
              </DialogFooter>
            </form>
          </DialogPopup>
        </Dialog>
      )}
    </>
  );
}
