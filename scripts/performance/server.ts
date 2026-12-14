import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { performance } from "node:perf_hooks";
import * as Process from "node:process";
import { pathToFileURL } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import {
  MASTER_ENV_ID,
  buildOversizedEvidenceBlocks,
  buildRedactionCorpus,
  buildSyntheticDiff,
  buildSyntheticProjection,
  buildSyntheticThreadShells,
  createSyntheticGateway,
  createSyntheticHost,
  createSyntheticSandbox,
  detIso,
  padId,
  prepareSyntheticEchoHome,
  seedSyntheticDatabase,
} from "./server-fixtures.ts";

const REPO_ROOT = Path.resolve(import.meta.dirname, "..", "..");
const SERVER_SRC = Path.join(REPO_ROOT, ".build", "t3code", "packages", "echo-server", "src");

interface TimingStats {
  readonly samples: number;
  readonly medianMs: number;
  readonly p95Ms: number;
  readonly minMs: number;
  readonly maxMs: number;
  readonly meanMs: number;
  readonly extra?: Record<string, number | string | boolean>;
}

interface QueryPlanEntry {
  readonly name: string;
  readonly usesFullScan: boolean;
  readonly usesTempBTree: boolean;
  readonly details: ReadonlyArray<string>;
}

interface CliOptions {
  readonly outPath: string | null;
  readonly label: string;
  readonly scales: ReadonlyArray<number>;
  readonly samples: number;
  readonly heavySamples: number;
  readonly warmup: number;
}

function parseArgs(argv: ReadonlyArray<string>): CliOptions {
  let outPath: string | null = null;
  let label = "pinned";
  let scales = [10, 100, 500];
  let samples = 15;
  let heavySamples = 7;
  let warmup = 2;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--out" && argv[i + 1]) {
      outPath = Path.resolve(REPO_ROOT, argv[++i]!);
    } else if (arg === "--label" && argv[i + 1]) {
      label = argv[++i]!;
    } else if (arg === "--scales" && argv[i + 1]) {
      scales = argv[++i]!.split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0);
    } else if (arg === "--samples" && argv[i + 1]) {
      samples = Math.max(3, Number(argv[++i]!));
    } else if (arg === "--heavy-samples" && argv[i + 1]) {
      heavySamples = Math.max(3, Number(argv[++i]!));
    } else if (arg === "--warmup" && argv[i + 1]) {
      warmup = Math.max(0, Number(argv[++i]!));
    } else {
      throw new Error("Unknown or incomplete option " + arg);
    }
  }

  return { outPath, label, scales, samples, heavySamples, warmup };
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function summarize(
  rawSamples: ReadonlyArray<number>,
  extra?: Record<string, number | string | boolean>,
): TimingStats {
  const sorted = [...rawSamples].sort((a, b) => a - b);
  const n = sorted.length;
  const mid = Math.floor(n / 2);
  const median = n % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  const p95Idx = Math.min(n - 1, Math.max(0, Math.ceil(n * 0.95) - 1));
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    samples: n,
    medianMs: round3(median),
    p95Ms: round3(sorted[p95Idx]!),
    minMs: round3(sorted[0]!),
    maxMs: round3(sorted[n - 1]!),
    meanMs: round3(sum / n),
    ...(extra ? { extra } : {}),
  };
}

function measureSync(
  fn: () => void,
  samples: number,
  warmup: number,
  extra?: Record<string, number | string | boolean>,
): TimingStats {
  for (let i = 0; i < warmup; i++) fn();
  const times: number[] = [];
  for (let i = 0; i < samples; i++) {
    const start = performance.now();
    fn();
    times.push(performance.now() - start);
  }
  return summarize(times, extra);
}

async function measureAsyncWithSetup<T>(
  setup: () => Promise<T> | T,
  fn: (ctx: T) => Promise<void>,
  teardown: (ctx: T) => Promise<void> | void,
  samples: number,
  warmup: number,
  extra?: Record<string, number | string | boolean>,
): Promise<TimingStats> {
  for (let i = 0; i < warmup; i++) {
    const ctx = await setup();
    try {
      await fn(ctx);
    } finally {
      await teardown(ctx);
    }
  }
  const times: number[] = [];
  for (let i = 0; i < samples; i++) {
    const ctx = await setup();
    try {
      const start = performance.now();
      await fn(ctx);
      times.push(performance.now() - start);
    } finally {
      await teardown(ctx);
    }
  }
  return summarize(times, extra);
}

function removeDbFiles(dbPath: string): void {
  Fs.rmSync(dbPath, { force: true });
  Fs.rmSync(`${dbPath}-wal`, { force: true });
  Fs.rmSync(`${dbPath}-shm`, { force: true });
  Fs.rmSync(`${dbPath}.writer`, { force: true });
}

async function measureAsync(
  fn: () => Promise<void>,
  samples: number,
  warmup: number,
  extra?: Record<string, number | string | boolean>,
): Promise<TimingStats> {
  for (let i = 0; i < warmup; i++) await fn();
  const times: number[] = [];
  for (let i = 0; i < samples; i++) {
    const start = performance.now();
    await fn();
    times.push(performance.now() - start);
  }
  return summarize(times, extra);
}

function collectHardware() {
  const cpus = Os.cpus();
  return {
    cpuModel: cpus[0]?.model ?? "unknown",
    cpuCores: cpus.length,
    totalMemoryGb: Math.round((Os.totalmem() / 1024 ** 3) * 100) / 100,
    platform: Process.platform,
    release: Os.release(),
    arch: Process.arch,
    nodeVersion: Process.version,
    v8Version: Process.versions.v8,
  };
}

function inspectQueryPlans(db: DatabaseSync): ReadonlyArray<QueryPlanEntry> {
  const queries: ReadonlyArray<{
    readonly name: string;
    readonly sql: string;
    readonly params: ReadonlyArray<unknown>;
  }> = [
    {
      name: "snapshot.space_order",
      sql: "SELECT * FROM space ORDER BY position, created_at",
      params: [],
    },
    {
      name: "snapshot.action_order",
      sql: "SELECT * FROM action ORDER BY rank ASC, created_at ASC",
      params: [],
    },
    {
      name: "snapshot.effect_recent",
      sql: "SELECT * FROM effect_row WHERE rowid IN (SELECT rowid FROM effect_row ORDER BY created_at DESC, rowid LIMIT 200) ORDER BY created_at DESC, rowid",
      params: [],
    },
    {
      name: "snapshot.wake_recent",
      sql: "SELECT * FROM wake WHERE rowid IN (SELECT rowid FROM wake ORDER BY created_at DESC, rowid LIMIT 100) ORDER BY created_at DESC, rowid",
      params: [],
    },
    {
      name: "snapshot.activity_recent",
      sql: "SELECT * FROM activity ORDER BY at DESC, rowid DESC LIMIT 100",
      params: [],
    },
    {
      name: "snapshot.board_widget_order",
      sql: "SELECT * FROM board_widget ORDER BY position, id",
      params: [],
    },
    {
      name: "store.listActions_status",
      sql: "SELECT * FROM action WHERE 1=1 AND status = ? ORDER BY rank ASC, created_at ASC",
      params: ["open"],
    },
    {
      name: "store.listActions_space_status",
      sql: "SELECT * FROM action WHERE 1=1 AND space_id = ? AND status = ? ORDER BY rank ASC, created_at ASC",
      params: ["space_0001", "open"],
    },
    {
      name: "store.listUnprocessedFleetEvents",
      sql: "SELECT id, environment_id, thread_id, run_id, type, dedupe_key, observed_at, processed_at, payload_json FROM fleet_event WHERE environment_id=? AND thread_id=? AND processed_at IS NULL ORDER BY rowid",
      params: [MASTER_ENV_ID, "thr_0020"],
    },
    {
      name: "store.lastWorkerResultDigest",
      sql: "SELECT json_extract(payload_json, '$.resultDigest') AS digest FROM fleet_event WHERE type = 'run_settled' AND environment_id = ? AND thread_id = ? AND json_extract(payload_json, '$.status') = 'completed' AND json_extract(payload_json,'$.resultDigest') IS NOT NULL ORDER BY rowid DESC LIMIT 1",
      params: [MASTER_ENV_ID, "thr_0001"],
    },
    {
      name: "store.threadSettlements",
      sql: "SELECT id FROM fleet_event WHERE environment_id=? AND thread_id=? AND type='run_settled' AND rowid IN (SELECT MAX(rowid) FROM fleet_event f WHERE f.type='run_settled' AND f.environment_id=? AND f.thread_id=? GROUP BY run_id) ORDER BY rowid",
      params: [MASTER_ENV_ID, "thr_0001", MASTER_ENV_ID, "thr_0001"],
    },
    {
      name: "store.countWakesSince",
      sql: "SELECT COUNT(*) AS cnt FROM wake WHERE space_id IS ? AND created_at >= ? AND status != 'skipped'",
      params: ["space_0001", detIso(0)],
    },
    {
      name: "store.unfinishedWakes",
      sql: "SELECT * FROM wake WHERE status IN ('queued','delivered') ORDER BY rowid DESC",
      params: [],
    },
    {
      name: "store.listWorkerThreadIds",
      sql: "SELECT thread_id AS id FROM managed_thread WHERE environment_id = ? AND managed = 1 UNION SELECT l.thread_id AS id FROM thread_link l JOIN thread_assignment t ON t.environment_id = l.environment_id AND t.thread_id = l.thread_id JOIN goal_check c ON c.id = l.check_id JOIN goal g ON g.id = c.goal_id AND g.space_id = t.space_id WHERE l.environment_id = ? AND l.status = 'linked' AND l.role = 'works_for' AND c.status = 'active' AND g.status = 'active'",
      params: [MASTER_ENV_ID, MASTER_ENV_ID],
    },
    {
      name: "store.listOwnedWorkLinks",
      sql: "SELECT l.* FROM thread_assignment t JOIN thread_link l ON l.environment_id = t.environment_id AND l.thread_id = t.thread_id JOIN goal_check c ON c.id = l.check_id JOIN goal g ON g.id = c.goal_id AND g.space_id = t.space_id WHERE t.environment_id = ? AND t.thread_id = ? AND l.status = 'linked' AND l.role = 'works_for' AND (? = 0 OR (c.status = 'active' AND g.status = 'active'))",
      params: [MASTER_ENV_ID, "thr_0001", 1],
    },
    {
      name: "store.nativeReferences_threads",
      sql: "SELECT thread_id AS id FROM managed_thread WHERE environment_id = ? UNION SELECT thread_id FROM thread_assignment WHERE environment_id = ? UNION SELECT thread_id FROM thread_link WHERE environment_id = ? UNION SELECT thread_id FROM action WHERE environment_id = ? AND status IN ('open', 'snoozed') UNION SELECT side_chat_thread_id FROM action WHERE environment_id = ? UNION SELECT json_extract(effect_json, '$.threadId') FROM action WHERE status IN ('open', 'snoozed') AND json_extract(effect_json, '$.environmentId') = ?",
      params: [
        MASTER_ENV_ID,
        MASTER_ENV_ID,
        MASTER_ENV_ID,
        MASTER_ENV_ID,
        MASTER_ENV_ID,
        MASTER_ENV_ID,
      ],
    },
    {
      name: "store.nativeReferences_projects",
      sql: "SELECT project_id AS id FROM space_project WHERE environment_id = ? UNION SELECT json_extract(verifier_config_json, '$.projectId') FROM goal_check WHERE json_extract(verifier_config_json, '$.environmentId') = ? UNION SELECT json_extract(effect_json, '$.projectId') FROM action WHERE status IN ('open', 'snoozed') AND json_extract(effect_json, '$.environmentId') = ?",
      params: [MASTER_ENV_ID, MASTER_ENV_ID, MASTER_ENV_ID],
    },
    {
      name: "store.findPendingProposal",
      sql: "SELECT * FROM action WHERE space_id = ? AND source = 'engine' AND source_ref = ? AND status IN ('open', 'snoozed', 'dismissed') ORDER BY rowid DESC LIMIT 1",
      params: ["space_0001", "proposal_0001"],
    },
    {
      name: "store.pendingWorkerQuestion",
      sql: "SELECT * FROM action WHERE dedupe_key GLOB ? AND status IN ('open','snoozed') ORDER BY rowid DESC LIMIT 1",
      params: ["t3_request:*"],
    },
    {
      name: "store.assignThread_executingEffect",
      sql: "SELECT 1 FROM effect_row WHERE status = 'executing' AND json_extract(payload_json, '$.environmentId') = ? AND json_extract(payload_json, '$.threadId') = ?",
      params: [MASTER_ENV_ID, "thr_0001"],
    },
    {
      name: "store.pruneCachedMutations_excess",
      sql: "SELECT rowid FROM client_mutation ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?",
      params: [1000],
    },
    {
      name: "store.internalThreadIds",
      sql: "SELECT orchestrator_thread_id AS id FROM space WHERE orchestrator_thread_id IS NOT NULL UNION ALL SELECT builder_thread_id FROM widget WHERE builder_thread_id IS NOT NULL UNION ALL SELECT side_chat_thread_id FROM action WHERE side_chat_thread_id IS NOT NULL",
      params: [],
    },
    {
      name: "workerCapture.latest",
      sql: "SELECT c.run_id AS runId, c.ordinal, json_extract(e.payload_json,'$.resultDigest') AS resultDigest FROM worker_capture c JOIN thread_assignment a USING(environment_id,thread_id) LEFT JOIN fleet_event e ON e.id=c.event_id WHERE c.environment_id=? AND c.thread_id=? AND c.assignment_revision=a.revision AND c.ordinal IS NOT NULL ORDER BY c.ordinal DESC LIMIT 1",
      params: [MASTER_ENV_ID, "thr_0001"],
    },
    {
      name: "workerCapture.pending",
      sql: "SELECT * FROM worker_capture WHERE environment_id=? AND thread_id=? AND assignment_revision=? AND capture_state IN ('missing','unavailable') AND retry_at<=? AND run_id<>? ORDER BY retry_at,attempts,observed_at LIMIT 4",
      params: [MASTER_ENV_ID, "thr_0001", 1, 9999999999999, "run_0001_01"],
    },
    {
      name: "workerJobs.pump_due",
      sql: "WITH due AS (SELECT *, row_number() OVER (PARTITION BY kind, space_id ORDER BY due_at, rowid) AS position FROM worker_job WHERE state IN ('pending','running') AND due_at<=?) SELECT * FROM due WHERE position=1 ORDER BY due_at, source_id LIMIT 128",
      params: [detIso(999_999)],
    },
    {
      name: "workerInbox.pendingCount",
      sql: "SELECT count(*) AS n FROM worker_result r JOIN space s ON s.id=r.space_id AND s.status='active' JOIN thread_assignment t ON t.environment_id=r.environment_id AND t.thread_id=r.thread_id AND t.space_id=r.space_id AND t.revision=r.assignment_revision WHERE r.handled_at IS NULL AND (? IS NULL OR r.space_id=?)",
      params: [null, null],
    },
    {
      name: "workerInbox.rows",
      sql: "SELECT r.* FROM worker_result r JOIN space s ON s.id=r.space_id AND s.status='active' JOIN thread_assignment t ON t.environment_id=r.environment_id AND t.thread_id=r.thread_id AND t.space_id=r.space_id AND t.revision=r.assignment_revision WHERE (? IS NULL OR r.space_id=?) AND (? IS NULL OR r.id=?) ORDER BY r.handled_at IS NULL DESC, r.received_at DESC, r.rowid DESC",
      params: ["space_0001", "space_0001", null, null],
    },
    {
      name: "checkVerifier.listActiveVerifiableChecks",
      sql: "SELECT gc.* FROM goal_check gc JOIN goal g ON g.id = gc.goal_id JOIN space s ON s.id = g.space_id WHERE s.status = 'active' AND gc.status = 'active' AND gc.verifier_kind != 'none' AND g.status != 'paused'",
      params: [],
    },
  ];

  return queries.map(({ name, sql, params }) => {
    const rows = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(params as [])) as Array<{
      detail: string;
    }>;
    const details = rows.map((r) => String(r.detail));
    const usesFullScan = details.some(
      (d) => /\bSCAN\b/u.test(d) && !/\bUSING (?:COVERING )?INDEX\b/u.test(d),
    );
    const usesTempBTree = details.some((d) => /USE TEMP B-TREE/u.test(d));
    return { name, usesFullScan, usesTempBTree, details };
  });
}

async function main(): Promise<void> {
  const nodeMajor = Number(Process.versions.node.split(".")[0]);
  if (!Number.isFinite(nodeMajor) || nodeMajor < 26) {
    throw new Error(
      `Node 26+ is required for server performance benchmark (current: ${Process.version}).`,
    );
  }

  const options = parseArgs(Process.argv.slice(2));
  if (!Fs.existsSync(Path.join(SERVER_SRC, "index.ts"))) {
    throw new Error(`Run overlay:apply first. Missing server source at ${SERVER_SRC}`);
  }

  const serverMod = await import(pathToFileURL(Path.join(SERVER_SRC, "index.ts")).href);
  const gatewayLiveMod = await import(
    pathToFileURL(Path.join(SERVER_SRC, "fleet", "T3GatewayLive.ts")).href
  );
  const redactionMod = await import(pathToFileURL(Path.join(SERVER_SRC, "redaction.ts")).href);
  const workerJobsMod = await import(
    pathToFileURL(Path.join(SERVER_SRC, "engine", "WorkerJobs.ts")).href
  );

  const {
    ChangeFeed,
    CheckVerifier,
    FleetMirror,
    OrchestrationDatabase,
    OrchestrationEngine,
    OrchestrationStore,
    captureWorkerRuns,
    enforceEvidenceByteCap,
    nativeThreadDigest,
    nativeThreadShell,
    workerRunSelection,
  } = serverMod;
  const { parseUnifiedDiffStats } = gatewayLiveMod;
  const { redactCredentials } = redactionMod;
  const { WorkerJobs } = workerJobsMod;

  const tmpRoot = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-server-perf-"));

  try {
    const hardware = collectHardware();

    // 1. Cold schema migration startup (independent of scale)
    let coldIndex = 0;
    const coldMigrate = await measureAsyncWithSetup(
      () => Path.join(tmpRoot, `cold-${coldIndex++}.sqlite`),
      async (dbPath) => {
        const database = new OrchestrationDatabase(dbPath, MASTER_ENV_ID);
        const feed = new ChangeFeed();
        new OrchestrationStore(database, feed);
        database.close();
      },
      (dbPath) => removeDbFiles(dbPath),
      options.heavySamples,
      1,
    );

    // 2. Micro-benchmarks for pure ingestion/processing hot paths
    const projection = buildSyntheticProjection("thr_proj_1", 20, 25);
    const nativeShellRaw = {
      id: "thr_proj_1",
      projectId: "proj_0001",
      title: "Synthetic Multi-Turn Worker",
      status: "waiting",
      latestRunId: "thr_proj_1_run_20",
      pendingRuntimeRequest: { id: "req_proj_1", kind: "user_input", status: "pending" },
      pendingBackgroundTasks: [],
      branch: "feat/perf",
      updatedAt: detIso(20_000),
    };
    const nativeIdentity = {
      environmentId: MASTER_ENV_ID,
      threadId: "thr_proj_1",
      projectId: "proj_0001",
      createdAt: detIso(100),
    };

    const nativeShellTiming = await measureAsync(
      async () => {
        for (let i = 0; i < 20; i++) {
          await nativeThreadShell(nativeIdentity, nativeShellRaw, async () => projection);
        }
      },
      options.samples,
      options.warmup,
      { callsPerSample: 20, turnItems: projection.turnItems.length },
    );

    const runQuery = {
      threadId: "thr_proj_1",
      through: "thr_proj_1_run_20",
      after: null,
      fromStart: true,
    };
    const captureRunsTiming = measureSync(
      () => {
        const selected = workerRunSelection(runQuery, projection);
        captureWorkerRuns(runQuery, selected.runs, projection);
      },
      options.samples,
      options.warmup,
      { runs: 20, turnItems: projection.turnItems.length },
    );

    const threadDigestTiming = measureSync(
      () => {
        for (let i = 0; i < 20; i++) {
          nativeThreadDigest(MASTER_ENV_ID, "thr_proj_1", projection, 16_000);
        }
      },
      options.samples,
      options.warmup,
      { callsPerSample: 20, turnItems: projection.turnItems.length },
    );

    const diffText = buildSyntheticDiff(25, 100);
    const diffStatsTiming = measureSync(
      () => {
        parseUnifiedDiffStats(diffText);
      },
      options.samples,
      options.warmup,
      { diffBytes: Buffer.byteLength(diffText, "utf8"), files: 25 },
    );

    const redactionCorpus = buildRedactionCorpus();
    const redactionBytes = redactionCorpus.reduce(
      (sum, s) => sum + Buffer.byteLength(s, "utf8"),
      0,
    );
    const redactionTiming = measureSync(
      () => {
        for (let r = 0; r < 5; r++) {
          for (const sample of redactionCorpus) {
            redactCredentials(sample);
          }
        }
      },
      options.samples,
      options.warmup,
      { stringsPerSample: redactionCorpus.length * 5, corpusBytes: redactionBytes * 5 },
    );

    const oversizedBlocks = buildOversizedEvidenceBlocks();
    const evidenceCapTiming = measureSync(
      () => {
        enforceEvidenceByteCap(oversizedBlocks);
      },
      options.samples,
      options.warmup,
      { inputBytes: Buffer.byteLength(JSON.stringify(oversizedBlocks), "utf8") },
    );

    // 3. ChangeFeed standalone benchmarks
    const changeFeedPublishBurst = measureSync(
      () => {
        const feed = new ChangeFeed();
        let delivered = 0;
        for (let s = 0; s < 10; s++) {
          feed.subscribe(
            undefined,
            () => ({ revision: 0 }) as never,
            () => {
              delivered += 1;
            },
          );
        }
        for (let r = 1; r <= 750; r++) {
          feed.publish(r, [{ kind: "space_deleted", id: `space_${r}` }]);
        }
        if (delivered === 0) throw new Error("unreachable");
      },
      options.samples,
      options.warmup,
      { publishes: 750, subscribers: 10 },
    );

    const populatedFeed = new ChangeFeed();
    for (let r = 1; r <= 750; r++) {
      populatedFeed.publish(r, [{ kind: "space_deleted", id: `space_${r}` }]);
    }
    const changeFeedDeltasSinceHit = measureSync(
      () => {
        for (let i = 0; i < 1000; i++) {
          populatedFeed.getDeltasSince(260 + (i % 480));
        }
      },
      options.samples,
      options.warmup,
      { lookupsPerSample: 1000 },
    );

    const changeFeedSubscribeCatchupHit = measureSync(
      () => {
        for (let i = 0; i < 50; i++) {
          const unsub = populatedFeed.subscribe(
            700,
            () => {
              throw new Error("Should not fall back to snapshot");
            },
            () => {},
          );
          unsub();
        }
      },
      options.samples,
      options.warmup,
      { subscriptionsPerSample: 50, replayedDeltasEach: 50 },
    );

    // 4. Scale-dependent benchmarks (10 / 100 / 500 spaces and threads)
    const byScale: Record<string, Record<string, unknown>> = {};
    let queryPlansAtMaxScale: ReadonlyArray<QueryPlanEntry> = [];

    for (const scale of options.scales) {
      Process.stderr.write(`[bench] Running scale=${scale}...\n`);
      const scaleDir = Path.join(tmpRoot, `scale-${scale}`);
      Fs.mkdirSync(scaleDir, { recursive: true });
      const templateDbPath = Path.join(scaleDir, "template.sqlite");
      const seedDb = new OrchestrationDatabase(templateDbPath, MASTER_ENV_ID);
      new OrchestrationStore(seedDb, new ChangeFeed());
      const seedSummary = seedSyntheticDatabase(seedDb.db, scale);
      seedDb.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
      if (scale === Math.max(...options.scales)) {
        queryPlansAtMaxScale = inspectQueryPlans(seedDb.db);
      }
      seedDb.close();

      const cloneDb = (tag: string): string => {
        const dest = Path.join(scaleDir, `${tag}.sqlite`);
        Fs.copyFileSync(templateDbPath, dest);
        return dest;
      };

      const scaleSamples = scale >= 500 ? options.heavySamples : options.samples;
      const scaleWarmup = scale >= 500 ? 1 : options.warmup;
      const startupSamples =
        scale >= 500 ? Math.min(5, options.heavySamples) : options.heavySamples;

      // 4A. Startup: warm reopen + engine.start()
      const startupHome = prepareSyntheticEchoHome(scaleDir, "home-startup");
      const startupDbPath = cloneDb("startup");
      const startupWarmStart = await measureAsync(
        async () => {
          const host = createSyntheticHost(startupHome);
          const gateway = createSyntheticGateway([]);
          const engine = new OrchestrationEngine({
            host,
            gateway,
            sandbox: createSyntheticSandbox(),
            dbPath: startupDbPath,
            disableBackgroundTimers: true,
          });
          await engine.start();
          engine.stop();
        },
        startupSamples,
        1,
      );

      // Shared read-only DB instance for snapshot / read benchmarks
      const readDbPath = cloneDb("read");
      const readDb = new OrchestrationDatabase(readDbPath, MASTER_ENV_ID);
      const readFeed = new ChangeFeed();
      const readStore = new OrchestrationStore(readDb, readFeed);

      // 4B. Snapshots
      let snapshotBytes = 0;
      const getSnapshotTiming = measureSync(
        () => {
          readStore.getSnapshot();
        },
        scaleSamples,
        scaleWarmup,
      );

      const snapshotSerializeTiming = measureSync(
        () => {
          const json = JSON.stringify(readStore.getSnapshot());
          snapshotBytes = Buffer.byteLength(json, "utf8");
        },
        scaleSamples,
        scaleWarmup,
      );
      const snapshotSerializeWithBytes: TimingStats = {
        ...snapshotSerializeTiming,
        extra: { jsonBytes: snapshotBytes },
      };

      // 4C. ChangeFeed subscribe snapshot fallback at scale
      const subscribeFallbackTiming = measureSync(
        () => {
          const feed = new ChangeFeed();
          const unsub = feed.subscribe(
            0,
            () => readStore.getSnapshot(),
            () => {},
          );
          unsub();
        },
        scaleSamples,
        scaleWarmup,
      );

      // 4D. FleetMirror: cold discovery poll, steady poll, and listThreadShells
      const coldShells = buildSyntheticThreadShells(scale, 0, { withReplies: false });
      let coldPollCounter = 0;
      const fleetColdPollTiming = await measureAsyncWithSetup(
        () => {
          const dbPath = cloneDb(`fleet-cold-${coldPollCounter++}`);
          const db = new OrchestrationDatabase(dbPath, MASTER_ENV_ID);
          const store = new OrchestrationStore(db, new ChangeFeed());
          const gateway = createSyntheticGateway(coldShells);
          const mirror = new FleetMirror(store, gateway);
          return { dbPath, db, mirror };
        },
        async ({ mirror }) => {
          await mirror.pollEnvironment(MASTER_ENV_ID);
        },
        ({ dbPath, db, mirror }) => {
          mirror.stop();
          db.close();
          removeDbFiles(dbPath);
        },
        options.heavySamples,
        1,
        { threads: scale },
      );

      // Steady poll setup: warm up cold poll once, then mutate 10% of threads per sample
      const steadyDbPath = cloneDb("fleet-steady");
      const steadyDb = new OrchestrationDatabase(steadyDbPath, MASTER_ENV_ID);
      const steadyStore = new OrchestrationStore(steadyDb, new ChangeFeed());
      const steadyGateway = createSyntheticGateway(coldShells);
      const steadyMirror = new FleetMirror(steadyStore, steadyGateway);
      await steadyMirror.pollEnvironment(MASTER_ENV_ID);
      let steadyGen = 1;
      const fleetSteadyPollTiming = await measureAsync(
        async () => {
          const nextShells = buildSyntheticThreadShells(scale, steadyGen++, {
            mutatedFraction: 0.1,
            withReplies: false,
          });
          steadyGateway.setShells(nextShells);
          await steadyMirror.pollEnvironment(MASTER_ENV_ID);
        },
        scaleSamples,
        scaleWarmup,
        { threads: scale, mutatedFraction: 0.1 },
      );

      // Populate replies on mirrored shells for listThreadShells benchmark
      const replyShells = buildSyntheticThreadShells(scale, 999, { withReplies: true });
      const listShellDbPath = cloneDb("fleet-list");
      const listShellDb = new OrchestrationDatabase(listShellDbPath, MASTER_ENV_ID);
      const listShellStore = new OrchestrationStore(listShellDb, new ChangeFeed());
      const listShellGateway = createSyntheticGateway(replyShells);
      const listShellMirror = new FleetMirror(listShellStore, listShellGateway);
      await listShellMirror.pollEnvironment(MASTER_ENV_ID);
      let listedCount = 0;
      const fleetListShellsTiming = measureSync(
        () => {
          listedCount = listShellMirror.listThreadShells().length;
        },
        scaleSamples,
        scaleWarmup,
        { threads: scale },
      );
      const fleetListShellsWithCount: TimingStats = {
        ...fleetListShellsTiming,
        extra: { threads: scale, returned: listedCount },
      };
      listShellMirror.stop();
      listShellDb.close();
      steadyMirror.stop();
      steadyDb.close();

      // 4E. Engine end-to-end fleet burst (mirror -> ActionFactory -> WorkerInbox -> WorkerJobs -> WakeDispatcher)
      const burstDbPath = cloneDb("burst");
      const burstHome = prepareSyntheticEchoHome(scaleDir, "home-burst");
      const burstGateway = createSyntheticGateway(coldShells);
      const burstEngine = new OrchestrationEngine({
        host: createSyntheticHost(burstHome),
        gateway: burstGateway,
        sandbox: createSyntheticSandbox(),
        dbPath: burstDbPath,
        disableBackgroundTimers: true,
        wakeCoalesceMs: 60_000,
      });
      await burstEngine.start();
      await burstEngine.mirror.pollEnvironment(MASTER_ENV_ID);
      let burstGen = 1;
      const engineFleetBurstTiming = await measureAsync(
        async () => {
          const transitioned = buildSyntheticThreadShells(scale, burstGen++, {
            mutatedFraction: 0.1,
            withReplies: false,
          });
          burstGateway.setShells(transitioned);
          await burstEngine.mirror.pollEnvironment(MASTER_ENV_ID);
        },
        options.heavySamples,
        1,
        { threads: scale, mutatedFraction: 0.1 },
      );
      burstEngine.stop();

      // 4F. Queues: WakeDispatcher enqueue + hasEvent + flushScope
      const wakeDbPath = cloneDb("wake");
      const wakeHome = prepareSyntheticEchoHome(scaleDir, "home-wake");
      const wakeGateway = createSyntheticGateway([]);
      const wakeEngine = new OrchestrationEngine({
        host: createSyntheticHost(wakeHome),
        gateway: wakeGateway,
        sandbox: createSyntheticSandbox(),
        dbPath: wakeDbPath,
        disableBackgroundTimers: true,
        wakeCoalesceMs: 60_000,
      });
      await wakeEngine.start();
      const wakeBatchSpaces = Math.min(20, scale);
      let wakeRound = 0;
      const wakeFlushTiming = await measureAsync(
        async () => {
          const round = wakeRound++;
          for (let i = 1; i <= wakeBatchSpaces; i++) {
            const spaceId = `space_${padId(i)}`;
            wakeEngine.wakeDispatcher.enqueueWake({
              spaceId,
              reason: `Bench wake ${round}-${i}`,
            });
          }
          wakeEngine.wakeDispatcher.hasEvent("nonexistent_event_id");
          for (let i = 1; i <= wakeBatchSpaces; i++) {
            const spaceId = `space_${padId(i)}`;
            const wake = await wakeEngine.wakeDispatcher.flushScope(spaceId);
            if (wake) {
              wakeEngine.wakeDispatcher.markWakeSettled(spaceId, "settled", wake.runId);
            }
          }
        },
        options.heavySamples,
        1,
        { spacesFlushedPerSample: wakeBatchSpaces },
      );
      wakeEngine.stop();

      // 4G. Queues: WorkerJobs.pump() claiming & draining jobs
      let jobRunIdx = 0;
      let drainedJobs = 0;
      const workerJobsPumpTiming = await measureAsyncWithSetup(
        () => {
          const dbPath = cloneDb(`jobs-${jobRunIdx++}`);
          const db = new OrchestrationDatabase(dbPath, MASTER_ENV_ID);
          const store = new OrchestrationStore(db, new ChangeFeed());
          return { dbPath, db, store };
        },
        async ({ db, store }) => {
          const countActive = () =>
            Number(
              (
                db.db
                  .prepare(
                    `SELECT COUNT(*) AS n FROM worker_job WHERE state IN ('pending','running')`,
                  )
                  .get() as { n: number }
              ).n,
            );
          const initialPending = countActive();
          drainedJobs = initialPending;
          if (initialPending === 0) return;
          await new Promise<void>((resolve) => {
            let done = false;
            const checkDone = () => {
              if (!done && countActive() === 0) {
                done = true;
                clearTimeout(guard);
                jobs.stop();
                resolve();
              }
            };
            const guard = setTimeout(() => {
              if (!done) {
                done = true;
                jobs.stop();
                resolve();
              }
            }, 500);
            const jobs = new WorkerJobs(
              store,
              async () => {
                return () => {
                  queueMicrotask(checkDone);
                };
              },
              () => {
                queueMicrotask(checkDone);
              },
            );
            jobs.pump();
            queueMicrotask(checkDone);
          });
        },
        ({ dbPath, db }) => {
          db.close();
          removeDbFiles(dbPath);
        },
        options.heavySamples,
        1,
      );
      const workerJobsPumpWithCount: TimingStats = {
        ...workerJobsPumpTiming,
        extra: { pendingJobs: drainedJobs },
      };

      // 4H. Queues: CheckVerifier.verifyChecksForThread (single thread amidst N verifiable checks)
      const verifierDbPath = cloneDb("verifier");
      const verifierDb = new OrchestrationDatabase(verifierDbPath, MASTER_ENV_ID);
      const verifierStore = new OrchestrationStore(verifierDb, new ChangeFeed());
      const verifier = new CheckVerifier(verifierStore, createSyntheticGateway([]));
      const checkVerifierThreadTiming = await measureAsync(
        async () => {
          await verifier.verifyChecksForThread(MASTER_ENV_ID, "thr_0001");
        },
        scaleSamples,
        scaleWarmup,
        { totalVerifiableChecks: scale },
      );
      verifier.stop();
      verifierDb.close();

      // 4I. Queues: WidgetRunner.runScheduledRefreshes (15s periodic scheduler tick, idle)
      const widgetHome = prepareSyntheticEchoHome(scaleDir, "home-widget");
      const widgetDbPath = cloneDb("widget");
      const widgetEngine = new OrchestrationEngine({
        host: createSyntheticHost(widgetHome),
        gateway: createSyntheticGateway([]),
        sandbox: createSyntheticSandbox(),
        dbPath: widgetDbPath,
        disableBackgroundTimers: true,
      });
      await widgetEngine.start();
      const widgetSchedulerIdleTiming = await measureAsync(
        async () => {
          await widgetEngine.widgetRunner.runScheduledRefreshes();
        },
        scaleSamples,
        scaleWarmup,
      );
      widgetEngine.stop();

      readDb.close();

      byScale[String(scale)] = {
        rowCounts: seedSummary.rowCounts,
        startup: {
          warmOpenAndStart: startupWarmStart,
        },
        snapshots: {
          getSnapshot: getSnapshotTiming,
          serializeSnapshotJson: snapshotSerializeWithBytes,
        },
        changeFeed: {
          subscribeSnapshotFallback: subscribeFallbackTiming,
        },
        ingestion: {
          fleetColdPoll: fleetColdPollTiming,
          fleetSteadyPoll: fleetSteadyPollTiming,
          fleetListThreadShells: fleetListShellsWithCount,
        },
        processingAndQueues: {
          engineFleetBurst: engineFleetBurstTiming,
          wakeDispatcherFlush: wakeFlushTiming,
          workerJobsPump: workerJobsPumpWithCount,
          checkVerifierThread: checkVerifierThreadTiming,
          widgetSchedulerIdle: widgetSchedulerIdleTiming,
        },
      };
    }

    const report = {
      schemaVersion: 1,
      label: options.label,
      generatedAt: new Date().toISOString(),
      sourceMode: "assembled",
      pinnedRoot: Path.relative(REPO_ROOT, SERVER_SRC).replace(/\\/gu, "/"),
      hardware,
      config: {
        scales: options.scales,
        sampleSize: options.samples,
        heavySampleSize: options.heavySamples,
        warmup: options.warmup,
      },
      global: {
        startup: {
          coldMigrate,
        },
        changeFeed: {
          publishBurst750x10: changeFeedPublishBurst,
          getDeltasSinceHit1000: changeFeedDeltasSinceHit,
          subscribeCatchupHit50: changeFeedSubscribeCatchupHit,
        },
        ingestionMicro: {
          nativeThreadShell20: nativeShellTiming,
          captureWorkerRuns20: captureRunsTiming,
          nativeThreadDigest20: threadDigestTiming,
          parseUnifiedDiffStats: diffStatsTiming,
          redactCredentialsBatch: redactionTiming,
        },
        evidence: {
          enforceEvidenceByteCap: evidenceCapTiming,
        },
      },
      byScale,
      queryPlans: {
        scale: Math.max(...options.scales),
        totalQueries: queryPlansAtMaxScale.length,
        fullScanCount: queryPlansAtMaxScale.filter((q) => q.usesFullScan).length,
        tempBTreeCount: queryPlansAtMaxScale.filter((q) => q.usesTempBTree).length,
        entries: queryPlansAtMaxScale,
      },
    };

    if (options.outPath) {
      Fs.mkdirSync(Path.dirname(options.outPath), { recursive: true });
      Fs.writeFileSync(options.outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    }

    printSummary(report);
  } finally {
    Fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
}

function fmt(stat: TimingStats): string {
  return `med=${stat.medianMs.toFixed(3)}ms  p95=${stat.p95Ms.toFixed(3)}ms  (n=${stat.samples})`;
}

function printSummary(report: {
  label: string;
  sourceMode: string;
  hardware: ReturnType<typeof collectHardware>;
  global: Record<string, Record<string, TimingStats>>;
  byScale: Record<string, Record<string, unknown>>;
  queryPlans: {
    scale: number;
    totalQueries: number;
    fullScanCount: number;
    tempBTreeCount: number;
    entries: ReadonlyArray<QueryPlanEntry>;
  };
}): void {
  console.log(
    `\n=== Echo Server Performance Benchmark [${report.label}] (${report.sourceMode}) ===`,
  );
  console.log(
    `Hardware: ${report.hardware.cpuModel} (${report.hardware.cpuCores} cores, ${report.hardware.totalMemoryGb} GB RAM) | ${report.hardware.platform}/${report.hardware.arch} | Node ${report.hardware.nodeVersion}`,
  );
  console.log("\n[Global]");
  for (const [group, metrics] of Object.entries(report.global)) {
    for (const [name, stat] of Object.entries(metrics)) {
      console.log(`  ${group}.${name.padEnd(28)} ${fmt(stat)}`);
    }
  }
  for (const [scale, data] of Object.entries(report.byScale)) {
    console.log(`\n[Scale: ${scale} spaces / ${scale} threads]`);
    for (const section of [
      "startup",
      "snapshots",
      "changeFeed",
      "ingestion",
      "processingAndQueues",
    ]) {
      const group = data[section] as Record<string, TimingStats>;
      for (const [name, stat] of Object.entries(group)) {
        const extra =
          stat.extra && "jsonBytes" in stat.extra
            ? `  [${Math.round(Number(stat.extra.jsonBytes) / 1024)} KB]`
            : "";
        console.log(`  ${section}.${name.padEnd(26)} ${fmt(stat)}${extra}`);
      }
    }
  }
  console.log(
    `\n[Query Plans @ scale ${report.queryPlans.scale}] total=${report.queryPlans.totalQueries}, fullScans=${report.queryPlans.fullScanCount}, tempBTrees=${report.queryPlans.tempBTreeCount}`,
  );
  for (const entry of report.queryPlans.entries) {
    if (entry.usesFullScan || entry.usesTempBTree) {
      const flags = [entry.usesFullScan ? "SCAN" : "", entry.usesTempBTree ? "TEMP-BTREE" : ""]
        .filter(Boolean)
        .join("+");
      console.log(`  [${flags.padEnd(15)}] ${entry.name}: ${entry.details.join(" | ")}`);
    }
  }
}

await main();
