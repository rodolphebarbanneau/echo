// @effect-diagnostics nodeBuiltinImport:off globalFetch:off globalFetchInEffect:off abortControllerInEffect:off -- real HTTP boundary test.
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
import { EchoEngine, type EchoHost } from "@echo/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import type * as NetAddress from "effect/net/NetAddress";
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
      input.remoteAddress === undefined
        ? {}
        : { socket: { remoteAddress: input.remoteAddress } },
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
      isLoopbackRequest(makeFakeRequest({ remoteAddress: "::ffff:127.0.0.1", host: "localhost:3773" })),
    ).toBe(true);
    expect(
      isLoopbackRequest(makeFakeRequest({ remoteAddress: "::1", host: "[::1]:3773" })),
    ).toBe(true);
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
    const engine = new EchoEngine({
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

    const mockAuthLayer = Layer.succeed(EnvironmentAuth.EnvironmentAuth, {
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

    const homeBinding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(null);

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
                authorization: `Bearer ${homeBinding.token}`,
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
                authorization: `bearer ${homeBinding.token}`,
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
                  authorization: `Bearer ${homeBinding.token}`,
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
                method: "echo.projects.create",
                payload: { mutationId: "m1", name: "Denied", color: "#000" },
              }),
            }),
          );
          expect(rpcForbidden.status).toBe(403);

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
});
