import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  AuthSessionId,
  ProjectId,
  type OrchestrationProjectShell,
} from "@t3tools/contracts";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpRouter } from "effect/http";
import { describe, expect, it } from "vite-plus/test";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { makeProjectFileRoute } from "./projectFileRoute.ts";

const user: EnvironmentAuth.AuthenticatedSession = {
  sessionId: AuthSessionId.make("worker"),
  subject: "paired-worker",
  method: "bearer-access-token",
  scopes: [AuthOrchestrationReadScope, AuthFilesystemReadScope],
};
const project: OrchestrationProjectShell = {
  id: ProjectId.make("project-a"),
  title: "Test",
  workspaceRoot: "/project-a",
  scripts: [],
  defaultModelSelection: null,
  createdAt: "2026-03-16T08:00:00.000Z",
  updatedAt: "2026-03-16T08:00:00.000Z",
};

const input = {
  projectId: project.id,
  projectCreatedAt: project.createdAt,
  workspaceRoot: project.workspaceRoot,
  relativePath: "src/index.ts",
};
type Reader = Parameters<typeof makeProjectFileRoute>[0]["readFile"];

function setup() {
  const calls: Parameters<Reader>[] = [];
  const state: {
    session: EnvironmentAuth.AuthenticatedSession | null;
    project: OrchestrationProjectShell | null;
    read: Reader;
  } = {
    session: user,
    project,
    read: async () => ({ status: "available", contents: "file contents" }),
  };

  const routes = Layer.mergeAll(
    makeProjectFileRoute({
      readFile: (...args) => {
        calls.push(args);
        return state.read(...args);
      },
      authenticateHttpRequest: () =>
        state.session
          ? Effect.succeed(state.session)
          : Effect.fail(new EnvironmentAuth.ServerAuthInvalidCredentialError({})),
      getShell: (id) =>
        Effect.succeed(state.project?.id === id ? Option.some(state.project) : Option.none()),
    }),
    ServerConfig.layerTest(".", { prefix: "echo-file-route-" }).pipe(
      Layer.provideMerge(NodeServices.layer),
    ),
    ConfigProvider.layer(ConfigProvider.fromEnv({ env: { ECHO_HOME: "/echo-data" } })),
  );
  const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
  function post(headers: Record<string, string> = {}, body = JSON.stringify(input)) {
    return handler(
      new Request("http://machine.local/api/echo/project-file", {
        method: "POST",
        headers: { authorization: "Bearer mock", "content-type": "application/json", ...headers },
        body,
      }),
    );
  }
  return { calls, state, post, dispose };
}

describe("project file route", () => {
  it("uses the active native project root, protects server state, and disables response caching", async ({
    onTestFinished,
  }) => {
    const { calls, post, dispose, state } = setup();
    onTestFinished(dispose);
    const response = await post();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ status: "available", contents: "file contents" });
    expect(calls).toEqual([
      [
        project.workspaceRoot,
        input.relativePath,
        [
          expect.stringMatching(/[\\/]userdata$/),
          expect.stringMatching(/[\\/]userdata[\\/]secrets$/),
          "/echo-data",
        ],
      ],
    ]);
    state.read = async () => ({ status: "absent", reason: "Missing file." });
    expect(await (await post()).json()).toEqual({ status: "absent", reason: "Missing file." });
  });

  it("probes only the named project lifetime without reading a file", async ({
    onTestFinished,
  }) => {
    const { calls, post, dispose } = setup();
    onTestFinished(dispose);
    const probe = { ...input, relativePath: null };
    expect(await (await post({}, JSON.stringify(probe))).json()).toEqual({ status: "supported" });
    expect(
      await (await post({}, JSON.stringify({ ...probe, projectCreatedAt: "other" }))).json(),
    ).toMatchObject({ status: "unverifiable" });
    expect(calls).toHaveLength(0);
  });

  it("requires a non-browser bearer session with both native read scopes", async ({
    onTestFinished,
  }) => {
    const { calls, post, dispose, state } = setup();
    onTestFinished(dispose);
    expect((await post({ authorization: "" })).status).toBe(401);
    expect((await post({ origin: "http://machine.local" })).status).toBe(403);
    expect((await post({ cookie: "session=test" })).status).toBe(403);
    state.session = { ...user, method: "browser-session-cookie" };
    expect((await post()).status).toBe(401);
    state.session = null;
    expect((await post()).status).toBe(401);
    for (const scope of user.scopes) {
      state.session = { ...user, scopes: [scope] };
      expect((await post()).status).toBe(403);
    }
    expect(calls).toHaveLength(0);
  });

  it("rejects malformed or oversized requests before the file reader runs", async ({
    onTestFinished,
  }) => {
    const { calls, post, dispose } = setup();
    onTestFinished(dispose);
    expect((await post({ "content-type": "text/plain" })).status).toBe(415);
    expect((await post({ "content-length": "50000" })).status).toBe(413);
    for (const body of [
      "{",
      "null",
      JSON.stringify({ ...input, extra: true }),
      JSON.stringify({ ...input, relativePath: "" }),
    ]) {
      expect((await post({}, body)).status).toBe(400);
    }
    expect(calls).toHaveLength(0);
  });

  it("rejects missing, archived and redirected projects without exposing the current location", async ({
    onTestFinished,
  }) => {
    const { calls, post, dispose, state } = setup();
    onTestFinished(dispose);
    for (const changed of [
      null,
      { ...project, archivedAt: project.updatedAt },
      { ...project, workspaceRoot: "/private-project" },
    ]) {
      state.project = changed;
      const response = await post();
      expect(response.status).toBe(200);
      const result = await response.json();
      expect(result).toMatchObject({ status: "unverifiable" });
      expect(JSON.stringify(result)).not.toContain("/private-project");
    }
    expect(calls).toHaveLength(0);
  });

  it("suppresses bytes if access or project identity changes while a read is in flight", async ({
    onTestFinished,
  }) => {
    const { post, dispose, state } = setup();
    onTestFinished(dispose);
    state.read = async () => {
      state.session = null;
      return { status: "available", contents: "sensitive" };
    };
    const denied = await post();
    expect(denied.status).toBe(401);
    expect(await denied.text()).toBe("");
    state.session = user;
    state.read = async () => {
      state.project = { ...project, createdAt: "2026-03-16T09:00:00.000Z" };
      return { status: "available", contents: "sensitive" };
    };
    const moved = await post();
    expect(await moved.text()).not.toContain("sensitive");
  });

  it("does not echo native reader failures or paths", async ({ onTestFinished }) => {
    const { post, dispose, state } = setup();
    onTestFinished(dispose);
    state.read = async () => {
      throw new Error("Cannot open /private/file");
    };
    const response = await post();
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain("/private/file");
  });
});
