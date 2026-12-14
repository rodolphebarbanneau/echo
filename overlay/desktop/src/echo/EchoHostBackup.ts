// oxlint-disable effecttsgo/node-builtin-import -- Share the native servers' SQLite ownership locks during offline snapshots.
import * as NodeCrypto from "node:crypto";
import * as DateTime from "effect/DateTime";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { homeState, hostPaths, missingHomeMessage, type Host } from "./EchoHostRegistry.ts";

function lock(filename: string) {
  const db = new NodeSqlite.DatabaseSync(filename);
  try {
    db.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE;");
    return db;
  } catch {
    db.close();
    throw new Error("The workspace is still in use. Stop it and try again.");
  }
}

/**
 * Restoring an old credential grant or retrying a completed external effect is unsafe.
 * Protect operational tables by default, including future job or credential tables.
 * T3's own auth DB, access tokens and secret store never enter a workspace snapshot.
 */
function guardDigest(db: NodeSqlite.DatabaseSync) {
  const digest = NodeCrypto.createHash("sha256");
  const schema = db.prepare("SELECT type,name,sql FROM sqlite_schema ORDER BY type,name");
  for (const entry of schema.iterate()) {
    digest.update(JSON.stringify(entry));
    const table = String(entry.name);
    if (entry.type !== "table" || table.startsWith("sqlite_")) continue;
    // Board layout, display images, cached widget output and activity have no dispatch authority.
    if (["board", "board_widget", "space_image", "widget_snapshot", "activity"].includes(table))
      continue;
    if (!/^[a-z_][a-z0-9_]*$/iu.test(table)) throw new Error("Unrecognized workspace table.");
    for (const row of db.prepare('SELECT * FROM "' + table + '" NOT INDEXED').iterate()) {
      if (table === "schema_meta" && row.key === "revision") continue;
      if (table === "device" || table === "environment") delete row.last_seen_at;
      if (table === "environment") {
        // A temporary disconnect can change. Revocation and removal must never be undone.
        if (row.status === "connected" || row.status === "retrying") delete row.status;
        delete row.version_warning;
        if (row.role === "master") delete row.endpoint_url;
      }
      digest.update(JSON.stringify(row));
    }
  }
  return digest.digest("hex");
}

function validate(db: NodeSqlite.DatabaseSync, host: Host) {
  try {
    const version = db
      .prepare("SELECT value FROM schema_meta WHERE key='schema_version'")
      .get()?.value;
    const masters = db.prepare("SELECT environment_id FROM environment WHERE role='master'").all();
    if (
      typeof version === "string" &&
      /^[1-9]\d*$/u.test(version) &&
      masters.length === 1 &&
      masters[0]?.environment_id === host.environmentId &&
      db.prepare("PRAGMA quick_check").get()?.quick_check === "ok" &&
      !db.prepare("PRAGMA foreign_key_check").get()
    )
      return;
  } catch {
    // An unreadable database cannot establish ownership or rule out newer approvals.
  }
  throw new Error(
    "Echo could not verify the workspace database and its owner. Keep the original folder and backups. You can archive the entry without deleting its files.",
  );
}

// Keep newer deduplication records. Never turn a handled event back into pending work.
// The final digest rejects edits, deletions, conflicting IDs and any new unprocessed event.
function retainReceipts(current: NodeSqlite.DatabaseSync, candidate: NodeSqlite.DatabaseSync) {
  candidate.exec("BEGIN");
  for (const table of ["fleet_event", "client_mutation"]) {
    if (!current.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table))
      continue;
    const where = table === "fleet_event" ? " WHERE processed_at IS NOT NULL" : "";
    const rows = current.prepare("SELECT rowid, * FROM " + table + where);
    const placeholders = rows
      .columns()
      .map(() => "?")
      .join(",");
    const insert = candidate.prepare(
      "INSERT OR IGNORE INTO " +
        table +
        " (rowid," +
        rows
          .columns()
          .slice(1)
          .map(({ name }) => '"' + name.replaceAll('"', '""') + '"')
          .join(",") +
        ") VALUES (" +
        placeholders +
        ")",
    );
    for (const row of rows.iterate()) insert.run(...Object.values(row));
  }
  const revision = current
    .prepare("SELECT value FROM schema_meta WHERE key='revision'")
    .get()?.value;
  if (typeof revision === "string" && Number.isSafeInteger(Number(revision))) {
    candidate
      .prepare("UPDATE schema_meta SET value=? WHERE key='revision'")
      .run(String(Number(revision) + 1));
  }
  candidate.exec("COMMIT");
}

const fileAt = (backups: string, value: string) =>
  NodePath.join(backups, String(Date.parse(value)) + ".sqlite");

export async function snapshotHost(dir: string, host: Host, restore: boolean): Promise<Host> {
  if (host.running) throw new Error("Stop the workspace before making changes.");
  // Opening a lock would create files in a folder that no longer holds this workspace.
  const state = homeState(dir, host);
  if (state === "missing") throw new Error(missingHomeMessage);
  if (state === "empty") throw new Error("This workspace has no data yet.");
  const paths = hostPaths(dir, host);
  const locks: NodeSqlite.DatabaseSync[] = [];
  let staging: string | undefined;
  try {
    locks.push(lock(NodePath.join(paths.stateDir, "server-owner.sqlite")));
    locks.push(lock(paths.database + ".writer"));
    if (NodeFS.readFileSync(paths.identity, "utf8").trim() !== host.environmentId) {
      throw new Error("Workspace identity changed.");
    }
    NodeFS.mkdirSync(paths.backups, { recursive: true, mode: 0o700 });
    const current = new NodeSqlite.DatabaseSync(paths.database, { readOnly: true });
    locks.push(current);
    validate(current, host);
    if (restore) {
      if (!host.backupAt) throw new Error("No local backup is available.");
      const source = fileAt(paths.backups, host.backupAt);
      if (NodeFS.readFileSync(source + ".identity", "utf8") !== host.environmentId) {
        throw new Error("This backup belongs to a different workspace.");
      }
      const saved = new NodeSqlite.DatabaseSync(source, { readOnly: true });
      locks.push(saved);
      validate(saved, host);
      staging = NodeFS.mkdtempSync(NodePath.join(paths.backups, ".restore-"));
      const file = NodePath.join(staging, "candidate.sqlite");
      await NodeSqlite.backup(saved, file);
      const candidate = new NodeSqlite.DatabaseSync(file);
      locks.push(candidate);
      retainReceipts(current, candidate);
      validate(candidate, host);
      if (guardDigest(current) !== guardDigest(candidate)) {
        throw new Error(
          "Access, work history or schema changed. Restore would roll back protected data.",
        );
      }
      // Keep a rollback point. SQLite's backup API commits the replacement in one transaction
      // and the lock files are never moved or unlinked, including on Windows.
      await NodeSqlite.backup(
        current,
        NodePath.join(paths.backups, "before-restore-" + NodeCrypto.randomUUID() + ".sqlite"),
      );
      current.close();
      await NodeSqlite.backup(candidate, paths.database);
      return host;
    }
    const backupAt = DateTime.formatIso(DateTime.nowUnsafe());
    const source = fileAt(paths.backups, backupAt);
    await NodeSqlite.backup(current, source);
    NodeFS.writeFileSync(source + ".identity", host.environmentId, { mode: 0o600, flush: true });
    return { ...host, backupAt };
  } finally {
    for (const db of locks.reverse()) if (db.isOpen) db.close();
    if (staging) NodeFS.rmSync(staging, { recursive: true, force: true });
  }
}
