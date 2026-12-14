import assert from "node:assert/strict";
import { test } from "node:test";
import type { DemoClient } from "./client.ts";
import { continueRollout, rolloutWake } from "./story-rollout.ts";
import {
  CLARIFICATIONS,
  CONVERSATION,
  WORKERS,
  storyReply,
  type StoryWorker,
} from "./story-script.ts";

function reply(text: string, threadId = "studio") {
  return storyReply({ threadId, text, fromAgent: false });
}

test("the studio answers every seeded prompt with the corresponding evidence", () => {
  for (const worker of Object.values<StoryWorker>(WORKERS)) {
    const actual = reply(worker.prompt);
    assert.equal(actual.text, worker.reply);
    assert.deepEqual(actual.report, worker.report);
    assert.deepEqual(actual.diff, worker.diff);
  }
  for (const entry of Object.values(CONVERSATION)) assert.equal(reply(entry.ask).text, entry.reply);
  for (const entry of Object.values(CLARIFICATIONS)) {
    assert.equal(reply(entry.ask, "thr_clarification_studio").text, entry.reply);
  }
  assert.match(reply("Can you deploy this now?").text, /simulated agent/);
});

test("studio wake updates answer the current event even when reports quote an earlier prompt", () => {
  const wake = (reason: string) =>
    reply(
      [
        "# Wake Update",
        "Scope: Loftline (space_sample)",
        'Reason: <UNTRUSTED_WORKER_OUTPUT source="wake context">',
        reason,
        "</UNTRUSTED_WORKER_OUTPUT>",
        CONVERSATION.loftlineRisk.ask,
        '- Goal [old] "Previous release"',
        '- Goal [new] "Ship Loftline 2.4"',
      ].join("\n"),
    ).text;
  assert.match(wake("New Goal [new]. Inspect its checks."), /Ship Loftline 2\.4/);
  assert.match(wake("Action [rollout] resolved by user"), /your answer for Loftline/);
  assert.match(wake("Worker operation launch unknown."), /reached the worker/);
  assert.match(wake("Worker operation launch done."), /open checks/);
});

const decision =
  "Action [act_1] resolved by user. Read echo_read_action for the decision and continue accordingly. Choice: ";
function packet(scope: string, reason: string) {
  return [
    "# Wake Packet",
    "Scope: " + scope + " (space_sample)",
    'Reason: <UNTRUSTED_WORKER_OUTPUT source="wake context">',
    reason,
    "</UNTRUSTED_WORKER_OUTPUT>",
  ].join("\n");
}
const project = { environmentId: "local", projectId: "sample" };
function tools(replies: Record<string, unknown>) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const mcp: DemoClient["mcp"] = async <T>(
    authorization: string,
    name: string,
    args: Record<string, unknown>,
  ) => {
    assert.equal(authorization, "sample");
    assert.ok(Object.hasOwn(replies, name), "Unexpected call to " + name);
    calls.push({ name, args });
    return replies[name] as T;
  };
  return { mcp, calls };
}

test("only an approved release or completed settings wake can request the scoped simulation", async () => {
  assert.equal(rolloutWake(packet("Loftline", decision + "hold.")), undefined);
  assert.equal(rolloutWake(packet("Root", decision + "start.")), undefined);
  assert.equal(
    rolloutWake(packet("Loftline", "A different event.") + "\n" + decision + "start."),
    undefined,
  );
  for (const [name, choice, resolution] of [
    ["Loftline", "start", { optionId: "start" }],
    [
      "Kestrel",
      "written answer",
      { answers: { share: "5% of traffic", soak: "2h", promote: "no" } },
    ],
  ] as const) {
    const wake = rolloutWake(packet(name, decision + choice + "."));
    assert.ok(wake);
    const action = {
      id: "act_1",
      source: "orchestrator",
      status: "resolved",
      resolvedBy: "user",
      spaceId: "space_sample",
      checkId: "check_1",
      ask: wake.stage.ask,
      resolution,
    };
    const { mcp, calls } = tools({
      echo_read_action: { action },
      echo_get_context: {
        goals: [{ id: "goal", status: "active" }],
        checks: [{ id: "check_1", text: wake.stage.check, status: "active", goalId: "goal" }],
      },
      echo_launch_thread: { outcome: name === "Loftline" ? "queued" : "needs_approval" },
    });
    const text = await continueRollout(wake, project, mcp, "sample");
    assert.match(text ?? "", name === "Loftline" ? /simulated worker/ : /Approve/);
    assert.deepEqual(calls.at(-1)?.args, {
      ...project,
      checkId: "check_1",
      purpose: "work",
      title: wake.stage.worker.title,
      prompt: wake.stage.worker.prompt,
      idempotencyKey: "story-rollout-act_1",
    });
    const wrong = tools({
      echo_read_action: { action: { ...action, resolution: { optionId: "hold" } } },
    });
    assert.equal(await continueRollout(wake, project, wrong.mcp, "sample"), undefined);
    assert.deepEqual(
      wrong.calls.map((c) => c.name),
      ["echo_read_action"],
    );
  }
});

test("the simulation accounts for reviewed evidence and leaves the worker decision with the person", async () => {
  const worker = WORKERS.rehearsal;
  const wake = rolloutWake(
    packet("Loftline", "Thread settled") + "\nWorker result IDs: result\n" + worker.report.summary,
  );
  assert.ok(wake);
  for (const analysis of ["pending", "complete"]) {
    const body = [
      {
        section: "summary",
        resultId: "result",
        ...project,
        outcome: "completed",
        analysis,
        title: worker.title,
        summary: worker.report.summary,
      },
      {
        section: "decisions",
        text: worker.report.decisions[0].question,
        disposition: { kind: "action" },
      },
      { section: "review", id: "review" },
    ];
    const { mcp, calls } = tools({
      echo_read_worker_result: {
        revision: 1,
        truncated: false,
        content:
          '<UNTRUSTED_WORKER_OUTPUT source="worker report">\n' +
          JSON.stringify(body) +
          "\n</UNTRUSTED_WORKER_OUTPUT>",
      },
      echo_account_item: {},
    });
    const text = await continueRollout(wake, project, mcp, "sample");
    if (analysis === "pending") {
      assert.equal(text, undefined);
      assert.equal(calls.length, 1);
    } else {
      assert.match(text ?? "", /17.8 ms/);
      assert.equal(calls[1]?.args.itemId, "review");
      assert.equal(calls[1]?.args.outcome, "handled");
    }
  }
});
