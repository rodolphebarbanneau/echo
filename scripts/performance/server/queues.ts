import {
  MASTER_ENV_ID,
  createSyntheticGateway,
  createSyntheticHost,
  createSyntheticSandbox,
  padId,
  prepareSyntheticEchoHome,
} from "./fixtures.ts";
import { removeDbFiles } from "./database.ts";
import { measureAsync, measureAsyncWithSetup, type TimingStats } from "./measure.ts";
import type { ServerRuntime } from "./runtime.ts";

interface QueueOptions {
  readonly scale: number;
  readonly scaleDir: string;
  readonly cloneDb: (tag: string) => string;
  readonly scaleSamples: number;
  readonly scaleWarmup: number;
  readonly heavySamples: number;
}

export async function benchmarkQueues(runtime: ServerRuntime, options: QueueOptions) {
  const {
    ChangeFeed,
    CheckVerifier,
    OrchestrationDatabase,
    OrchestrationEngine,
    OrchestrationStore,
    WorkerJobs,
  } = runtime;
  const { scale, scaleDir, cloneDb, scaleSamples, scaleWarmup } = options;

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
              .prepare(`SELECT COUNT(*) AS n FROM worker_job WHERE state IN ('pending','running')`)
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
  return {
    wakeDispatcherFlush: wakeFlushTiming,
    workerJobsPump: workerJobsPumpWithCount,
    checkVerifierThread: checkVerifierThreadTiming,
    widgetSchedulerIdle: widgetSchedulerIdleTiming,
  };
}
