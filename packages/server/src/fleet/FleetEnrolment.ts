import { is } from "effect/Schema";
import { nowIso } from "../time.ts";
import {
  AuthAccessWriteScope,
  AuthGrantScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts";
import {
  EchoRpcError,
  MACHINE_EXECUTION_SCOPES,
  MachineOptionalScope,
  type MachineOptionalScopes,
  type Device,
  type DeviceGrant,
  type DeviceId,
  type EnrolmentCredential,
  type EnvironmentId,
  type FleetEnvironment,
} from "@echo/contracts";
import type { EchoHost } from "../host/EchoHost.ts";
import { newId } from "../recordIdentity.ts";
import { type OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import type { T3Gateway } from "./T3Gateway.ts";

type PendingCredential = Pick<FleetEnvironment, "endpointUrl" | "sessionSecretRef"> & {
  readonly revoked?: boolean;
};

export const DEFAULT_DEVICE_MACHINE_SCOPES: ReadonlyArray<AuthEnvironmentScope> =
  MACHINE_EXECUTION_SCOPES;

type MachineGrant = {
  readonly additionalScopes: MachineOptionalScopes;
  readonly expectedSessionSecretRef?: string;
};

function validateMachineGrant(
  store: OrchestrationStore,
  environmentId: EnvironmentId,
  grant: MachineGrant,
) {
  const prior = store.fleet.getEnvironment(environmentId);
  if (prior?.status === "revocation_pending")
    throw new Error("Finish revoking the previous connection before pairing again.");
  const active = prior && prior.status !== "removed" ? prior : undefined;
  // Only legacy execution credentials can revoke direct device grants.
  // Keep the credential until the worker has confirmed every revocation.
  if (
    active?.scopes.includes(AuthAccessWriteScope) &&
    store.fleet
      .listDeviceGrantsForEnvironment(environmentId)
      .some((deviceGrant) => deviceGrant.revokedAt === null)
  )
    throw new EchoRpcError({
      code: "conflict",
      reason:
        "Revoke this machine's device grants in Sharing & access → Workspace devices before reauthorizing it.",
    });
  const changed =
    active &&
    MachineOptionalScope.literals.some(
      (scope) => active.scopes.includes(scope) !== grant.additionalScopes.includes(scope),
    );
  // A stale dialog or a new connection made with a pasted URL must not silently
  // replace a previously granted set of permissions.
  if (
    (changed || grant.expectedSessionSecretRef !== undefined) &&
    grant.expectedSessionSecretRef !== active?.sessionSecretRef
  )
    throw new EchoRpcError({
      code: "conflict",
      reason: "This machine's permissions changed. Reopen Edit permissions and try again.",
    });
  return prior;
}

const isGrantScope = is(AuthGrantScope);

export function devicePairingLabel(label: string, deviceId: DeviceId): string {
  return `Echo device: ${label} [${deviceId}]`;
}

export function legacyDevicePairingLabel(label: string): string {
  return `Echo device: ${label}`;
}

export function narrowDeviceScopes(
  requestedScopes: ReadonlyArray<AuthEnvironmentScope> | undefined,
  callerScopes: ReadonlyArray<AuthEnvironmentScope> | undefined,
  environmentScopes: ReadonlyArray<AuthEnvironmentScope> | undefined,
): ReadonlyArray<AuthGrantScope> {
  const base = new Set(requestedScopes ?? DEFAULT_DEVICE_MACHINE_SCOPES);
  return [...base].filter(
    (scope): scope is AuthGrantScope =>
      isGrantScope(scope) &&
      DEFAULT_DEVICE_MACHINE_SCOPES.includes(scope) &&
      (callerScopes === undefined || callerScopes.includes(scope)) &&
      (environmentScopes === undefined || environmentScopes.includes(scope)),
  );
}

/**
 * Worker registration and browser device enrolment.
 * Worker secrets live in Master's secret store (`EchoHost.setSecret`) — never in echo.sqlite.
 * Devices receive narrow-scoped worker credentials; revoking a device revokes Master + all worker grants.
 */
export class FleetEnrolment {
  private readonly store: OrchestrationStore;
  private readonly host: EchoHost;
  private readonly gateway: T3Gateway;
  private readonly changing = new Set<EnvironmentId>();

  private readonly changingDevices = new Set<DeviceId>();
  private readonly registering = new Set<DeviceId>();
  private retrying = false;

  deviceAuthorized(subject: string): boolean {
    if (!subject.startsWith("echo-device:")) return true;
    return (
      this.store.fleet.getDevice(subject.slice("echo-device:".length) as DeviceId)?.revokedAt ===
      null
    );
  }

  /** A device invitation can authorize exactly one new execution machine, never a re-pair. */
  delegatedDevice(subject: string): DeviceId | undefined {
    if (!subject.startsWith("echo-device:")) return undefined;
    const id = subject.slice("echo-device:".length) as DeviceId;
    if (this.store.fleet.getDevice(id)?.revokedAt !== null || this.changingDevices.has(id))
      return undefined;
    return this.store.getMeta<boolean>(`device.execution.${id}`) === true ? id : undefined;
  }

  private async changeWorker<T>(environmentId: EnvironmentId, operation: () => Promise<T>) {
    if (this.changing.has(environmentId))
      throw new Error("This worker connection is already changing. Try again when it finishes.");
    this.changing.add(environmentId);
    try {
      return await operation();
    } finally {
      this.changing.delete(environmentId);
    }
  }

  constructor(store: OrchestrationStore, host: EchoHost, gateway: T3Gateway) {
    this.store = store;
    this.host = host;
    this.gateway = gateway;
  }

  ensureMasterEnvironment(masterName?: string): FleetEnvironment {
    const existing = this.store.fleet.getEnvironment(this.host.masterEnvironmentId);
    const resolvedName = masterName?.trim() || this.host.masterName?.trim() || "Master";
    const resolvedEndpointUrl = this.host.masterPublicUrl?.trim() || this.host.masterLoopbackUrl;
    const detectedVersion = this.host.masterVersion ?? existing?.t3Version ?? null;
    if (existing) {
      const nextVersion = this.host.masterVersion ?? existing.t3Version;
      const configuredHostName = this.host.masterName?.trim();
      const nextName =
        configuredHostName && existing.name !== configuredHostName
          ? configuredHostName
          : existing.name === "Master" && resolvedName !== "Master"
            ? resolvedName
            : existing.name;
      if (
        existing.role !== "master" ||
        nextVersion !== existing.t3Version ||
        nextName !== existing.name ||
        resolvedEndpointUrl !== existing.endpointUrl
      ) {
        return this.store.fleet.saveEnvironment("system:startup", {
          ...existing,
          role: "master",
          sessionSecretRef: "master:loopback",
          name: nextName,
          endpointUrl: resolvedEndpointUrl,
          t3Version: nextVersion,
          lastSeenAt: nowIso(),
        });
      }
      return existing;
    }
    const masterEnv: FleetEnvironment = {
      environmentId: this.host.masterEnvironmentId,
      name: resolvedName,
      role: "master",
      endpointUrl: resolvedEndpointUrl,
      sessionSecretRef: "master:loopback",
      scopes: [...DEFAULT_DEVICE_MACHINE_SCOPES],
      status: "connected",
      t3Version: detectedVersion,
      capabilities: ["threads", "projects", "workflows", "auth.sessions"],
      versionWarning: null,
      lastSeenAt: nowIso(),
    };
    return this.store.fleet.saveEnvironment("system:startup", masterEnv);
  }

  async addWorker(
    actor: string,
    pairingUrl: string,
    customName?: string,
    expectedEnvironmentId?: EnvironmentId,
    delegatedDevice?: DeviceId,
    grant: MachineGrant = { additionalScopes: [] },
  ): Promise<FleetEnvironment> {
    if (delegatedDevice) {
      if (grant.additionalScopes.length || grant.expectedSessionSecretRef)
        throw new Error("A device invitation cannot change machine permissions.");
      if (!expectedEnvironmentId || this.store.fleet.getEnvironment(expectedEnvironmentId))
        throw new Error("This invitation can only add a new machine with a verified identity.");
      if (
        this.registering.has(delegatedDevice) ||
        this.delegatedDevice(`echo-device:${delegatedDevice}`) !== delegatedDevice
      )
        throw new Error("This invitation can no longer add a machine.");
      this.registering.add(delegatedDevice);
    }
    try {
      // Reserve a known identity before spending the one-time pairing link.
      // A concurrent removal or a second registration must not orphan a grant.
      const register = () =>
        this.registerWorker(
          actor,
          pairingUrl,
          grant,
          customName,
          expectedEnvironmentId,
          delegatedDevice,
        );
      return expectedEnvironmentId
        ? await this.changeWorker(expectedEnvironmentId, register)
        : await register();
    } finally {
      if (delegatedDevice) this.registering.delete(delegatedDevice);
    }
  }

  private async registerWorker(
    actor: string,
    pairingUrl: string,
    grant: MachineGrant,
    customName?: string,
    expectedEnvironmentId?: EnvironmentId,
    delegatedDevice?: DeviceId,
  ): Promise<FleetEnvironment> {
    if (expectedEnvironmentId) validateMachineGrant(this.store, expectedEnvironmentId, grant);
    const redeemed = await this.gateway.redeemPairingUrl(
      pairingUrl,
      expectedEnvironmentId,
      grant.additionalScopes,
    );
    let committed = false;
    const persist = async () => {
      if (redeemed.environmentId === this.host.masterEnvironmentId)
        throw new Error("Cannot add the Master environment as its own worker.");
      if (expectedEnvironmentId && expectedEnvironmentId !== redeemed.environmentId)
        throw new Error("Machine identity mismatch. Check the pairing address before retrying.");
      const requested = [...MACHINE_EXECUTION_SCOPES, ...grant.additionalScopes];
      if (
        redeemed.scopes.length !== requested.length ||
        !requested.every((scope) => redeemed.scopes.includes(scope))
      )
        throw new Error("Pairing must grant the selected machine permissions.");
      const prior = validateMachineGrant(this.store, redeemed.environmentId, grant);
      if (prior && delegatedDevice)
        throw new Error("Only a workspace administrator may replace a machine.");
      // A re-pair may point at a different server. Never overwrite the secret
      // referenced by the previous endpoint while its requests are in flight.
      const secretRef = prior
        ? `echo.worker.session.${newId("session")}`
        : `echo.worker.token.${redeemed.environmentId}`;
      await this.host.setSecret(secretRef, redeemed.sessionToken);
      const versionWarning = checkVersionCompatibility(redeemed.t3Version);
      const env: FleetEnvironment = {
        environmentId: redeemed.environmentId,
        name:
          customName?.trim() || (grant.expectedSessionSecretRef && prior?.name) || redeemed.name,
        role: "worker",
        endpointUrl: redeemed.endpointUrl,
        sessionSecretRef: secretRef,
        scopes: [...redeemed.scopes],
        status: "connected",
        t3Version: redeemed.t3Version,
        capabilities: [...redeemed.capabilities],
        versionWarning,
        lastSeenAt: nowIso(),
      };
      try {
        this.store.atomic(() => {
          if (delegatedDevice) {
            if (this.delegatedDevice(`echo-device:${delegatedDevice}`) !== delegatedDevice)
              throw new Error("This invitation can no longer add a machine.");
            this.store.setMeta(actor, `device.execution.${delegatedDevice}`, false);
          }
          if (prior && prior.status !== "removed") this.queuePreviousCredential(actor, prior);
          this.store.fleet.saveEnvironment(actor, env);
        });
        committed = true;
      } catch (error) {
        await this.host.deleteSecret(secretRef);
        throw error;
      }
      if (prior && prior.status !== "removed")
        await this.cleanupPreviousCredentials(actor, env.environmentId);
      return env;
    };
    try {
      return expectedEnvironmentId
        ? await persist()
        : await this.changeWorker(redeemed.environmentId, persist);
    } catch (error) {
      // A device can lose permission during an exchange. Retire only the newly
      // issued credential, preserving any existing session and its endpoint.
      if (!committed) {
        const revoked = await this.gateway
          .revokeRetiredCredential?.(
            redeemed.endpointUrl,
            redeemed.sessionToken,
            redeemed.environmentId,
          )
          .catch(() => false);
        if (!revoked)
          this.store.commit(
            actor,
            "environment.registration_cleanup_required",
            "environment",
            redeemed.environmentId,
            {},
            () => {},
          );
      }
      throw error;
    }
  }

  private queuePreviousCredential(actor: string, prior: FleetEnvironment) {
    const key = `worker.cleanup.${prior.environmentId}`;
    const credentials = this.store.getMeta<PendingCredential[]>(key) ?? [];
    this.store.setMeta(actor, key, [
      ...credentials,
      { endpointUrl: prior.endpointUrl, sessionSecretRef: prior.sessionSecretRef },
    ]);
  }

  /** Rotation can change an endpoint. Only ever present a retired token to its original issuer. */
  private async cleanupPreviousCredentials(actor: string, environmentId: EnvironmentId) {
    const key = `worker.cleanup.${environmentId}`;
    const pending = this.store.getMeta<PendingCredential[]>(key) ?? [];
    if (!pending.length) return true;
    const outstanding: PendingCredential[] = [];
    for (const [index, credential] of pending.entries()) {
      let cleanup = credential;
      try {
        if (!credential.revoked) {
          const token = await this.host.getSecret(credential.sessionSecretRef);
          if (
            !token ||
            !(await this.gateway.revokeRetiredCredential?.(
              credential.endpointUrl,
              token,
              environmentId,
            ))
          ) {
            outstanding.push(credential);
            continue;
          }
          // Record the issuer's confirmation before deleting a retired secret.
          // Missing local storage alone can never prove a remote revocation.
          cleanup = { ...credential, revoked: true };
          this.store.setMeta(actor, key, [...outstanding, cleanup, ...pending.slice(index + 1)]);
        }
        await this.host.deleteSecret(credential.sessionSecretRef);
      } catch {
        outstanding.push(cleanup);
      }
    }
    if (outstanding.length !== pending.length) this.store.setMeta(actor, key, outstanding);
    if (outstanding.length && actor !== "system:revocation_retry")
      this.store.commit(
        actor,
        "environment.revocation_pending",
        "environment",
        environmentId,
        { count: outstanding.length },
        () => {},
      );
    return outstanding.length === 0;
  }

  async removeWorker(
    actor: string,
    environmentId: EnvironmentId,
    expectedSessionSecretRef?: string,
  ): Promise<boolean> {
    return this.changeWorker(environmentId, async () => {
      const existing = this.store.fleet.getEnvironment(environmentId);
      if (!existing || existing.status === "removed") return false;
      if (existing.role === "master") throw new Error("Cannot remove the Master environment.");
      // Another administrator may have already finished cleanup and re-paired
      // this machine while the original confirmation dialog was still open.
      if (
        expectedSessionSecretRef !== undefined &&
        existing.sessionSecretRef !== expectedSessionSecretRef
      )
        throw new Error("The machine was authorized again. Refresh its connection details.");
      // Revoke local execution first. The pending state survives restarts, invalidates
      // in-flight work, and retains the credential solely for remote cleanup.
      if (existing.status !== "revocation_pending")
        this.store.fleet.saveEnvironment(actor, { ...existing, status: "revocation_pending" });
      let complete = await this.cleanupPreviousCredentials(actor, environmentId);
      for (const grant of this.store.fleet.listDeviceGrantsForEnvironment(environmentId)) {
        if (grant.revokedAt !== null) continue;
        const device = this.store.fleet.getDevice(grant.deviceId);
        if (!device || !(await this.revokeGrant(actor, device, grant))) complete = false;
      }
      if (!complete) return false;
      const confirmationKey = `worker.revoked.${environmentId}`;
      try {
        // A missing local secret isn't proof of remote revocation. Persist
        // confirmation first so cleanup can resume after a crash or store error.
        if (this.store.getMeta<string>(confirmationKey) !== existing.sessionSecretRef) {
          if (!(await this.host.getSecret(existing.sessionSecretRef))) return false;
          if (!(await this.gateway.revokeCurrentWorkerSession?.(environmentId))) return false;
          this.store.setMeta(actor, confirmationKey, existing.sessionSecretRef);
        }
        await this.host.deleteSecret(existing.sessionSecretRef);
      } catch {
        return false;
      }
      this.store.atomic(() => {
        this.store.setMeta(actor, confirmationKey, null);
        this.store.fleet.cleanupWorkerEnvironment(actor, environmentId);
        this.store.fleet.saveEnvironment(actor, { ...existing, status: "removed" });
      });
      return true;
    });
  }

  async enrolDevice(input: {
    readonly actor: string;
    readonly label: string;
    readonly callerScopes?: ReadonlyArray<AuthEnvironmentScope>;
    readonly environmentIds?: ReadonlyArray<EnvironmentId>;
    readonly scopes?: ReadonlyArray<AuthEnvironmentScope>;
    readonly publicBaseUrl?: string;
    readonly allowExecution?: boolean;
  }): Promise<{
    readonly device: Device;
    readonly credentials: ReadonlyArray<EnrolmentCredential>;
    readonly failedWorkerIds: ReadonlyArray<EnvironmentId>;
  }> {
    const now = nowIso();
    const masterEnv = this.ensureMasterEnvironment();
    const deviceId = newId("dev") as DeviceId;
    const pairingLabel = devicePairingLabel(input.label, deviceId);
    const masterScopes = narrowDeviceScopes(input.scopes, input.callerScopes, undefined);
    if (
      !masterScopes.includes(AuthOrchestrationReadScope) ||
      (input.allowExecution && !masterScopes.includes(AuthOrchestrationOperateScope))
    )
      throw new Error("The requested device scopes are unavailable on the Master.");
    if (!this.host.issueMasterPairingCredential)
      throw new Error("The Master does not support issuing device pairing credentials.");

    const subject = `echo-device:${deviceId}`;
    const issuedMaster = await this.host.issueMasterPairingCredential({
      label: pairingLabel,
      subject,
      scopes: masterScopes,
      ...(input.publicBaseUrl ? { publicBaseUrl: input.publicBaseUrl } : {}),
    });
    const device: Device = {
      id: deviceId,
      label: input.label,
      masterSessionId: issuedMaster.sessionId,
      enrolledAt: now,
      lastSeenAt: null,
      revokedAt: null,
    };
    this.changingDevices.add(deviceId);
    try {
      try {
        this.store.atomic(() => {
          this.store.fleet.saveDevice(input.actor, device);
          if (input.allowExecution)
            this.store.setMeta(input.actor, `device.execution.${deviceId}`, true);
        });
      } catch (error) {
        await this.host.revokeMasterSession(issuedMaster.sessionId, {
          subject,
          matchLabels: [pairingLabel],
        });
        throw error;
      }

      const credentials: EnrolmentCredential[] = [
        {
          environmentId: masterEnv.environmentId,
          environmentName: masterEnv.name,
          endpointUrl: new URL(issuedMaster.pairingUrl).origin,
          pairingUrl: issuedMaster.pairingUrl,
          ...(issuedMaster.expiresAt ? { expiresAt: issuedMaster.expiresAt } : {}),
          scopes: [...masterScopes],
        },
      ];
      const failedWorkerIds: EnvironmentId[] = [];
      // Worker invitations are separate, explicitly selected grants. An unavailable
      // worker cannot roll back a working host invitation.
      for (const environmentId of new Set(input.environmentIds)) {
        if (environmentId === masterEnv.environmentId) continue;
        try {
          await this.changeWorker(environmentId, async () => {
            const env = this.store.fleet.getEnvironment(environmentId);
            if (!env || env.status !== "connected" || !env.scopes.includes(AuthAccessWriteScope))
              throw new Error("This machine cannot issue device credentials.");
            const scopes = narrowDeviceScopes(masterScopes, undefined, env.scopes);
            if (!scopes.includes(AuthOrchestrationReadScope))
              throw new Error("Read access is required.");
            const issued = await this.gateway.createScopedPairingCredential({
              environmentId,
              scopes,
              label: pairingLabel,
            });
            try {
              this.store.fleet.saveDeviceGrant(input.actor, {
                deviceId,
                environmentId,
                workerSessionId: issued.sessionId,
                scopes,
                issuedAt: nowIso(),
                revokedAt: null,
              });
            } catch (error) {
              await this.gateway.revokeMachineSession(environmentId, issued.sessionId, {
                matchLabels: [pairingLabel],
              });
              throw error;
            }
            credentials.push({
              environmentId,
              environmentName: env.name,
              endpointUrl: env.endpointUrl,
              pairingUrl: issued.pairingUrl,
              scopes,
              ...(issued.expiresAt ? { expiresAt: issued.expiresAt } : {}),
            });
          });
        } catch {
          failedWorkerIds.push(environmentId);
        }
      }
      if (failedWorkerIds.length)
        this.store.commit(
          input.actor,
          "device.grant_failed",
          "device",
          deviceId,
          { failedWorkerIds },
          () => {},
        );
      return { device, credentials, failedWorkerIds };
    } finally {
      this.changingDevices.delete(deviceId);
    }
  }

  private async revokeGrant(actor: string, device: Device, grant: DeviceGrant): Promise<boolean> {
    try {
      const revoked = await this.gateway.revokeMachineSession(
        grant.environmentId,
        grant.workerSessionId,
        {
          matchLabels: this.buildDeviceMatchLabels(device),
        },
      );
      if (!revoked) return false;
      this.store.fleet.saveDeviceGrant(actor, { ...grant, revokedAt: nowIso() });
      return true;
    } catch {
      return false;
    }
  }

  async revokeDevice(
    actor: string,
    deviceId: DeviceId,
    options?: { readonly excludeSessionId?: string },
  ) {
    const device = this.store.fleet.getDevice(deviceId);
    if (!device) throw new Error("Device not found.");
    if (this.changingDevices.has(deviceId))
      throw new Error("This device is already changing. Try again shortly.");
    this.changingDevices.add(deviceId);
    try {
      const excludeSessionId =
        options?.excludeSessionId ?? (actor.startsWith("user:") ? actor.slice(5) : undefined);
      if (!device.revokedAt) {
        const revoked = await this.host.revokeMasterSession(device.masterSessionId, {
          subject: `echo-device:${deviceId}`,
          matchLabels: this.buildDeviceMatchLabels(device),
          ...(excludeSessionId ? { excludeSessionId } : {}),
        });
        if (!revoked)
          throw new Error("Could not verify workspace revocation. Retry from Sharing & access.");
      }
      const updated = device.revokedAt
        ? device
        : this.store.fleet.saveDevice(actor, { ...device, revokedAt: nowIso() });
      const failedWorkerIds: EnvironmentId[] = [];
      let revokedWorkerCount = 0;
      for (const grant of this.store.fleet.listDeviceGrants(deviceId)) {
        if (grant.revokedAt !== null) continue;
        const ok = await this.changeWorker(grant.environmentId, () =>
          this.revokeGrant(actor, device, grant),
        ).catch(() => false);
        if (ok) revokedWorkerCount++;
        else failedWorkerIds.push(grant.environmentId);
      }
      if (failedWorkerIds.length && actor !== "system:revocation_retry")
        this.store.commit(
          actor,
          "device.revocation_pending",
          "device",
          deviceId,
          { failedWorkerIds },
          () => {},
        );
      return { device: updated, revokedWorkerCount, failedWorkerIds };
    } finally {
      this.changingDevices.delete(deviceId);
    }
  }

  async retryPendingRevocations(): Promise<void> {
    if (this.retrying) return;
    this.retrying = true;
    const actor = "system:revocation_retry";
    try {
      for (const env of this.store.fleet.listEnvironments()) {
        if (env.role !== "worker" || this.changing.has(env.environmentId)) continue;
        if (env.status === "revocation_pending") await this.removeWorker(actor, env.environmentId);
        else if (env.status !== "removed")
          await this.changeWorker(env.environmentId, () =>
            this.cleanupPreviousCredentials(actor, env.environmentId),
          );
      }
      for (const device of this.store.fleet.listDevices()) {
        if (!device.revokedAt || this.changingDevices.has(device.id)) continue;
        if (this.store.fleet.listDeviceGrants(device.id).some((grant) => grant.revokedAt === null))
          await this.revokeDevice(actor, device.id);
      }
    } finally {
      this.retrying = false;
    }
  }

  private buildDeviceMatchLabels(device: Device): ReadonlyArray<string> {
    const labels = [devicePairingLabel(device.label, device.id)];
    // Older T3 grants use the display label alone. Revoke them only when it uniquely identifies this device.
    const otherActiveWithSameLabel = this.store.fleet
      .listDevices()
      .some((d) => d.id !== device.id && d.revokedAt === null && d.label === device.label);
    if (!otherActiveWithSameLabel) {
      labels.push(legacyDevicePairingLabel(device.label));
    }
    return labels;
  }
}

function checkVersionCompatibility(version: string | null): string | null {
  if (!version) return "Worker did not report a T3 Code version.";
  const majorMinor = version.replace(/^v/, "").split(".").slice(0, 2).join(".");
  if (majorMinor !== "0.1") {
    return `Worker T3 Code version (${version}) differs from Echo's pinned baseline (0.1.x).`;
  }
  return null;
}
