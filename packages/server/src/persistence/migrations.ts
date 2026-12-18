import { workerRecoveryMigration } from "./workerRecoveryMigration.ts";
import { workerCaptureMigration } from "./workerCaptureMigration.ts";
import { workerDeliveryMigration } from "./workerDeliveryMigration.ts";
import { rootScopeMigration } from "./rootScopeMigration.ts";
import { commandVerificationMigration } from "./commandVerificationMigration.ts";
import { workerModelMigration } from "./workerModelMigration.ts";
import { workerActionTitleMigration } from "./workerActionTitleMigration.ts";
import { budgetDefaultsMigration } from "./budgetDefaultsMigration.ts";
import type { DatabaseSync } from "node:sqlite";
import { migrateSpaceDocuments } from "./spaceMigration.ts";

export interface EchoMigration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
  readonly migrateDocuments?: (db: DatabaseSync) => void;
}

export const ECHO_MIGRATIONS: ReadonlyArray<EchoMigration> = [
  {
    version: 1,
    name: "001_initial_schema",
    sql: `
      CREATE TABLE IF NOT EXISTS schema_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS client_mutation (
        mutation_id TEXT PRIMARY KEY,
        method TEXT NOT NULL,
        response_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS echo_project (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        color TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        orchestrator_thread_id TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS project_member (
        echo_project_id TEXT NOT NULL REFERENCES echo_project(id) ON DELETE CASCADE,
        environment_id TEXT NOT NULL,
        t3_project_id TEXT NOT NULL,
        added_at TEXT NOT NULL,
        PRIMARY KEY (echo_project_id, environment_id, t3_project_id)
      );

      CREATE TABLE IF NOT EXISTS project_policy (
        echo_project_id TEXT PRIMARY KEY REFERENCES echo_project(id) ON DELETE CASCADE,
        handle_small_things INTEGER NOT NULL DEFAULT 1,
        review_enabled INTEGER NOT NULL DEFAULT 1,
        review_max_rounds INTEGER NOT NULL DEFAULT 3,
        landing_mode TEXT NOT NULL DEFAULT 'ask',
        landing_branches_json TEXT NOT NULL DEFAULT '[]',
        protected_branches_json TEXT NOT NULL DEFAULT '["main","master","production"]',
        thread_runtime_mode TEXT NOT NULL DEFAULT 'auto',
        machines_json TEXT NOT NULL DEFAULT '[]',
        orchestrator_profile_json TEXT NOT NULL,
        budgets_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS learned_rule (
        id TEXT PRIMARY KEY,
        echo_project_id TEXT NOT NULL REFERENCES echo_project(id) ON DELETE CASCADE,
        text TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        source_action_id TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS goal (
        id TEXT PRIMARY KEY,
        echo_project_id TEXT NOT NULL REFERENCES echo_project(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        due_at TEXT,
        close_mode TEXT NOT NULL DEFAULT 'all_checks',
        status TEXT NOT NULL DEFAULT 'active',
        loop_enabled INTEGER NOT NULL DEFAULT 0,
        loop_schedule TEXT,
        created_at TEXT NOT NULL,
        achieved_at TEXT
      );

      CREATE TABLE IF NOT EXISTS goal_check (
        id TEXT PRIMARY KEY,
        goal_id TEXT NOT NULL REFERENCES goal(id) ON DELETE CASCADE,
        text TEXT NOT NULL,
        position INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        decider TEXT NOT NULL DEFAULT 'human',
        verifier_kind TEXT NOT NULL DEFAULT 'none',
        verifier_config_json TEXT NOT NULL DEFAULT '{"kind":"none"}',
        verifier_approval_digest TEXT,
        expected_proof TEXT,
        met INTEGER NOT NULL DEFAULT 0,
        held_open INTEGER NOT NULL DEFAULT 0,
        proof_kind TEXT,
        proof_text TEXT,
        proof_by TEXT,
        proof_at TEXT,
        last_verified_at TEXT
      );

      CREATE TABLE IF NOT EXISTS thread_link (
        id TEXT PRIMARY KEY,
        check_id TEXT NOT NULL REFERENCES goal_check(id) ON DELETE CASCADE,
        environment_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'works_for',
        status TEXT NOT NULL DEFAULT 'linked',
        created_by TEXT NOT NULL DEFAULT 'user',
        created_at TEXT NOT NULL,
        UNIQUE(check_id, environment_id, thread_id)
      );

      CREATE TABLE IF NOT EXISTS action (
        id TEXT PRIMARY KEY,
        echo_project_id TEXT REFERENCES echo_project(id) ON DELETE SET NULL,
        check_id TEXT REFERENCES goal_check(id) ON DELETE SET NULL,
        environment_id TEXT,
        thread_id TEXT,
        source TEXT NOT NULL,
        source_ref TEXT,
        dedupe_key TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL,
        rank INTEGER NOT NULL DEFAULT 100,
        ask TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        options_json TEXT NOT NULL DEFAULT '[]',
        steps_json TEXT NOT NULL DEFAULT '[]',
        recommendation_json TEXT,
        evidence_json TEXT NOT NULL DEFAULT '[]',
        effect_json TEXT,
        payload_digest TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        snoozed_until TEXT,
        resolved_by TEXT,
        resolution_json TEXT,
        undo_json TEXT,
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );

      CREATE TABLE IF NOT EXISTS effect_row (
        id TEXT PRIMARY KEY,
        action_id TEXT REFERENCES action(id) ON DELETE SET NULL,
        wake_id TEXT,
        effect_class TEXT NOT NULL,
        kind TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        payload_digest TEXT NOT NULL,
        gate_verdict TEXT NOT NULL,
        gate_reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'planned',
        t3_command_id TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        finished_at TEXT
      );

      CREATE TABLE IF NOT EXISTS wake (
        id TEXT PRIMARY KEY,
        echo_project_id TEXT REFERENCES echo_project(id) ON DELETE CASCADE,
        reason TEXT NOT NULL,
        events_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'queued',
        orchestrator_thread_id TEXT,
        run_id TEXT,
        tool_calls INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        settled_at TEXT
      );

      CREATE TABLE IF NOT EXISTS environment (
        environment_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        role TEXT NOT NULL,
        endpoint_url TEXT NOT NULL,
        session_secret_ref TEXT NOT NULL,
        scopes_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'retrying',
        t3_version TEXT,
        capabilities_json TEXT NOT NULL DEFAULT '[]',
        version_warning TEXT,
        last_seen_at TEXT
      );

      CREATE TABLE IF NOT EXISTS device (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        master_session_id TEXT NOT NULL,
        enrolled_at TEXT NOT NULL,
        last_seen_at TEXT,
        revoked_at TEXT
      );

      CREATE TABLE IF NOT EXISTS device_grant (
        device_id TEXT NOT NULL REFERENCES device(id) ON DELETE CASCADE,
        environment_id TEXT NOT NULL REFERENCES environment(environment_id) ON DELETE CASCADE,
        worker_session_id TEXT NOT NULL,
        scopes_json TEXT NOT NULL DEFAULT '[]',
        issued_at TEXT NOT NULL,
        revoked_at TEXT,
        PRIMARY KEY (device_id, environment_id)
      );

      CREATE TABLE IF NOT EXISTS managed_thread (
        environment_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        echo_project_id TEXT REFERENCES echo_project(id) ON DELETE SET NULL,
        launched_by_echo INTEGER NOT NULL DEFAULT 0,
        managed INTEGER NOT NULL DEFAULT 0,
        purpose TEXT NOT NULL DEFAULT 'work',
        auto_follow_ups INTEGER NOT NULL DEFAULT 0,
        review_round INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (environment_id, thread_id)
      );

      CREATE TABLE IF NOT EXISTS fleet_event (
        id TEXT PRIMARY KEY,
        environment_id TEXT NOT NULL,
        thread_id TEXT,
        run_id TEXT,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL DEFAULT '{}',
        dedupe_key TEXT NOT NULL UNIQUE,
        observed_at TEXT NOT NULL,
        processed_at TEXT
      );

      CREATE TABLE IF NOT EXISTS board (
        id TEXT PRIMARY KEY,
        echo_project_id TEXT REFERENCES echo_project(id) ON DELETE CASCADE,
        slug TEXT NOT NULL,
        title TEXT NOT NULL,
        position INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS widget (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        slug TEXT NOT NULL UNIQUE,
        origin TEXT NOT NULL DEFAULT 'local',
        status TEXT NOT NULL DEFAULT 'ok',
        manifest_json TEXT,
        manifest_digest TEXT NOT NULL,
        code_digest TEXT NOT NULL,
        git_commit_sha TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS board_widget (
        id TEXT PRIMARY KEY,
        board_id TEXT NOT NULL REFERENCES board(id) ON DELETE CASCADE,
        widget_id TEXT NOT NULL REFERENCES widget(id) ON DELETE CASCADE,
        size TEXT NOT NULL DEFAULT 's',
        position INTEGER NOT NULL DEFAULT 0,
        hidden INTEGER NOT NULL DEFAULT 0,
        config_json TEXT NOT NULL DEFAULT '{}'
      );

      CREATE TABLE IF NOT EXISTS widget_approval (
        widget_id TEXT NOT NULL REFERENCES widget(id) ON DELETE CASCADE,
        capabilities_digest TEXT NOT NULL,
        code_digest TEXT,
        approved_by_session_id TEXT NOT NULL,
        approved_at TEXT NOT NULL,
        revoked_at TEXT
      );

      CREATE TABLE IF NOT EXISTS widget_snapshot (
        widget_id TEXT NOT NULL REFERENCES widget(id) ON DELETE CASCADE,
        size TEXT NOT NULL,
        config_digest TEXT NOT NULL DEFAULT 'default',
        tree_json TEXT,
        data_json TEXT,
        error TEXT,
        refreshed_at TEXT NOT NULL,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (widget_id, size, config_digest)
      );

      CREATE TABLE IF NOT EXISTS activity (
        id TEXT PRIMARY KEY,
        at TEXT NOT NULL,
        actor TEXT NOT NULL,
        verb TEXT NOT NULL,
        subject_type TEXT NOT NULL,
        subject_id TEXT NOT NULL,
        detail_json TEXT NOT NULL DEFAULT '{}'
      );

      CREATE INDEX IF NOT EXISTS idx_action_status_rank ON action(status, rank);
      CREATE INDEX IF NOT EXISTS idx_goal_project ON goal(echo_project_id);
      CREATE INDEX IF NOT EXISTS idx_check_goal ON goal_check(goal_id);
      CREATE INDEX IF NOT EXISTS idx_link_thread ON thread_link(environment_id, thread_id);
      CREATE INDEX IF NOT EXISTS idx_activity_at ON activity(at DESC);
      CREATE INDEX IF NOT EXISTS idx_fleet_event_unprocessed ON fleet_event(processed_at);
    `,
  },
  {
    version: 2,
    name: "002_echo_meta",
    sql: `
      CREATE TABLE IF NOT EXISTS echo_meta (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 3,
    name: "003_widget_builder_thread",
    sql: `
      ALTER TABLE widget ADD COLUMN builder_thread_id TEXT;
      ALTER TABLE widget ADD COLUMN pending_board_id TEXT;
      ALTER TABLE widget ADD COLUMN build_prompt TEXT;
    `,
  },
  {
    version: 4,
    name: "004_action_ask_history",
    sql: `
      ALTER TABLE action ADD COLUMN side_chat_thread_id TEXT;
      ALTER TABLE action ADD COLUMN ask_history_json TEXT NOT NULL DEFAULT '[]';
    `,
  },
  {
    version: 5,
    name: "005_spaces",
    sql: `
      ALTER TABLE echo_project RENAME TO space;
      ALTER TABLE project_member RENAME TO space_project;
      ALTER TABLE project_policy RENAME TO space_policy;
      ALTER TABLE space_project RENAME COLUMN echo_project_id TO space_id;
      ALTER TABLE space_project RENAME COLUMN t3_project_id TO project_id;
      ALTER TABLE space_policy RENAME COLUMN echo_project_id TO space_id;
      ALTER TABLE learned_rule RENAME COLUMN echo_project_id TO space_id;
      ALTER TABLE goal RENAME COLUMN echo_project_id TO space_id;
      ALTER TABLE action RENAME COLUMN echo_project_id TO space_id;
      ALTER TABLE wake RENAME COLUMN echo_project_id TO space_id;
      ALTER TABLE managed_thread RENAME COLUMN echo_project_id TO space_id;
      ALTER TABLE board RENAME COLUMN echo_project_id TO space_id;
      DROP INDEX idx_goal_project;
      CREATE INDEX idx_goal_space ON goal(space_id);
      CREATE INDEX idx_space_project_native ON space_project(environment_id, project_id);
      -- Retain original authority for a pending effect across membership changes and restarts.
      ALTER TABLE effect_row ADD COLUMN space_id TEXT;
      UPDATE effect_row
        SET space_id = coalesce(
          (SELECT space_id FROM action WHERE action.id = effect_row.action_id),
          (SELECT space_id FROM wake WHERE wake.id = effect_row.wake_id)
        );
      UPDATE action SET dedupe_key = 'effect:' || space_id || ':' || payload_digest
        WHERE source = 'orchestrator' AND space_id IS NOT NULL AND dedupe_key = 'effect:' || payload_digest;
      ALTER TABLE space ADD COLUMN description TEXT NOT NULL DEFAULT '';
      ALTER TABLE space ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE space ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE space ADD COLUMN icon_json TEXT;
      ALTER TABLE space ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
      WITH ordered AS (
        SELECT id, ROW_NUMBER() OVER (ORDER BY created_at, rowid) - 1 AS position FROM space
      )
      UPDATE space SET position = ordered.position, updated_at = created_at
      FROM ordered WHERE space.id = ordered.id;
      CREATE TABLE space_image (
        space_id TEXT PRIMARY KEY REFERENCES space(id) ON DELETE CASCADE,
        digest TEXT NOT NULL,
        png BLOB NOT NULL
      );

      -- Keep widget IDs stable so existing placements and configuration survive.
      UPDATE widget SET slug = 'by_space' WHERE kind = 'builtin' AND slug = 'by_project';
      UPDATE activity SET subject_type = 'space' WHERE subject_type = 'project';
      UPDATE activity SET verb = 'space.' || substr(verb, 9) WHERE verb GLOB 'project.*';

      -- Never replay a v1 response into a v2 client. Keep idempotency receipts for retries.
      UPDATE client_mutation SET
        mutation_id = replace(mutation_id, char(31) || 'echo.projects.', char(31) || 'echo.spaces.'),
        method = replace(method, 'echo.projects.', 'echo.spaces.'),
        response_json = 'null';
      UPDATE schema_meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'revision';
    `,
    migrateDocuments: migrateSpaceDocuments,
  },
  commandVerificationMigration,
  workerModelMigration,
  {
    version: 8,
    name: "008_pending_wakes",
    sql: `
      ALTER TABLE action ADD COLUMN proposal_json TEXT;
      CREATE TABLE pending_wake (
        id TEXT PRIMARY KEY,
        space_id TEXT NOT NULL REFERENCES space(id) ON DELETE CASCADE,
        reason TEXT NOT NULL,
        events_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX fleet_worker_results ON fleet_event(environment_id,thread_id) WHERE type='run_settled';
      CREATE INDEX pending_wake_space ON pending_wake(space_id, created_at);
    `,
  },
  rootScopeMigration,
  {
    version: 10,
    name: "010_widget_appearance",
    sql: "ALTER TABLE widget ADD COLUMN appearance_json TEXT;",
  },
  {
    version: 11,
    name: "011_thread_assignment",
    sql: `
      CREATE TABLE thread_assignment (
        environment_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        space_id TEXT REFERENCES space(id) ON DELETE SET NULL,
        source TEXT NOT NULL CHECK (source IN ('migration','discovery','bind','move','worker')),
        revision INTEGER NOT NULL,
        PRIMARY KEY (environment_id, thread_id)
      ) WITHOUT ROWID;
      CREATE INDEX idx_thread_assignment_space ON thread_assignment(space_id);
      -- Reject a delayed approval even if a thread has moved away and back.
      ALTER TABLE action ADD COLUMN created_revision INTEGER NOT NULL DEFAULT 0;
      -- Scope historical receipts with the same tuple encoding as new observations.
      -- Use the stored IDs rather than splitting them on a character they can contain.
      UPDATE fleet_event SET dedupe_key =
        type || ':' || json_array(environment_id, thread_id) ||
        substr(dedupe_key, length(type || ':' || environment_id || ':' || thread_id) + 1)
      WHERE thread_id IS NOT NULL AND instr(dedupe_key, type || ':' || environment_id || ':' || thread_id || ':') = 1;
      UPDATE action SET dedupe_key =
        substr(dedupe_key, 1, instr(dedupe_key, ':')) || json_array(environment_id, thread_id) ||
        substr(dedupe_key, instr(dedupe_key, ':') + length(environment_id || ':' || thread_id) + 1)
      WHERE substr(dedupe_key, 1, instr(dedupe_key, ':')) IN ('t3_request:', 't3_workflow:', 'failed:', 'review:')
        AND instr(substr(dedupe_key, instr(dedupe_key, ':') + 1), environment_id || ':' || thread_id || ':') = 1;
      UPDATE schema_meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'revision';
      -- Management was the only explicit assignment in v10. Even NULL is a known choice.
      INSERT INTO thread_assignment
        SELECT environment_id, thread_id, space_id, 'migration',
          (SELECT value FROM schema_meta WHERE key = 'revision')
        FROM managed_thread;
      -- A confirmed work link is stronger than a Project association. Conflicting
      -- work owners stay outside Spaces. Proof is never a steering relationship.
      INSERT OR IGNORE INTO thread_assignment
        SELECT l.environment_id, l.thread_id,
          CASE WHEN COUNT(DISTINCT g.space_id) = 1 THEN MIN(g.space_id) END,
          'migration', (SELECT value FROM schema_meta WHERE key = 'revision')
        FROM thread_link l
        JOIN goal_check c ON c.id = l.check_id JOIN goal g ON g.id = c.goal_id
        WHERE l.role = 'works_for' AND l.status = 'linked'
        GROUP BY l.environment_id, l.thread_id;

      -- Native data is not in this database. Before any new membership changes,
      -- preserve the eligible defaults for old threads on machines still offline.
      CREATE TABLE thread_assignment_baseline (
        environment_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        space_id TEXT REFERENCES space(id) ON DELETE SET NULL,
        PRIMARY KEY (environment_id, project_id)
      ) WITHOUT ROWID;
      INSERT INTO thread_assignment_baseline
        SELECT p.environment_id, p.project_id,
          CASE WHEN COUNT(*) = 1 THEN MIN(p.space_id) END
        FROM space_project p JOIN space s ON s.id = p.space_id AND s.status = 'active'
        GROUP BY p.environment_id, p.project_id;
      INSERT INTO schema_meta (key, value)
        SELECT 'thread_assignment_cutover', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        FROM schema_meta WHERE key = 'revision';
    `,
  },
  {
    version: 12,
    name: "012_board_widget_layout",
    sql: `ALTER TABLE board_widget ADD COLUMN layout_json TEXT;`,
  },
  workerActionTitleMigration,
  {
    version: 14,
    name: "014_worker_inbox",
    sql: `
      CREATE TABLE worker_result (
        id TEXT PRIMARY KEY REFERENCES fleet_event(id) ON DELETE CASCADE,
        space_id TEXT NOT NULL REFERENCES space(id) ON DELETE CASCADE,
        environment_id TEXT NOT NULL, thread_id TEXT NOT NULL, run_id TEXT NOT NULL,
        assignment_revision INTEGER NOT NULL, received_at TEXT NOT NULL,
        report_json TEXT NOT NULL, items_json TEXT NOT NULL,
        wake_id TEXT, attempts INTEGER NOT NULL DEFAULT 0, handled_at TEXT,
        UNIQUE(environment_id,thread_id,run_id)
      );
      CREATE INDEX worker_result_pending ON worker_result(space_id,received_at) WHERE handled_at IS NULL;
      CREATE INDEX worker_result_history ON worker_result(space_id,received_at DESC);
      CREATE TABLE root_route (
        id TEXT PRIMARY KEY, space_id TEXT NOT NULL REFERENCES space(id) ON DELETE CASCADE,
        message TEXT NOT NULL, created_at TEXT NOT NULL, wake_id TEXT, attempts INTEGER NOT NULL DEFAULT 0,
        outcome TEXT, completed_at TEXT, return_wake_id TEXT, returned_at TEXT
      );
      CREATE INDEX root_route_pending ON root_route(space_id) WHERE returned_at IS NULL;
      CREATE TABLE goal_consent (
        goal_id TEXT PRIMARY KEY REFERENCES goal(id) ON DELETE CASCADE, checks_json TEXT NOT NULL
      );
      CREATE TABLE worker_operation (
        id TEXT PRIMARY KEY, space_id TEXT NOT NULL REFERENCES space(id) ON DELETE CASCADE,
        tool TEXT NOT NULL, wake_id TEXT, created_at TEXT NOT NULL, effect_id TEXT,
        state TEXT NOT NULL, response_json TEXT, finished_at TEXT
      );
      CREATE INDEX worker_operation_pending ON worker_operation(state) WHERE finished_at IS NULL;
      -- Alpha 7 marked only events attached to a wake as processed. Do not replay old
      -- requests or cancelled runs. Native reconciliation refreshes the current requests.
      UPDATE fleet_event SET processed_at = observed_at WHERE processed_at IS NULL;
      -- Revisit the most recent managed result in the upgrade window. Never reuse
      -- a previous owner's result or send it to the new Space.
      UPDATE fleet_event SET processed_at = NULL WHERE id IN (
        SELECT f.id FROM fleet_event f JOIN managed_thread m USING(environment_id,thread_id)
          JOIN thread_assignment a USING(environment_id,thread_id)
        WHERE m.managed=1 AND m.space_id=a.space_id AND a.source!='move'
          AND f.type='run_settled' AND json_extract(f.payload_json,'$.status') IN ('completed','failed')
          AND julianday(f.observed_at)>=julianday('now','-7 days')
          AND f.rowid=(SELECT max(e.rowid) FROM fleet_event e WHERE e.type='run_settled'
            AND e.environment_id=f.environment_id AND e.thread_id=f.thread_id)
      );
    `,
  },
  workerCaptureMigration,
  workerDeliveryMigration,
  workerRecoveryMigration,
  {
    version: 18,
    name: "018_space_file_access",
    sql: `
      CREATE TABLE space_file_access (
        space_id TEXT NOT NULL, environment_id TEXT NOT NULL, project_id TEXT NOT NULL,
        workspace_root TEXT, project_created_at TEXT, policy TEXT NOT NULL, revision TEXT NOT NULL,
        PRIMARY KEY (space_id, environment_id, project_id),
        FOREIGN KEY (space_id, environment_id, project_id)
          REFERENCES space_project(space_id, environment_id, project_id) ON DELETE CASCADE
      );
    `,
  },
  {
    version: 19,
    name: "019_space_file_access_default",
    sql: `
      ALTER TABLE space_file_access ADD COLUMN explicit INTEGER NOT NULL DEFAULT 1;
      -- Older links predate the policy table. Assign each a revision now so a
      -- first read can pin the folder without invalidating an open access editor.
      INSERT INTO space_file_access (space_id, environment_id, project_id, policy, revision)
        SELECT space_id, environment_id, project_id,
               '{"wholeProject":false,"locations":[]}', 'access_' || lower(hex(randomblob(16)))
        FROM space_project WHERE true
        ON CONFLICT(space_id, environment_id, project_id) DO NOTHING;

      -- Only the exact placeholder written on link qualifies. An explicit Off
      -- used the same representation but also recorded an edit for that link.
      -- Read the ledger once. An unlink and relink starts a fresh policy.
      WITH edited_links AS MATERIALIZED (
        SELECT subject_id AS space_id,
               json_extract(detail_json, '$.environmentId') AS environment_id,
               json_extract(detail_json, '$.projectId') AS project_id
        FROM activity
        WHERE verb IN ('space.file_access_updated', 'space.member_added')
          AND subject_type = 'space' AND json_valid(detail_json)
        GROUP BY space_id, environment_id, project_id
        HAVING MAX(CASE WHEN verb = 'space.file_access_updated' THEN rowid ELSE 0 END)
             > MAX(CASE WHEN verb = 'space.member_added' THEN rowid ELSE 0 END)
      )
      UPDATE space_file_access
      SET explicit = 0, policy = '{"wholeProject":true,"locations":[]}'
      WHERE workspace_root IS NULL AND project_created_at IS NULL
         AND policy = '{"wholeProject":false,"locations":[]}'
         AND NOT EXISTS (
           SELECT 1 FROM edited_links e
           WHERE e.space_id = space_file_access.space_id
             AND e.environment_id = space_file_access.environment_id
             AND e.project_id = space_file_access.project_id
         );
      UPDATE space_file_access
      SET policy = '{"wholeProject":false,"locations":[]}'
      WHERE json_valid(policy) = 0;
    `,
  },
  budgetDefaultsMigration,
  {
    version: 21,
    name: "021_model_overrides_and_wake_usage",
    sql: `
      ALTER TABLE space_policy ADD COLUMN review_model_selection_json TEXT;
      ALTER TABLE space_policy ADD COLUMN action_model_selection_json TEXT;
      CREATE INDEX wake_charged_by_scope ON wake(space_id, created_at DESC)
        WHERE status != 'skipped';
    `,
  },
  {
    version: 22,
    name: "022_worker_recovery_receipt",
    sql: `
      CREATE TABLE worker_recovery_receipt (
        action_id TEXT PRIMARY KEY REFERENCES action(id) ON DELETE CASCADE,
        version TEXT NOT NULL,
        reports_json TEXT NOT NULL
      );
      -- Keep only pointers to excluded reports. Renewed access must never
      -- apply a decision that did not cover them.
      CREATE TABLE worker_recovery_hold (
        action_id TEXT NOT NULL REFERENCES action(id) ON DELETE CASCADE,
        result_id TEXT NOT NULL REFERENCES worker_result(id) ON DELETE CASCADE,
        PRIMARY KEY (action_id, result_id)
      ) WITHOUT ROWID;
      -- Current membership is authoritative. Even closed previews can expose
      -- titles, excerpts and obsolete counts after a transfer or revocation.
      CREATE TEMP TABLE recovery_previews AS
        SELECT id, ask, summary, evidence_json FROM action
        WHERE source='engine' AND dedupe_key GLOB 'worker-recovery:*';
      WITH replacement(title, detail) AS (VALUES (
        'Review unfinished worker reports?',
        'The Orchestrator left work unassigned after reviewing worker reports.'
      ))
      UPDATE action SET ask=title, summary=detail, evidence_json='[]',
        environment_id=NULL, thread_id=NULL, check_id=NULL, source_ref=NULL
        FROM replacement WHERE id IN (SELECT id FROM recovery_previews)
          AND (ask<>title OR summary<>detail OR evidence_json<>'[]' OR environment_id IS NOT NULL
            OR thread_id IS NOT NULL OR check_id IS NOT NULL OR source_ref IS NOT NULL);
      UPDATE schema_meta SET value=CAST(value AS INTEGER)+1
        WHERE key='revision' AND changes()>0;

      -- Retain the mutation keys so replay cannot execute a saved decision twice.
      UPDATE client_mutation SET response_json='null'
        WHERE method GLOB 'echo.actions.*' AND json_valid(response_json)
          AND json_extract(response_json,'$.id') IN (SELECT id FROM recovery_previews);

      -- Custom widgets can retain just the excerpt or title, without an Action ID.
      CREATE TEMP TABLE recovery_snapshot_terms (value TEXT PRIMARY KEY) WITHOUT ROWID;
      INSERT OR IGNORE INTO recovery_snapshot_terms
        SELECT id FROM recovery_previews UNION ALL
        SELECT ask FROM recovery_previews WHERE ask<>'' UNION ALL
        SELECT summary FROM recovery_previews WHERE summary<>'' UNION ALL
        SELECT atom FROM recovery_previews, json_tree(CASE WHEN json_valid(evidence_json) THEN evidence_json END)
          WHERE key IN ('title','markdown') AND type='text' AND atom<>'';
      DELETE FROM widget_snapshot WHERE EXISTS (SELECT 1 FROM recovery_previews) AND (
        EXISTS (SELECT 1 FROM json_tree(CASE WHEN json_valid(data_json) THEN data_json END)
          WHERE atom IN (SELECT value FROM recovery_snapshot_terms)) OR
        EXISTS (SELECT 1 FROM json_tree(CASE WHEN json_valid(tree_json) THEN tree_json END)
          WHERE atom IN (SELECT value FROM recovery_snapshot_terms))
      );
      DROP TABLE recovery_snapshot_terms;
      DROP TABLE recovery_previews;
    `,
  },
  {
    version: 23,
    name: "023_worker_launch_and_review_identity",
    sql: `
      ALTER TABLE worker_operation ADD COLUMN project_request_json TEXT;
      CREATE UNIQUE INDEX worker_operation_effect
        ON worker_operation(effect_id) WHERE effect_id IS NOT NULL;
      ALTER TABLE action ADD COLUMN review_revision INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 24,
    name: "024_delivery_plans",
    sql: `
      ALTER TABLE action ADD COLUMN conversation_locale TEXT;
      CREATE TABLE conversation_language(scope TEXT PRIMARY KEY, locale TEXT NOT NULL);
      CREATE TABLE worker_dispatch_attempt (
        effect_id TEXT PRIMARY KEY, target_revision TEXT, thread_id TEXT, attempted_at TEXT NOT NULL
      );
      CREATE TABLE plan_step (
        space_id TEXT NOT NULL, request_id TEXT NOT NULL, step_id TEXT NOT NULL,
        spec_json TEXT NOT NULL, digest TEXT NOT NULL, status TEXT NOT NULL,
        route TEXT, reference TEXT, detail TEXT, updated_at TEXT NOT NULL,
        PRIMARY KEY(space_id, request_id, step_id)
      );
      CREATE TABLE plan_attempt (
        id INTEGER PRIMARY KEY, space_id TEXT NOT NULL, request_id TEXT NOT NULL, step_id TEXT NOT NULL,
        digest TEXT NOT NULL, route TEXT NOT NULL, actor TEXT NOT NULL, status TEXT NOT NULL,
        reference TEXT, started_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX delivery_attempts_by_step ON plan_attempt(space_id, request_id, step_id, id);
      CREATE UNIQUE INDEX verified_delivery_reference ON plan_step(space_id,reference)
        WHERE reference IS NOT NULL AND status = 'verified';
    `,
  },
];

export const LATEST_SCHEMA_VERSION = ECHO_MIGRATIONS[ECHO_MIGRATIONS.length - 1]!.version;
