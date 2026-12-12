import type { EchoMigration } from "./migrations.ts";

/** Change only Echo-owned identifiers. A user can name a Space, board or widget "Home". */
export const rootScopeMigration: EchoMigration = {
  version: 9,
  name: "009_root_scope",
  sql: `
    UPDATE echo_meta SET key = 'root_orchestrator_thread_id' WHERE key = 'home_orchestrator_thread_id';
    UPDATE echo_meta SET key = 'root_orchestrator_profile' WHERE key = 'home_orchestrator_profile';

    -- Both sides of the placement FK move together inside the schema transaction.
    PRAGMA defer_foreign_keys = ON;
    UPDATE board SET id = 'board_root_default' WHERE id = 'board_home_default' AND space_id IS NULL;
    UPDATE board_widget SET board_id = 'board_root_default' WHERE board_id = 'board_home_default';
    UPDATE board_widget SET id = 'bw_root_' || substr(id, 9)
      WHERE board_id = 'board_root_default' AND id GLOB 'bw_home_*';
    UPDATE widget SET pending_board_id = 'board_root_default' WHERE pending_board_id = 'board_home_default';

    UPDATE activity SET actor = 'orchestrator:root' WHERE actor = 'orchestrator:home';
    UPDATE activity SET subject_id = CASE
      WHEN subject_type = 'board' AND subject_id = 'board_home_default' THEN 'board_root_default'
      WHEN subject_type = 'boards' AND subject_id = 'home' THEN 'root'
      WHEN subject_type = 'board_widget' AND subject_id GLOB 'bw_home_*' THEN 'bw_root_' || substr(subject_id, 9)
      WHEN subject_type = 'meta' AND subject_id IN ('home_orchestrator_thread_id','home_orchestrator_profile')
        THEN 'root' || substr(subject_id, 5)
      ELSE subject_id END
      WHERE subject_type IN ('board','boards','board_widget','meta');
    UPDATE activity SET detail_json = json_set(detail_json, '$.key', subject_id)
      WHERE subject_type = 'meta' AND subject_id IN ('root_orchestrator_thread_id','root_orchestrator_profile')
        AND verb = 'meta.updated';
    UPDATE activity SET detail_json = json_set(detail_json, '$.boardId', 'board_root_default')
      WHERE subject_type = 'board_widget' AND json_extract(detail_json, '$.boardId') = 'board_home_default';

    UPDATE wake SET reason = 'Routed from Root:' || substr(reason, length('Routed from Home orchestrator:') + 1)
      WHERE reason GLOB 'Routed from Home orchestrator:*';
    UPDATE pending_wake SET reason = 'Routed from Root:' || substr(reason, length('Routed from Home orchestrator:') + 1)
      WHERE reason GLOB 'Routed from Home orchestrator:*';

    -- Keep idempotency receipts, but do not return pre-upgrade board IDs and scope keys.
    UPDATE client_mutation SET response_json = 'null';
    UPDATE schema_meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'revision';
    -- Fresh databases only receive a revision after this transaction. Existing ones
    -- finish the native Project move on Master startup, including after offline upgrades.
    INSERT INTO schema_meta (key, value)
      SELECT 'root_workspace_pending', '1' FROM schema_meta WHERE key = 'revision';
  `,
};
