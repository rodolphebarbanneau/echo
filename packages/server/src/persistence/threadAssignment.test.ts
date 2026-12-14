// oxlint-disable effecttsgo/node-builtin-import -- Test an interrupted SQLite upgrade on an isolated copy.
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { EnvironmentId, ProjectId, SpaceId, ThreadId } from "@echo/contracts";
import { expect, it } from "vite-plus/test";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import { ECHO_MIGRATIONS } from "./migrations.ts";
import { OrchestrationDatabase } from "./OrchestrationDatabase.ts";
import { OrchestrationStore } from "./OrchestrationStore.ts";

const createdAt = "2024-01-01T00:00:00.000Z";
const environmentId = "remote" as EnvironmentId;
const projectId = "native" as ProjectId;
const a = "a" as SpaceId;
const b = "b" as SpaceId;

function createV10Copy(path: string) {
  const db = new DatabaseSync(path);
  try {
    for (const migration of ECHO_MIGRATIONS.filter((m) => m.version <= 10)) {
      db.exec(migration.sql);
      migration.migrateDocuments?.(db);
    }
    db.exec(`
      INSERT INTO schema_meta VALUES ('schema_version','10'), ('revision','42');
      INSERT INTO space (id, name, color, created_at, updated_at) VALUES
        ('a','One','#112233','${createdAt}','${createdAt}'),
        ('b','Two','#223344','${createdAt}','${createdAt}');
      INSERT INTO space_project VALUES ('a','remote','native','${createdAt}'),
        ('b','local','native','${createdAt}'),
        ('a','remote','shared','${createdAt}'), ('b','remote','shared','${createdAt}');
      INSERT INTO goal (id,space_id,title,created_at) VALUES
        ('ga','a','First','${createdAt}'), ('gb','b','Second','${createdAt}');
      INSERT INTO goal_check (id,goal_id,text,position) VALUES ('ca','ga','One',0), ('cb','gb','Two',0);
      INSERT INTO managed_thread (environment_id,thread_id,space_id,managed) VALUES
        ('remote','explicit-null',NULL,0), ('remote','explicit','b',1);
      INSERT INTO thread_link (id,check_id,environment_id,thread_id,role,created_at) VALUES
        ('1','ca','remote','explicit-null','works_for','${createdAt}'),
        ('2','ca','remote','explicit','works_for','${createdAt}'),
        ('3','ca','remote','conflict','works_for','${createdAt}'),
        ('4','cb','remote','conflict','works_for','${createdAt}'),
        ('5','cb','remote','proof','proof','${createdAt}'),
        ('6','cb','remote','work','works_for','${createdAt}');
      INSERT INTO effect_row (id,effect_class,kind,payload_json,payload_digest,gate_verdict,gate_reason,
        status,t3_command_id,attempts,created_at,space_id)
        VALUES ('old','steer','send_message','{"threadId":"explicit","environmentId":"remote","message":"old"}',
          'digest','allow','approved','done','old-command',1,'${createdAt}','b');
      INSERT INTO fleet_event (id,environment_id,thread_id,type,dedupe_key,observed_at) VALUES
        ('event','remote','work','needs_input','needs_input:remote:work:req','${createdAt}');
      INSERT INTO action (id,space_id,environment_id,thread_id,source,source_ref,dedupe_key,kind,ask,created_at)
        VALUES ('request','b','remote','work','t3_request','req','t3_request:remote:work:req','input','Continue?','${createdAt}');
      CREATE TRIGGER interrupt BEFORE UPDATE ON schema_meta WHEN NEW.key = 'schema_version' AND NEW.value = '11'
        BEGIN SELECT RAISE(ABORT, 'interrupted'); END;
    `);
  } finally {
    db.close();
  }
}

it("restarts v10 migration atomically, retaining authority and deferring offline identities", () => {
  const home = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-assignment-"));
  const file = Path.join(home, "copy.sqlite");
  try {
    createV10Copy(file);
    expect(() => new OrchestrationDatabase(file)).toThrow(/interrupted/);
    const rolledBack = new DatabaseSync(file);
    try {
      expect(
        rolledBack.prepare("SELECT value FROM schema_meta WHERE key = 'revision'").get()?.value,
      ).toBe("42");
      expect(
        rolledBack.prepare("SELECT 1 FROM sqlite_master WHERE name = 'thread_assignment'").get(),
      ).toBeUndefined();
      rolledBack.exec("DROP TRIGGER interrupt");
    } finally {
      rolledBack.close();
    }
    const db = new OrchestrationDatabase(file);
    let revision: number;
    try {
      const store = new OrchestrationStore(db, new ChangeFeed());
      const owner = (id: string) =>
        store.getThreadAssignment(environmentId, id as ThreadId)?.spaceId;
      expect(db.getRevision()).toBe(43);
      expect(owner("explicit-null")).toBeNull();
      expect(owner("explicit")).toBe(b);
      expect(owner("conflict")).toBeNull();
      expect(owner("work")).toBe(b);
      expect(store.actions.findActionByDedupeKey('t3_request:["remote","work"]:req')?.id).toBe(
        "request",
      );
      expect(db.db.prepare("SELECT dedupe_key FROM fleet_event").get()?.dedupe_key).toBe(
        'needs_input:["remote","work"]:req',
      );
      expect(owner("proof")).toBeUndefined();
      expect(owner("offline")).toBeUndefined();
      store.removeSpaceProject("test", a, environmentId, projectId);
      store.addSpaceProject("test", b, environmentId, projectId);
      const native = (id: string) => ({
        environmentId,
        threadId: id as ThreadId,
        projectId,
        createdAt,
      });
      const incoming = [
        ...["explicit-null", "explicit", "conflict", "work", "proof", "offline"].map(native),
        { ...native("shared"), projectId: "shared" as ProjectId },
        { ...native("new"), createdAt: "2099-01-01T00:00:00.000Z" },
      ];
      store.discoverThreads(environmentId, incoming);
      expect(owner("offline")).toBe(a);
      expect(owner("proof")).toBe(a);
      expect(owner("shared")).toBeNull();
      expect(owner("new")).toBe(b);
      expect(store.getManagedThread(environmentId, "proof" as ThreadId)).toBeNull();
      expect(store.goals.listLinksForThread(environmentId, "conflict" as ThreadId)).toHaveLength(2);
      const local = "local" as EnvironmentId;
      store.discoverThreads(local, [{ ...native("offline"), environmentId: local }]);
      expect(store.resolveThreadSpace(local, "offline" as ThreadId)).toBe(b);
      revision = db.getRevision();
      store.discoverThreads(environmentId, incoming);
      expect(db.getRevision()).toBe(revision);
    } finally {
      db.close();
    }
    const reopened = new OrchestrationDatabase(file);
    try {
      expect(reopened.getRevision()).toBe(revision);
      expect(reopened.db.prepare("SELECT COUNT(*) AS n FROM thread_assignment").get()?.n).toBe(9);
      expect(reopened.db.prepare("SELECT * FROM effect_row").all()).toMatchObject([
        {
          id: "old",
          space_id: "b",
          status: "done",
          t3_command_id: "old-command",
          attempts: 1,
          payload_json: '{"threadId":"explicit","environmentId":"remote","message":"old"}',
        },
      ]);
      expect(reopened.db.prepare("PRAGMA foreign_key_check").get()).toBeUndefined();
    } finally {
      reopened.close();
    }
  } finally {
    Fs.rmSync(home, { recursive: true, force: true });
  }
});
