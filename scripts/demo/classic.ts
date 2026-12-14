import { hoursFromNow, seedClassicActions } from "./classic-actions.ts";
import type { DemoClient } from "../offline/client.ts";
import { demoRecords, seedBoards } from "./dataset.ts";

/** The fixed review dataset used by smoke and browser tests. */
export async function seedClassic(
  client: DemoClient,
  leaseFor: (spaceId: string) => Promise<string>,
) {
  const { space, board, rule, goal, check, met, ensureOrchestrators } = demoRecords(client);
  const loftline = await space("loftline");
  const kestrel = await space("kestrel");
  const atlas = await space("atlas");
  const northstar = await space("northstar");
  const vesper = await space("vesper");
  const harbor = await space("harbor");
  const spaces = [loftline, kestrel, atlas, northstar, vesper, harbor];
  for (const id of spaces) await board(id);

  const release = await goal(loftline, "Viewer review: every finding fixed", {
    dueAt: hoursFromNow(48),
    loopEnabled: true,
    loopSchedule: "0 */2 * * *",
  });
  const leakAudit = await check(release, "WebGL2 instanced mesh buffers pass leak audit");
  await met(leakAudit, "500-frame Chromium heap snapshot confirmed 0 retained buffers.");
  const publish = await check(
    release,
    "Per-frame render suite passes under 16ms and publishes 2.4.0",
  );
  await check(release, "Changelog and migration notes published to release tag");

  const camera = await goal(loftline, "Zero-allocation camera spring pipeline", {
    dueAt: hoursFromNow(96),
  });
  const allocations = await check(
    camera,
    "Eliminate temporary Float32Array allocations in OrbitController",
  );
  await met(allocations, "Verified 0 heap allocations / frame across 500 frames.");
  await check(camera, "Desktop & mobile touch gesture regression tests green");

  const kestrelGoal = await goal(kestrel, "Zero-downtime canary deploy pipeline", {
    dueAt: hoursFromNow(30),
    loopEnabled: true,
    loopSchedule: "0 */4 * * *",
  });
  const terraform = await check(kestrelGoal, "Terraform blue/green target group module verified");
  await met(terraform, "Dry-run plan clean across eu-west-1 & us-east-1.");
  const canary = await check(kestrelGoal, "Staging canary rollout parameters approved");
  await check(kestrelGoal, "Automated rollback drill completes in under 45s");

  const atlasGoal = await goal(atlas, "GraphQL v3 rate-limiting & schema cutover", {
    dueAt: hoursFromNow(18),
    loopEnabled: true,
    loopSchedule: "0 * * * *",
  });
  const queries = await check(
    atlasGoal,
    "Persisted query allow-list synced from web & iOS clients",
  );
  await met(queries, "312 operations validated against schema v3.4.");
  const soak = await check(atlasGoal, "Redis token-bucket soak test passes at 5k req/s");
  await check(atlasGoal, "Deprecated v2 mutation aliases emit Sunset headers");

  const northGoal = await goal(northstar, "Q4 billing webhook idempotency audit", {
    dueAt: hoursFromNow(72),
  });
  const replays = await check(northGoal, "Duplicate invoice.paid replays deduplicated atomically");
  await met(replays, "PostgreSQL unique index + replay test suite green.");
  const retries = await check(northGoal, "Exponential backoff retry policy signed off");

  // Vesper has a goal with no open blockers. Harbor Docs has no active goals.
  const vesperGoal = await goal(vesper, "Offline SQLite sync snapshot compression", {
    closeMode: "manual",
  });
  await check(vesperGoal, "Benchmark zstd dictionary compression on 50MB traces");

  await rule(loftline, "Always run typecheck and WebGL frame benchmarks before proposing a merge");
  await rule(atlas, "Keep p99 API latency under 85ms on staging soak runs");
  await rule(northstar, "Never modify Stripe webhook signing tolerance without explicit approval");

  await ensureOrchestrators([loftline, kestrel, atlas, northstar]);
  const actions = await seedClassicActions(
    client,
    {
      loft: await leaseFor(loftline),
      kestrel: await leaseFor(kestrel),
      atlas: await leaseFor(atlas),
      north: await leaseFor(northstar),
    },
    { publish, leakAudit, canary, terraform, soak, retries },
  );
  await seedBoards(client, loftline, {
    slug: "operations",
    title: "Operations",
    description: "Live summary of release gates across active Spaces.",
    device: "Review Tablet",
  });
  const goals = [release, camera, kestrelGoal, atlasGoal, northGoal, vesperGoal];
  return { spaces: spaces.length, goals: goals.length, actions };
}
