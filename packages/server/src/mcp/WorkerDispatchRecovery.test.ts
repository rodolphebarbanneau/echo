import { describe, expect, it } from "vite-plus/test";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import {
  ECHO_RPC_METHODS,
  type EnvironmentId,
  type McpEffectResult,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@echo/contracts";
import { T3GatewayLive } from "../fleet/T3GatewayLive.ts";
import { dropReply, startMockT3Server } from "../fleet/loopbackT3.fixture.ts";
import { nowIso } from "../time.ts";
import { createMcpHarness } from "./mcp.fixture.ts";

const environmentId = "env_master" as EnvironmentId;
const projectId = "repo" as ProjectId;
const threadId = "worker" as ThreadId;
const report =
  "```echo-report\n" +
  JSON.stringify({
    version: 1,
    outcome: "partial",
    summary: "Reviewed available formats.",
    changes: [],
    verification: [],
    evidence: [],
    decisions: [],
    blockers: [],
    nextSteps: [{ key: "prepare", text: "Prepare an export", dependsOn: [], evidenceKeys: [] }],
  }) +
  "\n```";

type Fault = "ticket" | "before open" | "after acceptance" | "receipt";
type Tool = "echo_send_message" | "echo_launch_thread";

it("recovers an isolated helper and its follow-up only in the original supervised workspace", async () => {
  const h = createMcpHarness(undefined, undefined, undefined, undefined, true);
  let { engine } = h;
  await engine.start();
  const spaceId = engine.store.createSpace({ actor: "test", name: "Isolated", color: "#222" }).id;
  const helperProject = ("echo_helper_" + spaceId) as ProjectId;
  Object.assign(engine.host, {
    ensureHelperProject: async () => ({ environmentId, projectId: helperProject }),
  });
  const accepted: Array<{ id: string; threadId: ThreadId; text: string; role: string }> = [];
  const thread = { projectId: helperProject, runtimeMode: "approval-required", worktreePath: null };
  let linkDuringRead = false;
  const server = await startMockT3Server((_req, res) => {
    const message = accepted.at(-1)!;
    if (linkDuringRead) engine.store.addSpaceProject("test", spaceId, environmentId, projectId);
    res.end(
      JSON.stringify({
        projection: {
          thread: { ...thread, id: message.threadId },
          messages: [message],
          runs: [{ id: "run_" + accepted.length, userMessageId: message.id }],
        },
      }),
    );
  });
  const restart = async () => {
    engine = await h.restart();
    const live = new T3GatewayLive(
      {
        ...engine.host,
        masterLoopbackUrl: server.baseUrl,
        checksBeforeWorkerDispatch: true,
        async executeMasterEffect(effect, commandId, _model, guard, target) {
          if (!target || (effect.kind !== "launch_thread" && effect.kind !== "send_message"))
            throw new Error("Missing helper target");
          guard?.();
          accepted.push({
            id: "msg_" + commandId,
            threadId: target,
            text: effect.kind === "launch_thread" ? effect.prompt : effect.message,
            role: "user",
          });
          throw new Error("Reply lost");
        },
      },
      engine.store,
    );
    Object.assign(engine.gateway, {
      executeEffect: live.executeEffect.bind(live),
      readWorkerCommand: live.readWorkerCommand.bind(live),
    });
    return engine.orchestratorThreads.ensureOrchestratorWorkspace(spaceId);
  };
  let binding = await restart();
  for (const tool of ["echo_launch_thread", "echo_send_message"] as const) {
    const request = () =>
      engine.mcpServer.callTool(binding, tool, {
        idempotencyKey: "isolated-" + tool,
        ...(tool === "echo_launch_thread"
          ? { purpose: "helper", prompt: "Prepare export" }
          : { environmentId, threadId: accepted[0]!.threadId, message: "Check export" }),
      }) as Promise<McpEffectResult>;
    const result = await request();
    expect(result.outcome).toBe("unknown");
    binding = await restart();
    if (tool === "echo_launch_thread") {
      engine.store.discoverThreads(environmentId, [
        { environmentId, threadId: accepted[0]!.threadId, projectId: helperProject },
      ]);
      expect(engine.store.getThreadAssignment(environmentId, accepted[0]!.threadId)).toMatchObject({
        source: "discovery",
        spaceId: null,
      });
    }
    const read = () =>
      engine.mcpServer.callTool(binding, "echo_read_operation", { operationId: result.effectId });
    thread.projectId = "echo_helper_other" as ProjectId;
    expect(await read()).toMatchObject({ state: "unknown" });
    thread.projectId = helperProject;
    thread.runtimeMode = "auto";
    expect(await read()).toMatchObject({ state: "unknown" });
    thread.runtimeMode = "approval-required";
    linkDuringRead = true;
    expect(await read()).toMatchObject({ state: "unknown" });
    linkDuringRead = false;
    engine.store.removeSpaceProject("test", spaceId, environmentId, projectId);
    expect(await read()).toMatchObject({ state: "executed" });
    expect(await request()).toMatchObject({ outcome: "executed", threadId: accepted[0]!.threadId });
  }
  expect(accepted).toHaveLength(2);
  expect(
    engine.database.db.prepare("SELECT run_id FROM worker_command_receipt ORDER BY run_id").all(),
  ).toEqual([{ run_id: "run_1" }, { run_id: "run_2" }]);
});

async function setup(tool: Tool, automatic: boolean, fault: Fault) {
  const h = createMcpHarness(undefined, undefined, undefined, undefined, true);
  let { engine } = h;
  await engine.start();
  const spaceId = engine.store.createSpace({ actor: "test", name: "One", color: "#222" }).id;
  engine.store.addSpaceProject("test", spaceId, environmentId, projectId);
  engine.store.updatePolicy("test", spaceId, {
    handleSmallThings: automatic,
    reviewEnabled: false,
  });
  engine.store.assignThread("test", { environmentId, threadId, spaceId, mode: "bind" });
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
  engine.store.workerCapture.register(
    engine.store.getThreadAssignment(environmentId, threadId)!,
    true,
  );
  h.setShells([
    {
      environmentId,
      threadId,
      projectId,
      title: "Export worker",
      status: "completed",
      branch: null,
      latestRunId: "run_1" as RunId,
      latestReply: report,
      updatedAt: nowIso(),
      runningSubagentCount: 0,
      hasPendingWork: false,
      pendingRequests: [],
    },
  ]);
  await engine.mirror.pollEnvironment(environmentId);
  const inbox = engine.wakeDispatcher.inbox;
  const resultId = inbox.recent(spaceId).find((r) => r.threadId === threadId)!.resultId;
  const itemId = inbox.read(spaceId, resultId).items.find((i) => i.kind === "task")!.id;
  let binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(spaceId);

  let healthy = false;
  const accepted: Array<{ id: string; threadId: string; text: string; role: string }> = [];
  let evidence: "hidden" | "mismatch" | "exact" = "hidden";
  let attempts = 0;
  const server = await startMockT3Server(
    (req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/api/auth/websocket-ticket") {
        if (!healthy && fault === "ticket") res.statusCode = 403;
        res.end(JSON.stringify({ ticket: "ok" }));
        return;
      }
      const target = decodeURIComponent(req.url.split("/")[4]!);
      const original = accepted[0];
      const visible = original && evidence !== "hidden";
      res.end(
        JSON.stringify({
          projection: {
            thread: { id: target, projectId },
            messages: visible
              ? [evidence === "mismatch" ? { ...original, text: "Different task" } : original]
              : [],
            runs: [
              { id: "unrelated", userMessageId: "other", status: "completed" },
              ...(visible ? [{ id: "actual", userMessageId: original.id, status: "running" }] : []),
            ],
          },
        }),
      );
    },
    (_tag, payload) => {
      if (payload.type !== "message.dispatch") return {};
      accepted.push({
        id: String(payload.messageId),
        threadId: String(payload.threadId),
        text: String(payload.text),
        role: "user",
      });
      return !healthy && fault === "after acceptance"
        ? dropReply
        : { sequence: 10, runId: "actual" };
    },
    () => !healthy && fault === "before open",
  );

  const attach = () => {
    const live = new T3GatewayLive(
      {
        ...engine.host,
        masterLoopbackUrl: server.baseUrl,
        checksBeforeWorkerDispatch: true,
        ...(tool === "echo_send_message"
          ? {}
          : {
              async executeMasterEffect(effect, commandId, _model, guard, target) {
                if (effect.kind !== "launch_thread" || !target)
                  throw new Error("Missing original target");
                if (!healthy && (fault === "ticket" || fault === "before open"))
                  throw new Error("Setup failed");
                guard?.();
                accepted.push({
                  id: "msg_" + commandId,
                  threadId: target,
                  text: effect.prompt,
                  role: "user",
                });
                if (!healthy && fault === "after acceptance") throw new Error("Reply lost");
                return { threadId: target, runId: "actual" as RunId };
              },
            }),
      },
      engine.store,
    );
    Object.assign(engine.gateway, {
      executeEffect: async (...args: Parameters<T3GatewayLive["executeEffect"]>) => {
        attempts++;
        return live.executeEffect(...args);
      },
      readWorkerCommand: live.readWorkerCommand.bind(live),
    });
  };
  attach();
  if (fault === "receipt")
    engine.database.db.exec(
      "CREATE TEMP TRIGGER fail_receipt BEFORE INSERT ON worker_command_receipt BEGIN SELECT RAISE(ABORT,'receipt unavailable'); END",
    );

  const request = (fresh = false) =>
    engine.mcpServer.callTool(binding, tool, {
      environmentId,
      resultId,
      itemId,
      ...(tool === "echo_send_message"
        ? { threadId, message: "Prepare export" }
        : { projectId, prompt: "Prepare export", purpose: "work" }),
      ...(fresh ? { idempotencyKey: "fresh" } : automatic ? {} : { idempotencyKey: "initial" }),
    }) as Promise<McpEffectResult>;
  const approve = async (receipt: McpEffectResult) => {
    expect(receipt).toMatchObject({ outcome: "needs_approval" });
    await engine.handleRpc(
      {
        subject: "user",
        sessionId: "test",
        scopes: [AuthOrchestrationOperateScope, AuthOrchestrationReadScope],
      },
      ECHO_RPC_METHODS.actionsResolve,
      {
        actionId: receipt.actionId,
        mutationId: "approve" + receipt.actionId,
        resolution: { optionId: "approve" },
      },
    );
  };
  const read = (operationId: string) =>
    engine.mcpServer.callTool(binding, "echo_read_operation", { operationId });
  const operation = () =>
    engine.database.db
      .prepare(
        "SELECT id,state FROM worker_operation WHERE result_id=? ORDER BY rowid DESC LIMIT 1",
      )
      .get(resultId);
  return {
    accepted,
    spaceId,
    request,
    approve,
    read,
    operation,
    attempts: () => attempts,
    get engine() {
      return engine;
    },
    expose: (mode: typeof evidence) => {
      evidence = mode;
    },
    async restart() {
      healthy = true;
      engine = await h.restart();
      attach();
      binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(spaceId);
      await engine.mirror.pollEnvironment(environmentId);
    },
  };
}

it.each([false, true])(
  "claims only unassigned discoveries in a shared Project (explicitly assigned: %s)",
  async (assigned) => {
    const h = await setup("echo_launch_thread", true, "after acceptance");
    await h.request();
    await expect.poll(() => h.operation()?.state).toBe("unknown");
    await h.restart();
    const { store } = h.engine;
    const other = store.createSpace({ actor: "test", name: "Other", color: "#222" }).id;
    store.addSpaceProject("test", other, environmentId, projectId);
    const target = { environmentId, threadId: h.accepted[0]!.threadId as ThreadId };
    store.discoverThreads(environmentId, [{ ...target, projectId }]);
    if (assigned) store.assignThread("test", { ...target, spaceId: other, mode: "bind" });
    h.expose("exact");
    expect(await h.read(String(h.operation()?.id))).toMatchObject({
      state: assigned ? "unknown" : "executed",
    });
    expect(store.getThreadAssignment(environmentId, target.threadId)).toMatchObject({
      spaceId: assigned ? other : h.spaceId,
      source: assigned ? "bind" : "worker",
    });
    expect(h.attempts()).toBe(1);
  },
);

describe.each([
  { tool: "echo_send_message", automatic: true },
  { tool: "echo_send_message", automatic: false },
  { tool: "echo_launch_thread", automatic: true },
  { tool: "echo_launch_thread", automatic: false },
] as const)("$tool automatic=$automatic", ({ tool, automatic }) => {
  it.each(["ticket", "before open", "after acceptance", "receipt"] as const)(
    "recovers after restart with exactly one acceptance (%s)",
    async (fault) => {
      const h = await setup(tool, automatic, fault);
      const unsent = fault === "ticket" || fault === "before open";
      const expected = unsent ? "refused" : "unknown";
      if (automatic && fault === "receipt") {
        await expect(h.request()).rejects.toThrow("receipt unavailable");
      } else {
        const receipt = await h.request();
        if (!automatic) await h.approve(receipt);
      }
      await expect.poll(() => h.operation()?.state).toBe(expected);
      const id = String(h.operation()?.id);
      expect(h.accepted).toHaveLength(unsent ? 0 : 1);
      await h.restart();
      expect(await h.read(id)).toMatchObject({ state: expected });
      expect(await h.request()).toMatchObject({ outcome: expected });
      expect(h.attempts()).toBe(1);
      if (unsent) {
        const retry = await h.request(true);
        if (!automatic) await h.approve(retry);
        await expect.poll(() => h.operation()?.state).toBe("executed");
        expect(h.attempts()).toBe(2);
        expect(await h.read(id)).toMatchObject({ state: "refused" });
      } else {
        h.expose("mismatch");
        await expect(h.request(true)).rejects.toThrow(/operation/);
        expect(await h.read(id)).toMatchObject({ state: "unknown" });
        h.expose("exact");
        const [a, b] = await Promise.all([h.read(id), h.read(id)]);
        expect(a).toMatchObject({
          state: "executed",
          result: { outcome: "executed", threadId: h.accepted[0]!.threadId },
        });
        expect(b).toEqual(a);
        expect(await h.request()).toMatchObject({ outcome: "executed" });
        await expect(h.request(true)).rejects.toThrow(/operation|pending/);
        expect(h.attempts()).toBe(1);
        if (!automatic)
          expect(
            h.engine.database.db
              .prepare("SELECT status FROM action WHERE dedupe_key LIKE 'delivery:%'")
              .all(),
          ).toEqual([{ status: "resolved" }]);
      }
      expect(h.accepted).toHaveLength(1);
      expect(
        h.engine.database.db.prepare("SELECT run_id FROM worker_command_receipt").all(),
      ).toEqual([{ run_id: "actual" }]);
      expect(
        h.engine.database.db.prepare("SELECT effect_id FROM worker_dispatch_attempt").all(),
      ).toEqual([]);
    },
  );
});
