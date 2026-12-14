// oxlint-disable effecttsgo/node-builtin-import -- isolated on-disk database and workspace fixtures.
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import { ECHO_MIGRATIONS } from "./migrations.ts";
import { OrchestrationDatabase } from "./OrchestrationDatabase.ts";
import { OrchestrationStore } from "./OrchestrationStore.ts";
import { migrateRootWorkspace } from "./rootWorkspaceMigration.ts";

const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
});

function fixture() {
  const echoHome = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-root-upgrade-"));
  cleanup.push(() => Fs.rmSync(echoHome, { recursive: true, force: true }));
  const file = Path.join(echoHome, "echo.sqlite");
  const old = new DatabaseSync(file);
  try {
    for (const migration of ECHO_MIGRATIONS.filter((m) => m.version <= 8)) {
      old.exec(migration.sql);
      migration.migrateDocuments?.(old);
    }
    old.exec(`
      INSERT INTO schema_meta VALUES ('schema_version','8'), ('revision','18');
      INSERT INTO echo_meta VALUES
        ('home_orchestrator_thread_id','"thr_echo_kept"','now'),
        ('home_orchestrator_profile','{"provider":"codex","model":"test","effort":"high"}','now');
      INSERT INTO board VALUES ('board_home_default',NULL,'board','My Home',1), ('custom',NULL,'travel','Home',0);
      INSERT INTO widget (id,kind,slug,manifest_json,manifest_digest,code_digest,updated_at,pending_board_id,builder_thread_id)
        VALUES ('widget','custom','weather','{"title":"Home weather"}','hash','hash','now','board_home_default','thr_echo_builder');
      INSERT INTO board_widget VALUES ('bw_home_brief','board_home_default','widget','l',7,1,'{"caption":"Home"}');
      INSERT INTO space (id,name,color,created_at,orchestrator_thread_id)
        VALUES ('space_1','Kestrel','#123456','now','thr_echo_space');
      INSERT INTO pending_wake VALUES ('wake','space_1','Routed from Home orchestrator: Home tasks','[]','now');
      INSERT INTO client_mutation VALUES ('keep','echo.boards.create','{"id":"board_home_default"}','now');
    `);
  } finally {
    old.close();
  }
  const previous = Path.join(echoHome, "orchestrators", "home");
  const current = Path.join(echoHome, "orchestrators", "root");
  Fs.mkdirSync(previous, { recursive: true });
  Fs.writeFileSync(Path.join(previous, "preserve.txt"), "keep");
  const open = () => {
    const database = new OrchestrationDatabase(file);
    cleanup.push(() => database.close());
    return new OrchestrationStore(database, new ChangeFeed());
  };
  return { file, echoHome, previous, current, open };
}

describe("Root scope upgrade", () => {
  it("preserves identifiers, board order, assignments, settings and user-authored text", () => {
    const { open, echoHome } = fixture();
    const store = open();
    const { db } = store.database;
    expect(Fs.readdirSync(Path.join(echoHome, "backups"))).toHaveLength(1);
    const snapshot = store.getSnapshot();
    expect(snapshot.boardWidgets[0]).not.toHaveProperty("layout");
    expect(snapshot).toMatchObject({
      revision: 20,
      rootOrchestratorThreadId: "thr_echo_kept",
      boards: [
        { id: "custom", title: "Home" },
        { id: "board_root_default", title: "My Home" },
      ],
      boardWidgets: [
        {
          id: "bw_root_brief",
          boardId: "board_root_default",
          position: 7,
          hidden: true,
          config: { caption: "Home" },
        },
      ],
    });
    expect(store.boards.getWidgetBySlug("weather")).toMatchObject({
      pendingBoardId: "board_root_default",
      appearance: null,
      manifest: { title: "Home weather" },
    });
    expect(store.getRootOrchestratorProfile()).toEqual({
      provider: "codex",
      model: "test",
      effort: "high",
    });
    expect(db.prepare("SELECT reason FROM pending_wake").get()?.reason).toBe(
      "Routed from Root: Home tasks",
    );
    expect(
      db.prepare("SELECT response_json FROM client_mutation WHERE mutation_id='keep'").get()
        ?.response_json,
    ).toBe("null");
    expect(db.prepare("SELECT key FROM echo_meta WHERE key GLOB 'home_*'").get()).toBeUndefined();
    expect(db.prepare("PRAGMA foreign_key_check").get()).toBeUndefined();
  });

  it("resumes a failed native update after the move, then never runs again", async () => {
    const { echoHome, open, current, previous } = fixture();
    const store = open();
    await expect(
      migrateRootWorkspace(
        {
          echoHome,
          syncInternalThreadTitle: async () => {
            throw new Error("offline");
          },
        },
        store,
      ),
    ).rejects.toThrow("offline");
    expect(Fs.existsSync(previous)).toBe(false);
    expect(Fs.readFileSync(Path.join(current, "preserve.txt"), "utf8")).toBe("keep");
    store.database.close();
    const restarted = open();
    const updates: unknown[] = [];
    await migrateRootWorkspace(
      {
        echoHome,
        syncInternalThreadTitle: async (input) => {
          updates.push(input);
        },
      },
      restarted,
    );
    expect(updates).toEqual([
      {
        previousWorkspacePath: previous,
        workspacePath: current,
        existingThreadId: "thr_echo_kept",
        title: "Echo Orchestrator",
      },
      {
        workspacePath: Path.join(echoHome, "orchestrators", "space_1"),
        existingThreadId: "thr_echo_space",
        title: "Echo Orchestrator - Kestrel",
      },
      {
        workspacePath: Path.join(echoHome, "widget-builders", "weather"),
        existingThreadId: "thr_echo_builder",
        title: "Echo Widget - Home weather",
      },
    ]);
    await migrateRootWorkspace(
      {
        echoHome,
        syncInternalThreadTitle: async () => {
          throw new Error("ran twice");
        },
      },
      restarted,
    );
  });

  it("never overwrites a conflicting workspace or marks the move complete", async () => {
    const { echoHome, open, previous, current } = fixture();
    const store = open();
    Fs.mkdirSync(current);
    Fs.writeFileSync(Path.join(current, "preserve.txt"), "other");
    await expect(migrateRootWorkspace({ echoHome }, store)).rejects.toThrow("workspace conflict");
    expect(Fs.readFileSync(Path.join(current, "preserve.txt"), "utf8")).toBe("other");
    expect(Fs.readFileSync(Path.join(previous, "preserve.txt"), "utf8")).toBe("keep");
    expect(
      store.database.db
        .prepare("SELECT value FROM schema_meta WHERE key = 'root_workspace_pending'")
        .get()?.value,
    ).toBe("1");
  });
});
