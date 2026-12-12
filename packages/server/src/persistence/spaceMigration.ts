import type { DatabaseSync } from "node:sqlite";
import { canonicalJson, sha256Hex } from "./OrchestrationStore.ts";

// Only rewrite structured keys. A native projectId, user-authored text, and command
// approval digests are independent of the change in orchestration terminology.
const renamedKeys = new Map([
  ["echoProjectId", "spaceId"],
  ["targetProjectId", "targetSpaceId"],
  ["t3ProjectId", "projectId"],
]);

function migrateObject(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(migrateObject);
  if (!value || typeof value !== "object") return value;
  const entries = Object.entries(value).map(([key, child]) => {
    const target = renamedKeys.get(key);
    if (target && Object.hasOwn(value, target)) {
      throw new Error(`Conflicting fields "${target}" and "${key}" in stored data.`);
    }
    return [target ?? key, migrateObject(child)];
  });
  return Object.fromEntries(entries);
}

/** Runs only inside migration 005, under the schema transaction and backup. */
export function migrateSpaceDocuments(db: DatabaseSync): void {
  // WidgetRunner addresses snapshots by the canonical config digest. Keep existing
  // snapshots reachable unless the destination already has its own cached result.
  const rekeySnapshot = db.prepare(`
    UPDATE OR IGNORE widget_snapshot SET config_digest = ?
    WHERE widget_id = (SELECT widget_id FROM board_widget WHERE rowid = ?) AND config_digest = ?
  `);
  for (const [table, column] of [
    ["activity", "detail_json"],
    ["board_widget", "config_json"],
    ["widget_snapshot", "tree_json"],
    ["widget_snapshot", "data_json"],
    ["fleet_event", "payload_json"],
    ["action", "undo_json"],
    ["echo_meta", "value_json"],
  ] as const) {
    const update = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`);
    const rows = db
      .prepare(`
      SELECT rowid, ${column} AS document FROM ${table}
      WHERE instr(${column}, '"echoProjectId"') OR instr(${column}, '"t3ProjectId"')
         OR instr(${column}, '"targetProjectId"')
    `)
      .all();
    for (const row of rows) {
      const document = JSON.parse(String(row.document)) as unknown;
      const migrated = migrateObject(document);
      if (table === "board_widget") {
        rekeySnapshot.run(
          sha256Hex(canonicalJson(migrated)),
          Number(row.rowid),
          sha256Hex(canonicalJson(document)),
        );
      }
      update.run(JSON.stringify(migrated), Number(row.rowid));
    }
  }
}
