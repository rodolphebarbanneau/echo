import { nowIso } from "../time.ts";
import type {
  Device,
  DeviceGrant,
  DeviceId,
  SpaceId,
  EnvironmentId,
  FleetEnvironment,
  IsoDateTime,
  ProjectId,
} from "@echo/contracts";
import { mapEnvironment, mapDevice, mapDeviceGrant } from "./rows.ts";
import type { StoreTransactions } from "./StoreTransactions.ts";

export class FleetStore {
  private readonly transactions: StoreTransactions;

  constructor(transactions: StoreTransactions) {
    this.transactions = transactions;
  }

  private get db() {
    return this.transactions.database.db;
  }

  saveEnvironment(actor: string, env: FleetEnvironment): FleetEnvironment {
    return this.transactions.commit(
      actor,
      "environment.saved",
      "environment",
      env.environmentId,
      { status: env.status, role: env.role },
      (emit) => {
        this.db
          .prepare(
            `INSERT INTO environment (
              environment_id, name, role, endpoint_url, session_secret_ref, scopes_json,
              status, t3_version, capabilities_json, version_warning, last_seen_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(environment_id) DO UPDATE SET
              name = excluded.name,
              role = excluded.role,
              endpoint_url = excluded.endpoint_url,
              session_secret_ref = excluded.session_secret_ref,
              scopes_json = excluded.scopes_json,
              status = excluded.status,
              t3_version = excluded.t3_version,
              capabilities_json = excluded.capabilities_json,
              version_warning = excluded.version_warning,
              last_seen_at = excluded.last_seen_at`,
          )
          .run(
            env.environmentId,
            env.name,
            env.role,
            env.endpointUrl,
            env.sessionSecretRef,
            JSON.stringify(env.scopes),
            env.status,
            env.t3Version,
            JSON.stringify(env.capabilities),
            env.versionWarning,
            env.lastSeenAt,
          );
        emit({ kind: "environment", value: env });
        return env;
      },
    );
  }

  recordHeartbeat(environmentId: EnvironmentId, seenAt: IsoDateTime): void {
    this.transactions.heartbeat(() => {
      const row = this.db
        .prepare(`UPDATE environment SET last_seen_at = ?
          WHERE environment_id = ? AND status = 'connected' AND last_seen_at IS NOT ?
          RETURNING *`)
        .get(seenAt, environmentId, seenAt);
      return row ? mapEnvironment(row) : null;
    });
  }

  getEnvironment(environmentId: EnvironmentId): FleetEnvironment | null {
    const row = this.db
      .prepare(`SELECT * FROM environment WHERE environment_id = ?`)
      .get(environmentId) as Record<string, unknown> | undefined;
    return row ? mapEnvironment(row) : null;
  }

  listEnvironments(): ReadonlyArray<FleetEnvironment> {
    const rows = this.db.prepare(`SELECT * FROM environment ORDER BY name ASC`).all() as Array<
      Record<string, unknown>
    >;
    return rows.map(mapEnvironment);
  }

  saveDevice(actor: string, device: Device): Device {
    return this.transactions.commit(
      actor,
      "device.saved",
      "device",
      device.id,
      { label: device.label },
      (emit) => {
        this.db
          .prepare(
            `INSERT INTO device (id, label, master_session_id, enrolled_at, last_seen_at, revoked_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             label = excluded.label,
             last_seen_at = excluded.last_seen_at,
             revoked_at = excluded.revoked_at`,
          )
          .run(
            device.id,
            device.label,
            device.masterSessionId,
            device.enrolledAt,
            device.lastSeenAt,
            device.revokedAt,
          );
        emit({ kind: "device", value: device });
        return device;
      },
    );
  }

  saveDeviceGrant(actor: string, grant: DeviceGrant): DeviceGrant {
    return this.transactions.commit(
      actor,
      "device.grant_saved",
      "device",
      grant.deviceId,
      { environmentId: grant.environmentId },
      (emit) => {
        this.db
          .prepare(
            `INSERT INTO device_grant (device_id, environment_id, worker_session_id, scopes_json, issued_at, revoked_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(device_id, environment_id) DO UPDATE SET
               worker_session_id = excluded.worker_session_id,
               scopes_json = excluded.scopes_json,
               revoked_at = excluded.revoked_at`,
          )
          .run(
            grant.deviceId,
            grant.environmentId,
            grant.workerSessionId,
            JSON.stringify(grant.scopes),
            grant.issuedAt,
            grant.revokedAt,
          );
        emit({ kind: "device_grant", value: grant });
        return grant;
      },
    );
  }

  getDevice(deviceId: DeviceId): Device | null {
    const row = this.db.prepare(`SELECT * FROM device WHERE id = ?`).get(deviceId) as
      | Record<string, unknown>
      | undefined;
    return row ? mapDevice(row) : null;
  }

  listDevices(): ReadonlyArray<Device> {
    const rows = this.db.prepare(`SELECT * FROM device ORDER BY enrolled_at DESC`).all() as Array<
      Record<string, unknown>
    >;
    return rows.map(mapDevice);
  }

  listDeviceGrants(deviceId: DeviceId): ReadonlyArray<DeviceGrant> {
    const rows = this.db
      .prepare(`SELECT * FROM device_grant WHERE device_id = ?`)
      .all(deviceId) as Array<Record<string, unknown>>;
    return rows.map(mapDeviceGrant);
  }

  listDeviceGrantsForEnvironment(environmentId: EnvironmentId): ReadonlyArray<DeviceGrant> {
    const rows = this.db
      .prepare(`SELECT * FROM device_grant WHERE environment_id = ?`)
      .all(environmentId) as Array<Record<string, unknown>>;
    return rows.map(mapDeviceGrant);
  }

  cleanupWorkerEnvironment(
    actor: string,
    environmentId: EnvironmentId,
  ): {
    readonly removedGrants: number;
    readonly removedMembers: number;
  } {
    const now = nowIso();
    return this.transactions.commit(
      actor,
      "environment.cleaned_up",
      "environment",
      environmentId,
      {},
      (emit) => {
        const grants = this.listDeviceGrantsForEnvironment(environmentId);
        const members = this.db
          .prepare(`SELECT space_id, project_id FROM space_project WHERE environment_id = ?`)
          .all(environmentId) as Array<{
          readonly space_id: string;
          readonly project_id: string;
        }>;

        const grantRes = this.db
          .prepare(`DELETE FROM device_grant WHERE environment_id = ?`)
          .run(environmentId);
        for (const grant of grants) {
          emit({ kind: "device_grant", value: { ...grant, revokedAt: grant.revokedAt ?? now } });
        }

        const memberRes = this.db
          .prepare(`DELETE FROM space_project WHERE environment_id = ?`)
          .run(environmentId);
        for (const member of members) {
          emit({
            kind: "member_deleted",
            spaceId: member.space_id as SpaceId,
            environmentId,
            projectId: member.project_id as ProjectId,
          });
        }

        return {
          removedGrants: Number(grantRes.changes),
          removedMembers: Number(memberRes.changes),
        };
      },
    );
  }
}
