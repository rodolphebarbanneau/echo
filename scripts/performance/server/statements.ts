import type { DatabaseSync } from "node:sqlite";

/** Prepare once per seed transaction and reuse for every synthetic workspace. */
export function prepareInserts(db: DatabaseSync) {
  return {
    insertSpace: db.prepare(
      `INSERT INTO space (id, name, color, description, pinned, position, status, orchestrator_thread_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
    ),
    insertPolicy: db.prepare(
      `INSERT INTO space_policy (
        space_id, handle_small_things, review_enabled, review_max_rounds,
        landing_mode, landing_branches_json, protected_branches_json, thread_runtime_mode,
        machines_json, orchestrator_profile_json, worker_model_selection_json, budgets_json, updated_at
      ) VALUES (?, 1, 1, 3, 'ask', '[]', '["main","master","production"]', 'auto', '[]', ?, NULL, ?, ?)`,
    ),
    insertMember: db.prepare(
      `INSERT INTO space_project (space_id, environment_id, project_id, added_at) VALUES (?, ?, ?, ?)`,
    ),
    insertRule: db.prepare(
      `INSERT INTO learned_rule (id, space_id, text, enabled, source_action_id, created_at) VALUES (?, ?, ?, 1, NULL, ?)`,
    ),
    insertGoal: db.prepare(
      `INSERT INTO goal (id, space_id, title, due_at, close_mode, status, loop_enabled, loop_schedule, created_at, achieved_at)
       VALUES (?, ?, ?, NULL, 'all_checks', 'active', 0, NULL, ?, NULL)`,
    ),
    insertCheck: db.prepare(
      `INSERT INTO goal_check (
        id, goal_id, text, position, status, decider, verifier_kind, verifier_config_json,
        verifier_approval_digest, expected_proof, met, held_open
      ) VALUES (?, ?, ?, ?, 'active', ?, ?, ?, NULL, NULL, 0, 0)`,
    ),
    insertBoard: db.prepare(
      `INSERT INTO board (id, space_id, slug, title, position) VALUES (?, ?, 'board', 'Board', 0)`,
    ),
    insertBoardWidget: db.prepare(
      `INSERT INTO board_widget (id, board_id, widget_id, size, position, hidden, config_json)
       VALUES (?, ?, ?, 's', ?, 0, ?)`,
    ),
    insertAssignment: db.prepare(
      `INSERT INTO thread_assignment (environment_id, thread_id, space_id, source, revision)
       VALUES (?, ?, ?, ?, ?)`,
    ),
    insertManaged: db.prepare(
      `INSERT INTO managed_thread (environment_id, thread_id, space_id, launched_by_echo, managed, purpose, auto_follow_ups, review_round)
       VALUES (?, ?, ?, 1, 1, 'work', 0, 0)`,
    ),
    insertLink: db.prepare(
      `INSERT INTO thread_link (id, check_id, environment_id, thread_id, role, status, created_by, created_at)
       VALUES (?, ?, ?, ?, 'works_for', 'linked', 'user', ?)`,
    ),
    insertBoundary: db.prepare(
      `INSERT INTO worker_capture_boundary (environment_id, thread_id, assignment_revision, space_id, created_at, from_start, adopt_run_id)
       VALUES (?, ?, ?, ?, ?, 1, ?)`,
    ),
    insertCapture: db.prepare(
      `INSERT INTO worker_capture (
        environment_id, thread_id, run_id, space_id, assignment_revision, role,
        project_id, ordinal, native_status, completed_at, observed_at, capture_state,
        event_id, source_digest, source_revision, attempts, retry_at, shell_revision
      ) VALUES (?, ?, ?, ?, ?, 'work', ?, 1, 'completed', ?, ?, 'complete', ?, ?, 1, 0, 0, ?)`,
    ),
    insertAction: db.prepare(
      `INSERT INTO action (
        id, space_id, check_id, environment_id, thread_id, source, source_ref, dedupe_key,
        kind, rank, ask, summary, options_json, steps_json, recommendation_json, evidence_json,
        effect_json, payload_digest, status, snoozed_until, resolved_by, resolution_json,
        undo_json, created_at, resolved_at, created_revision
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, NULL, ?, ?, NULL, NULL, NULL, ?, ?, ?)`,
    ),
    insertFleetEvent: db.prepare(
      `INSERT INTO fleet_event (id, environment_id, thread_id, run_id, type, payload_json, dedupe_key, observed_at, processed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    insertWorkerResult: db.prepare(
      `INSERT INTO worker_result (
        id, space_id, environment_id, thread_id, run_id, assignment_revision, received_at,
        report_json, items_json, wake_id, attempts, handled_at, revision, source_event_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, 1, ?)`,
    ),
    insertWorkerJob: db.prepare(
      `INSERT INTO worker_job (kind, source_id, space_id, owner_revision, state, attempts, generation, due_at)
       VALUES (?, ?, ?, ?, ?, 0, 0, ?)`,
    ),
    insertWake: db.prepare(
      `INSERT INTO wake (id, space_id, reason, events_json, status, orchestrator_thread_id, run_id, tool_calls, created_at, settled_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 2, ?, ?)`,
    ),
    insertPendingWake: db.prepare(
      `INSERT INTO pending_wake (id, space_id, reason, events_json, created_at) VALUES (?, ?, ?, ?, ?)`,
    ),
    insertEffect: db.prepare(
      `INSERT INTO effect_row (
        id, action_id, wake_id, effect_class, kind, payload_json, payload_digest,
        gate_verdict, gate_reason, status, t3_command_id, attempts, created_at, finished_at, space_id
      ) VALUES (?, NULL, NULL, 'reversible', 'send_message', ?, ?, 'allow', 'bench', 'done', ?, 1, ?, ?, ?)`,
    ),
    insertActivity: db.prepare(
      `INSERT INTO activity (id, at, actor, verb, subject_type, subject_id, detail_json)
       VALUES (?, ?, 'system:bench', ?, ?, ?, ?)`,
    ),
    insertMutation: db.prepare(
      `INSERT INTO client_mutation (mutation_id, method, response_json, created_at) VALUES (?, ?, '{}', ?)`,
    ),
  };
}
