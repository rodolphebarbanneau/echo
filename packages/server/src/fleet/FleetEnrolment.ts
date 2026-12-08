import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthTerminalOperateScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts";
import type {
  Device,
  DeviceGrant,
  DeviceId,
  EnrolmentCredential,
  EnvironmentId,
  FleetEnvironment,
} from "@echo/contracts";
import type { EchoHost } from "../host/EchoHost.ts";
import { newId, nowIso, type EchoStore } from "../persistence/EchoStore.ts";
import type { T3Gateway } from "./T3Gateway.ts";

export const DEFAULT_DEVICE_WORKER_SCOPES: ReadonlyArray<AuthEnvironmentScope> = [
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthTerminalOperateScope,
];

/**
 * Worker registration and browser device enrolment (Spec 7.3, G13, M1).
 * Worker secrets live in Master's secret store (`EchoHost.setSecret`) — never in echo.sqlite.
 * Devices receive narrow-scoped worker credentials; revoking a device revokes Master + all worker grants.
 */
export class FleetEnrolment {
  private readonly store: EchoStore;
  private readonly host: EchoHost;
  private readonly gateway: T3Gateway;

  constructor(store: EchoStore, host: EchoHost, gateway: T3Gateway) {
    this.store = store;
    this.host = host;
    this.gateway = gateway;
  }

  ensureMasterEnvironment(masterName = "Master"): FleetEnvironment {
    const existing = this.store.getEnvironment(this.host.masterEnvironmentId);
    if (existing) return existing;
    const masterEnv: FleetEnvironment = {
      environmentId: this.host.masterEnvironmentId,
      name: masterName,
      role: "master",
      endpointUrl: this.host.masterLoopbackUrl,
      sessionSecretRef: "master:loopback",
      scopes: [...DEFAULT_DEVICE_WORKER_SCOPES],
      status: "connected",
      t3Version: "0.1.14",
      capabilities: ["threads", "projects", "workflows", "auth.sessions"],
      versionWarning: null,
      lastSeenAt: nowIso(),
    };
    return this.store.saveEnvironment("system:startup", masterEnv);
  }

  async addWorker(actor: string, pairingUrl: string, customName?: string): Promise<FleetEnvironment> {
    const redeemed = await this.gateway.redeemPairingUrl(pairingUrl);
    const secretRef = `echo.worker.token.${redeemed.environmentId}`;
    await this.host.setSecret(secretRef, redeemed.sessionToken);

    const versionWarning = checkVersionCompatibility(redeemed.t3Version);
    const env: FleetEnvironment = {
      environmentId: redeemed.environmentId,
      name: customName?.trim() || redeemed.name,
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
    return this.store.saveEnvironment(actor, env);
  }

  async removeWorker(actor: string, environmentId: EnvironmentId): Promise<boolean> {
    const existing = this.store.getEnvironment(environmentId);
    if (!existing) return false;
    if (existing.role === "master") {
      throw new Error("Cannot remove the Master environment.");
    }
    await this.host.deleteSecret(existing.sessionSecretRef);
    this.store.saveEnvironment(actor, {
      ...existing,
      status: "removed",
    });
    return true;
  }

  async enrolDevice(input: {
    readonly actor: string;
    readonly label: string;
    readonly masterSessionId: string;
    readonly environmentIds?: ReadonlyArray<EnvironmentId>;
    readonly scopes?: ReadonlyArray<AuthEnvironmentScope>;
  }): Promise<{ readonly device: Device; readonly credentials: ReadonlyArray<EnrolmentCredential> }> {
    const now = nowIso();
    const device: Device = {
      id: newId("dev") as DeviceId,
      label: input.label,
      masterSessionId: input.masterSessionId,
      enrolledAt: now,
      lastSeenAt: now,
      revokedAt: null,
    };
    this.store.saveDevice(input.actor, device);

    const targetEnvs = this.store
      .listEnvironments()
      .filter((e) => e.role === "worker" && e.status !== "removed")
      .filter((e) => !input.environmentIds || input.environmentIds.includes(e.environmentId));

    // Narrow device scopes — never include access.write or settings.write on workers (Spec 7.3)
    const allowedScopes: ReadonlyArray<AuthEnvironmentScope> =
      input.scopes && input.scopes.length > 0 ? input.scopes : DEFAULT_DEVICE_WORKER_SCOPES;

    const credentials: Array<EnrolmentCredential> = [];
    for (const env of targetEnvs) {
      const issued = await this.gateway.createScopedPairingCredential({
        environmentId: env.environmentId,
        scopes: allowedScopes,
        label: `Echo device: ${input.label}`,
      });
      const grant: DeviceGrant = {
        deviceId: device.id,
        environmentId: env.environmentId,
        workerSessionId: issued.sessionId,
        scopes: [...allowedScopes],
        issuedAt: now,
        revokedAt: null,
      };
      this.store.saveDeviceGrant(input.actor, grant);
      credentials.push({
        environmentId: env.environmentId,
        environmentName: env.name,
        endpointUrl: env.endpointUrl,
        pairingUrl: issued.pairingUrl,
        scopes: [...allowedScopes],
      });
    }

    return { device, credentials };
  }

  async revokeDevice(actor: string, deviceId: DeviceId): Promise<{
    readonly device: Device;
    readonly revokedWorkerCount: number;
    readonly failedWorkerIds: ReadonlyArray<EnvironmentId>;
  }> {
    const device = this.store.getDevice(deviceId);
    if (!device) {
      throw new Error(`Device not found: ${deviceId}`);
    }
    const now = nowIso();
    await this.host.revokeMasterSession(device.masterSessionId);

    const grants = this.store.listDeviceGrants(deviceId).filter((g) => g.revokedAt === null);
    let revokedWorkerCount = 0;
    const failedWorkerIds: Array<EnvironmentId> = [];

    for (const grant of grants) {
      try {
        const ok = await this.gateway.revokeWorkerSession(grant.environmentId, grant.workerSessionId);
        if (ok) {
          revokedWorkerCount += 1;
          this.store.saveDeviceGrant(actor, { ...grant, revokedAt: now });
        } else {
          failedWorkerIds.push(grant.environmentId);
        }
      } catch {
        failedWorkerIds.push(grant.environmentId);
      }
    }

    const updated = this.store.saveDevice(actor, {
      ...device,
      revokedAt: now,
    });
    return { device: updated, revokedWorkerCount, failedWorkerIds };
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
