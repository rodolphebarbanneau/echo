import type { DemoClient } from "../offline/client.ts";
import { createdActionId, type CreatedAction } from "./dataset.ts";

export function hoursFromNow(hours: number): string {
  return new Date(Date.now() + hours * 3_600_000).toISOString();
}

/** Keep these decisions in order. The walkthrough inspects Orbit, Snoozed and Past. */
export async function seedClassicActions(
  { mut, rpc, mcp }: DemoClient,
  leases: {
    readonly loft: string;
    readonly kestrel: string;
    readonly atlas: string;
    readonly north: string;
  },
  checks: {
    readonly publish: string;
    readonly leakAudit: string;
    readonly canary: string;
    readonly terraform: string;
    readonly soak: string;
    readonly retries: string;
  },
) {
  let count = 0;
  const create = async (lease: string, input: Record<string, unknown>) => {
    const action = await mcp<CreatedAction>(lease, "echo_create_action", input);
    count++;
    return createdActionId(action);
  };

  await create(leases.loft, {
    kind: "approval",
    checkId: checks.publish,
    ask: "Publish @loftline/viewport 2.4.0 to npm?",
    summary:
      "All 48 renderer tests and 500-frame WebGL2 benchmarks passed with 0 heap allocations per frame. Package is ready to tag v2.4.0 and publish.",
    options: [
      {
        id: "publish",
        label: "Publish 2.4.0",
        hint: "Tag v2.4.0 and publish to npm",
        recommended: true,
      },
      { id: "canary", label: "Publish as @next", hint: "Release under the next dist-tag first" },
      { id: "hold", label: "Hold release", hint: "Keep commits on main without publishing" },
    ],
    recommendation: {
      optionId: "publish",
      rationale: "Mean frame time dropped 42% (19.4ms → 11.2ms) with zero visual regressions.",
      suggestedRule: "Always run WebGL perf benchmarks before npm publish",
    },
    evidenceRefs: [
      {
        kind: "compare",
        title: "WebGL2 benchmark delta (500 frames)",
        columns: ["Metric", "Before", "After"],
        rows: [
          ["Mean frame time", "19.4 ms", "11.2 ms"],
          ["Heap allocations / frame", "34", "0"],
          ["Renderer unit tests", "48 / 48", "48 / 48"],
        ],
        note: "Measured on desktop WebGL2 scene with 120k instanced vertices.",
      },
      {
        kind: "command",
        where: "loftline/viewport",
        command: "pnpm --filter @loftline/viewport test:perf",
        note: "All 48 renderer tests passed with 0 regressions.",
      },
      {
        kind: "note",
        tone: "info",
        title: "Tarball verification",
        body: "Packed @loftline/viewport@2.4.0 cleanly (48.2 kB gzipped, zero extraneous files).",
      },
    ],
  });

  await create(leases.loft, {
    kind: "review",
    ask: "Merge PR #48: eliminate per-frame allocations in WebGL viewport?",
    summary:
      "Second-agent review completed in 1 round with 0 remaining findings. Buffer pooling resets cleanly between resize events.",
    options: [
      { id: "merge", label: "Squash merge PR #48", hint: "Merge into main now", recommended: true },
      { id: "revise", label: "Request changes", hint: "Send follow-up notes to worker" },
      {
        id: "defer",
        label: "Leave open for now",
        hint: "Keep PR #48 open without merging or requesting edits",
      },
    ],
    recommendation: {
      optionId: "merge",
      rationale: "Clean diff, green CI across Linux & Windows, and verified zero buffer leakage.",
    },
    evidenceRefs: [
      {
        kind: "note",
        tone: "info",
        title: "Review agent verdict",
        body: "Checked ownership bounds and reset paths: buffer zeroing runs before reuse; no stale frame leakage possible.",
      },
    ],
  });

  await create(leases.kestrel, {
    kind: "input",
    checkId: checks.canary,
    ask: "Configure staging canary rollout parameters",
    summary:
      "The Terraform canary target group is ready. Confirm initial traffic split, soak duration, and auto-promote policy before running the first staging deployment.",
    steps: [
      {
        id: "split",
        kind: "choice",
        heading: "Initial canary traffic",
        question: "What percentage of staging traffic should route to the canary revision first?",
        help: "10% is enough to catch 5xx spikes while limiting blast radius.",
        choices: [
          { label: "10% traffic", hint: "Recommended default for staging", recommended: true },
          { label: "25% traffic", hint: "Faster signal on low-volume endpoints" },
          { label: "5% traffic", hint: "Extra conservative ramp" },
        ],
      },
      {
        id: "soak_minutes",
        kind: "value",
        heading: "Soak window",
        question: "How many minutes should the canary soak before promoting to 100%?",
        help: "Enter a duration such as 15m or 30m.",
        placeholder: "e.g. 20m",
        draft: "20m",
      },
      {
        id: "auto_promote",
        kind: "confirm",
        heading: "Auto-promotion",
        question:
          "Allow Echo to promote staging to 100% automatically if error rate stays below 0.1%?",
        help: "Production promotion will still always wait for your explicit approval.",
      },
    ],
    evidenceRefs: [
      {
        kind: "command",
        where: "kestrel/infra",
        command: "terraform plan -var-file=staging.tfvars",
        note: "Plan: 2 to add, 1 to change, 0 to destroy.",
      },
    ],
  });

  await create(leases.atlas, {
    kind: "failed",
    checkId: checks.soak,
    ask: "Soak test failed: Redis connection pool exhausted at 4.2k req/s",
    summary:
      "The GraphQL v3 rate-limiter worker exhausted maxClients (64) during the 5k req/s soak run. Increasing pool size to 128 and enabling pipelined Lua evals resolves it locally.",
    options: [
      {
        id: "apply_fix",
        label: "Apply pool size 128 + pipeline fix & re-run soak",
        hint: "Updates redis.config.ts and launches a fresh 5-minute soak run",
        recommended: true,
      },
      {
        id: "cap_target",
        label: "Lower staging target to 3k req/s",
        hint: "Keep current pool limits and re-verify",
      },
      {
        id: "investigate",
        label: "Pause and inspect traces manually",
        hint: "Leave Redis config unchanged while you review soak traces",
      },
    ],
    recommendation: {
      optionId: "apply_fix",
      rationale: "Pipelining cuts round-trips by 3x and eliminates pool starvation under 5k req/s.",
    },
    evidenceRefs: [
      {
        kind: "command",
        where: "atlas-api/loadtest",
        command: "k6 run scripts/soak-v3.js --vus 250 --duration 5m",
        note: "ERR: ioredis pool timeout after 5000ms (active=64/64, queued=189, p99=612ms).",
      },
    ],
  });

  await create(leases.north, {
    kind: "approval",
    checkId: checks.retries,
    ask: "Approve Stripe webhook retry policy change (exponential backoff)?",
    summary:
      "Switches webhook dead-letter retries from fixed 60s intervals to jittered exponential backoff (15s → 30m, max 8 attempts) with idempotency keys.",
    options: [
      {
        id: "approve",
        label: "Approve retry policy",
        hint: "Update staging & production config",
        recommended: true,
      },
      {
        id: "staging_only",
        label: "Staging only for now",
        hint: "Hold production rollout until Monday",
      },
    ],
    recommendation: {
      optionId: "approve",
      rationale: "Prevents thundering-herd spikes during upstream billing provider hiccups.",
      suggestedRule: "Always require explicit approval before changing billing retry intervals",
    },
    evidenceRefs: [
      {
        kind: "note",
        tone: "info",
        title: "Idempotency verification",
        body: "Replay suite verified 100 duplicate webhook deliveries produce exactly 1 ledger write.",
      },
    ],
  });

  const taxExport = await create(leases.north, {
    kind: "review",
    ask: "Review Q4 tax export CSV column ordering before month-end close?",
    summary: "Finance requested moving invoice_currency ahead of tax_amount_cents.",
    options: [
      {
        id: "ship",
        label: "Approve CSV column update",
        hint: "Move invoice_currency ahead of tax_amount_cents for Q4 export",
        recommended: true,
      },
      {
        id: "keep",
        label: "Keep existing format",
        hint: "Leave Q4 CSV column order unchanged",
      },
    ],
  });
  await rpc("echo.actions.snooze", {
    ...mut("snz_north"),
    actionId: taxExport,
    snoozedUntil: hoursFromNow(18),
  });

  // Orbit shows two of the four open Loftline actions and an overflow count.
  await create(leases.loft, {
    kind: "input",
    ask: "Drop WebGL1 fallback shim in @loftline/viewport 2.4?",
    summary:
      "Telemetry shows < 0.04% WebGL1 sessions over the last 90 days. Removing the shim trims 14 kB from the bundle.",
    options: [
      { id: "drop", label: "Drop WebGL1 shim", hint: "Saves 14 kB gzipped", recommended: true },
      { id: "keep", label: "Keep until v3.0", hint: "Defer breaking change" },
    ],
  });

  await create(leases.loft, {
    kind: "review",
    ask: "Review shader cache invalidation key PR #51?",
    summary:
      "Hashes vertex + fragment source with WebGL2 driver renderer string to prevent stale compiled programs across GPU updates.",
    options: [
      {
        id: "approve",
        label: "Approve & merge PR #51",
        hint: "Merge renderer-keyed shader cache invalidation into main",
        recommended: true,
      },
      {
        id: "comment",
        label: "Leave review comments",
        hint: "Keep PR #51 open and send review feedback to the worker",
      },
    ],
  });

  const loftSnoozed = await create(leases.loft, {
    kind: "review",
    ask: "Audit fallback shadow-map resolution on integrated GPUs?",
    summary:
      "Lower-tier laptops drop from 60fps to 48fps on 2048px shadow maps; switching default to 1024px restores 60fps with minimal visual softness.",
    options: [
      {
        id: "use_1024",
        label: "Default to 1024px on integrated GPUs",
        hint: "Restore 60fps on lower-tier laptops with slightly softer shadows",
        recommended: true,
      },
      {
        id: "keep_2048",
        label: "Keep 2048px everywhere",
        hint: "Preserve sharper shadows while keeping 48fps on integrated GPUs",
      },
    ],
  });
  await rpc("echo.actions.snooze", {
    ...mut("snz_loft"),
    actionId: loftSnoozed,
    snoozedUntil: hoursFromNow(6),
  });

  const loftPast = await create(leases.loft, {
    kind: "approval",
    checkId: checks.leakAudit,
    ask: "Switch WebGL2 mesh pooling to explicit dispose hooks before 2.4.0?",
    summary:
      "Replaced WeakRef cleanup with explicit buffer recycling on scene teardown so 500-frame leak audits stay deterministic.",
    options: [
      {
        id: "pool_explicit",
        label: "Approve explicit buffer recycling",
        hint: "Ship deterministic dispose hooks in 2.4.0 instead of WeakRef",
        recommended: true,
      },
      {
        id: "keep_weakref",
        label: "Keep WeakRef finalizers",
        hint: "Retain GC-driven buffer cleanup and accept non-deterministic leak timing",
      },
    ],
    recommendation: {
      optionId: "pool_explicit",
      rationale: "WeakRef GC timing caused flaky leak reports across Chromium runs.",
      suggestedRule: "Prefer deterministic buffer disposal over WeakRef finalizers in WebGL code",
    },
  });
  await rpc("echo.actions.resolve", {
    ...mut("res_loft_past"),
    actionId: loftPast,
    resolution: {
      optionId: "pool_explicit",
      note: "Looks clean and deterministic; let's ship it for 2.4.0.",
      sideChatNote: "Confirmed HMR disposes previous WebGL context cleanly before re-allocating.",
    },
    saveRuleText: "Prefer deterministic buffer disposal over WeakRef finalizers in WebGL code",
  });

  const kestrelPast = await create(leases.kestrel, {
    kind: "review",
    checkId: checks.terraform,
    ask: "Approve Terraform blue/green target group module across eu-west-1 & us-east-1?",
    summary:
      "Adds weighted target groups with zero-downtime health-check draining and outputs ARN bindings for the canary workflow.",
    options: [
      {
        id: "approve_tf",
        label: "Approve Terraform plan",
        hint: "Apply weighted target groups to both eu-west-1 and us-east-1",
        recommended: true,
      },
      {
        id: "eu_only",
        label: "Apply eu-west-1 first",
        hint: "Roll out eu-west-1 before provisioning us-east-1",
      },
    ],
  });
  await rpc("echo.actions.resolve", {
    ...mut("res_kestrel_past"),
    actionId: kestrelPast,
    resolution: {
      optionId: "approve_tf",
      note: "Dry-run diff matches staging expectations.",
    },
  });

  const atlasDismissed = await create(leases.atlas, {
    kind: "input",
    ask: "Backport GraphQL v3 rate-limit headers to legacy v1 REST gateway?",
    summary: "Legacy v1 gateway is scheduled for retirement next month.",
    options: [
      {
        id: "backport",
        label: "Backport headers",
        hint: "Add GraphQL v3 rate-limit headers to the retiring v1 REST gateway",
      },
      {
        id: "skip",
        label: "Skip legacy v1",
        hint: "Keep v1 unchanged until its retirement next month",
        recommended: true,
      },
    ],
  });
  await rpc("echo.actions.dismiss", {
    ...mut("dis_atlas"),
    actionId: atlasDismissed,
    reason: "Legacy v1 gateway is retiring next month; no need to backport.",
  });
  return count;
}
