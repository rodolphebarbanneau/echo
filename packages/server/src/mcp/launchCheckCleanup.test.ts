import { expect, it } from "vite-plus/test";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import {
  ECHO_RPC_METHODS as rpc,
  launchCheckOperation,
  type EnvironmentId,
  type FleetEvent,
  type FleetEventId,
  type McpEffectResult,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@echo/contracts";
import { fixture } from "../engine/workerProse.fixture.ts";
import { nowIso } from "../time.ts";
import { createMcpHarness } from "./mcp.fixture.ts";
import { targetGuidance } from "./launchTargets.ts";

const environmentId = "env_master" as EnvironmentId;
const threadId = "source" as ThreadId;
const resultId = "report" as FleetEventId;
const operator = {
  sessionId: "test",
  subject: "user",
  scopes: [AuthOrchestrationOperateScope, AuthOrchestrationReadScope],
};

async function setup() {
  const { engine, executed } = createMcpHarness();
  await engine.start();
  const {
    store,
    mcpServer,
    wakeDispatcher: { inbox },
  } = engine;
  const spaceId = store.createSpace({ actor: "test", name: "Release", color: "#222" }).id;
  const binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(spaceId);
  store.upsertManagedThread("test", {
    environmentId,
    threadId,
    spaceId,
    managed: true,
    launchedByEcho: true,
    purpose: "work",
    autoFollowUps: 0,
    reviewRound: 0,
  });
  const assignmentRevision = store.getThreadAssignment(environmentId, threadId)!.revision;
  const event: FleetEvent = {
    id: resultId,
    environmentId,
    threadId,
    runId: "run" as RunId,
    type: "run_settled",
    dedupeKey: resultId,
    observedAt: nowIso(),
    processedAt: null,
    payload: {
      spaceId,
      assignmentRevision,
      status: "completed",
      latestReply: "Fix the export.\nReview the release.",
    },
  };
  store.recordFleetEvent(event);
  inbox.capture(spaceId, event, "Release");
  engine.workerJobs.pump();
  const read = () => inbox.read(spaceId, resultId);
  await expect.poll(() => read().analysis).toBe("complete");
  const tasks = read().items.filter((item) => item.kind === "task");
  const itemId = tasks[0]!.id;
  const launch = async (idempotencyKey: string, index?: number) => {
    const receipt = (await mcpServer.callTool(binding, "echo_launch_thread", {
      prompt: "Check the release",
      purpose: "work",
      idempotencyKey,
      ...(index !== undefined && { resultId, itemId: tasks[index]!.id }),
    })) as McpEffectResult;
    expect(receipt).toMatchObject({ outcome: "refused", blocker: "no_member" });
    const action = () => store.actions.getAction(receipt.actionId!)!;
    const reservation = () =>
      store.database.db
        .prepare(
          "SELECT state, project_request_json, response_json FROM worker_operation WHERE id=?",
        )
        .get(receipt.operationId!)!;
    const originalReceipt = reservation().response_json;
    expect(launchCheckOperation(action())).toBe(receipt.operationId);
    function check(expired: boolean) {
      expect(action()).toMatchObject({ status: expired ? "expired" : "open", snoozedUntil: null });
      expect(reservation()).toMatchObject({
        state: "refused",
        response_json: originalReceipt,
        project_request_json: expired ? null : expect.any(String),
      });
      expect(executed).toEqual([]);
    }
    return { action, check };
  };
  return {
    engine,
    binding,
    executed,
    store,
    inbox,
    spaceId,
    itemId,
    assignmentRevision,
    launch,
    read,
  };
}

it.each(["move", "delete", "archive"])("retires open and snoozed checks on %s", async (event) => {
  const { store, launch, spaceId, assignmentRevision } = await setup();
  const first = await launch("first", 0);
  const sibling = await launch("sibling", 1);
  const independent = await launch("independent");
  store.actions.updateAction("test", {
    ...first.action(),
    status: "snoozed",
    snoozedUntil: "2099-01-01T00:00:00Z",
  });
  if (event === "move") {
    const other = store.createSpace({ actor: "test", name: "Other", color: "#333" });
    const moved = store.assignThread("test", {
      mode: "move",
      environmentId,
      threadId,
      expectedRevision: assignmentRevision,
      spaceId: other.id,
    });
    store.assignThread("test", {
      mode: "move",
      environmentId,
      threadId,
      expectedRevision: moved.revision,
      spaceId,
    });
  } else if (event === "delete") {
    store.reconcileNativeDeletions(store.fleet.getEnvironment(environmentId)!, {
      projectIds: [],
      threadIds: [threadId],
    });
  } else {
    store.updateSpace("test", spaceId, { status: "archived" });
    store.updateSpace("test", spaceId, { status: "active" });
  }
  first.check(true);
  sibling.check(true);
  independent.check(event === "archive");
});

it.each(["stop", "dismiss", "replace"])(
  "expires exactly the superseded task notice on %s",
  async (event) => {
    const { store, inbox, spaceId, itemId, assignmentRevision, launch, read } = await setup();
    const first = await launch("first", 0);
    const sibling = await launch("sibling", 1);
    const projectId = "project" as ProjectId;
    store.addSpaceProject("test", spaceId, environmentId, projectId);
    store.removeSpaceProject("test", spaceId, environmentId, projectId);
    first.check(false);
    const revision = read().revision;
    if (event === "stop") {
      const action = store.actions.upsertAction("test", {
        spaceId,
        environmentId: null,
        threadId: null,
        checkId: null,
        source: "orchestrator",
        sourceRef: null,
        dedupeKey: "test-decision",
        kind: "review",
        rank: 20,
        ask: "Stop this item?",
        summary: "Review the release.",
        options: [{ id: "stop", label: "Stop" }],
        steps: [],
        recommendation: null,
        evidence: [],
        effect: null,
        status: "resolved",
        snoozedUntil: null,
        resolvedBy: "user",
        resolution: { optionId: "stop" },
        undo: null,
        resolvedAt: nowIso(),
      });
      store.atomic(() =>
        inbox.applyReportDecision(
          "test",
          action,
          { resultId, revision, itemIds: [itemId] },
          "stop",
        ),
      );
    } else if (event === "dismiss") {
      const dismiss = () =>
        inbox.dismissExtraction("test", {
          spaceId,
          resultId,
          itemId,
          assignmentRevision,
          revision,
          confirmed: true,
          reason: "Example in a walkthrough.",
        });
      expect(() =>
        store.atomic(() => {
          dismiss();
          throw new Error("Rollback");
        }),
      ).toThrow("Rollback");
      first.check(false);
      store.atomic(dismiss);
    } else {
      const replacement = await launch("replacement", 0);
      replacement.check(false);
    }
    first.check(true);
    sibling.check(false);
  },
);

it("keeps live launch checks out of recovery and releases just the closed request", async () => {
  const { engine, store, inbox, launch, spaceId, itemId } = await setup();
  const first = await launch("first", 0);
  const sibling = await launch("sibling", 1);
  store.actions.updateAction("test", {
    ...sibling.action(),
    status: "snoozed",
    snoozedUntil: "2099-01-01T00:00:00Z",
  });
  store.database.db.prepare("UPDATE worker_result SET attempts=2 WHERE id=?").run(resultId);
  expect(inbox.wakeSummary(spaceId, resultId)?.outstanding).toEqual([]);
  inbox.recover();
  expect(
    store.actions.listActions().some((action) => action.dedupeKey.startsWith("worker-recovery:")),
  ).toBe(false);
  await engine.handleRpc(operator, rpc.actionsDismiss, {
    actionId: first.action().id,
    mutationId: "dismiss",
  });
  expect(inbox.wakeSummary(spaceId, resultId)?.outstanding).toEqual([itemId, "review"]);
});

it("keeps work visible when its old notice has no usable request or points at a different operation", async () => {
  const { store, inbox, launch, spaceId, itemId } = await setup();
  const first = await launch("first", 0);
  const sibling = await launch("sibling", 1);
  const waiting = () => inbox.wakeSummary(spaceId, resultId)?.outstanding;
  expect(waiting()).toEqual([]);
  store.database.db
    .prepare("UPDATE worker_operation SET project_request_json='{}' WHERE id=?")
    .run(launchCheckOperation(first.action()));
  expect(waiting()).toEqual([itemId, "review"]);
  store.database.db
    .prepare(
      "UPDATE worker_operation SET response_json=json_set(response_json,'$.actionId',?) WHERE id=?",
    )
    .run(first.action().id, launchCheckOperation(sibling.action()));
  expect(waiting()).toHaveLength(3);
});

it.each([rpc.actionsDismiss, rpc.actionsResolve])(
  "never replays a user-cancelled task key after %s and a project repair",
  async (method) => {
    const { engine, binding, store, spaceId, itemId, executed } = await setup();
    const launch = () =>
      engine.mcpServer.callTool(binding, "echo_launch_thread", {
        resultId,
        itemId,
        purpose: "work",
        prompt: "Check the release",
      }) as Promise<McpEffectResult>;
    const first = await launch();
    expect(first).toMatchObject({ outcome: "refused", blocker: "no_member" });
    await engine.handleRpc(operator, method, {
      actionId: first.actionId,
      mutationId: "close-check",
      ...(method === rpc.actionsResolve && { resolution: { optionId: "dismiss" } }),
    });
    store.addSpaceProject("test", spaceId, environmentId, "available" as ProjectId);
    await expect(launch()).resolves.toMatchObject({
      outcome: "refused",
      operationId: first.operationId,
      blocker: "cancelled",
    });
    expect(
      store.database.db
        .prepare("SELECT project_request_json FROM worker_operation WHERE id=?")
        .get(first.operationId!),
    ).toMatchObject({ project_request_json: null });
    expect(store.database.db.prepare("SELECT id FROM effect_row").all()).toEqual([]);
    expect(executed).toEqual([]);
  },
);

it("reconciles an obsolete persisted check on cold open and preserves unrelated notices", async () => {
  const { store, runBothPasses, spaceId, reopen } = fixture({ persistent: true });
  const { saved } = await runBothPasses("old", "Review the export.");
  const itemId = saved.items.find((item) => item.kind === "task")!.id;
  const old = targetGuidance(store, spaceId, "no_member", "eff_old", { locale: "en" });
  const unrelated = targetGuidance(store, spaceId, "no_member", "eff_other");
  // Simulate an interrupted older host with a no-longer-current assignment.
  store.database.db
    .prepare(`INSERT INTO worker_operation
    (id,space_id,tool,created_at,effect_id,state,project_request_json,response_json,
     result_id,item_id,owner_revision,prior_run_id)
    VALUES ('eff_old',?,'echo_launch_thread',?,'eff_old','refused','{}',?,'old',?,0,'old')`)
    .run(spaceId, nowIso(), JSON.stringify(old), itemId);
  const fresh = reopen();
  expect(fresh.store.actions.getAction(old.actionId!)?.status).toBe("expired");
  expect(fresh.store.actions.getAction(unrelated.actionId!)?.status).toBe("open");
  expect(
    fresh.store.database.db
      .prepare("SELECT project_request_json FROM worker_operation WHERE id='eff_old'")
      .get(),
  ).toMatchObject({ project_request_json: null });
  expect(fresh.wakes).toEqual([]);
});
