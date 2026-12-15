// oxlint-disable effecttsgo/node-builtin-import -- Real SQLite files verify schema 17/18 to 19 migration invariants.
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { EnvironmentId, ProjectId, SpaceId } from "@echo/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import { ECHO_MIGRATIONS, LATEST_SCHEMA_VERSION } from "../persistence/migrations.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { inspectFileAccess } from "./access.ts";
import type { InspectionSource } from "./types.ts";

const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
});

const master = "env_master" as EnvironmentId;
const spaceId = "space_1" as SpaceId;

function sourceFor(
  workspaceRoot = "/work/demo",
  createdAt = "2026-01-01T00:00:00.000Z",
): InspectionSource {
  return {
    project: { name: "Demo", workspaceRoot, repositoryIdentity: null },
    createdAt,
    checkFileSupport: async () => {},
    ensureCurrent: () => {},
    rpc: async () => {
      throw new Error("unused");
    },
    readThread: async () => null,
    readFile: async () => "ok",
  };
}

function buildLegacyDb(version: 17 | 18, seed: (db: DatabaseSync) => void) {
  const home = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-file-access-migration-"));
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
      .prepare("INSERT INTO schema_meta VALUES ('schema_version',?),('revision','10')")
      .run(String(version));
    old.exec(`
      INSERT INTO space(id,name,color,created_at) VALUES ('${spaceId}','Loftline','#123456','2026-01-01');
      INSERT INTO environment(environment_id,name,role,endpoint_url,session_secret_ref,status,scopes_json)
        VALUES ('${master}','Master','master','http://127.0.0.1','master:loopback','connected','["orchestration:read","orchestration:operate"]');
    `);
    seed(old);
  } finally {
    old.close();
  }
  const database = new OrchestrationDatabase(file, master);
  cleanup.push(() => database.close());
  const store = new OrchestrationStore(database, new ChangeFeed());
  return { database, store };
}

describe("project file access migration and defaults", () => {
  it("lets a pre-schema-18 link opt out while the first read pins its folder", () => {
    const { database, store } = buildLegacyDb(17, (db) => {
      db.exec(`INSERT INTO space_project VALUES ('${spaceId}','${master}','legacy','2026-01-01');`);
    });
    expect(
      database.db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get()?.value,
    ).toBe(String(LATEST_SCHEMA_VERSION));
    const target = { spaceId, environmentId: master, projectId: "legacy" as ProjectId };
    const source = sourceFor();
    const access = inspectFileAccess(store, target, source, "README.md");
    expect(access).toMatchObject({
      grant: { revision: expect.any(String), workspaceRoot: null },
      explicit: false,
      policy: { wholeProject: true, locations: [] },
      orchestrator: { status: "available" },
    });
    expect(inspectFileAccess(store, target, sourceFor(), ".env").orchestrator.status).toBe(
      "inaccessible",
    );
    const revision = access.grant!.revision;
    expect(
      store.pinDefaultFileAccess(
        spaceId,
        master,
        target.projectId,
        revision,
        source.project.workspaceRoot,
        source.createdAt,
      ),
    ).toBe(true);
    expect(store.getFileAccess(spaceId, master, target.projectId)?.revision).toBe(revision);
    store.setFileAccess("user:admin", spaceId, master, target.projectId, revision, null, null, {
      wholeProject: false,
      locations: [],
    });
    expect(inspectFileAccess(store, target, sourceFor(), "README.md")).toMatchObject({
      explicit: true,
      orchestrator: { status: "inaccessible" },
    });
  });

  it("keeps malformed and noncanonical schema-18 policies closed", () => {
    const policies = [
      "{",
      "{}",
      '{"wholeProject":false,"locations":"invalid"}',
      '{"locations":[],"wholeProject":false}',
      '{"wholeProject":false,"locations":[],"other":true}',
    ];
    const { store } = buildLegacyDb(18, (db) => {
      const link = db.prepare("INSERT INTO space_project VALUES (?,?,?,'2026-01-01')");
      const save = db.prepare("INSERT INTO space_file_access VALUES (?,?,?,NULL,NULL,?,?)");
      for (const [index, policy] of policies.entries()) {
        const id = "project_" + index;
        link.run(spaceId, master, id);
        save.run(spaceId, master, id, policy, "rev_" + index);
      }
    });
    for (const index of policies.keys()) {
      const target = {
        spaceId,
        environmentId: master,
        projectId: ("project_" + index) as ProjectId,
      };
      expect(inspectFileAccess(store, target, sourceFor(), "README.md")).toMatchObject({
        explicit: true,
        policy: { wholeProject: false, locations: [] },
        orchestrator: { status: "inaccessible" },
      });
    }
  });

  it("matches an opt-out to the current link on the same machine and in the same Space", () => {
    const other = "space_2" as SpaceId;
    const worker = "env_worker" as EnvironmentId;
    const project = "shared" as ProjectId;
    const { store } = buildLegacyDb(18, (db) => {
      db.exec(`
        INSERT INTO space(id,name,color,created_at) VALUES ('${other}','Other','#123456','2026-01-01');
        INSERT INTO space_project VALUES
          ('${spaceId}','${master}','${project}','2026-01-01'),
          ('${spaceId}','${worker}','${project}','2026-01-01'),
          ('${other}','${master}','${project}','2026-01-01');
        INSERT INTO activity(id,at,actor,verb,subject_type,subject_id,detail_json) VALUES
          ('a1','2026-01-01','user:1','space.file_access_updated','space','${spaceId}','{"environmentId":"${master}","projectId":"${project}"}'),
          ('a2','2026-01-01','user:1','space.member_added','space','${spaceId}','{"environmentId":"${worker}","projectId":"${project}"}'),
          ('a3','2026-01-01','user:1','space.member_added','space','${other}','{"environmentId":"${master}","projectId":"${project}"}');
      `);
    });
    expect(store.getFileAccess(spaceId, master, project)).toMatchObject({
      explicit: true,
      policy: { wholeProject: false, locations: [] },
    });
    expect(store.getFileAccess(spaceId, worker, project)?.explicit).toBe(false);
    expect(store.getFileAccess(other, master, project)?.explicit).toBe(false);
  });

  it("preserves explicit opt-outs and allowlists while enabling unedited schema-18 links", () => {
    const { store } = buildLegacyDb(18, (db) => {
      db.exec(`
        INSERT INTO space_project VALUES
          ('${spaceId}','${master}','unedited','2026-01-01'),
          ('${spaceId}','${master}','opted_out','2026-01-01'),
          ('${spaceId}','${master}','allowlist','2026-01-01'),
          ('${spaceId}','${master}','whole_explicit','2026-01-01'),
          ('${spaceId}','${master}','relinked','2026-01-02');
        INSERT INTO space_file_access(space_id,environment_id,project_id,workspace_root,project_created_at,policy,revision) VALUES
          ('${spaceId}','${master}','unedited',NULL,NULL,'{"wholeProject":false,"locations":[]}','rev_unedited'),
          ('${spaceId}','${master}','opted_out',NULL,NULL,'{"wholeProject":false,"locations":[]}','rev_opted_out'),
          ('${spaceId}','${master}','allowlist','/work/allow','2026-01-01T00:00:00.000Z','{"wholeProject":false,"locations":[{"kind":"file","path":"README.md"}]}','rev_allowlist'),
          ('${spaceId}','${master}','whole_explicit','/work/whole','2026-01-01T00:00:00.000Z','{"wholeProject":true,"locations":[]}','rev_whole'),
          ('${spaceId}','${master}','relinked',NULL,NULL,'{"wholeProject":false,"locations":[]}','rev_relinked');
        INSERT INTO activity(id,at,actor,verb,subject_type,subject_id,detail_json) VALUES
          ('a1','2026-01-01','user:1','space.member_added','space','${spaceId}','{"environmentId":"${master}","projectId":"unedited"}'),
          ('a2','2026-01-01','user:1','space.member_added','space','${spaceId}','{"environmentId":"${master}","projectId":"opted_out"}'),
          ('a3','2026-01-01','user:1','space.file_access_updated','space','${spaceId}','{"environmentId":"${master}","projectId":"opted_out","wholeProject":false,"locationCount":0}'),
          ('a4','2026-01-01','user:1','space.member_added','space','${spaceId}','{"environmentId":"${master}","projectId":"relinked"}'),
          ('a5','2026-01-01','user:1','space.file_access_updated','space','${spaceId}','{"environmentId":"${master}","projectId":"relinked","wholeProject":false,"locationCount":0}'),
          ('a6','2026-01-02','user:1','space.member_removed','space','${spaceId}','{"environmentId":"${master}","projectId":"relinked"}'),
          ('a7','2026-01-02','user:1','space.member_added','space','${spaceId}','{"environmentId":"${master}","projectId":"relinked"}');
      `);
    });

    // 1. Unedited Alpha 10-12 link -> migrated to default read-only access.
    expect(store.getFileAccess(spaceId, master, "unedited" as ProjectId)).toMatchObject({
      explicit: false,
      workspaceRoot: null,
      policy: { wholeProject: true, locations: [] },
      revision: "rev_unedited",
    });
    expect(
      inspectFileAccess(
        store,
        { spaceId, environmentId: master, projectId: "unedited" as ProjectId },
        sourceFor(),
        "src/app.ts",
      ).orchestrator.status,
    ).toBe("available");

    // 2. Explicitly opted-out Alpha 10-12 link -> MUST remain explicitly Off.
    expect(store.getFileAccess(spaceId, master, "opted_out" as ProjectId)).toMatchObject({
      explicit: true,
      workspaceRoot: null,
      policy: { wholeProject: false, locations: [] },
      revision: "rev_opted_out",
    });
    expect(
      inspectFileAccess(
        store,
        { spaceId, environmentId: master, projectId: "opted_out" as ProjectId },
        sourceFor(),
        "README.md",
      ).orchestrator.status,
    ).toBe("inaccessible");

    // 3. Explicit allowlist -> preserved with pinned root and exact path restriction.
    const allowTarget = { spaceId, environmentId: master, projectId: "allowlist" as ProjectId };
    expect(store.getFileAccess(spaceId, master, allowTarget.projectId)).toMatchObject({
      explicit: true,
      workspaceRoot: "/work/allow",
    });
    expect(
      inspectFileAccess(store, allowTarget, sourceFor("/work/allow"), "README.md").orchestrator
        .status,
    ).toBe("available");
    expect(
      inspectFileAccess(store, allowTarget, sourceFor("/work/allow"), "other.ts").orchestrator
        .status,
    ).toBe("inaccessible");
    expect(
      inspectFileAccess(store, allowTarget, sourceFor("/work/moved"), "README.md").orchestrator
        .status,
    ).toBe("inaccessible");

    // 4. Explicit whole-project grant -> preserved with pinned root check.
    const wholeTarget = {
      spaceId,
      environmentId: master,
      projectId: "whole_explicit" as ProjectId,
    };
    expect(store.getFileAccess(spaceId, master, wholeTarget.projectId)).toMatchObject({
      explicit: true,
      workspaceRoot: "/work/whole",
    });
    expect(
      inspectFileAccess(store, wholeTarget, sourceFor("/work/whole"), "any.ts").orchestrator.status,
    ).toBe("available");
    expect(
      inspectFileAccess(store, wholeTarget, sourceFor("/work/other"), "any.ts").orchestrator.status,
    ).toBe("inaccessible");

    // 5. Link that was opted out before unlink+relink (newer member_added) -> unedited default.
    expect(store.getFileAccess(spaceId, master, "relinked" as ProjectId)).toMatchObject({
      explicit: false,
      policy: { wholeProject: true, locations: [] },
    });
    expect(
      inspectFileAccess(
        store,
        { spaceId, environmentId: master, projectId: "relinked" as ProjectId },
        sourceFor(),
        "README.md",
      ).orchestrator.status,
    ).toBe("available");
  });
});
