// The demo story as plain data: what each simulated participant is asked and what
// it says. The seeder sends these prompts through Echo's real interfaces and the
// story adapter answers them, so this file is the only place the two must agree.
//
// Northlight is a fictional studio. Loftline 2.4 ships a rebuilt renderer and
// Kestrel moves it to customers in stages. Every name, number and path is invented.

export interface StoryDiff {
  readonly repository: string;
  readonly branch: string;
  readonly files: ReadonlyArray<{
    readonly path: string;
    readonly additions: number;
    readonly deletions: number;
    readonly patch: string;
  }>;
}

/** The structured result a worker hands back, in the shape of Echo's worker report. */
export interface StoryReport {
  readonly version: 1;
  readonly outcome: "completed" | "partial" | "blocked" | "failed";
  readonly summary: string;
  readonly changes: ReadonlyArray<StoryClaim>;
  readonly verification: ReadonlyArray<StoryClaim>;
  readonly evidence: ReadonlyArray<{ readonly key: string; readonly description: string }>;
  readonly decisions: ReadonlyArray<{
    readonly key: string;
    readonly subject?: string;
    readonly question: string;
    readonly context?: string;
    readonly options: ReadonlyArray<{
      readonly key: string;
      readonly label: string;
      readonly consequence?: string;
    }>;
    readonly allowCustom: boolean;
    readonly evidenceKeys: ReadonlyArray<string>;
  }>;
  readonly blockers: ReadonlyArray<never>;
  readonly nextSteps: ReadonlyArray<never>;
}
interface StoryClaim {
  readonly text: string;
  readonly evidenceKeys: ReadonlyArray<string>;
}

export interface StoryWorker {
  readonly title: string;
  readonly prompt: string;
  readonly reply: string;
  readonly report: StoryReport;
  readonly diff?: StoryDiff;
}

const claim = (text: string, ...evidenceKeys: string[]): StoryClaim => ({ text, evidenceKeys });

// Initial decisions come from the Orchestrator. The interactive rehearsal returns
// its new question through the worker report so Echo links it to the actual run.
const report = (
  summary: string,
  parts: {
    readonly changes?: ReadonlyArray<StoryClaim>;
    readonly verification?: ReadonlyArray<StoryClaim>;
    readonly evidence?: Readonly<Record<string, string>>;
  },
): StoryReport => ({
  version: 1,
  outcome: "completed",
  summary,
  changes: parts.changes ?? [],
  verification: parts.verification ?? [],
  evidence: Object.entries(parts.evidence ?? {}).map(([key, description]) => ({
    key,
    description,
  })),
  decisions: [],
  blockers: [],
  nextSteps: [],
});

const patch = (path: string, removed: ReadonlyArray<string>, added: ReadonlyArray<string>) =>
  [
    `diff --git a/${path} b/${path}`,
    removed.length ? `--- a/${path}` : "--- /dev/null",
    `+++ b/${path}`,
    `@@ -${removed.length ? "1," + removed.length : "0,0"} +1,${added.length} @@`,
    ...removed.map((line) => "-" + line),
    ...added.map((line) => "+" + line),
  ].join("\n");

export const ROLLOUT_ASK = "Start the staged rollout of Loftline 2.4?";
export const SETTINGS_ASK = "Set up the production rollout for Loftline 2.4";
export const WORKERS = {
  guardrails: {
    title: "Check the Kestrel rollback plan",
    prompt:
      "Review the Kestrel safety controls for the selected Loftline stage using only the offline staging drill. Identify one missing rollback threshold. Do not deploy or promote anything.",
    reply:
      "In the simulated staging drill, rollback took 41 seconds and all 200 sessions stayed connected. A rollback trigger still needs a threshold. The staging error rate was 0.02%. Nothing was deployed.",
    report: {
      ...report(
        "Simulated staging baseline: 0.02% errors. Rollback took 41 seconds. No traffic changed.",
        {
          verification: [claim("Rollback met the 60 second target.", "drill")],
          evidence: { drill: "Sample staging drill, 200 of 200 sessions stayed connected." },
        },
      ),
      decisions: [
        {
          key: "threshold",
          subject: "Kestrel rollback threshold",
          question: "Which error rate should stop the simulated Kestrel stage?",
          context:
            "The offline staging drill passed rollback in 41 seconds at 0.02% errors, and Kestrel needs a stop threshold before finishing the rollout plan.",
          options: [
            {
              key: "strict",
              label: "0.05% errors",
              consequence: "Halt the simulated stage earlier on small error spikes.",
            },
            {
              key: "normal",
              label: "0.10% errors",
              consequence: "Allow slightly higher noise before triggering rollback.",
            },
          ],
          allowCustom: false,
          evidenceKeys: ["drill"],
        },
      ],
    },
  },
  rehearsal: {
    title: "Rehearse the 10% Loftline rollout",
    prompt:
      "Simulate the approved 10% Loftline 2.4 stage offline. Compare slow frames on integrated GPUs with the studio sample and return a decision about wider testing. Leave all production traffic unchanged.",
    reply: [
      "The 10% rehearsal used synthetic traffic only. No deployment ran.",
      "",
      "| Sample | Mean frame time | p95 |",
      "| --- | --- | --- |",
      "| Studio | 11.2 ms | 13.6 ms |",
      "| Integrated GPUs | 11.9 ms | 17.8 ms |",
      "",
      "Both means fit the 12 ms budget. The slowest frames on integrated GPUs crossed the 16.7 ms frame interval for 60 fps. I recommend a longer GPU test before widening the sample.",
    ].join("\n"),
    report: {
      ...report(
        "Simulated 10% stage. Integrated GPUs averaged 11.9 ms, but p95 reached 17.8 ms against a 16.7 ms frame interval. No production traffic changed.",
        {
          verification: [claim("Both simulated means stayed below 12 ms.", "frames")],
          evidence: {
            frames:
              "Synthetic 10% sample. Studio p95 was 13.6 ms and integrated GPU p95 was 17.8 ms.",
          },
        },
      ),
      decisions: [
        {
          key: "gpu",
          subject: "10% rehearsal GPU frame time",
          question: "Extend the simulated 10% stage to investigate slow GPU frames?",
          context:
            "Integrated GPU p95 reached 17.8 ms against the 16.7 ms budget while production traffic remains unchanged. Kestrel needs your call before widening or stopping the rehearsal.",
          options: [
            {
              key: "extend",
              label: "Keep testing at 10%",
              consequence: "Run a longer simulated GPU check before considering wider traffic.",
            },
            {
              key: "stop",
              label: "Stop the rehearsal",
              consequence: "End the rehearsal now while integrated GPU p95 is investigated.",
            },
          ],
          allowCustom: false,
          evidenceKeys: ["frames"],
        },
      ],
    },
  },
  pooling: {
    title: "Pool viewport buffers across frames",
    prompt:
      "Remove the per-frame Float32Array allocations from the Loftline viewport hot path. Reuse pooled buffers across frames, reset them on resize, and report heap allocations per frame before and after.",
    reply: [
      "The viewport no longer allocates while it renders.",
      "",
      "**Delivered**",
      "- `FramePool` hands out typed arrays by size class and takes them back at the end of each frame.",
      "- `OrbitController` and `InstanceBatcher` borrow from the pool. Neither creates a `Float32Array` per frame any more.",
      "- A resize drops every pooled buffer, so no frame can read data sized for the previous canvas.",
      "",
      "**Checked**",
      "- `pnpm --filter @loftline/viewport test` passes, 52 of 52.",
      "- Heap allocations per frame went from 34 to 0 across 500 frames of the 120k-vertex scene.",
      "- Mean frame time went from 19.4 ms to 11.2 ms on the same scene.",
      "",
      "**Left open**",
      "- The change is on `renderer/frame-pool` and has not been merged.",
    ].join("\n"),
    report: report(
      "The viewport no longer allocates while it renders. The change is on renderer/frame-pool and has not been merged.",
      {
        changes: [
          claim(
            "FramePool hands out typed arrays by size class and takes them back at the end of each frame.",
          ),
          claim(
            "OrbitController and InstanceBatcher borrow from the pool. Neither creates a Float32Array per frame any more.",
          ),
          claim(
            "A resize drops every pooled buffer, so no frame can read data sized for the previous canvas.",
          ),
        ],
        verification: [
          claim("The viewport test suite passes, 52 of 52.", "tests"),
          claim(
            "Heap allocations per frame went from 34 to 0 across 500 frames of the 120k-vertex scene.",
            "heap",
          ),
          claim("Mean frame time went from 19.4 ms to 11.2 ms on the same scene.", "heap"),
        ],
        evidence: {
          tests: "pnpm --filter @loftline/viewport test, 52 passed and 0 failed.",
          heap: "Allocation and frame-time profile of 500 frames on the studio-120k scene, before and after.",
        },
      },
    ),
    diff: {
      repository: "northlight/loftline-viewport",
      branch: "renderer/frame-pool",
      files: [
        {
          path: "src/render/FramePool.ts",
          additions: 17,
          deletions: 0,
          patch: patch(
            "src/render/FramePool.ts",
            [],
            [
              "export class FramePool {",
              "  private readonly free = new Map<number, Float32Array[]>();",
              "  borrow(length: number): Float32Array {",
              "    return this.free.get(length)?.pop() ?? new Float32Array(length);",
              "  }",
              "  release(...buffers: Float32Array[]): void {",
              "    for (const buffer of buffers) this.sized(buffer.length).push(buffer);",
              "  }",
              "  reset(): void {",
              "    this.free.clear();",
              "  }",
              "  private sized(length: number): Float32Array[] {",
              "    let buffers = this.free.get(length);",
              "    if (!buffers) this.free.set(length, (buffers = []));",
              "    return buffers;",
              "  }",
              "}",
            ],
          ),
        },
        {
          path: "src/camera/OrbitController.ts",
          additions: 3,
          deletions: 2,
          patch: patch(
            "src/camera/OrbitController.ts",
            ["    const eye = new Float32Array(3);", "    const target = new Float32Array(3);"],
            [
              "    const eye = this.pool.borrow(3);",
              "    const target = this.pool.borrow(3);",
              "    this.frame.onEnd(() => this.pool.release(eye, target));",
            ],
          ),
        },
        {
          path: "src/render/InstanceBatcher.ts",
          additions: 2,
          deletions: 1,
          patch: patch(
            "src/render/InstanceBatcher.ts",
            ["    const matrices = new Float32Array(count * 16);"],
            [
              "    const matrices = this.pool.borrow(count * 16);",
              "    this.frame.onEnd(() => this.pool.release(matrices));",
            ],
          ),
        },
      ],
    },
  },
  benchmark: {
    title: "Benchmark the 2.4 renderer",
    prompt:
      "Run the Loftline renderer benchmark on the 120k-vertex studio scene for the 2.3 release and for the 2.4 candidate. Report mean and p95 frame time, and say whether 2.4 stays under the 12 ms budget.",
    reply: [
      "Loftline 2.4 stays inside the 12 ms frame budget on the studio scene.",
      "",
      "| Metric | 2.3 | 2.4 candidate |",
      "| --- | --- | --- |",
      "| Mean frame time | 19.4 ms | 11.2 ms |",
      "| p95 frame time | 27.9 ms | 13.6 ms |",
      "| Heap allocations per frame | 34 | 0 |",
      "",
      "**Checked**",
      "- `pnpm --filter @loftline/viewport bench --scene studio-120k --frames 500` ran three times for each build. The table shows the median run.",
      "- p95 is above 12 ms. The budget is defined on the mean, so the mean decided the result. The slowest frames are worth watching during the rollout.",
    ].join("\n"),
    report: report(
      "Loftline 2.4 stays inside the 12 ms frame budget on the studio scene: 11.2 ms mean against 19.4 ms on 2.3.",
      {
        verification: [
          claim("Mean frame time is 11.2 ms on the 2.4 candidate and 19.4 ms on 2.3.", "bench"),
          claim("p95 frame time is 13.6 ms on the 2.4 candidate and 27.9 ms on 2.3.", "bench"),
          claim("Heap allocations per frame are 0 on the 2.4 candidate and 34 on 2.3.", "bench"),
        ],
        evidence: {
          bench:
            "pnpm --filter @loftline/viewport bench --scene studio-120k --frames 500, median of three runs for each build.",
        },
      },
    ),
  },
  releaseNotes: {
    title: "Draft the 2.4 release notes",
    prompt:
      "Draft the Loftline 2.4 release notes and the migration guide for plugin authors. Cover the new renderer, the frame pool and the WebGL1 fallback, and list anything that still needs a decision.",
    reply: [
      "The release notes and the plugin migration guide are drafted in `docs/releases/2.4.md`.",
      "",
      "**Delivered**",
      "- Release notes cover the rebuilt renderer, the 42% lower frame time and the frame pool.",
      "- The migration guide tells plugin authors to borrow buffers from `FramePool` and not to keep them after a frame ends.",
      "",
      "**Left open**",
      "- The notes do not say whether 2.4 removes the WebGL1 fallback. That section is marked as undecided.",
    ].join("\n"),
    report: report(
      "The 2.4 release notes and the plugin migration guide are drafted. The WebGL1 section waits for a decision.",
      {
        changes: [
          claim(
            "Release notes cover the rebuilt renderer, the 42% lower frame time and the frame pool.",
            "draft",
          ),
          claim(
            "The migration guide tells plugin authors to borrow buffers from FramePool and not to keep them after a frame ends.",
            "draft",
          ),
        ],
        evidence: {
          draft: "docs/releases/2.4.md, with the WebGL1 fallback section marked as undecided.",
        },
      },
    ),
  },
  canaryPlan: {
    title: "Validate the canary plan in staging",
    prompt:
      "Validate the staged rollout plan for Loftline 2.4 in staging. Apply the weighted target groups, send 10% of staging traffic to the 2.4 build and report error rate and latency against the 2.3 baseline.",
    reply: [
      "The staged rollout plan works in staging.",
      "",
      "**Checked**",
      "- `kestrel plan --release loftline-2.4 --env staging` shows 2 to add, 1 to change, 0 to destroy.",
      "- With 10% of staging traffic on 2.4 for 30 minutes, the error rate was 0.02% against 0.03% on 2.3.",
      "- p95 latency was 184 ms on 2.4 and 191 ms on 2.3.",
      "",
      "**Left open**",
      "- Production is untouched. Its first traffic share, soak window and promotion rule are set by a person.",
    ].join("\n"),
    report: report("The staged rollout plan works in staging. Nothing has started in production.", {
      verification: [
        claim("The rollout plan shows 2 to add, 1 to change and 0 to destroy.", "plan"),
        claim(
          "With 10% of staging traffic on 2.4 for 30 minutes, the error rate was 0.02% against 0.03% on 2.3.",
          "canary",
        ),
        claim("p95 latency was 184 ms on 2.4 and 191 ms on 2.3.", "canary"),
      ],
      evidence: {
        plan: "kestrel plan --release loftline-2.4 --env staging.",
        canary: "Staging canary at 10% for 30 minutes, compared with the 2.3 baseline.",
      },
    }),
  },
  rollbackDrill: {
    title: "Run the rollback drill",
    prompt:
      "Run the rollback drill for the Loftline 2.4 rollout in staging. Shift all traffic back to 2.3, time the drill from trigger to healthy, and confirm that open editing sessions survive it.",
    reply: [
      "The rollback drill completed in 41 seconds.",
      "",
      "**Checked**",
      "- `kestrel rollback --release loftline-2.4 --env staging --drill` returned traffic to 2.3 in 41 s. The target is 60 s.",
      "- 200 synthetic editing sessions stayed connected. Sessions reconnect to 2.3 and keep their unsaved changes.",
      "",
      "**Left open**",
      "- Nothing. The same drill applies to production after the first stage is live.",
    ].join("\n"),
    report: report(
      "The rollback drill returned staging traffic to 2.3 in 41 seconds, inside the 60 second target.",
      {
        verification: [
          claim("Traffic returned to 2.3 in 41 s. The target is 60 s.", "drill"),
          claim(
            "200 synthetic editing sessions stayed connected and kept their unsaved changes.",
            "drill",
          ),
        ],
        evidence: { drill: "kestrel rollback --release loftline-2.4 --env staging --drill." },
      },
    ),
  },
  soak: {
    title: "Soak test the rate limiter",
    prompt:
      "Soak test the Atlas rate limiter at 5,000 requests per second for five minutes, the peak expected when Loftline 2.4 reaches every customer. Report the result and the cause of any failure.",
    reply: [
      "The soak test failed at 4,200 requests per second.",
      "",
      "**What happened**",
      "- `k6 run loadtest/soak.js --rps 5000 --duration 5m` stopped passing after 2 minutes 10 seconds.",
      "- The limiter ran out of Redis connections. All 64 were in use and 189 requests were queued. p99 latency reached 612 ms.",
      "",
      "**Likely cause**",
      "- A pool of 128 connections with a pipelined token-bucket script has no queue in a local run. Staging configuration is unchanged.",
      "",
      "**Left open**",
      "- Applying that change to staging, or lowering the target for this release, is set by a person.",
    ].join("\n"),
    report: report(
      "The soak test ran to completion and the rate limiter failed it at 4,200 requests per second. Staging is unchanged.",
      {
        verification: [
          claim(
            "The test stopped passing after 2 minutes 10 seconds at 4,200 requests per second.",
            "soak",
          ),
          claim(
            "All 64 Redis connections were in use, 189 requests were queued and p99 latency reached 612 ms.",
            "soak",
          ),
          claim(
            "A local run with 128 connections and a pipelined token-bucket script has no queue.",
            "local",
          ),
        ],
        evidence: {
          soak: "k6 run loadtest/soak.js --rps 5000 --duration 5m against staging.",
          local: "The same script against a local limiter with the larger pool.",
        },
      },
    ),
  },
  webhooks: {
    title: "Make invoice webhooks idempotent",
    prompt:
      "Make the Northstar invoice webhook handler idempotent. A replayed invoice.paid event must write to the ledger exactly once. Add a replay test and report the result.",
    reply: [
      "Replayed invoice events now write to the ledger exactly once.",
      "",
      "**Delivered**",
      "- The handler records each event ID under a unique index before it writes to the ledger.",
      "",
      "**Checked**",
      "- `pnpm test webhooks/replay` passes. 100 duplicate deliveries produced 1 ledger entry.",
      "",
      "**Left open**",
      "- The retry schedule for failed deliveries is unchanged. It alters billing behaviour, so it is left for sign-off.",
    ].join("\n"),
    report: report(
      "Replayed invoice events now write to the ledger exactly once. The retry schedule is left for sign-off.",
      {
        changes: [
          claim(
            "The handler records each event ID under a unique index before it writes to the ledger.",
          ),
        ],
        verification: [claim("100 duplicate deliveries produced 1 ledger entry.", "replay")],
        evidence: { replay: "pnpm test webhooks/replay." },
      },
    ),
    diff: {
      repository: "northlight/northstar-billing",
      branch: "webhooks/idempotent-invoices",
      files: [
        {
          path: "src/webhooks/invoicePaid.ts",
          additions: 3,
          deletions: 1,
          patch: patch(
            "src/webhooks/invoicePaid.ts",
            ["  await ledger.credit(event.invoice);"],
            [
              "  const first = await seenEvents.insertOnce(event.id);",
              "  if (!first) return;",
              "  await ledger.credit(event.invoice);",
            ],
          ),
        },
      ],
    },
  },
  onboarding: {
    title: "Refresh the 2.4 onboarding guide",
    prompt:
      "Refresh the Harbor onboarding guide for Loftline 2.4. Replace the renderer screenshots, update the first-scene tutorial and check every link.",
    reply: [
      "The onboarding guide is up to date for Loftline 2.4.",
      "",
      "**Delivered**",
      "- The first-scene tutorial uses the 2.4 viewport and its new screenshots.",
      "",
      "**Checked**",
      "- `pnpm docs:links` checked 214 links and found none broken.",
    ].join("\n"),
    report: report("The onboarding guide is up to date for Loftline 2.4.", {
      changes: [claim("The first-scene tutorial uses the 2.4 viewport and its new screenshots.")],
      verification: [claim("214 links were checked and none is broken.", "links")],
      evidence: { links: "pnpm docs:links." },
    }),
  },
} as const satisfies Record<string, StoryWorker>;

/** Messages the person sends to an Orchestrator, with the reply each one gets. */
export const CONVERSATION = {
  rootStatus: {
    ask: "Where does the Loftline 2.4 release stand this morning?",
    reply: [
      "Loftline 2.4 is ready to start its staged rollout, and it is waiting on you.",
      "",
      "- **Loftline**: the renderer work is finished. Frame time is 11.2 ms against a 12 ms budget, and the viewport no longer allocates per frame. The frame pool change passed review.",
      "- **Kestrel**: the rollout plan and the rollback drill both passed in staging. It needs your rollout settings before production.",
      "- **Atlas API**: the rate limiter failed its soak test at 4,200 requests per second. This does not block the 10% stage, but it does block 100%.",
      "- **Northstar**: webhook replays are fixed. The new retry schedule needs your sign-off.",
      "",
      "Start with the rollout approval in Loftline. The other three can follow in any order.",
    ].join("\n"),
  },
  loftlineRisk: {
    ask: "What is the riskiest part of shipping 2.4 this week?",
    reply: [
      "The slowest frames are the biggest risk.",
      "",
      "Mean frame time is well inside the budget, but p95 is 13.6 ms on the studio scene. Large scenes on integrated GPUs are the likeliest place for a regression to show up.",
      "",
      "That is why I recommend a 10% first stage with a 30 minute soak. Kestrel watches frame-time telemetry during the soak and rolls back in under a minute if it degrades. The drill for that took 41 seconds in staging.",
    ].join("\n"),
  },
  kestrelPlan: {
    ask: "Summarize the rollout plan before I confirm it.",
    reply: [
      "Three stages, each gated on the one before it.",
      "",
      "1. **10% of production** for a soak window you choose. I suggest 30 minutes.",
      "2. **50%** once error rate and frame time hold steady.",
      "3. **100%** only after the Atlas rate limiter passes its soak test.",
      "",
      "Rollback is one command and took 41 seconds in the staging drill. Editing sessions reconnect and keep their unsaved changes.",
      "",
      "Choose the initial traffic share and soak window, then decide whether I can promote to 50% on my own.",
    ].join("\n"),
  },
} as const;

/** Questions asked through Ask first on an Action, with the clarification each one gets. */
export const CLARIFICATIONS = {
  rollbackSessions: {
    ask: "What happens to people who are editing if we have to roll back?",
    reply:
      "They stay connected. In the staging drill, 200 editing sessions moved back to 2.3 in 41 seconds and kept their unsaved changes. A scene saved by 2.4 opens in 2.3, because 2.4 does not change the file format.",
  },
} as const;

interface Scripted {
  readonly ask: string;
  readonly reply: string;
  readonly diff?: StoryDiff;
  readonly report?: StoryReport;
}
const workers: ReadonlyArray<Scripted> = Object.values(WORKERS).map((worker: StoryWorker) => ({
  ask: worker.prompt,
  reply: worker.reply,
  report: worker.report,
  ...(worker.diff ? { diff: worker.diff } : {}),
}));
const conversation: ReadonlyArray<Scripted> = Object.values(CONVERSATION);
const clarifications: ReadonlyArray<Scripted> = Object.values(CLARIFICATIONS);

// A prompt can quote earlier messages, so the question asked last is the one to answer.
function latest(text: string, entries: ReadonlyArray<Scripted>): Scripted | undefined {
  let found: Scripted | undefined;
  let at = -1;
  for (const entry of entries) {
    const index = text.lastIndexOf(entry.ask);
    if (index > at) [found, at] = [entry, index];
  }
  return found;
}

const offline =
  "This sample workspace runs offline with a simulated agent, so this reply is scripted. Everything else here is the real application: answer an Action, mark a check or rearrange a Board to see how Echo responds.";

/** What the Orchestrator says when Echo wakes it, phrased from the wake's own reason. */
function wakeReply(text: string): string {
  const scope = /^Scope: (.+?) \(/mu.exec(text)?.[1];
  const space = scope && scope !== "Root" ? scope : null;
  // Match the packet's reason only. Reports can quote older questions and other wakes.
  const reason =
    /^Reason: (?:<UNTRUSTED_WORKER_OUTPUT source="wake context">\r?\n)?([^\r\n]+)/mu.exec(
      text,
    )?.[1] ?? "";
  const newGoalId = /^New Goal \[([^\]]+)\]/u.exec(reason)?.[1];
  const namedGoalId = newGoalId ?? /\bGoal \[([^\]]+)\]/u.exec(reason)?.[1];
  const goals = [...text.matchAll(/^- Goal \[([^\]]+)\] "([^"]+)"/gmu)];
  const goal = namedGoalId ? goals.find((match) => match[1] === namedGoalId)?.[2] : goals[0]?.[2];
  if (/^Action \[[^\]]+\] resolved by user/u.test(reason)) {
    return `I have your answer${space ? " for " + space : ""} and will continue from that decision.`;
  }
  if (newGoalId) {
    return goal
      ? `I read the checks for "${goal}". I will start with the ones I can verify myself and bring you any decision they need.`
      : "I read the new Goal and its checks. I will bring you any decision they need.";
  }
  if (/Worker result IDs:|"type":"run_settled"/u.test(text)) {
    return `I read the latest worker report${space ? " in " + space : ""} against its Goal. Anything that needs your decision is in your Actions.`;
  }
  if (reason.startsWith("Worker operation ")) {
    if (/\b(?:failed|unknown)\b/u.test(reason))
      return "I’ll check whether the request reached the worker before sending anything else.";
    return "I’ll compare the worker’s report with the open checks before marking anything complete.";
  }
  if (/follow_through:|goal_loop_|^(?:goal_updated|check_changed):/u.test(reason)) {
    return goal
      ? `I checked "${goal}" again. Nothing new needs your attention.`
      : "I checked the open Goals again. Nothing new needs your attention.";
  }
  if (reason.startsWith("Space report:"))
    return "The Space reported back. Its open decisions are in your Actions.";
  return `I reviewed the update${space ? " for " + space : ""}. Nothing new needs your attention.`;
}

export function storyReply(turn: {
  readonly threadId: string;
  readonly text: string;
  readonly fromAgent: boolean;
}): { readonly text: string; readonly diff?: StoryDiff; readonly report?: StoryReport } {
  // The engine reads this verdict to decide whether a reviewed change may go to the person.
  if (turn.text.includes("Review the changes produced by thread")) {
    return {
      text: "REVIEW_CLEAN\n\nI read the diff for correctness, edge cases and missing tests. The change does what its report says and the new behaviour is covered by a test. Nothing blocks landing it.",
    };
  }
  if (turn.threadId.startsWith("thr_clarification_")) {
    return {
      text:
        latest(turn.text, clarifications)?.reply ??
        "The evidence on this Action is everything I have for it. " + offline,
    };
  }
  // A wake packet can quote a worker's prompt or an earlier question, so it is read first.
  if (/^# Wake (?:Packet|Update)$/mu.test(turn.text)) return { text: wakeReply(turn.text) };
  const match = latest(turn.text, [...workers, ...conversation]);
  if (match) {
    return {
      text: match.reply,
      ...(match.diff ? { diff: match.diff } : {}),
      ...(match.report ? { report: match.report } : {}),
    };
  }
  return { text: offline };
}
