// Run with Node's test runner after preparing the local T3 worktree and dependencies.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { seedAndPairDemo } from "../workspace.ts";
import { getFreePort } from "../../shared/server-process.ts";
import { createDemoClient } from "../../offline/client.ts";
import { launchStoryFixture } from "./fixture.ts";
import { WORKERS } from "../../offline/story/script.ts";

interface Action {
  id: string;
  source: string;
  sourceRef: string | null;
  spaceId: string;
  threadId: string | null;
  checkId: string | null;
  status: string;
  ask: string;
}
interface Work {
  workers: { threadId: string; title: string; status: string }[];
  results: { id: string; threadId: string; analysis: string; handledAt: string | null }[];
}
interface Snapshot {
  actions: Action[];
  wakes: { spaceId: string | null; status: string; reason: string; eventIds: string[] }[];
}

test(
  "the offline Loftline and Kestrel decisions each advance to one simulated worker and a linked question",
  { timeout: 600_000 },
  async (t) => {
    const home = mkdtempSync(join(tmpdir(), "echo-story-rollout-"));
    t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
    const port = await getFreePort();
    const fixture = launchStoryFixture(home, port);
    const onExit = () => fixture.child.kill();
    process.once("exit", onExit);
    try {
      const { baseUrl, sessionCookie, story } = await seedAndPairDemo(fixture, home, port, {
        scenario: "story",
      });
      assert.ok(story);
      const { rpc, mut } = createDemoClient(baseUrl, sessionCookie);
      const snapshot = (): Promise<Snapshot> => rpc<Snapshot>("echo.sync.snapshot");
      const initial = (await snapshot()).actions;
      const retryCount = fixture.counters.retries;

      for (const [scope, key, worker, resolution] of [
        ["loftline", "rollout", WORKERS.rehearsal, { optionId: "start" }],
        [
          "kestrel",
          "settings",
          WORKERS.guardrails,
          { answers: { share: "10% of traffic", soak: "30m", promote: "no" } },
        ],
      ] as const) {
        const spaceId: string | undefined = story.spaces[scope];
        assert.ok(spaceId);
        const selected: Action | undefined = initial.find(
          (a) => a.id === story.actions[key] && a.spaceId === spaceId,
        );
        assert.ok(selected?.checkId);
        assert.equal(selected.status, "open");
        const work = (): Promise<Work> => rpc<Work>("echo.orchestrator.work", { spaceId });
        const threads = (value: Work) => value.workers.filter((w) => w.title === worker.title);
        assert.equal(threads(await work()).length, 0);
        const input = { ...mut("resolve"), actionId: selected.id, resolution };
        await rpc("echo.actions.resolve", input);
        // A repeated delivery of the same RPC must not start another worker.
        await rpc("echo.actions.resolve", input);
        let approved = false;
        const deadline = Date.now() + 90_000;
        for (;;) {
          fixture.assertIsolated();
          const { actions, wakes }: Snapshot = await snapshot();
          const open: Action[] = actions.filter(
            (a) => a.spaceId === spaceId && a.status === "open",
          );
          const turns: Snapshot["wakes"] = wakes.filter((w) => w.spaceId === spaceId);
          const answered = turns.some(
            (w) => w.status === "settled" && w.reason.includes("Action [" + selected.id + "]"),
          );
          const gate: Action | undefined = open.find(
            (a) => a.ask === "Start “" + worker.title + "”?",
          );
          const current = await work();
          const launched = threads(current);
          const stalled: Action | undefined = open.find((a) =>
            /^(?:How should Echo continue|Resume coordination)/u.test(a.ask),
          );
          assert.equal(stalled?.ask, undefined, scope + " unexpectedly stalled");
          assert.ok(launched.length <= 1, "Duplicate " + worker.title);
          // Wait for the Orchestrator's request to finish before responding.
          // The gate appears in the snapshot while that turn is still running.
          if (gate && !approved && answered) {
            assert.equal(gate.source, "orchestrator");
            assert.equal(gate.checkId, selected.checkId);
            assert.equal(launched.length, 0);
            await rpc("echo.actions.resolve", {
              ...mut("approve"),
              actionId: gate.id,
              resolution: { optionId: "approve" },
            });
            approved = true;
          }
          const thread = launched[0];
          const report = current.results.find((r) => r.threadId === thread?.threadId);
          const next = open.find((a) => a.ask === worker.report.decisions[0].question);
          const reviewed =
            report && turns.some((w) => w.status === "settled" && w.eventIds.includes(report.id));
          if (thread && report?.handledAt && next && reviewed) {
            assert.equal(next.threadId, thread.threadId);
            assert.equal(next.sourceRef, report.id);
            assert.equal(next.checkId, selected.checkId);
            if (scope === "kestrel") assert.equal(approved, true);
            t.diagnostic(scope + " linked its simulated report to the next decision");
            break;
          }
          if (Date.now() > deadline) {
            assert.fail(
              JSON.stringify({
                scope,
                approved,
                launched,
                report,
                open: open.map((a) => a.ask),
                turns: turns.slice(0, 4),
                counters: fixture.counters,
              }),
            );
          }
          await delay(350);
        }
      }
      const final = await snapshot();
      assert.equal(
        fixture.counters.retries,
        retryCount,
        "A Goal repeated its follow-through prompt " +
          JSON.stringify(final.wakes.filter((w) => w.reason.includes("follow_through"))),
      );
      for (const worker of [WORKERS.rehearsal, WORKERS.guardrails]) {
        const linked = final.actions.filter((a) => a.ask === worker.report.decisions[0].question);
        assert.equal(linked.length, 1);
        assert.equal(linked[0]?.status, "open");
      }
    } catch (error) {
      const problems = fixture
        .logTail()
        .split("\n")
        .filter((line) => line.startsWith("[story]"));
      if (problems.length) t.diagnostic(problems.join("\n"));
      throw error;
    } finally {
      await fixture.finish();
      process.off("exit", onExit);
    }
  },
);
