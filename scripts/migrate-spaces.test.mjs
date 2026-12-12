import assert from "node:assert/strict";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  ECHO_MIGRATIONS,
  LATEST_SCHEMA_VERSION,
  WidgetRepository,
} from "../.build/t3code/packages/echo-server/src/index.ts";
import { migrateSpaces, migrateWidgetSource } from "./migrate-spaces.ts";

const slug = "daily";
const source = [
  "throw Error('migration must never execute widget code');",
  "export async function read(ctx: WidgetContext) {",
  '  const copy = "é 🌍 .projects()"; // keep echoProjectId here',
  "  const list = await ctx.echo?.projects();",
  "  return list.map(p => ({ native: p.projectId, scope: p.echoProjectId }));",
  "}",
].join("\n");

function fixture(t, widgetSource = source) {
  const home = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-widget-migration-"));
  t.after(() => Fs.rmSync(home, { recursive: true, force: true }));
  const db = new DatabaseSync(Path.join(home, "echo.sqlite"));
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
  try {
    for (const migration of ECHO_MIGRATIONS.filter((m) => m.version <= 4)) db.exec(migration.sql);
    db.exec("INSERT INTO schema_meta VALUES ('schema_version','4'),('revision','31')");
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
  } finally {
    db.close();
  }
  return { home, repo, saved, files };
}

function inspect(home) {
  const db = new DatabaseSync(Path.join(home, "echo.sqlite"), { readOnly: true });
  try {
    const version = Number(
      db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get().value,
    );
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
  const initial = inspect(home);
  const plan = await migrateSpaces(home);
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
  assert.deepEqual(inspect(applied.backupPath), initial);
  const backupRepo = new WidgetRepository(applied.backupPath);
  assert.deepEqual({ ...backupRepo.readFiles(slug) }, files);
  assert.equal(backupRepo.listHistory(slug)[0].commitSha, saved.commitSha);
  const { version, widget } = inspect(home);
  assert.equal(version, LATEST_SCHEMA_VERSION);
  assert.equal(widget.origin, "imported");
  assert.equal(widget.status, "needs_approval");
  assert.equal(widget.manifest_digest, saved.manifestDigest);
  assert.notEqual(widget.code_digest, saved.codeDigest);
  assert.equal(widget.git_commit_sha, repo.listHistory(slug)[0].commitSha);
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
});

test("unsupported code and dirty working trees fail before altering the database or committing files", async (t) => {
  const { home, repo, files } = fixture(t, "const api=ctx.echo; api.projects();");
  await assert.rejects(migrateSpaces(home, true), /ambiguous SDK/);
  assert.equal(inspect(home).version, 4);
  assert.deepEqual({ ...repo.readFiles(slug) }, files);
  Fs.writeFileSync(Path.join(repo.repoRoot, slug, "draft.md"), "untracked");
  await assert.rejects(migrateSpaces(home, true), /uncommitted/);
  assert.equal(inspect(home).version, 4);
  assert.equal(repo.listHistory(slug).length, 1);
  assert.equal(Fs.existsSync(Path.join(home, "backups")), false);
});
