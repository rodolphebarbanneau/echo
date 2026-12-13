import type { EchoMigration } from "./migrations.ts";

export const workerRecoveryMigration: EchoMigration = {
  version: 17,
  name: "017_worker_recovery",
  sql: `
    CREATE INDEX review_intent_pending ON review_intent(operation_id)
      WHERE json_extract(data,'$.outcome') IS NULL;
    CREATE INDEX active_review_parent ON active_review(json_extract(data,'$.workEnvironmentId'),
      json_extract(data,'$.workThreadId'),json_extract(data,'$.revision'),json_extract(data,'$.round'));
    CREATE INDEX active_review_pending ON active_review(deadline) WHERE finished_at IS NULL;
    CREATE INDEX worker_command_pending ON worker_command_receipt(environment_id,thread_id,assignment_revision)
      WHERE run_id IS NULL;
    ALTER TABLE worker_capture ADD COLUMN user_message_id TEXT;
    CREATE INDEX worker_capture_message ON worker_capture(environment_id,thread_id,assignment_revision,user_message_id)
      WHERE user_message_id IS NOT NULL;

    -- Root owns the request until it acknowledges a response, even if a
    -- destination disappears. Keep the original destination as provenance.
    CREATE TABLE root_route_next (
      id TEXT PRIMARY KEY, space_id TEXT NOT NULL, message TEXT NOT NULL, created_at TEXT NOT NULL,
      wake_id TEXT, attempts INTEGER NOT NULL DEFAULT 0, outcome TEXT, completed_at TEXT,
      return_wake_id TEXT, returned_at TEXT, parent_id TEXT, return_attempts INTEGER NOT NULL DEFAULT 0,
      acknowledgment TEXT, request_key TEXT, expected_response TEXT,
      dependencies_json TEXT NOT NULL DEFAULT '[]', deadline_at TEXT, outcome_kind TEXT, disposition_json TEXT
    );
    INSERT INTO root_route_next(id,space_id,message,created_at,wake_id,attempts,outcome,completed_at,
      return_wake_id,returned_at,parent_id,return_attempts,acknowledgment)
    SELECT id,space_id,message,created_at,wake_id,attempts,outcome,completed_at,
      return_wake_id,returned_at,parent_id,return_attempts,acknowledgment FROM root_route;
    DROP TABLE root_route;
    ALTER TABLE root_route_next RENAME TO root_route;
    CREATE INDEX root_route_pending ON root_route(space_id) WHERE returned_at IS NULL;
    CREATE INDEX root_route_parent ON root_route(parent_id);
    CREATE UNIQUE INDEX root_route_request_key ON root_route(request_key) WHERE request_key IS NOT NULL;

    -- Debit before dispatch. A process exit or ambiguous network outcome
    -- must never silently refund the request on the next attempt.
    CREATE TABLE worker_analysis_usage (
      day TEXT NOT NULL, space_id TEXT NOT NULL, requests INTEGER NOT NULL,
      input_bytes INTEGER NOT NULL, output_limit INTEGER NOT NULL,
      PRIMARY KEY(day,space_id)
    ) WITHOUT ROWID;
  `,
};
