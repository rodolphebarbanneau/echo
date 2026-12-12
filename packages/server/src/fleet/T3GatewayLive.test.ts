// oxlint-disable effecttsgo/node-builtin-import -- The fixture hosts a real HTTP and WebSocket endpoint with a native upgrade handshake.
import { nowIso } from "../time.ts";
import * as Crypto from "node:crypto";
import * as Http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  AuthAccessTokenType,
  AuthEnvironmentBootstrapTokenType,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthTokenExchangeGrantType,
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
  ORCHESTRATION_V2_WS_METHODS,
  WS_METHODS,
} from "@t3tools/contracts";
import type { EnvironmentId, ProjectId, RunId, ThreadId } from "@echo/contracts";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import type { EchoHost } from "../host/EchoHost.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { extractPendingRequestDetail, resolveRequestResponse, T3GatewayLive } from "./T3GatewayLive.ts";

it("routes unsupported forms to T3 and never mirrors private questions or initial answers", () => {
  const summary = { id: "request", kind: "user_input" };
  const item = {
    type: "user_input_request",
    requestId: summary.id,
    questions: [{
      id: "target", header: "Target", question: "Select regions", initialAnswer: "Sensitive",
      options: [{ label: "West", description: "Western region" }],
    }],
  };
  const request = extractPendingRequestDetail("Worker", true, { ...summary, userOnly: true }, { turnItems: [item] });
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
  await expect(resolveRequestResponse({ ...effect, text: "West" }, async () => ({
    turnItems: [{
      type: "user_input_request",
      requestId: effect.requestId,
      questions: [{ ...question, id: "one" }, { ...question, id: "two" }],
    }],
  }))).rejects.toThrow(/worker thread/);
});

interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Http.IncomingHttpHeaders;
  readonly body: string;
}

const serversToClose: Array<Http.Server> = [];
afterEach(async () => {
  while (serversToClose.length > 0) {
    const srv = serversToClose.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

async function startMockT3Server(
  handler: (req: RecordedRequest, res: Http.ServerResponse) => void,
  onWsRpc?: (tag: string, payload: Record<string, unknown>, reqUrl: string) => unknown,
): Promise<{ readonly baseUrl: string; readonly requests: Array<RecordedRequest> }> {
  const requests: Array<RecordedRequest> = [];
  const server = Http.createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      const rec: RecordedRequest = {
        method: req.method ?? "GET",
        url: req.url ?? "/",
        headers: req.headers,
        body,
      };
      requests.push(rec);
      handler(rec, res);
    });
  });

  if (onWsRpc) {
    server.on("upgrade", (req, socket: Socket) => {
      const key = req.headers["sec-websocket-key"];
      if (!key) {
        socket.destroy();
        return;
      }
      const accept = Crypto.createHash("sha1")
        .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest("base64");
      socket.write(
        [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${accept}`,
          "",
          "",
        ].join("\r\n"),
      );

      let buf = Buffer.alloc(0);
      socket.on("data", (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length >= 2) {
          const opcode = buf[0]! & 0x0f;
          const masked = (buf[1]! & 0x80) !== 0;
          let len = buf[1]! & 0x7f;
          let offset = 2;
          if (len === 126) {
            if (buf.length < 4) return;
            len = buf.readUInt16BE(2);
            offset = 4;
          } else if (len === 127) {
            if (buf.length < 10) return;
            len = Number(buf.readBigUInt64BE(2));
            offset = 10;
          }
          const maskLen = masked ? 4 : 0;
          if (buf.length < offset + maskLen + len) return;
          const mask = masked ? buf.subarray(offset, offset + 4) : null;
          offset += maskLen;
          const payloadBuf = Buffer.from(buf.subarray(offset, offset + len));
          buf = buf.subarray(offset + len);

          if (mask) {
            for (let i = 0; i < payloadBuf.length; i++) {
              payloadBuf[i] = payloadBuf[i]! ^ mask[i % 4]!;
            }
          }
          if (opcode === 0x8) {
            socket.end();
            return;
          }
          if (opcode !== 0x1) continue;

          const frame = JSON.parse(payloadBuf.toString("utf8")) as {
            _tag: string;
            id: string;
            tag: string;
            payload: Record<string, unknown>;
          };
          if (frame._tag === "Request") {
            const value = onWsRpc(frame.tag, frame.payload, req.url ?? "");
            const replyText = JSON.stringify({
              _tag: "Exit",
              requestId: frame.id,
              exit: { _tag: "Success", value },
            });
            const replyBuf = Buffer.from(replyText, "utf8");
            let header: Buffer;
            if (replyBuf.length < 126) {
              header = Buffer.from([0x81, replyBuf.length]);
            } else {
              header = Buffer.alloc(4);
              header[0] = 0x81;
              header[1] = 126;
              header.writeUInt16BE(replyBuf.length, 2);
            }
            socket.write(Buffer.concat([header, replyBuf]));
          }
        }
      });
    });
  }

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  serversToClose.push(server);
  const port = (server.address() as AddressInfo).port;
  return { baseUrl: `http://127.0.0.1:${port}`, requests };
}

describe("T3GatewayLive against real T3 Code HTTP endpoints", () => {
  it("calls exact T3 endpoints for pairing exchange, pairing token, revoke, shell snapshot, and bounded thread digest", async () => {
    let clientRevokeReturns = true;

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
        res.end(
          JSON.stringify({
            access_token: "live_worker_access_token",
            issued_token_type: AuthAccessTokenType,
            token_type: "Bearer",
            expires_in: 3600,
            scope: `${AuthOrchestrationReadScope} ${AuthOrchestrationOperateScope}`,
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
        expect(req.headers[ORCHESTRATION_PROTOCOL_HEADER]).toBe(ORCHESTRATION_PROTOCOL_VERSION_TEXT);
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
        expect(req.headers[ORCHESTRATION_PROTOCOL_HEADER]).toBe(ORCHESTRATION_PROTOCOL_VERSION_TEXT);
        res.end(
          JSON.stringify({
            snapshotSequence: 17,
            projection: {
              thread: {
                id: "thr_waiting",
                title: "Run Migration",
                pullRequests: [
                  {
                    number: 42,
                    url: "https://github.com/org/repo/pull/42",
                    snapshot: { title: "Add migration", state: "open" },
                  },
                ],
              },
              runs: [{ id: "run_11", ordinal: 1, status: "waiting" }],
              runtimeRequests: [{ id: "req_cmd_1", kind: "command", status: "pending" }],
              turnItems: [
                {
                  id: "ti_1",
                  type: "assistant_message",
                  text: "Ready to execute database migration script.",
                },
                {
                  id: "ti_2",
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

    // 1. redeemPairingUrl -> POST /oauth/token + GET /.well-known/t3/environment
    const redeemed = await gateway.redeemPairingUrl(`${baseUrl}/pair?token=bootstrap_secret_123`);
    expect(redeemed.environmentId).toBe("env_real_worker");
    expect(redeemed.name).toBe("Mac Studio");
    expect(redeemed.t3Version).toBe("0.1.14");
    expect(redeemed.sessionToken).toBe("live_worker_access_token");
    expect(redeemed.scopes).toEqual([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]);
    expect(redeemed.capabilities).toEqual(["threads", "workflows"]);

    // Register worker in store + secret store for subsequent calls
    await host.setSecret("worker_sec", redeemed.sessionToken);
    store.saveEnvironment("test", {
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
    expect(cred.pairingUrl).toBe(`${baseUrl}/pair?token=one_time_cred_xyz`);

    // 3. revokeWorkerSession -> POST /api/auth/clients/revoke (and fallback to pairing-links/revoke)
    expect(await gateway.revokeWorkerSession(redeemed.environmentId, "sess_worker_55")).toBe(true);
    clientRevokeReturns = false;
    expect(await gateway.revokeWorkerSession(redeemed.environmentId, "sess_worker_55")).toBe(true);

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
    expect(digest.changedFiles).toEqual([{ path: "prisma/schema.prisma", additions: 12, deletions: 2 }]);
    expect(digest.pullRequests[0]?.number).toBe(42);

    // 6. askSideChat answers the question contextually without 404
    const sideChat = await gateway.askSideChat({
      environmentId: redeemed.environmentId,
      threadId: "thr_waiting" as ThreadId,
      question: "What command is it asking to run?",
    });
    expect(sideChat.answer).toContain("What command is it asking to run?");
    expect(sideChat.answer).toContain("npx prisma migrate deploy");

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
          res.end(JSON.stringify({ ticket: "ws_ticket_abc", expiresAt: "2026-12-09T00:00:00.000Z" }));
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
                thread: { id: "thr_r1", branch: "feat/ws" },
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
          return { relativePath: payload.relativePath, contents: "hi", byteLength: 2, truncated: false, exists: true };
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
    store.saveEnvironment("test", {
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
    const diff = await gateway.readThreadDiff(workerEnvId, "thr_r1" as ThreadId);
    expect(diff.fromBranch).toBe("feat/ws");
    expect(diff.additions).toBe(1);
    expect(diff.files).toEqual([{ path: "src/app.ts", additions: 1, deletions: 0 }]);

    // 3. readPullRequest -> GET /api/projects + WS RPC pullRequests.detail
    const pr = await gateway.readPullRequest(workerEnvId, "proj_remote_1" as ProjectId, 12);
    expect(pr?.number).toBe(12);
    expect(pr?.allChecksGreen).toBe(true);

    // 4. checkFileExists -> GET /api/projects + WS RPC projects.readFile
    expect(await gateway.checkFileExists(workerEnvId, "proj_remote_1" as ProjectId, "README.md")).toBe(
      true,
    );

    db.close();
  });

  it("maps multi-question answers, forwards launch_thread runtime/model/worktree, uses worktreePath on publish/PR, guards 0-run diff, and parses ++/-- diffs", async () => {
    const wsCalls: Array<{ tag: string; payload: Record<string, unknown> }> = [];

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
                thread: { id: "thr_wt", branch: "feat/wt", worktreePath: "/srv/worktrees/feat-wt" },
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
        if (req.method === "GET" && req.url === "/api/orchestration/threads/thr_zero/bounded") {
          res.end(
            JSON.stringify({
              snapshotSequence: 1,
              projection: {
                thread: { id: "thr_zero", branch: "feat/empty" },
                runs: [],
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
        if (tag === WS_METHODS.serverGetConfig) {
          return {
            settings: {
              projectSettingsFolded: true,
              projectSettingsOverrides: {
                proj_r2: { defaultModelSelection: { instanceId: "codex", model: "gpt-5.4-mini" } },
              },
            },
            providers: [{
              instanceId: "codex",
              driver: "codex",
              enabled: true,
              installed: true,
              version: null,
              status: "ready",
              auth: { status: "authenticated" },
              checkedAt: nowIso(),
              models: ["gpt-5.4", "gpt-5.4-mini"].map((slug) => ({
                slug, name: slug, isCustom: false, capabilities: null,
              })),
            }],
          };
        }
        if (tag === ORCHESTRATION_V2_WS_METHODS.launchThread) {
          return { threadId: "thr_launched_remote" };
        }
        if (tag === ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff) {
          return {
            threadId: "thr_wt",
            fromTurnCount: 0,
            toTurnCount: 1,
            diff: [
              'diff --git "a/space dir/inc.ts" "b/space dir/inc.ts"',
              '--- "a/space dir/inc.ts"',
              '+++ "b/space dir/inc.ts"',
              "@@ -1,2 +1,2 @@",
              "---x;",
              "+++x;",
            ].join("\n"),
          };
        }
        return { ok: true };
      },
    );

    const db = new OrchestrationDatabase(":memory:");
    const feed = new ChangeFeed();
    const store = new OrchestrationStore(db, feed);
    const secrets = new Map<string, string>([["w2_sec", "w2_tok"]]);
    const host: EchoHost = {
      echoHome: "/tmp/echo-gw-w2",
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
    store.saveEnvironment("test", {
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
    await gateway.executeEffect(
      {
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
      },
      "cmd_launch",
    );
    const launchCall = wsCalls.find((c) => c.tag === ORCHESTRATION_V2_WS_METHODS.launchThread);
    expect(launchCall?.payload.runtimeMode).toBe("approval-required");
    expect(launchCall?.payload.group).toEqual({ id: "feature", name: "Feature" });
    expect(launchCall?.payload.modelSelection).toEqual({ instanceId: "codex", model: "gpt-5.4" });
    expect(launchCall?.payload.workspaceStrategy).toEqual({ type: "worktree", baseRef: "main" });

    await gateway.executeEffect(
      {
        kind: "launch_thread",
        environmentId: workerEnvId,
        projectId: "proj_r2" as ProjectId,
        prompt: "Review feature",
        purpose: "review",
      },
      "cmd_launch_inherited",
    );
    expect(wsCalls.filter((call) => call.tag === ORCHESTRATION_V2_WS_METHODS.launchThread)
      .at(-1)?.payload.modelSelection).toEqual({ instanceId: "codex", model: "gpt-5.4-mini" });

    await gateway.executeEffect({
      kind: "settle_thread",
      environmentId: workerEnvId,
      threadId: "thr_wt" as ThreadId,
      expectedLatestRunId: "run_1" as RunId,
    }, "cmd_settle");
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

    // 4. 0-run thread diff returns empty snapshot without calling getFullThreadDiff
    const zeroDiff = await gateway.readThreadDiff(workerEnvId, "thr_zero" as ThreadId);
    expect(zeroDiff.files).toEqual([]);
    expect(zeroDiff.patch).toBe("");

    // 5. Quoted git paths and ++/-- code lines parsed accurately
    const wtDiff = await gateway.readThreadDiff(workerEnvId, "thr_wt" as ThreadId);
    expect(wtDiff.files).toEqual([{ path: "space dir/inc.ts", additions: 1, deletions: 1 }]);
    expect(wtDiff.additions).toBe(1);
    expect(wtDiff.deletions).toBe(1);

    db.close();
  });
});
