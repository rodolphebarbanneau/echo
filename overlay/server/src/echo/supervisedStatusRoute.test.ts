import { supervisedBrowserThreadId, type AssistanceBrowserStatus } from "@echo/server";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  AuthSessionId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { HttpRouter } from "effect/http";
import { describe, expect, it } from "vite-plus/test";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { makeSupervisedStatusRoute } from "./supervisedStatusRoute.ts";

const helperThreadId = ThreadId.make(supervisedBrowserThreadId("inspect-helper"));
const ordinaryThreadId = ThreadId.make("ordinary-thread");

const callerSession: EnvironmentAuth.AuthenticatedSession = {
  sessionId: AuthSessionId.make("worker"),
  subject: "paired-worker",
  method: "bearer-access-token",
  scopes: [AuthOrchestrationReadScope],
};

const sampleStatus: AssistanceBrowserStatus = {
  state: "paused",
  visible: false,
  tabLabels: ["tab_3"],
  controlOwner: "agent",
  checkedAt: "2026-04-01T12:00:00.000Z",
};

function setup() {
  const reads: string[] = [];
  const state: {
    session: EnvironmentAuth.AuthenticatedSession | null;
    status: AssistanceBrowserStatus;
  } = {
    session: callerSession,
    status: sampleStatus,
  };

  const routes = makeSupervisedStatusRoute({
    authenticateHttpRequest: () =>
      state.session
        ? Effect.succeed(state.session)
        : Effect.fail(new EnvironmentAuth.ServerAuthInvalidCredentialError({})),
    readStatus: (threadId) => {
      reads.push(threadId);
      return state.status;
    },
  });

  const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });

  function post(
    headers: Record<string, string> = {},
    body = JSON.stringify({ threadId: helperThreadId }),
  ) {
    return handler(
      new Request("http://machine.local/api/echo/supervised-browser-status", {
        method: "POST",
        headers: {
          authorization: "Bearer mock",
          "content-type": "application/json",
          ...headers,
        },
        body,
      }),
    );
  }

  return { reads, state, post, dispose };
}

describe("supervised status route", () => {
  it("returns supervised viewer status with no-store caching for bearer orchestration:read callers", async ({
    onTestFinished,
  }) => {
    const { reads, post, dispose } = setup();
    onTestFinished(dispose);

    const response = await post();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(sampleStatus);
    expect(reads).toEqual([helperThreadId]);
  });

  it("refuses ordinary non-supervised threads without inspecting tabs", async ({
    onTestFinished,
  }) => {
    const { reads, post, dispose } = setup();
    onTestFinished(dispose);

    const response = await post({}, JSON.stringify({ threadId: ordinaryThreadId }));
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(reads).toEqual([]);
  });

  it("requires a non-browser bearer session with orchestration:read scope", async ({
    onTestFinished,
  }) => {
    const { reads, post, dispose, state } = setup();
    onTestFinished(dispose);

    expect((await post({ authorization: "" })).status).toBe(401);
    expect((await post({ origin: "http://machine.local" })).status).toBe(403);
    expect((await post({ cookie: "session=test" })).status).toBe(403);

    state.session = { ...callerSession, method: "browser-session-cookie" };
    expect((await post()).status).toBe(401);

    state.session = null;
    expect((await post()).status).toBe(401);

    state.session = { ...callerSession, scopes: [AuthFilesystemReadScope] };
    expect((await post()).status).toBe(403);

    expect(reads).toEqual([]);
  });

  it("rejects malformed, oversized, or excess-property requests before inspecting tabs", async ({
    onTestFinished,
  }) => {
    const { reads, post, dispose } = setup();
    onTestFinished(dispose);

    expect((await post({ "content-type": "text/plain" })).status).toBe(415);
    expect((await post({ "content-length": "50000" })).status).toBe(413);
    for (const body of [
      "{",
      "null",
      JSON.stringify({ threadId: "" }),
      JSON.stringify({ threadId: helperThreadId, extra: true }),
    ]) {
      expect((await post({}, body)).status).toBe(400);
    }
    expect(reads).toEqual([]);
  });
});
