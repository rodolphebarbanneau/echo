import assert from "node:assert/strict";
import { join } from "node:path";
import {
  OrchestrationEngine,
  type EchoHost,
} from "../../.build/t3code/packages/echo-server/src/index.ts";
import {
  MACHINE_EXECUTION_SCOPES,
  type EnvironmentId,
  type ProjectId,
  type MachineOptionalScopes,
  type ProjectAccess,
} from "../../.build/t3code/packages/echo-contracts/src/index.ts";

/** An independent workspace with disposable credentials and no AI provider. */
export function createWorkerHarness(home: string) {
  const secrets = new Map<string, string>();
  const host: EchoHost = {
    echoHome: home,
    masterEnvironmentId: "test-master" as EnvironmentId,
    masterLoopbackUrl: "http://127.0.0.1",
    getMasterLoopbackToken: async () => {
      throw new Error("No master credential in this fixture.");
    },
    registerOrchestratorMcp: async () => {
      // The harness invokes the registered tool handlers directly.
    },
    revokeMasterSession: async () => false,
    getSecret: async (key: string) => secrets.get(key) ?? null,
    setSecret: async (key: string, value: string) => {
      secrets.set(key, value);
    },
    deleteSecret: async (key: string) => {
      secrets.delete(key);
    },
  };
  const engine = new OrchestrationEngine({
    host,
    dbPath: ":memory:",
    disableBackgroundTimers: true,
  });
  return { engine, host, secrets };
}

/** Treat the smoke server as a worker. Exercise actual T3 one-time grants,
 * including reauthorization in both directions. Never log any credentials. */
export async function verifyWorkerInspection(
  home: string,
  base: string,
  cookie: string,
  project: { environmentId: string; projectId: string },
) {
  const { engine, secrets } = createWorkerHarness(join(home, "audit-host"));
  const environmentId = project.environmentId as EnvironmentId;
  const projectId = project.projectId as ProjectId;
  const pair = async (
    additionalScopes: MachineOptionalScopes,
    expectedSessionSecretRef?: string,
  ) => {
    const scopes = [...MACHINE_EXECUTION_SCOPES, ...additionalScopes];
    const response = await fetch(base + "/api/auth/pairing-token", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ label: "Inspection test", scopes }),
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(response.status, 200, "Native worker pairing request failed");
    const { credential } = await response.json();
    assert(typeof credential === "string" && credential.length > 0);
    const worker = await engine.enrolment.addWorker(
      "test",
      base + "/pair#token=" + encodeURIComponent(credential),
      undefined,
      environmentId,
      undefined,
      { additionalScopes, ...(expectedSessionSecretRef && { expectedSessionSecretRef }) },
    );
    assert.deepEqual(worker.scopes.toSorted(), scopes.toSorted());
    assert.equal(secrets.size, 1, "The previous execution credential was not retired");
    return worker.sessionSecretRef;
  };
  try {
    engine.enrolment.ensureMasterEnvironment();
    const first = await pair([]);
    const space = engine.store.createSpace({ actor: "test", name: "Inspection", color: "#222" });
    engine.store.addSpaceProject("test", space.id, environmentId, projectId);
    const target = { spaceId: space.id, environmentId, projectId };
    const binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(space.id);
    const read = () =>
      engine.mcpServer.callTool(binding, "echo_read_file", {
        environmentId,
        projectId,
        relativePath: "README.md",
      }) as Promise<{ status: string; items: { contents: string }[] }>;
    const user = {
      subject: "fixture",
      sessionId: "smoke",
      scopes: ["orchestration:read", "access:write", "filesystem:read"] as const,
    };
    const access = () =>
      engine.handleRpc(user, "echo.spaces.inspectAccess", target) as Promise<ProjectAccess>;
    assert.equal((await access()).machine.canReadFiles, false);
    assert.equal(
      (await read()).status,
      "inaccessible",
      "Unauthorized remote machines must not allow file reads",
    );
    const enabled = await pair(["filesystem:read", "source-control:write"], first);
    const checked = await access();
    assert(checked.machine.fileReaderAvailable, checked.orchestrator.reason);
    assert.equal(checked.source, "default");
    const defaultResult = await read();
    assert.equal(defaultResult.status, "available");
    assert.equal(defaultResult.items[0]?.contents, "A public description.\n");
    await engine.handleRpc(user, "echo.spaces.setFileAccess", {
      ...target,
      mutationId: "opt-out-remote",
      workspaceRoot: null,
      projectCreatedAt: null,
      expectedRevision: checked.revision,
      policy: { wholeProject: false, locations: [] },
    });
    assert.equal(
      (await read()).status,
      "inaccessible",
      "Explicit opt-out must block reads even on an authorized worker",
    );
    const optedOut = await access();
    await engine.handleRpc(user, "echo.spaces.setFileAccess", {
      ...target,
      mutationId: "grant-remote",
      workspaceRoot: optedOut.workspaceRoot,
      projectCreatedAt: optedOut.projectCreatedAt,
      expectedRevision: optedOut.revision,
      policy: { wholeProject: false, locations: [{ kind: "file", path: "README.md" }] },
    });
    const result = await read();
    assert.equal(result.status, "available");
    assert.equal(result.items[0]?.contents, "A public description.\n");
    await pair([], enabled);
    assert.equal((await read()).status, "inaccessible");
    assert.equal(await engine.enrolment.removeWorker("test", environmentId), true);
    assert.equal(secrets.size, 0);
  } finally {
    engine.stop();
  }
}
