import type { DatabaseSync } from "node:sqlite";
import { MASTER_ENV_ID, detIso } from "./fixtures.ts";

export interface QueryPlanEntry {
  readonly name: string;
  readonly usesFullScan: boolean;
  readonly usesTempBTree: boolean;
  readonly details: ReadonlyArray<string>;
}

export function inspectQueryPlans(db: DatabaseSync): ReadonlyArray<QueryPlanEntry> {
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
