// oxlint-disable effecttsgo/global-timers -- Bound a single asynchronous lease and cancel provider work.
import * as Schema from "effect/Schema";
import { AnalysisBudgetExceeded } from "./WorkerInference.ts";
import type { FleetEvent, SpaceId } from "@echo/contracts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { epochMillis, isoAt, nowIso } from "../time.ts";

const isAnalysisBudgetExceeded = Schema.is(AnalysisBudgetExceeded);

export type JobKind = "analysis" | "review" | "verification";
export interface WorkerJob {
  kind: JobKind;
  source_id: string;
  space_id: SpaceId;
  owner_revision: number;
  attempts: number;
  generation: number;
}
export function eventById(store: OrchestrationStore, id: string) {
  const row = store.database.db
    .prepare(`SELECT id,environment_id AS environmentId,thread_id AS threadId,
 run_id AS runId,type,dedupe_key AS dedupeKey, observed_at AS observedAt,
 processed_at AS processedAt, payload_json AS payload FROM fleet_event WHERE id=?`)
    .get(id);
  return row ? ({ ...row, payload: JSON.parse(String(row.payload)) } as FleetEvent) : null;
}

export class WorkerJobs {
  private readonly active = new Map<string, AbortController>();
  private readonly store: OrchestrationStore;
  private readonly run: (
    job: WorkerJob,
    event: FleetEvent,
    signal: AbortSignal,
  ) => Promise<() => void>;
  private readonly blocked: (job: WorkerJob) => void;
  private stopped = false;
  constructor(store: OrchestrationStore, run: WorkerJobs["run"], blocked: WorkerJobs["blocked"]) {
    this.store = store;
    this.run = run;
    this.blocked = blocked;
  }
  private get db() {
    return this.store.database.db;
  }
  enqueue(kind: JobKind, event: FleetEvent, scope: SpaceId, revision: number) {
    this.db
      .prepare(
        "INSERT OR IGNORE INTO worker_job(kind,source_id,space_id,owner_revision,due_at) VALUES (?,?,?,?,?)",
      )
      .run(kind, event.id, scope, revision, nowIso());
  }
  stop() {
    this.stopped = true;
    for (const controller of this.active.values()) controller.abort();
  }
  resume() {
    // This SQLite file has a single Master. A new process fences the former claims.
    this.db
      .prepare(
        "UPDATE worker_job SET state='pending', generation=generation+1,due_at=? WHERE state='running'",
      )
      .run(nowIso());
    this.pump();
  }
  pump() {
    if (this.stopped || !this.db.isOpen) return;
    const now = nowIso();
    const due = this.db
      .prepare(`WITH due AS (
        SELECT *,row_number() OVER (PARTITION BY kind,space_id ORDER BY due_at,rowid) AS position
        FROM worker_job WHERE state IN ('pending','running') AND due_at<=?
      ) SELECT * FROM due WHERE position=1 ORDER BY due_at,source_id LIMIT 128`)
      .all(now) as unknown as WorkerJob[];
    for (const job of due) {
      const key = job.kind + ":" + job.space_id;
      if (
        this.active.has(key) ||
        [...this.active.keys()].filter((k) => k.startsWith(job.kind + ":")).length >= 2
      )
        continue;
      const event = eventById(this.store, job.source_id);
      // A network outage is not an ownership change. Leave the claim recoverable
      // without spending attempts or starving other Spaces.
      if (event && this.postponeOffline(job, event)) continue;
      if (!event || !this.current(job, event)) {
        this.db
          .prepare("UPDATE worker_job SET state='retired' WHERE kind=? AND source_id=?")
          .run(job.kind, job.source_id);
        continue;
      }
      if (job.attempts >= 2) {
        this.fail(job);
        continue;
      }
      const generation = job.generation + 1;
      const claim = this.db
        .prepare(`UPDATE worker_job SET state='running',attempts=attempts+1,generation=?,due_at=?
       WHERE kind=? AND source_id=? AND generation=? AND state IN ('pending','running')`)
        .run(generation, isoAt(epochMillis() + 35_000), job.kind, job.source_id, job.generation);
      if (!claim.changes) continue;
      const controller = new AbortController();
      this.active.set(key, controller);
      void this.execute(
        { ...job, generation, attempts: job.attempts + 1 },
        event,
        controller,
      ).finally(() => {
        this.active.delete(key);
        this.pump();
      });
    }
  }
  private postponeOffline(job: WorkerJob, event: FleetEvent, claimed = false) {
    const environment = this.store.getEnvironment(event.environmentId);
    const archived = this.store.getSpace(job.space_id)?.status === "archived";
    if (!archived && (!environment || environment.status === "connected")) return false;
    this.db
      .prepare(`UPDATE worker_job SET state='pending',due_at=?,attempts=max(0,attempts-?),error=?
      WHERE kind=? AND source_id=? AND generation=? AND state IN ('running','pending')`)
      .run(
        isoAt(epochMillis() + 15_000),
        claimed ? 1 : 0,
        archived ? "space_archived" : "waiting_for_machine",
        job.kind,
        job.source_id,
        job.generation,
      );
    return true;
  }
  authorized(job: WorkerJob, event: FleetEvent): boolean {
    if (this.stopped || !this.db.isOpen || !this.current(job, event)) return false;
    const environment = this.store.getEnvironment(event.environmentId);
    if (environment && environment.status !== "connected") return false;
    return !!this.db
      .prepare(
        "SELECT 1 FROM worker_job WHERE kind=? AND source_id=? AND generation=? AND state='running'",
      )
      .get(job.kind, job.source_id, job.generation);
  }
  private current(job: WorkerJob, event: FleetEvent) {
    const owner =
      event.threadId && this.store.getThreadAssignment(event.environmentId, event.threadId);
    return (
      !!owner &&
      (job.kind !== "analysis" ||
        !!this.db
          .prepare("SELECT 1 FROM worker_result WHERE source_event_id=? AND handled_at IS NULL")
          .get(job.source_id)) &&
      owner.revision === job.owner_revision &&
      owner.spaceId === job.space_id &&
      (event.payload.sourceRevision !== undefined ||
        this.store.workerCapture.authorized(owner, undefined, event.runId ?? undefined)) &&
      this.store.getSpace(job.space_id)?.status === "active" &&
      this.store.isCurrentFleetEvent(event)
    );
  }
  private fail(job: WorkerJob) {
    this.store.atomic(() => {
      if (
        this.db
          .prepare(
            "UPDATE worker_job SET state='blocked',error='attempts_exhausted' WHERE kind=? AND source_id=? AND generation=?",
          )
          .run(job.kind, job.source_id, job.generation).changes
      )
        this.blocked(job);
    });
  }
  private async execute(job: WorkerJob, event: FleetEvent, controller: AbortController) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ownershipCheck: ReturnType<typeof setInterval> | undefined;
    try {
      const commit = await Promise.race([
        Promise.resolve().then(() => {
          if (!this.authorized(job, event)) throw new Error("obsolete_job");
          return this.run(job, event, controller.signal);
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error("timeout"));
          }, 30_000);
          timer.unref?.();
          // Don't keep remote reads active through an ownership change, archive,
          // or lease takeover. Commit also checks this synchronously.
          ownershipCheck = setInterval(() => {
            if (!this.authorized(job, event)) {
              controller.abort();
              reject(new Error("obsolete_job"));
            }
          }, 1000);
          ownershipCheck.unref?.();
        }),
      ]);
      if (this.stopped || !this.db.isOpen) return;
      this.store.atomic(() => {
        if (this.postponeOffline(job, event, true)) return;
        const valid = this.current(job, event);
        const saved = this.db
          .prepare(
            `UPDATE worker_job SET state=?,error=NULL WHERE kind=? AND source_id=? AND generation=? AND state='running'`,
          )
          .run(valid ? "finished" : "retired", job.kind, job.source_id, job.generation);
        if (saved.changes && valid) commit();
      });
    } catch (error) {
      if (this.stopped || !this.db.isOpen) return;
      if (this.postponeOffline(job, event, true)) return;
      if (!this.current(job, event)) {
        this.db
          .prepare(
            "UPDATE worker_job SET state='retired' WHERE kind=? AND source_id=? AND generation=? AND state='running'",
          )
          .run(job.kind, job.source_id, job.generation);
        return;
      }
      if (isAnalysisBudgetExceeded(error) && job.kind === "analysis") {
        this.store.atomic(() => {
          const updated = this.db
            .prepare(`UPDATE worker_job SET state='pending',error='analysis_budget',attempts=max(0,attempts-1),due_at=?
          WHERE kind=? AND source_id=? AND generation=? AND state='running'`)
            .run(error.retryAt, job.kind, job.source_id, job.generation);
          if (updated.changes) this.blocked(job);
        });
      } else if (job.attempts >= 2) this.fail(job);
      else
        this.db
          .prepare(
            `UPDATE worker_job SET state='pending',error='retry_pending',due_at=? WHERE kind=? AND source_id=? AND generation=? AND state='running'`,
          )
          .run(isoAt(epochMillis() + 15_000), job.kind, job.source_id, job.generation);
    } finally {
      clearInterval(ownershipCheck);
      clearTimeout(timer);
    }
  }
}
