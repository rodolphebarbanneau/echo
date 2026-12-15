import { nowIso } from "../time.ts";
import type { ActivityEntry, ActivityId, EchoDeltaEntity, FleetEnvironment } from "@echo/contracts";
import type { ChangeFeed } from "../api/ChangeFeed.ts";
import type { OrchestrationDatabase } from "./OrchestrationDatabase.ts";
import { newId } from "../recordIdentity.ts";
import { projectActionDeliveries } from "./ActionStore.ts";

export class StoreTransactions {
  readonly database: OrchestrationDatabase;
  readonly feed: ChangeFeed;

  constructor(database: OrchestrationDatabase, feed: ChangeFeed) {
    this.database = database;
    this.feed = feed;
  }

  protected get db() {
    return this.database.db;
  }

  private batchChanges: Array<{ revision: number; changes: EchoDeltaEntity[] }> | null = null;

  /** One receipt per request. SQLite handlers commit the write and the reply
   * together. For work that crosses a network or filesystem boundary the
   * caller records the final reply only after that work succeeds. */
  mutation(save?: (result: unknown) => void) {
    let saved = false;
    const complete = (result: unknown) => {
      if (!save || saved) return;
      save(result);
      saved = true;
    };
    const commit = <T>(write: () => T): T =>
      this.atomic(() => {
        const result = write();
        if (result instanceof Promise)
          throw new Error("Cannot commit asynchronous work in a SQLite transaction.");
        complete(result);
        return result;
      });
    return { commit, complete };
  }

  /** Publish all deltas only after the outer SQLite transaction has committed. */
  atomic<T>(write: () => T): T {
    if (this.batchChanges) return write();
    const batch: NonNullable<StoreTransactions["batchChanges"]> = [];
    this.batchChanges = batch;
    let result: T;
    try {
      result = this.database.transaction(() => {
        const value = write();
        for (const { changes } of batch) projectActionDeliveries(this.database, changes);
        return value;
      });
    } finally {
      this.batchChanges = null;
    }
    for (const { revision, changes } of batch) this.feed.publish(revision, changes);
    return result;
  }

  /** A freshness timestamp must sync with its revision, but only real
   * connection and configuration changes belong in the activity ledger. */
  heartbeat(write: () => FleetEnvironment | null): void {
    this.writeChanges((emit) => {
      const updated = write();
      if (updated) emit({ kind: "environment", value: updated });
    });
  }

  /** Runs a write transaction, records an ACTIVITY row, bumps revision, and publishes deltas. */
  commit<T>(
    actor: string,
    verb: string,
    subjectType: string,
    subjectId: string,
    detail: Record<string, unknown>,
    fn: (emit: (delta: EchoDeltaEntity) => void) => T,
  ): T {
    return this.writeChanges((emit) => {
      const value = fn(emit);
      const activity: ActivityEntry = {
        id: newId("actv") as ActivityId,
        at: nowIso(),
        actor,
        verb,
        subjectType,
        subjectId,
        detail,
      };
      this.db
        .prepare(
          `INSERT INTO activity (id, at, actor, verb, subject_type, subject_id, detail_json)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          activity.id,
          activity.at,
          activity.actor,
          activity.verb,
          activity.subjectType,
          activity.subjectId,
          JSON.stringify(activity.detail),
        );
      emit({ kind: "activity", value: activity });
      return value;
    });
  }

  private writeChanges<T>(fn: (emit: (delta: EchoDeltaEntity) => void) => T): T {
    const changes: EchoDeltaEntity[] = [];
    let revision = 0;
    const write = () => {
      const value = fn((change) => changes.push(change));
      if (!this.batchChanges) projectActionDeliveries(this.database, changes);
      if (changes.length) revision = this.database.bumpRevision();
      return value;
    };
    const result = this.batchChanges ? write() : this.database.transaction(write);
    if (changes.length) {
      if (this.batchChanges) this.batchChanges.push({ revision, changes });
      else this.feed.publish(revision, changes);
    }
    return result;
  }
}
