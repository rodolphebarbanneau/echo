import { expect, it, vi } from "vite-plus/test";
import {
  ECHO_RPC_METHODS as rpc,
  goalReview,
  verificationTarget,
  type EchoRpcMethod,
  type EnvironmentId,
  type GoalCheck,
  type ProjectId,
} from "@echo/contracts";
import {
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthTerminalOperateScope,
} from "@t3tools/contracts";
import { createMcpHarness } from "../mcp/mcp.fixture.ts";
import type { EchoAuthenticatedUser } from "../host/EchoHost.ts";

const user: EchoAuthenticatedUser = {
  sessionId: "test",
  subject: "test",
  scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope, AuthTerminalOperateScope],
};
async function setup() {
  const { engine } = createMcpHarness();
  await engine.start();
  const { store } = engine;
  const checkFileExists = vi.spyOn(engine.gateway, "checkFileExists");
  const enqueueWake = vi
    .spyOn(engine.wakeDispatcher, "enqueueWake")
    .mockImplementation(() => undefined);
  const actor = "test";
  const space = store.createSpace({ actor, name: "Docs", color: "#123" });
  const goal = store.goals.createGoal({
    actor,
    spaceId: space.id,
    title: "Review",
    loopEnabled: true,
  });
  const environmentId = "env_master" as EnvironmentId;
  const projectId = "guide" as ProjectId;
  store.addSpaceProject(actor, space.id, environmentId, projectId);
  const add = (decider: GoalCheck["decider"] = "echo") =>
    store.goals.createCheck({
      actor,
      goalId: goal.id,
      text: "Guide",
      decider,
      verifierConfig: { kind: "file_exists", environmentId, projectId, relativePath: "guide.md" },
    });
  let id = 0;
  const call = (method: EchoRpcMethod, payload: Record<string, unknown> = {}) =>
    engine.handleRpc(user, method, { goalId: goal.id, mutationId: "verify-" + ++id, ...payload });
  return { engine, store, call, add, goal, space, checkFileExists, enqueueWake };
}

it("reports ineligible and edited checks before running a verifier and retains old evidence on an outage", async () => {
  const { store, call, add, goal, checkFileExists } = await setup();
  const check = add();
  const verify = () => call(rpc.checksVerifyNow, { checkId: check.id });
  await call(rpc.goalsUpdate, { status: "paused" });
  expect(await verify()).toMatchObject({
    verification: { outcome: "goal_paused", evidenceChanged: false },
    lastVerifiedAt: null,
  });
  await call(rpc.goalsUpdate, { status: "active" });
  store.goals.updateCheck("user", "user", check.id, { expectedProof: "Signed copy" });
  expect(
    await call(rpc.checksVerifyNow, {
      checkId: check.id,
      expectedTarget: verificationTarget(check),
    }),
  ).toMatchObject({ verification: { outcome: "stale" } });
  expect(checkFileExists).not.toHaveBeenCalled();
  expect(await verify()).toMatchObject({
    verification: { outcome: "passed", evidenceChanged: true },
    met: true,
  });
  const saved = store.goals.getCheck(check.id);
  checkFileExists.mockRejectedValueOnce(new Error("offline"));
  expect(await verify()).toMatchObject({
    verification: { outcome: "unavailable", evidenceChanged: false },
    met: true,
  });
  expect(store.goals.getCheck(check.id)).toEqual(saved);
  checkFileExists.mockResolvedValueOnce(false);
  expect(await verify()).toMatchObject({
    verification: { outcome: "failed", evidenceChanged: true },
    met: false,
  });
  expect(store.goals.getGoal(goal.id)?.status).toBe("active");
});

it("reports a passing verifier separately from a human verdict, a hold and missing approval", async () => {
  const { store, call, add, goal, checkFileExists } = await setup();
  const human = add("human");
  const held = add();
  await call(rpc.checksMarkUnmet, { checkId: held.id });
  for (const check of [human, held]) {
    expect(await call(rpc.checksVerifyNow, { checkId: check.id })).toMatchObject({
      met: false,
      verification: { outcome: "passed", evidenceChanged: false },
    });
  }
  const command = store.goals.createCheck({
    actor: "test",
    goalId: goal.id,
    text: "Review",
    decider: "echo",
    verifierConfig: {
      kind: "command",
      environmentId: "env_master" as EnvironmentId,
      projectId: "guide" as ProjectId,
      mode: "shell",
      command: "npm test",
      timeoutMs: 5000,
    },
  });
  expect(await call(rpc.checksVerifyNow, { checkId: command.id })).toMatchObject({
    verification: { outcome: "unapproved" },
    lastVerifiedAt: null,
  });
  expect(checkFileExists).toHaveBeenCalledTimes(2);
});

it("distinguishes a requested wake from completion during verification and a concurrent pause", async () => {
  const { store, call, goal, add, checkFileExists, enqueueWake } = await setup();
  expect(await call(rpc.goalsRunLoopNow)).toEqual({
    triggered: true,
    goalStatus: "active",
    outcome: "requested",
  });
  const check = add();
  checkFileExists.mockImplementationOnce(async () => {
    store.goals.updateGoal("reviewer", goal.id, { status: "paused" });
    return true;
  });
  expect(await call(rpc.goalsRunLoopNow)).toEqual({
    triggered: false,
    goalStatus: "paused",
    outcome: "goal_paused",
  });
  expect(store.goals.getCheck(check.id)?.lastVerifiedAt).toBeNull();
  store.goals.updateGoal("reviewer", goal.id, { status: "active" });
  expect(await call(rpc.goalsRunLoopNow)).toEqual({
    triggered: false,
    goalStatus: "achieved",
    outcome: "achieved_during_verification",
  });
  expect(enqueueWake).toHaveBeenCalledTimes(1);
});

it("rejects stale completion and rule previews while preserving user overrides and paused reconciliation", async () => {
  const { store, call, add, goal } = await setup();
  const empty = goalReview(goal, []);
  const check = add();
  for (const method of [rpc.goalsAchieve, rpc.goalsUpdate]) {
    await expect(
      call(method, { expectedReview: empty, closeMode: "standing" }),
    ).rejects.toMatchObject({ code: "conflict" });
  }
  const current = goalReview(goal, [check]);
  expect(await call(rpc.goalsAchieve, { expectedReview: current })).toMatchObject({
    status: "achieved",
    closeMode: "all_checks",
  });
  expect(store.goals.getCheck(check.id)).toEqual(check);
  expect(await call(rpc.goalsUpdate, { closeMode: "standing" })).toMatchObject({
    status: "active",
  });
  await expect(call(rpc.goalsAchieve)).rejects.toMatchObject({ code: "conflict" });
  await call(rpc.goalsUpdate, { status: "paused", closeMode: "all_checks" });
  await call(rpc.checksMarkMet, { checkId: check.id });
  expect(store.goals.getGoal(goal.id)?.status).toBe("paused");
  expect(await call(rpc.goalsUpdate, { status: "active" })).toMatchObject({ status: "achieved" });
});

it.each(["automation_paused", "loop_disabled", "space_inactive", "goal_deleted"] as const)(
  "rechecks %s before requesting a run",
  async (reason) => {
    const { engine, store, call, goal, space, add, checkFileExists, enqueueWake } = await setup();
    add("human");
    checkFileExists.mockImplementationOnce(async () => {
      if (reason === "automation_paused") store.setAutomationPause("reviewer", "paused");
      else if (reason === "loop_disabled")
        store.goals.updateGoal("reviewer", goal.id, { loopEnabled: false });
      else if (reason === "space_inactive")
        store.updateSpace("reviewer", space.id, { status: "archived" });
      else store.goals.deleteGoal("reviewer", goal.id);
      return false;
    });
    const count = engine.metrics.wakesEnqueued;
    expect(await call(rpc.goalsRunLoopNow)).toMatchObject({ triggered: false, outcome: reason });
    expect(enqueueWake).not.toHaveBeenCalled();
    expect(engine.metrics.wakesEnqueued).toBe(count);
  },
);

it("returns typed pauses, removed targets and definitive failures without erasing a manual attestation", async () => {
  const { store, space, call, add, checkFileExists } = await setup();
  const check = add("human");
  const verify = () => call(rpc.checksVerifyNow, { checkId: check.id });
  store.setAutomationPause("reviewer", "pause");
  expect(await verify()).toMatchObject({ verification: { outcome: "paused" } });
  store.setAutomationPause("reviewer", null);
  store.updateSpace("reviewer", space.id, { status: "archived" });
  expect(await verify()).toMatchObject({ verification: { outcome: "space_inactive" } });
  store.updateSpace("reviewer", space.id, { status: "active" });
  expect(checkFileExists).not.toHaveBeenCalled();
  await call(rpc.checksMarkMet, { checkId: check.id, proofText: "Reviewed by hand" });
  checkFileExists.mockResolvedValueOnce(false);
  expect(await verify()).toMatchObject({
    verification: { outcome: "failed" },
    met: true,
    proofKind: "attestation",
    proofText: "Reviewed by hand",
  });
  await call(rpc.checksRemove, { checkId: check.id });
  expect(await verify()).toMatchObject({ verification: { outcome: "stale" } });
  expect(checkFileExists).toHaveBeenCalledTimes(1);
});
