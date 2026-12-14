// oxlint-disable effecttsgo/node-builtin-import -- The integration fixture creates and removes isolated, on-disk state synchronously.
import { nowIso } from "../time.ts";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ECHO_RPC_METHODS, EchoSnapshot } from "@echo/contracts";
import * as Schema from "effect/Schema";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import { ECHO_MIGRATIONS } from "./migrations.ts";
import { OrchestrationDatabase } from "./OrchestrationDatabase.ts";
import { canonicalJson, sha256Hex } from "../recordIdentity.ts";
import { OrchestrationStore } from "./OrchestrationStore.ts";

const decodeSnapshot = Schema.decodeSync(EchoSnapshot);
const date = "2026-07-14T08:03:00.000Z";
const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function alphaFive() {
  const home = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-alpha-five-"));
  cleanups.push(() => Fs.rmSync(home, { recursive: true, force: true }));
  const file = Path.join(home, "echo.sqlite");
  const old = new DatabaseSync(file);
  try {
    for (const migration of ECHO_MIGRATIONS.filter((m) => m.version <= 4)) old.exec(migration.sql);
    old.exec(`
      INSERT INTO schema_meta VALUES ('schema_version','4'),('revision','31');
      INSERT INTO echo_project VALUES
        ('proj_original','Client A','#aa5500','active','thr_live','${date}'),
        ('proj_other','Other','#00aaff','archived',NULL,'${date}');
      INSERT INTO project_member VALUES
        ('proj_original','env_a','native','${date}'),
        ('proj_original','env_b','native','${date}'),
        ('proj_other','env_a','native','${date}');
      INSERT INTO project_policy (
        echo_project_id,review_max_rounds,machines_json,orchestrator_profile_json,budgets_json,updated_at
      ) VALUES ('proj_original',5,'["env_b","env_a"]','{"provider":"codex","model":"test-model"}',
        '{"orchestratorRunsPerHour":6,"orchestratorRunsPerDay":90,"maxAutoFollowUpsWithoutProgress":4,"maxToolCallsPerRun":12}',
        '${date}');
      INSERT INTO learned_rule VALUES ('rule','proj_original','ask before deploy',1,NULL,'${date}');
      INSERT INTO goal (id,echo_project_id,title,created_at,status,achieved_at)
        VALUES ('goal','proj_original','Keep this goal','${date}','achieved','${date}');
      INSERT INTO goal_check (
        id,goal_id,text,position,verifier_kind,verifier_config_json,verifier_approval_digest,met,proof_kind,proof_text
      ) VALUES ('check','goal','Test',0,'command',
        '{"kind":"command","environmentId":"env_a","projectId":"native","command":"npm test","timeoutMs":3000}',
        'original-approval',1,'verifier','original-proof'),
        ('human','goal','Reviewed',1,'command',
        '{"kind":"command","environmentId":"env_a","projectId":"native","command":"npm test","timeoutMs":3000}',
        'old-approval',1,'attestation','Manual review');
      INSERT INTO thread_link (id,check_id,environment_id,thread_id,created_at)
        VALUES ('link','check','env_a','thread','${date}');
      INSERT INTO managed_thread (environment_id,thread_id,echo_project_id,managed,review_round)
        VALUES ('env_a','thread','proj_original',1,2);
      INSERT INTO wake (id,echo_project_id,reason,status,orchestrator_thread_id,created_at)
        VALUES ('wake','proj_original','Original wake','settled','thr_live','${date}');
      INSERT INTO action (
        id,echo_project_id,check_id,source,dedupe_key,kind,ask,status,created_at,resolved_by,
        resolution_json,side_chat_thread_id,ask_history_json
      ) VALUES ('decision','proj_original','check','orchestrator','original','review','Proceed?','resolved',
        '${date}','user','{"note":"keep original text"}','side',
        '[{"id":"exchange","question":"How?","answer":"By hand","createdAt":"${date}"}]');
      INSERT INTO board VALUES ('board','proj_original','tools','Tools',1),('home',NULL,'board','Board',0);
      INSERT INTO widget (id,kind,slug,manifest_digest,code_digest,updated_at)
        VALUES ('builtin_by_project','builtin','by_project','builtin','builtin','${date}');
      INSERT INTO board_widget (id,board_id,widget_id,size,config_json)
        VALUES ('tile','board','builtin_by_project','xl','{"filter":{"echoProjectId":"proj_original"},"text":"echoProjectId"}');
      INSERT INTO widget_snapshot (widget_id,size,tree_json,data_json,refreshed_at)
        VALUES ('builtin_by_project','xl',
          '{"type":"button","label":"Goal","onPress":{"kind":"open_goal","echoProjectId":"proj_original","goalId":"goal"}}',
          '[{"projectId":"native","echoProjectId":"proj_original"}]','${date}');
      INSERT INTO activity VALUES ('activity','${date}','person','project.member_added','project','proj_original',
        '{"environmentId":"env_a","t3ProjectId":"native","note":"project.member_added"}');
      INSERT INTO echo_meta VALUES ('home_orchestrator_thread_id','"home-id"','${date}');
    `);
    old
      .prepare("UPDATE widget_snapshot SET config_digest = ?")
      .run(
        sha256Hex(
          canonicalJson({ filter: { echoProjectId: "proj_original" }, text: "echoProjectId" }),
        ),
      );
    old
      .prepare("INSERT INTO client_mutation VALUES (?, ?, ?, ?)")
      .run(
        "user:a\u001fecho.projects.create\u001fretry",
        "echo.projects.create",
        '{"id":"proj_original"}',
        nowIso(),
      );
  } finally {
    old.close();
  }
  return { file, backups: Path.join(home, "backups") };
}

function open(file: string) {
  const database = new OrchestrationDatabase(file);
  cleanups.push(() => database.close());
  return new OrchestrationStore(database, new ChangeFeed());
}

describe("Migrate project-scoped work to Spaces", () => {
  it("preserves native references, history, widget settings and both orchestrators", () => {
    const { file, backups } = alphaFive();
    const store = open(file);
    const state = decodeSnapshot(store.getSnapshot());
    expect(state.revision).toBe(35);
    expect(state.rootOrchestratorThreadId).toBe("home-id");
    expect(state.spaces).toMatchObject([
      {
        id: "proj_original",
        name: "Client A",
        color: "#aa5500",
        status: "active",
        position: 0,
        icon: null,
        pinned: false,
        description: "",
        orchestratorThreadId: "thr_live",
        updatedAt: date,
      },
      { id: "proj_other", status: "archived", position: 1 },
    ]);
    expect(state.members).toHaveLength(3);
    expect(state.members).toContainEqual({
      spaceId: "proj_original",
      project: { environmentId: "env_b", projectId: "native" },
      addedAt: date,
    });
    expect(state.policies[0]).toMatchObject({
      spaceId: "proj_original",
      reviewMaxRounds: 5,
      machines: ["env_b", "env_a"],
      budgets: { orchestratorRunsPerDay: 90 },
      orchestratorProfile: { provider: "codex" },
    });
    expect(state.rules[0]).toMatchObject({ spaceId: "proj_original", enabled: true });
    expect(state.goals[0]).toMatchObject({
      spaceId: "proj_original",
      id: "goal",
      status: "active",
      achievedAt: null,
    });
    expect(state.checks.find((check) => check.id === "human")).toMatchObject({
      met: true,
      proofKind: "attestation",
      proofText: "Manual review",
      verifierApprovalDigest: null,
    });
    expect(state.checks.find((check) => check.id === "check")).toMatchObject({
      goalId: "goal",
      met: false,
      proofText: null,
      verifierApprovalDigest: null,
      verifierConfig: { projectId: "native", mode: "shell", command: "npm test" },
      lastCommandResult: null,
    });
    expect(state.links[0]).toMatchObject({ threadId: "thread", checkId: "check" });
    expect(state.managedThreads[0]).toMatchObject({
      spaceId: "proj_original",
      reviewRound: 2,
      managed: true,
    });
    expect(state.actions[0]).toMatchObject({
      spaceId: "proj_original",
      resolution: { note: "keep original text" },
      sideChatThreadId: "side",
      askHistory: [{ answer: "By hand" }],
    });
    expect(state.wakes[0]).toMatchObject({
      spaceId: "proj_original",
      orchestratorThreadId: "thr_live",
    });
    expect(state.boards[1]).toMatchObject({ id: "board", spaceId: "proj_original", position: 1 });
    expect(state.widgets.filter((w) => w.slug === "by_space")).toHaveLength(1);
    expect(state.boardWidgets[0]).toMatchObject({
      widgetId: "builtin_by_project",
      config: { filter: { spaceId: "proj_original" }, text: "echoProjectId" },
    });
    expect(state.widgetSnapshots[0]).toMatchObject({
      configDigest: sha256Hex(canonicalJson(state.boardWidgets[0]!.config)),
      tree: { onPress: { spaceId: "proj_original" } },
      data: [{ projectId: "native", spaceId: "proj_original" }],
    });
    expect(state.recentActivity[0]).toMatchObject({
      verb: "space.member_added",
      subjectType: "space",
      detail: { projectId: "native", note: "project.member_added" },
    });
    expect(() =>
      store.mutations.getCachedMutation("retry", ECHO_RPC_METHODS.spacesCreate, "user:a"),
    ).toThrow(/already completed/);
    expect(store.database.db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    store.database.close();
    expect(open(file).getSnapshot()).toEqual(state);
    const names = Fs.readdirSync(backups);
    expect(names).toHaveLength(1);
    const backup = new DatabaseSync(Path.join(backups, names[0]!), { readOnly: true });
    try {
      expect(backup.prepare("SELECT count(*) AS n FROM echo_project").get()?.n).toBe(2);
      expect(
        backup.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get()?.value,
      ).toBe("4");
    } finally {
      backup.close();
    }
  });

  it("rolls back both document and schema changes on an ambiguous stored key", () => {
    const { file } = alphaFive();
    const before = new DatabaseSync(file);
    before.exec(
      `UPDATE board_widget SET config_json = '{"spaceId":"different","echoProjectId":"proj_original"}'`,
    );
    before.close();
    expect(() => open(file)).toThrow(/Conflicting fields/);
    const after = new DatabaseSync(file, { readOnly: true });
    try {
      expect(
        after.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get()?.value,
      ).toBe("4");
      expect(after.prepare("SELECT verb FROM activity").get()?.verb).toBe("project.member_added");
      expect(after.prepare("SELECT count(*) AS n FROM project_member").get()?.n).toBe(3);
    } finally {
      after.close();
    }
  });
});
