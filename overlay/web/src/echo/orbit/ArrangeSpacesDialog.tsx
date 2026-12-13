import type { SpaceId } from "@echo/contracts";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ListTreeIcon,
  PencilIcon,
  UngroupIcon,
} from "lucide-react";
import { useState } from "react";
import { SpaceIcon } from "../components/SpaceIcon";
import { SpaceScopeMenu } from "../components/SpaceScopeMenu";
import { groupDepthLimit } from "../sidebar/outline";
import { GroupCommands, outlineGroupItems } from "../sidebar/OutlineGroup";
import { OutlineGroupDialog, useUngroupLabel } from "../sidebar/OutlineGroupDialog";
import { useOrbitLayoutStore } from "../stores/useOrbitLayoutStore";
import { clusterScope } from "../stores/spaceGroups";
import {
  Button,
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Menu,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
  useGT,
  useMessages,
} from "../t3";
import { orbitUnitIds } from "./orbitEngine";
import { ORBIT_LOOSE_SPACE_ID, type OrbitCluster, type OrbitWorldModel } from "./orbitTypes";

type Edit = { kind: "add"; partner?: SpaceId } | { kind: "rename" | "dissolve"; groupId: string };

/** Keyboard and touch alternatives to dragging, including Spaces hidden in group overflow. */
export function ArrangeSpacesDialog({
  world,
  activeCluster,
  onClose,
  onOpenSpace,
}: {
  readonly world: OrbitWorldModel;
  readonly activeCluster: OrbitCluster | null;
  readonly onClose: () => void;
  readonly onOpenSpace: (id: SpaceId) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const ungroup = useUngroupLabel("spaces");
  const spaces = world.spaces.flatMap((item) => (item.record ? [item.record] : []));
  const [selectedId, setSelectedId] = useState<string | undefined>(
    activeCluster?.spaces[0] ?? spaces[0]?.id,
  );
  const [edit, setEdit] = useState<Edit | null>(null);
  const selected = spaces.find((space) => space.id === selectedId) ?? spaces[0];
  const store = useOrbitLayoutStore((s) => s);
  if (!selected) return null;
  const path = world.clusters.filter((item) => item.spaces.includes(selected.id));
  const group = path.at(-1);
  const destinations = world.clusters
    .filter((item) => item.id !== group?.id)
    .sort((a, b) => a.name.localeCompare(b.name));
  const allowNew = path.length < groupDepthLimit;
  const scope = group ? clusterScope(group.id) : "root";
  const pinned = new Set<string>(spaces.filter((space) => space.pinned).map((space) => space.id));
  for (const cluster of world.clusters) {
    if (cluster.spaces.some((spaceId) => pinned.has(spaceId))) pinned.add(cluster.id);
  }

  // Each position belongs to the level where that unit is actually visible.
  const levels = [...path, selected].map((item, depth) => {
    const parent = path[depth - 1];
    const level = parent ? clusterScope(parent.id) : "root";
    const order = orbitUnitIds(world, parent?.id ?? null, store.orderByScope[level]);
    const index = order.indexOf(item.id);
    const canMove = (offset: number) => {
      const neighbor = order[index + offset];
      return (
        !!neighbor &&
        (neighbor === ORBIT_LOOSE_SPACE_ID || pinned.has(neighbor) === pinned.has(item.id))
      );
    };
    const move = (offset: number) => {
      if (!canMove(offset)) return;
      const updated = [...order];
      updated.splice(index, 1);
      updated.splice(index + offset, 0, item.id);
      store.setOrder(level, updated);
      store.setLayoutMode("order");
    };
    return { item, order, index, move, canMove };
  });
  const siblings = new Set(levels.at(-1)!.order);
  const partners = allowNew
    ? spaces.filter((item) => item.id !== selected.id && siblings.has(item.id))
    : [];
  const positions = levels.filter(
    ({ index, canMove }) => index >= 0 && (canMove(-1) || canMove(1)),
  );

  function submit(name: string, existing?: OrbitCluster) {
    setEdit(null);
    if (!selected || selected.id !== selectedId || !edit) return;
    if (edit.kind === "add") {
      if (existing) store.addSpaceToCluster(existing.id, selected.id);
      else if (allowNew && (!edit.partner || siblings.has(edit.partner)))
        store.createCluster(edit.partner ? [selected.id, edit.partner] : [selected.id], {
          name,
          scope,
        });
    } else if (group && group.id === edit.groupId) {
      if (edit.kind === "rename") store.renameCluster(group.id, name);
      else store.dissolveCluster(group.id);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{gt`Arrange Spaces`}</DialogTitle>
          <DialogDescription>{gt`Groups and their order are shared with the sidebar on this device.`}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-4">
            <div className="flex items-center justify-between gap-3 text-sm">
              <span>{gt`Space`}</span>
              <SpaceScopeMenu spaces={spaces} selected={selected} onSelect={setSelectedId} />
            </div>
            <div className="flex items-center justify-between gap-3 text-sm">
              <span className="shrink-0">{gt`Group`}</span>
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={gt`Change group`}
                      className="max-w-3/4"
                    />
                  }
                >
                  <span className="truncate">{group?.name ?? gt`None`}</span>
                  <ChevronDownIcon />
                </MenuTrigger>
                <MenuPopup align="end">
                  <GroupCommands
                    commands={() => ({
                      items: outlineGroupItems(
                        { grouped: !!group, groups: destinations, allowNew },
                        messages,
                      ),
                      run(command) {
                        if (command === "group") setEdit({ kind: "add" });
                        if (command === "ungroup" && group)
                          store.removeSpaceFromCluster(group.id, selected.id);
                        if (command.startsWith("group:"))
                          store.addSpaceToCluster(command.slice("group:".length), selected.id);
                      },
                    })}
                  />
                  {partners.length > 0 && (
                    <MenuSub>
                      <MenuSubTrigger>
                        <ListTreeIcon />
                        {gt`Create group with`}
                      </MenuSubTrigger>
                      <MenuSubPopup>
                        {partners.map((item) => (
                          <MenuItem
                            key={item.id}
                            onClick={() => setEdit({ kind: "add", partner: item.id })}
                          >
                            <SpaceIcon space={item} />
                            <MenuItemLabel>{item.name}</MenuItemLabel>
                          </MenuItem>
                        ))}
                      </MenuSubPopup>
                    </MenuSub>
                  )}
                  {group && (
                    <>
                      <MenuSeparator />
                      <MenuItem onClick={() => setEdit({ kind: "rename", groupId: group.id })}>
                        <PencilIcon />
                        {gt`Rename group`}
                      </MenuItem>
                      <MenuItem onClick={() => setEdit({ kind: "dissolve", groupId: group.id })}>
                        <UngroupIcon />
                        {ungroup}
                      </MenuItem>
                    </>
                  )}
                </MenuPopup>
              </Menu>
            </div>
            {positions.length > 0 && (
              <div className="flex flex-col gap-2 border-t border-border pt-3">
                {positions.map(({ item, index, order, move, canMove }) => (
                  <div
                    key={item.id}
                    role="group"
                    aria-label={item.name}
                    className="flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{item.name}</p>
                      <p className="text-xs text-muted-foreground" role="status">
                        {gt`Position ${{ position: index + 1 }} of ${{ total: order.length }}`}
                      </p>
                    </div>
                    <div className="flex shrink-0 gap-1">
                      <Button
                        size="icon-sm"
                        variant="outline"
                        aria-label={gt`Move up`}
                        disabled={!canMove(-1)}
                        onClick={() => move(-1)}
                      >
                        <ArrowUpIcon />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="outline"
                        aria-label={gt`Move down`}
                        disabled={!canMove(1)}
                        onClick={() => move(1)}
                      >
                        <ArrowDownIcon />
                      </Button>
                    </div>
                  </div>
                ))}
                {store.layoutMode !== "order" && (
                  <p className="text-xs text-muted-foreground">{gt`Moving switches the layout to In order.`}</p>
                )}
              </div>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => {
              onClose();
              onOpenSpace(selected.id);
            }}
          >{gt`Open Space`}</Button>
          <DialogClose render={<Button>{gt`Done`}</Button>} />
        </DialogFooter>
        {edit && (
          <OutlineGroupDialog
            kind={edit.kind}
            section="spaces"
            initialName={edit.kind === "rename" ? group?.name : undefined}
            groups={edit.kind === "add" && !edit.partner ? destinations : undefined}
            close={() => setEdit(null)}
            submit={submit}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}
