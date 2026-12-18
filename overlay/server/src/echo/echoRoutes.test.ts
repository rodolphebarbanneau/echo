// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch-in-effect, effecttsgo/abort-controller-in-effect -- real loopback HTTP boundary test.
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthEnvironmentScope,
  type AuthSessionId,
} from "@t3tools/contracts";
import type { EnvironmentId } from "@echo/contracts";
import { OrchestrationEngine, type EchoHost } from "@echo/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type * as NetAddress from "effect/net/NetAddress";
import { restrictedCodexConfig } from "./executionRoles.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import {
  isLoopbackRequest,
  makeEchoRouterLayer,
  parseBearerAuthorization,
  parseSinceQueryParam,
} from "./echoRoutes.ts";

function makeFakeRequest(input: {
  readonly remoteAddress?: string | null;
  readonly host?: string;
  readonly url?: string;
  readonly xForwardedFor?: string;
  readonly forwarded?: string;
}): HttpServerRequest.HttpServerRequest {
  const headers: Record<string, string> = {};
  if (input.host !== undefined) headers.host = input.host;
  if (input.xForwardedFor !== undefined) headers["x-forwarded-for"] = input.xForwardedFor;
  if (input.forwarded !== undefined) headers.forwarded = input.forwarded;
  return {
    url: input.url ?? "/api/echo/mcp",
    headers,
    source:
      input.remoteAddress === undefined ? {} : { socket: { remoteAddress: input.remoteAddress } },
  } as unknown as HttpServerRequest.HttpServerRequest;
}

describe("echoRoutes loopback, auth header, query parsing & HTTP routes", () => {
  it("enforces real TCP socket loopback checks and rejects spoofed Host / forwarding headers", () => {
    // Spoofed Host: 127.0.0.1 over a non-loopback peer IP MUST be rejected!
    expect(
      isLoopbackRequest(
        makeFakeRequest({
          remoteAddress: "198.51.100.7",
          host: "127.0.0.1:3773",
        }),
      ),
    ).toBe(false);

    // Missing socket remoteAddress fails closed
    expect(isLoopbackRequest(makeFakeRequest({ host: "127.0.0.1:3773" }))).toBe(false);

    // Proxy forwarding headers rejected even over loopback socket
    expect(
      isLoopbackRequest(
        makeFakeRequest({
          remoteAddress: "127.0.0.1",
          host: "127.0.0.1:3773",
          xForwardedFor: "203.0.113.5",
        }),
      ),
    ).toBe(false);
    expect(
      isLoopbackRequest(
        makeFakeRequest({
          remoteAddress: "127.0.0.1",
          host: "127.0.0.1:3773",
          forwarded: "for=203.0.113.5",
        }),
      ),
    ).toBe(false);

    // Non-loopback Host rejected even over loopback socket
    expect(
      isLoopbackRequest(
        makeFakeRequest({
          remoteAddress: "127.0.0.1",
          host: "evil.example:3773",
        }),
      ),
    ).toBe(false);

    // Legitimate IPv4, IPv4-mapped IPv6, ::1, and expanded IPv6 loopback accepted
    expect(
      isLoopbackRequest(makeFakeRequest({ remoteAddress: "127.0.0.1", host: "127.0.0.1:3773" })),
    ).toBe(true);
    expect(
      isLoopbackRequest(
        makeFakeRequest({ remoteAddress: "::ffff:127.0.0.1", host: "localhost:3773" }),
      ),
    ).toBe(true);
    expect(isLoopbackRequest(makeFakeRequest({ remoteAddress: "::1", host: "[::1]:3773" }))).toBe(
      true,
    );
    expect(
      isLoopbackRequest(
        makeFakeRequest({ remoteAddress: "0:0:0:0:0:0:0:1", host: "127.0.0.1:3773" }),
      ),
    ).toBe(true);
  });

  it("parses Bearer Authorization case-insensitively and treats empty ?since= as undefined", () => {
    expect(parseBearerAuthorization("Bearer tok_123")).toBe("tok_123");
    expect(parseBearerAuthorization("bearer tok_lower")).toBe("tok_lower");
    expect(parseBearerAuthorization("BEARER   tok_upper  ")).toBe("tok_upper");
    expect(parseBearerAuthorization("Basic abc")).toBeNull();
    expect(parseBearerAuthorization("Bearer   ")).toBeNull();
    expect(parseBearerAuthorization(undefined)).toBeNull();

    expect(parseSinceQueryParam(null)).toBeUndefined();
    expect(parseSinceQueryParam("")).toBeUndefined();
    expect(parseSinceQueryParam("   ")).toBeUndefined();
    expect(parseSinceQueryParam("-1")).toBeUndefined();
    expect(parseSinceQueryParam("abc")).toBeUndefined();
    expect(parseSinceQueryParam("0")).toBe(0);
    expect(parseSinceQueryParam("42")).toBe(42);
  });

  it("enforces Origin rejection, case-insensitive bearer, 401/403 auth, and MCP error isolation over real HTTP", async () => {
    const tmpDir = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-routes-test-"));
    const host: EchoHost = {
      echoHome: tmpDir,
      masterEnvironmentId: "env_master" as EnvironmentId,
      masterLoopbackUrl: "http://127.0.0.1:3773",
      masterVersion: "0.1.14",
      getMasterLoopbackToken: async () => "loopback-tok",
      getSecret: async () => null,
      setSecret: async () => undefined,
      deleteSecret: async () => undefined,
      registerOrchestratorMcp: async () => undefined,
      revokeMasterSession: async () => true,
    };
    const engine = new OrchestrationEngine({
      host,
      dbPath: Path.join(tmpDir, "echo.sqlite"),
      disableBackgroundTimers: true,
    });
    await engine.start();

    let mockAuthSession: {
      readonly sessionId: AuthSessionId;
      readonly subject: string;
      readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
    } | null = null;

    const revoked: AuthSessionId[] = [];
    const mockAuthLayer = Layer.succeed(EnvironmentAuth.EnvironmentAuth, {
      revokeSession: (id: AuthSessionId) =>
        Effect.sync(() => {
          revoked.push(id);
          return true;
        }),
      authenticateHttpRequest: () =>
        mockAuthSession
          ? Effect.succeed({
              sessionId: mockAuthSession.sessionId,
              subject: mockAuthSession.subject,
              method: "bearer-access-token" as const,
              scopes: mockAuthSession.scopes,
            })
          : Effect.fail(new Error("Unauthorized") as never),
    } as unknown as EnvironmentAuth.EnvironmentAuth["Service"]);

    const rootBinding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(null);
    const rootLease = engine.orchestratorThreads.issueProviderSession(rootBinding, {
      threadId: "root" as import("@echo/contracts").ThreadId,
      providerInstanceId: "test",
      providerSessionId: "session",
      clarification: false,
      activeRun: async () => "active" as import("@echo/contracts").RunId,
    });

    try {
      const program = Effect.scoped(
        Effect.gen(function* () {
          const routerLayer = makeEchoRouterLayer(engine);
          yield* Layer.build(
            HttpRouter.serve(routerLayer, { disableLogger: true, disableListenLog: true }),
          );
          const server = yield* HttpServer.HttpServer;
          const address = server.address as NetAddress.InetAddress;
          const hostAddr = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
          const baseUrl = `http://${hostAddr}:${address.port}`;

          // 1. /api/echo/mcp rejects ANY browser Origin header with 403
          const originRes = yield* Effect.promise(() =>
            fetch(`${baseUrl}/api/echo/mcp`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                origin: "https://evil.example",
                authorization: `Bearer ${rootLease.token}`,
              },
              body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
            }),
          );
          expect(originRes.status).toBe(403);

          // 2. /api/echo/mcp accepts lowercase `bearer` over real loopback socket
          const mcpOkRes = yield* Effect.promise(() =>
            fetch(`${baseUrl}/api/echo/mcp`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                authorization: `bearer ${rootLease.token}`,
              },
              body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
            }),
          );
          expect(mcpOkRes.status).toBe(200);
          const mcpBody = (yield* Effect.promise(() => mcpOkRes.json())) as {
            result?: { tools?: Array<{ name: string }> };
          };
          expect(mcpBody.result?.tools?.some((t) => t.name === "echo_route")).toBe(true);

          // 3. /api/echo/mcp catches unexpected handler rejection via Effect.tryPromise -> 500 JSON-RPC error
          const origHandle = engine.mcpServer.handleRequest.bind(engine.mcpServer);
          engine.mcpServer.handleRequest = async () => {
            throw new Error("simulated unexpected crash");
          };
          try {
            const mcpErrRes = yield* Effect.promise(() =>
              fetch(`${baseUrl}/api/echo/mcp`, {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  authorization: `Bearer ${rootLease.token}`,
                },
                body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
              }),
            );
            expect(mcpErrRes.status).toBe(500);
            const mcpErrJson = (yield* Effect.promise(() => mcpErrRes.json())) as {
              error?: { code: number; message: string };
            };
            expect(mcpErrJson.error?.message).toContain("simulated unexpected crash");
          } finally {
            engine.mcpServer.handleRequest = origHandle;
          }

          // 4. /api/echo/rpc returns 401 when unauthenticated
          mockAuthSession = null;
          const rpcUnauth = yield* Effect.promise(() =>
            fetch(`${baseUrl}/api/echo/rpc`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ method: "echo.hello", payload: {} }),
            }),
          );
          expect(rpcUnauth.status).toBe(401);

          // 5. /api/echo/rpc returns 403 when authenticated but missing required scope
          mockAuthSession = {
            sessionId: "sess_read_only" as AuthSessionId,
            subject: "reader",
            scopes: [AuthOrchestrationReadScope],
          };
          const rpcForbidden = yield* Effect.promise(() =>
            fetch(`${baseUrl}/api/echo/rpc`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                method: "echo.spaces.create",
                payload: { mutationId: "m1", name: "Denied", color: "#000" },
              }),
            }),
          );

          expect(rpcForbidden.status).toBe(403);
          const rpc = (headers: Record<string, string>, method = "echo.hello") =>
            Effect.promise(() =>
              fetch(baseUrl + "/api/echo/rpc", {
                method: "POST",
                headers: { "content-type": "application/json; charset=utf-8", ...headers },
                body: JSON.stringify({ method, payload: {} }),
              }),
            );
          const cookie = { cookie: "session=browser" };
          expect((yield* rpc(cookie, "echo.widgets.previewImport")).status).toBe(403);
          expect((yield* rpc({ ...cookie, origin: "https://example.test" })).status).toBe(403);
          expect((yield* rpc({ ...cookie, origin: "null" })).status).toBe(403);
          expect(
            (yield* rpc({ ...cookie, origin: baseUrl, "content-type": "text/plain" })).status,
          ).toBe(415);
          expect((yield* rpc({ ...cookie, origin: baseUrl })).status).toBe(200);
          expect((yield* rpc({ ...cookie, origin: "echo://app" })).status).toBe(200);
          expect(
            (yield* rpc({ authorization: "Bearer device", origin: "https://example.test" })).status,
          ).toBe(200);

          // 6. /api/echo/rpc returns 200 when scope satisfied
          mockAuthSession = {
            sessionId: "sess_op" as AuthSessionId,
            subject: "operator",
            scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
          };
          const rpcOk = yield* Effect.promise(() =>
            fetch(`${baseUrl}/api/echo/rpc`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ method: "echo.hello", payload: {} }),
            }),
          );
          expect(rpcOk.status).toBe(200);

          // 7. /api/echo/events?since= treats empty ?since= as undefined (delivers full snapshot!)
          const sseCtrl = new AbortController();
          const sseRes = yield* Effect.promise(() =>
            fetch(`${baseUrl}/api/echo/events?since=`, { signal: sseCtrl.signal }),
          );
          expect(sseRes.status).toBe(200);
          const reader = sseRes.body!.getReader();
          const firstChunk = yield* Effect.promise(() => reader.read());
          const text = new TextDecoder().decode(firstChunk.value);
          sseCtrl.abort();
          expect(text).toContain('"type":"snapshot"');

          // A worker can retire only its own execution credential. Browser
          // cookies, cross-origin requests and a forged target are ignored.
          const retire = (headers: Record<string, string>) =>
            Effect.promise(() =>
              fetch(`${baseUrl}/api/echo/session/revoke`, {
                method: "POST",
                headers,
                body: JSON.stringify({ sessionId: "another-session" }),
              }),
            );
          const bearer = { authorization: "Bearer execution" };
          expect((yield* retire({ cookie: "session=browser" })).status).toBe(403);
          expect((yield* retire({ ...bearer, origin: "https://example.test" })).status).toBe(403);
          expect(revoked).toEqual([]);
          expect((yield* retire(bearer)).status).toBe(200);
          expect(revoked).toEqual(["sess_op"]);
          mockAuthSession = null;
          expect((yield* retire(bearer)).status).toBe(401);
          expect(revoked).toEqual(["sess_op"]);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(mockAuthLayer, NodeHttpServer.layerTest, NodeServices.layer),
          ),
        ),
      );

      await Effect.runPromise(program);
    } finally {
      engine.stop();
      Fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("handles the MCP Streamable HTTP lifecycle and discovers only authorized tools over loopback", async () => {
    const tmpDir = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-mcp-streamable-http-"));
    const host: EchoHost = {
      echoHome: tmpDir,
      masterEnvironmentId: "env_master" as EnvironmentId,
      masterLoopbackUrl: "http://127.0.0.1:3773",
      masterVersion: "0.1.14",
      getMasterLoopbackToken: async () => "loopback-tok",
      getSecret: async () => null,
      setSecret: async () => undefined,
      deleteSecret: async () => undefined,
      registerOrchestratorMcp: async () => undefined,
      revokeMasterSession: async () => true,
    };
    const engine = new OrchestrationEngine({
      host,
      dbPath: Path.join(tmpDir, "echo.sqlite"),
      disableBackgroundTimers: true,
    });
    await engine.start();

    const space = engine.store.createSpace({ actor: "test", name: "X", color: "#111" });
    engine.store.goals.createGoal({
      actor: "test",
      spaceId: space.id,
      title: "Daily X posts about economics",
      dueAt: null,
      closeMode: "all_checks",
      loopEnabled: true,
      loopSchedule: null,
    });
    const projBinding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(space.id);
    const projLease = engine.orchestratorThreads.issueProviderSession(projBinding, {
      threadId: "scoped" as import("@echo/contracts").ThreadId,
      providerInstanceId: "test",
      providerSessionId: "session",
      clarification: false,
      activeRun: async () => "active" as import("@echo/contracts").RunId,
    });

    const mockAuthLayer = Layer.succeed(EnvironmentAuth.EnvironmentAuth, {
      authenticateHttpRequest: () => Effect.fail(new Error("Unauthorized") as never),
    } as unknown as EnvironmentAuth.EnvironmentAuth["Service"]);

    // Mount a realistic `GET /*` SPA fallback route (just like T3's layerStaticAndDevRoute!)
    // to guarantee `GET /api/echo/mcp` returns 405 instead of `200 text/html` index.html.
    const spaFallbackRoute = HttpRouter.add(
      "GET",
      "/*",
      Effect.succeed(
        HttpServerResponse.text("<!doctype html><html><body>SPA</body></html>", {
          status: 200,
          contentType: "text/html; charset=utf-8",
        }),
      ),
    );

    try {
      const program = Effect.scoped(
        Effect.gen(function* () {
          const routerLayer = Layer.mergeAll(spaFallbackRoute, makeEchoRouterLayer(engine));
          yield* Layer.build(
            HttpRouter.serve(routerLayer, { disableLogger: true, disableListenLog: true }),
          );
          const server = yield* HttpServer.HttpServer;
          const address = server.address as NetAddress.InetAddress;
          const hostAddr = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
          const mcpUrl = `http://${hostAddr}:${address.port}/api/echo/mcp`;

          // 1. GET /api/echo/mcp MUST return 405 (not 200 text/html from SPA fallback!)
          const getRes = yield* Effect.promise(() =>
            fetch(mcpUrl, {
              method: "GET",
              headers: {
                accept: "text/event-stream",
                authorization: `Bearer ${projLease.token}`,
              },
            }),
          );
          expect(getRes.status).toBe(405);
          expect(getRes.headers.get("allow")).toContain("POST");
          expect(getRes.headers.get("cache-control")).toBe("no-store");

          // Unauthenticated GET / DELETE rejected with 401 + WWW-Authenticate: Bearer; browser Origin rejected with 403
          const unauthGetRes = yield* Effect.promise(() => fetch(mcpUrl, { method: "GET" }));
          expect(unauthGetRes.status).toBe(401);
          expect(unauthGetRes.headers.get("www-authenticate")).toBe("Bearer");
          expect(
            (yield* Effect.promise(() =>
              fetch(mcpUrl, {
                method: "GET",
                headers: {
                  origin: "https://evil.example",
                  authorization: `Bearer ${projLease.token}`,
                },
              }),
            )).status,
          ).toBe(403);

          // 2. DELETE /api/echo/mcp returns 204 No Content
          const delRes = yield* Effect.promise(() =>
            fetch(mcpUrl, {
              method: "DELETE",
              headers: { authorization: `Bearer ${projLease.token}` },
            }),
          );
          expect(delRes.status).toBe(204);
          expect(delRes.headers.get("cache-control")).toBe("no-store");

          // 3. Full POST Streamable HTTP sequence
          // Use the native role's actual client settings without starting a local provider.
          const settings = restrictedCodexConfig(
            { endpoint: mcpUrl, authorizationHeader: `Bearer ${projLease.token}` },
            "Use only Echo tools.",
            { all: ["unrelated"] },
          );
          expect(settings["mcp_servers.unrelated.enabled"]).toBe(false);
          const endpoint = settings["mcp_servers.echo"] as {
            url: string;
            http_headers: { Authorization: string };
          };
          expect(endpoint.url).toBe(mcpUrl);
          const postMcp = (payload: unknown) =>
            Effect.promise(() =>
              fetch(endpoint.url, {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  accept: "text/event-stream, application/json",
                  ...endpoint.http_headers,
                },
                body: JSON.stringify(payload),
              }),
            );

          const initRes = yield* postMcp({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2025-06-18",
              capabilities: {},
              clientInfo: { name: "test-client", version: "1.0.0" },
            },
          });
          expect(initRes.status).toBe(200);
          expect(initRes.headers.get("cache-control")).toBe("no-store");
          const initJson = (yield* Effect.promise(() => initRes.json())) as {
            result: { protocolVersion: string; serverInfo: { name: string } };
          };
          expect(initJson.result.protocolVersion).toBe("2025-06-18");
          expect(initJson.result.serverInfo.name).toBe("echo-orchestrator-mcp");

          const notifRes = yield* postMcp({
            jsonrpc: "2.0",
            method: "notifications/initialized",
          });
          expect(notifRes.status).toBe(202);
          expect(yield* Effect.promise(() => notifRes.text())).toBe("");

          const listRes = yield* postMcp({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/list",
            params: {},
          });
          expect(listRes.status).toBe(200);
          const listing = (yield* Effect.promise(() => listRes.json())) as {
            result: { tools: { name: string; inputSchema: { type: string } }[] };
          };
          const names = listing.result.tools.map((tool) => tool.name);
          expect(names).toHaveLength(34);
          expect(new Set(names).size).toBe(names.length);
          expect(names).toEqual(
            expect.arrayContaining([
              "echo_read_public_github",
              "echo_prepare_issue",
              "echo_propose_extraction_corrections",
              "echo_archive_thread",
              "echo_propose_goal_change",
              "echo_request_assistance",
              "echo_propose_rule",
              "echo_get_context",
              "echo_read_action",
              "echo_create_action",
              "echo_launch_thread",
              "echo_build_widget",
            ]),
          );
          expect(names).not.toContain("echo_acknowledge_route");
          for (const tool of listing.result.tools) expect(tool.inputSchema.type).toBe("object");

          const callRes = yield* postMcp({
            jsonrpc: "2.0",
            id: 3,
            method: "tools/call",
            params: { name: "echo_get_context", arguments: {} },
          });
          expect(callRes.status).toBe(200);
          const callJson = (yield* Effect.promise(() => callRes.json())) as {
            result: {
              structuredContent?: {
                scope: string;
                space?: { name: string };
                goals: Array<{ title: string }>;
              };
            };
          };
          expect(callJson.result.structuredContent?.scope).toBe("space");
          expect(callJson.result.structuredContent?.space?.name).toBe("X");
          expect(callJson.result.structuredContent?.goals[0]?.title).toBe(
            "Daily X posts about economics",
          );
        }).pipe(
          Effect.provide(
            Layer.mergeAll(mockAuthLayer, NodeHttpServer.layerTest, NodeServices.layer),
          ),
        ),
      );

      await Effect.runPromise(program);
    } finally {
      engine.stop();
      await Fs.promises.rm(tmpDir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
