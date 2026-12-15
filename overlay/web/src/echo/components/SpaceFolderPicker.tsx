import { canCreateProjectInEnvironment } from "@t3tools/client-runtime/operations/projects";
import { ChevronDownIcon, FolderPlusIcon } from "lucide-react";
import { useEffect, type Ref } from "react";
import { useEcho } from "../EchoProvider";
import { isRegisteredMachine, type SpaceFolderTarget } from "../sidebar/projectAssignments";
import {
  Button,
  dispatchCommandPalette,
  isCommandPaletteMounted,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  toastManager,
  useCommandPaletteStore,
  useEnvironments,
} from "../t3";

/** Keep the owning form mounted, with only one active modal and focus trap. */
export function usePickingSpaceFolder(formId: string, open: boolean) {
  const picking = useCommandPaletteStore(
    ({ openIntent }) => openIntent?.kind === "space-folder" && openIntent.target.formId === formId,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A route change can remove the draft while its native picker is open.
  useEffect(() => {
    if (!open) return;
    return () => {
      const { openIntent } = useCommandPaletteStore.getState();
      if (openIntent?.kind === "space-folder" && openIntent.target.formId === formId) {
        dispatchCommandPalette({ _tag: "SetOpen", open: false });
      }
    };
  }, [formId, open]);
  return picking;
}

export function SpaceFolderPicker({
  ref,
  formId,
  select,
}: Pick<SpaceFolderTarget, "formId" | "select"> & { readonly ref: Ref<HTMLButtonElement> }) {
  const { state } = useEcho();
  const { environments } = useEnvironments();
  const machines = environments.filter(
    (machine) =>
      isRegisteredMachine(state, machine.environmentId) &&
      canCreateProjectInEnvironment(machine.connection.phase),
  );
  function browse(machine: (typeof machines)[number] | undefined) {
    if (!machine || !isCommandPaletteMounted()) {
      toastManager.add({ type: "error", title: "Connect a machine to add a folder." });
      return;
    }
    dispatchCommandPalette({
      _tag: "OpenSpaceFolder",
      target: { formId, environmentId: machine.environmentId, select },
    });
  }
  const content = (
    <>
      <FolderPlusIcon className="size-3.5" />
      <span>Add folder</span>
    </>
  );
  if (machines.length < 2) {
    return (
      <Button
        ref={ref}
        type="button"
        size="xs"
        variant="ghost-muted"
        onClick={() => browse(machines[0])}
      >
        {content}
      </Button>
    );
  }
  return (
    <Menu>
      <MenuTrigger ref={ref} render={<Button type="button" size="xs" variant="ghost-muted" />}>
        {content}
        <ChevronDownIcon className="size-3" />
      </MenuTrigger>
      <MenuPopup align="end">
        {machines.map((machine) => (
          <MenuItem key={machine.environmentId} onClick={() => browse(machine)}>
            {machine.label}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}
