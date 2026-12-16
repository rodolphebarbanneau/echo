import { AuthOrchestrationReadScope, ThreadId } from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { readLiveSupervisedBrowserStatus, supervised } from "./integration/supervisedPreview.ts";

const MAX_REQUEST_BYTES = 4 * 1024;
const headers = { "cache-control": "no-store" } as const;
const empty = (status: number) => HttpServerResponse.empty({ status, headers });

const decodeRequest = Schema.decodeUnknownEffect(
  Schema.Struct({
    threadId: ThreadId.check(Schema.isMaxLength(256)),
  }),
  { onExcessProperty: "error" },
);

interface SupervisedStatusServices {
  readonly authenticateHttpRequest: EnvironmentAuth.EnvironmentAuth["Service"]["authenticateHttpRequest"];
  readonly isSupervised?: (threadId: string) => boolean;
  readonly readStatus?: typeof readLiveSupervisedBrowserStatus;
}

const authenticate = Effect.fn("Echo.authenticateSupervisedStatus")(function* (
  auth: SupervisedStatusServices,
  request: HttpServerRequest.HttpServerRequest,
) {
  const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
  if (Option.isNone(session) || session.value.method !== "bearer-access-token") {
    return { denied: empty(401) } as const;
  }
  if (!session.value.scopes.includes(AuthOrchestrationReadScope)) {
    return { denied: empty(403) } as const;
  }
  return { ok: true } as const;
});

/** Scoped bearer-only viewer status endpoint for supervised browser helpers.
 * Uses existing orchestration:read access and refuses ordinary threads. */
export function makeSupervisedStatusRoute(services: SupervisedStatusServices) {
  const isSupervised = services.isSupervised ?? supervised;
  const readStatus = services.readStatus ?? readLiveSupervisedBrowserStatus;
  return HttpRouter.add(
    "POST",
    "/api/echo/supervised-browser-status",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (request.headers.origin !== undefined || request.headers.cookie !== undefined)
        return empty(403);
      if (!EnvironmentAuth.parseBearerToken(request)) return empty(401);
      const caller = yield* authenticate(services, request);
      if ("denied" in caller) return caller.denied;
      if (
        request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json"
      ) {
        return empty(415);
      }
      if (Number(request.headers["content-length"] ?? "0") > MAX_REQUEST_BYTES) return empty(413);
      const body = yield* request.json.pipe(
        Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(MAX_REQUEST_BYTES)),
        Effect.flatMap(decodeRequest),
        Effect.option,
      );
      if (Option.isNone(body)) return empty(400);
      const { threadId } = body.value;
      if (!isSupervised(threadId)) return empty(403);
      return HttpServerResponse.jsonUnsafe(readStatus(threadId), { headers });
    }),
  );
}

export const supervisedStatusRoute = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    return makeSupervisedStatusRoute({
      authenticateHttpRequest: auth.authenticateHttpRequest,
    });
  }),
);
