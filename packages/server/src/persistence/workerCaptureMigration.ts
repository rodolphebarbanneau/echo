import type { EchoMigration } from "./migrations.ts";

export const workerCaptureMigration: EchoMigration = {
  version: 15,
  name: "015_worker_capture",
  sql: `
    -- A boundary survives deletion of a managed_thread and movement back to the
    -- same Space. A moved thread cannot import the previous owner's latest run.
    CREATE TABLE worker_capture_boundary (
      environment_id TEXT NOT NULL, thread_id TEXT NOT NULL, assignment_revision INTEGER NOT NULL,
      space_id TEXT, created_at TEXT NOT NULL, from_start INTEGER NOT NULL DEFAULT 0,
      adopt_run_id TEXT, exclude_run_id TEXT, launch_json TEXT,
      PRIMARY KEY(environment_id,thread_id,assignment_revision)
    ) WITHOUT ROWID;
    CREATE TABLE worker_capture_archive (
      environment_id TEXT NOT NULL,thread_id TEXT NOT NULL,
      PRIMARY KEY(environment_id,thread_id)
    ) WITHOUT ROWID;
    -- Ambiguous identities retain only routing metadata, never a copy of the reply.
    CREATE TABLE worker_capture_quarantine (
      environment_id TEXT NOT NULL,thread_id TEXT NOT NULL,run_id TEXT NOT NULL,
      assignment_revision INTEGER NOT NULL,observed_at TEXT NOT NULL,reason TEXT NOT NULL,
      PRIMARY KEY(environment_id,thread_id,run_id,assignment_revision)
    ) WITHOUT ROWID;

    -- The high-water mark is the greatest observed ordinal in this assignment.
    -- It never implies that every preceding source has been recovered.
    CREATE TABLE worker_capture (
      environment_id TEXT NOT NULL, thread_id TEXT NOT NULL, run_id TEXT NOT NULL,
      space_id TEXT, assignment_revision INTEGER NOT NULL, role TEXT NOT NULL,
      project_id TEXT, ordinal INTEGER, native_status TEXT, completed_at TEXT,
      observed_at TEXT NOT NULL, capture_state TEXT NOT NULL, event_id TEXT,
      source_digest TEXT, source_revision INTEGER NOT NULL DEFAULT 0,
      attempts INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0,
      dispatch_json TEXT, stop_actor TEXT, shell_revision TEXT,
      PRIMARY KEY(environment_id,thread_id,run_id)
    ) WITHOUT ROWID;
    CREATE INDEX worker_capture_cursor ON worker_capture(environment_id,thread_id,assignment_revision,ordinal);
    CREATE INDEX worker_capture_due ON worker_capture(environment_id,thread_id,assignment_revision,retry_at)
      WHERE capture_state IN ('missing','unavailable');
    CREATE INDEX worker_capture_event ON worker_capture(event_id);
    CREATE TRIGGER preserve_worker_capture BEFORE DELETE ON fleet_event
      WHEN EXISTS (SELECT 1 FROM worker_capture WHERE event_id=OLD.id)
      BEGIN SELECT RAISE(IGNORE); END;

    -- Store intervals, never one row per absent ordinal supplied by a remote.
    CREATE TABLE worker_capture_gap (
      environment_id TEXT NOT NULL, thread_id TEXT NOT NULL, assignment_revision INTEGER NOT NULL,
      first_ordinal INTEGER NOT NULL, last_ordinal INTEGER NOT NULL, observed_at TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(environment_id,thread_id,assignment_revision,first_ordinal)
    ) WITHOUT ROWID;

    -- Only previously stored legacy results have a known owner. Preserve
    -- historical decisions. Retry missing and previously spliced excerpts.
    INSERT INTO worker_capture (
      environment_id,thread_id,run_id,space_id,assignment_revision,role,
      project_id,ordinal,native_status,completed_at,observed_at,capture_state,event_id,source_revision
    )
    SELECT r.environment_id,r.thread_id,r.run_id,r.space_id,r.assignment_revision,
      coalesce(m.purpose,'linked'),json_extract(e.payload_json,'$.projectId'),
      json_extract(e.payload_json,'$.ordinal'),json_extract(e.payload_json,'$.status'),
      json_extract(e.payload_json,'$.completedAt'),r.received_at,
      CASE WHEN r.handled_at IS NULL AND (json_extract(e.payload_json,'$.replyTruncated')
        OR coalesce(json_extract(e.payload_json,'$.latestReply'),'')='') THEN 'missing'
        ELSE 'complete' END,r.id,1
    FROM worker_result r JOIN fleet_event e ON e.id=r.id
      LEFT JOIN managed_thread m ON m.environment_id=r.environment_id AND m.thread_id=r.thread_id;
  `,
};
