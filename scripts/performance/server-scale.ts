/**
 * Run with node --expose-gc scripts/performance/server-scale.ts after applying the overlay.
 * Ten Spaces share a growing native inventory. No engine, provider, server or disk database.
 */
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { REPO_ROOT } from "../shared/paths.ts";
import { writeReport } from "./shared/report.ts";
import {
  EnvironmentId,
  ProjectId,
  SpaceId,
  ThreadId,
} from "../../.build/t3code/packages/echo-contracts/src/ids.ts";
import {
  ChangeFeed,
  FleetMirror,
  OrchestrationDatabase,
  OrchestrationStore,
  nativeThreadShell,
  type GatewayThreadShell,
  type T3Gateway,
} from "../../.build/t3code/packages/echo-server/src/index.ts";
import { collectHardwareMetadata } from "./shared/metadata.ts";
import { seedSyntheticDatabase } from "./server/database.ts";
import { percentile, round2 } from "./shared/statistics.ts";
import {
  MASTER_ENV_ID,
  buildSyntheticThreadShells,
  createSyntheticGateway,
  detIso,
  padId,
} from "./server/fixtures.ts";

const { values } = parseArgs({
  options: { out: { type: "string", default: ".build/performance/server-scale.json" } },
});
const output = resolve(REPO_ROOT, values.out);
const environmentId = EnvironmentId.make(MASTER_ENV_ID);
const spaces = 10;
const historySize = 50_000;
const warmup = 2;
const deadline = performance.now() + 120_000;
const ms = (value: number) => Number(value.toFixed(4));

function memory() {
  assert(globalThis.gc, "Run this benchmark with --expose-gc");
  globalThis.gc();
  const { heapUsed, rss } = process.memoryUsage();
  return { heapMiB: round2(heapUsed / 2 ** 20), rssMiB: round2(rss / 2 ** 20) };
}

// Validate every result outside the timed interval. An empty failed read must never look fast.
async function measure(operation: () => number | Promise<number>, returned: number, samples = 21) {
  const times: number[] = [];
  for (let i = -warmup; i < samples; i++) {
    assert(performance.now() < deadline, "Scale measurement exceeded its two-minute budget");
    const start = performance.now();
    const result = operation();
    const count = typeof result === "number" ? result : await result;
    const elapsed = performance.now() - start;
    assert.equal(count, returned);
    if (i >= 0) times.push(elapsed);
  }
  times.sort((a, b) => a - b);
  return {
    samples,
    returned,
    medianMs: ms(percentile(times, 0.5)),
    p95Ms: ms(percentile(times, 0.95)),
  };
}

async function nativeInventory(size: number) {
  const inputs = buildSyntheticThreadShells(size, 0).map((shell, i) => {
    const identity = {
      environmentId,
      threadId: ThreadId.make(shell.threadId),
      projectId: ProjectId.make("proj_" + padId((i % spaces) + 1)),
      createdAt: shell.createdAt,
    };
    const request = shell.pendingRequests[0];
    const pendingRuntimeRequest = request
      ? {
          id: request.requestId,
          runId: request.runId,
          kind: "user_input",
          status: "pending",
          title: request.title,
          detail: request.detail,
        }
      : null;
    const raw = {
      id: shell.threadId,
      title: shell.title,
      status: shell.nativeStatus,
      latestRunId: shell.latestRunId,
      activeRunId: shell.activeRunId,
      branch: shell.branch,
      updatedAt: shell.updatedAt,
      settledAt: shell.settled ? shell.updatedAt : null,
      pendingRuntimeRequest,
    };
    return {
      identity,
      raw,
      readPending: async () => ({ runtimeRequests: [pendingRuntimeRequest] }),
    };
  });
  const normalize = async () => {
    const shells: GatewayThreadShell[] = [];
    for (const { identity, raw, readPending } of inputs) {
      shells.push(await nativeThreadShell(identity, raw, readPending));
    }
    return shells;
  };
  const normalizeShells = await measure(async () => (await normalize()).length, size);
  const shells = await normalize();
  assert.equal(shells.filter((s) => s.status === "waiting").length, size / 10);
  return { shells, normalizeShells };
}

// Extend the same realistic Actions, including options, steps and evidence, without
// creating tens of thousands of unrelated Spaces, workers, boards or verifiers.
function addHistory(database: OrchestrationDatabase) {
  const db = database.db;
  const template = db.prepare(`INSERT INTO action (
    id, space_id, check_id, environment_id, thread_id, source, source_ref, dedupe_key,
    kind, rank, ask, summary, options_json, steps_json, evidence_json,
    status, resolved_by, resolution_json, created_at, resolved_at, created_revision
  ) SELECT ?, space_id, check_id, environment_id, thread_id, source, ?, ?,
    kind, rank, ask, summary, options_json, steps_json, evidence_json,
    'resolved', 'user', '{"optionId":"approve"}', ?, ?, created_revision
    FROM action WHERE id = ?`);
  database.transaction(() => {
    const { changes } = db
      .prepare(`UPDATE action SET resolved_by='user',
      resolution_json='{"optionId":"approve"}' WHERE status='resolved'`)
      .run();
    const additional = historySize - Number(changes);
    for (let i = 0; i < additional; i++) {
      const id = "history_" + i;
      const at = (i - additional) * 60;
      template.run(id, id, id, detIso(at), detIso(at + 10), "act_" + padId((i % spaces) + 1));
    }
    db.exec(`INSERT INTO activity (id, at, actor, verb, subject_type, subject_id, detail_json)
      SELECT 'resolved_' || id, resolved_at, 'user:bench', 'action.resolved', 'action', id,
      '{"status":"resolved"}' FROM action WHERE status='resolved'`);
  });
}

async function benchmarkHistory(store: OrchestrationStore) {
  const { actions, database } = store;
  const spaceId = SpaceId.make("space_0002");
  const threadId = ThreadId.make("thr_0002");
  const filtered = async () => ({
    open: await measure(() => actions.listActions({ status: "open" }).length, 3),
    openInSpace: await measure(() => actions.listActions({ spaceId, status: "open" }).length, 1),
    pendingNative: await measure(
      () => actions.pendingNativeRequests(environmentId, threadId).length,
      1,
    ),
    wake: await measure(() => actions.wakeActions(null).length, 4),
  });
  const before = await filtered();
  addHistory(database);
  const after = await filtered();
  const recent = (space: typeof spaceId | null) => actions.contextPage(space, "recent", 15);
  assert.equal(recent(null).total, historySize);
  const recentInSpace = await measure(() => recent(spaceId).actions.length, 15);
  const recentAcrossSpaces = await measure(() => recent(null).actions.length, 15);
  const retained = memory();
  const snapshot = await measure(() => store.getSnapshot().actions.length, historySize + 4, 7);
  const full = store.getSnapshot();
  const withSnapshot = memory();
  assert.equal(full.recentActivity.length, 100);
  return {
    resolvedActions: historySize,
    activityRows: Number(database.db.prepare("SELECT count(*) AS n FROM activity").get()?.n),
    before,
    after,
    recentInSpace,
    recentAcrossSpaces,
    snapshot,
    snapshotJsonBytes: Buffer.byteLength(JSON.stringify(full)),
    retained,
    withSnapshot,
  };
}

async function run() {
  const { nodeExecPath: _path, ...hardware } = collectHardwareMetadata();
  const baseline = memory();
  const database = new OrchestrationDatabase(":memory:", environmentId);
  let current: readonly GatewayThreadShell[] = [];
  const fake = createSyntheticGateway([]);
  const unexpected = async (): Promise<never> => assert.fail("Unexpected benchmark request");
  const gateway: T3Gateway = {
    ...fake,
    pollShellDelta: async (id) => ({ environmentId: id, cursor: 1, threads: current }),
    readWorkerRuns: async (id, query) =>
      (await fake.readWorkerRuns(id, query)).map((run) => ({ ...run, runId: query.through })),
    readThreadDigest: unexpected,
    sendMasterOrchestratorWake: unexpected,
    executeEffect: unexpected,
  };
  const store = new OrchestrationStore(database, new ChangeFeed());
  const mirror = new FleetMirror(store, gateway);
  const poll = async () => (await mirror.pollEnvironment(environmentId)).length;
  try {
    seedSyntheticDatabase(database.db, spaces);
    const inventory = [];
    for (const size of [100, 1_000, 10_000]) {
      const { shells, normalizeShells } = await nativeInventory(size);
      current = shells;
      const started = performance.now();
      const events = await poll();
      const discoveryMs = ms(performance.now() - started);
      const unchanged = await measure(poll, 0);
      const list = await measure(() => mirror.listThreadShells(environmentId).length, size);
      current = [];
      const idle = await measure(poll, 0);
      assert.equal(mirror.listThreadShells(environmentId).length, size);
      assert.equal(store.fleet.getEnvironment(environmentId)?.status, "connected");
      inventory.push({
        size,
        normalizeShells,
        discoveryMs,
        events,
        unchanged,
        list,
        idle,
        retained: memory(),
      });
    }
    const history = await benchmarkHistory(store);
    const idleWithHistory = await measure(poll, 0);
    assert.equal(store.fleet.getEnvironment(environmentId)?.status, "connected");
    return {
      generatedAt: new Date().toISOString(),
      hardware,
      sqlite: process.versions.sqlite,
      spaces,
      warmupPerMetric: warmup,
      percentileMethod: "linear interpolation",
      notes:
        "Discovery times the first poll once at each larger inventory size. Idle polls supply an empty delta. Unchanged polls replay the entire inventory. Memory is process-wide after GC. Snapshot timing excludes JSON serialization.",
      baseline,
      inventory,
      history,
      idleWithHistory,
    };
  } finally {
    mirror.stop();
    database.close();
  }
}

const report = await run();
writeReport(output, report);
console.log("Wrote " + output);
