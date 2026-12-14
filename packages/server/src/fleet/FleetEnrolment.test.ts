import { describe, expect, it } from "vite-plus/test";
import {
  AuthAccessWriteScope,
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  AuthTerminalOperateScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts";
import type { EnvironmentId } from "@echo/contracts";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import type { EchoHost } from "../host/EchoHost.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { FleetEnrolment, narrowDeviceScopes } from "./FleetEnrolment.ts";
import type { T3Gateway } from "./T3Gateway.ts";

describe("FleetEnrolment device isolation & scope narrowing", () => {
  it("reserves the machine before exchange and retires a credential if local persistence fails", async () => {
    const db = new OrchestrationDatabase(":memory:");
    const store = new OrchestrationStore(db, new ChangeFeed());
    const id = "build" as EnvironmentId;
    const redeemed: string[] = [];
    const retired: string[] = [];
    const pending = Promise.withResolvers<void>();
    const host = {
      masterEnvironmentId: "workspace" as EnvironmentId,
      setSecret: async () => {
        throw new Error("Cannot persist");
      },
    } as unknown as EchoHost;
    const gateway = {
      redeemPairingUrl: async (url: string) => {
        redeemed.push(url);
        await pending.promise;
        return {
          environmentId: id,
          endpointUrl: "https://machine.test",
          name: "Build",
          sessionToken: "unused-session",
          scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
          capabilities: ["threads"],
          t3Version: "0.1.16",
        };
      },
      revokeRetiredCredential: async (_url: string, token: string) => {
        retired.push(token);
        return true;
      },
    } as unknown as T3Gateway;
    const fleet = new FleetEnrolment(store, host, gateway);
    try {
      const inFlight = fleet.addWorker("user", "first", undefined, id);
      await expect(fleet.addWorker("user", "second", undefined, id)).rejects.toThrow(
        /already changing/,
      );
      expect(redeemed).toEqual(["first"]);
      pending.resolve();
      await expect(inFlight).rejects.toThrow(/Cannot persist/);
      expect(retired).toEqual(["unused-session"]);
      expect(store.fleet.getEnvironment(id)).toBeNull();
      const elevated = new FleetEnrolment(store, host, {
        ...gateway,
        redeemPairingUrl: async (url) => {
          const worker = await gateway.redeemPairingUrl(url);
          return {
            ...worker,
            sessionToken: "overbroad-session",
            scopes: [...worker.scopes, AuthAccessWriteScope],
          };
        },
      });
      await expect(elevated.addWorker("user", "third", undefined, id)).rejects.toThrow(
        /selected machine permissions/,
      );
      expect(retired).toEqual(["unused-session", "overbroad-session"]);
      expect(store.fleet.getEnvironment(id)).toBeNull();
    } finally {
      db.close();
    }
  });

  it("never widens an empty or disjoint scope intersection to read access", () => {
    const optional = [AuthFilesystemReadScope, AuthSourceControlWriteScope];
    expect(narrowDeviceScopes(optional, optional, optional)).toEqual([]);
    expect(narrowDeviceScopes(["review:write"], undefined, undefined)).toEqual([]);
    expect(narrowDeviceScopes([], undefined, undefined)).toEqual([]);
    expect(narrowDeviceScopes(undefined, [], undefined)).toEqual([]);
    expect(narrowDeviceScopes(undefined, undefined, [])).toEqual([]);
    expect(narrowDeviceScopes([AuthAccessWriteScope], [AuthAccessWriteScope], undefined)).toEqual(
      [],
    );
    expect(
      narrowDeviceScopes([AuthTerminalOperateScope], [AuthOrchestrationReadScope], undefined),
    ).toEqual([]);
    expect(
      narrowDeviceScopes(undefined, [AuthOrchestrationReadScope], [AuthTerminalOperateScope]),
    ).toEqual([]);
  });

  it("mints a dedicated fresh Master pairing credential, narrows scopes excluding access:write, and NEVER revokes admin session", async () => {
    const db = new OrchestrationDatabase(":memory:");
    const feed = new ChangeFeed();
    const store = new OrchestrationStore(db, feed);
    const secrets = new Map<string, string>();
    const revokedMasterSessions: Array<string> = [];
    const revokedWorkerSessions: Array<{ envId: EnvironmentId; sessionId: string }> = [];
    const issuedWorkerScopes: Array<ReadonlyArray<AuthEnvironmentScope>> = [];
    const issuedMasterScopes: Array<ReadonlyArray<AuthEnvironmentScope>> = [];

    const host: EchoHost = {
      echoHome: "/tmp/echo-fleet-test",
      masterEnvironmentId: "env_master" as EnvironmentId,
      masterLoopbackUrl: "http://127.0.0.1:3773",
      masterVersion: "0.1.14-real",
      getMasterLoopbackToken: async () => "master_loopback_tok",
      getSecret: async (k) => secrets.get(k) ?? null,
      setSecret: async (k, v) => {
        secrets.set(k, v);
      },
      deleteSecret: async (k) => {
        secrets.delete(k);
      },
      registerOrchestratorMcp: async () => undefined,
      issueMasterPairingCredential: async (input) => {
        issuedMasterScopes.push(input.scopes);
        return {
          pairingUrl: "http://127.0.0.1:3773/pair?token=fresh_master_pair_tok",
          sessionId: "master_device_sess_42",
        };
      },
      revokeMasterSession: async (sid) => {
        revokedMasterSessions.push(sid);
        return true;
      },
    };

    const gateway = {
      redeemPairingUrl: async () => ({
        environmentId: "env_worker_1" as EnvironmentId,
        endpointUrl: "http://10.0.0.9:3773",
        name: "Build Box",
        sessionToken: "worker_tok",
        scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
        t3Version: "0.1.14",
        capabilities: ["threads"],
      }),
      createScopedPairingCredential: async (input: {
        environmentId: EnvironmentId;
        scopes: ReadonlyArray<AuthEnvironmentScope>;
        label: string;
      }) => {
        issuedWorkerScopes.push(input.scopes);
        return {
          pairingUrl: "http://10.0.0.9:3773/pair?token=worker_pair_tok",
          sessionId: "worker_device_sess_77",
        };
      },
      revokeMachineSession: async (envId: EnvironmentId, sessionId: string) => {
        revokedWorkerSessions.push({ envId, sessionId });
        return true;
      },
    } as unknown as T3Gateway;

    const enrolment = new FleetEnrolment(store, host, gateway);
    const masterEnv = enrolment.ensureMasterEnvironment();
    expect(masterEnv.t3Version).toBe("0.1.14-real");
    const restarted = new FleetEnrolment(
      store,
      {
        ...host,
        masterLoopbackUrl: "http://127.0.0.1:4333",
      },
      gateway,
    );
    expect(restarted.ensureMasterEnvironment().endpointUrl).toBe("http://127.0.0.1:4333");

    const self = new FleetEnrolment(store, host, {
      ...gateway,
      redeemPairingUrl: async (url) => ({
        ...(await gateway.redeemPairingUrl(url)),
        environmentId: masterEnv.environmentId,
      }),
    });
    await expect(self.addWorker("user:admin", "self")).rejects.toThrow(/own worker/);
    expect(secrets.size).toBe(0);
    expect(store.fleet.getEnvironment(masterEnv.environmentId)?.role).toBe("master");

    const worker = await enrolment.addWorker(
      "user:admin_sess_1",
      "http://10.0.0.9:3773/pair?token=bootstrap",
    );
    // Model an existing legacy administrator session. New worker credentials
    // cannot grant access:write, even when the caller can manage devices.
    store.fleet.saveEnvironment("legacy", {
      ...worker,
      scopes: [
        ...worker.scopes,
        AuthAccessWriteScope,
        AuthFilesystemReadScope,
        AuthSourceControlWriteScope,
      ],
    });
    await expect(
      enrolment.enrolDevice({
        actor: "user:admin_sess_1",
        label: "Incompatible device",
        callerScopes: [AuthTerminalOperateScope],
      }),
    ).rejects.toThrow(/unavailable on the Master/);
    expect(issuedMasterScopes).toHaveLength(0);

    const callerAdminScopes: ReadonlyArray<AuthEnvironmentScope> = [
      AuthFilesystemReadScope,
      AuthSourceControlWriteScope,
      AuthOrchestrationReadScope,
      AuthOrchestrationOperateScope,
      AuthTerminalOperateScope,
      AuthSettingsWriteScope,
      AuthAccessWriteScope,
    ];

    const enrolled = await enrolment.enrolDevice({
      actor: "user:admin_sess_1",
      label: "iPad Pro",
      environmentIds: ["env_worker_1" as EnvironmentId],
      callerScopes: callerAdminScopes,
      // Even if caller requests access:write or settings:write, narrowDeviceScopes strips them!
      scopes: [
        AuthFilesystemReadScope,
        AuthSourceControlWriteScope,
        AuthOrchestrationReadScope,
        AuthOrchestrationOperateScope,
        AuthTerminalOperateScope,
        AuthSettingsWriteScope,
        AuthAccessWriteScope,
      ],
    });

    // Device has its OWN fresh Master session ID — NEVER the admin's session ID!
    expect(enrolled.device.masterSessionId).toBe("master_device_sess_42");
    expect(enrolled.device.masterSessionId).not.toBe("admin_sess_1");

    // Credentials include BOTH Master + Worker
    expect(enrolled.credentials).toHaveLength(2);
    expect(enrolled.credentials[0]?.environmentId).toBe("env_master");
    expect(enrolled.credentials[0]?.pairingUrl).toBe(
      "http://127.0.0.1:3773/pair?token=fresh_master_pair_tok",
    );
    expect(enrolled.credentials[1]?.environmentId).toBe("env_worker_1");

    // Neither device credential inherits the legacy worker's other grants.
    expect(issuedMasterScopes[0]).toEqual([
      AuthOrchestrationReadScope,
      AuthOrchestrationOperateScope,
    ]);
    expect(issuedWorkerScopes[0]).toEqual([
      AuthOrchestrationReadScope,
      AuthOrchestrationOperateScope,
    ]);

    // The legacy administrator credential is still needed for the iPad's direct grant.
    const exchanged: string[] = [];
    const retired: string[] = [];
    const rotation = new FleetEnrolment(store, host, {
      ...gateway,
      redeemPairingUrl: async (url) => {
        exchanged.push(url);
        return { ...(await gateway.redeemPairingUrl(url)), sessionToken: url + "-session" };
      },
      revokeRetiredCredential: async (_endpoint, token) => {
        retired.push(token);
        return true;
      },
    });
    const reauthorize = () =>
      rotation.addWorker("user:admin_sess_1", "known", undefined, worker.environmentId, undefined, {
        expectedSessionSecretRef: worker.sessionSecretRef,
        additionalScopes: [],
      });
    const conflict = { code: "conflict", reason: expect.stringContaining("device grants") };
    await expect(reauthorize()).rejects.toMatchObject(conflict);
    expect(exchanged).toEqual([]);
    // A pasted link without a known identity can be checked only after exchange.
    await expect(rotation.addWorker("user:admin_sess_1", "pasted")).rejects.toMatchObject(conflict);
    expect(exchanged).toEqual(["pasted"]);
    expect(retired).toEqual(["pasted-session"]);
    expect(store.fleet.getEnvironment(worker.environmentId)?.sessionSecretRef).toBe(
      worker.sessionSecretRef,
    );
    expect(secrets.get(worker.sessionSecretRef)).toBe("worker_tok");

    // Revoking device revokes ONLY the device's own Master session + worker session — NEVER admin_sess_1!
    const revokeRes = await enrolment.revokeDevice("user:admin_sess_1", enrolled.device.id);
    expect(revokeRes.revokedWorkerCount).toBe(1);
    expect(revokedMasterSessions).toEqual(["master_device_sess_42"]);
    expect(revokedMasterSessions).not.toContain("admin_sess_1");
    expect(revokedWorkerSessions).toEqual([
      { envId: "env_worker_1", sessionId: "worker_device_sess_77" },
    ]);

    const updated = await reauthorize();
    expect(updated.scopes).toEqual(worker.scopes);
    expect(secrets.get(updated.sessionSecretRef)).toBe("known-session");
    expect(secrets.has(worker.sessionSecretRef)).toBe(false);
    expect(retired).toEqual(["pasted-session", "worker_tok"]);

    // Direct helper check: caller with read-only scope cannot escalate worker grant to operate
    expect(
      narrowDeviceScopes(
        undefined,
        [AuthOrchestrationReadScope],
        [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      ),
    ).toEqual([AuthOrchestrationReadScope]);

    db.close();
  });

  it("keeps a working host invitation on partial failure, retries revocation and cleans up removed machines", async () => {
    const db = new OrchestrationDatabase(":memory:");
    const feed = new ChangeFeed();
    const store = new OrchestrationStore(db, feed);
    const secrets = new Map<string, string>();
    const revokedMasterCalls: Array<{
      sessionId: string;
      options?:
        | { readonly matchLabels?: ReadonlyArray<string>; readonly excludeSessionId?: string }
        | undefined;
    }> = [];
    const revokedWorkerCalls: Array<{
      envId: EnvironmentId;
      sessionId: string;
      options?: { readonly matchLabels?: ReadonlyArray<string> } | undefined;
    }> = [];
    const revokedCurrentWorkerEnvs: Array<EnvironmentId> = [];
    let failSecondWorker = true;
    let workerCallCount = 0;

    const host: EchoHost = {
      echoHome: "/tmp/echo-fleet-rollback",
      masterEnvironmentId: "env_master" as EnvironmentId,
      masterLoopbackUrl: "http://127.0.0.1:3773",
      masterVersion: "0.1.14",
      getMasterLoopbackToken: async () => "master_loopback_tok",
      getSecret: async (k) => secrets.get(k) ?? null,
      setSecret: async (k, v) => {
        secrets.set(k, v);
      },
      deleteSecret: async (k) => {
        secrets.delete(k);
      },
      registerOrchestratorMcp: async () => undefined,
      issueMasterPairingCredential: async (input) => ({
        pairingUrl: `http://127.0.0.1:3773/pair?label=${encodeURIComponent(input.label)}`,
        sessionId: `master_sess_${workerCallCount}`,
      }),
      revokeMasterSession: async (sessionId, options) => {
        revokedMasterCalls.push({ sessionId, options });
        return true;
      },
    };

    const gateway = {
      redeemPairingUrl: async (url: string) => {
        const isW2 = url.includes("worker2");
        return {
          environmentId: (isW2 ? "env_w2" : "env_w1") as EnvironmentId,
          endpointUrl: isW2 ? "http://10.0.0.2:3773" : "http://10.0.0.1:3773",
          name: isW2 ? "Worker 2" : "Worker 1",
          sessionToken: isW2 ? "tok_w2" : "tok_w1",
          scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
          t3Version: "0.1.14",
          capabilities: ["threads"],
        };
      },
      createScopedPairingCredential: async (input: {
        environmentId: EnvironmentId;
        label: string;
      }) => {
        workerCallCount += 1;
        if (failSecondWorker && input.environmentId === ("env_w2" as EnvironmentId)) {
          throw new Error("Worker 2 offline during enrolment");
        }
        return {
          pairingUrl: `http://worker/pair?env=${input.environmentId}`,
          sessionId: `ws_${input.environmentId}_${workerCallCount}`,
        };
      },
      revokeMachineSession: async (
        envId: EnvironmentId,
        sessionId: string,
        options?: { matchLabels?: ReadonlyArray<string> },
      ) => {
        revokedWorkerCalls.push({ envId, sessionId, options });
        return true;
      },
      revokeCurrentWorkerSession: async (envId: EnvironmentId) => {
        revokedCurrentWorkerEnvs.push(envId);
        return true;
      },
    } as unknown as T3Gateway;

    const enrolment = new FleetEnrolment(store, host, gateway);
    enrolment.ensureMasterEnvironment();
    await enrolment.addWorker("user:admin", "http://10.0.0.1:3773/pair?token=worker1");
    await enrolment.addWorker("user:admin", "http://10.0.0.2:3773/pair?token=worker2");

    const environmentIds = ["env_w1", "env_w2"] as EnvironmentId[];
    for (const id of environmentIds) {
      const legacy = store.fleet.getEnvironment(id)!;
      store.fleet.saveEnvironment("legacy", {
        ...legacy,
        scopes: [...legacy.scopes, AuthAccessWriteScope],
      });
    }
    const defaultInvite = await enrolment.enrolDevice({
      actor: "user:admin",
      label: "Default phone",
    });
    expect(defaultInvite.credentials).toHaveLength(1);
    expect(workerCallCount).toBe(0);
    const partial = await enrolment.enrolDevice({
      actor: "user:admin",
      label: "Partial Phone",
      environmentIds,
    });
    expect(partial.failedWorkerIds).toEqual(["env_w2"]);
    expect(partial.credentials.map((item) => item.environmentId)).toEqual(["env_master", "env_w1"]);
    expect(store.fleet.listDevices()).toHaveLength(2);
    expect(revokedMasterCalls).toHaveLength(0);
    expect(revokedWorkerCalls).toHaveLength(0);
    const disconnected = new FleetEnrolment(store, host, {
      ...gateway,
      revokeMachineSession: async () => false,
    });
    const first = await disconnected.revokeDevice("user:admin", partial.device.id);
    expect(first.device.revokedAt).not.toBeNull();
    expect(first.failedWorkerIds).toEqual(["env_w1"]);
    expect(store.fleet.listDeviceGrants(partial.device.id)[0]?.revokedAt).toBeNull();
    await enrolment.retryPendingRevocations();
    expect(store.fleet.listDeviceGrants(partial.device.id)[0]?.revokedAt).not.toBeNull();
    expect(revokedMasterCalls).toHaveLength(1);

    // 2. Successful enrolment + revokeDevice forwards matchLabels (unique device tag and display label) and excludeSessionId
    revokedMasterCalls.length = 0;
    revokedWorkerCalls.length = 0;
    failSecondWorker = false;
    const enrolled = await enrolment.enrolDevice({
      actor: "user:admin",
      label: "Travel Laptop",
      environmentIds,
      callerScopes: [
        AuthOrchestrationReadScope,
        AuthOrchestrationOperateScope,
        AuthAccessWriteScope,
      ],
    });
    expect(enrolled.credentials).toHaveLength(3);

    await enrolment.revokeDevice("user:admin", enrolled.device.id, {
      excludeSessionId: "admin_current_session",
    });
    expect(revokedMasterCalls).toHaveLength(1);
    expect(revokedMasterCalls[0]?.options?.excludeSessionId).toBe("admin_current_session");
    expect(revokedMasterCalls[0]?.options?.matchLabels).toContain(
      `Echo device: Travel Laptop [${enrolled.device.id}]`,
    );
    expect(revokedWorkerCalls).toHaveLength(2);
    expect(revokedWorkerCalls[0]?.options?.matchLabels).toContain(
      `Echo device: Travel Laptop [${enrolled.device.id}]`,
    );

    // 3. removeWorker revokes active device grants, calls revokeCurrentWorkerSession, removes secrets, grants, and project members
    const proj = store.createSpace({ actor: "user:admin", name: "Fleet Proj", color: "#3b82f6" });
    store.addSpaceProject("user:admin", proj.id, "env_w1" as EnvironmentId, "t3_p1" as any);
    const activeDev = await enrolment.enrolDevice({
      actor: "user:admin",
      label: "Active Tablet",
      environmentIds,
      callerScopes: [
        AuthOrchestrationReadScope,
        AuthOrchestrationOperateScope,
        AuthAccessWriteScope,
      ],
    });
    expect(store.fleet.listDeviceGrantsForEnvironment("env_w1" as EnvironmentId)).toHaveLength(3);

    revokedWorkerCalls.length = 0;
    expect(await disconnected.removeWorker("user:admin", "env_w1" as EnvironmentId)).toBe(false);
    expect(store.fleet.getEnvironment("env_w1" as EnvironmentId)?.status).toBe(
      "revocation_pending",
    );
    expect(revokedCurrentWorkerEnvs).toEqual([]);
    const workerId = "env_w1" as EnvironmentId;
    const secretRef = store.fleet.getEnvironment(workerId)!.sessionSecretRef;
    const credential = secrets.get(secretRef)!;
    secrets.delete(secretRef);
    await enrolment.retryPendingRevocations();
    expect(store.fleet.getEnvironment(workerId)?.status).toBe("revocation_pending");
    expect(revokedCurrentWorkerEnvs).toEqual([]);
    secrets.set(secretRef, credential);
    const interrupted = new FleetEnrolment(
      store,
      {
        ...host,
        deleteSecret: async (key) => {
          await host.deleteSecret(key);
          throw new Error("interrupted after deletion");
        },
      },
      gateway,
    );
    await interrupted.retryPendingRevocations();
    expect(store.fleet.getEnvironment(workerId)?.status).toBe("revocation_pending");
    expect(secrets.has(secretRef)).toBe(false);
    await enrolment.retryPendingRevocations();
    expect(revokedCurrentWorkerEnvs).toEqual(["env_w1"]);
    // Active grant for activeDev on env_w1 was revoked before removal
    expect(revokedWorkerCalls.some((c) => c.envId === "env_w1")).toBe(true);
    expect(store.fleet.listDeviceGrantsForEnvironment("env_w1" as EnvironmentId)).toHaveLength(0);
    expect(
      store.getSnapshot().members.filter((m) => m.project.environmentId === "env_w1"),
    ).toHaveLength(0);
    expect(store.fleet.getEnvironment("env_w1" as EnvironmentId)?.status).toBe("removed");
    expect(activeDev.device.id).toBeTruthy();

    // A queued retry for an old connection must never remove a fresh one.
    const replacement = await enrolment.addWorker(
      "user:admin",
      "http://10.0.0.1:3773/pair?token=worker1",
    );
    expect(replacement.sessionSecretRef).not.toBe(secretRef);
    await expect(enrolment.removeWorker("user:admin", workerId, secretRef)).rejects.toThrow(
      /authorized again/,
    );
    expect(store.fleet.getEnvironment(workerId)?.status).toBe("connected");
    expect(secrets.has(replacement.sessionSecretRef)).toBe(true);
    expect(revokedCurrentWorkerEnvs).toEqual(["env_w1"]);

    // Rotation requires independent confirmation, even when local storage is
    // missing or a crash occurs between secret deletion and final cleanup.
    const old = secrets.get(replacement.sessionSecretRef)!;
    secrets.delete(replacement.sessionSecretRef);
    const retired: string[] = [];
    const rotated = new FleetEnrolment(
      store,
      {
        ...host,
        deleteSecret: async (key) => {
          await host.deleteSecret(key);
          throw new Error("interrupted after deletion");
        },
      },
      {
        ...gateway,
        redeemPairingUrl: async (url) => ({
          ...(await gateway.redeemPairingUrl(url)),
          sessionToken: "new-session",
          endpointUrl: "https://new.example.test",
        }),
        revokeRetiredCredential: async (endpoint, token) => {
          expect(endpoint).toBe(replacement.endpointUrl);
          retired.push(token);
          return true;
        },
      },
    );
    const current = await rotated.addWorker("user:admin", "https://new.example.test/pair");
    const queue = "worker.cleanup." + workerId;
    expect(store.getMeta(queue)).toEqual([
      { sessionSecretRef: replacement.sessionSecretRef, endpointUrl: replacement.endpointUrl },
    ]);
    expect(retired).toEqual([]);
    secrets.set(replacement.sessionSecretRef, old);
    await rotated.retryPendingRevocations();
    expect(retired).toEqual([old]);
    expect(secrets.has(replacement.sessionSecretRef)).toBe(false);
    await enrolment.retryPendingRevocations();
    expect(store.getMeta(queue)).toEqual([]);
    expect(secrets.get(current.sessionSecretRef)).toBe("new-session");

    db.close();
  });

  it("uses masterName, masterPublicUrl, and publicBaseUrl for remote VPS Master enrolment", async () => {
    const db = new OrchestrationDatabase(":memory:");
    const feed = new ChangeFeed();
    const store = new OrchestrationStore(db, feed);

    const issuedCalls: Array<{ readonly publicBaseUrl?: string | undefined }> = [];
    const host: EchoHost = {
      echoHome: "/tmp/echo-vps-master",
      masterEnvironmentId: "env_vps_master" as EnvironmentId,
      masterLoopbackUrl: "http://127.0.0.1:3773",
      masterPublicUrl: "https://vps.example.ts.net",
      masterName: "Production VPS",
      masterVersion: "0.1.14",
      getMasterLoopbackToken: async () => "tok",
      getSecret: async () => null,
      setSecret: async () => undefined,
      deleteSecret: async () => undefined,
      registerOrchestratorMcp: async () => undefined,
      issueMasterPairingCredential: async (input) => {
        issuedCalls.push({ publicBaseUrl: input.publicBaseUrl });
        const origin = input.publicBaseUrl ?? "https://vps.example.ts.net";
        return {
          pairingUrl: `${origin}/pair?token=vps_tok_1`,
          sessionId: "sess_vps_1",
        };
      },
      revokeMasterSession: async () => true,
    };

    const gateway = {} as unknown as T3Gateway;
    const enrolment = new FleetEnrolment(store, host, gateway);
    const master = enrolment.ensureMasterEnvironment();
    expect(master.name).toBe("Production VPS");
    expect(master.endpointUrl).toBe("https://vps.example.ts.net");

    const enrolled = await enrolment.enrolDevice({
      actor: "user:admin",
      label: "Laptop",
      publicBaseUrl: "https://custom-proxy.example.com",
    });
    expect(issuedCalls).toEqual([{ publicBaseUrl: "https://custom-proxy.example.com" }]);
    expect(enrolled.credentials[0]?.pairingUrl).toBe(
      "https://custom-proxy.example.com/pair?token=vps_tok_1",
    );
    expect(enrolled.credentials[0]?.endpointUrl).toBe("https://custom-proxy.example.com");

    db.close();
  });
});
