import * as Path from "node:path";
import {
  MASTER_ENV_ID,
  buildOversizedEvidenceBlocks,
  buildRedactionCorpus,
  buildSyntheticDiff,
  buildSyntheticProjection,
  detIso,
} from "./fixtures.ts";
import { removeDbFiles } from "./database.ts";
import { measureAsync, measureAsyncWithSetup, measureSync } from "./measure.ts";
import type { ServerRuntime, ServerOptions } from "./runtime.ts";

export async function benchmarkGlobal(
  runtime: ServerRuntime,
  tmpRoot: string,
  options: ServerOptions,
) {
  const {
    ChangeFeed,
    OrchestrationDatabase,
    OrchestrationStore,
    captureWorkerRuns,
    enforceEvidenceByteCap,
    nativeThreadDigest,
    nativeThreadShell,
    workerRunSelection,
    parseUnifiedDiffStats,
    redactCredentials,
  } = runtime;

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
  const redactionBytes = redactionCorpus.reduce((sum, s) => sum + Buffer.byteLength(s, "utf8"), 0);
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

  return {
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
  };
}
