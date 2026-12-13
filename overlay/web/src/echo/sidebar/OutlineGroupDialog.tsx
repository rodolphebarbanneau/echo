import { ListTreeIcon } from "lucide-react";
import { useState } from "react";
import {
  Button,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Input,
  textDirection,
  useGT,
} from "../t3";
import type { SidebarGroup } from "./outline";
import type { OutlineSection } from "./useSidebarOutline";

export function useUngroupLabel(section: OutlineSection) {
  const gt = useGT();
  if (section === "spaces") return gt`Ungroup spaces`;
  if (section === "actions") return gt`Ungroup actions`;
  return gt`Ungroup goals`;
}

interface Props<Group extends Pick<SidebarGroup, "id" | "name">> {
  kind: "add" | "rename" | "dissolve";
  section: OutlineSection;
  initialName?: string | undefined;
  groups?: readonly Group[] | undefined;
  close: () => void;
  submit: (name: string, existing?: Group) => void;
}

export function OutlineGroupDialog<Group extends Pick<SidebarGroup, "id" | "name"> = SidebarGroup>({
  kind,
  section,
  initialName,
  groups,
  close,
  submit,
}: Props<Group>) {
  const gt = useGT();
  const ungroup = useUngroupLabel(section);
  const [name, setName] = useState(initialName ?? "");
  const title =
    kind === "rename" ? gt`Rename group` : kind === "dissolve" ? ungroup : gt`Add to group`;
  const trimmed = name.trim();
  const query = trimmed.toLowerCase();
  // Like ThreadGroupDialog, typing the name of an existing group joins it.
  const matches =
    kind === "add" ? groups?.filter((g) => g.name.toLowerCase().includes(query)) : null;
  const existing = matches?.find((g) => g.name.toLowerCase() === query);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (kind === "dissolve") submit("");
            else if (trimmed) submit(trimmed, existing);
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <span className="flex items-center gap-2">
                <ListTreeIcon className="size-4" />
                {title}
              </span>
            </DialogTitle>
            {kind === "dissolve" && (
              <DialogDescription>{gt`Items stay in their current list.`}</DialogDescription>
            )}
          </DialogHeader>
          <DialogPanel>
            {kind !== "dissolve" && (
              <Input
                aria-label={gt`Group name`}
                autoFocus
                placeholder={gt`Group name`}
                value={name}
                maxLength={80}
                onChange={(event) => setName(event.target.value)}
              />
            )}
            {matches && matches.length > 0 && (
              <div className="mt-3 flex flex-col">
                {matches.map((group) => (
                  <button
                    key={group.id}
                    type="button"
                    onClick={() => submit(group.name, group)}
                    className="flex h-9 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-accent"
                  >
                    <ListTreeIcon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="truncate" dir={textDirection(group.name)}>
                      {group.name}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              {gt`Cancel`}
            </Button>
            <Button type="submit" disabled={kind !== "dissolve" && !trimmed}>
              {kind === "dissolve"
                ? ungroup
                : kind === "rename"
                  ? gt`Save`
                  : existing
                    ? gt`Add to group`
                    : gt`Create group`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
