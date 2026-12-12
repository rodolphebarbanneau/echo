import { SpaceIcon } from "../components/SpaceIcon";
import {
  selectActiveDevices,
  selectDeviceGrants,
  selectFleetEnvironments,
} from "@echo/client-runtime/state/fleet";
import { selectActiveSpaces } from "@echo/client-runtime/state/spaces";
import {
  ECHO_RPC_METHODS,
  type Device,
  type EnrolmentCredential,
  type EnvironmentId,
  type FleetEnvironment,
  type ThreadId,
} from "@echo/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AlertTriangleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  CrownIcon,
  HelpCircleIcon,
  PlusIcon,
  QrCodeIcon,
  RefreshCwIcon,
  ServerIcon,
  ShieldOffIcon,
  Trash2Icon,
} from "lucide-react";
import { useId, useState } from "react";
import { formatShortDate, relativeTime } from "../components/EchoBrand";
import { useEcho } from "../EchoProvider";
import type { EchoLocalRole, EchoMasterProbeInfo } from "../stores/echoMasterStore";
import {
  AddEnvironmentDialog,
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  AlertTitle,
  Badge,
  Button,
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
  ConnectionStatusDot,
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  EnvironmentRow,
  useSetEnvironmentPinned,
  FoldedSettingsSection,
  InlineButton,
  Input,
  Label,
  LoadBalancingSettings,
  PullRequestRoutingSettings,
  QRCodeSvg,
  SavedBackendListRow,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SettingsGroup,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
  Skeleton,
  Spinner,
  Toggle,
  ToggleGroup,
  cn,
  connectionPhaseDotClassName,
  environmentCatalog,
  isDesktopLocalConnectionTarget,
  isElectron,
  requestConfirmDialog,
  resolveEnvironmentMachineKind,
  toastManager,
  useAtomCommand,
  useEnvironments,
  usePrimaryEnvironment,
  useSearchableSetting,
  useT3ThreadShells,
  type EnvironmentPresentation,
} from "../t3";

function envStatusMeta(status: FleetEnvironment["status"]): {
  readonly label: string;
  readonly dotClass: string;
  readonly pingClass: string | null;
} {
  switch (status) {
    case "connected":
      return { label: "Connected", dotClass: "bg-success", pingClass: null };
    case "retrying":
      return {
        label: "Connecting",
        dotClass: "bg-warning",
        pingClass: "bg-warning/60 duration-2000",
      };
    case "auth_failed":
      return { label: "Auth failed", dotClass: "bg-destructive", pingClass: null };
    default:
      return { label: "Offline", dotClass: "bg-muted-foreground/40", pingClass: null };
  }
}

function formatVersion(version: string | null | undefined): string | null {
  if (!version) return null;
  return version.startsWith("v") ? version : `v${version}`;
}

function makeUniqueDeviceLabel(rawLabel: string, existingDevices: ReadonlyArray<Device>): string {
  const base = rawLabel.trim();
  const existingLower = new Set(existingDevices.map((d) => d.label.trim().toLowerCase()));
  if (!existingLower.has(base.toLowerCase())) {
    return base;
  }
  let suffix = 2;
  while (existingLower.has(`${base} (${suffix})`.toLowerCase())) {
    suffix += 1;
  }
  return `${base} (${suffix})`;
}

const AUTO_MASTER_VALUE = "__auto__";

const LOCAL_ROLE_COPY: Record<
  EchoLocalRole,
  {
    readonly label: string;
    readonly description: string;
    readonly confirmTitle: string;
    readonly confirmBody: string;
    readonly confirmCta: string;
  }
> = {
  master: {
    label: "Master",
    description:
      "Runs Echo Master (orchestration, spaces, goals, rules) and local agents on this computer.",
    confirmTitle: "Run Echo Master on this computer?",
    confirmBody:
      "Echo will restart and run Echo Master along with your local server on this computer.",
    confirmCta: "Restart as Master",
  },
  worker: {
    label: "Worker",
    description:
      "Runs local agents and repositories on this computer without booting a local Echo Master, so a remote VPS can own Echo Master.",
    confirmTitle: "Switch this computer to Worker mode?",
    confirmBody:
      "Echo will restart with the local Echo Master disabled (ECHO_ENABLED=0). Your local repositories and agents stay available here while your remote server owns Echo Master.",
    confirmCta: "Restart as Worker",
  },
  off: {
    label: "Client only",
    description:
      "Runs no server on this computer. Echo Desktop acts purely as a client connected to your remote server(s).",
    confirmTitle: "Switch to Client-only mode?",
    confirmBody:
      "Echo will restart without running a server on this computer. Any local agents and terminals running here will stop. Your remote servers and history are unaffected.",
    confirmCta: "Restart as Client only",
  },
};

function probeStatusLabel(probe: EchoMasterProbeInfo | undefined): string {
  switch (probe?.status) {
    case "master":
      return "Echo Master ready";
    case "worker_only":
      return "Worker only (no Echo)";
    case "checking":
      return "Checking…";
    case "auth_error":
      return "Auth required";
    case "offline":
      return "Offline";
    default:
      return "Not checked";
  }
}

function LocalMachineRoleSetting({
  currentRole,
  pendingRole,
  onRequestRoleChange,
  onCancelPendingRole,
}: {
  readonly currentRole: EchoLocalRole;
  readonly pendingRole: EchoLocalRole | null;
  readonly onRequestRoleChange: (role: EchoLocalRole) => void;
  readonly onCancelPendingRole: () => void;
}) {
  const [isUpdating, setIsUpdating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const desktopBridge = typeof window !== "undefined" ? window.desktopBridge : undefined;
  const canSetRole = Boolean(
    desktopBridge?.setEchoLocalRole || desktopBridge?.setLocalEnvironmentEnabled,
  );
  if (!canSetRole) return null;

  const currentMeta = LOCAL_ROLE_COPY[currentRole];
  const pendingMeta = pendingRole ? LOCAL_ROLE_COPY[pendingRole] : null;

  const applyRoleChange = async () => {
    if (!pendingRole || isUpdating) return;
    setIsUpdating(true);
    setError(null);
    try {
      if (desktopBridge?.setEchoLocalRole) {
        await desktopBridge.setEchoLocalRole(pendingRole);
      } else if (desktopBridge?.setLocalEnvironmentEnabled) {
        await desktopBridge.setLocalEnvironmentEnabled(pendingRole !== "off");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update local machine role.");
      setIsUpdating(false);
    }
  };

  return (
    <>
      <SettingsRow
        title="Local server role"
        description={currentMeta.description}
        control={
          <ToggleGroup
            value={[currentRole]}
            onValueChange={(next) => {
              const chosen = next[0] as EchoLocalRole | undefined;
              if (!chosen || chosen === currentRole) return;
              setError(null);
              onRequestRoleChange(chosen);
            }}
            variant="outline"
            size="sm"
          >
            <Toggle value="master" disabled={isUpdating}>
              Master
            </Toggle>
            <Toggle value="worker" disabled={isUpdating}>
              Worker
            </Toggle>
            <Toggle value="off" disabled={isUpdating}>
              Client only
            </Toggle>
          </ToggleGroup>
        }
      />

      <AlertDialog
        open={pendingRole !== null}
        onOpenChange={(open) => {
          if (isUpdating) return;
          if (!open) {
            setError(null);
            onCancelPendingRole();
          }
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{pendingMeta?.confirmTitle}</AlertDialogTitle>
            <AlertDialogDescription>{pendingMeta?.confirmBody}</AlertDialogDescription>
          </AlertDialogHeader>
          {error ? <p className="px-6 pb-4 text-sm text-destructive">{error}</p> : null}
          <AlertDialogFooter>
            <AlertDialogClose disabled={isUpdating} render={<Button variant="outline" />}>
              Cancel
            </AlertDialogClose>
            <Button
              variant={pendingRole === "off" ? "destructive" : "default"}
              disabled={isUpdating}
              onClick={() => void applyRoleChange()}
            >
              {isUpdating ? (
                <>
                  <Spinner size="sm" />
                  <span>Restarting…</span>
                </>
              ) : (
                pendingMeta?.confirmCta
              )}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

/**
 * Unified T3-native Settings → Environments page (`/settings/connections`).
 * Lets the user choose which machine owns Echo Master (local vs remote VPS), configure this
 * desktop's local role (Master / Worker / Client only), and manage connected servers & workers.
 */
export function EchoEnvironmentsSettings() {
  const {
    state,
    mutate,
    activeMasterEnvironmentId,
    activeMasterLabel,
    activeMasterIsRemote,
    preferredMasterEnvironmentId,
    setPreferredMasterEnvironmentId,
    masterProbes,
    localRole,
    refreshMasterProbes,
    retryConnection,
  } = useEcho();
  const t3Threads = useT3ThreadShells();
  const searchableSetting = useSearchableSetting();
  const { environments: t3Environments } = useEnvironments();
  const primaryEnvironment = usePrimaryEnvironment();
  const setPinned = useSetEnvironmentPinned();
  const removeEnvironment = useAtomCommand(environmentCatalog.remove, { reportFailure: false });
  const setEnvironmentEnabled = useAtomCommand(environmentCatalog.setEnabled, {
    reportFailure: false,
  });

  const addWorkerFormId = useId();
  const [addWorkerDialogOpen, setAddWorkerDialogOpen] = useState(false);
  const [pairingUrl, setPairingUrl] = useState("");
  const [workerName, setWorkerName] = useState("");
  const [addWorkerError, setAddWorkerError] = useState<string | null>(null);
  const [pairingHelpOpen, setPairingHelpOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [probingMasters, setProbingMasters] = useState(false);
  const [pendingLocalRole, setPendingLocalRole] = useState<EchoLocalRole | null>(null);
  const [removeWorkerTarget, setRemoveWorkerTarget] = useState<FleetEnvironment | null>(null);

  const [addBackendDialogOpen, setAddBackendDialogOpen] = useState(false);
  const [routeTarget, setRouteTarget] = useState<EnvironmentPresentation | null>(null);
  const [savedBackendError, setSavedBackendError] = useState<string | null>(null);
  const [removingSavedEnvironmentId, setRemovingSavedEnvironmentId] =
    useState<EnvironmentId | null>(null);

  const isConnecting = state.status === "connecting" || state.status === "disconnected";
  const isOffline = state.status === "unavailable";
  const desktopBridge = typeof window !== "undefined" ? window.desktopBridge : undefined;

  const fleetEnvironments = selectFleetEnvironments(state);
  const masterEnv = fleetEnvironments.find((e) => e.environmentId === activeMasterEnvironmentId) ?? null;
  const workerEnvs = fleetEnvironments.filter((e) => e.role === "worker");
  const envMap = new Map<EnvironmentId, FleetEnvironment>(
    fleetEnvironments.map((e) => [e.environmentId, e]),
  );

  const savedEnvironments = t3Environments.filter(
    (environment) => environment.entry.target._tag !== "PrimaryConnectionTarget",
  );
  const listedEnvironments = savedEnvironments.filter(
    (environment) => !isDesktopLocalConnectionTarget(environment.entry.target),
  );
  const workerEnvIds = new Set<string>(workerEnvs.map((e) => e.environmentId));
  const extraSavedEnvironments = listedEnvironments.filter(
    (environment) => !workerEnvIds.has(environment.environmentId),
  );
  const fleetEnvIds = new Set<string>(fleetEnvironments.map((e) => e.environmentId));
  const nonFleetSavedEnvironments = extraSavedEnvironments.filter(
    (environment) => !fleetEnvIds.has(environment.environmentId),
  );

  const loadBalancingEnvironments = [
    ...(primaryEnvironment ? [primaryEnvironment] : []),
    ...savedEnvironments.filter((environment) => environment.entry.enabled),
  ].filter((environment) => environment.connection.phase !== "unsupported");

  const totalCount = fleetEnvironments.length + nonFleetSavedEnvironments.length;
  const onlineCount =
    fleetEnvironments.filter((e) => e.status === "connected").length +
    nonFleetSavedEnvironments.filter((e) => e.connection.phase === "connected").length;

  // Count only active, non-deleted, non-archived, non-orchestrator work threads per environment
  const orchestratorThreadIds = new Set<ThreadId>();
  if (state.rootOrchestratorThreadId) {
    orchestratorThreadIds.add(state.rootOrchestratorThreadId);
  }
  for (const space of state.spaces.values()) {
    if (space.orchestratorThreadId) {
      orchestratorThreadIds.add(space.orchestratorThreadId);
    }
  }
  for (const widget of state.widgets.values()) {
    if (widget.builderThreadId) {
      orchestratorThreadIds.add(widget.builderThreadId);
    }
  }

  const threadCountByEnv = new Map<string, number>();
  for (const t of t3Threads) {
    if (t.deletedAt || t.archivedAt || orchestratorThreadIds.has(t.id)) continue;
    threadCountByEnv.set(t.environmentId, (threadCountByEnv.get(t.environmentId) ?? 0) + 1);
  }

  // Build "What runs where" mapping from active spaces, members, and preferred machines
  const activeSpaces = selectActiveSpaces(state);
  const spaceEnvironmentRows = activeSpaces.map((space) => {
    const repoCountByEnv = new Map<EnvironmentId, number>();
    for (const member of state.members) {
      if (member.spaceId !== space.id) continue;
      repoCountByEnv.set(
        member.project.environmentId,
        (repoCountByEnv.get(member.project.environmentId) ?? 0) + 1,
      );
    }
    const policyMachines = state.policies.get(space.id)?.machines ?? [];
    const envIds: Array<EnvironmentId> = [];
    const seen = new Set<EnvironmentId>();
    for (const envId of policyMachines) {
      if (!seen.has(envId)) {
        seen.add(envId);
        envIds.push(envId);
      }
    }
    for (const envId of repoCountByEnv.keys()) {
      if (!seen.has(envId)) {
        seen.add(envId);
        envIds.push(envId);
      }
    }
    return {
      space,
      environments: envIds.map((envId) => ({
        envId,
        env: envMap.get(envId) ?? null,
        repoCount: repoCountByEnv.get(envId) ?? 0,
      })),
    };
  });

  const handleAddBackendDialogOpenChange = (open: boolean) => {
    setAddBackendDialogOpen(open);
    if (open) {
      setRouteTarget(null);
    } else {
      setSavedBackendError(null);
    }
  };

  const openAddRoute = (target: EnvironmentPresentation) => {
    setRouteTarget(target);
    setSavedBackendError(null);
    setAddBackendDialogOpen(true);
  };

  const handleSetSavedBackendEnabled = async (environmentId: EnvironmentId, enabled: boolean) => {
    setSavedBackendError(null);
    const result = await setEnvironmentEnabled({ environmentId, enabled });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      const message =
        error instanceof Error
          ? error.message
          : enabled
            ? "Failed to switch the environment on."
            : "Failed to switch the environment off.";
      setSavedBackendError(message);
      toastManager.add({
        type: "error",
        title: enabled ? "Could not switch environment on" : "Could not switch environment off",
        description: message,
      });
    }
  };

  const handleRemoveSavedBackend = async (environment: EnvironmentPresentation) => {
    const confirmed = await requestConfirmDialog(
      `Remove ${environment.label} from this device?\nThis forgets its pairing, credentials, and cached threads here. Switch it off instead to keep it saved.`,
      { variant: "destructive" },
    );
    if (confirmed !== true) return;
    setRemovingSavedEnvironmentId(environment.environmentId);
    setSavedBackendError(null);
    const result = await removeEnvironment(environment.environmentId);
    setRemovingSavedEnvironmentId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      const message = error instanceof Error ? error.message : "Failed to remove environment.";
      setSavedBackendError(message);
      toastManager.add({
        type: "error",
        title: "Could not remove environment",
        description: message,
      });
      return;
    }
    if (preferredMasterEnvironmentId === environment.environmentId) {
      setPreferredMasterEnvironmentId(null);
    }
  };

  const handleAddWorker = async () => {
    const trimmed = pairingUrl.trim();
    if (!trimmed || busy) return;
    setAddWorkerError(null);
    setBusy(true);
    try {
      await mutate(ECHO_RPC_METHODS.fleetAddWorker, {
        pairingUrl: trimmed,
        ...(workerName.trim() ? { name: workerName.trim() } : {}),
      });
      setPairingUrl("");
      setWorkerName("");
      setPairingHelpOpen(false);
      setAddWorkerDialogOpen(false);
      toastManager.add({ title: "Worker connected", type: "success" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setAddWorkerError(msg);
      toastManager.add({
        title: "Couldn't connect worker",
        description: msg,
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmRemoveWorker = async () => {
    if (!removeWorkerTarget || busy) return;
    const target = removeWorkerTarget;
    setBusy(true);
    try {
      await mutate(ECHO_RPC_METHODS.fleetRemoveWorker, {
        environmentId: target.environmentId,
      });
      setRemoveWorkerTarget(null);
      toastManager.add({ title: `Removed "${target.name}"` });
    } catch (err) {
      toastManager.add({
        title: "Couldn't save change",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const activeMasterT3Env = activeMasterEnvironmentId
    ? (t3Environments.find((e) => e.environmentId === activeMasterEnvironmentId) ?? null)
    : null;
  const masterLabel =
    activeMasterT3Env?.label ??
    (activeMasterLabel !== "No Echo Master" ? activeMasterLabel : null) ??
    masterEnv?.name ??
    "No Echo Master";
  const masterVersion = formatVersion(
    masterEnv?.t3Version ?? activeMasterT3Env?.serverConfig?.environment.serverVersion ?? null,
  );
  const masterStatusMeta =
    state.status === "connected" && masterEnv
      ? envStatusMeta(masterEnv.status)
      : state.status === "connecting"
        ? {
            label: "Connecting",
            dotClass: "bg-warning",
            pingClass: "bg-warning/60 duration-2000",
          }
        : activeMasterT3Env
          ? {
              label:
                state.status === "unavailable"
                  ? "Echo unavailable"
                  : activeMasterT3Env.connection.phase === "connected"
                    ? "Connected"
                    : activeMasterT3Env.connection.phase === "connecting" ||
                        activeMasterT3Env.connection.phase === "reconnecting"
                      ? "Connecting"
                      : "Offline",
              dotClass:
                state.status === "unavailable"
                  ? "bg-destructive"
                  : connectionPhaseDotClassName(activeMasterT3Env.connection.phase),
              pingClass:
                state.status !== "unavailable" &&
                (activeMasterT3Env.connection.phase === "connecting" ||
                  activeMasterT3Env.connection.phase === "reconnecting")
                  ? "bg-warning/60 duration-2000"
                  : null,
            }
          : {
              label: isOffline ? "Offline" : "Connecting",
              dotClass: isOffline ? "bg-muted-foreground/40" : "bg-warning",
              pingClass: isOffline ? null : "bg-warning/60 duration-2000",
            };
  const masterWorkCount = masterEnv ? (threadCountByEnv.get(masterEnv.environmentId) ?? 0) : 0;
  const masterEndpointDisplay =
    activeMasterT3Env?.displayUrl ??
    (masterEnv?.endpointUrl && !masterEnv.endpointUrl.includes("127.0.0.1")
      ? masterEnv.endpointUrl
      : null);
  const masterSubtitleParts = [
    activeMasterIsRemote ? "Remote Master" : "Local Master",
    masterStatusMeta.label,
    masterEndpointDisplay,
    masterVersion,
    masterEnv?.lastSeenAt ? `Seen ${relativeTime(masterEnv.lastSeenAt)}` : null,
    masterWorkCount > 0
      ? `${masterWorkCount} active ${masterWorkCount === 1 ? "thread" : "threads"}`
      : null,
  ].filter((part): part is string => part !== null);

  const masterSelectValue = preferredMasterEnvironmentId ?? AUTO_MASTER_VALUE;
  const selectableMasterEnvs = t3Environments.filter(
    (env) => !isDesktopLocalConnectionTarget(env.entry.target),
  );
  const hasExplicitMissingMaster =
    preferredMasterEnvironmentId !== null &&
    !selectableMasterEnvs.some((e) => e.environmentId === preferredMasterEnvironmentId);

  const handleRefreshProbes = async () => {
    if (probingMasters) return;
    setProbingMasters(true);
    try {
      await refreshMasterProbes();
    } finally {
      setProbingMasters(false);
    }
  };

  const handleSelectMaster = (nextValue: string | null) => {
    if (!nextValue) return;
    if (nextValue === AUTO_MASTER_VALUE) {
      setPreferredMasterEnvironmentId(null);
      toastManager.add({
        title: "Echo Master set to Auto",
        description: "Uses local Master when enabled, or automatically connects to a remote Master.",
      });
      return;
    }
    const targetEnvId = nextValue as EnvironmentId;
    const match = selectableMasterEnvs.find((e) => e.environmentId === targetEnvId);
    setPreferredMasterEnvironmentId(targetEnvId);
    toastManager.add({
      title: `Echo Master switched to ${match?.label ?? targetEnvId}`,
      type: "success",
    });
  };

  const sectionDescription =
    isConnecting && totalCount === 0
      ? "Syncing servers… Connect remote VPS / Tailscale / SSH machines or register workers under your Echo Master."
      : `${onlineCount}/${totalCount} online · Connect remote servers to this app or register workers so Echo Master can orchestrate across machines.`;

  const remoteEnvironmentsSearch = searchableSetting("remote-environments");

  return (
    <SettingsPageContainer>
      {/* 1. Echo Master selection — first-class choice between local computer and any remote VPS */}
      <SettingsSection
        id="echo-master"
        title="Echo Master"
        description="Choose which server owns Echo's orchestrator, spaces, goals, rules, and actions. Host Master on an always-on VPS or run it locally."
        headerAction={
          <div className="flex items-center gap-1.5">
            <Button
              size="xs"
              variant="outline"
              disabled={probingMasters}
              onClick={() => void handleRefreshProbes()}
            >
              <RefreshCwIcon className={cn("size-3", probingMasters && "animate-spin")} />
              <span>Check servers</span>
            </Button>
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                setRouteTarget(null);
                setSavedBackendError(null);
                setAddBackendDialogOpen(true);
              }}
            >
              <ServerIcon className="size-3" />
              <span>Connect remote server</span>
            </Button>
          </div>
        }
      >
        <SettingsRow
          title="Master server"
          description="Pick Auto or pin a specific remote server (such as your VPS) to own Echo Master."
          control={
            <Select value={masterSelectValue} onValueChange={handleSelectMaster}>
              <SelectTrigger
                aria-label="Echo Master server"
                size="sm"
                className="w-full sm:w-64"
              >
                <SelectValue>
                  {(val: string) => {
                    if (val === AUTO_MASTER_VALUE) {
                      return activeMasterEnvironmentId
                        ? `Auto (${masterLabel})`
                        : "Auto";
                    }
                    const match = selectableMasterEnvs.find((e) => e.environmentId === val);
                    return match?.label ?? val;
                  }}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end">
                <SelectItem value={AUTO_MASTER_VALUE}>
                  Auto (local if Master, else remote VPS)
                </SelectItem>
                {selectableMasterEnvs.map((env) => {
                  const isPrimaryEnv = env.entry.target._tag === "PrimaryConnectionTarget";
                  const probe = masterProbes.get(env.environmentId);
                  const statusNote =
                    isPrimaryEnv && localRole === "worker"
                      ? "Worker mode"
                      : probeStatusLabel(probe);
                  return (
                    <SelectItem key={env.environmentId} value={env.environmentId}>
                      {env.label} · {isPrimaryEnv ? "This computer" : "Remote"} ({statusNote})
                    </SelectItem>
                  );
                })}
                {hasExplicitMissingMaster && preferredMasterEnvironmentId ? (
                  <SelectItem value={preferredMasterEnvironmentId}>
                    {preferredMasterEnvironmentId} (disconnected)
                  </SelectItem>
                ) : null}
              </SelectPopup>
            </Select>
          }
        />

        {activeMasterEnvironmentId ? (
          <EnvironmentRow
            kind={resolveEnvironmentMachineKind(activeMasterT3Env?.serverConfig ?? null)}
            label={masterLabel}
            subtitle={<span className="tabular-nums">{masterSubtitleParts.join(" · ")}</span>}
            below={
              <div className="mt-2 space-y-2">
                {isOffline ? (
                  <Alert variant="warning" size="compact">
                    <AlertTriangleIcon className="size-3.5" />
                    <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        {state.error ||
                          `Unable to reach Echo Master on ${masterLabel}. Make sure Echo is running there without ECHO_ENABLED=0.`}
                      </span>
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => void retryConnection()}
                      >
                        Retry
                      </Button>
                    </AlertDescription>
                  </Alert>
                ) : null}
                {isElectron && activeMasterIsRemote && localRole === "master" ? (
                  <Alert variant="info" size="compact">
                    <ServerIcon className="size-3.5" />
                    <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        This computer is also running a local Echo Master. Switch it to Worker mode
                        so only {masterLabel} orchestrates.
                      </span>
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => setPendingLocalRole("worker")}
                      >
                        Switch this computer to Worker
                      </Button>
                    </AlertDescription>
                  </Alert>
                ) : null}
                {masterEnv?.versionWarning ? (
                  <Alert variant="warning" size="compact">
                    <AlertTriangleIcon className="size-3.5" />
                    <AlertDescription>{masterEnv.versionWarning}</AlertDescription>
                  </Alert>
                ) : null}
              </div>
            }
          >
            <Badge variant="secondary" size="sm">
              <CrownIcon className="mr-1 size-3" />
              {activeMasterIsRemote ? "Remote Master" : "Master"}
            </Badge>
            <ConnectionStatusDot
              tooltipText={`${masterLabel} · ${masterStatusMeta.label}`}
              dotClassName={masterStatusMeta.dotClass}
              pingClassName={masterStatusMeta.pingClass}
            />
          </EnvironmentRow>
        ) : (
          <div className="px-3 py-3 sm:px-4">
            <Alert variant="warning" size="compact">
              <AlertTriangleIcon className="size-4" />
              <AlertTitle>No Echo Master connected</AlertTitle>
              <AlertDescription className="space-y-2">
                <p>
                  {state.error ||
                    "Connect a remote server running Echo Master (e.g. your VPS), or switch this computer back to Master mode below."}
                </p>
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <Button
                    size="xs"
                    onClick={() => {
                      setRouteTarget(null);
                      setSavedBackendError(null);
                      setAddBackendDialogOpen(true);
                    }}
                  >
                    <ServerIcon className="size-3" />
                    <span>Connect remote Master</span>
                  </Button>
                  {isElectron && desktopBridge ? (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => setPendingLocalRole("master")}
                    >
                      Run Master on this computer
                    </Button>
                  ) : null}
                </div>
              </AlertDescription>
            </Alert>
          </div>
        )}
      </SettingsSection>

      {/* 2. This computer role (Electron Desktop only: Master vs Worker vs Client only) */}
      {isElectron && desktopBridge ? (
        <SettingsSection
          id="this-app"
          title="This computer"
          description="Control whether this desktop app runs Echo Master locally, runs local agents only as a Worker, or connects purely as a thin client."
        >
          <LocalMachineRoleSetting
            currentRole={localRole}
            pendingRole={pendingLocalRole}
            onRequestRoleChange={setPendingLocalRole}
            onCancelPendingRole={() => setPendingLocalRole(null)}
          />
        </SettingsSection>
      ) : null}

      {/* 3. Connected servers & Echo workers */}
      <SettingsSection
        id={remoteEnvironmentsSearch.id}
        title="Connected servers & workers"
        description={sectionDescription}
        headerAction={
          <div className="flex items-center gap-1.5">
            <AddEnvironmentDialog
              open={addBackendDialogOpen}
              routeTarget={routeTarget}
              error={savedBackendError}
              savedEnvironments={savedEnvironments}
              onOpenChange={handleAddBackendDialogOpenChange}
              onErrorChange={setSavedBackendError}
            />
            <Button
              size="xs"
              disabled={isOffline}
              onClick={() => {
                setAddWorkerError(null);
                setAddWorkerDialogOpen(true);
              }}
            >
              <PlusIcon className="size-3" />
              <span>Add worker</span>
            </Button>
          </div>
        }
      >
        {isConnecting && workerEnvs.length === 0 && extraSavedEnvironments.length === 0 ? (
          <div className="space-y-2.5 px-3 py-3 sm:px-4">
            <Skeleton shape="block" className="h-4 w-44" />
            <Skeleton shape="block" className="h-3.5 w-72" />
          </div>
        ) : workerEnvs.length === 0 && extraSavedEnvironments.length === 0 ? (
          <div className="px-4 py-3 text-sm text-muted-foreground">
            No additional remote servers or workers connected yet. Use{" "}
            <strong className="font-medium text-foreground">Add environment</strong> to connect to a
            remote VPS over HTTPS, Tailscale, or SSH, or{" "}
            <strong className="font-medium text-foreground">Add worker</strong> to enrol a worker
            under your active Echo Master.
          </div>
        ) : (
          <>
            {workerEnvs.map((worker) => {
              const statusMeta = envStatusMeta(worker.status);
              const versionText = formatVersion(worker.t3Version);
              const workCount = threadCountByEnv.get(worker.environmentId) ?? 0;

              return (
                <EnvironmentRow
                  key={worker.environmentId}
                  kind="server"
                  label={worker.name}
                  subtitle={
                    <span className="tabular-nums">
                      <span className={cn(worker.status === "auth_failed" && "text-destructive")}>
                        {statusMeta.label}
                      </span>
                      {worker.endpointUrl ? (
                        <>
                          {" · "}
                          <span className="font-mono text-2xs">{worker.endpointUrl}</span>
                        </>
                      ) : null}
                      {versionText ? ` · ${versionText}` : null}
                      {worker.lastSeenAt ? ` · Seen ${relativeTime(worker.lastSeenAt)}` : null}
                      {` · ${workCount} active ${workCount === 1 ? "thread" : "threads"}`}
                    </span>
                  }
                  below={
                    worker.status === "auth_failed" || worker.versionWarning ? (
                      <div className="mt-2 space-y-1.5">
                        {worker.status === "auth_failed" ? (
                          <Alert variant="warning" size="compact">
                            <AlertTriangleIcon className="size-3.5" />
                            <AlertDescription>
                              Session authentication failed for {worker.name}. Remove this worker
                              and add it again with a fresh pairing URL from that server.
                            </AlertDescription>
                          </Alert>
                        ) : null}
                        {worker.versionWarning ? (
                          <Alert variant="warning" size="compact">
                            <AlertTriangleIcon className="size-3.5" />
                            <AlertDescription>{worker.versionWarning}</AlertDescription>
                          </Alert>
                        ) : null}
                      </div>
                    ) : null
                  }
                >
                  <Badge variant="outline" size="sm">
                    Worker
                  </Badge>
                  <ConnectionStatusDot
                    tooltipText={`${worker.name} · ${statusMeta.label}`}
                    dotClassName={statusMeta.dotClass}
                    pingClassName={statusMeta.pingClass}
                  />
                  <Button
                    variant="ghost-destructive"
                    size="icon-xs"
                    aria-label={`Remove ${worker.name}`}
                    disabled={busy}
                    onClick={() => setRemoveWorkerTarget(worker)}
                  >
                    <Trash2Icon className="size-3.5" />
                  </Button>
                </EnvironmentRow>
              );
            })}

            {extraSavedEnvironments.map((environment) => {
              const probe = masterProbes.get(environment.environmentId);
              const isCurrentMaster = environment.environmentId === activeMasterEnvironmentId;
              const canPromoteToMaster = !isCurrentMaster && probe?.status === "master";
              return (
                <div key={environment.environmentId} className="space-y-1">
                  <SavedBackendListRow
                    environment={environment}
                    removingEnvironmentId={removingSavedEnvironmentId}
                    onSetEnabled={handleSetSavedBackendEnabled}
                    onSetPinned={setPinned}
                    onRemove={handleRemoveSavedBackend}
                    onAddRoute={openAddRoute}
                  />
                  {isCurrentMaster ? (
                    <div className="flex items-center gap-1.5 px-4 pb-2 text-xs text-muted-foreground">
                      <CrownIcon className="size-3 text-foreground" />
                      <span>Currently serving as your active Echo Master.</span>
                    </div>
                  ) : canPromoteToMaster ? (
                    <div className="flex items-center justify-between gap-2 px-4 pb-2 text-xs text-muted-foreground">
                      <span>Echo Master detected on {environment.label}.</span>
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => handleSelectMaster(environment.environmentId)}
                      >
                        <CrownIcon className="size-3" />
                        <span>Use as Echo Master</span>
                      </Button>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </>
        )}
      </SettingsSection>

      {/* Compact "What runs where" space-to-environment map */}
      {state.status === "connected" && spaceEnvironmentRows.length > 0 ? (
        <SettingsSection
          id="echo-what-runs-where"
          title="What runs where"
          description="Which servers hold repositories or preferred worker placement for each active space."
        >
          {spaceEnvironmentRows.map(({ space, environments: mappedEnvs }) => (
            <SettingsRow
              key={space.id}
              title={
                <span className="inline-flex items-center gap-2">
                  <SpaceIcon space={space} size={14} />
                  <span>{space.name}</span>
                </span>
              }
              control={
                mappedEnvs.length === 0 ? (
                  <span className="text-xs text-muted-foreground">Any connected server</span>
                ) : (
                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                    {mappedEnvs.map(({ envId, env, repoCount }) => {
                      const dotClass = env
                        ? envStatusMeta(env.status).dotClass
                        : "bg-muted-foreground/40";
                      return (
                        <Badge key={envId} variant="outline" size="sm">
                          <span className="inline-flex items-center gap-1.5 tabular-nums">
                            <span
                              aria-hidden="true"
                              className={cn("size-1.5 rounded-full", dotClass)}
                            />
                            <span>{env?.name ?? envId}</span>
                            {repoCount > 0 ? (
                              <span className="text-muted-foreground">
                                · {repoCount} {repoCount === 1 ? "repo" : "repos"}
                              </span>
                            ) : null}
                          </span>
                        </Badge>
                      );
                    })}
                  </div>
                )
              }
            />
          ))}
        </SettingsSection>
      ) : null}

      {loadBalancingEnvironments.length >= 2 ? (
        <>
          <LoadBalancingSettings environments={loadBalancingEnvironments} />
          <PullRequestRoutingSettings environments={loadBalancingEnvironments} />
        </>
      ) : null}

      <Dialog
        open={addWorkerDialogOpen}
        onOpenChange={(open) => {
          if (busy) return;
          setAddWorkerDialogOpen(open);
          if (!open) {
            setPairingUrl("");
            setWorkerName("");
            setAddWorkerError(null);
            setPairingHelpOpen(false);
          }
        }}
      >
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add worker server</DialogTitle>
            <DialogDescription>
              Paste a one-time pairing URL from another machine on your local network, VPN, or
              Tailscale.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <form
              id={addWorkerFormId}
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                void handleAddWorker();
              }}
            >
              <div className="grid gap-1.5">
                <Label htmlFor="echo-worker-pairing-url">Pairing URL</Label>
                <Input
                  id="echo-worker-pairing-url"
                  autoFocus
                  spellCheck={false}
                  aria-invalid={addWorkerError !== null}
                  placeholder="https://box.ts.net/pair#token=…"
                  value={pairingUrl}
                  disabled={isOffline || busy}
                  onChange={(e) => {
                    setPairingUrl(e.target.value);
                    if (addWorkerError) setAddWorkerError(null);
                  }}
                />
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="echo-worker-label">Label (optional)</Label>
                <Input
                  id="echo-worker-label"
                  placeholder="Defaults to the remote server's name"
                  value={workerName}
                  disabled={isOffline || busy}
                  onChange={(e) => setWorkerName(e.target.value)}
                />
              </div>

              {addWorkerError ? (
                <Alert variant="error" size="compact">
                  <AlertTriangleIcon className="size-3.5" />
                  <AlertDescription>{addWorkerError}</AlertDescription>
                </Alert>
              ) : null}

              <Collapsible open={pairingHelpOpen} onOpenChange={setPairingHelpOpen}>
                <CollapsibleTrigger className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground">
                  <HelpCircleIcon className="size-3.5" />
                  <span>How to get a pairing URL</span>
                  {pairingHelpOpen ? (
                    <ChevronDownIcon className="size-3.5" />
                  ) : (
                    <ChevronRightIcon className="size-3.5" />
                  )}
                </CollapsibleTrigger>
                <CollapsiblePanel>
                  <div className="mt-2 space-y-1.5 rounded-lg border border-border bg-card px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
                    <p>
                      1. On the remote machine, open{" "}
                      <strong className="font-medium text-foreground">
                        Settings → Sharing &amp; access
                      </strong>{" "}
                      and create a one-time pairing link (or copy the pairing URL printed at server
                      startup).
                    </p>
                    <p>
                      2. Make sure Master can reach the worker over LAN, VPN, or Tailscale, then
                      paste the full URL above.
                    </p>
                  </div>
                </CollapsiblePanel>
              </Collapsible>
            </form>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" disabled={busy} />}>Cancel</DialogClose>
            <Button
              type="submit"
              form={addWorkerFormId}
              disabled={!pairingUrl.trim() || isOffline || busy}
            >
              {busy ? (
                <>
                  <Spinner size="sm" />
                  <span>Connecting…</span>
                </>
              ) : (
                <>
                  <PlusIcon className="size-3.5" />
                  <span>Add worker</span>
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      <AlertDialog
        open={removeWorkerTarget !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setRemoveWorkerTarget(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove &ldquo;{removeWorkerTarget?.name}&rdquo;?</AlertDialogTitle>
            <AlertDialogDescription>
              Echo will disconnect from this worker server and revoke its stored session token.
              Repositories and existing threads on that machine stay untouched.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" disabled={busy} />}>
              Cancel
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => void handleConfirmRemoveWorker()}
            >
              Remove worker
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsPageContainer>
  );
}

/**
 * Native Settings section for Echo's enrolled browser and mobile devices (`/settings/access`).
 * Uses T3's `<FoldedSettingsSection>` directly below `Authorized clients` for 100% cohesion.
 */
export function EchoDevicesSettingsSection() {
  const { state, mutate } = useEcho();

  const enrollFormId = useId();
  const [enrollDialogOpen, setEnrollDialogOpen] = useState(false);
  const [deviceLabel, setDeviceLabel] = useState("");
  const [enrollmentBundle, setEnrollmentBundle] =
    useState<ReadonlyArray<EnrolmentCredential> | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [openQrId, setOpenQrId] = useState<string | null>(null);
  const [expandedDeviceIds, setExpandedDeviceIds] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [revokeDeviceTarget, setRevokeDeviceTarget] = useState<Device | null>(null);

  const isConnecting = state.status === "connecting" || state.status === "disconnected";
  const isOffline = state.status === "unavailable";

  const devices = selectActiveDevices(state);
  const environments = selectFleetEnvironments(state);
  const envMap = new Map<EnvironmentId, FleetEnvironment>(
    environments.map((e) => [e.environmentId, e]),
  );

  const summary = isConnecting
    ? "Syncing…"
    : isOffline
      ? "Offline"
      : devices.length === 0
        ? "No devices enrolled"
        : `${devices.length} ${devices.length === 1 ? "device" : "devices"}`;

  const toggleExpandedDevice = (deviceId: string) => {
    setExpandedDeviceIds((prev) => {
      const next = new Set(prev);
      if (next.has(deviceId)) {
        next.delete(deviceId);
      } else {
        next.add(deviceId);
      }
      return next;
    });
  };

  const handleCopyText = async (key: string, text: string, toastTitle = "Copied pairing link") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(key);
      toastManager.add({ title: toastTitle });
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === key ? null : cur));
      }, 1500);
    } catch {
      toastManager.add({ title: "Clipboard unavailable", type: "error" });
    }
  };

  const handleEnrollDevice = async () => {
    const trimmed = deviceLabel.trim();
    if (!trimmed || busy) return;
    const uniqueLabel = makeUniqueDeviceLabel(trimmed, devices);
    setBusy(true);
    try {
      const res = await mutate<{
        readonly device: Device;
        readonly credentials: ReadonlyArray<EnrolmentCredential>;
      }>(ECHO_RPC_METHODS.fleetEnrolDevice, { label: uniqueLabel });
      setEnrollmentBundle(res.credentials);
      setOpenQrId(null);
      setDeviceLabel("");
      setEnrollDialogOpen(false);
      toastManager.add({ title: `Enrolled "${res.device.label}"`, type: "success" });
    } catch (err) {
      toastManager.add({
        title: "Device enrollment failed",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCopyAllCredentials = () => {
    if (!enrollmentBundle || enrollmentBundle.length === 0) return;
    const combined = enrollmentBundle
      .map((cred) => `${cred.environmentName}: ${cred.pairingUrl}`)
      .join("\n");
    void handleCopyText("cred:all", combined, "Copied all pairing links");
  };

  const handleConfirmRevokeDevice = async () => {
    if (!revokeDeviceTarget || busy) return;
    const target = revokeDeviceTarget;
    setBusy(true);
    try {
      await mutate(ECHO_RPC_METHODS.fleetRevokeDevice, { deviceId: target.id });
      setRevokeDeviceTarget(null);
      toastManager.add({ title: `Revoked "${target.label}"` });
    } catch (err) {
      toastManager.add({
        title: "Couldn't save change",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const credentialsCard =
    enrollmentBundle !== null ? (
      <div className="px-3 py-3 sm:px-4">
        <SettingsGroup className="border-info/30 bg-muted/30 shadow-none">
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 sm:px-4">
            <p className="text-xs font-medium text-foreground">Pairing links issued (shown once)</p>
            {enrollmentBundle.length > 1 ? (
              <Button variant="outline" size="xs" onClick={handleCopyAllCredentials}>
                {copiedId === "cred:all" ? (
                  <CheckIcon className="size-3 text-success-foreground" />
                ) : (
                  <CopyIcon className="size-3" />
                )}
                <span>{copiedId === "cred:all" ? "Copied all" : "Copy all"}</span>
              </Button>
            ) : null}
          </div>

          {enrollmentBundle.length === 0 ? (
            <p className="px-3 py-2.5 text-xs text-muted-foreground sm:px-4">
              Device enrolled on Master. Add a worker server in Environments to issue worker grants.
            </p>
          ) : (
            enrollmentBundle.map((cred, index) => {
              const key = `cred:${cred.environmentId}`;
              const qrOpen = openQrId === key;
              const env = envMap.get(cred.environmentId);
              const isMaster = env ? env.role === "master" : index === 0;
              return (
                <SettingsRow
                  key={cred.environmentId}
                  title={
                    <span className="inline-flex items-center gap-1.5">
                      <span className="truncate">{cred.environmentName}</span>
                      <Badge variant={isMaster ? "secondary" : "outline"} size="sm">
                        {isMaster ? "Master" : "Worker"}
                      </Badge>
                    </span>
                  }
                  description={
                    <span className="block truncate font-mono text-2xs">{cred.pairingUrl}</span>
                  }
                  control={
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => void handleCopyText(key, cred.pairingUrl)}
                      >
                        {copiedId === key ? (
                          <CheckIcon className="size-3 text-success-foreground" />
                        ) : (
                          <CopyIcon className="size-3" />
                        )}
                        <span>{copiedId === key ? "Copied" : "Copy"}</span>
                      </Button>
                      <Button
                        variant={qrOpen ? "secondary" : "outline"}
                        size="xs"
                        onClick={() => setOpenQrId(qrOpen ? null : key)}
                      >
                        <QrCodeIcon className="size-3" />
                        <span>QR</span>
                      </Button>
                    </div>
                  }
                >
                  {qrOpen ? (
                    <div className="mt-2.5 flex flex-col items-center gap-1.5 border-t border-border/50 pt-3 pb-2">
                      <div className="rounded-md bg-white p-2">
                        <QRCodeSvg
                          value={cred.pairingUrl}
                          size={148}
                          title={`Pairing QR for ${cred.environmentName}`}
                        />
                      </div>
                      <p className="text-2xs text-muted-foreground">
                        Scan on your phone to pair with {cred.environmentName}
                      </p>
                    </div>
                  ) : null}
                </SettingsRow>
              );
            })
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 sm:px-4">
            <p className="text-2xs text-muted-foreground">
              Save these links before closing. They cannot be viewed again.
            </p>
            <Button
              variant="outline"
              size="xs"
              onClick={() => {
                setEnrollmentBundle(null);
                setOpenQrId(null);
              }}
            >
              <CheckIcon className="size-3" />
              <span>I&apos;ve saved these credentials</span>
            </Button>
          </div>
        </SettingsGroup>
      </div>
    ) : undefined;

  return (
    <>
      <FoldedSettingsSection
        id="echo-devices"
        title="Fleet devices"
        summary={summary}
        control={
          <Button size="xs" disabled={isOffline || busy} onClick={() => setEnrollDialogOpen(true)}>
            <PlusIcon className="size-3" />
            <span>Enroll device</span>
          </Button>
        }
        collapsedContent={credentialsCard}
      >
        <p className="px-3 py-2.5 text-xs text-muted-foreground sm:px-4">
          Issue narrow-scoped pairing links for a browser or phone across Master and workers.
          Revoking a device terminates its Master session and worker grants together.
        </p>

        {credentialsCard}

        {isConnecting && devices.length === 0 ? (
          <div className="space-y-2.5 px-3 py-3 sm:px-4">
            <Skeleton shape="block" className="h-4 w-44" />
            <Skeleton shape="block" className="h-3.5 w-64" />
          </div>
        ) : isOffline && devices.length === 0 ? (
          <div className="px-3 py-3 sm:px-4">
            <Alert variant="warning" size="compact">
              <AlertTriangleIcon className="size-4" />
              <AlertTitle>Echo Master is offline</AlertTitle>
              <AlertDescription>
                {state.error || "Enrolled devices will appear once Echo Master reconnects."}
              </AlertDescription>
            </Alert>
          </div>
        ) : devices.length === 0 ? (
          <p className="px-3 py-3 text-xs text-muted-foreground sm:px-4">
            No devices enrolled yet. Click Enroll device to generate one-time Master and worker
            pairing links.
          </p>
        ) : (
          devices.map((dev) => {
            const grants = selectDeviceGrants(state, dev.id);
            const isExpanded = expandedDeviceIds.has(dev.id);
            return (
              <div key={dev.id} className="first:rounded-t-xl last:rounded-b-xl px-3 py-3 sm:px-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex min-h-5 items-center gap-1.5">
                      <ConnectionStatusDot
                        tooltipText={
                          dev.lastSeenAt
                            ? `Active ${relativeTime(dev.lastSeenAt)}`
                            : `Enrolled ${formatShortDate(dev.enrolledAt)}`
                        }
                        dotClassName="bg-success"
                      />
                      <h3 className="truncate text-sm font-medium text-foreground">{dev.label}</h3>
                    </div>
                    <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
                      <span>Enrolled {formatShortDate(dev.enrolledAt)}</span>
                      <span aria-hidden>·</span>
                      {grants.length > 0 ? (
                        <InlineButton
                          aria-expanded={isExpanded}
                          onClick={() => toggleExpandedDevice(dev.id)}
                          className="gap-1 text-foreground/85 hover:text-foreground"
                        >
                          <span>
                            Master + {grants.length} worker{" "}
                            {grants.length === 1 ? "grant" : "grants"}
                          </span>
                          {isExpanded ? (
                            <ChevronDownIcon className="size-3" />
                          ) : (
                            <ChevronRightIcon className="size-3" />
                          )}
                        </InlineButton>
                      ) : (
                        <span>Master only</span>
                      )}
                      {dev.lastSeenAt ? (
                        <>
                          <span aria-hidden>·</span>
                          <span>Active {relativeTime(dev.lastSeenAt)}</span>
                        </>
                      ) : null}
                    </p>
                  </div>
                  <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
                    <Button
                      variant="destructive-outline"
                      size="xs"
                      disabled={busy}
                      onClick={() => setRevokeDeviceTarget(dev)}
                    >
                      <ShieldOffIcon className="size-3" />
                      <span>Revoke</span>
                    </Button>
                  </div>
                </div>
                {grants.length > 0 && isExpanded ? (
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                    {grants.map((grant) => {
                      const env = envMap.get(grant.environmentId);
                      const dotClass = env
                        ? envStatusMeta(env.status).dotClass
                        : "bg-muted-foreground/40";
                      return (
                        <Badge key={grant.environmentId} variant="outline" size="sm">
                          <span className="inline-flex items-center gap-1.5 tabular-nums">
                            <span
                              aria-hidden="true"
                              className={cn("size-1.5 rounded-full", dotClass)}
                            />
                            <span>{env?.name ?? grant.environmentId}</span>
                            <span className="text-muted-foreground">
                              · {grant.scopes.length}{" "}
                              {grant.scopes.length === 1 ? "scope" : "scopes"}
                            </span>
                          </span>
                        </Badge>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </FoldedSettingsSection>

      <Dialog
        open={enrollDialogOpen}
        onOpenChange={(open) => {
          if (busy) return;
          setEnrollDialogOpen(open);
          if (!open) setDeviceLabel("");
        }}
      >
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>Enroll a device</DialogTitle>
            <DialogDescription>
              Give the browser or phone a recognizable name so you can identify or revoke its Master
              and worker access later.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <form
              id={enrollFormId}
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                void handleEnrollDevice();
              }}
            >
              <div className="grid gap-1.5">
                <Label htmlFor="echo-enroll-device-label">Device name</Label>
                <Input
                  id="echo-enroll-device-label"
                  autoFocus
                  placeholder="e.g. MacBook Chrome, iPhone Safari"
                  value={deviceLabel}
                  disabled={isOffline || busy}
                  onChange={(e) => setDeviceLabel(e.target.value)}
                />
              </div>
            </form>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" disabled={busy} />}>Cancel</DialogClose>
            <Button
              type="submit"
              form={enrollFormId}
              disabled={!deviceLabel.trim() || isOffline || busy}
            >
              {busy ? (
                <>
                  <Spinner size="sm" />
                  <span>Enrolling…</span>
                </>
              ) : (
                <>
                  <PlusIcon className="size-3.5" />
                  <span>Enroll device</span>
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      <AlertDialog
        open={revokeDeviceTarget !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setRevokeDeviceTarget(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke &ldquo;{revokeDeviceTarget?.label}&rdquo;?</AlertDialogTitle>
            <AlertDialogDescription>
              This immediately terminates the device&apos;s Master session and revokes all of its
              worker server grants. The device must enroll again to reconnect.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" disabled={busy} />}>
              Cancel
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => void handleConfirmRevokeDevice()}
            >
              Revoke device
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

/**
 * Combined fallback view (used only if mounted standalone; `/echo/fleet` redirects to `/settings/connections`).
 */
export function FleetView() {
  return <EchoEnvironmentsSettings />;
}
