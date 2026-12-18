import { epochMillis, isoAt, nowIso } from "../time.ts";
import { ECHO_RPC_METHODS, EchoRpcError } from "@echo/contracts";
import type { OrchestrationDatabase } from "./OrchestrationDatabase.ts";

// This table caches replies for transport retries. Operation records, pending
// wakes, outbox deliveries and the activity ledger have separate lifetimes.
const MUTATION_CACHE_MAX_ROWS = 1_000;
const MUTATION_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export class MutationCache {
  private readonly db: OrchestrationDatabase["db"];
  private mutationSavesSincePrune = 0;

  constructor(database: OrchestrationDatabase) {
    this.db = database.db;
    // Treat any persisted enrolment response as sensitive, even after an interrupted upgrade.
    this.db
      .prepare(
        `UPDATE client_mutation SET response_json =
          CASE WHEN json_valid(response_json)
            AND length(json_extract(response_json,'$.requestDigest'))=64
            AND json_extract(response_json,'$.requestDigest') NOT GLOB '*[^0-9a-f]*'
          THEN json_object('requestDigest', json_extract(response_json,'$.requestDigest'))
          ELSE '{}' END WHERE method = ?`,
      )
      .run(ECHO_RPC_METHODS.fleetEnrolDevice);
  }

  mutationCacheKey(mutationId: string, method: string, actor: string): string {
    return `${actor}\u001f${method}\u001f${mutationId}`;
  }

  getCachedMutation<T>(mutationId: string, method: string, actor: string): T | null {
    const scopedKey = this.mutationCacheKey(mutationId, method, actor);
    const row = this.db
      .prepare(
        `SELECT response_json, created_at FROM client_mutation WHERE mutation_id = ? AND method = ?`,
      )
      .get(scopedKey, method) as
      | { readonly response_json: string; readonly created_at: string }
      | undefined;
    if (!row) return null;
    const createdAtMs = Date.parse(row.created_at);
    if (Number.isFinite(createdAtMs) && epochMillis() - createdAtMs > MUTATION_CACHE_TTL_MS) {
      this.db.prepare(`DELETE FROM client_mutation WHERE mutation_id = ?`).run(scopedKey);
      return null;
    }
    if (row.response_json === "null") {
      throw new EchoRpcError({
        code: "conflict",
        reason: "This operation already completed. Refresh to see the current state.",
      });
    }
    return JSON.parse(row.response_json) as T;
  }

  saveCachedMutation(mutationId: string, method: string, actor: string, response: unknown): void {
    const scopedKey = this.mutationCacheKey(mutationId, method, actor);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO client_mutation (mutation_id, method, response_json, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(
        scopedKey,
        method,
        method === ECHO_RPC_METHODS.fleetEnrolDevice
          ? JSON.stringify({
              requestDigest: (response as { requestDigest?: string }).requestDigest,
            })
          : JSON.stringify(response),
        nowIso(),
      );
    this.mutationSavesSincePrune += 1;
    if (this.mutationSavesSincePrune >= 32) {
      this.mutationSavesSincePrune = 0;
      this.pruneCachedMutations();
    }
  }

  pruneCachedMutations(nowMs = epochMillis(), maxRows = MUTATION_CACHE_MAX_ROWS): number {
    const cutoffIso = isoAt(nowMs - MUTATION_CACHE_TTL_MS);
    const expiredRes = this.db
      .prepare(`DELETE FROM client_mutation WHERE created_at < ?`)
      .run(cutoffIso);
    // Keep the most recent insert on millisecond ties, including the receipt
    // just written when a batch of replies arrives during the same clock tick.
    const excessRes = this.db
      .prepare(
        `DELETE FROM client_mutation
         WHERE rowid IN (
           SELECT rowid FROM client_mutation ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?
         )`,
      )
      .run(maxRows);
    return Number(expiredRes.changes) + Number(excessRes.changes);
  }
}
