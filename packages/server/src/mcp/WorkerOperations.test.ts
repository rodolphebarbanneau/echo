import { describe, expect, it, vi } from "vite-plus/test";
import type { EnvironmentId, ProjectId, ThreadId } from "@echo/contracts";
import { AutomationPausedError } from "../AutomationDispatches.ts";
import { createMcpHarness } from "./mcp.fixture.ts";

async function setup() {
  const { engine, executed } = createMcpHarness();
  await engine.start();
  const space = engine.store.createSpace({ actor: "test", name: "One", color: "#fff" });
  const environmentId = "env_master" as EnvironmentId;
  const projectId = "repo" as ProjectId;
  engine.store.addSpaceProject("test", space.id, environmentId, projectId);
  const binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(space.id);
  const merge = (overrides: Record<string, unknown> = {}) =>
    engine.mcpServer.callTool(binding, "echo_merge_pr", {
      idempotencyKey: "merge-once",
      environmentId,
      projectId,
      pullRequestNumber: 8,
      expectedHeadSha: "abc123",
      targetBranch: "main",
      method: "squash",
      ...overrides,
    });
  const launch = (prompt = "Inspect the failing check") =>
    engine.mcpServer.callTool(binding, "echo_launch_thread", {
      environmentId,
      projectId,
      prompt,
      purpose: "work",
      idempotencyKey: "launch-once",
    });
  return { engine, executed, binding, spaceId: space.id, environmentId, merge, launch };
}

describe("worker operation reservations", () => {
  it("releases an automatic launch paused before submission and executes once after resume", async () => {
    const { engine, executed, spaceId, launch } = await setup();
    engine.store.updatePolicy("test", spaceId, { handleSmallThings: true });
    vi.spyOn(engine.gateway, "executeEffect").mockImplementationOnce(async () => {
      engine.store.setAutomationPause("user", "hold");
      throw new AutomationPausedError({ message: "Automation is paused." });
    });
    await expect(launch()).rejects.toThrow("Automation is paused.");
    await expect(launch()).rejects.toThrow(/paused/);
    expect(executed).toHaveLength(0);
    engine.store.setAutomationPause("user", null);
    const result = await launch();
    expect(result).toMatchObject({ outcome: "executed" });
    expect(await launch()).toEqual(result);
    expect(executed).toHaveLength(1);
  });

  it("preserves a paused queued receipt until an explicit retry can replace it", async () => {
    const { engine, executed, spaceId, binding, launch } = await setup();
    engine.store.updatePolicy("test", spaceId, { handleSmallThings: true });
    const setupPending = Promise.withResolvers<never>();
    vi.spyOn(engine.gateway, "executeEffect").mockReturnValueOnce(setupPending.promise);
    const queued = (await launch()) as { operationId: string };
    expect(queued).toMatchObject({ outcome: "queued" });
    engine.store.setAutomationPause("user", "hold");
    setupPending.reject(new AutomationPausedError({ message: "Automation is paused." }));
    await expect
      .poll(() =>
        engine.mcpServer.callTool(binding, "echo_read_operation", {
          operationId: queued.operationId,
        }),
      )
      .toMatchObject({ state: "failed", result: { reason: "Automation is paused." } });
    expect(executed).toHaveLength(0);
    engine.store.setAutomationPause("user", null);
    const result = await launch("Inspect the updated check");
    expect(result).toMatchObject({ outcome: "executed", effectId: queued.operationId });
    expect(await launch("Inspect the updated check")).toEqual(result);
    expect(executed).toHaveLength(1);
  });

  it("never infers pre-send cancellation from a transport error or a simultaneous pause", async () => {
    const { engine, spaceId, launch } = await setup();
    engine.store.updatePolicy("test", spaceId, { handleSmallThings: true });
    const calls = vi.spyOn(engine.gateway, "executeEffect").mockImplementationOnce(async () => {
      engine.store.setAutomationPause("user", "hold");
      throw new Error("Automation is paused.");
    });
    const result = await launch();
    expect(result).toMatchObject({ outcome: "unknown" });
    engine.store.setAutomationPause("user", null);
    expect(await launch()).toEqual(result);
    await expect(launch("Different")).rejects.toThrow(/different request/);
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it("allows correcting validation errors and retrying an unavailable PR before the effect exists", async () => {
    const { engine, executed, merge } = await setup();
    const read = vi
      .spyOn(engine.gateway, "readPullRequest")
      .mockRejectedValueOnce(new Error("offline"));
    const db = engine.database.db;
    await expect(merge({ expectedHeadSha: "" })).rejects.toThrow(/expectedHeadSha/);
    expect(read).not.toHaveBeenCalled();
    await expect(merge()).rejects.toThrow(/pull request could not be verified/);
    expect(db.prepare("SELECT id FROM worker_operation").all()).toEqual([]);
    expect(db.prepare("SELECT id FROM effect_row").all()).toEqual([]);

    const result = await merge();
    expect(result).toMatchObject({ outcome: "needs_approval" });
    expect(await merge()).toEqual(result);
    await expect(merge({ expectedHeadSha: "def456" })).rejects.toThrow(/different request/);
    expect(read).toHaveBeenCalledTimes(2);
    expect(db.prepare("SELECT id FROM effect_row").all()).toHaveLength(1);
    expect(executed).toHaveLength(0);
  });

  it("keeps a queued failure readable until an explicit retry can replace the reservation", async () => {
    const { engine, binding, spaceId, merge } = await setup();
    const pending = Promise.withResolvers<null>();
    const read = vi.spyOn(engine.gateway, "readPullRequest").mockReturnValueOnce(pending.promise);
    const queued = (await merge()) as { operationId: string };
    expect(queued).toMatchObject({ outcome: "queued" });
    expect(await merge()).toEqual(queued);
    const notified = Promise.withResolvers<void>();
    const enqueue = engine.wakeDispatcher.enqueueWake.bind(engine.wakeDispatcher);
    const notify = vi.spyOn(engine.wakeDispatcher, "enqueueWake").mockImplementation((input) => {
      enqueue(input);
      if (input.reason.includes(queued.operationId)) notified.resolve();
    });
    pending.reject(new Error("offline"));
    await notified.promise;
    const inspect = () =>
      engine.mcpServer.callTool(binding, "echo_read_operation", {
        operationId: queued.operationId,
      });
    await expect(inspect()).resolves.toMatchObject({
      state: "failed",
      result: {
        outcome: "failed",
        reason: expect.stringMatching(/pull request could not be verified/),
      },
    });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    await expect(
      engine.mcpServer.operations.run(
        spaceId,
        "echo_merge_pr",
        "merge-once",
        null,
        async () => {
          throw new Error("unexpected execution");
        },
        "corrected-request",
        () => {
          throw new Error("The source changed.");
        },
      ),
    ).rejects.toThrow("The source changed.");
    await expect(inspect()).resolves.toMatchObject({ state: "failed" });
    await expect(merge()).resolves.toMatchObject({ outcome: "needs_approval" });
    await expect(inspect()).resolves.toMatchObject({ state: "needs_approval" });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("preserves an uncertain command across a local receipt failure and recovery", async () => {
    const { engine, executed, binding, spaceId, environmentId } = await setup();
    const threadId = "worker" as ThreadId;
    engine.store.upsertManagedThread("test", {
      spaceId,
      environmentId,
      threadId,
      launchedByEcho: true,
      managed: true,
      purpose: "work",
      autoFollowUps: 0,
      reviewRound: 0,
    });
    engine.store.updatePolicy("test", spaceId, { handleSmallThings: true });
    const send = (message = "Please check") =>
      engine.mcpServer.callTool(binding, "echo_send_message", {
        environmentId,
        threadId,
        message,
        idempotencyKey: "dispatch-once",
      });
    engine.database.db.exec(
      "CREATE TEMP TRIGGER fail_receipt BEFORE UPDATE ON effect_row WHEN NEW.status='done' BEGIN SELECT RAISE(ABORT, 'receipt unavailable'); END",
    );
    await expect(send()).rejects.toThrow(/receipt unavailable/);
    expect(executed).toHaveLength(1);
    engine.database.db.exec("DROP TRIGGER fail_receipt");
    await expect(send()).resolves.toMatchObject({ outcome: "unknown" });
    await engine.executor.recoverInFlightEffects();
    engine.mcpServer.operations.recover();
    await expect(send()).resolves.toMatchObject({ outcome: "unknown" });
    await expect(send("Different")).rejects.toThrow(/different request/);
    expect(executed).toHaveLength(1);
  });
});
