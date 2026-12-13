import type { EchoMigration } from "./migrations.ts";

export const workerDeliveryMigration: EchoMigration = {
  version: 16,
  name: "016_worker_delivery",
  sql: `
    -- Do not let the event retention policy cascade into operation history.
    ALTER TABLE worker_result ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE worker_result ADD COLUMN source_event_id TEXT;
    ALTER TABLE worker_result ADD COLUMN progress INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE worker_result ADD COLUMN delivered_progress INTEGER NOT NULL DEFAULT 0;
    UPDATE worker_result SET source_event_id=id;
    CREATE TABLE worker_job (
      kind TEXT NOT NULL, source_id TEXT NOT NULL, space_id TEXT NOT NULL,
      owner_revision INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0, generation INTEGER NOT NULL DEFAULT 0,
      due_at TEXT NOT NULL, error TEXT, cost INTEGER NOT NULL DEFAULT 0, version TEXT,
      PRIMARY KEY(kind,source_id)
    );
    CREATE INDEX worker_job_due ON worker_job(kind,state,due_at);
    CREATE INDEX worker_result_source ON worker_result(source_event_id);
    CREATE INDEX worker_job_source ON worker_job(source_id);
    CREATE TRIGGER preserve_report_source BEFORE DELETE ON fleet_event
    WHEN EXISTS (SELECT 1 FROM worker_result WHERE id=OLD.id OR source_event_id=OLD.id)
      OR EXISTS (SELECT 1 FROM worker_job WHERE source_id=OLD.id AND state IN ('pending','running','blocked'))
    BEGIN SELECT RAISE(IGNORE); END;
    INSERT INTO worker_job(kind,source_id,space_id,owner_revision,due_at)
      SELECT 'analysis',id,space_id,assignment_revision,received_at FROM worker_result
      WHERE handled_at IS NULL AND NOT coalesce(json_extract(report_json,'$.structured'),0);
    CREATE TABLE worker_item_history (
      result_id TEXT NOT NULL REFERENCES worker_result(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL, items_json TEXT NOT NULL, source_event_id TEXT, at TEXT NOT NULL,
      PRIMARY KEY(result_id,revision)
    );
    CREATE TABLE review_intent (operation_id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE active_review (
      environment_id TEXT NOT NULL, thread_id TEXT NOT NULL, data TEXT NOT NULL,
      deadline TEXT NOT NULL,finished_at TEXT, PRIMARY KEY(environment_id,thread_id)
    );
    ALTER TABLE worker_operation ADD COLUMN request_digest TEXT;
    ALTER TABLE worker_operation ADD COLUMN result_id TEXT;
    ALTER TABLE worker_operation ADD COLUMN item_id TEXT;
    ALTER TABLE worker_operation ADD COLUMN owner_revision INTEGER;
    ALTER TABLE worker_operation ADD COLUMN prior_run_id TEXT;
    CREATE INDEX worker_operation_item ON worker_operation(result_id,item_id);
    ALTER TABLE root_route ADD COLUMN parent_id TEXT;
    ALTER TABLE root_route ADD COLUMN return_attempts INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE root_route ADD COLUMN acknowledgment TEXT;
    UPDATE root_route SET parent_id=id;
    CREATE INDEX root_route_parent ON root_route(parent_id);
    -- Save the reference and digest only. The original decision remains in action.
    CREATE TABLE action_delivery (
      id TEXT PRIMARY KEY, action_id TEXT NOT NULL REFERENCES action(id) ON DELETE CASCADE,
      actor TEXT NOT NULL, decision_digest TEXT NOT NULL, payload_digest TEXT NOT NULL,
      assignment_revision INTEGER, run_id TEXT, kind TEXT NOT NULL,
      state TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, failure TEXT,
      worker_thread_id TEXT, worker_environment_id TEXT, observed_run_id TEXT,
      UNIQUE(action_id,decision_digest)
    );
    CREATE INDEX action_delivery_pending ON action_delivery(state,updated_at);
    CREATE TABLE worker_check_proof (
      source_id TEXT NOT NULL, check_id TEXT NOT NULL, digest TEXT NOT NULL, proof_at TEXT NOT NULL,
      PRIMARY KEY(source_id,check_id)
    );
    CREATE TABLE worker_command_receipt (
      effect_id TEXT PRIMARY KEY, environment_id TEXT NOT NULL, thread_id TEXT NOT NULL,
      run_id TEXT, accepted_at TEXT NOT NULL, assignment_revision INTEGER
    );
  `,
};
