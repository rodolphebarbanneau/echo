export interface EchoMigration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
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
];

export const LATEST_SCHEMA_VERSION = ECHO_MIGRATIONS[ECHO_MIGRATIONS.length - 1]!.version;
