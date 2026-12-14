// oxlint-disable effecttsgo/node-builtin-import -- SQLite backups and rotation run synchronously before the host starts.
import { nowIso } from "../time.ts";
import * as Fs from "node:fs";
import * as Path from "node:path";
// Node 24+/26 built-in SQLite (zero native addon compilation on Windows/macOS/Linux).
import { DatabaseSync } from "node:sqlite";
import * as Schema from "effect/Schema";
import { ECHO_MIGRATIONS, LATEST_SCHEMA_VERSION } from "./migrations.ts";

export const SUPPORTED_SCHEMA_VERSION = LATEST_SCHEMA_VERSION;

export class OrchestrationDatabaseVersionError extends Schema.TaggedError<
  OrchestrationDatabaseVersionError,
  { readonly brand: unique symbol }
>()("OrchestrationDatabaseVersionError", {
  foundVersion: Schema.Int,
  supportedVersion: Schema.Int,
}) {
  override get message(): string {
    return `Echo database schema version ${this.foundVersion} is newer than this server supports (${this.supportedVersion}). Upgrade Echo before starting.`;
  }
}

export class OrchestrationDatabase {
  readonly db: DatabaseSync;
  readonly dbPath: string;
  private readonly writer?: DatabaseSync;
  private revision = 0;

  constructor(dbPath: string, masterEnvironmentId?: string) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      Fs.mkdirSync(Path.dirname(dbPath), { recursive: true });
      // Keep the OS lock on a separate, empty SQLite file. WAL readers and
      // online backups of the real database remain available. A crashed host
      // leaves no stale PID or lease to steal on the next launch.
      this.writer = new DatabaseSync(`${dbPath}.writer`);
      try {
        this.writer.exec("PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE;");
      } catch (cause) {
        this.writer.close();
        throw new Error(
          "Cannot lock this Echo workspace. Close the other host or wait for its backup to finish.",
          { cause },
        );
      }
    }
    let database: DatabaseSync | undefined;
    try {
      database = new DatabaseSync(dbPath);
      this.db = database;
      // journal_mode is persistent. Reject unsupported files before changing it.
      const current = OrchestrationDatabase.schemaVersion(database);
      if (
        masterEnvironmentId &&
        this.db
          .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='environment'")
          .get()
      ) {
        const conflict = this.db
          .prepare("SELECT 1 FROM environment WHERE role='master' AND environment_id <> ? LIMIT 1")
          .get(masterEnvironmentId);
        if (conflict)
          throw new Error(
            "This Echo workspace belongs to a different host. Restore the matching T3 environment or select the correct workspace.",
          );
      }
      this.configure();
      this.migrate(current);
      this.revision = this.readRevision();
    } catch (error) {
      database?.close();
      this.writer?.close();
      throw error;
    }
  }

  private configure(): void {
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    if (this.dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
      this.db.exec("PRAGMA synchronous = NORMAL;");
    }
    this.db.exec("PRAGMA temp_store = MEMORY;");
  }

  /** Only a genuinely empty database may start at schema zero. */
  static schemaVersion(database: DatabaseSync): number {
    if (
      !database
        .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='schema_meta'")
        .get()
    ) {
      if (!database.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) return 0;
      throw new Error("Missing Echo schema metadata. Check the workspace data directory.");
    }
    const raw = database
      .prepare("SELECT value FROM schema_meta WHERE key='schema_version'")
      .get()?.value;
    const version = Number(raw);
    if (!Number.isSafeInteger(version) || version < 1 || String(version) !== raw) {
      throw new Error("Missing or invalid Echo schema version. Restore a verified backup.");
    }
    if (version > SUPPORTED_SCHEMA_VERSION) {
      throw new OrchestrationDatabaseVersionError({
        foundVersion: version,
        supportedVersion: SUPPORTED_SCHEMA_VERSION,
      });
    }
    return version;
  }

  private readRevision(): number {
    const row = this.db.prepare(`SELECT value FROM schema_meta WHERE key = 'revision'`).get() as
      | { readonly value: string }
      | undefined;
    return row ? Number(row.value) : 0;
  }

  private migrate(current: number): void {
    const pending = ECHO_MIGRATIONS.filter((m) => m.version > current);
    if (pending.length === 0) return;

    // Backup existing database before running migrations
    if (this.dbPath !== ":memory:" && current > 0) {
      this.createBackup("pre-migration");
    }

    this.transaction(() => {
      for (const migration of pending) {
        this.db.exec(migration.sql);
        migration.migrateDocuments?.(this.db);
        this.db
          .prepare(
            `INSERT INTO schema_meta (key, value) VALUES ('schema_version', ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
          )
          .run(String(migration.version));
      }
      if (this.db.prepare("PRAGMA foreign_key_check").get()) {
        throw new Error("Migration would leave invalid foreign key references.");
      }
      this.db
        .prepare(
          `INSERT INTO schema_meta (key, value) VALUES ('revision', '0')
           ON CONFLICT(key) DO NOTHING`,
        )
        .run();
    });
  }

  getRevision(): number {
    return this.revision;
  }

  bumpRevision(): number {
    this.revision += 1;
    this.db
      .prepare(
        `INSERT INTO schema_meta (key, value) VALUES ('revision', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(String(this.revision));
    return this.revision;
  }

  transaction<T>(fn: () => T): T {
    const savedRevision = this.revision;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.revision = savedRevision;
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // ignore rollback error if transaction already aborted
      }
      throw error;
    }
  }

  /** Creates an online SQLite backup via VACUUM INTO and retains the latest 7 backups. */
  createBackup(label = "daily"): string | null {
    if (this.dbPath === ":memory:") return null;
    if (!/^[a-zA-Z0-9_-]+$/u.test(label)) throw new Error("Invalid backup label.");
    const backupDir = Path.join(Path.dirname(this.dbPath), "backups");
    Fs.mkdirSync(backupDir, { recursive: true });
    const stamp = nowIso().replace(/[:.]/gu, "-");
    const targetPath = Path.join(backupDir, `echo-${label}-${stamp}.sqlite`);
    const staging = Fs.mkdtempSync(Path.join(backupDir, ".creating-"));
    const copy = Path.join(staging, "backup.sqlite");
    try {
      const escaped = copy.replace(/'/gu, "''");
      this.db.exec(`VACUUM INTO '${escaped}'`);
      const check = new DatabaseSync(copy, { readOnly: true });
      try {
        if (
          check.prepare("PRAGMA quick_check").get()?.quick_check !== "ok" ||
          OrchestrationDatabase.schemaVersion(check) !==
            OrchestrationDatabase.schemaVersion(this.db)
        ) {
          throw new Error("The new Echo backup failed validation.");
        }
      } finally {
        check.close();
      }
      // Never replace a previous backup if two tasks share a timestamp.
      if (Fs.existsSync(targetPath))
        throw new Error("An Echo backup already exists for this timestamp.");
      Fs.renameSync(copy, targetPath);
    } finally {
      Fs.rmSync(staging, { recursive: true, force: true });
    }
    const files = Fs.readdirSync(backupDir, { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isFile() &&
          /^echo-[a-zA-Z0-9_-]+-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.sqlite$/u.test(
            entry.name,
          ),
      )
      .map(({ name }) => {
        const fullPath = Path.join(backupDir, name);
        let mtimeMs = 0;
        try {
          mtimeMs = Fs.statSync(fullPath).mtimeMs;
        } catch {
          mtimeMs = 0;
        }
        return { name, fullPath, mtimeMs };
      })
      .sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));
    while (files.length > 7) {
      const oldest = files.shift();
      if (oldest) {
        Fs.rmSync(oldest.fullPath, { force: true });
      }
    }
    return targetPath;
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
    if (this.writer?.isOpen) this.writer.close();
  }
}
