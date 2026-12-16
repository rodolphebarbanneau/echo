import * as NodeNet from "node:net";
import { type EchoRpcMethod, EchoRpcError } from "@echo/contracts";
import { AuthOrchestrationReadScope, type AuthSessionId } from "@t3tools/contracts";
import {
  OrchestrationEngine,
  type EchoAuthenticatedUser,
  type McpJsonRpcRequest,
} from "@echo/server";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import { DESKTOP_RENDERER_ORIGINS } from "../httpCors.ts";
import { requestUrl } from "../requestUrl.ts";
import { makeEchoHostLive, normalizeHttpBaseUrl } from "./EchoHostLive.ts";
import { registerLegacyAssistance } from "./integration/supervisedPreview.ts";
import { projectFileRoute } from "./projectFileRoute.ts";
import { supervisedStatusRoute } from "./supervisedStatusRoute.ts";

const isEchoRpcError = Schema.is(EchoRpcError);

function isLoopbackIpAddress(rawAddress: string): boolean {
  const trimmed =
    rawAddress
      .trim()
      .replace(/^\[|\]$/g, "")
      .split("%")[0] ?? "";
  const normalized = trimmed.replace(/^::ffff:/i, "");
  if (NodeNet.isIPv4(normalized)) {
    return normalized.startsWith("127.");
  }
  if (NodeNet.isIPv6(normalized)) {
    const lower = normalized.toLowerCase();
    if (lower === "::1") return true;
    const parts = lower.split("::");
    if (parts.length === 1) {
      const groups = lower.split(":");
      if (groups.length !== 8) return false;
      return (
        groups.slice(0, 7).every((g) => /^0{1,4}$/.test(g)) && /^0{0,3}1$/.test(groups[7] ?? "")
      );
    }
    if (parts.length === 2) {
      const left = parts[0] ? parts[0].split(":") : [];
      const right = parts[1] ? parts[1].split(":") : [];
      if (left.length + right.length >= 8) return false;
      if (right.length === 0) return false;
      return (
        left.every((g) => /^0{1,4}$/.test(g)) &&
        right.slice(0, -1).every((g) => /^0{1,4}$/.test(g)) &&
        /^0{0,3}1$/.test(right[right.length - 1] ?? "")
      );
    }
  }
  return false;
}

export function readRemoteAddressFromRequest(
  request: HttpServerRequest.HttpServerRequest,
): string | undefined {
  const source = request.source;
  if (!source || typeof source !== "object") {
    return undefined;
  }
  const candidate = source as {
    readonly remoteAddress?: string | null;
    readonly socket?: {
      readonly remoteAddress?: string | null;
    };
  };
  const raw = candidate.socket?.remoteAddress ?? candidate.remoteAddress;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Verifies a request arrived over a real local TCP loopback socket without proxy forwarding
 * headers and with a loopback Host header. Never trusts the Host header alone.
 */
export function isLoopbackRequest(request: HttpServerRequest.HttpServerRequest): boolean {
  const peerAddress = readRemoteAddressFromRequest(request);
  if (!peerAddress || !isLoopbackIpAddress(peerAddress)) {
    return false;
  }
  const xff = request.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim().length > 0) {
    return false;
  }
  const forwarded = request.headers.forwarded;
  if (typeof forwarded === "string" && forwarded.trim().length > 0) {
    return false;
  }
  const url = requestUrl(request);
  const hostHeader = request.headers.host ?? "";
  const hostName = Option.isSome(url) ? url.value.hostname : hostHeader.replace(/:\d+$/, "");
  if (hostName.length > 0 && !isLocalLoopbackHost(hostName)) {
    return false;
  }
  return true;
}

export function parseBearerAuthorization(authHeader: string | undefined): string | null {
  if (typeof authHeader !== "string") return null;
  const match = /^bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) return null;
  const token = match[1]?.trim() ?? "";
  return token.length > 0 ? token : null;
}

export function parseSinceQueryParam(sinceParam: string | null): number | undefined {
  if (sinceParam === null) return undefined;
  const trimmed = sinceParam.trim();
  if (trimmed.length === 0 || !/^\d+$/u.test(trimmed)) return undefined;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

export function resolveRequestOrigin(
  request: HttpServerRequest.HttpServerRequest,
): string | undefined {
  const forwardedProtoRaw = request.headers["x-forwarded-proto"];
  const forwardedHostRaw = request.headers["x-forwarded-host"];
  const forwardedHost =
    typeof forwardedHostRaw === "string" ? forwardedHostRaw.split(",")[0]?.trim() : undefined;
  const hostHeader = typeof request.headers.host === "string" ? request.headers.host.trim() : "";
  const effectiveHost = forwardedHost || hostHeader;
  const parsedUrl = requestUrl(request);
  const forwardedProto =
    typeof forwardedProtoRaw === "string"
      ? forwardedProtoRaw.split(",")[0]?.trim().toLowerCase()
      : undefined;

  if (effectiveHost) {
    const scheme =
      forwardedProto === "https" || forwardedProto === "http"
        ? forwardedProto
        : Option.isSome(parsedUrl) && parsedUrl.value.protocol === "https:"
          ? "https"
          : "http";
    const normalized = normalizeHttpBaseUrl(`${scheme}://${effectiveHost}`);
    if (normalized) return normalized;
  }

  if (Option.isSome(parsedUrl)) {
    const normalized = normalizeHttpBaseUrl(parsedUrl.value.origin);
    if (normalized) return normalized;
  }
  return undefined;
}

const authenticateEchoRequest = Effect.fn("authenticateEchoRequest")(function* (
  request: HttpServerRequest.HttpServerRequest,
) {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* auth.authenticateHttpRequest(request);
  const requestOrigin = resolveRequestOrigin(request);
  const user: EchoAuthenticatedUser = {
    sessionId: session.sessionId,
    subject: session.subject,
    scopes: session.scopes,
    directLoopback:
      isLoopbackRequest(request) &&
      !request.headers["x-forwarded-host"] &&
      !request.headers["x-forwarded-proto"],
    ...(requestOrigin ? { requestOrigin } : {}),
  };
  return { ...user, proofKeyThumbprint: session.proofKeyThumbprint };
});

// A worker can discard its own execution credential without granting the
// workspace administrator rights on the machine. Never accept a target ID,
// cookie-only authentication, or browser-originated requests here.
const revokeSessionRoute = HttpRouter.add(
  "POST",
  "/api/echo/session/revoke",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (
      request.headers.origin !== undefined ||
      !parseBearerAuthorization(request.headers.authorization)
    )
      return HttpServerResponse.empty({ status: 403 });
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const result = yield* auth.authenticateHttpRequest(request).pipe(Effect.result);
    if (result._tag === "Failure" || result.success.method !== "bearer-access-token")
      return HttpServerResponse.empty({ status: 401 });
    const revoked = yield* auth.revokeSession(result.success.sessionId).pipe(Effect.result);
    return HttpServerResponse.jsonUnsafe(
      { revoked: revoked._tag === "Success" && revoked.success },
      {
        status: revoked._tag === "Failure" ? 503 : 200,
        headers: { "cache-control": "no-store" },
      },
    );
  }),
);

export function makeEchoRouterLayer(
  engine: OrchestrationEngine,
  sessions?: SessionStore.SessionStore["Service"],
) {
  const rpcRoute = HttpRouter.add(
    "POST",
    "/api/echo/rpc",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const authResult = yield* authenticateEchoRequest(request).pipe(Effect.result);
      if (authResult._tag === "Failure") {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, error: { code: "forbidden", reason: "Authentication required." } },
          { status: 401 },
        );
      }
      const user = authResult.success;

      // Browsers attach same-site cookies across ports. Require a JSON request
      // and the host's public origin for ambient credentials. Device clients
      // authenticate explicitly and send no cookies.
      const contentType = request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
      if (contentType !== "application/json") {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, error: { code: "invalid_input", reason: "Expected application/json." } },
          { status: 415 },
        );
      }
      const origin = request.headers.origin;
      if (
        request.headers.cookie !== undefined &&
        origin !== undefined &&
        origin !== user.requestOrigin &&
        !DESKTOP_RENDERER_ORIGINS.some((allowed) => allowed === origin)
      ) {
        return HttpServerResponse.jsonUnsafe(
          {
            ok: false,
            error: {
              code: "origin_mismatch",
              reason: "Workspace origin mismatch. Check the host URL and proxy settings.",
            },
          },
          { status: 403 },
        );
      }

      const bodyResult = yield* request.json.pipe(Effect.result);
      if (
        bodyResult._tag === "Failure" ||
        !bodyResult.success ||
        typeof bodyResult.success !== "object"
      ) {
        return HttpServerResponse.jsonUnsafe(
          {
            ok: false,
            error: { code: "invalid_input", reason: "Expected JSON body { method, payload }." },
          },
          { status: 400 },
        );
      }

      const raw = bodyResult.success as {
        readonly method?: string;
        readonly payload?: Record<string, unknown>;
      };
      if (!raw.method) {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, error: { code: "invalid_input", reason: "Missing RPC method." } },
          { status: 400 },
        );
      }

      const outcome = yield* Effect.tryPromise({
        try: () => engine.handleRpc(user, raw.method as EchoRpcMethod, raw.payload ?? {}),
        catch: (err): EchoRpcError =>
          isEchoRpcError(err)
            ? err
            : new EchoRpcError({
                code: "internal",
                reason: err instanceof Error ? err.message : String(err),
              }),
      }).pipe(Effect.result);

      if (outcome._tag === "Failure") {
        const err = outcome.failure;
        const status =
          err.code === "insufficient_scope" || err.code === "forbidden"
            ? 403
            : err.code === "not_found"
              ? 404
              : err.code === "conflict"
                ? 409
                : err.code === "unavailable"
                  ? 503
                  : err.code === "internal"
                    ? 500
                    : 400;
        return HttpServerResponse.jsonUnsafe(
          {
            ok: false,
            error: {
              code: err.code,
              reason: err.reason,
              ...(err.requiredScope === undefined ? {} : { requiredScope: err.requiredScope }),
            },
          },
          { status },
        );
      }

      return HttpServerResponse.jsonUnsafe(
        { ok: true, result: outcome.success },
        { status: 200, headers: { "cache-control": "no-store" } },
      );
    }),
  );

  const sseRoute = HttpRouter.add(
    "GET",
    "/api/echo/events",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const authResult = yield* authenticateEchoRequest(request).pipe(Effect.result);
      if (authResult._tag === "Failure") {
        return HttpServerResponse.text("Unauthorized", { status: 401 });
      }
      if (
        !authResult.success.scopes.includes(AuthOrchestrationReadScope) ||
        !engine.enrolment.deviceAuthorized(authResult.success.subject)
      ) {
        return HttpServerResponse.text("Forbidden: missing orchestration.read scope", {
          status: 403,
        });
      }

      const url = requestUrl(request);
      const sinceParam = Option.isSome(url) ? url.value.searchParams.get("since") : null;
      const epoch = Option.isSome(url) ? url.value.searchParams.get("epoch") : null;
      const sinceRev =
        epoch !== null && epoch !== engine.feed.epoch
          ? undefined
          : parseSinceQueryParam(sinceParam);

      const encoder = new TextEncoder();
      const formatEvent = (event: unknown) => encoder.encode(`data: ${JSON.stringify(event)}\n\n`);

      const stream = Stream.callback<Uint8Array>(
        (queue) =>
          Effect.gen(function* () {
            yield* Effect.acquireRelease(
              Effect.sync(() =>
                engine.feed.subscribe(
                  sinceRev,
                  () => engine.store.getSnapshot(),
                  (ev) => {
                    // End slow streams rather than retaining unbounded snapshots. A
                    // reconnect obtains a fresh snapshot or replays retained deltas.
                    if (!Queue.offerUnsafe(queue, formatEvent(ev))) Queue.endUnsafe(queue);
                  },
                ),
              ),
              (unsubscribe) => Effect.sync(unsubscribe),
            );

            yield* Effect.sync(() => {
              Queue.offerUnsafe(queue, encoder.encode(": keepalive\n\n"));
            }).pipe(Effect.repeat(Schedule.spaced(Duration.seconds(20))), Effect.forkScoped);
          }),
        { bufferSize: 512 },
      );

      const liveStream = sessions
        ? stream.pipe(
            Stream.interruptWhen(
              sessions
                .awaitInvalidation(
                  authResult.success.sessionId as AuthSessionId,
                  authResult.success.proofKeyThumbprint,
                )
                .pipe(Effect.ignore),
            ),
          )
        : stream;
      return HttpServerResponse.stream(liveStream, {
        status: 200,
        contentType: "text/event-stream; charset=utf-8",
        headers: {
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      });
    }),
  );

  const MCP_NO_STORE_HEADERS = { "cache-control": "no-store" } as const;

  const checkMcpAccess = (request: HttpServerRequest.HttpServerRequest) => {
    // Reject any browser-originated request on the loopback-only MCP endpoint (DNS rebinding / CSRF defense)
    if (request.headers.origin !== undefined) {
      return {
        ok: false as const,
        response: HttpServerResponse.jsonUnsafe(
          {
            jsonrpc: "2.0",
            id: null,
            error: {
              code: -32000,
              message: "Browser Origin headers are rejected on /api/echo/mcp.",
            },
          },
          { status: 403, headers: MCP_NO_STORE_HEADERS },
        ),
      };
    }

    const loopback = isLoopbackRequest(request);
    const bearerToken = parseBearerAuthorization(request.headers.authorization);
    const auth = engine.mcpServer.authenticateRequest({
      bearerToken,
      isLoopback: loopback,
    });
    if (!auth.ok) {
      return {
        ok: false as const,
        response: HttpServerResponse.jsonUnsafe(auth.response, {
          status: auth.status,
          headers:
            auth.status === 401
              ? { ...MCP_NO_STORE_HEADERS, "www-authenticate": "Bearer" }
              : MCP_NO_STORE_HEADERS,
        }),
      };
    }

    return { ok: true as const, loopback, bearerToken };
  };

  const mcpPostRoute = HttpRouter.add(
    "POST",
    "/api/echo/mcp",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const access = checkMcpAccess(request);
      if (!access.ok) {
        return access.response;
      }

      const bodyResult = yield* request.json.pipe(Effect.result);
      if (
        bodyResult._tag === "Failure" ||
        !bodyResult.success ||
        typeof bodyResult.success !== "object" ||
        Array.isArray(bodyResult.success) ||
        typeof (bodyResult.success as Record<string, unknown>).method !== "string"
      ) {
        return HttpServerResponse.jsonUnsafe(
          {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: "Invalid JSON-RPC payload." },
          },
          { status: 400, headers: MCP_NO_STORE_HEADERS },
        );
      }

      const rpcBody = bodyResult.success as unknown as McpJsonRpcRequest;
      const mcpOutcome = yield* Effect.tryPromise({
        try: () =>
          engine.mcpServer.handleRequest({
            bearerToken: access.bearerToken,
            isLoopback: access.loopback,
            body: rpcBody,
          }),
        catch: (err) => (err instanceof Error ? err.message : String(err)),
      }).pipe(Effect.result);

      if (mcpOutcome._tag === "Failure") {
        return HttpServerResponse.jsonUnsafe(
          {
            jsonrpc: "2.0",
            id: rpcBody.id ?? null,
            error: { code: -32603, message: mcpOutcome.failure },
          },
          { status: 500, headers: MCP_NO_STORE_HEADERS },
        );
      }

      const { status, response } = mcpOutcome.success;
      if (status === 202 && response === null) {
        return HttpServerResponse.empty({ status: 202, headers: MCP_NO_STORE_HEADERS });
      }
      return HttpServerResponse.jsonUnsafe(response, { status, headers: MCP_NO_STORE_HEADERS });
    }),
  );

  // MCP Streamable HTTP (2025-03-26 / 2025-06-18): explicitly answer GET with 405 Method Not Allowed
  // so T3's `GET *` SPA catch-all never returns `200 text/html` (index.html) to MCP clients probing SSE.
  const mcpGetRoute = HttpRouter.add(
    "GET",
    "/api/echo/mcp",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const access = checkMcpAccess(request);
      if (!access.ok) {
        return access.response;
      }
      return HttpServerResponse.empty({
        status: 405,
        headers: {
          allow: "POST, DELETE",
          ...MCP_NO_STORE_HEADERS,
        },
      });
    }),
  );

  // MCP Streamable HTTP session teardown: acknowledge DELETE cleanly on stateless endpoint.
  const mcpDeleteRoute = HttpRouter.add(
    "DELETE",
    "/api/echo/mcp",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const access = checkMcpAccess(request);
      if (!access.ok) {
        return access.response;
      }
      return HttpServerResponse.empty({ status: 204, headers: MCP_NO_STORE_HEADERS });
    }),
  );

  return Layer.mergeAll(
    revokeSessionRoute,
    rpcRoute,
    sseRoute,
    mcpPostRoute,
    mcpGetRoute,
    mcpDeleteRoute,
  );
}

/**
 * Mounts Echo's HTTP RPC, SSE sync feed, and loopback-only MCP routes into T3 Code's Master server.
 * Both roles expose self-revocation and scoped project file reads. Workers never open an Echo database.
 */
const roleRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const enabled = yield* Config.option(Config.String("ECHO_ENABLED")).pipe(
      Effect.orElseSucceed(() => Option.none<string>()),
    );
    if (Option.isSome(enabled) && enabled.value.trim() === "0") {
      return revokeSessionRoute;
    }
    const host = yield* makeEchoHostLive;
    const engine = yield* Effect.acquireRelease(
      Effect.sync(() => new OrchestrationEngine({ host })),
      (running) => Effect.sync(() => running.stop()),
    );
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        registerLegacyAssistance(engine.store.supervisedBrowserThreads(host.masterEnvironmentId)),
      ),
      (dispose) => Effect.sync(dispose),
    );
    yield* Effect.promise(() => engine.start());
    return makeEchoRouterLayer(engine, yield* SessionStore.SessionStore);
  }),
).pipe(Layer.provide(ProjectionStoreV2.layer));

export const layer = Layer.mergeAll(roleRoutes, projectFileRoute, supervisedStatusRoute);
