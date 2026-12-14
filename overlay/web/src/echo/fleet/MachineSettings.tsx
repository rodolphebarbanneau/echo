import { selectFleetEnvironments } from "@echo/client/state/fleet";
import {
  ECHO_RPC_METHODS,
  echoProviderReady,
  type EnvironmentId,
  type FleetEnvironment,
} from "@echo/contracts";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthFilesystemReadScope,
  AuthSourceControlWriteScope,
} from "@t3tools/contracts";
import { ChevronRightIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { relativeTime } from "../components/EchoBrand";
import { useEcho, useOptionalEcho } from "../EchoProvider";
import {
  AddEnvironmentDialog,
  appAtomRegistry,
  authEnvironment,
  Button,
  EnvironmentRow,
  EnvironmentTransportLabel,
  SettingsRow,
  Switch,
  readEnvironmentScope,
  requestConfirmDialog,
  resolveEnvironmentMachineKind,
  runAtomCommand,
  toastManager,
  useAtomValue,
  useEnvironment,
  useEnvironmentScope,
  useEnvironmentProviders,
  useEnvironments,
  useEnvironmentSessionState,
  usePrimaryEnvironmentId,
  useT3Projects,
} from "../t3";
import { EnableExecutionDialog, useMachinePermissions } from "./AddMachineDialog";
import { matchExecutionSession, readReceipts, receiptKey } from "./executionReceipts";
import { executionAddresses } from "./machineExecution";

export { AddMachineDialog } from "./AddMachineDialog";

export function LocalWorkerSettings() {
  const echo = useOptionalEcho();
  const [desktop] = useState(() => window.desktopBridge?.getEchoHosts?.());
  const [autoStart, setAutoStart] = useState(desktop?.workerAutoStart ?? false);
  const [busy, setBusy] = useState(false);
  const primaryId = usePrimaryEnvironmentId();
  const manage = window.desktopBridge?.manageEchoHost;
  if (!manage || !desktop || desktop.status === "recovery" || echo?.localRole !== "worker")
    return null;

  return (
    <>
      <SettingsRow
        title="Start automatically when I sign in"
        description="Start the local environment when you sign in to this computer. Hosted workspaces have their own startup settings."
        control={
          <Switch
            aria-label="Start automatically when I sign in"
            checked={autoStart}
            disabled={busy}
            onCheckedChange={async (enabled) => {
              setBusy(true);
              try {
                await manage({ kind: "workerAutostart", enabled });
                setAutoStart(enabled);
              } catch {
                toastManager.add({
                  type: "error",
                  title: "Could not update the local startup setting",
                });
              } finally {
                setBusy(false);
              }
            }}
          />
        }
      />
      {primaryId && echo.activeHostEnvironmentId && primaryId !== echo.activeHostEnvironmentId && (
        <LocalExecution key={echo.activeHostEnvironmentId} environmentId={primaryId} />
      )}
    </>
  );
}

function LocalExecution({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const { activeHostLabel, state } = useEcho();
  const { mayAdd } = useMachinePermissions();
  const [open, setOpen] = useState(false);
  const status = state.environments.get(environmentId)?.status;
  if (!mayAdd || (status && status !== "removed" && status !== "auth_failed")) return null;
  return (
    <SettingsRow
      title="Allow workspace to run work here"
      description={`Give ${state.hello?.workspaceName ?? activeHostLabel} permission to assign work to this computer.`}
      control={
        <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
          {status === "auth_failed" ? "Reauthorize" : "Allow execution"}
        </Button>
      }
    >
      {open && (
        <EnableExecutionDialog environmentId={environmentId} onDismiss={() => setOpen(false)} />
      )}
    </SettingsRow>
  );
}

function executionStatus(machine: FleetEnvironment | undefined) {
  if (machine?.role === "master") return "Workspace host";
  switch (machine?.status) {
    case "connected":
      return "Ready";
    case "retrying":
      return "Reconnecting";
    case "auth_failed":
      return "Authorization expired";
    case "revocation_pending":
      return "Disabled · Cleanup pending";
    default:
      return "Disabled";
  }
}

export function MachineBadge({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const machine = useOptionalEcho()?.state.environments.get(environmentId);
  if (!machine || machine.status === "removed") return null;
  return <> · {machine.role === "master" ? "Host" : executionStatus(machine)}</>;
}

// The native list omits the primary machine. The map already draws it and may also
// know machines through peer links. Show only identities absent from the current view.
export function AdditionalMachines({
  shown,
  includeLocal = false,
}: {
  readonly shown: readonly { readonly environmentId: EnvironmentId }[];
  readonly includeLocal?: boolean;
}) {
  const echo = useOptionalEcho();
  if (!echo) return null;
  return <MissingRows shown={shown} includeLocal={includeLocal} />;
}

function MissingRows({
  shown,
  includeLocal,
}: {
  readonly shown: readonly { readonly environmentId: EnvironmentId }[];
  readonly includeLocal: boolean;
}) {
  const { state } = useEcho();
  const { environments } = useEnvironments();
  const ids = new Set(shown.map((item) => item.environmentId));
  const rows = new Set<EnvironmentId>();
  if (includeLocal) {
    for (const env of environments) if (!ids.has(env.environmentId)) rows.add(env.environmentId);
  }
  for (const machine of selectFleetEnvironments(state)) {
    if (!ids.has(machine.environmentId)) rows.add(machine.environmentId);
  }
  return [...rows].map((id) => {
    const env = environments.find((candidate) => candidate.environmentId === id);
    const record = state.environments.get(id);
    return (
      <div key={id}>
        <EnvironmentRow
          kind={env ? resolveEnvironmentMachineKind(env.serverConfig) : "server"}
          label={env?.label ?? record?.name ?? "Machine"}
          subtitle={
            env ? (
              <>
                <EnvironmentTransportLabel environment={env} /> ·{" "}
                {env.connection.phase === "connected" ? "Connected" : "Offline"}
              </>
            ) : (
              "No direct access from this device"
            )
          }
        >
          {!env && record && <ConnectDevice machine={record} />}
        </EnvironmentRow>
        <MachineAccess environmentId={id} />
      </div>
    );
  });
}

function ConnectDevice({ machine }: { readonly machine: FleetEnvironment }) {
  const { environments } = useEnvironments();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <Button variant="outline" size="xs" onClick={() => setOpen(true)}>
        Connect this device
      </Button>
      <AddEnvironmentDialog
        open={open}
        hideTrigger
        routeTarget={null}
        savedEnvironments={environments}
        prefill={{
          environmentId: machine.environmentId,
          label: machine.name,
          host: machine.endpointUrl,
        }}
        error={error}
        onErrorChange={setError}
        onOpenChange={(value) => {
          setOpen(value);
          setError(null);
        }}
      />
    </>
  );
}

export function MachineAccess({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const echo = useOptionalEcho();
  if (!echo) return null;
  return <MachineAccessRow key={echo.activeHostEnvironmentId} environmentId={environmentId} />;
}

function MachineAccessRow({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const { activeHostEnvironmentId, state, mutate } = useEcho();
  const { online, admin, mayAdd } = useMachinePermissions();
  const [details, setDetails] = useState(false);
  const [setup, setSetup] = useState(false);
  const [busy, setBusy] = useState(false);
  const direct = useEnvironment(environmentId);
  const canListSessions = useEnvironmentScope(environmentId, AuthAccessReadScope);
  const canRevokeSessions = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const record = state.environments.get(environmentId);
  const machine = record?.status === "removed" ? undefined : record;
  if (!direct && !machine) return null;
  const name = direct?.label ?? machine?.name;
  const host = environmentId === activeHostEnvironmentId || machine?.role === "master";
  const pending = machine?.status === "revocation_pending";
  const expired = machine?.status === "auth_failed";

  async function disable() {
    if (
      !pending &&
      !(await requestConfirmDialog(
        `Disable workspace execution on “${name}”? This workspace will stop assigning work to it. Your direct device connection will stay available.`,
      ))
    )
      return;
    setBusy(true);
    try {
      const result = await mutate<{ removed: boolean; pending: boolean }>(
        ECHO_RPC_METHODS.fleetRemoveMachine,
        { environmentId, expectedSessionSecretRef: machine?.sessionSecretRef },
      );
      toastManager.add({
        title: result.pending
          ? "Execution disabled. Credential cleanup pending."
          : "Workspace execution disabled",
        type: result.pending ? "warning" : "success",
      });
    } catch {
      toastManager.add({
        type: "error",
        title: "Could not disable execution",
        description: "Reconnect to the workspace host and try again.",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div data-workspace-machine={environmentId} className="space-y-2 px-3 pb-2.5 text-xs sm:px-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pl-7">
        <button
          type="button"
          className="flex min-w-0 items-center gap-1 text-left text-muted-foreground hover:text-foreground"
          aria-label={`Connection details for ${name}`}
          aria-expanded={details}
          onClick={() => setDetails(!details)}
        >
          <span>
            {host ? "Workspace host" : `Workspace execution · ${executionStatus(machine)}`}
            {!online && " · Workspace offline"}
          </span>
          <ChevronRightIcon className={details ? "size-3 rotate-90" : "size-3"} />
        </button>
        {!host && (
          <div className="flex flex-wrap gap-1">
            {(!machine || expired) && mayAdd && (
              <Button variant="outline" size="xs" onClick={() => setSetup(true)}>
                {expired ? "Reauthorize" : "Allow execution"}
              </Button>
            )}
            {machine &&
              !expired &&
              !pending &&
              admin &&
              mayAdd &&
              state.hello?.machineGrantOptions && (
                <Button variant="outline" size="xs" disabled={busy} onClick={() => setSetup(true)}>
                  Edit permissions
                </Button>
              )}
            {machine && admin && (
              <Button
                variant="ghost-muted"
                size="xs"
                disabled={!online || busy}
                onClick={() => void disable()}
              >
                {pending ? "Retry cleanup" : "Disable execution"}
              </Button>
            )}
          </div>
        )}
      </div>
      {pending && (
        <div className="pl-7 text-muted-foreground">
          <p role="status">Execution is disabled. Echo retries credential cleanup automatically.</p>
          {admin &&
          online &&
          activeHostEnvironmentId &&
          direct?.connection.phase === "connected" &&
          canListSessions &&
          canRevokeSessions ? (
            <ExecutionCleanup
              key={machine.sessionSecretRef}
              environmentId={environmentId}
              workspaceId={activeHostEnvironmentId}
              name={machine.name}
              disabled={busy}
              retry={disable}
            />
          ) : (
            <ManualCleanup />
          )}
        </div>
      )}
      {machine?.versionWarning && <p className="pl-7 text-warning">{machine.versionWarning}</p>}
      {details && <MachineDetails environmentId={environmentId} machine={machine} />}
      {setup && (
        <EnableExecutionDialog environmentId={environmentId} onDismiss={() => setSetup(false)} />
      )}
    </div>
  );
}

function ManualCleanup() {
  return (
    <p>
      For a machine running T3 Code, ask its administrator to revoke this workspace’s execution
      session in Sharing &amp; access.
    </p>
  );
}

function ExecutionCleanup({
  environmentId,
  workspaceId,
  name,
  disabled,
  retry,
}: {
  readonly environmentId: EnvironmentId;
  readonly workspaceId: EnvironmentId;
  readonly name: string;
  readonly disabled: boolean;
  readonly retry: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const access = authEnvironment.accessChanges({ environmentId, input: null });
  const result = useAtomValue(access);
  const key = receiptKey(workspaceId, environmentId);
  const session =
    result._tag === "Success" && result.value.type === "snapshot"
      ? matchExecutionSession(result.value.payload.clientSessions, readReceipts(key))
      : null;
  if (!session) return <ManualCleanup />;

  async function revoke() {
    if (active.current || !session) return;
    const request = new AbortController();
    active.current = request;
    setBusy(true);
    try {
      if (
        !(await requestConfirmDialog(
          `Revoke “${session.label}” on “${name}”? Only the execution session issued by this device will be revoked. Your device stays connected.`,
        )) ||
        request.signal.aborted
      )
        return;
      const current = appAtomRegistry.get(access);
      if (
        !readEnvironmentScope(environmentId, AuthAccessWriteScope) ||
        !readEnvironmentScope(environmentId, AuthAccessReadScope) ||
        current._tag !== "Success" ||
        current.value.type !== "snapshot" ||
        matchExecutionSession(current.value.payload.clientSessions, readReceipts(key))
          ?.sessionId !== session.sessionId
      )
        throw new Error("Session changed");
      const revoked = await runAtomCommand(
        appAtomRegistry,
        authEnvironment.revokeClient,
        { environmentId, input: { sessionId: session.sessionId } },
        { reportFailure: false, reportDefect: false },
      );
      if (revoked._tag !== "Success" || !revoked.value.revoked)
        throw new Error("Revocation unconfirmed");
      if (!request.signal.aborted) await retry();
    } catch {
      if (!request.signal.aborted)
        toastManager.add({
          type: "error",
          title: "Could not verify session cleanup",
          description: "Check Sharing & access on this machine, then retry cleanup.",
        });
    } finally {
      active.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }
  return (
    <Button
      className="mt-2"
      size="xs"
      variant="outline"
      disabled={busy || disabled}
      onClick={() => void revoke()}
    >
      Revoke execution session
    </Button>
  );
}

function MachineDetails({
  environmentId,
  machine,
}: {
  readonly environmentId: EnvironmentId;
  readonly machine: FleetEnvironment | undefined;
}) {
  const environment = useEnvironment(environmentId);
  const providers = useEnvironmentProviders().get(environmentId);
  const projects = useT3Projects().filter((project) => project.environmentId === environmentId);
  const { data } = useEnvironmentSessionState(environmentId);
  const permissions = data?.authenticated ? (data.permissions ?? data.scopes) : null;
  const available = providers
    ?.filter(echoProviderReady)
    .map((provider) => provider.displayName ?? provider.driver);
  const endpoint = machine?.endpointUrl || executionAddresses(environment)[0];
  const direct = environment?.connection.phase === "connected";
  const rows = [
    ["Environment ID", environmentId],
    ["Address", endpoint || "Local or tunnel only"],
    ["This device", direct ? "Connected" : environment ? "Offline" : "No direct access"],
    ["Device permissions", permissions?.join(", ") || "Unavailable"],
    [
      "Workspace permissions",
      machine?.role === "master" ? "Workspace host" : machine?.scopes.join(", ") || "None",
    ],
    ...(machine?.role === "worker" && machine.status !== "revocation_pending"
      ? [
          [
            "Read project files",
            machine.scopes.includes(AuthFilesystemReadScope) ? "Granted" : "Not granted",
          ],
          [
            "Write to source control",
            machine.scopes.includes(AuthSourceControlWriteScope) ? "Granted" : "Not granted",
          ],
        ]
      : []),
    [
      "Available providers",
      available?.join(", ") ||
        (direct && providers ? "None ready" : "Requires a direct connection"),
    ],
    [
      "Projects",
      projects.map((project) => project.title).join(", ") ||
        (direct ? "None" : "Requires a direct connection"),
    ],
    ["Last seen by workspace", machine?.lastSeenAt ? relativeTime(machine.lastSeenAt) : "Unknown"],
  ];
  return (
    <dl className="grid min-w-0 grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 pl-7">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0 break-words [overflow-wrap:anywhere]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
