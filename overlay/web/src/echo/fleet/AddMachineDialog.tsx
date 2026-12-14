import {
  MACHINE_EXECUTION_SCOPES,
  MachineOptionalScope,
  type EnvironmentId,
  type MachineOptionalScopes,
} from "@echo/contracts";
import {
  AuthAccessWriteScope,
  AuthFilesystemReadScope,
  AuthSourceControlWriteScope,
} from "@t3tools/contracts";
import { PlusIcon } from "lucide-react";
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useEcho, useOptionalEcho } from "../EchoProvider";
import {
  AddEnvironmentDialog,
  Button,
  Checkbox,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Spinner,
  toastManager,
  useEnvironment,
  useEnvironments,
  useEnvironmentScope,
} from "../t3";
import {
  authorizeMachineExecution,
  authorizeWithExecutionLink,
  executionAddresses,
} from "./machineExecution";
import {
  machineAuthorizationError,
  isMachineAuthorizationError,
  type MachineAuthorizationError,
} from "./machineGrant";

type Props = ComponentProps<typeof AddEnvironmentDialog>;
type Capabilities = { readonly connect: boolean; readonly execute: boolean };

const permissions = {
  [AuthFilesystemReadScope]: {
    label: "Read project files",
    description: "Let the workspace inspect files and verify file checks on this machine.",
  },
  [AuthSourceControlWriteScope]: {
    label: "Write to source control",
    description: "Allow branch pushes and pull request creation and merges under your Space rules.",
  },
} satisfies Record<MachineOptionalScope, { label: string; description: string }>;

export function useMachinePermissions() {
  const { activeHostEnvironmentId, state } = useEcho();
  const nativeAdmin = useEnvironmentScope(activeHostEnvironmentId, AuthAccessWriteScope);
  const admin = state.hello?.permissions?.includes(AuthAccessWriteScope) ?? nativeAdmin;
  const online =
    state.status === "connected" &&
    activeHostEnvironmentId !== null &&
    state.hello?.masterEnvironmentId === activeHostEnvironmentId;
  // Old hosts would ignore new grant restrictions and invite all workers.
  const supported = typeof state.hello?.canAddMachine === "boolean";
  return { admin, online, supported, mayAdd: online && state.hello?.canAddMachine === true };
}

// Native callers adding a route or following a link have only requested a device connection.
export function AddMachineDialog(props: Props) {
  const echo = useOptionalEcho();
  if (!echo) return <AddEnvironmentDialog {...props} />;
  return (
    <>
      {!props.prefill && (
        <Button size="xs" variant="ghost-muted" onClick={() => props.onOpenChange(true)}>
          <PlusIcon className="size-3" /> Add machine
        </Button>
      )}
      {props.open &&
        (props.routeTarget || props.prefill ? (
          <AddEnvironmentDialog {...props} hideTrigger />
        ) : (
          <Setup key={echo.activeHostEnvironmentId} {...props} />
        ))}
    </>
  );
}

export function EnableExecutionDialog({
  environmentId,
  onDismiss,
}: {
  readonly environmentId: EnvironmentId;
  readonly onDismiss: () => void;
}) {
  const { environments } = useEnvironments();
  return (
    <Setup
      open
      initialTarget={environmentId}
      savedEnvironments={environments}
      routeTarget={null}
      error={null}
      onErrorChange={() => {}}
      onOpenChange={(open) => {
        if (!open) onDismiss();
      }}
    />
  );
}

function Choice({
  label,
  children,
  checked,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly children: ReactNode;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onChange: () => void;
}) {
  return (
    <label className="flex items-start gap-3 px-3 py-2.5">
      <Checkbox
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        aria-label={label}
      />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-medium leading-4">{label}</span>
        <span className="text-xs text-muted-foreground">{children}</span>
      </span>
    </label>
  );
}

function Setup({
  initialTarget = null,
  ...native
}: Props & { readonly initialTarget?: EnvironmentId | null }) {
  const { activeHostEnvironmentId, activeHostLabel, mutate, state } = useEcho();
  const { environments } = useEnvironments();
  const { admin, mayAdd } = useMachinePermissions();
  const [capabilities, setCapabilities] = useState<Capabilities>({
    connect: initialTarget === null,
    execute: mayAdd,
  });
  const [target, setTarget] = useState<EnvironmentId | null>(initialTarget);
  // Pin the reviewed credential for the lifetime of the dialog. A refresh
  // while editing must not authorize an intervening replacement.
  const [original] = useState(() => {
    const machine = initialTarget && state.environments.get(initialTarget);
    return machine && machine.role === "worker" && machine.status !== "removed" ? machine : null;
  });
  const [selected, setSelected] = useState<MachineOptionalScopes>(() =>
    MachineOptionalScope.literals.filter((scope) => original?.scopes.includes(scope)),
  );
  const [newConnection, setNewConnection] = useState(false);
  const [manual, setManual] = useState(false);
  const [link, setLink] = useState("");
  const [address, setAddress] = useState<string | null>(null);
  const [failure, setFailure] = useState<MachineAuthorizationError | null>(null);
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const available = environments.filter((env) => env.environmentId !== activeHostEnvironmentId);
  const environment = useEnvironment(target);
  const record = target ? state.environments.get(target) : null;
  const targetName = environment?.label ?? record?.name ?? "this machine";
  const workspace = state.hello?.workspaceName ?? activeHostLabel;
  const addresses = executionAddresses(environment);
  const selectedAddress = address && addresses.includes(address) ? address : addresses[0];
  const direct = !target && capabilities.connect;
  const execute = capabilities.execute && mayAdd;
  const needsLink = !direct && (!target || manual || !environment);
  const options = admin ? state.hello?.machineGrantOptions : undefined;
  const editing = !!original && !!options;
  const approved = (!editing && record?.status === "connected") || record?.role === "master";
  const blocked = approved || record?.status === "revocation_pending";
  const denied = selected.some((scope) => !options?.includes(scope));
  const unchanged =
    editing &&
    record?.status === "connected" &&
    MachineOptionalScope.literals.every(
      (scope) => original.scopes.includes(scope) === selected.includes(scope),
    );
  const showPicker = !initialTarget && !newConnection && !busy;
  const close = () => native.onOpenChange(false);

  async function submit(id: EnvironmentId | null, withLink = false) {
    if (!execute || request.current || denied || blocked || unchanged) return;
    if (
      id === activeHostEnvironmentId ||
      (!editing && id && state.environments.get(id)?.status === "connected")
    ) {
      close();
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setFailure(null);
    try {
      const grant = {
        ...(options ? { additionalScopes: selected } : {}),
        ...(editing ? { expectedSessionSecretRef: original.sessionSecretRef } : {}),
      };
      if (withLink) {
        const suppliedLink = link;
        setLink("");
        await authorizeWithExecutionLink(mutate, suppliedLink, id, grant);
      } else if (id) {
        await authorizeMachineExecution({
          environmentId: id,
          workspaceEnvironmentId: activeHostEnvironmentId,
          mutate,
          grant,
          ...(id === target && selectedAddress ? { endpointUrl: selectedAddress } : {}),
          signal: controller.signal,
        });
      } else {
        return;
      }
      if (!controller.signal.aborted) {
        toastManager.add({
          type: "success",
          title: editing ? "Machine permissions updated" : "Workspace execution enabled",
          ...(editing
            ? {
                description:
                  "On stock T3 Code, revoke the previous execution session under Sharing & access on the machine.",
              }
            : {}),
        });
        close();
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const problem = isMachineAuthorizationError(error)
        ? error
        : machineAuthorizationError(
            "connection",
            "Could not authorize this machine. Check the connection and try again.",
          );
      setFailure(problem);
      if (problem.reason === "permission" || problem.reason === "address") setManual(true);
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const controls = (
    <div className={direct ? "mb-4 space-y-3" : "space-y-3"}>
      {showPicker && available.length > 0 && mayAdd && (
        <Select
          value={target ?? ""}
          onValueChange={(value) => {
            const id = available.find((env) => env.environmentId === value)?.environmentId ?? null;
            setTarget(id);
            setSelected([]);
            setLink("");
            setFailure(null);
            setManual(false);
            setAddress(null);
            native.onErrorChange(null);
          }}
        >
          <SelectTrigger aria-label="Machine" className="w-full">
            <SelectValue>{target ? targetName : "New machine"}</SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            <SelectItem value="">New machine</SelectItem>
            {available.map((env) => (
              <SelectItem key={env.environmentId} value={env.environmentId}>
                <span className="truncate">{env.label}</span>
                <span className="text-xs text-muted-foreground">
                  {env.connection.phase === "connected" ? "Connected" : "Offline"}
                </span>
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      )}
      {showPicker && (
        <div className="divide-y divide-border/60 rounded-lg border border-border">
          <Choice
            label="Connect this device"
            checked={target !== null || capabilities.connect}
            disabled={!!target || !mayAdd || !admin}
            onChange={() => {
              setCapabilities({ ...capabilities, connect: !capabilities.connect });
              setLink("");
              setFailure(null);
            }}
          >
            {target
              ? "This device already has a saved connection."
              : "Access projects, threads and tools from this device."}
          </Choice>
          <Choice
            label="Allow workspace execution"
            checked={approved || execute}
            disabled={blocked || !mayAdd}
            onChange={() => {
              setCapabilities({ ...capabilities, execute: !capabilities.execute });
              setSelected([]);
              setLink("");
              setFailure(null);
              setManual(false);
            }}
          >
            {mayAdd ? (
              <>Allow {workspace} to delegate work to this machine with a separate credential.</>
            ) : (
              "A workspace administrator can authorize execution when the workspace is online."
            )}
          </Choice>
        </div>
      )}
      {!busy && execute && !blocked && options && (
        <fieldset className="space-y-1">
          <legend className="text-sm font-medium">Additional workspace permissions</legend>
          <div className="divide-y divide-border/60 rounded-lg border border-border">
            {MachineOptionalScope.literals.map((scope) => {
              const checked = selected.includes(scope);
              const allowed = options.includes(scope);
              return (
                <Choice
                  key={scope}
                  label={permissions[scope].label}
                  checked={checked}
                  disabled={!checked && !allowed}
                  onChange={() => {
                    setSelected(
                      checked ? selected.filter((item) => item !== scope) : [...selected, scope],
                    );
                    setFailure(null);
                    setLink("");
                  }}
                >
                  {allowed
                    ? permissions[scope].description
                    : "Your workspace account cannot grant this permission."}
                </Choice>
              );
            })}
          </div>
          {denied && (
            <p className="text-xs text-warning">
              Remove permissions you cannot grant or ask another administrator to update access.
            </p>
          )}
        </fieldset>
      )}
      {busy ? (
        <p role="status" className="flex items-center gap-2 text-sm">
          <Spinner /> Checking access from {workspace}…
        </p>
      ) : blocked ? (
        <p role="status" className="text-sm">
          {approved
            ? "This machine is already authorized. To change its permissions, open the machine in Environments."
            : "Finish revoking the previous credential before adding this machine again."}
        </p>
      ) : !direct && !execute ? (
        <p role="status" className="text-sm text-muted-foreground">
          {!mayAdd
            ? "Reconnect to the workspace or ask an administrator to authorize execution."
            : target
              ? "This device already has a connection. Enable execution to let the workspace use it."
              : "Choose at least one way to use this machine."}
        </p>
      ) : !direct ? (
        <>
          {failure && (
            <div role="alert" className="space-y-1 text-sm">
              <p>{failure.message}</p>
              {newConnection && (
                <p className="text-xs text-muted-foreground">
                  Your device connection is saved. You can still open projects and threads here.
                </p>
              )}
            </div>
          )}
          {target && environment && (
            <details className="text-xs" open={addresses.length > 1 || !!failure}>
              <summary className="cursor-pointer font-medium">Connection details</summary>
              <div className="mt-2 space-y-2 break-all text-muted-foreground">
                <p>
                  {targetName} · {target}
                </p>
                {addresses.length > 1 ? (
                  <Select value={selectedAddress} onValueChange={(value) => setAddress(value)}>
                    <SelectTrigger aria-label="Address for workspace execution" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      {addresses.map((url) => (
                        <SelectItem key={url} value={url}>
                          {url}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                ) : (
                  <p>{selectedAddress ?? "No address available outside this device."}</p>
                )}
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    setManual(!manual);
                    setLink("");
                  }}
                >
                  {manual ? "Use saved connection" : "Use a separate pairing link"}
                </Button>
              </div>
            </details>
          )}
          {needsLink && (
            <label className="block space-y-2 text-sm">
              <span>Execution pairing link</span>
              <Input
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={link}
                placeholder="Paste a one-time link"
                onChange={(event) => setLink(event.target.value)}
              />
              <span className="block text-xs text-muted-foreground">
                On the machine, open Settings → Sharing &amp; access and create a fresh link with
                only {[...MACHINE_EXECUTION_SCOPES, ...selected].join(", ")}.
              </span>
            </label>
          )}
        </>
      ) : null}
      {!direct && !busy && (
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="outline" onClick={close}>
            {newConnection || blocked || (target && !execute) ? "Done" : "Cancel"}
          </Button>
          {!blocked && execute && (
            <Button
              size="sm"
              disabled={denied || unchanged || (needsLink && !link.trim())}
              onClick={() => void submit(target, needsLink)}
            >
              {failure ? "Retry" : editing ? "Reauthorize" : "Allow workspace execution"}
            </Button>
          )}
        </div>
      )}
    </div>
  );

  return (
    <AddEnvironmentDialog
      {...native}
      hideTrigger
      machine={{
        title: editing
          ? `Edit permissions for ${targetName}`
          : newConnection
            ? `Connected to ${targetName}`
            : initialTarget
              ? `Allow execution on ${targetName}?`
              : "Add machine",
        description: editing
          ? `Replace ${workspace}’s execution credential. Orchestration read and operate access stay enabled. This device’s connection stays separate.`
          : initialTarget || newConnection
            ? `Authorize ${workspace} to run work on this machine with a separate credential.`
            : "Choose how to use this machine.",
        controls,
        showConnectionFields: direct && !busy,
        authorizeExecution: execute,
      }}
      onOpenChange={(open) => {
        if (!request.current) native.onOpenChange(open);
      }}
      onConnected={(id) => {
        if (execute) {
          setNewConnection(true);
          setTarget(id);
          void submit(id);
        }
      }}
    />
  );
}
