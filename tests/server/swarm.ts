// Run with `node tests/server/swarm.ts` against the installed overlay. The
// provider, report analyzer and worker diffs use the offline server fixtures.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import {
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
} from "../../.build/t3code/packages/contracts/src/environment.ts";
import type { OrchestrationV2Run } from "../../.build/t3code/packages/contracts/src/orchestrationV2.ts";
import type { Action, EchoSnapshot } from "../../packages/contracts/src/index.ts";
import { orchestratorLease } from "../../scripts/demo/dataset.ts";
import { createDemoClient, type DemoClient } from "../../scripts/offline/client.ts";
import { fixtureReviewProject, launchFixture } from "../../scripts/offline/provider.ts";
import { getFreePort } from "../../scripts/shared/server-process.ts";

const spaces = 3;
const workersPerSpace = 3;
const total = spaces * workersPerSpace;
const control = "echo.orchestrator.automation.control";
type Fixture = ReturnType<typeof launchFixture>;
const roles = ["worker", "review", "action", "orchestrator"] as const;
type Role = (typeof roles)[number];
function modelFor(role: Role) {
  return {
    instanceId: "codex",
    model: `echo-${role}`,
    options: [
      { id: "reasoningEffort", value: role === "orchestrator" ? "high" : "low" },
      { id: "fastMode", value: role === "action" },
    ],
  };
}
type Turn = {
  type: "fixture.turn";
  threadId: string;
  runId: string;
  selection: ReturnType<typeof modelFor>;
};
type Session = {
  fixture: Fixture;
  client: DemoClient;
  db: DatabaseSync;
  turns: Turn[];
  runs: (threadId: string) => Promise<OrchestrationV2Run[]>;
};
// A wake packet can quote a worker's entire prompt. Attribute turns to
// actual thread ownership, never to words appearing in a message.
function verifyTurns(
  db: DatabaseSync,
  turns: Turn[],
  role: Role,
  count: number,
  inheritReviewsIn?: string,
) {
  const sources = {
    worker: "SELECT thread_id id FROM managed_thread WHERE purpose='work'",
    review: "SELECT thread_id id, space_id FROM managed_thread WHERE purpose='review'",
    action: "SELECT side_chat_thread_id id FROM action WHERE side_chat_thread_id IS NOT NULL",
    orchestrator:
      "SELECT orchestrator_thread_id id FROM space WHERE orchestrator_thread_id IS NOT NULL",
  };
  const threads = new Map(
    db
      .prepare(sources[role])
      .all()
      .map((row) => [row.id, row.space_id]),
  );
  assert.equal(threads.size, count, `Expected ${count} ${role} threads`);
  const matches = turns.filter((t) => threads.has(t.threadId));
  assert.equal(matches.length, count, `Expected ${count} ${role} turns`);
  assert.equal(new Set(matches.map((t) => t.threadId)).size, count);
  for (const { selection, threadId } of matches) {
    const expected =
      inheritReviewsIn && threads.get(threadId) === inheritReviewsIn ? "orchestrator" : role;
    assert.deepEqual(
      selection,
      modelFor(expected),
      `Wrong account, model or traits in ${role} turn`,
    );
  }
}
type Decision = { spaceId: string; actionId: string };
type Receipt = { outcome: string; effectId: string };

async function withServer<T>(home: string, run: (session: Session) => Promise<T>) {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const fixture = launchFixture(home, port, "swarm");
  const turns: Turn[] = [];
  fixture.child.on("message", (message: Turn) => {
    if (message.type === "fixture.turn") turns.push(message);
  });
  try {
    const credential = await fixture.waitForPairing();
    const response = await fetch(baseUrl + "/api/auth/browser-session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ credential }),
    });
    assert(response.ok, `Pairing failed with HTTP ${response.status}`);
    const cookie = response.headers
      .getSetCookie()
      .map((c) => c.split(";", 1)[0])
      .join("; ");
    assert(cookie, "Missing browser session");
    const client = createDemoClient(baseUrl, cookie);
    await client.rpc("echo.hello");
    const runs = async (threadId: string) => {
      const response = await fetch(
        baseUrl + "/api/orchestration/threads/" + encodeURIComponent(threadId),
        {
          headers: { cookie, [ORCHESTRATION_PROTOCOL_HEADER]: ORCHESTRATION_PROTOCOL_VERSION_TEXT },
        },
      );
      assert(response.ok, `Native thread read failed with HTTP ${response.status}`);
      const { projection } = (await response.json()) as {
        projection: { runs: OrchestrationV2Run[] };
      };
      return projection.runs;
    };
    const db = new DatabaseSync(join(fixture.home, "echo", "echo.sqlite"), { readOnly: true });
    try {
      return await run({ fixture, client, db, turns, runs });
    } finally {
      db.close();
    }
  } finally {
    await fixture.finish();
  }
}

async function waitFor(
  fixture: Fixture,
  check: () => string | undefined | Promise<string | undefined>,
) {
  const deadline = performance.now() + 60_000;
  for (;;) {
    fixture.assertIsolated();
    const missing = await check();
    if (!missing) return;
    if (performance.now() >= deadline) throw new Error(`Timed out waiting for ${missing}`);
    await delay(200);
  }
}

async function createSpace({ fixture, client: { mut, rpc } }: Session, index: number) {
  const { id: spaceId } = await rpc<{ id: string }>("echo.spaces.create", {
    ...mut("space"),
    name: `Release team ${index + 1}`,
    color: "#6366f1",
  });
  const project = await fixtureReviewProject(fixture.child);
  await rpc("echo.spaces.addMember", { ...mut("link"), spaceId, ...project });
  await rpc("echo.policy.update", {
    ...mut("policy"),
    spaceId,
    patch: {
      handleSmallThings: true,
      reviewEnabled: true,
      reviewMaxRounds: 1,
      orchestratorProfile: {
        provider: "codex",
        model: modelFor("orchestrator").model,
        options: modelFor("orchestrator").options,
      },
      workerModelSelection: modelFor("worker"),
      ...(index === 0 ? {} : { reviewModelSelection: modelFor("review") }),
      actionModelSelection: modelFor("action"),
    },
  });
  await rpc("echo.orchestrator.ensureThread", { ...mut("thread"), spaceId });
  const auth = await orchestratorLease(fixture, spaceId);
  return { spaceId, project, auth };
}

async function exercise(session: Session) {
  const {
    fixture,
    client: { rpc, mcp, mut },
    db,
  } = session;
  const teams = await Promise.all(
    Array.from({ length: spaces }, (_, i) => createSpace(session, i)),
  );
  // Cross both the old implicit 40-call cap and the new UI suggestion on
  // a single lease per Space. A suggested value must never become policy.
  const callsPerTurn = 260;
  await timed(`${teams.length * callsPerTurn} uncapped tool calls`, async () => {
    await Promise.all(
      teams.map(async ({ spaceId, auth }) => {
        for (let turnCall = 1; turnCall <= callsPerTurn; turnCall++) {
          const { remainingBudgets } = await mcp<{
            remainingBudgets: { maxToolCallsPerRun: number | null };
          }>(auth, "echo_get_context", { spaceId, sections: ["remainingBudgets"] });
          assert.equal(remainingBudgets.maxToolCallsPerRun, null);
        }
      }),
    );
  });
  const slots = teams.flatMap((team) =>
    Array.from({ length: workersPerSpace }, (_, slot) => ({ ...team, slot })),
  );
  const before = { ...fixture.counters };
  const workers = await timed("worker fan-out and review", async () => {
    const launched = await Promise.all(
      slots.map(async ({ spaceId, project, slot, auth }) => {
        // Reusing the same key across Spaces must not merge their work. Race
        // two copies within each Space to model a lost client response.
        const request = {
          ...project,
          purpose: "work",
          idempotencyKey: `worker-${slot}`,
          prompt: `Produce the offline review fixture change. Verify component ${slot}.`,
        };
        const launch = () => mcp<Receipt>(auth, "echo_launch_thread", request);
        const [first, retry] = await Promise.all([launch(), launch()]);
        for (const result of [first, retry]) {
          assert(
            ["executed", "queued", "done"].includes(result.outcome),
            "Launch " + result.outcome,
          );
          assert(result.effectId, "Missing effect receipt");
        }
        assert.equal(first.effectId, retry.effectId, "A retried launch created a second effect");
        return { spaceId, effectId: first.effectId, request };
      }),
    );
    assert.equal(new Set(launched.map((w) => w.effectId)).size, total);
    const finished = db.prepare(
      "SELECT count(*) n FROM active_review WHERE finished_at IS NOT NULL",
    );
    await waitFor(fixture, () => {
      const reviews = fixture.counters.reviews - before.reviews;
      const analyses = fixture.counters.analyses - before.analyses;
      const completed = Number(finished.get()?.n);
      if (reviews < total || analyses < total || completed < total)
        return `worker outcomes (${reviews} reviews, ${completed}/${total} complete, ${analyses} analyses)`;
    });
    return launched;
  });
  const decisions = verifyWorkers(db, workers);

  await timed("side chats", async () => {
    await Promise.all(
      teams.map(async ({ spaceId }) => {
        const action = decisions.find((a) => a.spaceId === spaceId);
        assert(action, "No review Action for this Space");
        const payload = {
          ...mut("ask"),
          actionId: action.actionId,
          question: "What do you recommend?",
        };
        const ask = () => rpc<{ answer: string }>("echo.actions.askFirst", payload);
        const [result, replay] = await Promise.all([ask(), ask()]);
        assert.equal(result.answer, "Fixture answer for the offline UI test.");
        assert.deepEqual(replay, result);
      }),
    );
  });

  const paused = await rpc<{ pauseId: string }>(control, { ...mut("pause"), operation: "pause" });
  assert(paused.pauseId, "Pause did not return a token");
  await timed("concurrent answers and retries", () =>
    Promise.all(
      decisions.map(async ({ actionId, spaceId }) => {
        const payload = { ...mut("resolve"), actionId, resolution: { optionId: "approve_review" } };
        const resolve = () => rpc<Action>("echo.actions.resolve", payload);
        const [result, replay] = await Promise.all([resolve(), resolve()]);
        assert.equal(result.status, "resolved");
        assert.equal(result.id, actionId);
        assert.equal(result.spaceId, spaceId);
        assert.deepEqual(replay, result, "Action replay returned a different receipt");
      }),
    ),
  );
  verifyPending(db, decisions);
  assert.equal(fixture.counters.reviews - before.reviews, total, "Duplicate review");
  assert.equal(
    fixture.counters.clarifications - before.clarifications,
    spaces,
    "Duplicate clarification",
  );
  verifyTurns(db, session.turns, "worker", total);
  verifyTurns(db, session.turns, "review", total, teams[0]!.spaceId);
  verifyTurns(db, session.turns, "action", spaces);
  return { workers, decisions, pauseId: paused.pauseId };
}

function verifyWorkers(db: DatabaseSync, workers: { effectId: string; spaceId: string }[]) {
  const rows = db
    .prepare(`SELECT o.effect_id, o.space_id, c.thread_id, r.id AS report, a.id AS action_id
    FROM worker_operation o
    JOIN worker_command_receipt c ON c.effect_id=o.effect_id
    LEFT JOIN worker_result r ON r.environment_id=c.environment_id AND r.thread_id=c.thread_id
      AND r.run_id=c.run_id AND r.space_id=o.space_id
    LEFT JOIN action a ON a.environment_id=c.environment_id AND a.thread_id=c.thread_id
      AND a.space_id=o.space_id AND a.kind='review' AND a.source='engine'
    WHERE o.tool='echo_launch_thread' AND o.state='executed'`)
    .all();
  assert.equal(rows.length, total, "Missing or duplicate worker launches");
  assert.equal(new Set(rows.map((r) => r.thread_id)).size, total, "Unexpected shared worker");
  return workers.map((worker) => {
    const row = rows.find((r) => r.effect_id === worker.effectId);
    assert.equal(row?.space_id, worker.spaceId, "Worker attributed to another Space");
    assert(row?.report, "Worker report missing or attributed to the wrong run");
    assert(typeof row.action_id === "string", "Missing human review Action for a worker");
    return { spaceId: worker.spaceId, actionId: row.action_id };
  });
}

function verifyPending(db: DatabaseSync, decisions: Decision[]) {
  const pending = db.prepare("SELECT space_id, reason FROM pending_wake").all();
  for (const { spaceId, actionId } of decisions) {
    const queued = pending.filter((r) => String(r.reason).includes(actionId));
    assert.equal(queued.length, 1, "Expected exactly one pending wake per answer");
    assert.equal(queued[0]?.space_id, spaceId);
  }
}

async function recover(
  { turns, fixture, client: { rpc, mut, mcp }, db }: Session,
  state: Awaited<ReturnType<typeof exercise>>,
) {
  const { pauseId, decisions, workers } = state;
  const snapshot = await rpc<EchoSnapshot>("echo.sync.snapshot");
  assert.equal(snapshot.automationPause, pauseId, "Restart cleared pause");
  assert.equal(fixture.counters.requests, 0, "Restart ran a turn while paused");
  for (const decision of decisions) {
    const action = snapshot.actions.find((a) => a.id === decision.actionId);
    assert.equal(action?.status, "resolved");
    assert.equal(action.spaceId, decision.spaceId);
    assert.equal(action.resolution?.optionId, "approve_review");
  }
  verifyPending(db, decisions);
  assert.deepEqual(verifyWorkers(db, workers), decisions);
  const resumed = await rpc<{ paused: boolean }>(control, {
    ...mut("resume"),
    operation: "resume",
    pauseId,
  });
  assert.equal(resumed.paused, false);
  await waitFor(fixture, async () => {
    const { wakes } = await rpc<EchoSnapshot>("echo.sync.snapshot");
    const rows = wakes.filter((wake) => decisions.some((d) => wake.reason.includes(d.actionId)));
    const settled = rows.filter((r) => r.status === "settled");
    if (settled.length < spaces)
      return `settled Spaces (${settled.length}/${spaces}, ${rows.map((r) => r.status)})`;
    assert.equal(rows.length, spaces, "Expected a single batched wake per Space");
    assert.equal(new Set(rows.map((r) => r.orchestratorThreadId)).size, spaces, "Cross-Space wake");
    for (const { actionId, spaceId } of decisions) {
      const matches = rows.filter((r) => r.reason.includes(actionId));
      assert.equal(matches.length, 1, "Missing or duplicate Action continuation");
      assert.equal(matches[0]?.spaceId, spaceId, "Answer crossed Space boundaries");
      assert(matches[0].runId && matches[0].orchestratorThreadId, "Missing native turn");
    }
  });
  // Replay launch requests after a restart with fresh leases. In-memory
  // deduplication alone cannot satisfy this check.
  await Promise.all(
    [...new Set(workers.map((w) => w.spaceId))].map(async (spaceId) => {
      const auth = await orchestratorLease(fixture, spaceId);
      await Promise.all(
        workers
          .filter((w) => w.spaceId === spaceId)
          .map(async (w) => {
            const replay = await mcp<Receipt>(auth, "echo_launch_thread", w.request);
            assert.equal(replay.effectId, w.effectId);
            assert.equal(replay.outcome, "executed");
          }),
      );
    }),
  );
  assert.deepEqual(verifyWorkers(db, workers), decisions);
  assert.equal(fixture.counters.reviews, 0, "Restart duplicated review work");
  assert(fixture.counters.wakes >= spaces, "No native wake for a resumed Space");
  verifyTurns(db, turns, "orchestrator", spaces);
}

async function stopActiveTurns({ fixture, client: { rpc, mcp, mut }, turns, runs, db }: Session) {
  const teams = db
    .prepare(`SELECT space_id, environment_id, min(thread_id) thread_id FROM managed_thread
      WHERE purpose='work' AND managed=1 GROUP BY space_id, environment_id`)
    .all();
  assert.equal(teams.length, spaces);
  const lookup = db.prepare("SELECT run_id FROM worker_command_receipt WHERE effect_id=?");
  const followUp = async (
    spaceId: string,
    environmentId: string,
    threadId: string,
    message: string,
  ) => {
    const auth = await orchestratorLease(fixture, spaceId);
    const receipt = await mcp<Receipt>(auth, "echo_send_message", {
      environmentId,
      threadId,
      message,
      idempotencyKey: message,
    });
    assert(["executed", "queued"].includes(receipt.outcome), "Worker message " + receipt.outcome);
    await waitFor(fixture, () =>
      lookup.get(receipt.effectId)?.run_id ? undefined : "worker receipt",
    );
    return String(lookup.get(receipt.effectId)?.run_id);
  };
  const send = (spaceId: string, message: string) =>
    rpc<{ threadId: string; runId: string }>("echo.orchestrator.send", {
      ...mut("send"),
      spaceId,
      message,
    });
  const targets = await Promise.all(
    teams.map(async (row) => {
      const spaceId = String(row.space_id);
      const threadId = String(row.thread_id);
      const message = (text: string) =>
        followUp(spaceId, String(row.environment_id), threadId, text);
      const worker = await message("[swarm:hold] Run final checks.");
      const queued = await message("Send the results when the checks finish.");
      const orchestrator = await send(spaceId, "[swarm:hold] Coordinate final checks.");
      return { spaceId, threadId, worker, queued, orchestrator, message };
    }),
  );
  const verifyRuns = async (active: "running" | "interrupted", next: "queued" | "cancelled") => {
    await Promise.all(
      targets.map(({ threadId, worker, queued, orchestrator }) =>
        waitFor(fixture, async () => {
          const [work, chat] = await Promise.all([runs(threadId), runs(orchestrator.threadId)]);
          const states = [
            work.find((r) => r.id === worker)?.status,
            work.find((r) => r.id === queued)?.status,
            chat.find((r) => r.id === orchestrator.runId)?.status,
          ];
          if (states[0] !== active || states[1] !== next || states[2] !== active)
            return `native ${active}/${next}/${active}, saw ${states.join("/")}`;
          // The projection can report "running" before the adapter starts.
          // Wait for both provider observations before issuing Stop all.
          if (active === "running") {
            for (const id of [worker, orchestrator.runId]) {
              if (!turns.some((t) => t.runId === id)) return `provider start for ${id}`;
            }
          }
        }),
      ),
    );
    for (const { worker, queued, orchestrator } of targets) {
      for (const id of [worker, orchestrator.runId])
        assert.equal(turns.filter((t) => t.runId === id).length, 1);
      assert(!turns.some((t) => t.runId === queued), "A queued message reached the provider");
    }
  };
  await verifyRuns("running", "queued");
  const stop = await rpc<{
    paused: boolean;
    pauseId: string;
    failures: string[];
    interrupted: number;
  }>(control, { ...mut("stop"), operation: "stop" });
  assert.deepEqual(stop.failures, []);
  assert.equal(stop.paused, true);
  assert.equal(stop.interrupted, spaces * 2);
  await verifyRuns("interrupted", "cancelled");
  const resumed = await rpc<{ paused: boolean }>(control, {
    ...mut("resume"),
    operation: "resume",
    pauseId: stop.pauseId,
  });
  assert.equal(resumed.paused, false);
  // Send fresh work through each stopped thread to detect any held queue
  // that revives cancelled messages or blocks the next explicit turn.
  await Promise.all(
    targets.map(async ({ spaceId, threadId, message, orchestrator }) => {
      const worker = await message("Start a fresh check.");
      const chat = await send(spaceId, "Start a new plan.");
      assert.equal(chat.threadId, orchestrator.threadId);
      await waitFor(fixture, async () => {
        const [work, conversation] = await Promise.all([runs(threadId), runs(chat.threadId)]);
        if (
          !work.some((r) => r.id === worker && r.status === "completed") ||
          !conversation.some((r) => r.id === chat.runId && r.status === "completed")
        )
          return "new work after resume";
      });
    }),
  );
  await verifyRuns("interrupted", "cancelled");
}

async function timed<T>(label: string, run: () => Promise<T>) {
  const start = performance.now();
  try {
    return await run();
  } finally {
    console.log(`[swarm] ${label} took ${Math.round(performance.now() - start)} ms`);
  }
}

async function main() {
  const home = mkdtempSync(join(tmpdir(), "echo-swarm-"));
  try {
    const state = await timed("initial server", () => withServer(home, exercise));
    await withServer(home, async (session) => {
      await timed("resume and fan-in after restart", () => recover(session, state));
      await timed("stop active and queued work, then resume", () => stopActiveTurns(session));
    });
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  console.log(
    `[swarm] PASS: ${spaces} Spaces, ${total} workers, ${total} reviews, ${total} decisions, ${2 * spaces} interruptions, ${spaces} queued runs cancelled`,
  );
}

await main();
