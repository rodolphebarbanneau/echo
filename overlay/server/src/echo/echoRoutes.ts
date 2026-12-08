import {
  type EchoRpcMethod,
  EchoRpcError,
} from "@echo/contracts";
import { AuthOrchestrationReadScope } from "@t3tools/contracts";
import {
  EchoEngine,
  type EchoAuthenticatedUser,
  type McpJsonRpcRequest,
} from "@echo/server";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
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
import { requestUrl } from "../requestUrl.ts";
import { makeEchoHostLive } from "./EchoHostLive.ts";

function isLoopbackRequest(request: HttpServerRequest.HttpServerRequest): boolean {
  const url = requestUrl(request);
  const hostHeader = request.headers.host ?? "";
  const hostName = Option.isSome(url)
    ? url.value.hostname
    : hostHeader.replace(/:\d+$/, "");
  const forwarded = request.headers["x-forwarded-for"];
  if (forwarded && forwarded.trim().length > 0) {
    return false;
  }
  return isLocalLoopbackHost(hostName);
}

const authenticateEchoRequest = Effect.fn("authenticateEchoRequest")(function* (
  request: HttpServerRequest.HttpServerRequest,
) {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* auth.authenticateHttpRequest(request);
  const user: EchoAuthenticatedUser = {
    sessionId: session.sessionId,
    subject: session.subject,
    scopes: session.scopes,
  };
  return user;
});

function makeEchoRouterLayer(engine: EchoEngine) {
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

      const bodyResult = yield* request.json.pipe(Effect.result);
      if (bodyResult._tag === "Failure" || !bodyResult.success || typeof bodyResult.success !== "object") {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, error: { code: "invalid_input", reason: "Expected JSON body { method, payload }." } },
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
          Schema.is(EchoRpcError)(err)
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

      return HttpServerResponse.jsonUnsafe({ ok: true, result: outcome.success }, { status: 200 });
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
      if (!authResult.success.scopes.includes(AuthOrchestrationReadScope)) {
        return HttpServerResponse.text("Forbidden: missing orchestration.read scope", { status: 403 });
      }

      const url = requestUrl(request);
      const sinceParam = Option.isSome(url) ? url.value.searchParams.get("since") : null;
      const parsedSince = sinceParam !== null ? Number(sinceParam) : NaN;
      const sinceRev = Number.isFinite(parsedSince) && parsedSince >= 0 ? parsedSince : undefined;

      const encoder = new TextEncoder();
      const formatEvent = (event: unknown) =>
        encoder.encode(`data: ${JSON.stringify(event)}\n\n`);

      const stream = Stream.callback<Uint8Array>((queue) =>
        Effect.gen(function* () {
          yield* Effect.acquireRelease(
            Effect.sync(() =>
              engine.feed.subscribe(
                sinceRev,
                () => engine.store.getSnapshot(),
                (ev) => {
                  Queue.offerUnsafe(queue, formatEvent(ev));
                },
              ),
            ),
            (unsubscribe) => Effect.sync(unsubscribe),
          );

          yield* Effect.sync(() => {
            Queue.offerUnsafe(queue, encoder.encode(": keepalive\n\n"));
          }).pipe(
            Effect.repeat(Schedule.spaced(Duration.seconds(20))),
            Effect.forkScoped,
          );
        }),
      );

      return HttpServerResponse.stream(stream, {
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

  const mcpRoute = HttpRouter.add(
    "POST",
    "/api/echo/mcp",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const loopback = isLoopbackRequest(request);
      const authHeader = request.headers.authorization ?? "";
      const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;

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
          { status: 400 },
        );
      }

      const { status, response } = yield* Effect.promise(() =>
        engine.mcpServer.handleRequest({
          bearerToken,
          isLoopback: loopback,
          body: bodyResult.success as unknown as McpJsonRpcRequest,
        }),
      );

      return HttpServerResponse.jsonUnsafe(response, { status });
    }),
  );

  return Layer.mergeAll(rpcRoute, sseRoute, mcpRoute);
}

/**
 * Mounts Echo's HTTP RPC, SSE sync feed, and loopback-only MCP routes into T3 Code's Master server.
 */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const host = yield* makeEchoHostLive;
    const engine = new EchoEngine({ host });
    yield* Effect.acquireRelease(
      Effect.promise(() => engine.start()),
      () => Effect.sync(() => engine.stop()),
    );
    return makeEchoRouterLayer(engine);
  }),
);
