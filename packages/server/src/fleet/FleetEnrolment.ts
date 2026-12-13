import { is } from "effect/Schema";
import { nowIso } from "../time.ts";
import {
  AuthAccessWriteScope,
  AuthGrantScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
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
import { newId, type OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import type { T3Gateway } from "./T3Gateway.ts";

export const DEFAULT_DEVICE_WORKER_SCOPES: ReadonlyArray<AuthEnvironmentScope> = [
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthTerminalOperateScope,
];

const isGrantScope = is(AuthGrantScope);
const FORBIDDEN_ENROLLED_DEVICE_SCOPES: ReadonlySet<AuthEnvironmentScope> = new Set([
  AuthAccessWriteScope,
  AuthSettingsWriteScope,
]);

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
  const base = new Set(requestedScopes ?? DEFAULT_DEVICE_WORKER_SCOPES);
  return [...base].filter(
    (scope): scope is AuthGrantScope =>
      isGrantScope(scope) &&
      !FORBIDDEN_ENROLLED_DEVICE_SCOPES.has(scope) &&
      (callerScopes === undefined || callerScopes.includes(scope)) &&
      (environmentScopes === undefined || environmentScopes.includes(scope)),
  );
}

/**
 * Worker registration and browser device enrolment (Spec 7.3, G13, M1).
 * Worker secrets live in Master's secret store (`EchoHost.setSecret`) — never in echo.sqlite.
 * Devices receive narrow-scoped worker credentials; revoking a device revokes Master + all worker grants.
 */
export class FleetEnrolment {
  private readonly store: OrchestrationStore;
  private readonly host: EchoHost;
  private readonly gateway: T3Gateway;
  private readonly changing = new Set<EnvironmentId>();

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
    const existing = this.store.getEnvironment(this.host.masterEnvironmentId);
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
        return this.store.saveEnvironment("system:startup", {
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
      scopes: [...DEFAULT_DEVICE_WORKER_SCOPES],
      status: "connected",
      t3Version: detectedVersion,
      capabilities: ["threads", "projects", "workflows", "auth.sessions"],
      versionWarning: null,
      lastSeenAt: nowIso(),
    };
    return this.store.saveEnvironment("system:startup", masterEnv);
  }

  async addWorker(
    actor: string,
    pairingUrl: string,
    customName?: string,
  ): Promise<FleetEnvironment> {
    const redeemed = await this.gateway.redeemPairingUrl(pairingUrl);
    if (redeemed.environmentId === this.host.masterEnvironmentId) {
      throw new Error("Cannot add the Master environment as its own worker.");
    }
    return this.changeWorker(redeemed.environmentId, async () => {
      const prior = this.store.getEnvironment(redeemed.environmentId);
      // A re-pair may point at a different server. Never overwrite the secret
      // referenced by the previous endpoint while its requests are in flight.
      const secretRef = prior
        ? `echo.worker.session.${newId("session")}`
        : `echo.worker.token.${redeemed.environmentId}`;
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
      try {
        this.store.saveEnvironment(actor, env);
      } catch (error) {
        await this.host.deleteSecret(secretRef);
        throw error;
      }
      if (prior && prior.status !== "removed") await this.host.deleteSecret(prior.sessionSecretRef);
      return env;
    });
  }

  async removeWorker(actor: string, environmentId: EnvironmentId): Promise<boolean> {
    return this.changeWorker(environmentId, () => this.disconnectWorker(actor, environmentId));
  }

  private async disconnectWorker(actor: string, environmentId: EnvironmentId): Promise<boolean> {
    const existing = this.store.getEnvironment(environmentId);
    if (!existing || existing.status === "removed") return false;
    if (existing.role === "master") {
      throw new Error("Cannot remove the Master environment.");
    }

    // 1. Best-effort revoke active device grants on this worker before dropping Echo's worker credential
    const activeGrants = this.store
      .listDeviceGrantsForEnvironment(environmentId)
      .filter((g) => g.revokedAt === null);
    for (const grant of activeGrants) {
      const device = this.store.getDevice(grant.deviceId);
      const matchLabels = device ? this.buildDeviceMatchLabels(device) : undefined;
      try {
        await this.gateway.revokeWorkerSession(
          environmentId,
          grant.workerSessionId,
          matchLabels ? { matchLabels } : undefined,
        );
      } catch {
        // Worker may already be offline; still proceed with cleanup
      }
    }

    // 2. Best-effort revoke Echo's own worker session on the remote server
    if (this.gateway.revokeCurrentWorkerSession) {
      try {
        await this.gateway.revokeCurrentWorkerSession(environmentId);
      } catch {
        // Ignore if worker is offline or rejects self-revocation
      }
    }

    // 3. Delete stored credential, clean up device grants & project members, mark removed
    await this.host.deleteSecret(existing.sessionSecretRef);
    this.store.cleanupWorkerEnvironment(actor, environmentId);
    this.store.saveEnvironment(actor, {
      ...existing,
      status: "removed",
    });
    return true;
  }

  async enrolDevice(input: {
    readonly actor: string;
    readonly label: string;
    readonly callerScopes?: ReadonlyArray<AuthEnvironmentScope>;
    readonly environmentIds?: ReadonlyArray<EnvironmentId>;
    readonly scopes?: ReadonlyArray<AuthEnvironmentScope>;
    readonly publicBaseUrl?: string;
  }): Promise<{
    readonly device: Device;
    readonly credentials: ReadonlyArray<EnrolmentCredential>;
  }> {
    const now = nowIso();
    const masterEnv = this.ensureMasterEnvironment();
    const deviceId = newId("dev") as DeviceId;
    const pairingLabel = devicePairingLabel(input.label, deviceId);

    // Narrow device scopes — strictly exclude access:write & settings:write and intersect callerScopes
    const masterScopes = narrowDeviceScopes(input.scopes, input.callerScopes, undefined);
    if (masterScopes.length === 0) {
      throw new Error("The requested device scopes are unavailable on the Master.");
    }

    // Mint a fresh dedicated Master pairing credential — NEVER reuse the admin's own sessionId!
    if (!this.host.issueMasterPairingCredential) {
      throw new Error("The Master does not support issuing device pairing credentials.");
    }
    const targetEnvs = this.store
      .listEnvironments()
      .filter((e) => e.role === "worker" && e.status !== "removed")
      .filter((e) => !input.environmentIds || input.environmentIds.includes(e.environmentId))
      .map((env) => {
        const scopes = narrowDeviceScopes(masterScopes, undefined, env.scopes);
        if (scopes.length === 0) {
          throw new Error(`The requested device scopes are unavailable on worker "${env.name}".`);
        }
        return { env, scopes };
      });
    const issuedMaster = await this.host.issueMasterPairingCredential({
      label: pairingLabel,
      scopes: masterScopes,
      ...(input.publicBaseUrl ? { publicBaseUrl: input.publicBaseUrl } : {}),
    });

    const issuedWorkers: Array<{
      readonly env: FleetEnvironment;
      readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
      readonly issued: { readonly pairingUrl: string; readonly sessionId: string };
    }> = [];

    try {
      for (const { env, scopes } of targetEnvs) {
        const issued = await this.gateway.createScopedPairingCredential({
          environmentId: env.environmentId,
          scopes,
          label: pairingLabel,
        });
        issuedWorkers.push({ env, scopes, issued });
      }
    } catch (err) {
      // Rollback any credentials already minted before failing so zero orphaned links remain!
      const callerSessionId = input.actor.startsWith("user:") ? input.actor.slice(5) : undefined;
      try {
        await this.host.revokeMasterSession(issuedMaster.sessionId, {
          matchLabels: [pairingLabel],
          ...(callerSessionId ? { excludeSessionId: callerSessionId } : {}),
        });
      } catch {
        // best-effort rollback
      }
      for (const minted of issuedWorkers) {
        try {
          await this.gateway.revokeWorkerSession(
            minted.env.environmentId,
            minted.issued.sessionId,
            {
              matchLabels: [pairingLabel],
            },
          );
        } catch {
          // best-effort rollback
        }
      }
      throw err;
    }

    const device: Device = {
      id: deviceId,
      label: input.label,
      masterSessionId: issuedMaster.sessionId,
      enrolledAt: now,
      lastSeenAt: now,
      revokedAt: null,
    };
    this.store.saveDevice(input.actor, device);

    let masterCredentialEndpoint = masterEnv.endpointUrl;
    try {
      masterCredentialEndpoint = new URL(issuedMaster.pairingUrl).origin;
    } catch {
      // keep masterEnv.endpointUrl fallback
    }

    const credentials: Array<EnrolmentCredential> = [
      {
        environmentId: masterEnv.environmentId,
        environmentName: masterEnv.name,
        endpointUrl: masterCredentialEndpoint,
        pairingUrl: issuedMaster.pairingUrl,
        scopes: [...masterScopes],
      },
    ];

    for (const minted of issuedWorkers) {
      const grant: DeviceGrant = {
        deviceId: device.id,
        environmentId: minted.env.environmentId,
        workerSessionId: minted.issued.sessionId,
        scopes: [...minted.scopes],
        issuedAt: now,
        revokedAt: null,
      };
      this.store.saveDeviceGrant(input.actor, grant);
      credentials.push({
        environmentId: minted.env.environmentId,
        environmentName: minted.env.name,
        endpointUrl: minted.env.endpointUrl,
        pairingUrl: minted.issued.pairingUrl,
        scopes: [...minted.scopes],
      });
    }

    return { device, credentials };
  }

  async revokeDevice(
    actor: string,
    deviceId: DeviceId,
    options?: { readonly excludeSessionId?: string },
  ): Promise<{
    readonly device: Device;
    readonly revokedWorkerCount: number;
    readonly failedWorkerIds: ReadonlyArray<EnvironmentId>;
  }> {
    const device = this.store.getDevice(deviceId);
    if (!device) {
      throw new Error(`Device not found: ${deviceId}`);
    }
    const now = nowIso();
    const matchLabels = this.buildDeviceMatchLabels(device);
    const excludeSessionId =
      options?.excludeSessionId ?? (actor.startsWith("user:") ? actor.slice(5) : undefined);

    await this.host.revokeMasterSession(device.masterSessionId, {
      matchLabels,
      ...(excludeSessionId ? { excludeSessionId } : {}),
    });

    const grants = this.store.listDeviceGrants(deviceId).filter((g) => g.revokedAt === null);
    let revokedWorkerCount = 0;
    const failedWorkerIds: Array<EnvironmentId> = [];

    for (const grant of grants) {
      try {
        const ok = await this.gateway.revokeWorkerSession(
          grant.environmentId,
          grant.workerSessionId,
          { matchLabels },
        );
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

  private buildDeviceMatchLabels(device: Device): ReadonlyArray<string> {
    const labels = [devicePairingLabel(device.label, device.id)];
    // Include legacy label format only when no other active device shares the exact same display label.
    const otherActiveWithSameLabel = this.store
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
