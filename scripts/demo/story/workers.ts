import { setTimeout as delay } from "node:timers/promises";
import { WORKERS } from "../../offline/story/script.ts";
import type { DemoClient } from "../../offline/client.ts";
import { createdActionId, orchestratorLease, type CreatedAction } from "../dataset.ts";
import type { StoryFixture } from "./fixture.ts";
import type { StoryWorkspace } from "./setup.ts";

interface Work {
  readonly workers: ReadonlyArray<{
    readonly threadId: string;
    readonly title?: string;
  }>;
  readonly results: ReadonlyArray<{
    readonly id: string;
    readonly threadId: string;
    readonly analysis?: string;
    readonly handledAt: string | null;
    readonly items: ReadonlyArray<{
      readonly id: string;
      readonly kind: string;
      readonly disposition?: unknown;
    }>;
  }>;
}

export interface StorySnapshot {
  readonly spaces: ReadonlyArray<unknown>;
  readonly goals: ReadonlyArray<unknown>;
  readonly actions: ReadonlyArray<{
    readonly id: string;
    readonly source: string;
    readonly kind: string;
    readonly status: string;
    readonly ask: string;
    readonly spaceId: string | null;
  }>;
}

type WorkerKey = keyof typeof WORKERS;
type Job = {
  readonly key: WorkerKey;
  readonly spaceId: string;
  readonly project: keyof StoryWorkspace["projects"];
  readonly checkId?: string;
};
export type StoryRunner = ReturnType<typeof storyRunner>;

export function storyRunner(
  fixture: StoryFixture,
  { mut, rpc, mcp }: DemoClient,
  projects: StoryWorkspace["projects"],
) {
  // An Orchestrator acts under a lease for its workspace, and a workspace has one
  // live lease. If Echo wakes the real Orchestrator between the lease and the call,
  // the call is refused before it does anything, so it is safe to ask again.
  const act = async <T = unknown>(
    scope: string,
    tool: string,
    args: Record<string, unknown>,
  ): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      const authorization = await orchestratorLease(fixture, scope);
      try {
        return await mcp<T>(authorization, tool, args);
      } catch (error) {
        if (attempt >= 8 || !/Invalid or expired orchestrator bearer token/u.test(String(error)))
          throw error;
        await delay(250);
      }
    }
  };

  const create = async (spaceId: string, input: Record<string, unknown>) =>
    createdActionId(await act<CreatedAction>(spaceId, "echo_create_action", input));

  // The engine and the simulated agent settle in the background. Nothing more is
  // sent until the fixture has stopped counting new turns, wakes and reviews.
  const quiet = async (label: string, still = 2_500, limit = 240_000) => {
    const deadline = Date.now() + limit;
    let seen = "";
    let since = Date.now();
    while (Date.now() < deadline) {
      const now = JSON.stringify(fixture.counters);
      if (now !== seen) [seen, since] = [now, Date.now()];
      else if (Date.now() - since >= still) return;
      await delay(200);
    }
    throw new Error("The story did not settle after " + label + ".");
  };

  // A worker is launched by its Space's Orchestrator, runs one simulated turn and
  // hands back a structured report. The Orchestrator then closes the report's
  // review item, as a real one does once nothing in the report is left unowned.
  const threads = new Map<WorkerKey, { threadId: string; environmentId: string }>();
  const excerpt = (key: WorkerKey) => {
    const thread = threads.get(key);
    if (!thread) throw new Error(`Missing worker for story excerpt: ${key}`);
    return { kind: "thread_excerpt", ...thread, maxChars: 900 };
  };
  const run = async (jobs: readonly Job[]) => {
    for (const job of jobs) {
      await act(job.spaceId, "echo_launch_thread", {
        ...projects[job.project],
        purpose: "work",
        title: WORKERS[job.key].title,
        prompt: WORKERS[job.key].prompt,
        ...(job.checkId ? { checkId: job.checkId } : {}),
        idempotencyKey: "story-" + job.key,
      });
    }
    const open = new Map(jobs.map((job) => [job.key, job]));
    const approved = new Set<WorkerKey>();
    const deadline = Date.now() + 300_000;
    while (open.size) {
      if (Date.now() > deadline) {
        throw new Error("Story workers did not report: " + [...open.keys()].join(", "));
      }
      // A Space whose policy asks before starting work raises an approval for the
      // launch. The person approves it, and only then does the worker start.
      let gates: StorySnapshot["actions"] | undefined;
      for (const spaceId of new Set([...open.values()].map((job) => job.spaceId))) {
        const work = await rpc<Work>("echo.orchestrator.work", { spaceId });
        for (const job of [...open.values()].filter((entry) => entry.spaceId === spaceId)) {
          const thread = work.workers.find((entry) => entry.title === WORKERS[job.key].title);
          if (!thread && !approved.has(job.key)) {
            gates ??= (await rpc<StorySnapshot>("echo.sync.snapshot", {})).actions;
            const gate = gates.find(
              (action) =>
                action.spaceId === spaceId &&
                action.status === "open" &&
                action.ask === "Start “" + WORKERS[job.key].title + "”?",
            );
            if (gate) {
              await rpc("echo.actions.resolve", {
                ...mut("start"),
                actionId: gate.id,
                resolution: { optionId: "approve" },
              });
              approved.add(job.key);
            }
            continue;
          }
          const result = thread && work.results.find((entry) => entry.threadId === thread.threadId);
          if (!thread || !result) continue;
          threads.set(job.key, {
            threadId: thread.threadId,
            environmentId: projects[job.project].environmentId,
          });
          if (result.handledAt) {
            open.delete(job.key);
            continue;
          }
          if (result.analysis !== "complete" && result.analysis !== "not_required") continue;
          // Echo lists every line of a report it could not classify as settled. The
          // Orchestrator reads each one and closes the report's own review item last.
          const detail = await rpc<Work>("echo.orchestrator.work", {
            spaceId,
            resultId: result.id,
          });
          const items = detail.results.find((entry) => entry.id === result.id)?.items ?? [];
          const pending = items.filter((item) => !item.disposition && item.kind === "review");
          const order = [
            ...pending.filter((item) => item.id !== "review"),
            ...pending.filter((item) => item.id === "review"),
          ];
          try {
            for (const item of order.length ? order : [{ id: "review" }]) {
              await act(spaceId, "echo_account_item", {
                resultId: result.id,
                itemId: item.id,
                outcome: "handled",
                reason:
                  item.id === "review"
                    ? "Read the report against its Goal. Each decision it leaves open is raised as an Action."
                    : "Read as a statement of the result. It asks for no further step.",
              });
            }
            open.delete(job.key);
          } catch (error) {
            if (!/Wait for analysis|Stale worker report|Disposition conflict/u.test(String(error)))
              throw error;
          }
        }
      }
      await delay(150);
    }
    await quiet("the worker reports");
  };
  return {
    create,
    quiet,
    run,
    excerpt,
    get workerCount() {
      return threads.size;
    },
  };
}
