import {
  ECHO_RPC_METHODS,
  WorkerResult,
  type EnvironmentId,
  type FleetEvent,
  type FleetEventId,
  type McpEffectResult,
  type OrchestratorWork,
  type ProjectId,
  type RunId,
  type ThreadId,
  type WakeId,
  type WakeRecord,
} from "@echo/contracts";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";
import type { EchoAuthenticatedUser } from "../host/EchoHost.ts";
import { createMcpHarness } from "../mcp/mcp.fixture.ts";
import { epochMillis, isoAt, nowIso } from "../time.ts";
import { eventById } from "./WorkerJobs.ts";
import { itemKey } from "./WorkerReport.ts";
import { fixture } from "./workerProse.fixture.ts";

const decodeWorkerResult = Schema.decodeUnknownSync(WorkerResult);
const user: EchoAuthenticatedUser = {
  sessionId: "reviewer",
  subject: "owner",
  scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
};
const reader: EchoAuthenticatedUser = { ...user, scopes: [AuthOrchestrationReadScope] };
const dismiss = ECHO_RPC_METHODS.orchestratorDismissExtraction;
const reason = "This was an example in a rehearsal.";
const source =
  "Blocked by the rehearsal server.\n**Review the sample screenshots.**\nFix the export typo.";

async function setup(latestReply = source, failure?: string) {
  const { engine, executed } = createMcpHarness();
  await engine.start();
  const { store, wakeDispatcher, workerJobs } = engine;
  const { inbox } = wakeDispatcher;
  const spaceId = store.createSpace({ actor: "test", name: "Guide", color: "#333333" }).id;
  const environmentId = "env_master" as EnvironmentId;
  const threadId = "worker" as ThreadId;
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
  const resultId = "report" as FleetEventId;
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
      latestReply,
      ...(failure ? { status: "failed", failure } : { status: "completed" }),
    },
  };
  store.recordFleetEvent(event);
  inbox.capture(spaceId, event, "Rehearsal");
  workerJobs.pump();
  const read = () => inbox.read(spaceId, resultId);
  await expect.poll(() => read().analysis).toBe("complete");
  const detail = async (viewer = user) => {
    const work = (await engine.handleRpc(viewer, ECHO_RPC_METHODS.orchestratorWork, {
      spaceId,
      resultId,
    })) as OrchestratorWork;
    return decodeWorkerResult(work.results[0]);
  };
  const request = (itemId: string) => ({
    spaceId,
    resultId,
    revision: read().revision,
    assignmentRevision,
    itemId,
    reason,
    confirmed: true,
    mutationId: "dismiss-" + itemId,
  });
  return { engine, executed, inbox, store, spaceId, resultId, read, request, detail };
}

it("dismisses a deferred false blocker and a prose task individually, leaving real work alone", async () => {
  const { engine, inbox, store, read, detail, request, spaceId, resultId, executed } =
    await setup();
  const blocker = read().items.find((item) => item.kind === "blocker")!;
  const task = read().items.find((item) => item.text.startsWith("Review"))!;
  const real = read().items.find((item) => item.text.startsWith("Fix"))!;
  inbox.account(spaceId, resultId, blocker.id, "deferred", "Check the example.");
  const preview = await detail();
  expect(preview.items.find((item) => item.id === task.id)?.extractionReview).toEqual({
    excerpt: "**Review the sample screenshots.**",
  });
  expect((await detail(reader)).items.some((item) => item.extractionReview)).toBe(false);
  const first = request(blocker.id);
  const receipt = await engine.handleRpc(user, dismiss, first);
  expect(receipt).toEqual({ revision: first.revision + 1 });
  await expect(engine.handleRpc(user, dismiss, first)).resolves.toEqual(receipt);
  await expect(
    engine.handleRpc(user, dismiss, { ...first, itemId: real.id }),
  ).rejects.toMatchObject({
    code: "conflict",
  });
  expect(read().items.find((item) => item.id === task.id)).toEqual(task);
  await engine.handleRpc(user, dismiss, request(task.id));
  const current = await detail();
  for (const { id } of [blocker, task]) {
    expect(current.items.find((item) => item.id === id)).toMatchObject({
      disposition: { kind: "extraction_error", reason },
      canStop: false,
    });
    expect(inbox.wakeSummary(spaceId, resultId)?.outstanding).not.toContain(id);
    expect(() => inbox.operationSource(spaceId, resultId, id)).toThrow();
  }
  expect(read().items.find((item) => item.id === real.id)).toEqual(real);
  expect(inbox.operationSource(spaceId, resultId, real.id).itemId).toBe(real.id);
  expect(current.handledAt).toBeNull();
  expect(current.sourceExcerpt).toBe(source);
  const changes = store.database.db
    .prepare("SELECT actor,detail_json FROM activity WHERE verb='worker.extraction_dismissed'")
    .all();
  expect(changes).toHaveLength(2);
  expect(changes[0]?.actor).toBe("user:reviewer");
  expect(JSON.parse(String(changes[0]?.detail_json))).toEqual({
    spaceId,
    revision: first.revision,
    itemId: blocker.id,
  });
  expect(executed).toEqual([]);
});

it("reviews a failed run using the failure text captured when its reply was empty", async () => {
  const failure = "The run failed.\nBlocked by the rehearsal server.";
  const { engine, inbox, spaceId, resultId, detail, request, read } = await setup("", failure);
  const report = await detail();
  const blocker = report.items.find((item) => item.kind === "blocker")!;
  expect(inbox.evidence(spaceId, resultId)).toBe(failure);
  expect(report.sourceExcerpt).toBe(failure);
  expect(blocker.extractionReview).toEqual({ excerpt: "Blocked by the rehearsal server." });
  await engine.handleRpc(user, dismiss, request(blocker.id));
  expect(read().items.find((item) => item.id === blocker.id)?.disposition?.kind).toBe(
    "extraction_error",
  );
  expect(read().handledAt).toBeNull();
});

it.each([false, true])(
  "keeps a separate observation until explicitly corrected, including grouped recovery (%s)",
  async (grouped) => {
    const { inbox, store, spaceId, runBothPasses, reopen } = fixture({ persistent: true });
    const resultId = "walkthrough";
    const reply = "Ouvrir la décision.\nBlocked by the rehearsal server.";
    const { saved } = await runBothPasses(resultId, reply);
    const observation = saved.items.find(
      (item) => item.origin === "analysis" && item.kind === "review",
    )!;
    const blocker = saved.items.find((item) => item.kind === "blocker")!;
    if (grouped) {
      store.database.db.prepare("UPDATE worker_result SET attempts=2 WHERE id=?").run(resultId);
      inbox.recover();
      expect(store.actions.listActions()).toMatchObject([{ status: "open" }]);
    }

    const after = reopen();
    const detail = () =>
      after.inbox.activityPage(spaceId, resultId, undefined, false, undefined, undefined, true)
        .results[0]!;
    function dismissOne(itemId: string) {
      const current = detail();
      expect(current.items.find((item) => item.id === "review")?.extractionReview).toBeUndefined();
      expect(current.items.find((item) => item.id === itemId)?.extractionReview).toBeDefined();
      after.inbox.dismissExtraction("user:reviewer", {
        spaceId,
        resultId,
        itemId,
        revision: current.revision,
        assignmentRevision: current.assignmentRevision,
        reason,
        confirmed: true,
      });
    }
    dismissOne(blocker.id);
    expect(detail().items.find((item) => item.id === observation.id)).toMatchObject({
      extractionReview: { excerpt: observation.text },
    });
    if (grouped) expect(after.store.actions.listActions()).toMatchObject([{ status: "open" }]);
    else expect(detail().handledAt).toBeNull();
    dismissOne(observation.id);
    const fresh = reopen();
    fresh.inbox.recover();
    const result = fresh.inbox.read(spaceId, resultId);
    expect(result.handledAt).not.toBeNull();
    expect(
      result.items.filter((item) => item.disposition?.kind === "extraction_error"),
    ).toHaveLength(2);
    expect(result.items.find((item) => item.id === "review")?.disposition?.kind).toBe("handled");
    expect(fresh.inbox.evidence(spaceId, resultId)).toBe(reply);
    expect(fresh.inbox.eligible(spaceId, resultId)).toBe(false);
    expect(fresh.wakes).toEqual([]);
    expect(
      fresh.store.actions.listActions().filter((action) => action.status !== "expired"),
    ).toEqual([]);
    expect(
      fresh.store.database.db
        .prepare("SELECT actor FROM activity WHERE verb='worker.extraction_dismissed'")
        .all(),
    ).toHaveLength(2);
  },
);

it("does not deliver an unchanged empty review again or silently remove actual work", async () => {
  const { inbox, spaceId, runBothPasses, reopen } = fixture({ persistent: true });
  const results = await Promise.all([
    runBothPasses("simulation", "## Simulation results\nBlocked by an example."),
    runBothPasses("task", "Fix the release issue."),
    runBothPasses("uncertain", "Ouvrir la décision."),
  ]);
  const wake: WakeRecord = {
    id: "wake" as WakeId,
    spaceId,
    status: "delivered",
    reason: "Review worker reports",
    eventIds: results.map(({ saved }) => saved.resultId),
    orchestratorThreadId: null,
    runId: null,
    toolCalls: 0,
    createdAt: nowIso(),
    settledAt: null,
  };
  inbox.delivered(wake, [], new Map(results.map(({ saved }) => [saved.resultId, saved.revision])));
  inbox.settled({ ...wake, status: "settled", settledAt: nowIso() });
  const fresh = reopen();
  fresh.inbox.recover();
  expect(fresh.inbox.read(spaceId, "simulation").handledAt).not.toBeNull();
  expect(fresh.inbox.read(spaceId, "task").handledAt).toBeNull();
  expect(fresh.inbox.read(spaceId, "uncertain").handledAt).toBeNull();
  expect(
    fresh.wakes.flatMap((entry) => entry.events?.map((event) => event.id) ?? []).sort(),
  ).toEqual(["task", "uncertain"]);
});

it.each(["correction", "reanalysis"])(
  "does not infer a dependency on a dismissed blocker during %s",
  async (path) => {
    const { inbox, store, spaceId, runBothPasses } = fixture();
    const text = "Need to deploy after checks pass.";
    const reply = "Blocked by the rehearsal server.\n" + text;
    const { saved, analysis } = await runBothPasses("conditional", reply);
    const { resultId, revision } = saved;
    const assignmentRevision = inbox.activity(spaceId, resultId)[0]!.assignmentRevision;
    const blocker = saved.items.find((item) => item.kind === "blocker")!;
    inbox.dismissExtraction("user:reviewer", {
      spaceId,
      resultId,
      revision,
      assignmentRevision,
      itemId: blocker.id,
      reason,
      confirmed: true,
    });
    const start = reply.indexOf(text);
    const id = itemKey("task", text);
    if (path === "correction") {
      inbox.correct(spaceId, resultId, revision + 1, "Track the conditional deployment.", [
        { kind: "task", start, end: reply.length },
      ]);
    } else {
      inbox.analysisResult(
        {
          kind: "analysis",
          source_id: resultId,
          space_id: spaceId,
          owner_revision: assignmentRevision,
          attempts: 2,
          generation: 2,
        },
        eventById(store, resultId)!,
        {
          ...analysis,
          items: [...analysis.items, { id, kind: "task", origin: "analysis", text, offset: start }],
        },
      );
    }
    const task = inbox.read(spaceId, resultId).items.find((item) => item.id === id)!;
    expect(task.dependsOn ?? []).toEqual([]);
    expect(inbox.operationSource(spaceId, resultId, id).itemId).toBe(id);
  },
);

it("updates a live recovery notice after a dismissal and expires it after the last item", async () => {
  const { inbox, store, spaceId, runBothPasses, reopen } = fixture({ persistent: true });
  const { saved } = await runBothPasses(
    "stalled",
    "Blocked by the rehearsal server.\nFix the typo.",
  );
  const { resultId } = saved;
  const blocker = saved.items.find((item) => item.kind === "blocker")!;
  const task = saved.items.find((item) => item.kind === "task")!;
  for (const item of [blocker, task])
    inbox.account(spaceId, resultId, item.id, "deferred", "Check the example.");
  inbox.account(spaceId, resultId, "review", "handled", "Only the deferred examples remain.");
  store.database.db.prepare("UPDATE worker_result SET attempts=2 WHERE id=?").run(resultId);
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(epochMillis() + 16 * 60_000);
    inbox.recover();
  } finally {
    vi.useRealTimers();
  }
  const after = reopen();
  const notice = after.store.actions
    .listActions()
    .find((a) => a.dedupeKey.startsWith("worker-recovery:"))!;
  const detail = () =>
    after.inbox.activityPage(spaceId, resultId, undefined, false, undefined, undefined, true)
      .results[0]!;
  const dismissItem = (itemId: string) => {
    const current = detail();
    const item = current.items.find((i) => i.id === itemId)!;
    expect(current.handledAt).not.toBeNull();
    expect(item.disposition).toMatchObject({ kind: "action", reference: notice.id });
    expect(item.extractionReview).toEqual({ excerpt: item.text });
    after.inbox.dismissExtraction("user:reviewer", {
      spaceId,
      resultId,
      revision: current.revision,
      assignmentRevision: current.assignmentRevision,
      itemId,
      reason,
      confirmed: true,
    });
  };
  dismissItem(blocker.id);
  const current = after.store.actions.getAction(notice.id)!;
  expect(current.status).toBe("open");
  expect(after.inbox.recoveryPage(current, 0).reports[0]?.items).toEqual([task.text]);
  after.store.actions.updateAction("test", {
    ...current,
    status: "snoozed",
    snoozedUntil: isoAt(epochMillis() + 60 * 60_000),
  });
  dismissItem(task.id);
  expect(after.store.actions.getAction(notice.id)).toMatchObject({
    status: "expired",
    snoozedUntil: null,
  });
});

it("rechecks a recovery notice that expired without changing the report revision", async () => {
  const { inbox, store, spaceId, runBothPasses } = fixture();
  const { saved } = await runBothPasses("stalled", "Blocked by the rehearsal server.");
  const { resultId } = saved;
  const blocker = saved.items.find((item) => item.kind === "blocker")!;
  store.database.db.prepare("UPDATE worker_result SET attempts=2 WHERE id=?").run(resultId);
  inbox.recover();
  const notice = store.actions
    .listActions()
    .find((a) => a.dedupeKey.startsWith("worker-recovery:"))!;
  const current = inbox.activity(spaceId, resultId)[0]!;
  store.actions.updateAction("test", { ...notice, status: "expired", resolvedAt: nowIso() });
  expect(() =>
    inbox.dismissExtraction("user:reviewer", {
      spaceId,
      resultId,
      revision: current.revision,
      assignmentRevision: current.assignmentRevision,
      itemId: blocker.id,
      reason,
      confirmed: true,
    }),
  ).toThrow(/changed or needs separate review/);
  expect(inbox.read(spaceId, resultId).revision).toBe(current.revision);
});

it("requires a reason, confirmation, operate access, current revisions and current ownership", async () => {
  const { engine, inbox, store, spaceId, resultId, request, read } = await setup();
  const original = read();
  const itemId = original.items.find((item) => item.kind === "task")!.id;
  const input = request(itemId);
  await expect(engine.handleRpc(reader, dismiss, input)).rejects.toMatchObject({
    code: "insufficient_scope",
  });
  for (const invalid of [{ confirmed: false }, { reason: " " }, { reason: "x".repeat(501) }])
    await expect(engine.handleRpc(user, dismiss, { ...input, ...invalid })).rejects.toMatchObject({
      code: "invalid_input",
    });
  expect(() => inbox.account(spaceId, resultId, itemId, "extraction_error", reason)).toThrow(
    /Only a user/,
  );
  const other = store.createSpace({ actor: "test", name: "Other", color: "#333333" });
  for (const invalid of [
    { revision: input.revision - 1 },
    { assignmentRevision: input.assignmentRevision + 1 },
    { spaceId: other.id },
    { itemId: "review" },
  ])
    await expect(engine.handleRpc(user, dismiss, { ...input, ...invalid })).rejects.toMatchObject({
      code: "conflict",
    });
  expect(read()).toEqual(original);
  const move = (target: typeof spaceId, expectedRevision: number) =>
    store.assignThread("test", {
      environmentId: original.environmentId,
      threadId: original.threadId,
      mode: "move",
      spaceId: target,
      expectedRevision,
    });
  move(spaceId, move(other.id, input.assignmentRevision).revision);
  await expect(engine.handleRpc(user, dismiss, input)).rejects.toMatchObject({ code: "conflict" });
});

it("keeps dependencies and live decisions intact, even on a direct request", async () => {
  const { engine, store, inbox, spaceId, resultId, read, request, detail } = await setup(
    "Blocked by the rehearsal server.\nDeploy after checks pass.\nFix the typo.\nWhich file should I use?",
  );
  const blocker = read().items.find((item) => item.kind === "blocker")!;
  const dependent = read().items.find((item) => item.text.startsWith("Deploy"))!;
  const linked = read().items.find((item) => item.text.startsWith("Fix"))!;
  const action = store.actions.listActions()[0]!;
  inbox.account(
    spaceId,
    resultId,
    linked.id,
    "blocked",
    "Wait for the file decision.",
    action.id,
    read().revision,
  );
  const before = read();
  const preview = await detail();
  for (const item of [blocker, dependent, linked]) {
    expect(preview.items.find((entry) => entry.id === item.id)?.extractionReview?.blockedBy).toBe(
      item === linked ? "decision" : "dependency",
    );
    await expect(engine.handleRpc(user, dismiss, request(item.id))).rejects.toMatchObject({
      code: "conflict",
    });
  }
  expect(() => inbox.operationSource(spaceId, resultId, dependent.id)).toThrow();
  expect(store.actions.getAction(action.id)).toEqual(action);
  expect(read()).toEqual(before);
});

it.each(["approval", "interruption", "receipt"])(
  "rechecks an operation added without a report revision through picker %s",
  async (mode) => {
    const { engine, store, request, detail, read, spaceId, resultId, executed } = await setup();
    const task = (await detail()).items.find((item) => item.kind === "task")!;
    const input = request(task.id);
    const { environmentId } = read();
    for (const project of ["first", "second"])
      store.addSpaceProject("test", spaceId, environmentId, project as ProjectId);
    store.updatePolicy("test", spaceId, { handleSmallThings: false });
    const binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(spaceId);
    const launch = () =>
      engine.mcpServer.callTool(binding, "echo_launch_thread", {
        resultId,
        itemId: task.id,
        purpose: "work",
        prompt: "Review screenshots",
        idempotencyKey: "one",
      }) as Promise<McpEffectResult>;
    const proposed = await launch();
    expect(proposed.outcome).toBe("needs_project");
    const picker = store.actions.getAction(proposed.actionId!)!;
    const review = async () =>
      (await detail()).items.find((item) => item.id === task.id)?.extractionReview;
    expect(await review()).toMatchObject({ blockedBy: "operation", operationActionId: picker.id });
    await expect(engine.handleRpc(user, dismiss, input)).rejects.toMatchObject({
      code: "conflict",
    });
    if (mode !== "approval")
      vi.spyOn(engine.mcpServer.operations, "resumeLaunch").mockResolvedValueOnce(undefined);
    await engine.handleRpc(user, ECHO_RPC_METHODS.actionsResolve, {
      actionId: picker.id,
      mutationId: "choice",
      resolution: { optionId: picker.options[0]!.id },
    });
    if (mode === "receipt") {
      engine.database.db
        .prepare(`INSERT INTO worker_command_receipt
      (effect_id,environment_id,thread_id,run_id,accepted_at) VALUES (?,?,?,?,?)`)
        .run(proposed.operationId!, environmentId, "accepted-thread", "accepted-run", nowIso());
      engine.mcpServer.operations.recover();
      await expect(launch()).resolves.toMatchObject({ outcome: "unknown" });
      expect(await review()).toMatchObject({ blockedBy: "operation" });
      await expect(engine.handleRpc(user, dismiss, input)).rejects.toMatchObject({
        code: "conflict",
      });
      expect(executed).toEqual([]);
      return;
    }
    if (mode === "interruption") {
      expect(await review()).toMatchObject({ blockedBy: "operation" });
      engine.mcpServer.operations.recover();
      await expect(launch()).resolves.toMatchObject({ outcome: "refused", blocker: "unsent" });
      expect((await review())?.blockedBy).toBeUndefined();
      await engine.handleRpc(user, dismiss, input);
      expect(read().items.find((item) => item.id === task.id)?.disposition?.kind).toBe(
        "extraction_error",
      );
      expect(store.actions.getAction(picker.id)?.status).toBe("resolved");
      expect(executed).toEqual([]);
      return;
    }
    await expect.poll(launch).toMatchObject({ outcome: "needs_approval" });
    const approvalId = (await launch()).actionId!;
    expect(approvalId).not.toBe(picker.id);
    expect(await review()).toMatchObject({ blockedBy: "operation", operationActionId: approvalId });
    await expect(engine.handleRpc(user, dismiss, input)).rejects.toMatchObject({
      code: "conflict",
    });
    expect(read().revision).toBe(input.revision);
    expect(store.actions.getAction(approvalId)?.status).toBe("open");
    expect(executed).toEqual([]);
  },
);

it("refuses a repeated phrase collapsed into one item", async () => {
  const { engine, request, detail } = await setup(
    "Fix the export typo.\n\n## Next steps\nFix the export typo.",
  );
  const task = (await detail()).items.find((item) => item.kind === "task")!;
  expect(task.extractionReview?.blockedBy).toBe("ambiguous");
  await expect(engine.handleRpc(user, dismiss, request(task.id))).rejects.toMatchObject({
    code: "conflict",
  });
});

it("keeps older simulation and label corrections through SQLite reload and reanalysis", async () => {
  const { spaceId, inbox, store, reopen, runBothPasses } = fixture({ persistent: true });
  const legacySource = [
    "## Résultats de la simulation",
    "Seule API reste bloquée.",
    "",
    "## Parcours de navigation",
    "1. **Select all stopped items**",
    "2. **Review restart (7)**",
    "",
    "## Next steps",
    "Fix the export typo.",
  ].join("\n");
  const { parsed, saved, analysis } = await runBothPasses("older", legacySource);
  const task = parsed.items.find((item) => item.text.startsWith("Fix"))!;
  const assignmentRevision = inbox.activity(spaceId, saved.resultId)[0]!.assignmentRevision;
  const job = {
    kind: "analysis" as const,
    source_id: saved.resultId,
    space_id: spaceId,
    owner_revision: assignmentRevision,
    attempts: 2,
    generation: 2,
  };
  // Persist the two Alpha 19 extractions even when the new reader skips the examples.
  const mistakes = [
    { kind: "blocker", origin: "analysis", text: "Seule API reste bloquée." },
    { kind: "task", origin: "prose", text: "Review restart (7)" },
  ] as const;
  const oldItems = mistakes.map(({ kind, origin, text }) => ({
    id: itemKey(kind, text),
    kind,
    origin,
    text,
    offset: legacySource.indexOf(text),
  }));
  inbox.analysisResult(job, eventById(store, saved.resultId)!, { ...analysis, items: oldItems });
  for (const { id } of oldItems)
    inbox.dismissExtraction("user:reviewer", {
      spaceId,
      resultId: saved.resultId,
      itemId: id,
      revision: inbox.read(spaceId, saved.resultId).revision,
      assignmentRevision,
      reason,
      confirmed: true,
    });
  const after = reopen();
  // A later analyzer may discover an edge, but the dismissed blocker cannot satisfy it.
  const observation = {
    ...oldItems[0]!,
    id: itemKey("review", oldItems[0]!.text),
    kind: "review" as const,
  };
  after.inbox.analysisResult(job, eventById(after.store, saved.resultId)!, {
    ...analysis,
    items: [...oldItems, observation, { ...task, dependsOn: [oldItems[0]!.id] }],
  });
  const items = after.inbox.read(spaceId, saved.resultId).items;
  expect(items.some((item) => item.id === observation.id)).toBe(false);
  for (const { id } of oldItems) {
    expect(items.filter((item) => item.id === id)).toMatchObject([
      { disposition: { kind: "extraction_error", reason } },
    ]);
    expect(after.inbox.summary(spaceId, saved.resultId)?.outstanding).not.toContain(id);
  }
  expect(after.inbox.evidence(spaceId, saved.resultId)).toBe(legacySource);
  expect(() => after.inbox.operationSource(spaceId, saved.resultId, task.id)).toThrow(
    /prerequisite/,
  );
  after.inbox.analysisResult(job, eventById(after.store, saved.resultId)!, {
    ...analysis,
    items: [{ ...observation, suggestedKind: "decision" }],
  });
  const updated = after.inbox.activityPage(
    spaceId,
    saved.resultId,
    undefined,
    false,
    undefined,
    undefined,
    true,
  ).results[0]!;
  const hint = updated.items.find((item) => item.id === observation.id);
  expect(hint).toMatchObject({ kind: "review", suggestedKind: "decision" });
  expect(hint?.extractionReview).toBeUndefined();
});
