import {
  DEFAULT_SPACE_BUDGETS,
  LEGACY_DEFAULT_REVIEW_MAX_ROUNDS,
  LEGACY_DEFAULT_SPACE_BUDGETS,
  type SpaceBudgets,
} from "@echo/contracts";
import type { DatabaseSync } from "node:sqlite";
import type { EchoMigration } from "./migrations.ts";

const validLimit = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : null;

export function normalizeStoredBudgets(raw: unknown): SpaceBudgets {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_SPACE_BUDGETS };
  }
  const record = raw as Record<string, unknown>;
  const tokenBudget = validLimit(record.dailyTokenBudget);
  return {
    orchestratorRunsPerHour: validLimit(record.orchestratorRunsPerHour),
    orchestratorRunsPerDay: validLimit(record.orchestratorRunsPerDay),
    maxAutoFollowUpsWithoutProgress: validLimit(record.maxAutoFollowUpsWithoutProgress),
    maxToolCallsPerRun: validLimit(record.maxToolCallsPerRun),
    ...(tokenBudget === null ? {} : { dailyTokenBudget: tokenBudget }),
  };
}

function isLegacyDefaultSpaceBudgets(budgets: SpaceBudgets): boolean {
  return (
    budgets.orchestratorRunsPerHour === LEGACY_DEFAULT_SPACE_BUDGETS.orchestratorRunsPerHour &&
    budgets.orchestratorRunsPerDay === LEGACY_DEFAULT_SPACE_BUDGETS.orchestratorRunsPerDay &&
    budgets.maxAutoFollowUpsWithoutProgress ===
      LEGACY_DEFAULT_SPACE_BUDGETS.maxAutoFollowUpsWithoutProgress &&
    budgets.maxToolCallsPerRun === LEGACY_DEFAULT_SPACE_BUDGETS.maxToolCallsPerRun &&
    (budgets.dailyTokenBudget === undefined || budgets.dailyTokenBudget === null)
  );
}

function explicitPolicySettings(db: DatabaseSync) {
  const budgets = new Set<string>();
  const reviewMaxRounds = new Set<string>();
  // The activity ledger is indexed by time. Scan it once for all Spaces.
  const rows = db
    .prepare(
      `SELECT subject_id, detail_json FROM activity
       WHERE verb = 'policy.updated' AND subject_type = 'policy'`,
    )
    .iterate();
  for (const row of rows) {
    try {
      const detail: unknown = JSON.parse(String(row.detail_json));
      if (!detail || typeof detail !== "object" || Array.isArray(detail)) continue;
      const spaceId = String(row.subject_id);
      if (Object.hasOwn(detail, "budgets")) budgets.add(spaceId);
      if (Object.hasOwn(detail, "reviewMaxRounds")) reviewMaxRounds.add(spaceId);
    } catch {
      // Ignore malformed historical activity JSON.
    }
  }
  return { budgets, reviewMaxRounds };
}

export const budgetDefaultsMigration: EchoMigration = {
  version: 20,
  name: "020_optional_budgets",
  sql: `
    CREATE TABLE space_policy_next (
      space_id TEXT PRIMARY KEY REFERENCES space(id) ON DELETE CASCADE,
      handle_small_things INTEGER NOT NULL DEFAULT 1,
      review_enabled INTEGER NOT NULL DEFAULT 1,
      review_max_rounds INTEGER DEFAULT NULL,
      landing_mode TEXT NOT NULL DEFAULT 'ask',
      landing_branches_json TEXT NOT NULL DEFAULT '[]',
      protected_branches_json TEXT NOT NULL DEFAULT '["main","master","production"]',
      thread_runtime_mode TEXT NOT NULL DEFAULT 'auto',
      machines_json TEXT NOT NULL DEFAULT '[]',
      orchestrator_profile_json TEXT NOT NULL,
      budgets_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      worker_model_selection_json TEXT
    );
    INSERT INTO space_policy_next (
      space_id, handle_small_things, review_enabled, review_max_rounds,
      landing_mode, landing_branches_json, protected_branches_json, thread_runtime_mode,
      machines_json, orchestrator_profile_json, budgets_json, updated_at, worker_model_selection_json
    )
    SELECT
      space_id, handle_small_things, review_enabled, review_max_rounds,
      landing_mode, landing_branches_json, protected_branches_json, thread_runtime_mode,
      machines_json, orchestrator_profile_json, budgets_json, updated_at, worker_model_selection_json
    FROM space_policy;
    DROP TABLE space_policy;
    ALTER TABLE space_policy_next RENAME TO space_policy;
  `,
  migrateDocuments(db) {
    const rows = db
      .prepare("SELECT space_id, review_max_rounds, budgets_json FROM space_policy")
      .all() as Array<{
      readonly space_id: string;
      readonly review_max_rounds: number | null;
      readonly budgets_json: string;
    }>;
    const update = db.prepare(
      "UPDATE space_policy SET review_max_rounds = ?, budgets_json = ? WHERE space_id = ?",
    );
    const explicit = explicitPolicySettings(db);
    let changed = false;
    for (const row of rows) {
      const spaceId = String(row.space_id);
      const currentRounds =
        row.review_max_rounds === null || row.review_max_rounds === undefined
          ? null
          : Number(row.review_max_rounds);
      const nextRounds =
        currentRounds === LEGACY_DEFAULT_REVIEW_MAX_ROUNDS && !explicit.reviewMaxRounds.has(spaceId)
          ? null
          : validLimit(currentRounds);

      let parsedBudgets: unknown = null;
      try {
        parsedBudgets = JSON.parse(String(row.budgets_json));
      } catch {
        parsedBudgets = null;
      }
      const normalizedBudgets = normalizeStoredBudgets(parsedBudgets);
      const nextBudgets =
        isLegacyDefaultSpaceBudgets(normalizedBudgets) && !explicit.budgets.has(spaceId)
          ? { ...DEFAULT_SPACE_BUDGETS }
          : normalizedBudgets;
      const nextBudgetsJson = JSON.stringify(nextBudgets);

      if (nextRounds !== currentRounds || nextBudgetsJson !== String(row.budgets_json)) {
        update.run(nextRounds, nextBudgetsJson, spaceId);
        changed = true;
      }
    }
    if (changed) {
      db.exec("UPDATE schema_meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'revision'");
    }
  },
};
