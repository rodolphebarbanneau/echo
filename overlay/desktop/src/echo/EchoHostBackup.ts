// oxlint-disable effecttsgo/node-builtin-import -- Share the native servers' SQLite ownership locks during offline snapshots.
import * as NodeCrypto from "node:crypto";
import * as DateTime from "effect/DateTime";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { hostPaths, type Host } from "./EchoHostRegistry.ts";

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
 * Keep the snapshot scoped to its original installation, schema and authority history.
 * T3's own auth DB, access tokens and secret store never enter a workspace snapshot.
 */
function guardDigest(db: NodeSqlite.DatabaseSync) {
  const digest = NodeCrypto.createHash("sha256");
  for (const table of [
    "schema_meta",
    "project_member",
    "project_policy",
    "learned_rule",
    "device",
    "device_grant",
    "environment",
    "goal_consent",
    "effect_row",
    "worker_operation",
    "widget_approval",
    "fleet_event",
  ]) {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table))
      continue;
    digest.update(table);
    for (const row of db.prepare("SELECT * FROM " + table).iterate()) {
      if (table === "schema_meta" && row.key === "revision") continue;
      if (table === "device" || table === "environment") delete row.last_seen_at;
      if (table === "environment") {
        delete row.status;
        delete row.version_warning;
        if (row.role === "master") delete row.endpoint_url;
      }
      digest.update(JSON.stringify(row));
    }
  }
  return digest.digest("hex");
}

function validate(db: NodeSqlite.DatabaseSync) {
  if (
    db.prepare("PRAGMA quick_check").get()?.quick_check !== "ok" ||
    !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='schema_meta'").get()
  ) {
    throw new Error("The workspace database did not pass validation.");
  }
}

const fileAt = (backups: string, value: string) =>
  NodePath.join(backups, String(Date.parse(value)) + ".sqlite");

export async function snapshotHost(dir: string, host: Host, restore: boolean): Promise<Host> {
  if (host.running) throw new Error("Stop the workspace before making changes.");
  const paths = hostPaths(dir, host);
  const locks: NodeSqlite.DatabaseSync[] = [];
  try {
    locks.push(lock(NodePath.join(paths.stateDir, "server-owner.sqlite")));
    locks.push(lock(paths.database + ".writer"));
    if (NodeFS.readFileSync(paths.identity, "utf8").trim() !== host.environmentId) {
      throw new Error("Workspace identity changed.");
    }
    NodeFS.mkdirSync(paths.backups, { recursive: true, mode: 0o700 });
    const current = new NodeSqlite.DatabaseSync(paths.database, { readOnly: true });
    locks.push(current);
    validate(current);
    if (restore) {
      if (!host.backupAt) throw new Error("No local backup is available.");
      const source = fileAt(paths.backups, host.backupAt);
      if (NodeFS.readFileSync(source + ".identity", "utf8") !== host.environmentId) {
        throw new Error("This backup belongs to a different workspace.");
      }
      const saved = new NodeSqlite.DatabaseSync(source, { readOnly: true });
      locks.push(saved);
      validate(saved);
      if (guardDigest(current) !== guardDigest(saved)) {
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
      await NodeSqlite.backup(saved, paths.database);
      return host;
    }
    const backupAt = DateTime.formatIso(DateTime.nowUnsafe());
    const source = fileAt(paths.backups, backupAt);
    await NodeSqlite.backup(current, source);
    NodeFS.writeFileSync(source + ".identity", host.environmentId, { mode: 0o600, flush: true });
    return { ...host, backupAt };
  } finally {
    for (const db of locks.reverse()) if (db.isOpen) db.close();
  }
}
