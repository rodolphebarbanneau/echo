// oxlint-disable effecttsgo/node-builtin-import -- Real SQLite files exercise backup and restart boundaries.
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { EnvironmentId, RunId, SpaceId, ThreadId } from "@echo/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import { ECHO_MIGRATIONS, LATEST_SCHEMA_VERSION } from "./migrations.ts";
import { OrchestrationDatabase } from "./OrchestrationDatabase.ts";
import { OrchestrationStore } from "./OrchestrationStore.ts";

const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
});

const environmentId = "remote" as EnvironmentId;
const threadId = "worker" as ThreadId;
const spaceId = "a" as SpaceId;
const legacyItems = JSON.stringify([{ id: "1", kind: "decision", text: "Choose retention?" }]);
const legacyReport = JSON.stringify({
  summary: "Partial result",
  structured: false,
  captured: true,
});
const versionOf = (db: DatabaseSync) =>
  db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get()?.value;

function fixture(version: 13 | 14 | 21 | 22) {
  const home = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-worker-upgrade-"));
  cleanup.push(() => Fs.rmSync(home, { recursive: true, force: true }));
  const file = Path.join(home, "echo.sqlite");
  const old = new DatabaseSync(file);
  try {
    old.exec("PRAGMA foreign_keys=ON");
    for (const migration of ECHO_MIGRATIONS.filter((m) => m.version <= version)) {
      old.exec(migration.sql);
      migration.migrateDocuments?.(old);
    }
    old
      .prepare("INSERT INTO schema_meta VALUES ('schema_version',?),('revision','50')")
      .run(String(version));
    old.exec(`
      INSERT INTO space(id,name,color,created_at) VALUES ('a','One','#111','2026-01-01'),('b','Two','#222','2026-01-01');
      INSERT INTO environment(environment_id,name,role,endpoint_url,session_secret_ref,status,scopes_json)
        VALUES ('remote','Test machine','worker','http://localhost','test','connected','["orchestration:read","orchestration:operate"]');
      INSERT INTO space_project VALUES ('a','remote','project','2026-01-01');
      INSERT INTO thread_assignment VALUES
        ('remote','worker','a','worker',10), ('remote','moved','b','move',40);
      INSERT INTO managed_thread(environment_id,thread_id,space_id,managed,launched_by_echo)
        VALUES ('remote','worker','a',1,1),('remote','moved','b',1,0);
      INSERT INTO action(id,space_id,environment_id,thread_id,source,source_ref,dedupe_key,kind,ask,status,created_at)
        VALUES ('pending','a','remote','worker','engine','partial','pending','input','Choose retention?','open','2026-01-01'),
          ('later','a','remote','worker','t3_request','waiting','later','input','Choose region?','snoozed','2026-01-01'),
          ('answered','a','remote','worker','engine','done','answered','input','Continue?','resolved','2026-01-01');
      UPDATE action SET snoozed_until='2026-12-30' WHERE id='later';
      UPDATE action SET resolved_by='user',resolution_json='{"optionId":"yes"}',resolved_at='2026-01-02' WHERE id='answered';
      INSERT INTO effect_row(id,action_id,space_id,effect_class,kind,payload_json,payload_digest,gate_verdict,gate_reason,status,t3_command_id,attempts,created_at)
        VALUES ('flight','answered','a','steer','send_message','{"threadId":"worker","environmentId":"remote","message":"Proceed"}',
          'digest','allow','approved','executing','native-command',1,'2026-01-02');
      INSERT INTO fleet_event(id,environment_id,thread_id,run_id,type,payload_json,dedupe_key,observed_at) VALUES
        ('done','remote','worker','r1','run_settled','{"projectId":"project","status":"completed","ordinal":1,"latestReply":"Reviewed"}','done','2026-01-01'),
        ('partial','remote','worker','r2','run_settled','{"projectId":"project","status":"completed","ordinal":2,"replyTruncated":true,"latestReply":"Partial"}','partial',datetime('now')),
        ('stale','remote','moved','r3','run_settled','{"projectId":"project","status":"failed","ordinal":3}','stale',datetime('now')),
        ('prunable','remote','unmanaged','r4','run_settled','{"status":"completed"}','prunable','2026-01-02');
    `);
    if (version === 14) {
      old.exec(`
        UPDATE fleet_event SET processed_at=observed_at;
        INSERT INTO worker_operation(id,space_id,tool,created_at,effect_id,state)
          VALUES ('op','a','echo_send_message','2026-01-02','flight','executing');
        INSERT INTO root_route(id,space_id,message,created_at) VALUES ('route','a','Review','2026-01-02');
      `);
      const insert =
        old.prepare(`INSERT INTO worker_result(id,space_id,environment_id,thread_id,run_id,assignment_revision,received_at,report_json,items_json,handled_at)
        VALUES (?,'a','remote',?,?,10,'2026-01-02',?,?,?)`);
      insert.run("partial", "worker", "r2", legacyReport, legacyItems, null);
      insert.run(
        "done",
        "worker",
        "r1",
        legacyReport,
        JSON.stringify([
          {
            id: "1",
            kind: "review",
            text: "Review",
            disposition: { kind: "handled", reason: "Accepted proof" },
          },
        ]),
        "2026-01-03",
      );
      insert.run("stale", "moved", "r3", legacyReport, legacyItems, null);
    }
  } finally {
    old.close();
  }
  return { file, backups: Path.join(home, "backups") };
}

function inspect(file: string, read: (db: DatabaseSync) => void) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    read(db);
  } finally {
    db.close();
  }
}
function open(file: string, check: (database: OrchestrationDatabase) => void) {
  const database = new OrchestrationDatabase(file);
  try {
    check(database);
  } finally {
    database.close();
  }
}

describe("Worker recovery upgrades", () => {
  it("preserves old decisions and pending operations without manufacturing a project selection or delivery", () => {
    const { file } = fixture(22);
    const old = new DatabaseSync(file);
    try {
      old.exec(`INSERT INTO worker_operation(id,space_id,tool,created_at,effect_id,state)
        VALUES ('launch','a','echo_launch_thread','2026-01-02','launch','needs_approval')`);
    } finally {
      old.close();
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      open(file, ({ db }) => {
        expect(
          db.prepare("SELECT id,state,effect_id,project_request_json FROM worker_operation").all(),
        ).toEqual([
          {
            id: "launch",
            state: "needs_approval",
            effect_id: "launch",
            project_request_json: null,
          },
        ]);
        expect(
          db.prepare("SELECT id,status,review_revision FROM action ORDER BY id").all(),
        ).toEqual([
          { id: "answered", status: "resolved", review_revision: 0 },
          { id: "later", status: "snoozed", review_revision: 0 },
          { id: "pending", status: "open", review_revision: 0 },
        ]);
        expect(() =>
          db.exec(`INSERT INTO worker_operation(id,space_id,tool,created_at,effect_id,state)
          VALUES ('other','a','echo_launch_thread','2026-01-03','launch','executed')`),
        ).toThrow(/unique/i);
      });
    }
  });

  it("removes old recovery previews and replay copies without losing decisions or snoozes", () => {
    const { file } = fixture(21);
    const old = new DatabaseSync(file);
    try {
      old.exec(`
        INSERT INTO goal(id, space_id, title, created_at) VALUES ('goal','a','Keep','now');
        INSERT INTO goal_check(id, goal_id, text, position) VALUES ('check','goal','Keep',0);
        INSERT INTO action(id,space_id,source,dedupe_key,kind,ask,status,created_at)
          VALUES ('closed','a','engine','closed','failed','Old','dismissed','now'),
            ('expired','a','engine','expired','failed','Old','expired','now'),
            ('other','a','orchestrator','worker-recovery:other','input','Keep','open','now');
        UPDATE action SET source='engine',kind='failed',dedupe_key='worker-recovery:'||id,
          check_id='check',ask='Resume work on “Private title”?',summary='Showing 5 of 9 reports.',
          evidence_json='[{"kind":"excerpt","title":"Private title","markdown":"Private excerpt"}]'
          WHERE id<>'other';
        INSERT INTO client_mutation
          SELECT id,'echo.actions.snooze',json_object('id',id,'ask',ask),'now' FROM action;
        INSERT INTO widget(id,kind,slug,manifest_digest,code_digest,updated_at)
          VALUES ('widget','custom','board','hash','hash','now');
        INSERT INTO widget_snapshot(widget_id,size,tree_json,data_json,refreshed_at) VALUES
          ('widget','s','{"title":"Resume work on “Private title”?"}',NULL,'now'),
          ('widget','m',NULL,'{"items":[{"text":"Private excerpt"}]}','now'),
          ('widget','l','{"title":"Showing 5 of 9 reports."}',NULL,'now'),
          ('widget','xl','{"title":"Keep"}','{"id":"other"}','now');
      `);
    } finally {
      old.close();
    }
    for (let restart = 0; restart < 2; restart++)
      open(file, (database) => {
        const { db } = database;
        expect(database.getRevision()).toBe(51);
        const rows = db.prepare("SELECT * FROM action WHERE source='engine' ORDER BY id").all();
        expect(rows).toMatchObject([
          {
            id: "answered",
            status: "resolved",
            resolved_by: "user",
            resolution_json: '{"optionId":"yes"}',
            resolved_at: "2026-01-02",
          },
          { id: "closed", status: "dismissed" },
          { id: "expired", status: "expired" },
          { id: "later", status: "snoozed", snoozed_until: "2026-12-30" },
          { id: "pending", status: "open" },
        ]);
        for (const row of rows)
          expect(row).toMatchObject({
            ask: "Review unfinished worker reports?",
            summary: "The Orchestrator left work unassigned after reviewing worker reports.",
            evidence_json: "[]",
            environment_id: null,
            thread_id: null,
            check_id: null,
            source_ref: null,
          });
        expect(db.prepare("SELECT ask FROM action WHERE id='other'").get()?.ask).toBe("Keep");
        expect(
          db.prepare("SELECT count(*) n FROM client_mutation WHERE response_json='null'").get()?.n,
        ).toBe(5);
        expect(
          db.prepare("SELECT response_json FROM client_mutation WHERE mutation_id='other'").get()
            ?.response_json,
        ).toBe('{"id":"other","ask":"Keep"}');
        expect(db.prepare("SELECT size FROM widget_snapshot").all()).toEqual([{ size: "xl" }]);
      });
  });

  it("keeps the existing revision when no recovery preview needs repair", () => {
    const { file } = fixture(21);
    open(file, (database) => expect(database.getRevision()).toBe(50));
  });

  it("preserves v16 routes through a failed upgrade, retries and destination deletion", () => {
    const { file } = fixture(14);
    const old = new DatabaseSync(file);
    try {
      for (const m of ECHO_MIGRATIONS.filter((m) => m.version === 15 || m.version === 16)) {
        old.exec(m.sql);
        m.migrateDocuments?.(old);
      }
      old.exec(`UPDATE schema_meta SET value='16' WHERE key='schema_version';
        INSERT INTO space(id,name,color,created_at) VALUES ('temporary','Tmp','#111','2026-01-01');
        INSERT INTO root_route(id,space_id,message,created_at,parent_id,attempts,return_attempts,outcome)
        VALUES ('child','temporary','Follow up','2026-01-01','root',2,1,'Recorded');
        CREATE TRIGGER cut BEFORE UPDATE ON schema_meta WHEN NEW.key='schema_version' AND NEW.value='17'
        BEGIN SELECT RAISE(ABORT,'interrupted'); END;`);
    } finally {
      old.close();
    }
    expect(() => new OrchestrationDatabase(file)).toThrow(/interrupted/);
    const raw = new DatabaseSync(file);
    try {
      expect(versionOf(raw)).toBe("16");
      expect(
        raw.prepare("SELECT count(*) n FROM pragma_foreign_key_list('root_route')").get()?.n,
      ).toBe(1);
      expect(
        raw
          .prepare(
            "SELECT count(*) n FROM pragma_table_info('worker_capture') WHERE name='user_message_id'",
          )
          .get()?.n,
      ).toBe(0);
      raw.exec("DROP TRIGGER cut");
    } finally {
      raw.close();
    }
    for (let i = 0; i < 3; i++)
      open(file, ({ db }) => {
        db.exec("DELETE FROM space WHERE id='temporary'");
        expect(db.prepare("SELECT * FROM root_route WHERE id='child'").get()).toMatchObject({
          parent_id: "root",
          space_id: "temporary",
          attempts: 2,
          return_attempts: 1,
          outcome: "Recorded",
          dependencies_json: "[]",
          request_key: null,
        });
        expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      });
  });
  it.each([13, 14] as const)(
    "backs up v%i and retains ownership, decisions and command identity after two restarts",
    (version) => {
      const { file, backups } = fixture(version);
      for (let restart = 0; restart <= 2; restart++)
        open(file, (database) => {
          const { db } = database;
          const store = new OrchestrationStore(database, new ChangeFeed());
          expect(versionOf(db)).toBe(String(LATEST_SCHEMA_VERSION));
          expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
          expect(
            db.prepare("SELECT id,status,snoozed_until,resolved_by FROM action ORDER BY id").all(),
          ).toMatchObject([
            { id: "answered", status: "resolved", resolved_by: "user" },
            { id: "later", status: "snoozed", snoozed_until: "2026-12-30" },
            { id: "pending", status: "open" },
          ]);
          expect(store.actions.listExecutingEffects()).toMatchObject([
            { id: "flight", actionId: "answered", attempts: 1, t3CommandId: "native-command" },
          ]);
          expect(db.prepare("SELECT * FROM action_delivery").all()).toHaveLength(0);
          expect(db.prepare("SELECT * FROM worker_command_receipt").all()).toHaveLength(0);
          if (version === 13) {
            expect(
              store.listUnprocessedFleetEvents(environmentId, threadId).map((e) => e.id),
            ).toEqual(["partial"]);
            expect(
              store.listUnprocessedFleetEvents(environmentId, "moved" as ThreadId),
            ).toHaveLength(0);
            expect(db.prepare("SELECT * FROM worker_result").all()).toHaveLength(0);
            return;
          }
          // Exercise the same broad retention delete that previously cascaded into the inbox.
          db.exec("DELETE FROM fleet_event WHERE processed_at IS NOT NULL");
          expect(db.prepare("SELECT id FROM fleet_event ORDER BY id").all()).toEqual([
            { id: "done" },
            { id: "partial" },
            { id: "stale" },
          ]);
          expect(
            db
              .prepare(
                "SELECT id,source_event_id,revision,items_json,report_json,handled_at FROM worker_result ORDER BY id",
              )
              .all(),
          ).toMatchObject([
            { id: "done", source_event_id: "done", revision: 1, handled_at: "2026-01-03" },
            {
              id: "partial",
              source_event_id: "partial",
              revision: 1,
              items_json: legacyItems,
              report_json: legacyReport,
              handled_at: null,
            },
            { id: "stale", source_event_id: "stale", revision: 1, handled_at: null },
          ]);
          expect(
            db
              .prepare(
                "SELECT run_id,capture_state,assignment_revision FROM worker_capture ORDER BY run_id",
              )
              .all(),
          ).toEqual([
            { run_id: "r1", capture_state: "complete", assignment_revision: 10 },
            { run_id: "r2", capture_state: "missing", assignment_revision: 10 },
            { run_id: "r3", capture_state: "missing", assignment_revision: 10 },
          ]);
          expect(
            store.canAccessWorkerResult(environmentId, threadId, spaceId, 10, "r2" as RunId),
          ).toBe(true);
          expect(
            store.canAccessWorkerResult(
              environmentId,
              "moved" as ThreadId,
              spaceId,
              10,
              "r3" as RunId,
            ),
          ).toBe(false);
          expect(
            store.canAccessWorkerResult(
              environmentId,
              "moved" as ThreadId,
              "b" as SpaceId,
              40,
              "r3" as RunId,
            ),
          ).toBe(false);
          expect(
            db
              .prepare(
                "SELECT source_id,owner_revision FROM worker_job WHERE kind='analysis' AND source_id<>'stale'",
              )
              .all(),
          ).toEqual([{ source_id: "partial", owner_revision: 10 }]);
          expect(db.prepare("SELECT id,effect_id,state FROM worker_operation").all()).toEqual([
            { id: "op", effect_id: "flight", state: "executing" },
          ]);
          expect(db.prepare("SELECT id,parent_id FROM root_route").all()).toEqual([
            { id: "route", parent_id: "route" },
          ]);
        });
      const names = Fs.readdirSync(backups);
      expect(names).toHaveLength(1);
      inspect(Path.join(backups, names[0]!), (backup) => {
        expect(versionOf(backup)).toBe(String(version));
        expect(backup.prepare("SELECT count(*) AS n FROM fleet_event").get()?.n).toBe(4);
        expect(
          backup.prepare("SELECT name FROM sqlite_master WHERE name='worker_capture'").get(),
        ).toBeUndefined();
      });
    },
  );

  it("rolls back both migrations and the complete backfill if the delivery schema checkpoint fails", () => {
    const { file } = fixture(14);
    const old = new DatabaseSync(file);
    old.exec(`CREATE TRIGGER cut BEFORE UPDATE ON schema_meta WHEN NEW.key='schema_version' AND NEW.value='16'
      BEGIN SELECT RAISE(ABORT,'interrupted'); END;`);
    old.close();
    expect(() => new OrchestrationDatabase(file)).toThrow(/interrupted/);
    const raw = new DatabaseSync(file);
    try {
      expect(versionOf(raw)).toBe("14");
      expect(
        raw
          .prepare(
            "SELECT name FROM sqlite_master WHERE name IN ('worker_capture','worker_job','action_delivery')",
          )
          .all(),
      ).toEqual([]);
      expect(
        raw
          .prepare("SELECT name FROM pragma_table_info('worker_result') WHERE name='revision'")
          .get(),
      ).toBeUndefined();
      expect(
        raw.prepare("SELECT report_json,items_json FROM worker_result WHERE id='partial'").get(),
      ).toEqual({ report_json: legacyReport, items_json: legacyItems });
      raw.exec("DROP TRIGGER cut");
    } finally {
      raw.close();
    }
    open(file, ({ db }) => {
      expect(versionOf(db)).toBe(String(LATEST_SCHEMA_VERSION));
      expect(db.prepare("SELECT count(*) AS n FROM worker_capture").get()?.n).toBe(3);
      expect(db.prepare("SELECT count(*) AS n FROM worker_result").get()?.n).toBe(3);
    });
  });
});
