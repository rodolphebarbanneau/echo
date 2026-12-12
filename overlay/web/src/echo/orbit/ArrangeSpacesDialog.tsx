import type { SpaceId } from "@echo/contracts";
import { ArrowDownIcon, ArrowUpIcon, ChevronDownIcon } from "lucide-react";
import { useState } from "react";
import { SpaceIcon } from "../components/SpaceIcon";
import { SpaceScopeMenu } from "../components/SpaceScopeMenu";
import { useOrbitLayoutStore } from "../stores/orbitLayoutStore";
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
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  useGT,
} from "../t3";
import { rootLayoutOrder } from "./orbitEngine";
import type { OrbitWorldModel } from "./orbitTypes";

/** Keyboard and touch alternatives to dragging, including Spaces hidden in cluster overflow. */
export function ArrangeSpacesDialog({
  world,
  onClose,
  onOpenSpace,
}: {
  readonly world: OrbitWorldModel;
  readonly onClose: () => void;
  readonly onOpenSpace: (id: SpaceId) => void;
}) {
  const gt = useGT();
  const spaces = world.spaces.flatMap((item) => (item.record ? [item.record] : []));
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = spaces.find((space) => space.id === selectedId) ?? spaces[0];
  const store = useOrbitLayoutStore((s) => s);
  const savedOrder = store.orderByScope.root;
  const layout = store.layoutMode;
  if (!selected) return null;
  const cluster = world.clusters.find((item) => item.spaces.includes(selected.id));
  const grouped = new Set(world.clusters.flatMap((item) => item.spaces));
  const partners = spaces.filter((item) => item.id !== selected.id && !grouped.has(item.id));
  const otherClusters = world.clusters.filter((item) => item.id !== cluster?.id);
  const targetId = cluster?.id ?? selected.id;
  const order = rootLayoutOrder(world, savedOrder ?? []);
  const index = order.indexOf(targetId);
  const move = (offset: number) => {
    const next = index + offset;
    if (index < 0 || next < 0 || next >= order.length) return;
    const updated = [...order];
    updated.splice(index, 1);
    updated.splice(next, 0, targetId);
    store.setOrder("root", updated);
    store.setLayoutMode("order");
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{gt`Arrange Spaces`}</DialogTitle>
          <DialogDescription>{gt`Group Spaces and change their order in Overview.`}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-4">
            <div className="flex items-center justify-between gap-3 text-sm">
              <span>{gt`Space`}</span>
              <SpaceScopeMenu spaces={spaces} selected={selected} onSelect={setSelectedId} />
            </div>
            {spaces.length > 1 && (
              <div className="flex items-center justify-between gap-3 text-sm">
                <span className="shrink-0">{gt`Cluster`}</span>
                <Menu>
                  <MenuTrigger
                    render={
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={gt`Change cluster`}
                        className="max-w-3/4"
                      />
                    }
                  >
                    <span className="truncate">{cluster?.name ?? gt`None`}</span>
                    <ChevronDownIcon />
                  </MenuTrigger>
                  <MenuPopup align="end">
                    {cluster && (
                      <MenuItem
                        onClick={() => store.removeSpaceFromCluster(cluster.id, selected.id)}
                      >
                        {gt`Remove from cluster`}
                      </MenuItem>
                    )}
                    {otherClusters.length > 0 && (
                      <MenuGroup>
                        <MenuGroupLabel>{gt`Move to cluster`}</MenuGroupLabel>
                        {otherClusters.map((item) => (
                          <MenuItem
                            key={item.id}
                            onClick={() => store.addSpaceToCluster(item.id, selected.id)}
                          >
                            <span className="truncate">{item.name}</span>
                          </MenuItem>
                        ))}
                      </MenuGroup>
                    )}
                    {partners.length > 0 && (
                      <MenuGroup>
                        <MenuGroupLabel>{gt`Create a cluster with`}</MenuGroupLabel>
                        {partners.map((item) => (
                          <MenuItem
                            key={item.id}
                            onClick={() => store.createCluster([selected.id, item.id])}
                          >
                            <SpaceIcon space={item} />
                            <span className="truncate">{item.name}</span>
                          </MenuItem>
                        ))}
                      </MenuGroup>
                    )}
                  </MenuPopup>
                </Menu>
              </div>
            )}
            {order.length > 1 && (
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p
                    className="text-sm"
                    role="status"
                  >{gt`Position ${{ position: index + 1 }} of ${{ total: order.length }}`}</p>
                  <p className="text-xs text-muted-foreground">
                    {layout !== "order"
                      ? gt`Moving switches the layout to In order.`
                      : cluster
                        ? gt`This moves the entire cluster.`
                        : null}
                  </p>
                </div>
                <div className="flex shrink-0 gap-1">
                  <Button
                    size="icon-sm"
                    variant="outline"
                    aria-label={gt`Move up`}
                    disabled={index <= 0}
                    onClick={() => move(-1)}
                  >
                    <ArrowUpIcon />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="outline"
                    aria-label={gt`Move down`}
                    disabled={index < 0 || index === order.length - 1}
                    onClick={() => move(1)}
                  >
                    <ArrowDownIcon />
                  </Button>
                </div>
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
      </DialogPopup>
    </Dialog>
  );
}
