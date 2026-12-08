import {
  selectActiveDevices,
  selectDeviceGrants,
  selectFleetEnvironments,
} from "@echo/client-runtime/state/fleet";
import { selectActiveProjects } from "@echo/client-runtime/state/projects";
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
  HelpCircleIcon,
  PlusIcon,
  QrCodeIcon,
  ShieldOffIcon,
  Trash2Icon,
} from "lucide-react";
import { useId, useState } from "react";
import { ProjectMonogram, formatShortDate, relativeTime } from "../components/EchoBrand";
import { useEcho } from "../EchoProvider";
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
  FoldedSettingsSection,
  Input,
  Label,
  LoadBalancingSettings,
  LocalEnvironmentSetting,
  PullRequestRoutingSettings,
  QRCodeSvg,
  SavedBackendListRow,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
  Skeleton,
  Spinner,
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

/**
 * Unified T3-native Settings → Environments page (`/settings/connections`).
 * Lists Master, Echo worker servers, and any browser-only saved T3 environments in one
 * `<SettingsPageContainer>` with zero flowchart clutter.
 */
export function EchoEnvironmentsSettings() {
  const { state, mutate } = useEcho();
  const t3Threads = useT3ThreadShells();
  const searchableSetting = useSearchableSetting();
  const { environments: t3Environments } = useEnvironments();
  const primaryEnvironment = usePrimaryEnvironment();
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
  const masterEnv = fleetEnvironments.find((e) => e.role === "master") ?? null;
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
  const fleetEnvIds = new Set<string>(fleetEnvironments.map((e) => e.environmentId));
  const extraSavedEnvironments = listedEnvironments.filter(
    (environment) => !fleetEnvIds.has(environment.environmentId),
  );

  const loadBalancingEnvironments = [
    ...(primaryEnvironment ? [primaryEnvironment] : []),
    ...savedEnvironments.filter((environment) => environment.entry.enabled),
  ].filter((environment) => environment.connection.phase !== "unsupported");

  const totalCount = fleetEnvironments.length + extraSavedEnvironments.length;
  const onlineCount =
    fleetEnvironments.filter((e) => e.status === "connected").length +
    extraSavedEnvironments.filter((e) => e.connection.phase === "connected").length;

  // Count only active, non-deleted, non-archived, non-orchestrator work threads per environment
  const orchestratorThreadIds = new Set<ThreadId>();
  if (state.homeOrchestratorThreadId) {
    orchestratorThreadIds.add(state.homeOrchestratorThreadId);
  }
  for (const project of state.projects.values()) {
    if (project.orchestratorThreadId) {
      orchestratorThreadIds.add(project.orchestratorThreadId);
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

  // Build "What runs where" mapping from active projects, members, and preferred machines
  const activeProjects = selectActiveProjects(state);
  const projectEnvironmentRows = activeProjects.map((project) => {
    const repoCountByEnv = new Map<EnvironmentId, number>();
    for (const member of state.members) {
      if (member.echoProjectId !== project.id) continue;
      repoCountByEnv.set(
        member.environmentId,
        (repoCountByEnv.get(member.environmentId) ?? 0) + 1,
      );
    }
    const policyMachines = state.policies.get(project.id)?.machines ?? [];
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
      project,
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

  const masterLabel = primaryEnvironment?.label ?? masterEnv?.name ?? "This machine";
  const masterVersion = formatVersion(
    masterEnv?.t3Version ?? primaryEnvironment?.serverConfig?.environment.serverVersion ?? null,
  );
  const masterStatusMeta = masterEnv
    ? envStatusMeta(masterEnv.status)
    : primaryEnvironment
      ? {
          label:
            primaryEnvironment.connection.phase === "connected"
              ? "Connected"
              : primaryEnvironment.connection.phase === "connecting" ||
                  primaryEnvironment.connection.phase === "reconnecting"
                ? "Connecting"
                : "Offline",
          dotClass: connectionPhaseDotClassName(primaryEnvironment.connection.phase),
          pingClass:
            primaryEnvironment.connection.phase === "connecting" ||
            primaryEnvironment.connection.phase === "reconnecting"
              ? "bg-warning/60 duration-2000"
              : null,
        }
      : {
          label: isOffline ? "Offline" : "Connecting",
          dotClass: isOffline ? "bg-muted-foreground/40" : "bg-warning",
          pingClass: isOffline ? null : "bg-warning/60 duration-2000",
        };
  const masterWorkCount = masterEnv ? (threadCountByEnv.get(masterEnv.environmentId) ?? 0) : 0;
  const masterSubtitleParts = [
    "Master",
    masterStatusMeta.label,
    masterVersion,
    masterEnv?.lastSeenAt ? `Seen ${relativeTime(masterEnv.lastSeenAt)}` : null,
    "Orchestration",
    masterWorkCount > 0
      ? `${masterWorkCount} active ${masterWorkCount === 1 ? "thread" : "threads"}`
      : null,
  ].filter((part): part is string => part !== null);

  const sectionDescription =
    isConnecting && totalCount === 0
      ? "Syncing environments… · Master orchestrates Echo across your machines."
      : isOffline && totalCount === 0
        ? "Echo Master is offline · Retrying connection automatically."
        : `${onlineCount}/${totalCount} online · Master orchestrates Echo across your machines. Add stock T3 Code workers or direct server connections.`;

  const remoteEnvironmentsSearch = searchableSetting("remote-environments");

  return (
    <SettingsPageContainer>
      {isElectron && desktopBridge ? (
        <SettingsSection id="this-app" title="This app">
          <LocalEnvironmentSetting />
        </SettingsSection>
      ) : null}

      <SettingsSection
        id={remoteEnvironmentsSearch.id}
        title={remoteEnvironmentsSearch.title}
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
        {isConnecting && fleetEnvironments.length === 0 && extraSavedEnvironments.length === 0 ? (
          <div className="space-y-2.5 px-3 py-3 sm:px-4">
            <Skeleton shape="block" className="h-4 w-44" />
            <Skeleton shape="block" className="h-3.5 w-72" />
          </div>
        ) : isOffline && fleetEnvironments.length === 0 && extraSavedEnvironments.length === 0 ? (
          <div className="px-3 py-3 sm:px-4">
            <Alert variant="warning" size="compact">
              <AlertTriangleIcon className="size-4" />
              <AlertTitle>Echo Master is offline</AlertTitle>
              <AlertDescription>
                {state.error || "Unable to reach the Echo control plane. Retrying automatically."}
              </AlertDescription>
            </Alert>
          </div>
        ) : (
          <>
            {masterEnv || primaryEnvironment ? (
              <EnvironmentRow
                kind={resolveEnvironmentMachineKind(primaryEnvironment?.serverConfig ?? null)}
                label={masterLabel}
                subtitle={<span className="tabular-nums">{masterSubtitleParts.join(" · ")}</span>}
                below={
                  masterEnv?.versionWarning ? (
                    <div className="mt-2">
                      <Alert variant="warning" size="compact">
                        <AlertTriangleIcon className="size-3.5" />
                        <AlertDescription>{masterEnv.versionWarning}</AlertDescription>
                      </Alert>
                    </div>
                  ) : null
                }
              >
                <Badge variant="secondary" size="sm">
                  Master
                </Badge>
                <ConnectionStatusDot
                  tooltipText={`${masterLabel} · ${masterStatusMeta.label}`}
                  dotClassName={masterStatusMeta.dotClass}
                  pingClassName={masterStatusMeta.pingClass}
                />
              </EnvironmentRow>
            ) : null}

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

            {extraSavedEnvironments.map((environment) => (
              <SavedBackendListRow
                key={environment.environmentId}
                environment={environment}
                removingEnvironmentId={removingSavedEnvironmentId}
                onSetEnabled={handleSetSavedBackendEnabled}
                onRemove={handleRemoveSavedBackend}
                onAddRoute={openAddRoute}
              />
            ))}
          </>
        )}
      </SettingsSection>

      {/* Compact "What runs where" project-to-environment map */}
      {state.status === "connected" && projectEnvironmentRows.length > 0 ? (
        <SettingsSection
          id="echo-what-runs-where"
          title="What runs where"
          description="Which servers hold repositories or preferred worker placement for each active project."
        >
          {projectEnvironmentRows.map(({ project, environments: mappedEnvs }) => (
            <SettingsRow
              key={project.id}
              title={
                <span className="inline-flex items-center gap-2">
                  <ProjectMonogram name={project.name} color={project.color} size="xs" />
                  <span>{project.name}</span>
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
                  placeholder="https://box.ts.net/pair#token=..."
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
        <div className="space-y-2.5 rounded-lg border border-info/30 bg-card p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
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
            <p className="text-xs text-muted-foreground">
              Device enrolled on Master. Add a worker server in Environments to issue worker grants.
            </p>
          ) : (
            <div className="divide-y divide-border/60 rounded-lg border border-border bg-card">
              {enrollmentBundle.map((cred, index) => {
                const key = `cred:${cred.environmentId}`;
                const qrOpen = openQrId === key;
                const env = envMap.get(cred.environmentId);
                const isMaster = env ? env.role === "master" : index === 0;
                return (
                  <div key={cred.environmentId} className="space-y-2 p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-1.5">
                          <p className="truncate text-xs font-medium text-foreground">
                            {cred.environmentName}
                          </p>
                          <Badge variant={isMaster ? "secondary" : "outline"} size="sm">
                            {isMaster ? "Master" : "Worker"}
                          </Badge>
                        </div>
                        <p className="truncate font-mono text-2xs text-muted-foreground">
                          {cred.pairingUrl}
                        </p>
                      </div>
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
                    </div>
                    {qrOpen ? (
                      <div className="flex flex-col items-center gap-1.5 rounded-lg border border-border bg-card p-3">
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
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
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
        </div>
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
                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          onClick={() => toggleExpandedDevice(dev.id)}
                          className="inline-flex cursor-pointer items-center gap-1 font-medium text-foreground/85 transition-colors hover:text-foreground hover:underline"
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
                        </button>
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
