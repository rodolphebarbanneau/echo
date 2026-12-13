import { selectActiveSpaces } from "@echo/client-runtime/state/spaces";
import type { ActionId, SpaceId } from "@echo/contracts";
import { useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { contextMenuSourceOf, ensureLocalApi, randomUUID, useGT, useMessages } from "../t3";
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
  type SidebarGroup,
} from "./outline";
import { OutlineGroup, outlineGroupItems } from "./OutlineGroup";
import { OutlineGroupDialog, useUngroupLabel } from "./OutlineGroupDialog";
import type { OutlineMove } from "./outlineSort";
import { SortableOutline } from "./SortableOutline";
import { useSidebarOutline, type OutlineSection } from "./useSidebarOutline";

interface MenuItem {
  id: string;
  label: string;
  icon?: string;
  disabled?: boolean;
  separatorBefore?: boolean;
  children?: readonly MenuItem[];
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
            .filter((s) => s.pinned && s.status === "active")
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
  const retained =
    name === "actions" || name === "spaces"
      ? leafIds(stored).filter(
          (id) => !visible.has(id) && (name === "actions" || state.spaces.has(id as SpaceId)),
        )
      : [];
  const sourceIds =
    name === "spaces" && searching
      ? [
          ...selectActiveSpaces(state).map((space) => space.id),
          ...retained.filter((id) => state.spaces.get(id as SpaceId)?.status !== "active"),
        ]
      : [...ids, ...retained];
  const tree = reconcileOutline(stored, sourceIds, pinned);
  const filtered =
    retained.length || searching ? filterOutline(tree, (id) => visible.has(id)) : tree;
  const rows = visibleOutline(filtered, selected ?? null, searching);
  return { ...storage, tree, filtered, rows, pinned, name, searching, selected, count: ids.length };
}

type Edit = { source: string; target?: string; kind: "add" | "rename" | "dissolve" };

export function SidebarOutline({
  model,
  children,
}: {
  model: ReturnType<typeof useSectionRows>;
  children: RowRenderer;
}) {
  const gt = useGT();
  const m = useMessages();
  const { name, tree, rows, pinned, save, searching, saved, selected, count } = model;
  const ungroupLabel = useUngroupLabel(name);
  const [dialog, setDialog] = useState<Edit | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const visible = new Map(rows.map((row) => [row.key, row]));
  const allRows = visibleOutline(tree, null, true);
  const groups = visibleOutline(model.filtered, null, true).filter((row) => row.group);
  const byKey = new Map(allRows.map((row) => [row.key, row]));
  const isPinned = (row: OutlineRow) =>
    pinned?.has(row.group ? leafIds(row.group.children)[0]! : row.key);
  const activeGroups = new Set<string>();
  for (
    let parent = selected && byKey.get(selected)?.parent;
    parent;
    parent = byKey.get(parent)?.parent
  )
    activeGroups.add(parent);
  const canMove = ({ source, target, side }: OutlineMove) => {
    const from = byKey.get(source);
    const to = byKey.get(target);
    if (!from || !to || source === target) return false;
    // Ordering respects the pinned partition. Explicit membership changes may
    // promote a group or take a Space out of a group containing pinned siblings.
    if (side !== "inside" && from.parent === to.parent && isPinned(from) !== isPinned(to))
      return false;
    if (from.group && locate(from.group.children, target)) return false;
    return (
      to.depth + (from.group ? groupHeight(from.group) : 0) + Number(side === "inside") <=
      groupDepthLimit
    );
  };
  // Restore focus with the reordered DOM. Waiting until the next frame can
  // steal a subsequent keyboard selection and move the wrong group.
  const pendingFocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    const key = pendingFocus.current;
    if (key === null) return;
    pendingFocus.current = null;
    list.current
      ?.querySelector<HTMLElement>(
        'li:not([inert])[data-echo-outline-key="' + CSS.escape(key) + '"] [data-sidebar-row]',
      )
      ?.focus({ preventScroll: true });
  });
  const commit = (next: Outline, key: string) => {
    if (next === tree) return;
    pendingFocus.current = key;
    save(next);
  };
  const move = (drop: OutlineMove) => {
    if (!canMove(drop)) return;
    const { source, target, side } = drop;
    if (side === "inside" && !byKey.get(target)?.group) {
      setDialog({ source, target, kind: "add" });
    } else {
      // When the card joins a collapsed group, return focus to its visible heading.
      let focus = source;
      let parent = side === "inside" ? target : byKey.get(target)?.parent;
      while (parent && source !== selected) {
        const row = byKey.get(parent);
        if (row?.group?.collapsed) focus = parent;
        parent = row?.parent;
      }
      commit(moveEntry(tree, source, target, side), focus);
    }
  };
  const destinations = (key: string) =>
    groups
      .filter(
        (dest) =>
          dest.key !== byKey.get(key)?.parent &&
          canMove({ source: key, target: dest.key, side: "inside" }),
      )
      .map((dest) => dest.group!)
      .sort((a, b) => a.name.localeCompare(b.name));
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
      // The native menu prefixes group ids with "group:" when dispatching.
      const targets = destinations(key).map((g) => ({
        id: g.id.slice("group:".length),
        name: g.name,
      }));
      const allowNew = !group && row.depth < groupDepthLimit;
      items.push(...outlineGroupItems({ grouped: !!parent, groups: targets, allowNew }, m));
      if (group) items.push({ id: "dissolve", label: ungroupLabel, icon: "ungroup" });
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
        if (command === "group") setDialog({ source: key, kind: "add" });
        if ((command === "rename" || command === "dissolve") && group)
          setDialog({ source: key, kind: command });
        if (command === "ungroup" && parent) move({ source: key, target: parent, side: "after" });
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
  const submit = (edit: Edit, title: string, existing?: SidebarGroup) => {
    setDialog(null);
    const { source, target } = edit;
    if (
      !visible.has(source) ||
      searching ||
      (target && (!visible.has(target) || !canMove({ source, target, side: "inside" })))
    )
      return;
    if (edit.kind === "dissolve") return changeGroup(source, "ungroup");
    if (existing) return move({ source, target: existing.id, side: "inside" });
    if (!title) return;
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
      <SortableOutline
        list={list}
        rows={rows}
        enabled={!searching && !dialog}
        actions={name === "actions"}
        activeGroups={activeGroups}
        canMove={canMove}
        move={move}
        attributes={(row) => {
          const { key, group, parent } = row;
          const action = name === "actions" && !group;
          return {
            role: action ? "listitem" : "presentation",
            "aria-posinset": action ? row.ordinal : undefined,
            "aria-setsize": action ? count : undefined,
            onContextMenu: group ? undefined : (e) => void openMenu(e, row),
            onKeyDown: (e) => {
              if (
                searching ||
                !e.currentTarget.contains(e.target as Node) ||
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
            },
          };
        }}
      >
        {rows.map((row) =>
          row.group ? (
            <OutlineGroup
              key={row.key}
              row={row}
              section={name}
              active={activeGroups.has(row.key)}
              searching={searching}
              commands={() => commands(row)}
              toggle={() => changeGroup(row.key, "toggle")}
            />
          ) : (
            children(row, () => commands(row))
          ),
        )}
      </SortableOutline>
      {dialog && (
        <OutlineGroupDialog
          kind={dialog.kind}
          section={name}
          initialName={byKey.get(dialog.source)?.group?.name}
          groups={dialog.kind === "add" && !dialog.target ? destinations(dialog.source) : undefined}
          close={() => setDialog(null)}
          submit={(title, existing) => submit(dialog, title, existing)}
        />
      )}
    </>
  );
}
