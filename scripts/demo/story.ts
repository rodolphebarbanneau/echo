// Seeds the demo story: Northlight ships Loftline 2.4 with a rebuilt renderer and
// Kestrel moves it to customers in stages. Every record is created through the
// interfaces the application itself uses. People act through Echo RPC, the
// Orchestrators act through MCP with their own leases, and workers are real
// threads answered by the simulated agent in story-adapter.ts.
import type { ChildProcess } from "node:child_process";
import * as Path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fixtureBearer } from "../fixture-provider.ts";
import { createDemoClient } from "./client.ts";
import { storyClock, storyProject, type StoryFixture, type StoryProject } from "./story-fixture.ts";
import {
  CLARIFICATIONS,
  CONVERSATION,
  ROLLOUT_ASK,
  SETTINGS_ASK,
  WORKERS,
  type StoryWorker,
} from "./story-script.ts";
import { RELEASE_READINESS_WIDGET } from "./story-widget.ts";

export const STORY = { id: "loftline-2.4-staged-rollout", workspace: "Northlight" } as const;

/** Offsets from the story's first instant. A story clock replays them as real dates. */
const HOUR = 3_600_000;
const PHASES = { overnight: 16.5 * HOUR, morning: 17.5 * HOUR, now: 17.75 * HOUR } as const;
/** How long after the story's first instant its last scene plays. */
export const STORY_SPAN = PHASES.now;

export interface StorySummary {
  readonly spaces: Readonly<Record<string, string>>;
  readonly goals: Readonly<Record<string, string>>;
  readonly actions: Readonly<Record<string, string>>;
  readonly counts: {
    readonly spaces: number;
    readonly goals: number;
    readonly actions: number;
    readonly workers: number;
    readonly boards: number;
    readonly widgets: number;
  };
  /** Engine follow-ups the story had to close because a report was not accounted for in time. */
  readonly recovered: number;
}

interface Ident {
  readonly id: string;
}
interface Created {
  readonly actionId?: string;
  readonly id?: string;
}
interface Work {
  readonly workers: ReadonlyArray<{
    readonly threadId: string;
    readonly title?: string;
    readonly status: string;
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
  readonly pendingReviews?: number;
}
interface Snapshot {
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

export async function seedStory(
  fixture: StoryFixture,
  baseUrl: string,
  sessionCookie: string,
  options: {
    /** The instant the child started at, when it runs on a story clock. */
    readonly clock?: string;
    readonly log?: (line: string) => void;
  } = {},
): Promise<StorySummary> {
  const { child } = fixture;
  const log = options.log ?? (() => undefined);
  const { mut, rpc, mcp } = createDemoClient(baseUrl, sessionCookie);
  const start = options.clock ? Date.parse(options.clock) : Date.now();
  const startedAt = Date.now();
  let moved = 0;
  // Without a story clock the phases collapse into the present and only the order remains.
  const phase = async (offset: number) => {
    if (!options.clock) return;
    const at = new Date(start + offset + (Date.now() - startedAt)).toISOString();
    if (!(await storyClock(child, at))) throw new Error("The story clock did not advance.");
    moved = offset;
  };
  const from = (hours: number) =>
    new Date(
      start + (options.clock ? moved : 0) + (Date.now() - startedAt) + hours * HOUR,
    ).toISOString();
  // An Orchestrator acts under a lease for its workspace, and a workspace has one
  // live lease. If Echo wakes the real Orchestrator between the lease and the call,
  // the call is refused before it does anything, so it is safe to ask again.
  const act = async <T = unknown>(
    scope: string,
    tool: string,
    args: Record<string, unknown>,
  ): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      const authorization = await fixtureBearer(
        child as ChildProcess,
        Path.join(fixture.home, "echo", "orchestrators", scope),
      );
      try {
        return await mcp<T>(authorization, tool, args);
      } catch (error) {
        if (attempt >= 8 || !/Invalid or expired orchestrator bearer token/u.test(String(error)))
          throw error;
        await delay(250);
      }
    }
  };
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

  log("workspace, projects and spaces");
  await rpc("echo.workspace.update", { ...mut("workspace"), name: STORY.workspace, icon: null });

  const projects: Record<string, StoryProject> = {};
  for (const name of [
    "loftline-viewport",
    "loftline-app",
    "kestrel-deploy",
    "atlas-api",
    "northstar-billing",
    "harbor-docs",
    "studio-infra",
  ]) {
    projects[name] = await storyProject(child, name, name);
  }

  const space = async (
    name: string,
    color: string,
    icon: { readonly name: string; readonly color: string },
    description: string,
    members: ReadonlyArray<string>,
  ) => {
    const created = await rpc<Ident>("echo.spaces.create", { ...mut("space"), name, color });
    await rpc("echo.spaces.update", {
      ...mut("space_identity"),
      spaceId: created.id,
      description,
      icon: { kind: "lucide", ...icon },
    });
    for (const member of members) {
      await rpc("echo.spaces.addMember", {
        ...mut("member"),
        spaceId: created.id,
        ...projects[member]!,
      });
    }
    await rpc("echo.boards.initialize", {
      ...mut("board"),
      spaceId: created.id,
      template: "default",
    });
    return created.id;
  };
  const spaces = {
    loftline: await space(
      "Loftline",
      "#2dd4bf",
      { name: "box", color: "teal" },
      "The 3D scene editor. Release 2.4 ships the rebuilt renderer.",
      ["loftline-viewport", "loftline-app"],
    ),
    kestrel: await space(
      "Kestrel",
      "#3d7bff",
      { name: "rocket", color: "blue" },
      "Deploys and staged rollouts for every Northlight product.",
      ["kestrel-deploy", "studio-infra"],
    ),
    atlas: await space(
      "Atlas API",
      "#a855f7",
      { name: "server", color: "purple" },
      "The public API and its rate limiter.",
      ["atlas-api", "studio-infra"],
    ),
    northstar: await space(
      "Northstar",
      "#f97316",
      { name: "receipt", color: "orange" },
      "Billing, invoices and payment webhooks.",
      ["northstar-billing"],
    ),
    vesper: await space(
      "Vesper",
      "#f59e0b",
      { name: "moon", color: "amber" },
      "Offline sync research. Paused until 2.4 is out.",
      [],
    ),
    harbor: await space(
      "Harbor Docs",
      "#10b981",
      { name: "book-open", color: "emerald" },
      "Guides, tutorials and release notes.",
      ["harbor-docs"],
    ),
  };

  log("policies and preferences");
  const policy = (spaceId: string, patch: Record<string, unknown>) =>
    rpc("echo.policy.update", { ...mut("policy"), spaceId, patch });
  await policy(spaces.loftline, {
    handleSmallThings: true,
    reviewEnabled: true,
    reviewMaxRounds: 2,
    landingMode: "ask",
    protectedBranches: ["main", "release/*"],
  });
  await policy(spaces.kestrel, { handleSmallThings: false, landingMode: "ask" });
  await policy(spaces.northstar, {
    handleSmallThings: false,
    reviewEnabled: true,
    reviewMaxRounds: 3,
  });
  const rule = (spaceId: string, text: string) =>
    rpc("echo.rules.create", { ...mut("rule"), spaceId, text });
  await rule(
    spaces.loftline,
    "Run the renderer benchmark before proposing a merge to the viewport.",
  );
  await rule(
    spaces.kestrel,
    "Never start a production stage without a rollback drill from the same week.",
  );
  await rule(spaces.atlas, "Keep p99 latency under 85 ms on staging soak runs.");
  await rule(
    spaces.northstar,
    "Ask before changing anything that alters when a customer is charged.",
  );

  log("goals and checks");
  const goal = (spaceId: string, title: string, extra: Record<string, unknown> = {}) =>
    rpc<Ident>("echo.goals.create", {
      ...mut("goal"),
      spaceId,
      title,
      closeMode: "all_checks",
      loopEnabled: false,
      ...extra,
    }).then((created) => created.id);
  const check = (goalId: string, text: string, expectedProof?: string) =>
    rpc<Ident>("echo.checks.create", {
      ...mut("check"),
      goalId,
      text,
      decider: "human",
      ...(expectedProof ? { expectedProof } : {}),
    }).then((created) => created.id);
  const met = (checkId: string, proofText: string) =>
    rpc("echo.checks.markMet", { ...mut("met"), checkId, proofText });

  const goals = {
    release: await goal(spaces.loftline, "Ship Loftline 2.4 with the new renderer", {
      dueAt: from(PHASES.now / HOUR + 54),
    }),
    integrated: await goal(spaces.loftline, "Keep the viewport smooth on integrated GPUs", {
      dueAt: from(PHASES.now / HOUR + 240),
    }),
    rollout: await goal(spaces.kestrel, "Roll Loftline 2.4 out in stages", {
      dueAt: from(PHASES.now / HOUR + 30),
    }),
    capacity: await goal(spaces.atlas, "Hold 5,000 requests per second at launch", {
      dueAt: from(PHASES.now / HOUR + 78),
    }),
    webhooks: await goal(spaces.northstar, "Make invoice webhooks safe to replay", {
      dueAt: from(PHASES.now / HOUR + 126),
    }),
    sync: await goal(spaces.vesper, "Compress offline sync snapshots", { closeMode: "manual" }),
    onboarding: await goal(spaces.harbor, "Refresh onboarding for Loftline 2.4"),
  };
  const checks = {
    frameTime: await check(
      goals.release,
      "Mean frame time stays under 12 ms on the studio scene",
      "Benchmark table for 2.3 and the 2.4 candidate",
    ),
    allocations: await check(goals.release, "The viewport allocates nothing per frame"),
    rolloutApproved: await check(goals.release, "Staged rollout approved"),
    releaseNotes: await check(goals.release, "Release notes and plugin migration guide published"),
    shadowMaps: await check(goals.integrated, "Shadow maps hold 60 fps on integrated GPUs"),
    shaderCache: await check(goals.integrated, "Shader cache survives a GPU driver update"),
    planValidated: await check(goals.rollout, "Rollout plan validated in staging"),
    rollbackDrill: await check(goals.rollout, "Rollback drill completes in under 60 seconds"),
    rolloutSettings: await check(goals.rollout, "Production rollout settings confirmed"),
    firstStage: await check(goals.rollout, "The 10% stage holds for the whole soak window"),
    persisted: await check(goals.capacity, "Persisted queries synced from the web and iOS clients"),
    soak: await check(
      goals.capacity,
      "Rate limiter passes the 5,000 requests per second soak test",
    ),
    sunset: await check(goals.capacity, "Deprecated v2 aliases send Sunset headers"),
    replay: await check(goals.webhooks, "A replayed invoice event writes to the ledger once"),
    retries: await check(goals.webhooks, "Retry schedule for failed deliveries signed off"),
    zstd: await check(goals.sync, "Benchmark dictionary compression on 50 MB traces"),
    tutorial: await check(goals.onboarding, "First-scene tutorial uses the 2.4 viewport"),
    links: await check(goals.onboarding, "Every link in the guide resolves"),
  };
  await rpc("echo.goals.update", { ...mut("pause"), goalId: goals.sync, status: "paused" });
  await met(checks.persisted, "312 operations validated against schema 3.4.");
  await met(
    checks.shaderCache,
    "Cache keys now include the driver string. Verified across two driver versions.",
  );

  for (const scope of [null, ...Object.values(spaces)]) {
    await rpc("echo.orchestrator.ensureThread", { ...mut("orchestrator"), spaceId: scope });
  }

  // A worker is launched by its Space's Orchestrator, runs one simulated turn and
  // hands back a structured report. The Orchestrator then closes the report's
  // review item, as a real one does once nothing in the report is left unowned.
  const threads: Record<string, string> = {};
  let recovered = 0;
  const run = async (
    jobs: ReadonlyArray<{
      readonly key: string;
      readonly spaceId: string;
      readonly project: string;
      readonly worker: StoryWorker;
      readonly checkId?: string;
    }>,
  ) => {
    for (const job of jobs) {
      await act(job.spaceId, "echo_launch_thread", {
        ...projects[job.project]!,
        purpose: "work",
        title: job.worker.title,
        prompt: job.worker.prompt,
        ...(job.checkId ? { checkId: job.checkId } : {}),
        idempotencyKey: "story-" + job.key,
      });
    }
    const open = new Map(jobs.map((job) => [job.key, job]));
    const approved = new Set<string>();
    const deadline = Date.now() + 300_000;
    while (open.size) {
      if (Date.now() > deadline) {
        throw new Error("Story workers did not report: " + [...open.keys()].join(", "));
      }
      // A Space whose policy asks before starting work raises an approval for the
      // launch. The person approves it, and only then does the worker start.
      let gates: Snapshot["actions"] | undefined;
      for (const spaceId of new Set([...open.values()].map((job) => job.spaceId))) {
        const work = await rpc<Work>("echo.orchestrator.work", { spaceId });
        for (const job of [...open.values()].filter((entry) => entry.spaceId === spaceId)) {
          const thread = work.workers.find((entry) => entry.title === job.worker.title);
          if (!thread && !approved.has(job.key)) {
            gates ??= (await rpc<Snapshot>("echo.sync.snapshot", {})).actions;
            const gate = gates.find(
              (action) =>
                action.status === "open" && action.ask === "Start “" + job.worker.title + "”?",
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
          threads[job.key] = thread.threadId;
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

  log("yesterday: earlier decisions and the first workers");
  const create = async (scope: string, input: Record<string, unknown>) => {
    const created = await act<Created>(scope, "echo_create_action", input);
    const id = created.actionId ?? created.id;
    if (!id) throw new Error("The Orchestrator did not create an Action.");
    return id;
  };

  await run([
    {
      key: "pooling",
      spaceId: spaces.loftline,
      project: "loftline-viewport",
      worker: WORKERS.pooling,
      checkId: checks.allocations,
    },
    {
      key: "onboarding",
      spaceId: spaces.harbor,
      project: "harbor-docs",
      worker: WORKERS.onboarding,
      checkId: checks.tutorial,
    },
  ]);
  await met(
    checks.allocations,
    "0 heap allocations per frame across 500 frames of the 120k-vertex scene.",
  );
  await met(checks.tutorial, "The tutorial and its screenshots use the 2.4 viewport.");
  await met(checks.links, "214 links checked, none broken.");
  await rpc("echo.goals.achieve", { ...mut("achieve"), goalId: goals.onboarding });

  const disposal = await create(spaces.loftline, {
    kind: "approval",
    ask: "Replace WeakRef cleanup with explicit buffer disposal before 2.4?",
    summary:
      "Leak audits gave different results from run to run because finalizers run whenever the collector decides. Explicit disposal on scene teardown makes the 500-frame audit repeatable.",
    options: [
      { id: "explicit", label: "Use explicit disposal", recommended: true },
      { id: "weakref", label: "Keep WeakRef finalizers" },
    ],
    recommendation: {
      optionId: "explicit",
      rationale: "The audit has to be repeatable before it can gate a release.",
      suggestedRule: "Prefer explicit buffer disposal over finalizers in renderer code",
    },
  });
  await rpc("echo.actions.resolve", {
    ...mut("resolve"),
    actionId: disposal,
    resolution: { optionId: "explicit", note: "Agreed. Make the audit deterministic first." },
    saveRuleText: "Prefer explicit buffer disposal over finalizers in renderer code",
  });
  const targetGroups = await create(spaces.kestrel, {
    kind: "review",
    ask: "Approve the weighted target groups for staged rollouts?",
    summary:
      "Adds weighted target groups with connection draining, so a release can take a share of traffic and give it back without dropping sessions.",
    options: [
      { id: "approve", label: "Approve the plan", recommended: true },
      { id: "one_region", label: "Apply one region first" },
    ],
  });
  await rpc("echo.actions.resolve", {
    ...mut("resolve"),
    actionId: targetGroups,
    resolution: { optionId: "approve", note: "The dry run matches what staging expects." },
  });
  const backport = await create(spaces.atlas, {
    kind: "input",
    ask: "Backport rate-limit headers to the v1 gateway?",
    summary: "The v1 gateway retires next month and serves 0.6% of requests.",
    options: [
      { id: "backport", label: "Backport the headers" },
      { id: "skip", label: "Skip v1", recommended: true },
    ],
  });
  await rpc("echo.actions.dismiss", {
    ...mut("dismiss"),
    actionId: backport,
    reason: "The v1 gateway retires next month. Not worth a backport.",
  });

  log("overnight: benchmarks, staging and soak runs");
  await phase(PHASES.overnight);
  await run([
    {
      key: "benchmark",
      spaceId: spaces.loftline,
      project: "loftline-viewport",
      worker: WORKERS.benchmark,
      checkId: checks.frameTime,
    },
    {
      key: "releaseNotes",
      spaceId: spaces.loftline,
      project: "loftline-app",
      worker: WORKERS.releaseNotes,
      checkId: checks.releaseNotes,
    },
    {
      key: "canaryPlan",
      spaceId: spaces.kestrel,
      project: "kestrel-deploy",
      worker: WORKERS.canaryPlan,
      checkId: checks.planValidated,
    },
    {
      key: "soak",
      spaceId: spaces.atlas,
      project: "atlas-api",
      worker: WORKERS.soak,
      checkId: checks.soak,
    },
    {
      key: "webhooks",
      spaceId: spaces.northstar,
      project: "northstar-billing",
      worker: WORKERS.webhooks,
      checkId: checks.replay,
    },
  ]);
  await run([
    {
      key: "rollbackDrill",
      spaceId: spaces.kestrel,
      project: "kestrel-deploy",
      worker: WORKERS.rollbackDrill,
      checkId: checks.rollbackDrill,
    },
  ]);
  await met(
    checks.frameTime,
    "11.2 ms mean on the 2.4 candidate against 19.4 ms on 2.3. Median of three runs.",
  );
  await met(
    checks.planValidated,
    "Plan applies cleanly. 10% canary in staging matched the 2.3 baseline.",
  );
  await met(
    checks.rollbackDrill,
    "41 seconds from trigger to healthy. 200 editing sessions stayed connected.",
  );
  await met(checks.replay, "100 duplicate deliveries produced 1 ledger entry.");

  log("this morning: decisions waiting for the person");
  await phase(PHASES.morning);
  const excerpt = (key: string) => ({
    kind: "thread_excerpt",
    environmentId: projects["loftline-viewport"]!.environmentId,
    threadId: threads[key]!,
    maxChars: 900,
  });
  const actions = {
    rollout: await create(spaces.loftline, {
      kind: "approval",
      checkId: checks.rolloutApproved,
      ask: ROLLOUT_ASK,
      summary:
        "The new renderer meets its frame budget and the viewport no longer allocates per frame. Kestrel validated the rollout plan and the rollback drill in staging. Approving starts the first stage at 10% of production.",
      options: [
        {
          id: "start",
          label: "Start at 10%",
          hint: "Kestrel begins the first stage",
          recommended: true,
        },
        {
          id: "internal",
          label: "Internal accounts first",
          hint: "One more day on studio accounts only",
        },
        { id: "hold", label: "Hold the release", hint: "Keep 2.4 on staging" },
      ],
      recommendation: {
        optionId: "start",
        rationale:
          "Mean frame time fell 42% and rollback takes 41 seconds, so a 10% stage carries little risk.",
        suggestedRule: "Start renderer releases at 10% of production",
      },
      evidenceRefs: [
        {
          kind: "compare",
          title: "Renderer benchmark, studio scene",
          columns: ["Metric", "2.3", "2.4 candidate"],
          rows: [
            ["Mean frame time", "19.4 ms", "11.2 ms"],
            ["p95 frame time", "27.9 ms", "13.6 ms"],
            ["Heap allocations per frame", "34", "0"],
          ],
          note: "500 frames of the 120k-vertex scene. Median of three runs for each build.",
        },
        excerpt("benchmark"),
        {
          kind: "command",
          where: "kestrel-deploy",
          command: "kestrel rollback --release loftline-2.4 --env staging --drill",
          note: "Traffic returned to 2.3 in 41 s. The target is 60 s.",
        },
        {
          kind: "note",
          tone: "warn",
          title: "Not ready for 100%",
          body: "The Atlas rate limiter failed its soak test at 4,200 requests per second. That limits the final stage, not the first one.",
        },
      ],
    }),
    webgl1: await create(spaces.loftline, {
      kind: "input",
      checkId: checks.releaseNotes,
      ask: "Remove the WebGL1 fallback in Loftline 2.4?",
      summary:
        "WebGL1 made up 0.04% of sessions over the last 90 days. Removing the fallback takes 14 kB off the bundle, and the release notes cannot be published until this is decided.",
      options: [
        {
          id: "remove",
          label: "Remove it in 2.4",
          hint: "Saves 14 kB and one code path",
          recommended: true,
        },
        { id: "keep", label: "Keep it until 3.0", hint: "No breaking change this release" },
      ],
      recommendation: {
        optionId: "remove",
        rationale: "Usage is far below the 0.5% threshold the team set for dropping a fallback.",
      },
      evidenceRefs: [excerpt("releaseNotes")],
    }),
    settings: await create(spaces.kestrel, {
      kind: "input",
      checkId: checks.rolloutSettings,
      ask: SETTINGS_ASK,
      summary:
        "The staged rollout plan passed in staging. Production needs a first traffic share, a soak window and a choice on automatic promotion before the first stage can start.",
      steps: [
        {
          id: "share",
          kind: "choice",
          heading: "First stage",
          question: "What share of production traffic should 2.4 take first?",
          help: "10% is enough to see a frame-time regression while keeping most people on 2.3.",
          choices: [
            { label: "10% of traffic", hint: "Matches the staging run", recommended: true },
            { label: "25% of traffic", hint: "A faster signal on quiet regions" },
            { label: "5% of traffic", hint: "The most cautious start" },
          ],
        },
        {
          id: "soak",
          kind: "value",
          heading: "Soak window",
          question: "How long should each stage hold before the next one?",
          help: "Enter a duration such as 30m or 2h.",
          placeholder: "30m",
          draft: "30m",
        },
        {
          id: "promote",
          kind: "confirm",
          heading: "Automatic promotion",
          question: "May Echo promote to 50% on its own if error rate and frame time hold?",
          help: "The move to 100% always waits for you.",
        },
      ],
      evidenceRefs: [
        {
          kind: "command",
          where: "kestrel-deploy",
          command: "kestrel plan --release loftline-2.4 --env staging",
          note: "2 to add, 1 to change, 0 to destroy.",
        },
        { ...excerpt("canaryPlan"), environmentId: projects["kestrel-deploy"]!.environmentId },
      ],
    }),
    soak: await create(spaces.atlas, {
      kind: "failed",
      checkId: checks.soak,
      ask: "The rate limiter failed its soak test at 4,200 requests per second",
      summary:
        "The limiter ran out of Redis connections 2 minutes 10 seconds into the 5,000 requests per second run. A larger pool with a pipelined token-bucket script passes locally. Staging is unchanged.",
      options: [
        {
          id: "fix",
          label: "Apply the fix and run again",
          hint: "128 connections and a pipelined script",
          recommended: true,
        },
        {
          id: "lower",
          label: "Lower the target to 4,000",
          hint: "Keep the current pool for this release",
        },
        { id: "inspect", label: "Stop and inspect the traces" },
      ],
      recommendation: {
        optionId: "fix",
        rationale:
          "Pipelining removes two of every three round trips, which is where the pool ran out.",
      },
      evidenceRefs: [
        {
          kind: "command",
          where: "atlas-api",
          command: "k6 run loadtest/soak.js --rps 5000 --duration 5m",
          note: "Failed at 02:10. 64 of 64 connections in use, 189 requests queued, p99 612 ms.",
        },
        { ...excerpt("soak"), environmentId: projects["atlas-api"]!.environmentId },
      ],
    }),
    retries: await create(spaces.northstar, {
      kind: "approval",
      checkId: checks.retries,
      ask: "Approve the new retry schedule for failed webhook deliveries?",
      summary:
        "Replays are now safe, so retries can be more patient. The proposal moves from a fixed 60 second interval to backoff with jitter, from 15 seconds up to 30 minutes over 8 attempts.",
      options: [
        {
          id: "approve",
          label: "Approve the schedule",
          hint: "Staging today, production with 2.4",
          recommended: true,
        },
        { id: "staging", label: "Staging only for now" },
      ],
      recommendation: {
        optionId: "approve",
        rationale:
          "Fixed intervals retry every failed delivery at once when the payment provider recovers.",
      },
      evidenceRefs: [
        { ...excerpt("webhooks"), environmentId: projects["northstar-billing"]!.environmentId },
      ],
    }),
  };
  const shadows = await create(spaces.loftline, {
    kind: "review",
    checkId: checks.shadowMaps,
    ask: "Lower the default shadow-map size on integrated GPUs?",
    summary:
      "Laptops with integrated GPUs drop from 60 to 48 fps with 2048 px shadow maps. 1024 px restores 60 fps and softens shadow edges slightly.",
    options: [
      { id: "lower", label: "Use 1024 px on integrated GPUs", recommended: true },
      { id: "keep", label: "Keep 2048 px everywhere" },
    ],
  });
  await rpc("echo.actions.snooze", {
    ...mut("snooze"),
    actionId: shadows,
    snoozedUntil: from(PHASES.now / HOUR - PHASES.morning / HOUR + 26),
  });
  const taxExport = await create(spaces.northstar, {
    kind: "review",
    ask: "Review the column order of the tax export before month end?",
    summary: "Finance asked for invoice_currency to come before tax_amount_cents.",
    options: [
      { id: "ship", label: "Approve the new order", recommended: true },
      { id: "keep", label: "Keep the current format" },
    ],
  });
  await rpc("echo.actions.snooze", {
    ...mut("snooze"),
    actionId: taxExport,
    snoozedUntil: from(PHASES.now / HOUR - PHASES.morning / HOUR + 50),
  });
  await quiet("the morning Actions");

  // A looping Goal is one Echo keeps moving on its own. An Orchestrator that only
  // talks cannot take the next step, and the engine would rightly report such a Goal
  // as stalled. The two release Goals therefore start to loop here, where each one's
  // next step is a decision that already waits for the person.
  for (const goalId of [goals.release, goals.rollout]) {
    await rpc("echo.goals.update", { ...mut("loop"), goalId, loopEnabled: true });
  }
  await quiet("the Goal loops");

  log("boards, a custom widget and a second device");
  const releaseWeek = await rpc<Ident>("echo.boards.create", {
    ...mut("board"),
    spaceId: null,
    slug: "release-week",
    title: "Release week",
  });
  await rpc("echo.boards.create", {
    ...mut("board"),
    spaceId: spaces.loftline,
    slug: "releases",
    title: "Releases",
  });
  const widget = await rpc<Ident>("echo.widgets.create", {
    ...mut("widget"),
    slug: "release-readiness",
    title: "Release readiness",
    description: "Release gates across the Spaces that ship Loftline 2.4.",
    template: "status",
    defaultSize: "l",
  });
  // The person then writes the widget's own source in Widget Studio. Saving runs the
  // same checks as the Studio, and the declared capabilities do not change.
  const files = await rpc<Record<string, string>>("echo.widgets.readFiles", {
    slug: "release-readiness",
  });
  await rpc("echo.widgets.saveFiles", {
    ...mut("widget"),
    slug: "release-readiness",
    files: { ...files, "index.ts": RELEASE_READINESS_WIDGET },
    commitMessage: "Show release gates by Space",
  });
  const checked = await rpc<{ ok: boolean; errors: ReadonlyArray<unknown> }>("echo.widgets.check", {
    slug: "release-readiness",
  });
  if (!checked.ok) {
    throw new Error("The story widget failed its checks: " + JSON.stringify(checked.errors));
  }
  await rpc("echo.widgets.refresh", { ...mut("widget"), widgetId: widget.id, size: "l" });
  await rpc("echo.boards.placeWidget", {
    ...mut("widget"),
    boardId: releaseWeek.id,
    widgetId: widget.id,
    size: "l",
  });
  await rpc("echo.fleet.enrolDevice", { ...mut("device"), label: "Studio tablet" });

  log("now: the person asks before deciding");
  await phase(PHASES.now);
  await rpc("echo.orchestrator.send", {
    ...mut("ask"),
    spaceId: null,
    message: CONVERSATION.rootStatus.ask,
  });
  await quiet("the Root conversation");
  await rpc("echo.orchestrator.send", {
    ...mut("ask"),
    spaceId: spaces.loftline,
    message: CONVERSATION.loftlineRisk.ask,
  });
  await rpc("echo.orchestrator.send", {
    ...mut("ask"),
    spaceId: spaces.kestrel,
    message: CONVERSATION.kestrelPlan.ask,
  });
  await quiet("the Space conversations");
  await rpc("echo.actions.askFirst", {
    ...mut("ask_first"),
    actionId: actions.rollout,
    question: CLARIFICATIONS.rollbackSessions.ask,
  });
  await quiet("Ask first");

  // If the engine closed a report before the story accounted for it, it asks how
  // to continue. The story sets that follow-up aside, as a person would.
  let snapshot = await rpc<Snapshot>("echo.sync.snapshot", {});
  for (const action of snapshot.actions) {
    if (action.source !== "engine" || action.kind !== "failed" || action.status !== "open")
      continue;
    if (!/^(?:How should Echo continue|Resume coordination)/u.test(action.ask)) continue;
    await rpc("echo.actions.dismiss", {
      ...mut("recover"),
      actionId: action.id,
    });
    recovered++;
  }
  if (recovered) {
    await quiet("recovered reports");
    snapshot = await rpc<Snapshot>("echo.sync.snapshot", {});
  }
  fixture.assertIsolated();

  const review = snapshot.actions.find(
    (action) =>
      action.source === "engine" && action.kind === "review" && action.spaceId === spaces.loftline,
  );
  return {
    spaces,
    goals,
    actions: { ...actions, ...(review ? { review: review.id } : {}) },
    counts: {
      spaces: snapshot.spaces.length,
      goals: snapshot.goals.length,
      actions: snapshot.actions.length,
      workers: Object.keys(threads).length,
      boards: 2,
      widgets: 1,
    },
    recovered,
  };
}
