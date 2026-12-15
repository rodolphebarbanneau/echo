// oxlint-disable effecttsgo/node-builtin-import -- The migration test manages isolated temporary SQLite files synchronously.
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_SPACE_BUDGETS,
  EchoSnapshot,
  LEGACY_DEFAULT_REVIEW_MAX_ROUNDS,
  LEGACY_DEFAULT_SPACE_BUDGETS,
  type SpaceId,
} from "@echo/contracts";
import * as Schema from "effect/Schema";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import { ECHO_MIGRATIONS, LATEST_SCHEMA_VERSION } from "./migrations.ts";
import { OrchestrationDatabase } from "./OrchestrationDatabase.ts";
import { OrchestrationStore } from "./OrchestrationStore.ts";

const decodeSnapshot = Schema.decodeSync(EchoSnapshot);
const date = "2026-08-01T10:00:00.000Z";
const mixedLimits = {
  ...LEGACY_DEFAULT_SPACE_BUDGETS,
  orchestratorRunsPerHour: 240,
  orchestratorRunsPerDay: 2000,
};
const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function createV19Db(): string {
  const dir = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-budget-migration-"));
  cleanups.push(() => Fs.rmSync(dir, { recursive: true, force: true }));
  const file = Path.join(dir, "echo.sqlite");
  const db = new DatabaseSync(file);
  try {
    for (const migration of ECHO_MIGRATIONS.filter((m) => m.version <= 19)) {
      db.exec(migration.sql);
      migration.migrateDocuments?.(db);
    }
    db.exec(`
      INSERT INTO schema_meta VALUES ('schema_version','19'),('revision','50');
      INSERT INTO space (id,name,color,description,position,created_at,updated_at) VALUES
        ('space_default','Default Space','#111','',0,'${date}','${date}'),
        ('space_other_edit','Non-budget Edits','#222','',1,'${date}','${date}'),
        ('space_custom','Custom Budgets','#333','',2,'${date}','${date}'),
        ('space_explicit_legacy','Explicit Legacy','#444','',3,'${date}','${date}'),
        ('space_rounds_only','Custom Rounds Only','#555','',4,'${date}','${date}'),
        ('space_token_cap','Token Cap Only','#666','',5,'${date}','${date}'),
        ('space_saved_rounds','Saved Rounds','#777','',6,'${date}','${date}'),
        ('space_saved_budgets','Saved Budgets','#888','',7,'${date}','${date}'),
        ('space_mixed','Mixed limits','#999','',8,'${date}','${date}');
    `);
    const legacyJson = JSON.stringify(LEGACY_DEFAULT_SPACE_BUDGETS);
    const insertPolicy = db.prepare(`
      INSERT INTO space_policy (
        space_id, handle_small_things, review_enabled, review_max_rounds,
        landing_mode, landing_branches_json, protected_branches_json, thread_runtime_mode,
        machines_json, orchestrator_profile_json, worker_model_selection_json, budgets_json, updated_at
      ) VALUES (?, 1, 1, ?, 'ask', '[]', '["main"]', 'auto', '[]', '{"provider":"","model":""}', NULL, ?, '${date}')
    `);
    insertPolicy.run("space_mixed", LEGACY_DEFAULT_REVIEW_MAX_ROUNDS, JSON.stringify(mixedLimits));
    insertPolicy.run("space_default", LEGACY_DEFAULT_REVIEW_MAX_ROUNDS, legacyJson);
    insertPolicy.run("space_other_edit", LEGACY_DEFAULT_REVIEW_MAX_ROUNDS, legacyJson);
    insertPolicy.run(
      "space_custom",
      5,
      JSON.stringify({
        orchestratorRunsPerHour: 12,
        orchestratorRunsPerDay: 500,
        maxAutoFollowUpsWithoutProgress: 3,
        maxToolCallsPerRun: 40,
      }),
    );
    insertPolicy.run("space_explicit_legacy", LEGACY_DEFAULT_REVIEW_MAX_ROUNDS, legacyJson);
    insertPolicy.run("space_saved_rounds", LEGACY_DEFAULT_REVIEW_MAX_ROUNDS, legacyJson);
    insertPolicy.run("space_saved_budgets", LEGACY_DEFAULT_REVIEW_MAX_ROUNDS, legacyJson);
    insertPolicy.run("space_rounds_only", 2, legacyJson);
    insertPolicy.run(
      "space_token_cap",
      LEGACY_DEFAULT_REVIEW_MAX_ROUNDS,
      JSON.stringify({ ...LEGACY_DEFAULT_SPACE_BUDGETS, dailyTokenBudget: 250_000 }),
    );
    const insertActivity = db.prepare(
      `INSERT INTO activity (id, at, actor, verb, subject_type, subject_id, detail_json)
       VALUES (?, '${date}', 'user:1', 'policy.updated', 'policy', ?, ?)`,
    );
    insertActivity.run("act_mixed", "space_mixed", JSON.stringify({ budgets: mixedLimits }));
    insertActivity.run(
      "act_other",
      "space_other_edit",
      JSON.stringify({ handleSmallThings: false, protectedBranches: ["main", "release/*"] }),
    );
    insertActivity.run(
      "act_explicit_budgets",
      "space_explicit_legacy",
      JSON.stringify({ budgets: LEGACY_DEFAULT_SPACE_BUDGETS }),
    );
    insertActivity.run(
      "act_explicit_rounds",
      "space_explicit_legacy",
      JSON.stringify({ reviewMaxRounds: LEGACY_DEFAULT_REVIEW_MAX_ROUNDS }),
    );
    insertActivity.run(
      "act_rounds_only",
      "space_saved_rounds",
      JSON.stringify({ reviewMaxRounds: LEGACY_DEFAULT_REVIEW_MAX_ROUNDS }),
    );
    insertActivity.run(
      "act_budgets_only",
      "space_saved_budgets",
      JSON.stringify({ budgets: LEGACY_DEFAULT_SPACE_BUDGETS }),
    );
  } finally {
    db.close();
  }
  return file;
}

describe("020_optional_budgets migration", () => {
  it("turns untouched legacy default budgets off while preserving explicit user limits", () => {
    const file = createV19Db();
    const db = new OrchestrationDatabase(file);
    cleanups.push(() => db.close());
    const store = new OrchestrationStore(db, new ChangeFeed());

    const snapshot = decodeSnapshot(store.getSnapshot());
    expect(snapshot.revision).toBe(51);
    expect(
      db.db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get()?.value,
    ).toBe(String(LATEST_SCHEMA_VERSION));
    expect(db.db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);

    // Untouched default profile -> turned off.
    expect(store.getPolicy("space_default" as SpaceId)).toMatchObject({
      reviewMaxRounds: null,
      budgets: DEFAULT_SPACE_BUDGETS,
    });
    // Policy edits to non-budget fields still migrate untouched default budgets off.
    expect(store.getPolicy("space_other_edit" as SpaceId)).toMatchObject({
      reviewMaxRounds: null,
      budgets: DEFAULT_SPACE_BUDGETS,
    });
    // Non-default limits are preserved intact.
    expect(store.getPolicy("space_custom" as SpaceId)).toMatchObject({
      reviewMaxRounds: 5,
      budgets: {
        orchestratorRunsPerHour: 12,
        orchestratorRunsPerDay: 500,
        maxAutoFollowUpsWithoutProgress: 3,
        maxToolCallsPerRun: 40,
      },
    });
    // The old editor saved all four values together, independently of review rounds.
    expect(store.getPolicy("space_mixed" as SpaceId)).toMatchObject({
      reviewMaxRounds: null,
      budgets: {
        orchestratorRunsPerHour: 240,
        orchestratorRunsPerDay: 2000,
        maxToolCallsPerRun: 40,
        maxAutoFollowUpsWithoutProgress: 3,
      },
    });
    // Explicitly saved legacy-equal values in activity are distinguished and preserved.
    expect(store.getPolicy("space_explicit_legacy" as SpaceId)).toMatchObject({
      reviewMaxRounds: LEGACY_DEFAULT_REVIEW_MAX_ROUNDS,
      budgets: LEGACY_DEFAULT_SPACE_BUDGETS,
    });
    // Saving one set of limits does not opt into the other.
    expect(store.getPolicy("space_saved_rounds" as SpaceId)).toMatchObject({
      reviewMaxRounds: LEGACY_DEFAULT_REVIEW_MAX_ROUNDS,
      budgets: DEFAULT_SPACE_BUDGETS,
    });
    expect(store.getPolicy("space_saved_budgets" as SpaceId)).toMatchObject({
      reviewMaxRounds: null,
      budgets: LEGACY_DEFAULT_SPACE_BUDGETS,
    });
    // Independently customized reviewMaxRounds preserved while untouched default budgets turn off.
    expect(store.getPolicy("space_rounds_only" as SpaceId)).toMatchObject({
      reviewMaxRounds: 2,
      budgets: DEFAULT_SPACE_BUDGETS,
    });
    // Explicit dailyTokenBudget marks the profile non-default and preserves all limits.
    expect(store.getPolicy("space_token_cap" as SpaceId)).toMatchObject({
      reviewMaxRounds: null,
      budgets: { ...LEGACY_DEFAULT_SPACE_BUDGETS, dailyTokenBudget: 250_000 },
    });

    // Reopening is idempotent and does not bump revision again.
    db.close();
    const reopened = new OrchestrationDatabase(file);
    cleanups.push(() => reopened.close());
    expect(reopened.getRevision()).toBe(51);
    expect(new OrchestrationStore(reopened, new ChangeFeed()).getSnapshot()).toEqual(snapshot);
  });
});
