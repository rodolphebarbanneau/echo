import * as Fs from "node:fs";
import * as Path from "node:path";
import * as Process from "node:process";
import {
  MASTER_ENV_ID,
  buildSyntheticThreadShells,
  createSyntheticGateway,
  createSyntheticHost,
  createSyntheticSandbox,
  prepareSyntheticEchoHome,
} from "./fixtures.ts";
import { removeDbFiles, seedSyntheticDatabase } from "./database.ts";
import { measureAsync, measureAsyncWithSetup, measureSync, type TimingStats } from "./measure.ts";
import { inspectQueryPlans, type QueryPlanEntry } from "./query-plans.ts";
import { benchmarkQueues } from "./queues.ts";
import type { ServerOptions, ServerRuntime } from "./runtime.ts";

export async function benchmarkScales(
  runtime: ServerRuntime,
  tmpRoot: string,
  options: ServerOptions,
) {
  const {
    ChangeFeed,
    FleetMirror,
    OrchestrationDatabase,
    OrchestrationEngine,
    OrchestrationStore,
  } = runtime;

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
    const startupSamples = scale >= 500 ? Math.min(5, options.heavySamples) : options.heavySamples;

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

    const queues = await benchmarkQueues(runtime, {
      scale,
      scaleDir,
      cloneDb,
      scaleSamples,
      scaleWarmup,
      heavySamples: options.heavySamples,
    });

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
        ...queues,
      },
    };
  }

  return { byScale, queryPlansAtMaxScale };
}
