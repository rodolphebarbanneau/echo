import { launchFixture, fixtureBearer } from "./fixture-provider.ts";
import { verifyFixtureTurns } from "./fixture-turns.ts";
import { spawn, type ChildProcess } from "node:child_process";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import Process from "node:process";
import { getFreePort } from "./server-process.ts";

interface DemoCliOptions {
  readonly port: string;
  readonly host: string;
  readonly fresh: boolean;
  readonly openBrowser: boolean;
  readonly smoke: boolean;
  readonly classic: boolean;
  readonly dataRoot: string;
}

/**
 * The data a new sample workspace starts with. "classic" is the fixed review dataset
 * the automated tests assert against. "story" is the Loftline 2.4 release, played by
 * simulated workers, and needs a fixture started with launchStoryFixture.
 */
export type DemoScenario = "classic" | "story";
const SEEDED_FLAG = ".demo-seeded";
const STORY_FLAG = "story ";

function parseArgs(argv: ReadonlyArray<string>): DemoCliOptions {
  let port = Process.env.ECHO_DEMO_PORT ?? "4774";
  let host = Process.env.ECHO_DEMO_HOST ?? "127.0.0.1";
  let fresh = false;
  let openBrowser = true;
  let smoke = false;
  let classic = false;
  let dataRoot = Process.env.ECHO_DEMO_DATA_DIR ?? Path.join(Os.homedir(), ".echo", "demo");

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--fresh") {
      fresh = true;
    } else if (arg === "--keep") {
      fresh = false;
    } else if (arg === "--no-browser") {
      openBrowser = false;
    } else if (arg === "--smoke") {
      smoke = true;
      openBrowser = false;
    } else if (arg === "--classic") {
      classic = true;
    } else if (arg === "--port" && argv[i + 1]) {
      port = argv[i + 1]!;
      i += 1;
    } else if (arg === "--host" && argv[i + 1]) {
      host = argv[i + 1]!;
      i += 1;
    } else if (arg === "--data-dir" && argv[i + 1]) {
      dataRoot = Path.resolve(argv[i + 1]!);
      i += 1;
    }
  }

  return { port, host, fresh, openBrowser, smoke, classic, dataRoot: Path.resolve(dataRoot) };
}

function launchBrowserUrl(url: string): void {
  try {
    if (Process.platform === "win32") {
      spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
    } else if (Process.platform === "darwin") {
      spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    } else {
      spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
    }
  } catch {
    // Non-fatal if OS browser launcher is unavailable
  }
}

function createApiClient(baseUrl: string, sessionCookie: string) {
  let seq = 0;
  const mut = (tag: string) => ({ mutationId: `demo_${tag}_${Date.now()}_${++seq}` });

  const rpc = async <T = unknown>(
    method: string,
    payload: Record<string, unknown> = {},
  ): Promise<T> => {
    const res = await fetch(`${baseUrl}/api/echo/rpc`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: sessionCookie,
      },
      body: JSON.stringify({ method, payload }),
    });
    const text = await res.text();
    let body: { ok?: boolean; result?: T; error?: unknown };
    try {
      body = JSON.parse(text) as { ok?: boolean; result?: T; error?: unknown };
    } catch {
      throw new Error(`RPC ${method} returned non-JSON (${res.status}): ${text.slice(0, 300)}`);
    }
    if (!res.ok || !body.ok) {
      throw new Error(
        `RPC ${method} failed (${res.status}): ${JSON.stringify(body.error ?? body)}`,
      );
    }
    return body.result as T;
  };

  const mcpCall = async <T = unknown>(
    authHeader: string,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<T> => {
    const res = await fetch(`${baseUrl}/api/echo/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: authHeader,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: ++seq,
        method: "tools/call",
        params: {
          name: toolName,
          arguments: args,
        },
      }),
    });
    const body = (await res.json()) as {
      error?: unknown;
      result?: { isError?: boolean; content?: Array<{ text?: string }> };
    };
    if (!res.ok || body.error || body.result?.isError) {
      throw new Error(
        `MCP ${toolName} failed (${res.status}): ${JSON.stringify(body.error ?? body.result)}`,
      );
    }
    const raw = body.result?.content?.[0]?.text ?? "{}";
    return JSON.parse(raw) as T;
  };

  return { mut, rpc, mcpCall };
}

async function seedDemoWorkspace(
  child: ChildProcess,
  baseUrl: string,
  echoHome: string,
  sessionCookie: string,
): Promise<{
  readonly spaces: number;
  readonly goals: number;
  readonly actions: number;
  readonly boards: number;
  readonly widgets: number;
}> {
  const { mut, rpc, mcpCall } = createApiClient(baseUrl, sessionCookie);

  const isoFromNow = (hours: number) => new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();

  // 1. Seed 6 spaces: 4 with goals, checks, actions and rules, plus 2 empty Spaces
  const loftline = await rpc<{ id: string }>("echo.spaces.create", {
    ...mut("proj_loftline"),
    name: "Loftline",
    color: "#2dd4bf",
  });
  const kestrel = await rpc<{ id: string }>("echo.spaces.create", {
    ...mut("proj_kestrel"),
    name: "Kestrel",
    color: "#3d7bff",
  });
  const atlas = await rpc<{ id: string }>("echo.spaces.create", {
    ...mut("proj_atlas"),
    name: "Atlas API",
    color: "#a855f7",
  });
  const northstar = await rpc<{ id: string }>("echo.spaces.create", {
    ...mut("proj_northstar"),
    name: "Northstar",
    color: "#f97316",
  });
  const vesper = await rpc<{ id: string }>("echo.spaces.create", {
    ...mut("proj_vesper"),
    name: "Vesper",
    color: "#f59e0b",
  });
  const harbor = await rpc<{ id: string }>("echo.spaces.create", {
    ...mut("proj_harbor"),
    name: "Harbor Docs",
    color: "#10b981",
  });

  // The sample Spaces already have boards. User-created Spaces keep the first-board choice.
  for (const space of [loftline, kestrel, atlas, northstar, vesper, harbor]) {
    await rpc("echo.boards.initialize", {
      ...mut("space_board"),
      spaceId: space.id,
      template: "default",
    });
  }

  // 2. Goals & Checks (mix of met, waiting_you via linked actions, stopped/failed, and open so rings render multi-segment arcs)
  const loftGoal1 = await rpc<{ id: string }>("echo.goals.create", {
    ...mut("g_loft1"),
    spaceId: loftline.id,
    title: "Viewer review: every finding fixed",
    dueAt: isoFromNow(48),
    closeMode: "all_checks",
    loopEnabled: true,
    loopSchedule: "0 */2 * * *",
  });
  const loftCheck1a = await rpc<{ id: string }>("echo.checks.create", {
    ...mut("c_loft1a"),
    goalId: loftGoal1.id,
    text: "WebGL2 instanced mesh buffers pass leak audit",
    decider: "human",
  });
  await rpc("echo.checks.markMet", {
    ...mut("c_loft1a_met"),
    checkId: loftCheck1a.id,
    proofText: "500-frame Chromium heap snapshot confirmed 0 retained buffers.",
  });
  const loftCheck1b = await rpc<{ id: string }>("echo.checks.create", {
    ...mut("c_loft1b"),
    goalId: loftGoal1.id,
    text: "Per-frame render suite passes under 16ms and publishes 2.4.0",
    decider: "human",
  });
  await rpc("echo.checks.create", {
    ...mut("c_loft1c"),
    goalId: loftGoal1.id,
    text: "Changelog and migration notes published to release tag",
    decider: "human",
  });

  const loftGoal2 = await rpc<{ id: string }>("echo.goals.create", {
    ...mut("g_loft2"),
    spaceId: loftline.id,
    title: "Zero-allocation camera spring pipeline",
    dueAt: isoFromNow(96),
    closeMode: "all_checks",
    loopEnabled: false,
  });
  const loftCheck2a = await rpc<{ id: string }>("echo.checks.create", {
    ...mut("c_loft2a"),
    goalId: loftGoal2.id,
    text: "Eliminate temporary Float32Array allocations in OrbitController",
    decider: "human",
  });
  await rpc("echo.checks.markMet", {
    ...mut("c_loft2a_met"),
    checkId: loftCheck2a.id,
    proofText: "Verified 0 heap allocations / frame across 500 frames.",
  });
  await rpc("echo.checks.create", {
    ...mut("c_loft2b"),
    goalId: loftGoal2.id,
    text: "Desktop & mobile touch gesture regression tests green",
    decider: "human",
  });

  const kestrelGoal = await rpc<{ id: string }>("echo.goals.create", {
    ...mut("g_kestrel"),
    spaceId: kestrel.id,
    title: "Zero-downtime canary deploy pipeline",
    dueAt: isoFromNow(30),
    closeMode: "all_checks",
    loopEnabled: true,
    loopSchedule: "0 */4 * * *",
  });
  const kestrelCheckA = await rpc<{ id: string }>("echo.checks.create", {
    ...mut("c_kestrel_a"),
    goalId: kestrelGoal.id,
    text: "Terraform blue/green target group module verified",
    decider: "human",
  });
  await rpc("echo.checks.markMet", {
    ...mut("c_kestrel_a_met"),
    checkId: kestrelCheckA.id,
    proofText: "Dry-run plan clean across eu-west-1 & us-east-1.",
  });
  const kestrelCheckB = await rpc<{ id: string }>("echo.checks.create", {
    ...mut("c_kestrel_b"),
    goalId: kestrelGoal.id,
    text: "Staging canary rollout parameters approved",
    decider: "human",
  });
  await rpc("echo.checks.create", {
    ...mut("c_kestrel_c"),
    goalId: kestrelGoal.id,
    text: "Automated rollback drill completes in under 45s",
    decider: "human",
  });

  const atlasGoal = await rpc<{ id: string }>("echo.goals.create", {
    ...mut("g_atlas"),
    spaceId: atlas.id,
    title: "GraphQL v3 rate-limiting & schema cutover",
    dueAt: isoFromNow(18),
    closeMode: "all_checks",
    loopEnabled: true,
    loopSchedule: "0 * * * *",
  });
  const atlasCheckA = await rpc<{ id: string }>("echo.checks.create", {
    ...mut("c_atlas_a"),
    goalId: atlasGoal.id,
    text: "Persisted query allow-list synced from web & iOS clients",
    decider: "human",
  });
  await rpc("echo.checks.markMet", {
    ...mut("c_atlas_a_met"),
    checkId: atlasCheckA.id,
    proofText: "312 operations validated against schema v3.4.",
  });
  const atlasCheckB = await rpc<{ id: string }>("echo.checks.create", {
    ...mut("c_atlas_b"),
    goalId: atlasGoal.id,
    text: "Redis token-bucket soak test passes at 5k req/s",
    decider: "human",
  });
  await rpc("echo.checks.create", {
    ...mut("c_atlas_c"),
    goalId: atlasGoal.id,
    text: "Deprecated v2 mutation aliases emit Sunset headers",
    decider: "human",
  });

  const northGoal = await rpc<{ id: string }>("echo.goals.create", {
    ...mut("g_north"),
    spaceId: northstar.id,
    title: "Q4 billing webhook idempotency audit",
    dueAt: isoFromNow(72),
    closeMode: "all_checks",
    loopEnabled: false,
  });
  const northCheckA = await rpc<{ id: string }>("echo.checks.create", {
    ...mut("c_north_a"),
    goalId: northGoal.id,
    text: "Duplicate invoice.paid replays deduplicated atomically",
    decider: "human",
  });
  await rpc("echo.checks.markMet", {
    ...mut("c_north_a_met"),
    checkId: northCheckA.id,
    proofText: "PostgreSQL unique index + replay test suite green.",
  });
  const northCheckB = await rpc<{ id: string }>("echo.checks.create", {
    ...mut("c_north_b"),
    goalId: northGoal.id,
    text: "Exponential backoff retry policy signed off",
    decider: "human",
  });

  // Vesper has a goal with no open blockers. Harbor Docs has no active goals.
  const vesperGoal = await rpc<{ id: string }>("echo.goals.create", {
    ...mut("g_vesper"),
    spaceId: vesper.id,
    title: "Offline SQLite sync snapshot compression",
    closeMode: "manual",
    loopEnabled: false,
  });
  await rpc("echo.checks.create", {
    ...mut("c_vesper_a"),
    goalId: vesperGoal.id,
    text: "Benchmark zstd dictionary compression on 50MB traces",
    decider: "human",
  });

  // 3. Learned Space Rules
  await rpc("echo.rules.create", {
    ...mut("rule_loft1"),
    spaceId: loftline.id,
    text: "Always run typecheck and WebGL frame benchmarks before proposing a merge",
  });
  await rpc("echo.rules.create", {
    ...mut("rule_atlas1"),
    spaceId: atlas.id,
    text: "Keep p99 API latency under 85ms on staging soak runs",
  });
  await rpc("echo.rules.create", {
    ...mut("rule_north1"),
    spaceId: northstar.id,
    text: "Never modify Stripe webhook signing tolerance without explicit approval",
  });

  // 4. Ensure orchestrator workspaces exist so each space (and Root) has its scoped MCP token
  for (const pid of [null, loftline.id, kestrel.id, atlas.id, northstar.id] as const) {
    await rpc("echo.orchestrator.ensureThread", {
      ...mut(`orch_${pid ?? "root"}`),
      spaceId: pid,
    });
  }

  const loftAuth = await fixtureBearer(child, Path.join(echoHome, "orchestrators", loftline.id));
  const kestrelAuth = await fixtureBearer(child, Path.join(echoHome, "orchestrators", kestrel.id));
  const atlasAuth = await fixtureBearer(child, Path.join(echoHome, "orchestrators", atlas.id));
  const northAuth = await fixtureBearer(child, Path.join(echoHome, "orchestrators", northstar.id));

  // 5. Rich Actions across all 4 kinds: approval, review, multi-step input wizard, failed, snoozed, and loose Root action
  await mcpCall(loftAuth, "echo_create_action", {
    kind: "approval",
    checkId: loftCheck1b.id,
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

  await mcpCall(loftAuth, "echo_create_action", {
    kind: "review",
    ask: "Merge PR #48: eliminate per-frame allocations in WebGL viewport?",
    summary:
      "Second-agent review completed in 1 round with 0 remaining findings. Buffer pooling resets cleanly between resize events.",
    options: [
      { id: "merge", label: "Squash merge PR #48", hint: "Merge into main now", recommended: true },
      { id: "revise", label: "Request changes", hint: "Send follow-up notes to worker" },
      { id: "defer", label: "Leave open for now" },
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

  // Multi-step Input Wizard Action on Kestrel!
  await mcpCall(kestrelAuth, "echo_create_action", {
    kind: "input",
    checkId: kestrelCheckB.id,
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

  // Failed Action on Atlas API!
  await mcpCall(atlasAuth, "echo_create_action", {
    kind: "failed",
    checkId: atlasCheckB.id,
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
      { id: "investigate", label: "Pause and inspect traces manually" },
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

  // Approval Action on Northstar + a second snoozed Action so Snoozed tab is populated too
  await mcpCall(northAuth, "echo_create_action", {
    kind: "approval",
    checkId: northCheckB.id,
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

  const snoozedCreated = await mcpCall<{ actionId?: string; id?: string }>(
    northAuth,
    "echo_create_action",
    {
      kind: "review",
      ask: "Review Q4 tax export CSV column ordering before month-end close?",
      summary: "Finance requested moving invoice_currency ahead of tax_amount_cents.",
      options: [
        { id: "ship", label: "Approve CSV column update", recommended: true },
        { id: "keep", label: "Keep existing format" },
      ],
    },
  );
  const snoozedId = snoozedCreated.actionId ?? snoozedCreated.id;
  if (snoozedId) {
    await rpc("echo.actions.snooze", {
      ...mut("snz_north"),
      actionId: snoozedId,
      snoozedUntil: isoFromNow(18),
    });
  }

  // Extra actions on Loftline (4 open total -> showcases Orbit's 2 + "+2" action overflow pile on focus!)
  await mcpCall(loftAuth, "echo_create_action", {
    kind: "input",
    ask: "Drop WebGL1 fallback shim in @loftline/viewport 2.4?",
    summary:
      "Telemetry shows < 0.04% WebGL1 sessions over the last 90 days. Removing the shim trims 14 kB from the bundle.",
    options: [
      { id: "drop", label: "Drop WebGL1 shim", hint: "Saves 14 kB gzipped", recommended: true },
      { id: "keep", label: "Keep until v3.0", hint: "Defer breaking change" },
    ],
  });

  await mcpCall(loftAuth, "echo_create_action", {
    kind: "review",
    ask: "Review shader cache invalidation key PR #51?",
    summary:
      "Hashes vertex + fragment source with WebGL2 driver renderer string to prevent stale compiled programs across GPU updates.",
    options: [
      { id: "approve", label: "Approve & merge PR #51", recommended: true },
      { id: "comment", label: "Leave review comments" },
    ],
  });

  // Snoozed + Past Actions so Actions history, Snoozed presets, and Goal past-decision links shine!
  const loftSnoozed = await mcpCall<{ actionId?: string; id?: string }>(
    loftAuth,
    "echo_create_action",
    {
      kind: "review",
      ask: "Audit fallback shadow-map resolution on integrated GPUs?",
      summary:
        "Lower-tier laptops drop from 60fps to 48fps on 2048px shadow maps; switching default to 1024px restores 60fps with minimal visual softness.",
      options: [
        { id: "use_1024", label: "Default to 1024px on integrated GPUs", recommended: true },
        { id: "keep_2048", label: "Keep 2048px everywhere" },
      ],
    },
  );
  const loftSnoozedId = loftSnoozed.actionId ?? loftSnoozed.id;
  if (loftSnoozedId) {
    await rpc("echo.actions.snooze", {
      ...mut("snz_loft"),
      actionId: loftSnoozedId,
      snoozedUntil: isoFromNow(6),
    });
  }

  const loftPast = await mcpCall<{ actionId?: string; id?: string }>(
    loftAuth,
    "echo_create_action",
    {
      kind: "approval",
      checkId: loftCheck1a.id,
      ask: "Switch WebGL2 mesh pooling to explicit dispose hooks before 2.4.0?",
      summary:
        "Replaced WeakRef cleanup with explicit buffer recycling on scene teardown so 500-frame leak audits stay deterministic.",
      options: [
        { id: "pool_explicit", label: "Approve explicit buffer recycling", recommended: true },
        { id: "keep_weakref", label: "Keep WeakRef finalizers" },
      ],
      recommendation: {
        optionId: "pool_explicit",
        rationale: "WeakRef GC timing caused flaky leak reports across Chromium runs.",
        suggestedRule: "Prefer deterministic buffer disposal over WeakRef finalizers in WebGL code",
      },
    },
  );
  const loftPastId = loftPast.actionId ?? loftPast.id;
  if (loftPastId) {
    await rpc("echo.actions.resolve", {
      ...mut("res_loft_past"),
      actionId: loftPastId,
      resolution: {
        optionId: "pool_explicit",
        note: "Looks clean and deterministic; let's ship it for 2.4.0.",
        sideChatNote: "Confirmed HMR disposes previous WebGL context cleanly before re-allocating.",
      },
      saveRuleText: "Prefer deterministic buffer disposal over WeakRef finalizers in WebGL code",
    });
  }

  const kestrelPast = await mcpCall<{ actionId?: string; id?: string }>(
    kestrelAuth,
    "echo_create_action",
    {
      kind: "review",
      checkId: kestrelCheckA.id,
      ask: "Approve Terraform blue/green target group module across eu-west-1 & us-east-1?",
      summary:
        "Adds weighted target groups with zero-downtime health-check draining and outputs ARN bindings for the canary workflow.",
      options: [
        { id: "approve_tf", label: "Approve Terraform plan", recommended: true },
        { id: "eu_only", label: "Apply eu-west-1 first" },
      ],
    },
  );
  const kestrelPastId = kestrelPast.actionId ?? kestrelPast.id;
  if (kestrelPastId) {
    await rpc("echo.actions.resolve", {
      ...mut("res_kestrel_past"),
      actionId: kestrelPastId,
      resolution: {
        optionId: "approve_tf",
        note: "Dry-run diff matches staging expectations.",
      },
    });
  }

  const atlasDismissed = await mcpCall<{ actionId?: string; id?: string }>(
    atlasAuth,
    "echo_create_action",
    {
      kind: "input",
      ask: "Backport GraphQL v3 rate-limit headers to legacy v1 REST gateway?",
      summary: "Legacy v1 gateway is scheduled for retirement next month.",
      options: [
        { id: "backport", label: "Backport headers" },
        { id: "skip", label: "Skip legacy v1", recommended: true },
      ],
    },
  );
  const atlasDismissedId = atlasDismissed.actionId ?? atlasDismissed.id;
  if (atlasDismissedId) {
    await rpc("echo.actions.dismiss", {
      ...mut("dis_atlas"),
      actionId: atlasDismissedId,
      reason: "Legacy v1 gateway is retiring next month; no need to backport.",
    });
  }

  // 6. Extra Root Board + Extra Space Board + Custom Widget so Board Face tabs (`Overview | Board | Operations`) & Widgets Studio shine
  const opsBoard = await rpc<{ id: string }>("echo.boards.create", {
    ...mut("board_ops"),
    spaceId: null,
    slug: "operations",
    title: "Operations",
  });
  await rpc("echo.boards.create", {
    ...mut("board_loft_rel"),
    spaceId: loftline.id,
    slug: "releases",
    title: "Releases",
  });

  const releaseWidget = await rpc<{ id: string }>("echo.widgets.create", {
    ...mut("widget_rel"),
    slug: "release-readiness",
    title: "Release readiness",
    description: "Live summary of release gates across active Spaces.",
    template: "status",
    defaultSize: "l",
  });
  await rpc("echo.widgets.refresh", {
    ...mut("widget_rel_refresh"),
    widgetId: releaseWidget.id,
    size: "l",
  });
  await rpc("echo.boards.placeWidget", {
    ...mut("widget_rel_place"),
    boardId: opsBoard.id,
    widgetId: releaseWidget.id,
    size: "l",
  });

  // 7. Enrolled demo device so Settings → Connections / Access isn't empty
  await rpc("echo.fleet.enrolDevice", {
    ...mut("dev_tablet"),
    label: "Review Tablet",
  });

  return {
    spaces: 6,
    goals: 6,
    actions: 12,
    boards: 2,
    widgets: 1,
  };
}

export function prepareDemoRoot(directory: string, fresh: boolean): string {
  // Native projects live in this directory and can contain user work. Never clear it on startup.
  Fs.mkdirSync(directory, { recursive: true });
  return fresh ? Fs.mkdtempSync(Path.join(directory, "fresh-")) : directory;
}

/** Which scenario a data root holds, or null before it has been seeded. */
export function seededDemoScenario(dataRoot: string): DemoScenario | null {
  try {
    return Fs.readFileSync(Path.join(dataRoot, SEEDED_FLAG), "utf8").startsWith(STORY_FLAG)
      ? "story"
      : "classic";
  } catch {
    return null;
  }
}

export async function seedAndPairDemo(
  fixture: ReturnType<typeof launchFixture>,
  dataRoot: string,
  port: number,
  // Callers that pass nothing keep the classic dataset. Seeded data is never replaced.
  options: {
    readonly scenario?: DemoScenario;
    /** The instant a story fixture's clock started at, if it runs on one. */
    readonly clock?: string;
  } = {},
) {
  const { child } = fixture;
  const echoHome = Path.join(dataRoot, "echo");
  const baseUrl = `http://127.0.0.1:${port}`;
  const startupToken = await fixture.waitForPairing();
  // Exchange startup credential for a server session cookie so we can seed via live RPCs
  const sessionRes = await fetch(`${baseUrl}/api/auth/browser-session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ credential: startupToken }),
  });
  if (!sessionRes.ok) {
    throw new Error(`[demo] Failed to authenticate demo seeder (${sessionRes.status}).`);
  }
  const setCookies = sessionRes.headers.getSetCookie();
  const sessionCookie = setCookies.map((c) => c.split(";", 1)[0]!).join("; ");

  const alreadySeededFlag = Path.join(dataRoot, SEEDED_FLAG);
  let story: import("./demo/story.ts").StorySummary | null = null;
  if (!Fs.existsSync(alreadySeededFlag) && options.scenario === "story") {
    console.log(
      "[demo] Playing the Loftline 2.4 release story with simulated workers. This takes about two minutes...",
    );
    const { seedStory } = await import("./demo/story.ts");
    story = await seedStory(fixture, baseUrl, sessionCookie, {
      ...(options.clock ? { clock: options.clock } : {}),
      log: (line) => console.log("[demo]   " + line),
    });
    Fs.writeFileSync(alreadySeededFlag, STORY_FLAG + new Date().toISOString(), "utf8");
    console.log(
      `[demo] Seeded ${story.counts.spaces} spaces, ${story.counts.goals} goals, ${story.counts.actions} actions and ${story.counts.workers} worker reports.`,
    );
  } else if (!Fs.existsSync(alreadySeededFlag)) {
    console.log(
      "[demo] Seeding realistic review dataset (spaces, goals, checks, actions, boards, widget)...",
    );
    const summary = await seedDemoWorkspace(child, baseUrl, echoHome, sessionCookie);
    Fs.writeFileSync(alreadySeededFlag, new Date().toISOString(), "utf8");
    console.log(
      `[demo] Seeded ${summary.spaces} spaces (4 with work + 2 empty), ${summary.goals} goals, ${summary.actions} actions (approval/review/wizard/failed/snoozed), ${summary.boards} extra boards, and ${summary.widgets} custom widget.`,
    );
  } else {
    console.log(
      "[demo] Using the existing demo. Pass --fresh to create a separate sample workspace.",
    );
  }

  fixture.assertIsolated();
  // Mint a fresh full-scope one-click pairing link for the user's browser
  const freshPairRes = await fetch(`${baseUrl}/api/auth/pairing-token`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: sessionCookie,
    },
    body: JSON.stringify({}),
  });
  let browserLaunchUrl = `${baseUrl}/pair#token=${startupToken}`;
  if (freshPairRes.ok) {
    const freshJson = (await freshPairRes.json()) as { credential?: string };
    if (freshJson.credential) {
      browserLaunchUrl = `${baseUrl}/pair#token=${freshJson.credential}`;
    }
  }

  return { baseUrl, browserLaunchUrl, sessionCookie, story };
}

async function main(): Promise<void> {
  const opts = parseArgs(Process.argv.slice(2));
  // Interactive demos can retain sample data. Automated smoke never reopens a demo.
  const dataRoot = opts.smoke
    ? Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-demo-smoke-"))
    : prepareDemoRoot(opts.dataRoot, opts.fresh);
  const port = opts.smoke ? await getFreePort() : Number(opts.port);
  if (!opts.smoke && !["localhost", "127.0.0.1"].includes(opts.host)) {
    throw new Error("The offline demo only listens on loopback.");
  }
  console.log(
    `[demo] Starting offline sample workspace in ${dataRoot}. Provider replies are simulated.`,
  );
  // A new sample workspace plays the release story. A workspace seeded earlier keeps
  // its data and the fixture it was made with, and smoke runs stay on the classic one.
  const seeded = seededDemoScenario(dataRoot);
  const scenario: DemoScenario =
    opts.smoke || opts.classic ? (seeded ?? "classic") : (seeded ?? "story");
  const fixture =
    scenario === "story"
      ? (await import("./demo/story-fixture.ts")).launchStoryFixture(dataRoot, port)
      : launchFixture(dataRoot, port);
  const shutdown = () => {
    void fixture.stop();
  };
  Process.once("exit", () => {
    fixture.child.kill();
  });
  Process.once("SIGINT", shutdown);
  Process.once("SIGTERM", shutdown);
  try {
    const { baseUrl, browserLaunchUrl, sessionCookie } = await seedAndPairDemo(
      fixture,
      dataRoot,
      port,
      { scenario },
    );
    if (opts.smoke) {
      const snapRes = await fetch(`${baseUrl}/api/echo/rpc`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: sessionCookie },
        body: JSON.stringify({ method: "echo.sync.snapshot", payload: {} }),
      });
      const snapJson = (await snapRes.json()) as {
        ok?: boolean;
        result?: { spaces?: unknown[]; goals?: unknown[]; actions?: unknown[] };
      };
      const pCount = snapJson.result?.spaces?.length ?? 0;
      const gCount = snapJson.result?.goals?.length ?? 0;
      const aCount = snapJson.result?.actions?.length ?? 0;
      console.log(
        `[demo] Smoke verification OK: snapshot has ${pCount} spaces, ${gCount} goals, ${aCount} actions.`,
      );
      if (pCount < 6 || gCount < 6 || aCount < 7) {
        throw new Error("Seeded demo did not meet the minimum data checks.");
      }
      await verifyFixtureTurns(fixture, baseUrl, sessionCookie);
      return;
    }

    console.log("");
    console.log("========================================================================");
    console.log("  Echo Demo Workspace Ready!");
    console.log("========================================================================");
    console.log(`  One-click auto-pair URL : ${browserLaunchUrl}`);
    console.log(`  Overview (Orbit) view   : ${baseUrl}/echo/orbit  (or press V anywhere)`);
    console.log(`  Dashboard Root Board    : ${baseUrl}/echo`);
    console.log("------------------------------------------------------------------------");
    console.log("  Shortcuts: V = Overview/Dashboard · W = Board face · C = Orchestrator");
    console.log("             Drag a space onto another to cluster · F = Fullscreen");
    console.log("  Press Ctrl+C to stop the demo server.");
    console.log("========================================================================");
    console.log("");

    if (opts.openBrowser) {
      launchBrowserUrl(browserLaunchUrl);
    }

    await new Promise<void>((done) =>
      fixture.child.once("exit", (code) => {
        Process.exitCode = code ?? 0;
        done();
      }),
    );
  } finally {
    try {
      await fixture.finish();
    } finally {
      if (opts.smoke) Fs.rmSync(dataRoot, { recursive: true, force: true, maxRetries: 8 });
    }
  }
}

if (Process.argv[1] && Path.resolve(Process.argv[1]) === import.meta.filename) {
  await main();
}
