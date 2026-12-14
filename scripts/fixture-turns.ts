import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import { fixtureBearer, fixtureReviewProject, type launchFixture } from "./fixture-provider.ts";

/** Each automation run exercises actual RPCs against its disposable native server. */
export async function verifyFixtureTurns(
  fixture: ReturnType<typeof launchFixture>,
  baseUrl: string,
  cookie: string,
) {
  const { counters } = fixture;
  const before = { ...counters };
  let seq = 0;
  async function rpc<T>(method: string, args: Record<string, unknown> = {}) {
    const response = await fetch(baseUrl + "/api/echo/rpc", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        method,
        payload: method === "echo.sync.snapshot" ? {} : { ...args, mutationId: "a23_" + ++seq },
      }),
    });
    const data = (await response.json()) as { ok: boolean; result: T; error?: { reason?: string } };
    assert(data.ok, method + " failed. " + (data.error?.reason ?? response.status));
    fixture.assertIsolated();
    return data.result;
  }
  async function waitFor(check: () => boolean | Promise<boolean>, label: string) {
    const until = Date.now() + 40_000;
    while (Date.now() < until) {
      if (await check()) return;
      await delay(350);
      fixture.assertIsolated();
    }
    throw new Error(
      "Missing " + label + ". " + JSON.stringify(counters) + "\n" + fixture.logTail(),
    );
  }
  const { id: spaceId } = await rpc<{ id: string }>("echo.spaces.create", {
    name: "Offline verification",
    color: "#6366f1",
  });
  const goal = await rpc<{ id: string }>("echo.goals.create", {
    spaceId,
    title: "Verify offline provider containment",
    loopEnabled: true,
  });
  let actionId: string | undefined;
  await waitFor(async () => {
    const snapshot = await rpc<{ actions: Array<{ sourceRef: string; id: string }> }>(
      "echo.sync.snapshot",
    );
    actionId = snapshot.actions.find((action) => action.sourceRef === goal.id)?.id;
    return !!actionId && counters.wakes >= before.wakes + 2 && counters.retries > before.retries;
  }, "automatic Goal wake, bounded retry and follow-up Action");
  const clarification = await rpc<{ answer: string }>("echo.actions.askFirst", {
    actionId,
    question: "Which test is running?",
  });
  assert.equal(clarification.answer, "Fixture answer for the offline UI test.");
  await rpc("echo.orchestrator.send", { spaceId, message: "Verify direct native dispatch." });
  await waitFor(
    () =>
      counters.nativeTurns > before.nativeTurns && counters.clarifications > before.clarifications,
    "direct turn and clarification",
  );
  const project = await fixtureReviewProject(fixture.child);
  await rpc("echo.spaces.addMember", { spaceId, ...project });
  await rpc("echo.policy.update", {
    spaceId,
    patch: { reviewEnabled: true, reviewMaxRounds: 1, handleSmallThings: true },
  });
  const authorization = await fixtureBearer(
    fixture.child,
    join(fixture.home, "echo", "orchestrators", spaceId),
  );
  const result = await fetch(baseUrl + "/api/echo/mcp", {
    method: "POST",
    headers: { authorization, "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "echo_launch_thread",
        arguments: {
          ...project,
          purpose: "work",
          prompt: "Produce the offline review fixture change.",
          idempotencyKey: "offline-review-" + spaceId,
        },
      },
    }),
  });
  const launched = (await result.json()) as {
    result?: { isError?: boolean; structuredContent?: { outcome?: string } };
    error?: { message: string };
  };
  assert(
    result.ok && launched.result && !launched.result.isError,
    "Offline worker launch failed. " + (launched.error?.message ?? result.status),
  );
  assert(
    ["executed", "queued", "done"].includes(launched.result.structuredContent?.outcome ?? ""),
    "Worker was not started. Outcome " + launched.result.structuredContent?.outcome,
  );
  await waitFor(
    () => counters.reviews > before.reviews && counters.analyses > before.analyses,
    "automatic review and worker analysis",
  );
  // T3 may reuse the already verified adapter session for later threads,
  // especially after a restart. Require new turns even on that shared session.
  assert(counters.sessions > 0);
  assert(counters.requests >= before.requests + 6);
  fixture.assertIsolated();
  return spaceId;
}
