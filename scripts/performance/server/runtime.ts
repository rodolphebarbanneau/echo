import * as Fs from "node:fs";
import * as Path from "node:path";
import { pathToFileURL } from "node:url";
import { BUILD_DIR } from "../../shared/paths.ts";

export const SERVER_SRC = Path.join(BUILD_DIR, "packages/echo-server/src");

export interface ServerOptions {
  readonly outPath: string | null;
  readonly label: string;
  readonly scales: ReadonlyArray<number>;
  readonly samples: number;
  readonly heavySamples: number;
  readonly warmup: number;
}

export type ServerRuntime = Awaited<ReturnType<typeof loadServerRuntime>>;

export async function loadServerRuntime() {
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

  return {
    ChangeFeed: serverMod.ChangeFeed,
    CheckVerifier: serverMod.CheckVerifier,
    FleetMirror: serverMod.FleetMirror,
    OrchestrationDatabase: serverMod.OrchestrationDatabase,
    OrchestrationEngine: serverMod.OrchestrationEngine,
    OrchestrationStore: serverMod.OrchestrationStore,
    captureWorkerRuns: serverMod.captureWorkerRuns,
    enforceEvidenceByteCap: serverMod.enforceEvidenceByteCap,
    nativeThreadDigest: serverMod.nativeThreadDigest,
    nativeThreadShell: serverMod.nativeThreadShell,
    workerRunSelection: serverMod.workerRunSelection,
    parseUnifiedDiffStats: gatewayLiveMod.parseUnifiedDiffStats,
    redactCredentials: redactionMod.redactCredentials,
    WorkerJobs: workerJobsMod.WorkerJobs,
  };
}
