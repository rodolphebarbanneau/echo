import assert from "node:assert/strict";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { WidgetSlug } from "../../.build/t3code/packages/echo-contracts/src/ids.ts";
import {
  ECHO_MIGRATIONS,
  LATEST_SCHEMA_VERSION,
  OrchestrationDatabase,
  WidgetRepository,
} from "../../.build/t3code/packages/echo-server/src/index.ts";
import { migrateSpaces, migrateWidgetSource } from "./migrate-spaces.ts";

const slug = WidgetSlug.make("daily");
const source = [
  "throw Error('migration must never execute widget code');",
  "export async function read(ctx: WidgetContext) {",
  '  const copy = "é 🌍 .projects()"; // keep echoProjectId here',
  "  const list = await ctx.echo?.projects();",
  "  return list.map(p => ({ native: p.projectId, scope: p.echoProjectId }));",
  "}",
].join("\n");

function temporaryHome(t: TestContext) {
  const home = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-widget-migration-"));
  t.after(() => Fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 }));
  return home;
}

function withDatabase<T>(home: string, run: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(Path.join(home, "echo.sqlite"));
  try {
    return run(db);
  } finally {
    db.close();
  }
}

function installation(t: TestContext, version: number) {
  const home = temporaryHome(t);
  withDatabase(home, (db) => {
    for (const migration of ECHO_MIGRATIONS.filter((m) => m.version <= version)) {
      db.exec(migration.sql);
      migration.migrateDocuments?.(db);
      db.prepare("INSERT OR REPLACE INTO schema_meta VALUES ('schema_version', ?)").run(
        String(migration.version),
      );
      db.exec("INSERT OR IGNORE INTO schema_meta VALUES ('revision', '31')");
    }
  });
  return home;
}

function fixture(t: TestContext, widgetSource = source) {
  const home = installation(t, 4);
  const repo = new WidgetRepository(home);
  const files = {
    "widget.json": JSON.stringify({
      schemaVersion: 1,
      id: slug,
      title: "Native Projects",
      icon: "activity",
      sizes: ["s"],
      defaultSize: "s",
      refreshSeconds: 60,
      capabilities: { echoRead: true, http: ["https://example.org"] },
    }),
    "index.ts": widgetSource,
    "docs/info.md": "ctx.echo.projects and echoProjectId, unchanged",
  };
  const saved = repo.saveFiles(slug, files, "Original");
  withDatabase(home, (db) => {
    db.prepare(
      "INSERT INTO widget (id,kind,slug,origin,status,manifest_json,manifest_digest,code_digest," +
        "git_commit_sha,updated_at) VALUES ('stable','custom',?,'imported','ok',?,?,?,?,?)",
    ).run(
      slug,
      files["widget.json"],
      saved.manifestDigest,
      saved.codeDigest,
      saved.commitSha,
      new Date().toISOString(),
    );
  });
  return { home, repo, saved, files };
}

// Include SQLite sidecars so a preview cannot create them or checkpoint pending writes.
function databaseFiles(home: string) {
  return Fs.readdirSync(home)
    .filter((name) => name.startsWith("echo.sqlite"))
    .sort()
    .map((name) => [name, Fs.readFileSync(Path.join(home, name))] as const);
}

function inspect(home: string) {
  const db = new DatabaseSync(Path.join(home, "echo.sqlite"), { readOnly: true });
  try {
    const metadata = db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get();
    assert(metadata);
    const version = Number(metadata.value);
    const widget = db.prepare("SELECT * FROM widget WHERE id = 'stable'").get();
    return { version, widget };
  } finally {
    db.close();
  }
}

test("source edits preserve bindings, native IDs, Unicode text, string literals, and comments", () => {
  const edited = migrateWidgetSource("index.ts", source);
  assert.equal(
    edited,
    source
      .replace("ctx.echo?.projects", "ctx.echo?.spaces")
      .replace("p.echoProjectId", "p.spaceId"),
  );
  assert.equal(migrateWidgetSource("index.ts", edited), edited);
  assert.equal(
    migrateWidgetSource(
      "widget.js",
      "const { projects } = await ctx.echo.getState(); ctx.echo['projects']();",
    ),
    'const { spaces: projects } = await ctx.echo.getState(); ctx.echo["spaces"]();',
  );
  assert.equal(
    migrateWidgetSource("widget.ts", "const { echoProjectId } = goal; fn({echoProjectId});"),
    "const { spaceId: echoProjectId } = goal; fn({spaceId: echoProjectId});",
  );
  assert.throws(
    () => migrateWidgetSource("widget.ts", "const a = ctx.echo; a.projects()"),
    /ambiguous SDK/,
  );
  assert.throws(() => migrateWidgetSource("widget.ts", "ctx.echo[field]()"), /ambiguous SDK/);
  assert.throws(
    () => migrateWidgetSource("widget.ts", "fn({spaceId,echoProjectId})"),
    /ambiguous SDK/,
  );
});

test("dry run is side-effect free, apply preserves history, IDs and backups, and repeats are inert", async (t) => {
  const { home, repo, saved, files } = fixture(t);
  const attributes = Path.join(repo.repoRoot, ".git", "info", "attributes");
  const localRule = "*.md linguist-documentation";
  Fs.writeFileSync(attributes, localRule);
  const initial = inspect(home);
  const plan = await migrateSpaces(home);
  assert.equal(Fs.readFileSync(attributes, "utf8"), localRule);
  assert.deepEqual(plan, {
    from: 4,
    to: LATEST_SCHEMA_VERSION,
    widgets: [{ slug, changed: ["index.ts"] }],
    backupPath: null,
  });
  assert.equal(Fs.existsSync(Path.join(home, "backups")), false);
  assert.deepEqual(inspect(home), initial);
  assert.deepEqual({ ...repo.readFiles(slug) }, files);
  assert.equal(repo.listHistory(slug).length, 1);

  const applied = await migrateSpaces(home, true);
  assert(applied.backupPath);
  assert.deepEqual(inspect(applied.backupPath), initial);
  const backupRepo = new WidgetRepository(applied.backupPath);
  assert.equal(
    Fs.readFileSync(Path.join(backupRepo.repoRoot, ".git", "info", "attributes"), "utf8"),
    localRule,
  );
  const appliedRules = Fs.readFileSync(attributes, "utf8");
  assert(appliedRules.startsWith(localRule + "\n"));
  assert.deepEqual({ ...backupRepo.readFiles(slug) }, files);
  assert.equal(backupRepo.listHistory(slug)[0]?.commitSha, saved.commitSha);
  const { version, widget } = inspect(home);
  assert.equal(version, LATEST_SCHEMA_VERSION);
  assert(widget);
  assert.equal(widget.origin, "imported");
  assert.equal(widget.status, "needs_approval");
  assert.equal(widget.manifest_digest, saved.manifestDigest);
  assert.notEqual(widget.code_digest, saved.codeDigest);
  assert.equal(widget.git_commit_sha, repo.listHistory(slug)[0]?.commitSha);
  assert.deepEqual(
    { ...repo.readFiles(slug) },
    { ...files, "index.ts": migrateWidgetSource("index.ts", source) },
  );

  assert.deepEqual(await migrateSpaces(home, true), {
    from: LATEST_SCHEMA_VERSION,
    to: LATEST_SCHEMA_VERSION,
    widgets: [],
    backupPath: null,
  });
  assert.equal(repo.listHistory(slug).length, 2);
  assert.equal(Fs.readFileSync(attributes, "utf8"), appliedRules);
});

test("unsupported code and dirty working trees fail before altering the database or committing files", async (t) => {
  const { home, repo, files } = fixture(t, "const api=ctx.echo; api.projects();");
  const attributes = Path.join(repo.repoRoot, ".git", "info", "attributes");
  Fs.unlinkSync(attributes);
  await assert.rejects(migrateSpaces(home, true), /ambiguous SDK/);
  assert.equal(Fs.existsSync(attributes), false);
  assert.equal(inspect(home).version, 4);
  assert.deepEqual({ ...repo.readFiles(slug) }, files);
  Fs.writeFileSync(Path.join(repo.repoRoot, slug, "draft.md"), "untracked");
  await assert.rejects(migrateSpaces(home, true), /uncommitted/);
  assert.equal(inspect(home).version, 4);
  assert.equal(repo.listHistory(slug).length, 1);
  assert.equal(Fs.existsSync(Path.join(home, "backups")), false);
});

test("Alpha 9 WAL workspace keeps its assignments, routed work and delivery receipts", async (t) => {
  const alpha9 = 17;
  const home = installation(t, alpha9);
  withDatabase(home, (db) => {
    db.exec(`
      PRAGMA journal_mode = WAL;
      INSERT INTO space(id,name,color,created_at) VALUES ('a','Loftline','#123456','2026-01-01');
      INSERT INTO space_project VALUES ('a','remote','project','2026-01-01');
      INSERT INTO thread_assignment VALUES('remote','worker','a','worker',10);
      INSERT INTO action(id,space_id,environment_id,thread_id,source,source_ref,dedupe_key,kind,ask,status,created_at)
        VALUES ('answered','a','remote','worker','engine','done','answered','input','Continue?','resolved','2026-01-01');
      INSERT INTO action_delivery(id,action_id,actor,decision_digest,payload_digest,assignment_revision,run_id,
        kind,state,created_at,updated_at,worker_thread_id,worker_environment_id)
        VALUES('delivery','answered','user','decision','payload',10,'run','send_message','waiting',
          '2026-01-01','2026-01-01','worker','remote');
      INSERT INTO worker_command_receipt VALUES('delivery','remote','worker','run','2026-01-01',10);
      INSERT INTO root_route(id,space_id,message,created_at,request_key)
        VALUES('route','a','Release readiness','2026-01-01','test');
      INSERT INTO worker_analysis_usage VALUES('2026-01-01','a',2,80,10);
    `);
  });
  const file = Path.join(home, "echo.sqlite");
  const tables = [
    "space",
    "space_project",
    "thread_assignment",
    "action",
    "action_delivery",
    "worker_command_receipt",
    "root_route",
    "worker_analysis_usage",
  ];
  const records = (db: DatabaseSync) =>
    tables.map((table) => db.prepare("SELECT * FROM " + table).all());
  const data = withDatabase(home, records);
  // Existing decisions are unedited. Schema 24 leaves the original conversation
  // language unknown unless the host actually observed it.
  for (const action of data[tables.indexOf("action")]!) {
    action.review_revision = 0;
    action.conversation_locale = null;
  }
  const before = databaseFiles(home);
  assert.deepEqual(await migrateSpaces(home), {
    from: alpha9,
    to: LATEST_SCHEMA_VERSION,
    widgets: [],
    backupPath: null,
  });
  assert.deepEqual(databaseFiles(home), before);
  const applied = await migrateSpaces(home, true);
  if (alpha9 === LATEST_SCHEMA_VERSION) {
    assert.equal(applied.backupPath, null);
    assert.deepEqual(databaseFiles(home), before);
  }
  // Start the beta host's database twice, including a persisted writer lock on restart.
  for (let i = 0; i < 2; i++) {
    const database = new OrchestrationDatabase(file);
    try {
      assert.deepEqual(records(database.db), data);
    } finally {
      database.close();
    }
    const stopped = databaseFiles(home);
    assert.equal((await migrateSpaces(home, true)).backupPath, null);
    assert.deepEqual(databaseFiles(home), stopped);
  }
});

test("a stopped installation with committed WAL frames preserves them through preview and backup", async (t) => {
  const origin = installation(t, 4);
  const home = temporaryHome(t);
  withDatabase(origin, (db) => {
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA wal_autocheckpoint = 0;
      INSERT INTO echo_project(id,name,color,created_at) VALUES ('a','Loftline','#123456','2026-01-01');
    `);
    for (const name of ["echo.sqlite", "echo.sqlite-wal"]) {
      Fs.copyFileSync(Path.join(origin, name), Path.join(home, name));
    }
  });
  const before = databaseFiles(home);
  await migrateSpaces(home);
  assert.deepEqual(databaseFiles(home), before);
  const { backupPath } = await migrateSpaces(home, true);
  assert(backupPath);
  for (const [dir, table] of [
    [backupPath, "echo_project"],
    [home, "space"],
  ] as const) {
    withDatabase(dir, (db) => {
      assert.equal(db.prepare("SELECT name FROM " + table).get()?.name, "Loftline");
      assert.equal(db.prepare("PRAGMA quick_check").get()?.quick_check, "ok");
    });
  }
});

test("the CLI and host refuse unknown schemas before changing journal mode", async (t) => {
  const home = temporaryHome(t);
  const file = Path.join(home, "echo.sqlite");
  const check = async (reason: RegExp) => {
    const before = databaseFiles(home);
    await assert.rejects(migrateSpaces(home), reason);
    await assert.rejects(migrateSpaces(home, true), reason);
    assert.deepEqual(databaseFiles(home), before);
    assert.throws(() => new OrchestrationDatabase(file), reason);
    const original = before.find(([name]) => name === "echo.sqlite");
    assert(original);
    assert.deepEqual(Fs.readFileSync(file), original[1]);
    withDatabase(home, (db) => {
      assert.equal(db.prepare("PRAGMA journal_mode").get()?.journal_mode, "delete");
    });
    assert.equal(Fs.existsSync(Path.join(home, "backups")), false);
  };
  withDatabase(home, (db) => db.exec("CREATE TABLE unrelated (id INTEGER)"));
  await check(/Missing Echo schema metadata/);
  withDatabase(home, (db) =>
    db.exec("CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT)"),
  );
  await check(/invalid Echo schema version/);
  for (const raw of ["0", "bogus", "1.5", "1e1", "0x11", String(LATEST_SCHEMA_VERSION + 1)]) {
    withDatabase(home, (db) => {
      db.prepare("INSERT OR REPLACE INTO schema_meta VALUES ('schema_version', ?)").run(raw);
    });
    await check(Number(raw) > LATEST_SCHEMA_VERSION ? /newer than/ : /invalid Echo schema version/);
  }
});

test("SQLite integrity failures abort the preview and apply before a backup or write", async (t) => {
  const home = installation(t, 4);
  withDatabase(home, (db) => {
    db.exec(`
      CREATE TABLE guard(value INTEGER CHECK (value > 0));
      PRAGMA ignore_check_constraints = ON;
      INSERT INTO guard VALUES (-1);
    `);
  });
  const check = async (reason: RegExp) => {
    const before = databaseFiles(home);
    await assert.rejects(migrateSpaces(home), reason);
    await assert.rejects(migrateSpaces(home, true), reason);
    assert.deepEqual(databaseFiles(home), before);
    assert.equal(Fs.existsSync(Path.join(home, "backups")), false);
  };
  await check(/failed SQLite quick_check/);
  withDatabase(home, (db) => {
    db.exec(`
      DROP TABLE guard;
      PRAGMA foreign_keys = OFF;
      INSERT INTO project_member VALUES ('missing','remote','project','2026-01-01');
    `);
  });
  await check(/invalid foreign key/);
});

test("an active host, interrupted rehearsal or unavailable backup folder leaves the original intact", async (t) => {
  const home = installation(t, 4);
  const backups = Path.join(home, "backups");
  const writer = new DatabaseSync(Path.join(home, "echo.sqlite.writer"));
  try {
    writer.exec("BEGIN EXCLUSIVE");
    await assert.rejects(migrateSpaces(home), /Stop the workspace host/);
    await assert.rejects(migrateSpaces(home, true), /Stop the workspace host/);
  } finally {
    writer.close();
  }
  withDatabase(home, (db) => {
    db.exec(`
      CREATE TRIGGER interrupt BEFORE UPDATE ON schema_meta WHEN NEW.key = 'schema_version'
        AND NEW.value = '11' BEGIN SELECT RAISE(ABORT, 'interrupted'); END;
    `);
  });
  const original = databaseFiles(home);
  await assert.rejects(migrateSpaces(home, true), /interrupted/);
  assert.deepEqual(databaseFiles(home), original);
  assert.equal(Fs.existsSync(backups), false);
  withDatabase(home, (db) => db.exec("DROP TRIGGER interrupt"));
  Fs.writeFileSync(backups, "keep");
  const before = databaseFiles(home);
  await assert.rejects(migrateSpaces(home, true), /EEXIST|ENOTDIR|regular directory/);
  assert.equal(Fs.readFileSync(backups, "utf8"), "keep");
  assert.deepEqual(databaseFiles(home), before);
});

test("interruption between Git and SQLite leaves a complete backup and blocks a false success", async (t) => {
  const { home, repo, saved, files } = fixture(t);
  withDatabase(home, (db) => {
    db.exec(`
      CREATE TRIGGER interrupt BEFORE UPDATE OF code_digest ON widget
        WHEN OLD.id = 'stable' AND NEW.code_digest <> OLD.code_digest
        BEGIN SELECT RAISE(ABORT, 'interrupted'); END;
    `);
  });
  const original = inspect(home);
  let backupPath: string | undefined;
  await assert.rejects(migrateSpaces(home, true), (error: unknown) => {
    assert(error instanceof Error && error.cause instanceof Error);
    assert.match(error.message, /complete pre-migration backup/);
    assert.match(error.cause.message, /interrupted/);
    backupPath = error.message.split("backup is at ")[1];
    return true;
  });
  assert(backupPath);
  assert.equal(Path.dirname(backupPath), Path.join(home, "backups"));
  assert.deepEqual(inspect(backupPath), original);
  const backupRepo = new WidgetRepository(backupPath);
  assert.deepEqual({ ...backupRepo.readFiles(slug) }, files);
  assert.equal(backupRepo.listHistory(slug)[0]?.commitSha, saved.commitSha);
  assert.equal(repo.listHistory(slug).length, 2);
  await assert.rejects(migrateSpaces(home, true), /source and database disagree/);
  const backups = Fs.readdirSync(Path.join(home, "backups"));
  assert.deepEqual(
    backups.filter((name) => name.startsWith("spaces-")),
    [Path.basename(backupPath)],
  );
  assert.equal(
    backups.some((name) => name.startsWith(".partial-")),
    false,
  );
});
