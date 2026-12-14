import { readVerifiedProjectFile } from "@echo/server";
import { AuthFilesystemReadScope, AuthOrchestrationReadScope, ProjectId } from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import * as ProjectService from "../project/ProjectService.ts";

const MAX_REQUEST_BYTES = 16 * 1024;
const headers = { "cache-control": "no-store" } as const;
const empty = (status: number) => HttpServerResponse.empty({ status, headers });
const unverifiable = () =>
  HttpServerResponse.jsonUnsafe(
    { status: "unverifiable", reason: "The project file could not be verified." },
    { headers },
  );

const decodeRequest = Schema.decodeUnknownEffect(
  Schema.Struct({
    projectId: ProjectId.check(Schema.isMaxLength(256)),
    workspaceRoot: Schema.NonEmptyString.check(Schema.isMaxLength(8192)),
    projectCreatedAt: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
    relativePath: Schema.NullOr(Schema.NonEmptyString.check(Schema.isMaxLength(512))),
  }),
  { onExcessProperty: "error" },
);

interface ProjectFileServices {
  readonly readFile: typeof readVerifiedProjectFile;
  readonly authenticateHttpRequest: EnvironmentAuth.EnvironmentAuth["Service"]["authenticateHttpRequest"];
  readonly getShell: ProjectService.ProjectService["Service"]["getShell"];
}

const authenticate = Effect.fn("Echo.authenticateProjectFileRead")(function* (
  auth: ProjectFileServices,
  request: HttpServerRequest.HttpServerRequest,
) {
  const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
  if (Option.isNone(session) || session.value.method !== "bearer-access-token") {
    return { denied: empty(401) } as const;
  }
  const { scopes, sessionId, subject } = session.value;
  if (!scopes.includes(AuthFilesystemReadScope) || !scopes.includes(AuthOrchestrationReadScope)) {
    return { denied: empty(403) } as const;
  }
  return { sessionId, subject } as const;
});

// getById can persist discovered folders. getShell reads the active project
// without synchronizing it, and excludes deleted projects at the store.
const activeProject = Effect.fn("Echo.activeFileProject")(function* (
  projects: ProjectFileServices,
  projectId: ProjectId,
  workspaceRoot: string,
) {
  const result = yield* projects.getShell(projectId).pipe(Effect.option);
  return Option.filter(
    Option.flatten(result),
    (project) =>
      project.id === projectId &&
      project.archivedAt == null &&
      project.workspaceRoot === workspaceRoot,
  );
});

/** Workers have no Echo database. Use the root from T3 and treat the caller's
 * root only as a precondition. */
export function makeProjectFileRoute(services: ProjectFileServices) {
  return HttpRouter.add(
    "POST",
    "/api/echo/project-file",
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
      const { projectId, workspaceRoot, relativePath } = body.value;
      const project = yield* activeProject(services, projectId, workspaceRoot);
      if (Option.isNone(project) || project.value.createdAt !== body.value.projectCreatedAt)
        return unverifiable();
      // Probe the active credential and Project without looking up any files.
      if (relativePath === null)
        return HttpServerResponse.jsonUnsafe({ status: "supported" }, { headers });

      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const home = yield* Config.option(Config.String("ECHO_HOME")).pipe(Effect.option);
      if (Option.isNone(home)) return unverifiable();
      const echoHome =
        Option.getOrUndefined(home.value)?.trim() || path.join(config.stateDir, "echo");
      // Protect T3's internal state and secrets as well as a custom Echo home.
      // The verified reader also denies POSIX descriptor aliases and links.
      const protectedRoots = [config.stateDir, config.secretsDir, echoHome];

      const result = yield* Effect.tryPromise({
        try: () => services.readFile(project.value.workspaceRoot, relativePath, protectedRoots),
        catch: () => unverifiable(),
      }).pipe(Effect.result);
      if (result._tag === "Failure") return result.failure;

      // Do not return bytes after the project moved, was archived, or the session lost access.
      const current = yield* activeProject(services, projectId, workspaceRoot);
      if (Option.isNone(current) || current.value.createdAt !== project.value.createdAt)
        return unverifiable();
      const verified = yield* authenticate(services, request);
      if ("denied" in verified) return verified.denied;
      if (verified.sessionId !== caller.sessionId || verified.subject !== caller.subject)
        return empty(403);
      return HttpServerResponse.jsonUnsafe(result.success, { headers });
    }),
  );
}

export const projectFileRoute = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const projects = yield* ProjectService.ProjectService;
    return makeProjectFileRoute({
      authenticateHttpRequest: auth.authenticateHttpRequest,
      getShell: projects.getShell,
      readFile: readVerifiedProjectFile,
    });
  }),
);
