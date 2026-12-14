import { selectDeviceGrants, selectWorkerEnvironments } from "@echo/client-runtime/state/fleet";
import {
  ECHO_RPC_METHODS,
  type Device,
  type EnrolmentCredential,
  type EnvironmentId,
} from "@echo/contracts";
import { AuthAccessWriteScope } from "@t3tools/contracts";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import { CheckIcon, CopyIcon, PlusIcon, QrCodeIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatShortDate, relativeTime } from "../components/EchoBrand";
import { useEcho, useOptionalEcho } from "../EchoProvider";
import {
  Button,
  Checkbox,
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Input,
  QRCodeSvg,
  SettingsRow,
  SettingsSection,
  parsePairingUrlFields,
  requestConfirmDialog,
  resolveDesktopPairingUrl,
  toastManager,
  useEnvironment,
} from "../t3";
import { useMachinePermissions } from "./AddMachineDialog";
import { executionAddresses } from "./machineExecution";

type Invitation = {
  readonly device: Device;
  readonly credentials: readonly EnrolmentCredential[];
  readonly failedWorkerIds: readonly EnvironmentId[];
};

function ShareCredential({
  credential,
  host,
}: {
  readonly credential: EnrolmentCredential;
  readonly host: boolean;
}) {
  const environment = useEnvironment(credential.environmentId);
  const [copied, setCopied] = useState(false);
  const [showQr, setShowQr] = useState(false);
  const [fallback, setFallback] = useState(false);
  const [expired, setExpired] = useState(false);
  const expiresAt = credential.expiresAt;
  useEffect(() => {
    if (!expiresAt) return;
    const timer = window.setTimeout(
      () => setExpired(true),
      Math.max(0, Date.parse(expiresAt) - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [expiresAt]);
  const fields = parsePairingUrlFields(credential.pairingUrl);
  const origin = fields && URL.canParse(fields.host) ? new URL(fields.host) : null;
  const endpoint =
    origin && !isLocalLoopbackHost(origin.hostname)
      ? origin.origin
      : executionAddresses(environment)[0];
  const value =
    fields && endpoint
      ? resolveDesktopPairingUrl(endpoint, fields.pairingCode)
      : fields?.pairingCode;
  const title = host ? "Workspace" : "Direct access";
  async function copy() {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      setFallback(true);
    }
  }
  return (
    <SettingsRow
      title={`${title} · ${credential.environmentName}`}
      description={
        expired || !value
          ? "This link is no longer available. Revoke the invitation and create a fresh one."
          : endpoint
            ? `${endpoint}${expiresAt ? ` · Expires ${new Date(expiresAt).toLocaleTimeString()}` : ""}`
            : "No external address is advertised. Enter the code alongside the machine’s reachable address on the other device."
      }
      control={
        !expired &&
        value && (
          <div className="flex items-center gap-1">
            <Button size="xs" variant="outline" onClick={() => void copy()}>
              {copied ? <CheckIcon /> : <CopyIcon />}
              {copied ? "Copied" : endpoint ? "Copy link" : "Copy code"}
            </Button>
            {endpoint && (
              <Button
                size="xs"
                variant="outline"
                aria-expanded={showQr}
                onClick={() => setShowQr(!showQr)}
              >
                <QrCodeIcon /> QR
              </Button>
            )}
          </div>
        )
      }
    >
      {!expired && value && fallback && (
        <label className="mt-2 block text-xs">
          Copy manually
          <Input readOnly value={value} onFocus={(event) => event.target.select()} />
        </label>
      )}
      {!expired && value && showQr && (
        <div className="mt-3 flex justify-center">
          <div className="rounded-md bg-white p-2">
            <QRCodeSvg value={value} size={160} title={`Pair with ${credential.environmentName}`} />
          </div>
        </div>
      )}
    </SettingsRow>
  );
}

function InviteDevice({ onDismiss }: { readonly onDismiss: () => void }) {
  const { activeMasterEnvironmentId, activeMasterLabel, state, mutate } = useEcho();
  const { admin, online } = useMachinePermissions();
  const [label, setLabel] = useState("");
  const [allowExecution, setAllowExecution] = useState(false);
  const [selected, setSelected] = useState<EnvironmentId[]>([]);
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const workspace = state.hello?.workspaceName ?? activeMasterLabel;
  const machines = selectWorkerEnvironments(state).filter(
    (machine) =>
      machine.scopes.includes(AuthAccessWriteScope) && machine.status !== "revocation_pending",
  );

  async function invite() {
    if (!label.trim() || !online || !admin || pending.current) return;
    if (
      [...state.devices.values()].some(
        (device) =>
          !device.revokedAt && device.label.trim().toLowerCase() === label.trim().toLowerCase(),
      )
    ) {
      setError(
        "A device with this name already has access. Choose a different name or revoke the old invitation first.",
      );
      return;
    }
    pending.current = true;
    setBusy(true);
    setError(null);
    const environmentIds = machines
      .filter((machine) => selected.includes(machine.environmentId))
      .map((machine) => machine.environmentId);
    try {
      const issued = await mutate<Invitation>(ECHO_RPC_METHODS.fleetEnrolDevice, {
        label: label.trim(),
        environmentIds,
        allowExecution,
      });
      setInvitation(issued);
    } catch {
      setError(
        "Could not issue an invitation. Check your workspace connection and sharing permissions, then retry.",
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending.current) onDismiss();
      }}
    >
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {invitation ? `Connect ${invitation.device.label}` : "Invite a device"}
          </DialogTitle>
          <DialogDescription>
            {invitation
              ? "Open the workspace link on the other device first. Each link works once and is shown only here."
              : `Give a device access to read and operate ${workspace}. Terminal and administration access stay off.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {invitation ? (
            <div className="space-y-3">
              {invitation.credentials.map((credential) => (
                <ShareCredential
                  key={credential.environmentId}
                  credential={credential}
                  host={activeMasterEnvironmentId === credential.environmentId}
                />
              ))}
              {invitation.failedWorkerIds?.length > 0 && (
                <p role="status" className="text-sm text-muted-foreground">
                  Workspace access is ready. Direct access failed for{" "}
                  {invitation.failedWorkerIds
                    .map((id) => state.environments.get(id)?.name ?? "an unavailable machine")
                    .join(", ")}
                  . Connect those machines later from Environments.
                </p>
              )}
            </div>
          ) : (
            <form
              id="echo-invite-device"
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                void invite();
              }}
            >
              <label className="block space-y-1.5 text-sm font-medium">
                <span>Device name</span>
                <Input
                  required
                  maxLength={80}
                  disabled={busy}
                  placeholder="My phone"
                  autoComplete="off"
                  value={label}
                  onChange={(event) => setLabel(event.target.value)}
                />
              </label>
              <label className="flex items-start gap-2">
                <Checkbox
                  disabled={busy}
                  checked={allowExecution}
                  onCheckedChange={setAllowExecution}
                />
                <span className="space-y-1 text-sm leading-4">
                  <span className="block font-medium">
                    Allow this device to add one execution machine
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    The device can authorize one machine to run work for this workspace. The machine
                    must grant access separately.
                  </span>
                </span>
              </label>
              {machines.length > 0 && (
                <fieldset className="space-y-2" disabled={busy}>
                  <legend className="text-sm font-medium">Optional direct connections</legend>
                  <p className="text-xs text-muted-foreground">
                    Issue separate links only for machines this device needs to access directly.
                  </p>
                  {machines.map((machine) => (
                    <label className="flex items-center gap-2 text-sm" key={machine.environmentId}>
                      <Checkbox
                        checked={selected.includes(machine.environmentId)}
                        disabled={
                          machine.status !== "connected" &&
                          !selected.includes(machine.environmentId)
                        }
                        onCheckedChange={(checked) =>
                          setSelected((current) =>
                            checked
                              ? [...current, machine.environmentId]
                              : current.filter((id) => id !== machine.environmentId),
                          )
                        }
                      />
                      {machine.name}
                      {machine.status !== "connected" && " · Offline"}
                    </label>
                  ))}
                </fieldset>
              )}
              {error && (
                <p role="alert" className="text-xs text-destructive">
                  {error}
                </p>
              )}
            </form>
          )}
        </DialogPanel>
        <DialogFooter>
          <DialogClose disabled={busy} render={<Button size="sm" variant="outline" />}>
            {invitation ? "Done" : "Cancel"}
          </DialogClose>
          {!invitation && (
            <Button
              type="submit"
              form="echo-invite-device"
              size="sm"
              disabled={busy || !online || !admin || !label.trim()}
            >
              {busy ? "Creating…" : "Create invitation"}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function WorkspaceDevices() {
  const { state, activeMasterLabel, mutate } = useEcho();
  const { admin, online, supported } = useMachinePermissions();
  const [inviting, setInviting] = useState(false);
  const [busy, setBusy] = useState(false);
  const devices = [...state.devices.values()]
    .map((device) => ({ device, grants: selectDeviceGrants(state, device.id) }))
    .filter(({ device, grants }) => !device.revokedAt || grants.length > 0)
    .sort((a, b) => b.device.enrolledAt.localeCompare(a.device.enrolledAt));
  async function revoke(device: Device) {
    if (
      !device.revokedAt &&
      !(await requestConfirmDialog(
        `Revoke “${device.label}”? This invalidates its invitation and workspace session. Any direct grants issued here will also be revoked.`,
      ))
    )
      return;
    setBusy(true);
    try {
      const result = await mutate<{ revoked: boolean; failedWorkerIds: readonly EnvironmentId[] }>(
        ECHO_RPC_METHODS.fleetRevokeDevice,
        { deviceId: device.id },
      );
      toastManager.add(
        result.failedWorkerIds?.length > 0
          ? {
              type: "warning",
              title: "Workspace access revoked",
              description: "Some direct grants are still active. Cleanup retries automatically.",
            }
          : { type: "success", title: "Device access revoked" },
      );
    } catch {
      toastManager.add({
        type: "error",
        title: "Could not revoke device access",
        description: "Check access on the workspace host and retry.",
      });
    } finally {
      setBusy(false);
    }
  }
  if (!admin)
    return (
      <SettingsSection title="Workspace devices" id="workspace-devices">
        <p className="px-4 py-3 text-sm text-muted-foreground">
          A workspace administrator can invite devices and revoke access.
        </p>
      </SettingsSection>
    );
  return (
    <SettingsSection
      id="workspace-devices"
      title="Workspace devices"
      description={`Manage invitations and device access for ${state.hello?.workspaceName ?? activeMasterLabel}.`}
      headerAction={
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={!online || !supported || busy}
          onClick={() => setInviting(true)}
        >
          <PlusIcon /> Invite device
        </Button>
      }
    >
      {!online && (
        <p role="status" className="px-4 py-3 text-xs text-muted-foreground">
          Reconnect to the workspace host to manage devices.
        </p>
      )}
      {online && !supported && (
        <p role="status" className="px-4 py-3 text-sm text-muted-foreground">
          Update the workspace host to invite devices with individual permissions.
        </p>
      )}
      {online && supported && devices.length === 0 && (
        <p className="px-4 py-3 text-sm text-muted-foreground">No devices invited yet.</p>
      )}
      {devices.map(({ device, grants }) => (
        <SettingsRow
          key={device.id}
          title={device.label}
          description={
            device.revokedAt
              ? `Workspace access revoked. Retrying direct access removal on ${grants.map((grant) => state.environments.get(grant.environmentId)?.name ?? "an unavailable machine").join(", ")}.`
              : `${device.lastSeenAt ? "Last seen " + relativeTime(device.lastSeenAt) : "Invited " + formatShortDate(device.enrolledAt)} · ${grants.length ? "Workspace and " + grants.length + (grants.length === 1 ? " direct connection" : " direct connections") : "Workspace only"}`
          }
          control={
            <Button
              size="xs"
              variant="outline"
              disabled={!online || busy}
              onClick={() => void revoke(device)}
            >
              {device.revokedAt ? "Retry cleanup" : "Revoke"}
            </Button>
          }
        />
      ))}
      {inviting && supported && <InviteDevice onDismiss={() => setInviting(false)} />}
    </SettingsSection>
  );
}

export function EchoDevicesSettingsSection() {
  const echo = useOptionalEcho();
  return echo ? <WorkspaceDevices key={echo.activeMasterEnvironmentId} /> : null;
}
