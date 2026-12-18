import {
  ECHO_RPC_METHODS,
  RecoveryPage,
  type ActionId,
  type EnvironmentId,
  type FleetEvent,
  type FleetEventId,
  type RunId,
  type ThreadId,
} from "@echo/contracts";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";
import type { EchoAuthenticatedUser } from "../host/EchoHost.ts";
import { targetGuidance } from "../mcp/launchTargets.ts";
import { createMcpHarness } from "../mcp/mcp.fixture.ts";
import { nowIso } from "../time.ts";
import { itemKey, type ReportItem } from "./WorkerReport.ts";

const user: EchoAuthenticatedUser = {
  sessionId: "reviewer",
  subject: "owner",
  scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
};
const reader: EchoAuthenticatedUser = { ...user, scopes: [AuthOrchestrationReadScope] };
const method = ECHO_RPC_METHODS.orchestratorDismissExtractions;
const tool = "echo_propose_extraction_corrections";
const reason = "Ces extraits sont des exemples de test.";
const decode = Schema.decodeUnknownSync(RecoveryPage);

async function setup(grouped = false) {
  const harness = createMcpHarness(undefined, undefined, undefined, undefined, true);
  let engine = harness.engine;
  await engine.start();
  const {
    store,
    wakeDispatcher: { inbox },
  } = engine;
  const spaceId = store.createSpace({ actor: "test", name: "Exemples", color: "#333333" }).id;
  const environmentId = "env_master" as EnvironmentId;
  const reports = [
    {
      id: "first",
      title: "Incident fictif",
      texts: [
        "Simulated API outage.",
        "Le test a classé trois blocages. " + "Résultat du scénario 🧪. ".repeat(24) + "Fin.",
      ],
    },
    {
      id: "second",
      title: "Navigation",
      texts: ["Review restart (7)", "Critère d’acceptation du reçu."],
    },
  ];
  for (const { id, title, texts } of reports) {
    const threadId = id as ThreadId;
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
    const latestReply = texts.join("\n");
    const event: FleetEvent = {
      id: id as FleetEventId,
      environmentId,
      threadId,
      runId: id as RunId,
      type: "run_settled",
      dedupeKey: id,
      observedAt: nowIso(),
      processedAt: null,
      payload: { spaceId, assignmentRevision, latestReply, status: "completed" },
    };
    store.recordFleetEvent(event);
    inbox.capture(spaceId, event, title);
    // Reproduce older saved classifications independently of today's parser.
    const items: ReportItem[] = texts.map((text) => {
      const kind = text.startsWith("Review") ? "task" : "blocker";
      return {
        id: itemKey(kind, text),
        kind,
        text,
        origin: "prose",
        offset: latestReply.indexOf(text),
        deferrals: 3,
      };
    });
    items.push({ id: "review", kind: "review", text: "Review this report" });
    store.database.db.prepare("DELETE FROM worker_job WHERE source_id=?").run(id);
    store.database.db
      .prepare(`UPDATE worker_result SET items_json=?,handled_at=NULL,attempts=?,report_json=json_set(report_json,
      '$.analysis','complete','$.outcome','completed','$.nativeStatus','completed','$.coverage','complete') WHERE id=?`)
      .run(JSON.stringify(items), grouped ? 2 : 0, id);
  }
  const binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(spaceId);
  const read = (id: string) => engine.wakeDispatcher.inbox.read(spaceId, id);
  const candidates = () =>
    reports.flatMap(({ id }) => {
      const result = read(id);
      return result.items
        .filter((item) => item.id !== "review")
        .map((item) => ({ resultId: id, itemId: item.id, revision: result.revision, reason }));
    });
  const propose = (items: unknown = candidates()) =>
    engine.mcpServer.callTool(binding, tool, { items }) as Promise<{
      actionId?: ActionId;
      suggested: number;
      excluded: readonly { index: number; reason: string }[];
    }>;
  const notices = () =>
    engine.store.actions
      .listActions({ spaceId })
      .filter((a) => a.dedupeKey.startsWith("worker-recovery:"));
  const page = async (viewer = user) =>
    decode(
      await engine.handleRpc(viewer, ECHO_RPC_METHODS.actionsRecovery, {
        actionId: notices()[0]!.id,
      }),
    );
  const request = (current: RecoveryPage) => ({
    spaceId,
    actionId: notices()[0]!.id,
    recoveryVersion: current.version,
    confirmed: true,
    mutationId: "confirm-group",
    items: current.reports.flatMap((report) =>
      (report.previews ?? []).map((preview) => ({
        ...report.correctionSource!,
        itemId: preview.itemId,
        reason,
      })),
    ),
  });
  const restart = async () => {
    engine = await harness.restart();
    return engine;
  };
  if (grouped) {
    await engine.wakeDispatcher.flushScope(spaceId);
    store.database.db.exec("UPDATE worker_result SET attempts=2; UPDATE wake SET status='settled'");
    inbox.recover();
  }
  return {
    spaceId,
    engine,
    reports,
    read,
    candidates,
    propose,
    notices,
    page,
    request,
    restart,
    executed: harness.executed,
  };
}

it.each([false, true])(
  "keeps a single scoped proposal across restart and records one correction per selected excerpt, recovery %s",
  async (grouped) => {
    const h = await setup(grouped);
    const previous = grouped ? await h.page() : null;
    const proposal = await h.propose();
    expect(proposal).toMatchObject({ suggested: 4, corrected: 0, excluded: [] });
    const [notice] = h.notices();
    expect(h.notices()).toHaveLength(1);
    expect(notice!.id).toBe(proposal.actionId);
    expect(notice!.ask).toMatch(/4 .*2 /u);
    expect(notice!.summary).toMatch(/correction/iu);
    for (const { title, texts } of h.reports) {
      for (const text of [title, ...texts, reason])
        expect(JSON.stringify(notice)).not.toContain(text);
    }
    const page = await h.page();
    expect(page.version).not.toBe(previous?.version);
    expect(page).toMatchObject({ itemCount: 4, reportCount: 2, status: "open" });
    expect(page.reports.map((report) => report.title)).toEqual(
      h.reports.map((report) => report.title),
    );
    expect(
      page.reports.flatMap((report) => report.previews?.map((item) => item.correction?.excerpt)),
    ).toEqual(h.reports.flatMap((report) => report.texts));
    expect(page.reports[0]!.previews?.[0]).toMatchObject({
      context: "possible_example",
      correction: { proposedReason: reason },
    });
    const readOnly = await h.page(reader);
    expect(readOnly.reports[0]?.correctionSource).toBeUndefined();
    expect(readOnly.reports[0]?.previews?.[0]?.correction).toBeUndefined();
    expect(await h.propose()).toMatchObject({
      suggested: 0,
      alreadyPending: 4,
      actionId: notice!.id,
    });
    const engine = await h.restart();
    const { inbox } = engine.wakeDispatcher;
    inbox.recover();
    expect(await h.page()).toEqual(page);
    expect(h.notices()).toHaveLength(1);
    for (const { id } of h.reports) expect(inbox.eligible(h.spaceId, id)).toBe(false);
    const input = h.request(page);
    await expect(engine.handleRpc(reader, method, input)).rejects.toMatchObject({
      code: "insufficient_scope",
    });
    await expect(
      engine.handleRpc(user, method, { ...input, confirmed: false }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      engine.handleRpc(user, method, { ...input, items: [input.items[0], input.items[0]] }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(await engine.handleRpc(user, method, input)).toEqual({ corrected: 4 });
    expect(h.notices()[0]?.status).toBe("expired");
    const after = await h.restart();
    await expect(after.handleRpc(user, method, input)).resolves.toEqual({ corrected: 4 });
    await expect(
      after.handleRpc(user, method, { ...input, items: input.items.slice(1) }),
    ).rejects.toMatchObject({ code: "conflict" });
    for (const { id, texts } of h.reports) {
      expect(
        h.read(id).items.filter((item) => item.disposition?.kind === "extraction_error"),
      ).toHaveLength(2);
      expect(after.wakeDispatcher.inbox.evidence(h.spaceId, id)).toBe(texts.join("\n"));
    }
    expect(
      after.database.db
        .prepare(
          "SELECT actor FROM activity WHERE verb='worker.extraction_dismissed' AND actor='user:reviewer'",
        )
        .all(),
    ).toHaveLength(4);
    expect(h.executed).toEqual([]);
  },
);

it("keeps unchecked items available without changing or restarting real work", async () => {
  const h = await setup(true);
  const selected = h.candidates().filter((_, index) => index % 2 === 0);
  expect(await h.propose(selected)).toMatchObject({ suggested: 2 });
  const current = await h.page();
  const input = h.request(current);
  const remaining = h.reports.map(({ id }) => h.read(id).items[1]);
  await h.engine.handleRpc(user, method, {
    ...input,
    items: input.items.filter((_, index) => index % 2 === 0),
  });
  expect((await h.page()).itemCount).toBe(2);
  expect(h.reports.map(({ id }) => h.read(id).items[1])).toEqual(remaining);
  expect(h.notices()[0]!.status).toBe("open");
  expect(h.executed).toEqual([]);
});

it.each(["revision", "access", "operation", "preflight", "dependency", "source"])(
  "refuses the whole selection when %s changes",
  async (fault) => {
    const h = await setup();
    await h.propose();
    const input = h.request(await h.page());
    const { db } = h.engine.database;
    const last = input.items.at(-1)!;
    if (fault === "revision")
      db.exec("UPDATE worker_result SET revision=revision+1 WHERE id='second'");
    if (fault === "access") {
      const other = h.engine.store.createSpace({ actor: "test", name: "Other", color: "#222222" });
      h.engine.store.assignThread("test", {
        spaceId: other.id,
        environmentId: "env_master" as EnvironmentId,
        threadId: "second" as ThreadId,
        mode: "move",
        expectedRevision: last.assignmentRevision,
      });
      expect(JSON.stringify(await h.page())).not.toContain("Navigation");
    }
    if (fault === "operation")
      db.prepare(`INSERT INTO worker_operation(id,space_id,tool,created_at,state,result_id,item_id,owner_revision,prior_run_id)
    VALUES('pending',?,'echo_launch_thread',?,'queued','second',?,?,'second')`).run(
        h.spaceId,
        nowIso(),
        last.itemId,
        last.assignmentRevision,
      );
    if (fault === "preflight") {
      // A retained launch check can appear without changing the report revision.
      const task = input.items.at(-2)!;
      const receipt = targetGuidance(h.engine.store, h.spaceId, "no_member", "eff_check", {
        locale: "en",
      });
      db.prepare(`INSERT INTO worker_operation(id,space_id,tool,created_at,state,result_id,item_id,
        owner_revision,prior_run_id,effect_id,project_request_json,response_json)
        VALUES('eff_check',?,'echo_launch_thread',?,'refused','second',?,?,'second','eff_check',?,?)`).run(
        h.spaceId,
        nowIso(),
        task.itemId,
        task.assignmentRevision,
        JSON.stringify({
          request: { launch: { kind: "launch_thread", purpose: "work", prompt: "Check" } },
        }),
        JSON.stringify(receipt),
      );
      expect((await h.page()).reports[1]!.previews?.[0]?.correction?.blockedBy).toBe("operation");
    }
    if (fault === "dependency") {
      db.prepare(
        `UPDATE worker_result SET items_json=json_set(items_json,'$[0].dependsOn',json_array(?)) WHERE id='second'`,
      ).run(last.itemId);
      expect((await h.page()).reports[1]!.previews?.[1]?.correction).toMatchObject({
        blockedBy: "dependency",
        dependents: ["Review restart (7)"],
      });
    }
    if (fault === "source")
      db.exec(
        "UPDATE fleet_event SET payload_json=json_set(payload_json,'$.latestReply','Different source') WHERE id='second'",
      );
    await expect(h.engine.handleRpc(user, method, input)).rejects.toMatchObject({
      code: "conflict",
    });
    expect(h.read("first").items.every((item) => item.disposition?.kind === "action")).toBe(true);
    expect(h.executed).toEqual([]);
  },
);

it("reports protected or stale selections to the Orchestrator without accepting supplied confirmation", async () => {
  const h = await setup();
  const items = h.candidates();
  await expect(h.propose([{ ...items[0], confirmed: true }])).rejects.toThrow();
  await expect(h.propose([items[0], items[0]])).rejects.toThrow();
  const { db } = h.engine.database;
  db.exec(
    "UPDATE fleet_event SET payload_json=json_set(payload_json,'$.latestReply',json_extract(payload_json,'$.latestReply')||' Simulated API outage.') WHERE id='first'",
  );
  const result = await h.propose([items[0], { ...items[1], revision: 0 }, items[2]]);
  expect(result).toMatchObject({
    suggested: 1,
    corrected: 0,
    excluded: [
      { index: 0, reason: "ambiguous" },
      { index: 1, reason: "changed_or_unavailable" },
    ],
  });
  expect(h.read("first").items[0]?.disposition).toBeUndefined();
  expect(h.executed).toEqual([]);
});
