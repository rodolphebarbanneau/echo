import * as Schema from "effect/Schema";
import type { EchoHost } from "../host/EchoHost.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { epochMillis, isoAt } from "../time.ts";
import {
  classifyExcerpts,
  OUTPUT_TOKENS,
  validCredentials,
  type Credentials,
} from "./WorkerClassifier.ts";
import type { WorkerJob } from "./WorkerJobs.ts";

export const PROFILE_NAME = "echo.worker-analysis.v1";
type Policy = Credentials & {
  dailyRequests: number | null;
  spaces: Record<string, number | null>;
};
const isPositiveSafeInt = (n: unknown): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n > 0;
const isOptionalLimit = (n: unknown): n is number | null => n === null || isPositiveSafeInt(n);

function policy(json: string): Policy {
  const profile: unknown = JSON.parse(json);
  if (!validCredentials(profile)) throw new Error("invalid_analysis_profile");
  const raw = profile as Record<string, unknown>;
  if (
    Object.keys(raw).some(
      (key) => !["provider", "model", "apiKey", "dailyRequests", "spaces"].includes(key),
    )
  )
    throw new Error("invalid_analysis_profile");
  const rawDaily = raw.dailyRequests;
  const dailyRequests = rawDaily === undefined ? null : rawDaily;
  if (!isOptionalLimit(dailyRequests)) throw new Error("invalid_analysis_profile");
  const rawSpaces = raw.spaces;
  let spaces: Record<string, number | null>;
  if (Array.isArray(rawSpaces)) {
    spaces = Object.create(null) as Record<string, number | null>;
    for (const entry of rawSpaces) {
      if (typeof entry !== "string" || !entry.trim() || entry.trim() !== entry)
        throw new Error("invalid_analysis_profile");
      spaces[entry] = null;
    }
  } else if (rawSpaces && typeof rawSpaces === "object") {
    spaces = Object.create(null) as Record<string, number | null>;
    for (const [spaceId, limit] of Object.entries(rawSpaces)) {
      if (!spaceId.trim() || spaceId.trim() !== spaceId || !isOptionalLimit(limit))
        throw new Error("invalid_analysis_profile");
      spaces[spaceId] = limit;
    }
  } else {
    throw new Error("invalid_analysis_profile");
  }
  return {
    provider: profile.provider,
    model: profile.model,
    apiKey: profile.apiKey,
    dailyRequests,
    spaces,
  };
}

export class AnalysisBudgetExceeded extends Schema.TaggedError<
  AnalysisBudgetExceeded,
  { readonly brand: unique symbol }
>()("AnalysisBudgetExceeded", { retryAt: Schema.String }) {}

// Only this dedicated Master secret authorizes sending worker excerpts. No
// ambient API key, chat provider, workspace settings or network URL is used.
export function workerInference(
  host: Pick<EchoHost, "getSecret">,
  store: OrchestrationStore,
  job: WorkerJob,
  current: () => boolean,
  send?: typeof fetch,
) {
  return async (lines: readonly string[], signal: AbortSignal) => {
    signal.throwIfAborted();
    const raw = await host.getSecret(PROFILE_NAME);
    if (!raw) return null;
    const profile = policy(raw);
    if (!Object.hasOwn(profile.spaces, job.space_id)) return null;
    signal.throwIfAborted();
    if (!current()) throw new Error("obsolete_analysis");
    const now = epochMillis(),
      day = isoAt(now).slice(0, 10);
    const db = store.database.db;
    const version = "labels-1/" + profile.provider + "/" + profile.model;
    const spaceLimit = profile.spaces[job.space_id] ?? null;
    store.atomic(() => {
      const usage = db
        .prepare(`SELECT coalesce(sum(requests),0) AS total,
        coalesce(sum(requests) FILTER(WHERE space_id=?),0) AS scope
        FROM worker_analysis_usage WHERE day=?`)
        .get(job.space_id, day)!;
      if (
        (profile.dailyRequests !== null && Number(usage.total) >= profile.dailyRequests) ||
        (spaceLimit !== null && Number(usage.scope) >= spaceLimit)
      )
        throw new AnalysisBudgetExceeded({
          retryAt: isoAt(now + 86_400_000).slice(0, 10) + "T00:00:00.000Z",
        });
      db.prepare(`INSERT INTO worker_analysis_usage(day,space_id,requests,input_bytes,output_limit) VALUES (?,?,1,?,?)
        ON CONFLICT(day,space_id) DO UPDATE SET requests=requests+1,input_bytes=input_bytes+excluded.input_bytes,
        output_limit=output_limit+excluded.output_limit`).run(
        day,
        job.space_id,
        Buffer.byteLength(JSON.stringify(lines)),
        OUTPUT_TOKENS,
      );
      db.prepare("DELETE FROM worker_analysis_usage WHERE day<?").run(
        isoAt(now - 90 * 86_400_000).slice(0, 10),
      );
      db.prepare(
        "UPDATE worker_job SET version=? WHERE kind='analysis' AND source_id=? AND generation=?",
      ).run(version, job.source_id, job.generation);
    });
    const labels = await classifyExcerpts(profile, lines, signal, send);
    return { version, labels };
  };
}
