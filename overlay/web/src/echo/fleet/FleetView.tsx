import {
  selectActiveDevices,
  selectDeviceGrants,
  selectFleetEnvironments,
} from "@echo/client-runtime/state/fleet";
import {
  ECHO_RPC_METHODS,
  type Device,
  type EnrolmentCredential,
  type FleetEnvironment,
  type ThreadId,
} from "@echo/contracts";
import {
  AlertTriangleIcon,
  CheckIcon,
  CopyIcon,
  CpuIcon,
  KeyRoundIcon,
  LaptopIcon,
  PlusIcon,
  QrCodeIcon,
  ServerIcon,
  ShieldOffIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import { formatShortDate, relativeTime } from "../components/EchoBrand";
import { EchoPageHeader } from "../components/EchoPageHeader";
import { useEcho } from "../EchoProvider";
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  Badge,
  Button,
  Input,
  QRCodeSvg,
  ScrollArea,
  SidebarInset,
  cn,
  toastManager,
  useT3ThreadShells,
} from "../t3";

function statusMeta(status: FleetEnvironment["status"]): {
  readonly label: string;
  readonly variant: "success" | "warning" | "error";
  readonly dotClass: string;
} {
  switch (status) {
    case "connected":
      return { label: "Connected", variant: "success", dotClass: "bg-success" };
    case "retrying":
      return { label: "Retrying", variant: "warning", dotClass: "bg-warning" };
    case "auth_failed":
    case "removed":
      return { label: "Auth failed", variant: "error", dotClass: "bg-destructive" };
  }
}

/**
 * Fleet & Device Enrolment page (Spec 7.3, M1).
 * Connects stock T3 Code workers via pairing URL, shows worker version/health warnings,
 * and enrols/revokes browser devices with narrow worker scopes.
 */
export function FleetView() {
  const { state, mutate } = useEcho();
  const t3Threads = useT3ThreadShells();

  const [pairingUrl, setPairingUrl] = useState("");
  const [workerName, setWorkerName] = useState("");
  const [deviceLabel, setDeviceLabel] = useState("");
  const [enrolmentBundle, setEnrolmentBundle] = useState<ReadonlyArray<EnrolmentCredential> | null>(
    null,
  );
  const [copiedEnvId, setCopiedEnvId] = useState<string | null>(null);
  const [qrEnvId, setQrEnvId] = useState<string | null>(null);
  const [removeWorkerTarget, setRemoveWorkerTarget] = useState<FleetEnvironment | null>(null);
  const [revokeDeviceTarget, setRevokeDeviceTarget] = useState<Device | null>(null);
  const [busy, setBusy] = useState(false);

  const addWorkerSectionRef = useRef<HTMLElement>(null);
  const pairingInputRef = useRef<HTMLInputElement>(null);

  const environments = selectFleetEnvironments(state);
  const devices = selectActiveDevices(state);
  const onlineCount = environments.filter((e) => e.status === "connected").length;

  // Count active non-orchestrator work threads per environment
  const orchestratorThreadIds = new Set<ThreadId>();
  for (const project of state.projects.values()) {
    if (project.orchestratorThreadId) orchestratorThreadIds.add(project.orchestratorThreadId);
  }
  const workThreadCounts = new Map<string, number>();
  for (const thread of t3Threads) {
    if (orchestratorThreadIds.has(thread.id) || thread.deletedAt || thread.archivedAt) continue;
    workThreadCounts.set(thread.environmentId, (workThreadCounts.get(thread.environmentId) ?? 0) + 1);
  }

  const focusAddWorker = () => {
    addWorkerSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    setTimeout(() => {
      pairingInputRef.current?.focus();
    }, 150);
  };

  const handleAddWorker = async () => {
    const trimmed = pairingUrl.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await mutate(ECHO_RPC_METHODS.fleetAddWorker, {
        pairingUrl: trimmed,
        ...(workerName.trim() ? { name: workerName.trim() } : {}),
      });
      setPairingUrl("");
      setWorkerName("");
      toastManager.add({ title: "Worker server connected", type: "success" });
    } catch (err) {
      toastManager.add({
        title: "Failed to add worker",
        description: err instanceof Error ? err.message : String(err),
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
      toastManager.add({ title: `Removed "${target.name}" from fleet` });
    } catch (err) {
      toastManager.add({
        title: "Failed to remove worker",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleEnrolDevice = async () => {
    if (busy) return;
    const label = deviceLabel.trim() || "Browser device";
    setBusy(true);
    try {
      const res = await mutate<{
        readonly device: Device;
        readonly credentials: ReadonlyArray<EnrolmentCredential>;
      }>(ECHO_RPC_METHODS.fleetEnrolDevice, { label });
      setEnrolmentBundle(res.credentials);
      setQrEnvId(null);
      setCopiedEnvId(null);
      setDeviceLabel("");
      toastManager.add({ title: `Enrolled "${res.device.label}"`, type: "success" });
    } catch (err) {
      toastManager.add({
        title: "Device enrolment failed",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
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
        title: "Failed to revoke device",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCopyPairingUrl = async (cred: EnrolmentCredential) => {
    try {
      await navigator.clipboard.writeText(cred.pairingUrl);
      setCopiedEnvId(cred.environmentId);
      toastManager.add({ title: `Copied pairing URL for ${cred.environmentName}` });
      setTimeout(() => {
        setCopiedEnvId((prev) => (prev === cred.environmentId ? null : prev));
      }, 2000);
    } catch {
      toastManager.add({
        title: "Could not copy to clipboard",
        type: "error",
      });
    }
  };

  return (
    <SidebarInset className="flex h-dvh min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <EchoPageHeader
        left={
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-medium text-foreground">
              Fleet &amp; Devices
            </span>
            <Badge
              variant={onlineCount === environments.length && environments.length > 0 ? "success" : "secondary"}
              size="sm"
              className="tabular-nums"
            >
              {onlineCount}/{environments.length} online
            </Badge>
          </div>
        }
        right={
          <Button size="xs" onClick={focusAddWorker}>
            <PlusIcon className="size-3.5" />
            <span>Add worker</span>
          </Button>
        }
      />

      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto max-w-[1040px] space-y-8 px-6 pt-8 pb-20 sm:px-10">
          {/* Header */}
          <header className="space-y-1.5">
            <h1 className="text-2xl font-semibold tracking-[-0.022em] text-foreground tabular-nums">
              {environments.length} {environments.length === 1 ? "server" : "servers"} ·{" "}
              {devices.length} enrolled {devices.length === 1 ? "device" : "devices"}
            </h1>
            <p className="max-w-[66ch] text-sm text-muted-foreground">
              Master runs orchestration only. Workers run stock T3 Code with zero Echo software
              installed.
            </p>
          </header>

          {/* Server Cards Grid */}
          <section className="space-y-2.5">
            <h2 className="text-xs font-medium text-muted-foreground">T3 Code servers</h2>
            <div className="grid gap-4 md:grid-cols-2">
              {environments.map((env) => {
                const status = statusMeta(env.status);
                const threadCount = workThreadCounts.get(env.environmentId) ?? 0;

                return (
                  <article
                    key={env.environmentId}
                    className="flex flex-col overflow-hidden rounded-xl border border-border bg-card"
                  >
                    {/* Card Header */}
                    <div className="flex items-start justify-between gap-3 p-4">
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/80 bg-secondary/60 text-foreground">
                          {env.role === "master" ? (
                            <CpuIcon className="size-4" />
                          ) : (
                            <ServerIcon className="size-4" />
                          )}
                        </span>
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <h3 className="truncate text-sm font-semibold text-foreground">
                              {env.name}
                            </h3>
                            <Badge variant="outline" size="sm">
                              {env.role === "master" ? "Master" : "Worker"}
                            </Badge>
                            <Badge variant={status.variant} size="sm" className="gap-1.5">
                              <span
                                aria-hidden="true"
                                className={cn("size-1.5 rounded-full", status.dotClass)}
                              />
                              <span>{status.label}</span>
                            </Badge>
                          </div>
                        </div>
                      </div>

                      {env.role === "worker" ? (
                        <Button
                          variant="ghost-destructive"
                          size="xs"
                          disabled={busy}
                          onClick={() => setRemoveWorkerTarget(env)}
                        >
                          <Trash2Icon className="size-3.5" />
                          <span>Remove</span>
                        </Button>
                      ) : null}
                    </div>

                    {/* Version warning */}
                    {env.versionWarning ? (
                      <div className="px-4 pb-3">
                        <Alert variant="warning" size="compact">
                          <AlertTriangleIcon className="size-3.5" />
                          <AlertDescription>{env.versionWarning}</AlertDescription>
                        </Alert>
                      </div>
                    ) : null}

                    {/* Structured KV rows */}
                    <dl className="mt-auto divide-y divide-border/70 border-t border-border/70 text-xs">
                      <div className="flex items-center justify-between gap-4 px-4 py-2.5">
                        <dt className="shrink-0 text-muted-foreground">Endpoint</dt>
                        <dd
                          className="min-w-0 truncate font-mono text-[11px] text-foreground"
                          title={env.endpointUrl}
                        >
                          {env.endpointUrl || "This machine"}
                        </dd>
                      </div>

                      <div className="flex items-center justify-between gap-4 px-4 py-2.5">
                        <dt className="shrink-0 text-muted-foreground">T3 Code version</dt>
                        <dd className="font-mono text-[11px] text-foreground tabular-nums">
                          {env.t3Version ? `v${env.t3Version}` : "Unknown"}
                        </dd>
                      </div>

                      <div className="flex items-center justify-between gap-4 px-4 py-2.5">
                        <dt className="shrink-0 text-muted-foreground">Last seen</dt>
                        <dd className="text-foreground tabular-nums">
                          {relativeTime(env.lastSeenAt)}
                        </dd>
                      </div>

                      <div className="flex items-center justify-between gap-4 px-4 py-2.5">
                        <dt className="shrink-0 text-muted-foreground">Work threads</dt>
                        <dd className="text-foreground tabular-nums">
                          {env.role === "master"
                            ? "Orchestration only"
                            : `${threadCount} ${threadCount === 1 ? "thread" : "threads"}`}
                        </dd>
                      </div>

                      <div className="flex flex-col gap-2 px-4 py-2.5 sm:flex-row sm:items-start sm:justify-between">
                        <dt className="shrink-0 pt-0.5 text-muted-foreground">
                          Capabilities &amp; scopes
                        </dt>
                        <dd className="flex flex-wrap gap-1 sm:justify-end">
                          {env.capabilities.length === 0 && env.scopes.length === 0 ? (
                            <span className="text-muted-foreground">None reported</span>
                          ) : (
                            <>
                              {env.capabilities.map((cap) => (
                                <Badge key={`cap:${cap}`} variant="secondary" size="sm">
                                  {cap}
                                </Badge>
                              ))}
                              {env.scopes.map((scope) => (
                                <Badge
                                  key={`scope:${scope}`}
                                  variant="outline"
                                  size="sm"
                                  className="font-mono text-[10px]"
                                >
                                  {scope}
                                </Badge>
                              ))}
                            </>
                          )}
                        </dd>
                      </div>
                    </dl>
                  </article>
                );
              })}
            </div>
          </section>

          {/* Add Stock T3 Code Worker Card */}
          <section ref={addWorkerSectionRef} className="space-y-2.5">
            <h2 className="text-xs font-medium text-muted-foreground">
              Add stock T3 Code worker
            </h2>
            <div className="space-y-3 rounded-xl border border-border bg-card p-5">
              <p className="text-xs text-muted-foreground">
                Run stock T3 Code on any machine and paste its pairing URL here.
              </p>
              <div className="grid gap-2.5 sm:grid-cols-[1fr_200px_auto]">
                <Input
                  ref={pairingInputRef}
                  placeholder="Paste T3 Code worker pairing URL..."
                  value={pairingUrl}
                  onChange={(e) => setPairingUrl(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleAddWorker();
                  }}
                />
                <Input
                  placeholder="Optional label (e.g. GPU box)"
                  value={workerName}
                  onChange={(e) => setWorkerName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleAddWorker();
                  }}
                />
                <Button
                  disabled={!pairingUrl.trim() || busy}
                  onClick={() => void handleAddWorker()}
                >
                  <PlusIcon className="size-4" />
                  <span>Add worker</span>
                </Button>
              </div>
            </div>
          </section>

          {/* Enrolled Browser Devices Section */}
          <section className="space-y-2.5">
            <h2 className="text-xs font-medium text-muted-foreground">
              Enrolled browser devices
            </h2>
            <div className="overflow-hidden rounded-xl border border-border bg-card">
              {/* Enrol bar */}
              <div className="space-y-3 border-b border-border p-4">
                <p className="text-xs text-muted-foreground">
                  Each device receives narrow-scoped worker credentials without{" "}
                  <code className="font-mono text-[11px] text-foreground">access.write</code>.
                  Revoking a device ends its Master session and every worker grant in one step.
                </p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Input
                    placeholder="Device label (e.g. MacBook Chrome, iPhone Safari)"
                    value={deviceLabel}
                    onChange={(e) => setDeviceLabel(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void handleEnrolDevice();
                    }}
                  />
                  <Button disabled={busy} onClick={() => void handleEnrolDevice()}>
                    <PlusIcon className="size-4" />
                    <span>Enrol device</span>
                  </Button>
                </div>
              </div>

              {/* Newly issued credentials bundle (shown once) */}
              {enrolmentBundle !== null ? (
                <div className="space-y-3 border-b border-info/25 bg-info/[0.05] p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <KeyRoundIcon className="size-4 shrink-0 text-info" />
                      <div>
                        <p className="text-sm font-medium text-foreground">
                          Worker enrolment credentials issued (shown once)
                        </p>
                        <p className="text-xs text-muted-foreground">
                          Copy or scan these pairing links on the new device before dismissing.
                        </p>
                      </div>
                    </div>
                    <Button
                      variant="ghost-muted"
                      size="icon-xs"
                      aria-label="Dismiss credentials panel"
                      onClick={() => {
                        setEnrolmentBundle(null);
                        setQrEnvId(null);
                      }}
                    >
                      <XIcon className="size-3.5" />
                    </Button>
                  </div>

                  {enrolmentBundle.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      Master session enrolled. No remote workers are attached yet.
                    </p>
                  ) : (
                    <div className="divide-y divide-border/70 rounded-lg border border-border bg-card">
                      {enrolmentBundle.map((cred) => {
                        const isQrOpen = qrEnvId === cred.environmentId;
                        const isCopied = copiedEnvId === cred.environmentId;
                        return (
                          <div key={cred.environmentId} className="space-y-3 p-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="min-w-0 flex-1 space-y-0.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="text-xs font-semibold text-foreground">
                                    {cred.environmentName}
                                  </span>
                                  {cred.scopes.map((scope) => (
                                    <Badge
                                      key={scope}
                                      variant="outline"
                                      size="sm"
                                      className="font-mono text-[10px]"
                                    >
                                      {scope}
                                    </Badge>
                                  ))}
                                </div>
                                <p
                                  className="truncate font-mono text-[11px] text-muted-foreground"
                                  title={cred.pairingUrl}
                                >
                                  {cred.pairingUrl}
                                </p>
                              </div>

                              <div className="flex shrink-0 items-center gap-1.5">
                                <Button
                                  variant="outline"
                                  size="xs"
                                  onClick={() => void handleCopyPairingUrl(cred)}
                                >
                                  {isCopied ? (
                                    <CheckIcon className="size-3.5 text-success" />
                                  ) : (
                                    <CopyIcon className="size-3.5" />
                                  )}
                                  <span>{isCopied ? "Copied" : "Copy"}</span>
                                </Button>
                                <Button
                                  variant={isQrOpen ? "secondary" : "outline"}
                                  size="xs"
                                  onClick={() =>
                                    setQrEnvId(isQrOpen ? null : cred.environmentId)
                                  }
                                >
                                  <QrCodeIcon className="size-3.5" />
                                  <span>{isQrOpen ? "Hide QR" : "QR code"}</span>
                                </Button>
                              </div>
                            </div>

                            {isQrOpen ? (
                              <div className="flex flex-col items-center gap-2 rounded-lg border border-border/70 bg-background p-4">
                                <div className="rounded-lg bg-white p-2.5 shadow-xs">
                                  <QRCodeSvg
                                    value={cred.pairingUrl}
                                    size={156}
                                    marginSize={1}
                                    title={`Pairing QR code for ${cred.environmentName}`}
                                  />
                                </div>
                                <p className="text-[11px] text-muted-foreground">
                                  Scan with your phone to pair with {cred.environmentName}
                                </p>
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : null}

              {/* Divided device list */}
              <div className="divide-y divide-border">
                {devices.length === 0 ? (
                  <p className="px-4 py-6 text-center text-xs text-muted-foreground">
                    No browser devices enrolled yet.
                  </p>
                ) : (
                  devices.map((dev) => {
                    const grantCount = selectDeviceGrants(state, dev.id).length;
                    return (
                      <div
                        key={dev.id}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border/70 bg-secondary/60 text-muted-foreground">
                            <LaptopIcon className="size-3.5" />
                          </span>
                          <div className="min-w-0 space-y-0.5">
                            <p className="truncate text-sm font-medium text-foreground">
                              {dev.label}
                            </p>
                            <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground tabular-nums">
                              <span>Enrolled {formatShortDate(dev.enrolledAt)}</span>
                              <span aria-hidden="true">·</span>
                              <span>
                                {grantCount === 0
                                  ? "Master only"
                                  : `${grantCount} worker ${grantCount === 1 ? "grant" : "grants"}`}
                              </span>
                              {dev.lastSeenAt ? (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>Active {relativeTime(dev.lastSeenAt)}</span>
                                </>
                              ) : null}
                            </p>
                          </div>
                        </div>

                        <Button
                          variant="destructive-outline"
                          size="xs"
                          disabled={busy}
                          onClick={() => setRevokeDeviceTarget(dev)}
                        >
                          <ShieldOffIcon className="size-3.5" />
                          <span>Revoke</span>
                        </Button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </section>
        </div>
      </ScrollArea>

      {/* Confirm remove worker AlertDialog */}
      <AlertDialog
        open={removeWorkerTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRemoveWorkerTarget(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Remove &ldquo;{removeWorkerTarget?.name}&rdquo;?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Echo will disconnect from this stock T3 Code worker and revoke its stored session
              token. Repositories and existing threads on that machine will not be deleted.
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

      {/* Confirm revoke device AlertDialog */}
      <AlertDialog
        open={revokeDeviceTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRevokeDeviceTarget(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Revoke &ldquo;{revokeDeviceTarget?.label}&rdquo;?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This immediately terminates the device&apos;s Master session and revokes all of its
              worker server grants. The device will need to be enrolled again to reconnect.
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
    </SidebarInset>
  );
}
