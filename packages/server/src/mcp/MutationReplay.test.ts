import { describe, expect, it } from "vite-plus/test";
import { AuthOrchestrationReadScope, AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { ECHO_RPC_METHODS as methods } from "@echo/contracts";
import { createMcpHarness } from "./mcp.fixture.ts";
import { epochMillis, isoAt } from "../time.ts";

const user = {
  sessionId: "test-session",
  subject: "tester",
  scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
};

describe("durable Action reply identity", () => {
  it("binds every request and separates cached outcomes from current status across restart", async () => {
    const h = createMcpHarness(undefined, undefined, undefined, undefined, true);
    let engine = h.engine;
    await engine.start();
    const space = engine.store.createSpace({ actor: "test", name: "One", color: "#fff" });
    let binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(space.id);
    const create = (name: string) =>
      engine.mcpServer.callTool(binding, "echo_create_action", {
        kind: "input",
        ask: "Pick a database for " + name + "?",
        summary: "Needed to prepare the migration.",
        idempotencyKey: name,
      }) as Promise<{ actionId: string; status: string }>;
    const { actionId } = await create("alpha");
    const other = await create("beta");
    const snooze = { mutationId: "hide", actionId, snoozedUntil: isoAt(epochMillis() + 3600_000) };
    const wake = { mutationId: "wake", actionId };
    const dismiss = { mutationId: "dismiss", actionId };
    const requests = [
      [methods.actionsSnooze, snooze],
      [methods.actionsUnsnooze, wake],
      [methods.actionsDismiss, dismiss],
    ] as const;
    for (const [method, request] of requests) {
      await engine.handleRpc(user, method, request);
      await expect(
        engine.handleRpc(user, method, { ...request, actionId: other.actionId }),
      ).rejects.toMatchObject({ code: "conflict" });
    }
    for (const restart of [false, true]) {
      if (restart) {
        engine = await h.restart();
        binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(space.id);
      }
      for (const [method, request] of requests) {
        await expect(
          engine.handleRpc(user, method, { ...request, actionId: other.actionId }),
        ).rejects.toMatchObject({ code: "conflict" });
        await expect(engine.handleRpc(user, method, request)).resolves.toMatchObject({
          id: actionId,
          status: "dismissed",
          snoozedUntil: null,
        });
      }
      await expect(
        engine.handleRpc(user, methods.actionsSnooze, {
          ...snooze,
          snoozedUntil: isoAt(epochMillis() + 7200_000),
        }),
      ).rejects.toMatchObject({ code: "conflict" });
      await expect(create("alpha")).resolves.toMatchObject({
        actionId,
        status: "dismissed",
        statusAtCommit: "open",
      });
      await expect(create("beta")).resolves.toEqual(other);
      expect(engine.store.actions.listActions()).toHaveLength(2);
    }
  });
});
