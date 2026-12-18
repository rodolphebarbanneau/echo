import { dropReply, RpcFailure, startMockT3Server } from "./loopbackT3.fixture.ts";
import { nowIso } from "../time.ts";
import { describe, expect, it } from "vite-plus/test";
import {
  AuthAccessTokenType,
  AuthEnvironmentBootstrapTokenType,
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSourceControlWriteScope,
  AuthTokenExchangeGrantType,
  CHECKPOINT_DIFF_TRUNCATED_MARKER,
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
  ORCHESTRATION_V2_WS_METHODS,
  ProviderInstanceId,
  WS_METHODS,
} from "@t3tools/contracts";
import type { EnvironmentId, ProjectId, RunId, ThreadId } from "@echo/contracts";
import { WORKER_REPORT_JSON_SCHEMA } from "@echo/contracts";
import {
  isSupervisedBrowserThread,
  supervisedBrowserThreadId,
} from "../engine/assistanceThread.ts";
import { prepareWorkerEffect } from "../engine/workerDispatch.ts";
import { WORKER_REPORT_INSTRUCTION } from "../engine/WorkerReport.ts";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import type { EchoHost } from "../host/EchoHost.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import {
  extractPendingRequestDetail,
  resolveRequestResponse,
  T3GatewayLive,
} from "./T3GatewayLive.ts";
import { isWakeNotDelivered, WakeNotDeliveredError } from "./T3Gateway.ts";

it("routes unsupported forms to T3 and never mirrors private questions or initial answers", () => {
  const summary = { id: "request", kind: "user_input" };
  const item = {
    type: "user_input_request",
    requestId: summary.id,
    questions: [
      {
        id: "target",
        header: "Target",
        question: "Select regions",
        initialAnswer: "Sensitive",
        options: [{ label: "West", description: "Western region" }],
      },
    ],
  };
  const request = extractPendingRequestDetail(
    "Worker",
    true,
    { ...summary, userOnly: true },
    { turnItems: [item] },
  );
  expect(request).toMatchObject({ userOnly: true, source: "t3_workflow", detail: "" });
  expect(request.steps).toBeUndefined();
  const duplicate = extractPendingRequestDetail("Worker", false, summary, {
    turnItems: [{ ...item, questions: [...item.questions, ...item.questions] }],
  });
  expect(duplicate).toMatchObject({ userOnly: true, nativeOnly: true });
  for (const extra of [{ multiSelect: true }, { required: false }, { minSelections: 2 }]) {
    const form = extractPendingRequestDetail("Worker", true, summary, {
      turnItems: [{ ...item, questions: [{ ...item.questions[0], ...extra }] }],
    });
    expect(form).toMatchObject({ userOnly: true, nativeOnly: true, source: "t3_workflow" });
    expect(form.steps).toBeUndefined();
  }
});

it("preserves explicit provider values without another read and never fans out plain text", async () => {
  const effect = {
    kind: "answer_request",
    environmentId: "env_master" as EnvironmentId,
    threadId: "worker" as ThreadId,
    requestId: "input",
    source: "t3_request",
  } as const;
  const answers = { ["__proto__"]: "  as-is  ", name: "West" };
  const response = await resolveRequestResponse({ ...effect, answers }, async () => {
    throw new Error("No projection lookup is needed for explicit answers");
  });
  expect(response).toEqual({ answers });
  const question = { header: "Region", question: "Which region?", options: [] };
  await expect(
    resolveRequestResponse({ ...effect, text: "West" }, async () => ({
      turnItems: [
        {
          type: "user_input_request",
          requestId: effect.requestId,
          questions: [
            { ...question, id: "one" },
            { ...question, id: "two" },
          ],
        },
      ],
    })),
  ).rejects.toThrow(/worker thread/);
});

it("rechecks the local Project and Space after host lookups for threadless commands", async () => {
  const db = new OrchestrationDatabase(":memory:");
  try {
    const store = new OrchestrationStore(db, new ChangeFeed());
    const space = store.createSpace({ actor: "test", name: "Local", color: "#0ea5e9" });
    const environmentId = "env_master" as EnvironmentId;
    const projectId = "project" as ProjectId;
    const dispatched: string[] = [];
    const host: EchoHost = {
      echoHome: "/tmp/echo-gw-local",
      masterEnvironmentId: environmentId,
      masterLoopbackUrl: "http://127.0.0.1:0",
      getMasterLoopbackToken: async () => "master_tok",
      getSecret: async () => null,
      setSecret: async () => undefined,
      deleteSecret: async () => undefined,
      registerOrchestratorMcp: async () => undefined,
      revokeMasterSession: async () => true,
      executeMasterEffect: async (_effect, commandId, _model, ensureRunning) => {
        // Yield like the host's provider or repository lookup before committing.
        await Promise.resolve();
        ensureRunning?.();
        dispatched.push(commandId);
        return {};
      },
    };
    store.fleet.saveEnvironment("test", {
      environmentId,
      name: "Master",
      role: "master",
      endpointUrl: host.masterLoopbackUrl,
      sessionSecretRef: "master:loopback",
      scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      status: "connected",
      t3Version: null,
      capabilities: [],
      versionWarning: null,
      lastSeenAt: nowIso(),
    });
    const gateway = new T3GatewayLive(host, store);
    const launch = {
      kind: "launch_thread",
      environmentId,
      projectId,
      purpose: "work",
      prompt: "Check the build",
      runtimeMode: "approval-required",
    } as const;
    store.addSpaceProject("test", space.id, environmentId, projectId);
    const launching = gateway.executeEffect(launch, "launch", null, space.id);
    store.removeSpaceProject("test", space.id, environmentId, projectId);
    await expect(launching).rejects.toThrow(/assignment changed/);

    const helper = {
      ...launch,
      purpose: "helper",
      supervisedAssistance: true,
      projectId: ("echo_helper_" + space.id) as ProjectId,
    } as const;
    await gateway.executeEffect(helper, "isolated-helper", null, space.id);
    const helping = gateway.executeEffect(helper, "stale-helper", null, space.id);
    store.addSpaceProject("test", space.id, environmentId, projectId);
    await expect(helping).rejects.toThrow(/current Project/);

    const merge = {
      kind: "merge_pr",
      environmentId,
      projectId,
      pullRequestNumber: 12,
      targetBranch: "main",
      expectedHeadSha: "abc123",
      method: "merge",
    } as const;
    await gateway.executeEffect(merge, "linked-merge", null, space.id);
    const merging = gateway.executeEffect(merge, "stale-merge", null, space.id);
    store.updateSpace("test", space.id, { status: "archived" });
    await expect(merging).rejects.toThrow(/assignment changed/);
    expect(dispatched).toEqual(["isolated-helper", "linked-merge"]);
  } finally {
    db.close();
  }
});

describe("T3GatewayLive against real T3 Code HTTP endpoints", () => {
  it("calls exact T3 endpoints for pairing exchange, pairing token, revoke, shell snapshot, and bounded thread digest", async () => {
    let clientRevokeReturns = true;
    let requested = "orchestration:read orchestration:operate";
    let issued: string | undefined;

    const { baseUrl, requests } = await startMockT3Server((req, res) => {
      res.setHeader("content-type", "application/json");

      if (req.method === "POST" && req.url === "/oauth/token") {
        const params = new URLSearchParams(req.body);
        expect(req.headers["content-type"]).toContain("application/x-www-form-urlencoded");
        expect(params.get("grant_type")).toBe(AuthTokenExchangeGrantType);
        expect(params.get("subject_token")).toBe("bootstrap_secret_123");
        expect(params.get("subject_token_type")).toBe(AuthEnvironmentBootstrapTokenType);
        expect(params.get("requested_token_type")).toBe(AuthAccessTokenType);
        expect(params.get("client_device_type")).toBe("bot");
        expect(params.get("scope")).toBe(requested);
        res.end(
          JSON.stringify({
            access_token: "live_worker_access_token",
            issued_token_type: AuthAccessTokenType,
            token_type: "Bearer",
            expires_in: 3600,
            scope: issued ?? requested,
          }),
        );
        return;
      }

      if (req.method === "GET" && req.url === "/.well-known/t3/environment") {
        res.end(
          JSON.stringify({
            environmentId: "env_real_worker",
            label: "Mac Studio",
            platform: "darwin",
            serverVersion: "0.1.14",
            orchestrationProtocolVersion: 2,
            capabilities: { threads: true, workflows: true, experimentalDisabled: false },
          }),
        );
        return;
      }

      if (req.method === "POST" && req.url === "/api/auth/pairing-token") {
        expect(req.headers.authorization).toBe("Bearer live_worker_access_token");
        const parsed = JSON.parse(req.body);
        expect(parsed.label).toBe("Echo device: iPhone");
        expect(parsed.scopes).toEqual([AuthOrchestrationReadScope]);
        res.end(
          JSON.stringify({
            id: "pair_link_99",
            credential: "one_time_cred_xyz",
            label: parsed.label,
            expiresAt: "2026-12-09T00:00:00.000Z",
          }),
        );
        return;
      }

      if (req.method === "POST" && req.url === "/api/auth/clients/revoke") {
        const parsed = JSON.parse(req.body);
        expect(parsed.sessionId).toBe("sess_worker_55");
        res.end(JSON.stringify({ revoked: clientRevokeReturns }));
        return;
      }

      if (req.method === "POST" && req.url === "/api/auth/pairing-links/revoke") {
        const parsed = JSON.parse(req.body);
        expect(parsed.id).toBe("sess_worker_55");
        res.end(JSON.stringify({ revoked: true }));
        return;
      }

      if (req.method === "GET" && req.url === "/api/orchestration/shell") {
        expect(req.headers[ORCHESTRATION_PROTOCOL_HEADER]).toBe(
          ORCHESTRATION_PROTOCOL_VERSION_TEXT,
        );
        res.end(
          JSON.stringify({
            schemaVersion: 2,
            snapshotSequence: 17,
            threads: [
              {
                id: "thr_running",
                projectId: "proj_a",
                title: "Build API",
                status: "running",
                latestRunId: "run_10",
                branch: "feat/api",
                updatedAt: "2026-12-08T01:00:00.000Z",
                deletedAt: null,
                pendingRuntimeRequest: null,
                latestVisibleMessage: { text: "Working on routes..." },
              },
              {
                id: "thr_waiting",
                projectId: "proj_a",
                title: "Run Migration",
                status: "waiting",
                latestRunId: "run_11",
                branch: "feat/mig",
                updatedAt: "2026-12-08T01:01:00.000Z",
                deletedAt: null,
                pendingRuntimeRequest: {
                  id: "req_cmd_1",
                  kind: "command",
                  createdAt: "2026-12-08T01:01:00.000Z",
                },
                latestVisibleMessage: { text: "Need permission to run migration." },
              },
            ],
          }),
        );
        return;
      }

      if (req.method === "GET" && req.url === "/api/orchestration/threads/thr_waiting/bounded") {
        expect(req.headers[ORCHESTRATION_PROTOCOL_HEADER]).toBe(
          ORCHESTRATION_PROTOCOL_VERSION_TEXT,
        );
        res.end(
          JSON.stringify({
            snapshotSequence: 17,
            projection: {
              thread: {
                id: "thr_waiting",
                projectId: "proj_a",
                title: "Run Migration",
                pullRequests: [
                  {
                    number: 42,
                    url: "https://github.com/org/repo/pull/42",
                    snapshot: { title: "Add migration", state: "open" },
                  },
                ],
              },
              runs: [
                { id: "run_10", ordinal: 1, status: "completed" },
                { id: "run_11", ordinal: 2, status: "waiting" },
              ],
              runtimeRequests: [{ id: "req_cmd_1", kind: "command", status: "pending" }],
              turnItems: [
                { id: "ti_0", runId: "run_10", type: "assistant_message", text: "Staged schema." },
                {
                  id: "ti_1",
                  runId: "run_11",
                  type: "assistant_message",
                  text: "Ready to execute database migration script.",
                },
                {
                  id: "ti_2",
                  runId: "run_11",
                  type: "approval_request",
                  requestId: "req_cmd_1",
                  requestKind: "command",
                  title: "Run database migration",
                  prompt: "npx prisma migrate deploy",
                  reason: "Applies pending SQL migrations",
                  options: [
                    { decision: "accept", label: "Allow once" },
                    { decision: "decline", label: "Deny" },
                  ],
                },
              ],
              checkpoints: [
                {
                  runId: "run_11",
                  files: [{ path: "prisma/schema.prisma", additions: 12, deletions: 2 }],
                },
              ],
            },
          }),
        );
        return;
      }

      res.statusCode = 404;
      res.end(JSON.stringify({ error: `Unexpected route ${req.method} ${req.url}` }));
    });

    const db = new OrchestrationDatabase(":memory:");
    const feed = new ChangeFeed();
    const store = new OrchestrationStore(db, feed);
    const secrets = new Map<string, string>();
    const masterWakeCalls: Array<unknown> = [];

    const host: EchoHost = {
      echoHome: "/tmp/echo-gw-test",
      masterEnvironmentId: "env_master" as EnvironmentId,
      masterLoopbackUrl: "http://127.0.0.1:3773",
      getMasterLoopbackToken: async () => "master_tok",
      getSecret: async (k) => secrets.get(k) ?? null,
      setSecret: async (k, v) => {
        secrets.set(k, v);
      },
      deleteSecret: async (k) => {
        secrets.delete(k);
      },
      registerOrchestratorMcp: async () => undefined,
      revokeMasterSession: async () => true,
      sendMasterOrchestratorMessage: async (input) => {
        masterWakeCalls.push(input);
        return { threadId: "thr_master_orch" as ThreadId, runId: "run_master_1" as RunId };
      },
    };

    const gateway = new T3GatewayLive(host, store);

    // Verify the stable identity before presenting a single-use token.
    await expect(
      gateway.redeemPairingUrl(`${baseUrl}/pair#token=wrong`, "different" as EnvironmentId),
    ).rejects.toThrow(/identity mismatch/);
    expect(requests.map((request) => request.url)).not.toContain("/oauth/token");
    const redeemed = await gateway.redeemPairingUrl(`${baseUrl}/pair?token=bootstrap_secret_123`);
    expect(redeemed.environmentId).toBe("env_real_worker");
    expect(redeemed.name).toBe("Mac Studio");
    expect(redeemed.t3Version).toBe("0.1.14");
    expect(redeemed.sessionToken).toBe("live_worker_access_token");
    expect(redeemed.scopes).toEqual([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]);
    expect(redeemed.capabilities).toEqual(["threads", "workflows"]);

    const optional = [AuthFilesystemReadScope, AuthSourceControlWriteScope];
    requested += " filesystem:read source-control:write";
    const pair = () =>
      gateway.redeemPairingUrl(
        `${baseUrl}/pair?token=bootstrap_secret_123`,
        redeemed.environmentId,
        optional,
      );
    await expect(pair()).resolves.toMatchObject({ scopes: [...redeemed.scopes, ...optional] });
    for (issued of [requested + " access:write", "orchestration:read orchestration:operate"])
      await expect(pair()).rejects.toThrow(/grant exactly/);

    // Register worker in store + secret store for subsequent calls
    await host.setSecret("worker_sec", redeemed.sessionToken);
    store.fleet.saveEnvironment("test", {
      environmentId: redeemed.environmentId,
      name: redeemed.name,
      role: "worker",
      endpointUrl: redeemed.endpointUrl,
      sessionSecretRef: "worker_sec",
      scopes: [...redeemed.scopes],
      status: "connected",
      t3Version: redeemed.t3Version,
      capabilities: [...redeemed.capabilities],
      versionWarning: null,
      lastSeenAt: nowIso(),
    });

    // 2. createScopedPairingCredential -> POST /api/auth/pairing-token
    const cred = await gateway.createScopedPairingCredential({
      environmentId: redeemed.environmentId,
      scopes: [AuthOrchestrationReadScope],
      label: "Echo device: iPhone",
    });
    expect(cred.sessionId).toBe("pair_link_99");
    expect(cred.pairingUrl).toBe(`${baseUrl}/pair#token=one_time_cred_xyz`);

    // 3. revokeMachineSession -> POST /api/auth/clients/revoke (and fallback to pairing-links/revoke)
    expect(await gateway.revokeMachineSession(redeemed.environmentId, "sess_worker_55")).toBe(true);
    clientRevokeReturns = false;
    expect(await gateway.revokeMachineSession(redeemed.environmentId, "sess_worker_55")).toBe(true);

    // 4. pollShellDelta -> GET /api/orchestration/shell + /bounded enrichment for pendingRuntimeRequest
    const shell = await gateway.pollShellDelta(redeemed.environmentId, 0);
    expect(shell.cursor).toBe(17);
    expect(shell.threads).toHaveLength(2);
    expect(shell.threads[0]?.status).toBe("working"); // mapped from T3 "running"
    expect(shell.threads[1]?.status).toBe("waiting");
    expect(shell.threads[1]?.pendingRequests).toHaveLength(1);
    const pending = shell.threads[1]!.pendingRequests[0]!;
    expect(pending.requestId).toBe("req_cmd_1");
    expect(pending.kind).toBe("approval");
    expect(pending.title).toBe("Run database migration");
    expect(pending.command).toBe("npx prisma migrate deploy");
    expect(pending.options).toHaveLength(2);

    // 5. readThreadDigest -> GET /api/orchestration/threads/:id/bounded
    const digest = await gateway.readThreadDigest(
      redeemed.environmentId,
      "thr_waiting" as ThreadId,
      4_000,
    );
    expect(digest.latestReply).toBe("Ready to execute database migration script.");
    expect(digest.changedFiles).toEqual([
      { path: "prisma/schema.prisma", additions: 12, deletions: 2 },
    ]);
    expect(digest.pullRequests[0]?.number).toBe(42);
    const previous = await gateway.readThreadDigest(
      redeemed.environmentId,
      "thr_waiting" as ThreadId,
      6,
      "run_10" as RunId,
      7,
    );
    expect(previous).toMatchObject({
      runId: "run_10",
      latestReply: "schema",
      nextOffset: 13,
      pendingRequests: [],
      changedFiles: [],
    });
    expect(
      await gateway.readWorkerRuns(redeemed.environmentId, {
        threadId: "thr_waiting" as ThreadId,
        through: "run_11" as RunId,
        after: null,
      }),
    ).toMatchObject([{ runId: "run_10", latestReply: "Staged schema." }]);

    // 7. sendMasterOrchestratorWake delegates directly to host.sendMasterOrchestratorMessage (NO 404!)
    const wake = await gateway.sendMasterOrchestratorWake({
      orchestratorThreadId: null,
      workspacePath: "/tmp/orch",
      title: "Echo Orchestrator",
      provider: "claudeAgent",
      model: "claude-sonnet-4-6",
      prompt: "Summarize fleet status",
    });
    expect(wake.threadId).toBe("thr_master_orch");
    expect(wake.runId).toBe("run_master_1");
    expect(masterWakeCalls).toHaveLength(1);

    // Verify ZERO hallucinated endpoints were ever called
    const urls = requests.map((r) => r.url);
    expect(urls).not.toContain("/api/auth/token");
    expect(urls).not.toContain("/api/auth/pairing-links");
    expect(urls).not.toContain("/api/orchestration/shell-snapshot");
    expect(urls).not.toContain("/api/orchestration/orchestrator-wake");

    db.close();
  });

  it("mints WS ticket via POST /api/auth/websocket-ticket and executes remote WS RPCs for executeEffect, readThreadDiff, readPullRequest, and checkFileExists", async () => {
    const wsCalls: Array<{ tag: string; payload: Record<string, unknown>; reqUrl: string }> = [];

    const { baseUrl } = await startMockT3Server(
      (req, res) => {
        res.setHeader("content-type", "application/json");
        if (req.method === "POST" && req.url === "/api/auth/websocket-ticket") {
          expect(req.headers.authorization).toBe("Bearer worker_ws_tok");
          res.end(
            JSON.stringify({ ticket: "ws_ticket_abc", expiresAt: "2026-12-09T00:00:00.000Z" }),
          );
          return;
        }
        if (req.method === "GET" && req.url === "/api/projects") {
          res.end(
            JSON.stringify({
              projects: [
                {
                  id: "proj_remote_1",
                  title: "Remote Repo",
                  workspaceRoot: "/srv/repo",
                  repositoryIdentity: { owner: "acme", name: "app", displayName: "acme/app" },
                },
              ],
            }),
          );
          return;
        }
        if (req.method === "GET" && req.url === "/api/orchestration/threads/thr_r1/bounded") {
          res.end(
            JSON.stringify({
              snapshotSequence: 5,
              projection: {
                thread: { id: "thr_r1", projectId: "proj_remote_1", branch: "feat/ws" },
                runs: [{ id: "run_1", ordinal: 1, status: "completed" }],
                turnItems: [],
              },
            }),
          );
          return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: `Unexpected ${req.method} ${req.url}` }));
      },
      (tag, payload, reqUrl) => {
        wsCalls.push({ tag, payload, reqUrl });
        if (tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand) {
          return { sequence: 6 };
        }
        if (tag === ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff) {
          return {
            threadId: "thr_r1",
            fromTurnCount: 0,
            toTurnCount: 1,
            diff: "diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1,2 @@\n+export const ok = true;\n",
          };
        }
        if (tag === WS_METHODS.pullRequestsDetail) {
          return {
            number: 12,
            repository: "acme/app",
            title: "Enable WS RPC",
            state: "open",
            headSha: "abcdef1",
            baseBranch: "main",
            url: "https://github.com/acme/app/pull/12",
            checks: [{ name: "ci", status: "success", description: "all green", url: null }],
          };
        }
        if (tag === WS_METHODS.projectsReadFile) {
          return {
            relativePath: payload.relativePath,
            contents: "hi",
            byteLength: 2,
            truncated: false,
            exists: true,
          };
        }
        return {};
      },
    );

    const db = new OrchestrationDatabase(":memory:");
    const feed = new ChangeFeed();
    const store = new OrchestrationStore(db, feed);
    const secrets = new Map<string, string>([["worker_ws_sec", "worker_ws_tok"]]);

    const host: EchoHost = {
      echoHome: "/tmp/echo-gw-ws-test",
      masterEnvironmentId: "env_master" as EnvironmentId,
      masterLoopbackUrl: "http://127.0.0.1:3773",
      getMasterLoopbackToken: async () => "master_tok",
      getSecret: async (k) => secrets.get(k) ?? null,
      setSecret: async (k, v) => {
        secrets.set(k, v);
      },
      deleteSecret: async (k) => {
        secrets.delete(k);
      },
      registerOrchestratorMcp: async () => undefined,
      revokeMasterSession: async () => true,
    };

    const workerEnvId = "env_remote_ws" as EnvironmentId;
    store.fleet.saveEnvironment("test", {
      environmentId: workerEnvId,
      name: "Remote WS Worker",
      role: "worker",
      endpointUrl: baseUrl,
      sessionSecretRef: "worker_ws_sec",
      scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      status: "connected",
      t3Version: "0.1.14",
      capabilities: ["threads"],
      versionWarning: null,
      lastSeenAt: nowIso(),
    });

    const gateway = new T3GatewayLive(host, store);

    // 1. executeEffect (answer_request) -> maps approve -> accept over WS RPC orchestration.dispatchCommand
    await gateway.executeEffect(
      {
        kind: "answer_request",
        environmentId: workerEnvId,
        threadId: "thr_r1" as ThreadId,
        requestId: "req_1",
        source: "t3_request",
        decision: "approve",
      },
      "cmd_1",
    );
    expect(wsCalls[0]?.reqUrl).toContain("wsTicket=ws_ticket_abc");
    expect(wsCalls[0]?.reqUrl).toContain("orchestrationProtocol=2");
    expect(wsCalls[0]?.tag).toBe(ORCHESTRATION_V2_WS_METHODS.dispatchCommand);
    expect(wsCalls[0]?.payload.type).toBe("runtime-request.respond");
    expect(wsCalls[0]?.payload.decision).toBe("accept");

    // 2. readThreadDiff -> WS RPC orchestration.getFullThreadDiff with unified diff parsing
    const diff = await gateway.readThreadDiff(workerEnvId, "thr_r1" as ThreadId, "run_1" as RunId);
    expect(diff.fromBranch).toBe("feat/ws");
    expect(diff.additions).toBe(1);
    expect(diff.truncated).toBe(false);
    expect(diff.files).toEqual([{ path: "src/app.ts", additions: 1, deletions: 0 }]);

    // 3. readPullRequest -> GET /api/projects + WS RPC pullRequests.detail
    const pr = await gateway.readPullRequest(workerEnvId, "proj_remote_1" as ProjectId, 12);
    expect(pr?.number).toBe(12);
    expect(pr?.allChecksGreen).toBe(true);

    // 4. checkFileExists -> GET /api/projects + WS RPC projects.readFile
    const verify = () =>
      gateway.checkFileExists(workerEnvId, "proj_remote_1" as ProjectId, "README.md");
    const original = store.fleet.getEnvironment(workerEnvId)!;
    const calls = wsCalls.length;
    await expect(verify()).rejects.toThrow(/filesystem:read.*Edit permissions/);
    expect(wsCalls).toHaveLength(calls);
    store.fleet.saveEnvironment("test", {
      ...original,
      scopes: [...original.scopes, AuthFilesystemReadScope],
    });
    expect(await verify()).toBe(true);

    const shell = {
      environmentId: workerEnvId,
      threadId: "thr_r1" as ThreadId,
      projectId: "proj_remote_1" as ProjectId,
      latestRunId: "run_1" as RunId,
      title: "Test",
      status: "working",
      branch: null,
      updatedAt: nowIso(),
      pendingRequests: [],
    } as const;
    const beforeGuidance = wsCalls.length;
    await expect(
      gateway.controlRemoteWorker(shell, "guidance", "slash", "/compact"),
    ).rejects.toThrow(/native thread/);
    await expect(
      gateway.controlRemoteWorker(
        { ...shell, activeRunId: "other" as RunId },
        "guidance",
        "stale",
        "Wait",
      ),
    ).rejects.toThrow(/active worker run changed/);
    expect(wsCalls).toHaveLength(beforeGuidance);
    await gateway.controlRemoteWorker(shell, "guidance", "cmd_echo_worker_2", "Take a look");
    await gateway.controlRemoteWorker(shell, "stop", "cmd_3");
    await gateway.controlRemoteWorker({ ...shell, status: "completed" }, "archive", "cmd_4");
    expect(wsCalls.slice(-3).map((call) => call.payload)).toMatchObject([
      {
        type: "message.dispatch",
        threadId: "thr_r1",
        text: "Take a look",
        dispatchMode: { type: "steer_active", targetRunId: "run_1" },
      },
      { type: "run.interrupt", threadId: "thr_r1", runId: "run_1" },
      { type: "thread.archive", threadId: "thr_r1" },
    ]);

    expect(wsCalls.at(-3)?.payload).not.toHaveProperty("outputSchema");
    expect(wsCalls.at(-3)?.payload).not.toHaveProperty("deliveryIntent");
    await gateway.setWorkerRuntimeMode(shell, "auto", "cmd_permissions");
    expect(wsCalls.at(-1)?.payload).toEqual({
      type: "thread.runtime-mode.set",
      threadId: "thr_r1",
      commandId: "cmd_permissions",
      runtimeMode: "auto",
    });
    store.setAutomationPause("user", "hold");
    const respond = (decision: "approve" | "reject" | "cancel", pauseId?: string) =>
      gateway.executeEffect(
        {
          kind: "answer_request",
          environmentId: workerEnvId,
          threadId: shell.threadId,
          requestId: "req_" + decision,
          source: "t3_request",
          decision,
        },
        "cmd_" + decision,
        null,
        null,
        pauseId,
      );
    const beforeDenials = wsCalls.length;
    await expect(respond("approve", "hold")).rejects.toThrow(/paused/u);
    await expect(respond("reject")).rejects.toThrow(/paused/u);
    await expect(respond("cancel", "previous")).rejects.toThrow(/paused/u);
    await respond("reject", "hold");
    await respond("cancel", "hold");
    expect(wsCalls.slice(beforeDenials).map((call) => call.payload)).toMatchObject([
      { type: "runtime-request.respond", decision: "decline" },
      { type: "runtime-request.respond", decision: "cancel" },
    ]);
    db.close();
  });

  it("maps multi-question answers, forwards launch_thread runtime/model/worktree, uses worktreePath on publish/PR, guards 0-run diff, and parses ++/-- diffs", async () => {
    const wsCalls: Array<{ tag: string; payload: Record<string, unknown> }> = [];
    let supportsLaunchSchema = false;
    let supportsSupervision = false;

    const { baseUrl } = await startMockT3Server(
      (req, res) => {
        res.setHeader("content-type", "application/json");
        if (req.method === "POST" && req.url === "/api/auth/websocket-ticket") {
          res.end(JSON.stringify({ ticket: "ws_t2", expiresAt: "2026-12-09T00:00:00.000Z" }));
          return;
        }
        if (req.method === "GET" && req.url === "/api/projects") {
          res.end(
            JSON.stringify({
              projects: [
                {
                  id: "proj_r2",
                  title: "Remote Repo 2",
                  workspaceRoot: "/srv/root-repo",
                  repositoryIdentity: { owner: "acme", name: "app", displayName: "acme/app" },
                },
              ],
            }),
          );
          return;
        }
        if (req.method === "GET" && req.url === "/api/orchestration/threads/thr_wt/bounded") {
          res.end(
            JSON.stringify({
              snapshotSequence: 9,
              projection: {
                thread: {
                  id: "thr_wt",
                  projectId: "proj_r2",
                  branch: "feat/wt",
                  worktreePath: "/srv/worktrees/feat-wt",
                },
                runs: [{ id: "run_1", ordinal: 1, status: "waiting" }],
                turnItems: [
                  {
                    type: "user_input_request",
                    requestId: "req_multi",
                    questions: [{ id: "q_db" }, { id: "q_cache" }],
                  },
                ],
              },
            }),
          );
          return;
        }
        if (
          req.method === "GET" &&
          (req.url === "/api/orchestration/threads/thr_zero/bounded" ||
            req.url === "/api/orchestration/threads/thr_stock/bounded")
        ) {
          const threadId = req.url.includes("thr_stock") ? "thr_stock" : "thr_zero";
          res.end(
            JSON.stringify({
              snapshotSequence: 1,
              projection: {
                thread: { id: threadId, projectId: "proj_r2", branch: "feat/empty" },
                runs:
                  threadId === "thr_stock" &&
                  wsCalls.some(({ payload }) => payload.commandId === "stock-pinned")
                    ? [
                        { id: "stock-run", userMessageId: "msg_stock-pinned", status: "completed" },
                        { id: "unrelated", userMessageId: "someone-else", status: "completed" },
                      ]
                    : [],
                turnItems: [],
              },
            }),
          );
          return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: `Unexpected ${req.method} ${req.url}` }));
      },
      (tag, payload) => {
        wsCalls.push({ tag, payload });
        if (tag === WS_METHODS.gitRunStackedAction && payload.actionId === "cmd_rejected") {
          return new RpcFailure({
            _tag: "GitCommandError",
            reason: "push_rejected_by_remote",
            detail: "Rejected by https://user:private@example.test/team/repo",
            command: "private command",
          });
        }
        if (tag === WS_METHODS.serverGetConfig) {
          return {
            ...(supportsLaunchSchema ? { echoWorkerReportV1: true } : {}),
            ...(supportsSupervision ? { echoSupervisedBrowserV1: true } : {}),
            settings: {
              projectSettingsFolded: true,
              projectSettingsOverrides: {
                proj_r2: { defaultModelSelection: { instanceId: "codex", model: "gpt-5.4-mini" } },
              },
            },
            providers: [
              {
                instanceId: "codex",
                driver: "codex",
                enabled: true,
                installed: true,
                version: null,
                status: "ready",
                auth: { status: "authenticated" },
                checkedAt: nowIso(),
                models: ["gpt-5.4", "gpt-5.4-mini"].map((slug) => ({
                  slug,
                  name: slug,
                  isCustom: false,
                  capabilities: null,
                })),
              },
            ],
          };
        }
        if (tag === ORCHESTRATION_V2_WS_METHODS.launchThread) {
          const threadId =
            payload.commandId === "wrong-receipt"
              ? "thr_other"
              : (payload.threadId ?? "thr_launched_remote");
          return {
            threadId,
            projection: {
              thread: { id: threadId, projectId: "proj_r2" },
              runs: [
                { id: "accepted-run", userMessageId: "msg_" + String(payload.commandId) },
                { id: "other-run", userMessageId: "other" },
              ],
            },
          };
        }
        if (payload.type === "message.dispatch")
          return { sequence: 10, ...(supportsLaunchSchema ? { runId: "run-next" } : {}) };
        if (tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand) return { sequence: 11 };
        if (tag === ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff) {
          return {
            threadId: "thr_wt",
            fromTurnCount: 0,
            toTurnCount: 1,
            diff:
              [
                'diff --git "a/space dir/inc.ts" "b/space dir/inc.ts"',
                '--- "a/space dir/inc.ts"',
                '+++ "b/space dir/inc.ts"',
                "@@ -1,2 +1,2 @@",
                "---x;",
                "+++x;",
              ].join("\n") + CHECKPOINT_DIFF_TRUNCATED_MARKER,
          };
        }
        return { ok: true };
      },
    );

    const db = new OrchestrationDatabase(":memory:");
    const feed = new ChangeFeed();
    const store = new OrchestrationStore(db, feed);
    const secrets = new Map<string, string>([["w2_sec", "w2_tok"]]);
    const planningModel = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
      options: [{ id: "reasoningEffort", value: "high" }],
    };
    const host: EchoHost = {
      echoHome: "/tmp/echo-gw-w2",
      resolveOrchestratorProfile: async ({ provider, model, effort }) => ({
        instanceId: ProviderInstanceId.make(provider),
        model,
        options: [{ id: "reasoningEffort", value: effort! }],
      }),
      masterEnvironmentId: "env_master" as EnvironmentId,
      masterLoopbackUrl: "http://127.0.0.1:3773",
      getMasterLoopbackToken: async () => "m_tok",
      getSecret: async (k) => secrets.get(k) ?? null,
      setSecret: async (k, v) => {
        secrets.set(k, v);
      },
      deleteSecret: async (k) => {
        secrets.delete(k);
      },
      registerOrchestratorMcp: async () => undefined,
      revokeMasterSession: async () => true,
    };
    const workerEnvId = "env_w2" as EnvironmentId;
    store.fleet.saveEnvironment("test", {
      environmentId: workerEnvId,
      name: "W2",
      role: "worker",
      endpointUrl: baseUrl,
      sessionSecretRef: "w2_sec",
      scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      status: "connected",
      t3Version: "0.1.14",
      capabilities: ["threads"],
      versionWarning: null,
      lastSeenAt: nowIso(),
    });

    const gateway = new T3GatewayLive(host, store);

    // 1. Multi-question answer_request maps per question id
    await gateway.executeEffect(
      {
        kind: "answer_request",
        environmentId: workerEnvId,
        threadId: "thr_wt" as ThreadId,
        requestId: "req_multi",
        source: "t3_request",
        answers: { q_db: "postgres", q_cache: "redis" },
      },
      "cmd_multi",
    );
    expect(wsCalls[0]?.payload.answers).toEqual({ q_db: "postgres", q_cache: "redis" });

    // 2. The launch keeps the authorized native group alongside provider and workspace choices.
    const launch = prepareWorkerEffect({
      kind: "launch_thread",
      environmentId: workerEnvId,
      projectId: "proj_r2" as ProjectId,
      prompt: "Build feature",
      group: { id: "feature", name: "Feature" },
      purpose: "work",
      runtimeMode: "approval-required",
      provider: "codex",
      model: "gpt-5.4",
      useWorktree: true,
      baseBranch: "main",
    });
    expect(prepareWorkerEffect(launch)).toEqual(launch);
    await gateway.executeEffect(launch, "cmd_launch");
    const launchCall = wsCalls.find((c) => c.tag === ORCHESTRATION_V2_WS_METHODS.launchThread);
    expect(launchCall?.payload.runtimeMode).toBe("approval-required");
    expect(launchCall?.payload).not.toHaveProperty("threadId");
    expect(launchCall?.payload.group).toEqual({ id: "feature", name: "Feature" });
    expect(launchCall?.payload.modelSelection).toEqual({ instanceId: "codex", model: "gpt-5.4" });
    expect(launchCall?.payload.workspaceStrategy).toEqual({ type: "worktree", baseRef: "main" });
    expect(launchCall?.payload.initialMessage).toEqual({
      messageId: "msg_cmd_launch",
      text: "Build feature\n\n" + WORKER_REPORT_INSTRUCTION,
      attachments: [],
    });
    expect(wsCalls.filter(({ payload }) => payload.type === "message.dispatch")).toHaveLength(0);

    const followUp = (threadId: string) =>
      prepareWorkerEffect({
        kind: "send_message",
        environmentId: workerEnvId,
        threadId: threadId as ThreadId,
        message: "Continue",
      });
    expect(await gateway.executeEffect(followUp("thr_zero"), "stock")).toEqual({
      threadId: "thr_zero",
    });
    expect(wsCalls.at(-1)?.payload).not.toHaveProperty("outputSchema");
    expect(wsCalls.at(-1)?.payload.text).toContain(WORKER_REPORT_INSTRUCTION);
    const stockEnvironment = store.fleet.getEnvironment(workerEnvId)!;
    store.fleet.saveEnvironment("test", { ...stockEnvironment, t3Version: "0.1.16" });
    expect(await gateway.executeEffect(followUp("thr_stock"), "stock-pinned")).toEqual({
      threadId: "thr_stock",
      runId: "stock-run",
    });
    expect(wsCalls.at(-1)?.payload.outputSchema).toEqual(WORKER_REPORT_JSON_SCHEMA);
    store.fleet.saveEnvironment("test", stockEnvironment);
    supportsLaunchSchema = true;
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await gateway.executeEffect(launch, "echo-launch")).toEqual({
        threadId: "thr_launched_remote",
        runId: "accepted-run",
      });
      expect(wsCalls.at(-1)?.payload.initialMessage).toEqual({
        messageId: "msg_echo-launch",
        text: launch.prompt,
        attachments: [],
        outputSchema: WORKER_REPORT_JSON_SCHEMA,
      });
    }
    expect(wsCalls.filter(({ payload }) => payload.commandId === "echo-launch")).toHaveLength(2);
    for (const [thread, mode] of [
      ["thr_zero", "start_immediately"],
      ["thr_wt", "queue_after_active"],
    ] as const) {
      const effect = followUp(thread);
      expect(await gateway.executeEffect(effect, "send-" + thread)).toEqual({
        threadId: thread,
        runId: "run-next",
      });
      const command = wsCalls.at(-1)?.payload;
      expect(command).toMatchObject({
        type: "message.dispatch",
        threadId: thread,
        text: effect.message,
        outputSchema: WORKER_REPORT_JSON_SCHEMA,
        dispatchMode: { type: mode },
      });
      expect(command?.deliveryIntent).toBeUndefined();
      expect(command?.explicitQueue).toBe(thread === "thr_wt" ? true : undefined);
    }

    const review = {
      kind: "launch_thread",
      environmentId: workerEnvId,
      projectId: "proj_r2" as ProjectId,
      prompt: "Review feature",
      purpose: "review",
    } as const;
    const space = store.createSpace({ actor: "test", name: "Remote review", color: "#0ea5e9" });
    store.addSpaceProject("test", space.id, workerEnvId, review.projectId);
    const profile = { provider: "codex", model: "gpt-5.4", effort: "high" };
    store.updatePolicy("test", space.id, { orchestratorProfile: profile });
    await gateway.executeEffect(review, "cmd_launch_inherited", null, space.id);
    expect(wsCalls.at(-1)?.payload.initialMessage).not.toHaveProperty("outputSchema");
    expect(wsCalls.at(-1)?.payload.modelSelection).toEqual(planningModel);
    store.updatePolicy("test", space.id, {
      orchestratorProfile: { ...profile, provider: "codex-other" },
    });
    await expect(gateway.executeEffect(review, "wrong-account", null, space.id)).rejects.toThrow(
      /Review model codex-other/,
    );
    expect(wsCalls.at(-1)?.tag).toBe(WS_METHODS.serverGetConfig);

    // The remote must enforce supervision before accepting the initial turn.
    const helper = {
      kind: "launch_thread",
      environmentId: workerEnvId,
      projectId: "proj_r2" as ProjectId,
      prompt: "Show the browser",
      purpose: "helper",
      runtimeMode: "approval-required",
      supervisedAssistance: true,
    } as const;
    await expect(gateway.executeEffect(helper, "unsupported")).rejects.toThrow(/manually/);
    expect(wsCalls.at(-1)?.tag).toBe(WS_METHODS.serverGetConfig);
    supportsSupervision = true;
    const threadId = supervisedBrowserThreadId("show-browser");
    expect(isSupervisedBrowserThread(threadId)).toBe(true);
    expect(isSupervisedBrowserThread("thr_launched_remote")).toBe(false);
    expect(supervisedBrowserThreadId("second-browser")).not.toBe(threadId);
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(gateway.executeEffect(helper, "show-browser")).resolves.toEqual({
        threadId,
        runId: "accepted-run",
      });
      expect(wsCalls.at(-1)?.payload.threadId).toBe(threadId);
    }
    await expect(gateway.executeEffect(helper, "wrong-receipt")).rejects.toThrow(/confirm/);

    await gateway.executeEffect(
      {
        kind: "settle_thread",
        environmentId: workerEnvId,
        threadId: "thr_wt" as ThreadId,
        expectedLatestRunId: "run_1" as RunId,
      },
      "cmd_settle",
    );
    expect(wsCalls.at(-1)).toEqual({
      tag: ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
      payload: {
        type: "thread.settle",
        commandId: "cmd_settle",
        threadId: "thr_wt",
        expectedLatestRunId: "run_1",
      },
    });

    // 3. publish_branch & open_pr use thread's worktreePath, NOT project.workspaceRoot
    const original = store.fleet.getEnvironment(workerEnvId)!;
    const calls = wsCalls.length;
    const target = {
      environmentId: workerEnvId,
      projectId: "proj_r2" as ProjectId,
      threadId: "thr_wt" as ThreadId,
      branch: "feat/wt",
    };
    for (const effect of [
      { kind: "publish_branch", ...target, force: false },
      { kind: "open_pr", ...target, baseBranch: "main", title: "PR", body: "" },
      {
        kind: "merge_pr",
        ...target,
        pullRequestNumber: 7,
        method: "merge",
        targetBranch: "main",
        expectedHeadSha: "abc",
      },
    ] as const) {
      await expect(gateway.executeEffect(effect, "blocked")).rejects.toThrow(
        /source-control:write.*Edit permissions/,
      );
    }
    expect(wsCalls).toHaveLength(calls);
    store.fleet.saveEnvironment("test", {
      ...original,
      scopes: [...original.scopes, AuthSourceControlWriteScope],
    });
    await gateway.executeEffect(
      {
        kind: "publish_branch",
        environmentId: workerEnvId,
        projectId: "proj_r2" as ProjectId,
        threadId: "thr_wt" as ThreadId,
        branch: "feat/wt",
        force: false,
      },
      "cmd_push",
    );
    await gateway.executeEffect(
      {
        kind: "open_pr",
        environmentId: workerEnvId,
        projectId: "proj_r2" as ProjectId,
        threadId: "thr_wt" as ThreadId,
        branch: "feat/wt",
        baseBranch: "main",
        title: "Open PR",
        body: "PR body",
      },
      "cmd_pr",
    );
    const gitCalls = wsCalls.filter((c) => c.tag === WS_METHODS.gitRunStackedAction);
    expect(gitCalls).toHaveLength(2);
    expect(gitCalls[0]?.payload.cwd).toBe("/srv/worktrees/feat-wt");
    expect(gitCalls[1]?.payload.cwd).toBe("/srv/worktrees/feat-wt");
    await expect(
      gateway.executeEffect({ kind: "publish_branch", ...target, force: false }, "cmd_rejected"),
    ).rejects.toMatchObject({
      message:
        "GitCommandError (push_rejected_by_remote): Rejected by [redacted]@example.test/team/repo",
    });

    // 4. 0-run thread diff returns empty snapshot without calling getFullThreadDiff
    const zeroDiff = await gateway.readThreadDiff(workerEnvId, "thr_zero" as ThreadId);
    expect(zeroDiff.files).toEqual([]);
    expect(zeroDiff.patch).toBe("");

    // 5. Quoted git paths and ++/-- code lines parsed accurately
    const wtDiff = await gateway.readThreadDiff(workerEnvId, "thr_wt" as ThreadId);
    expect(wtDiff.files).toEqual([{ path: "space dir/inc.ts", additions: 1, deletions: 1 }]);
    expect(wtDiff.additions).toBe(1);
    expect(wtDiff.deletions).toBe(1);
    expect(wtDiff.truncated).toBe(true);

    db.close();
  });

  it("answers null or false only for a confirmed absence and rejects when a worker cannot be read", async () => {
    let projects: "ok" | "down" | "bare" = "ok";
    let detail: unknown;
    let file: unknown;
    const { baseUrl } = await startMockT3Server(
      (req, res) => {
        res.setHeader("content-type", "application/json");
        if (req.url === "/api/auth/websocket-ticket") {
          res.end(JSON.stringify({ ticket: "ticket" }));
          return;
        }
        if (req.url === "/api/projects" && projects !== "down") {
          res.end(
            JSON.stringify({
              projects: [
                {
                  id: "proj",
                  workspaceRoot: "/srv/repo",
                  ...(projects === "ok" ? { repositoryIdentity: { displayName: "acme/app" } } : {}),
                },
              ],
            }),
          );
          return;
        }
        res.statusCode = 503;
        res.end(JSON.stringify({ error: "token=worker_tok" }));
      },
      (tag) => (tag === WS_METHODS.pullRequestsDetail ? detail : file),
    );
    const db = new OrchestrationDatabase(":memory:");
    const store = new OrchestrationStore(db, new ChangeFeed());
    const environmentId = "env_remote" as EnvironmentId;
    const projectId = "proj" as ProjectId;
    store.fleet.saveEnvironment("test", {
      environmentId,
      name: "Remote",
      role: "worker",
      endpointUrl: baseUrl,
      sessionSecretRef: "secret",
      scopes: [AuthOrchestrationReadScope, AuthFilesystemReadScope],
      status: "connected",
      t3Version: null,
      capabilities: [],
      versionWarning: null,
      lastSeenAt: nowIso(),
    });
    const host: EchoHost = {
      echoHome: "/tmp/echo-gw-absent",
      masterEnvironmentId: "env_master" as EnvironmentId,
      masterLoopbackUrl: "http://127.0.0.1:3773",
      getMasterLoopbackToken: async () => "master_tok",
      getSecret: async () => "worker_tok",
      setSecret: async () => undefined,
      deleteSecret: async () => undefined,
      registerOrchestratorMcp: async () => undefined,
      revokeMasterSession: async () => true,
    };
    const gateway = new T3GatewayLive(host, store);
    const readPr = () => gateway.readPullRequest(environmentId, projectId, 12);
    const fileExists = () => gateway.checkFileExists(environmentId, projectId, "README.md");
    const found = {
      number: 12,
      repository: "acme/app",
      title: "Ship",
      state: "merged",
      headSha: "abcdef1",
      baseBranch: "main",
      url: "https://example.test/acme/app/pull/12",
    };
    try {
      detail = found;
      expect(await readPr()).toMatchObject({ number: 12, state: "merged" });

      // The host itself says the pull request does not exist.
      detail = new RpcFailure({
        _tag: "PullRequestOperationError",
        operation: "detail",
        detail: "Could not resolve to a PullRequest",
        reason: "not-found",
      });
      expect(await readPr()).toBeNull();

      // A repository hidden from the worker credential is not proof of absence.
      detail = new RpcFailure({
        _tag: "PullRequestOperationError",
        operation: "detail",
        detail: "Not found",
        reason: "not-found",
        cause: { _tag: "PullRequestProviderError", reason: "not-found", accessHint: "restricted" },
      });
      await expect(readPr()).rejects.toThrow();

      // Everything else is an outage, a missing setup or a wrong answer: no verdict.
      detail = new RpcFailure({
        _tag: "PullRequestOperationError",
        operation: "detail",
        detail: "gh: HTTP 502",
      });
      await expect(readPr()).rejects.toThrow(/PullRequestOperationError/u);
      detail = new RpcFailure({
        _tag: "PullRequestUnavailableError",
        reason: "cli-unauthenticated",
      });
      await expect(readPr()).rejects.toThrow();
      detail = dropReply;
      await expect(readPr()).rejects.toThrow(/closed prematurely|connection error/u);
      detail = { ...found, number: 13 };
      await expect(readPr()).rejects.toThrow(/different pull request/u);

      file = { relativePath: "README.md", contents: "hi", exists: true };
      expect(await fileExists()).toBe(true);
      // Older servers omit the flag and fail the read of a missing file instead.
      file = { relativePath: "README.md", contents: "hi" };
      expect(await fileExists()).toBe(true);
      file = { relativePath: "README.md", contents: "", exists: false };
      expect(await fileExists()).toBe(false);
      file = dropReply;
      await expect(fileExists()).rejects.toThrow(/closed prematurely|connection error/u);
      const missingFile = {
        _tag: "ProjectReadFileError",
        relativePath: "README.md",
        operation: "realpath-target",
        message: "Missing file",
        cause: { code: "ENOENT" },
      };
      file = new RpcFailure(missingFile);
      expect(await fileExists()).toBe(false);
      file = new RpcFailure({ ...missingFile, operation: "realpath-workspace-root" });
      await expect(fileExists()).rejects.toThrow();
      file = new RpcFailure({ _tag: "ProjectReadFileError", message: "EACCES" });
      await expect(fileExists()).rejects.toThrow(/EACCES/u);
      file = { relativePath: "OTHER.md", contents: "hi", exists: false };
      await expect(fileExists()).rejects.toThrow(/unexpected file result/u);

      detail = found;
      file = { relativePath: "README.md", contents: "", exists: false };
      projects = "bare";
      await expect(readPr()).rejects.toThrow(/Repository identity unavailable/u);
      projects = "down";
      const outage = await readPr().catch((error: Error) => error.message);
      expect(outage).toMatch(/returned 503/u);
      expect(outage).not.toContain("worker_tok");
      await expect(fileExists()).rejects.toThrow(/returned 503/u);

      // A host which cannot dispatch at all has provably delivered nothing.
      const wake = {
        orchestratorThreadId: null,
        workspacePath: "/tmp/orch",
        provider: "claudeAgent",
        model: "claude",
        prompt: "Status",
      };
      const missing = await gateway.sendMasterOrchestratorWake(wake).catch((error) => error);
      expect(missing).toBeInstanceOf(WakeNotDeliveredError);
      expect(isWakeNotDelivered(missing)).toBe(true);
      // A host failure passes through unchanged. Only its own marker confirms non-delivery.
      const failing = (error: Error) =>
        new T3GatewayLive(
          {
            ...host,
            sendMasterOrchestratorMessage: async () => {
              throw error;
            },
          },
          store,
        )
          .sendMasterOrchestratorWake(wake)
          .catch((caught) => caught);
      expect(isWakeNotDelivered(await failing(new Error("dispatch interrupted")))).toBe(false);
      expect(
        isWakeNotDelivered(
          await failing(Object.assign(new Error("No provider"), { wakeDelivery: "not_delivered" })),
        ),
      ).toBe(true);
    } finally {
      db.close();
    }
  });
});
