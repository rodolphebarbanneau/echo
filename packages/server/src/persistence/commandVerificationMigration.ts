import type { EchoMigration } from "./migrations.ts";

/**
 * Historical checks used a single shell string. Preserve it verbatim, but do not
 * guess an argv, trust an old exit status, or run it with the new quoting rules
 * until a terminal operator has reviewed it. User attestations remain valid.
 */
export const commandVerificationMigration: EchoMigration = {
  version: 6,
  name: "006_command_verification",
  sql: `
    ALTER TABLE goal_check ADD COLUMN last_command_result_json TEXT;

    UPDATE goal SET status = 'active', achieved_at = NULL
      WHERE close_mode = 'all_checks' AND status = 'achieved' AND EXISTS (
        SELECT 1 FROM goal_check c WHERE c.goal_id = goal.id AND c.status = 'active'
          AND c.verifier_kind = 'command' AND c.met = 1 AND c.proof_kind = 'verifier'
      );

    UPDATE goal_check SET met = 0, proof_kind = NULL, proof_text = NULL, proof_by = NULL, proof_at = NULL
      WHERE verifier_kind = 'command' AND proof_kind = 'verifier';
    UPDATE goal_check SET verifier_approval_digest = NULL, last_verified_at = NULL,
      verifier_config_json = json_set(verifier_config_json, '$.mode', 'shell')
      WHERE verifier_kind = 'command';

    UPDATE action SET status = 'expired', snoozed_until = NULL,
      resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE source = 'engine' AND status IN ('open', 'snoozed')
        AND dedupe_key = 'verifier_ready:' || check_id
        AND check_id IN (SELECT id FROM goal_check WHERE verifier_kind = 'command');

    -- Keep idempotency receipts, but never replay old command approvals or pre-migration checks.
    UPDATE client_mutation SET response_json = 'null' WHERE method GLOB 'echo.checks.*';
    UPDATE schema_meta SET value = CAST(value AS INTEGER) + 1
      WHERE key = 'revision' AND EXISTS (SELECT 1 FROM goal_check WHERE verifier_kind = 'command');
  `,
};
