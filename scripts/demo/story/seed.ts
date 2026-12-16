// Seeds the demo story: Northlight ships Loftline 2.4 with a rebuilt renderer and
// Kestrel moves it to customers in stages. Every record is created through the
// interfaces the application itself uses. People act through Echo RPC, the
// Orchestrators act through MCP with their own leases, and workers are real
// threads answered by the simulated agent in offline/story/adapter.ts.
import { CLARIFICATIONS, CONVERSATION } from "../../offline/story/script.ts";
import { createDemoClient } from "../../offline/client.ts";
import { demoRecords, seedBoards } from "../dataset.ts";
import { morningActions } from "./actions.ts";
import { storyClock, type StoryFixture } from "./fixture.ts";
import { prepareStory } from "./setup.ts";
import { storyRunner, type StorySnapshot } from "./workers.ts";
import { RELEASE_READINESS_WIDGET } from "./widget.ts";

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
  const client = createDemoClient(baseUrl, sessionCookie);
  const { mut, rpc } = client;
  const { met } = demoRecords(client);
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

  const workspace = await prepareStory(
    fixture,
    client,
    STORY.workspace,
    (hours) => from(PHASES.now / HOUR + hours),
    log,
  );
  const { projects, spaces, goals, checks } = workspace;
  const runner = storyRunner(fixture, client, projects);
  const { run, create, quiet } = runner;

  log("yesterday: earlier decisions and the first workers");
  await run([
    {
      key: "pooling",
      spaceId: spaces.loftline,
      project: "loftline-viewport",
      checkId: checks.allocations,
    },
    {
      key: "onboarding",
      spaceId: spaces.harbor,
      project: "harbor-docs",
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
      {
        id: "explicit",
        label: "Use explicit disposal",
        hint: "Release buffers on scene teardown and repeat the audit.",
        recommended: true,
      },
      {
        id: "weakref",
        label: "Keep WeakRef finalizers",
        hint: "Leave cleanup timing to the collector for 2.4.",
      },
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
      {
        id: "approve",
        label: "Approve the plan",
        hint: "Use weighted target groups across the planned regions.",
        recommended: true,
      },
      {
        id: "one_region",
        label: "Apply one region first",
        hint: "Check regional traffic before expanding the rollout.",
      },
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
      {
        id: "backport",
        label: "Backport the headers",
        hint: "Older clients can read rate limits before the gateway retires.",
      },
      {
        id: "skip",
        label: "Skip v1",
        hint: "Keep the new headers on the current gateway only.",
        recommended: true,
      },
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
      checkId: checks.frameTime,
    },
    {
      key: "releaseNotes",
      spaceId: spaces.loftline,
      project: "loftline-app",
      checkId: checks.releaseNotes,
    },
    {
      key: "canaryPlan",
      spaceId: spaces.kestrel,
      project: "kestrel-deploy",
      checkId: checks.planValidated,
    },
    {
      key: "soak",
      spaceId: spaces.atlas,
      project: "atlas-api",
      checkId: checks.soak,
    },
    {
      key: "webhooks",
      spaceId: spaces.northstar,
      project: "northstar-billing",
      checkId: checks.replay,
    },
  ]);
  await run([
    {
      key: "rollbackDrill",
      spaceId: spaces.kestrel,
      project: "kestrel-deploy",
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
  const actions = await morningActions(client, workspace, runner, (hours) =>
    from((PHASES.now - PHASES.morning) / HOUR + hours),
  );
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
  await seedBoards(client, spaces.loftline, {
    slug: "release-week",
    title: "Release week",
    description: "Release gates across the Spaces that ship Loftline 2.4.",
    source: RELEASE_READINESS_WIDGET,
    device: "Studio tablet",
  });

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
  let recovered = 0;
  let snapshot = await rpc<StorySnapshot>("echo.sync.snapshot", {});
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
    snapshot = await rpc<StorySnapshot>("echo.sync.snapshot", {});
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
      workers: runner.workerCount,
      boards: 2,
      widgets: 1,
    },
    recovered,
  };
}
