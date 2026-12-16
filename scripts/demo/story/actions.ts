import { ROLLOUT_ASK, SETTINGS_ASK } from "../../offline/story/script.ts";
import type { DemoClient } from "../../offline/client.ts";
import type { StoryWorkspace } from "./setup.ts";
import type { StoryRunner } from "./workers.ts";

/** Each release decision includes the relevant worker's evidence. */
export async function morningActions(
  { rpc, mut }: DemoClient,
  { spaces, checks }: StoryWorkspace,
  { create, excerpt }: StoryRunner,
  snoozeUntil: (hours: number) => string,
) {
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
        excerpt("canaryPlan"),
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
        {
          id: "inspect",
          label: "Stop and inspect the traces",
          hint: "Leave Redis pool settings unchanged while you inspect traces",
        },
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
        excerpt("soak"),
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
        {
          id: "staging",
          label: "Staging only for now",
          hint: "Apply backoff on staging while keeping production on fixed 60s retries",
        },
      ],
      recommendation: {
        optionId: "approve",
        rationale:
          "Fixed intervals retry every failed delivery at once when the payment provider recovers.",
      },
      evidenceRefs: [excerpt("webhooks")],
    }),
  };
  const shadows = await create(spaces.loftline, {
    kind: "review",
    checkId: checks.shadowMaps,
    ask: "Lower the default shadow-map size on integrated GPUs?",
    summary:
      "Laptops with integrated GPUs drop from 60 to 48 fps with 2048 px shadow maps. 1024 px restores 60 fps and softens shadow edges slightly.",
    options: [
      {
        id: "lower",
        label: "Use 1024 px on integrated GPUs",
        hint: "Restore 60 fps on integrated GPUs with slightly softer shadow edges",
        recommended: true,
      },
      {
        id: "keep",
        label: "Keep 2048 px everywhere",
        hint: "Preserve full shadow resolution while staying at 48 fps on integrated GPUs",
      },
    ],
  });
  await rpc("echo.actions.snooze", {
    ...mut("snooze"),
    actionId: shadows,
    snoozedUntil: snoozeUntil(26),
  });
  const taxExport = await create(spaces.northstar, {
    kind: "review",
    ask: "Review the column order of the tax export before month end?",
    summary: "Finance asked for invoice_currency to come before tax_amount_cents.",
    options: [
      {
        id: "ship",
        label: "Approve the new order",
        hint: "Place invoice_currency before tax_amount_cents in the month-end export",
        recommended: true,
      },
      {
        id: "keep",
        label: "Keep the current format",
        hint: "Leave the month-end tax export columns unchanged",
      },
    ],
  });
  await rpc("echo.actions.snooze", {
    ...mut("snooze"),
    actionId: taxExport,
    snoozedUntil: snoozeUntil(50),
  });
  return actions;
}
