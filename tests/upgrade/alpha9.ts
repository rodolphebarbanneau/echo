/**
 * Opt-in release check. Run node --test tests/upgrade/alpha9.ts after
 * assembling both the current checkout and an unmodified 0.1.0-alpha.9 checkout
 * at .build/a9 (or set ECHO_ALPHA9_ROOT to its root). Neither checkout is modified.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";

import type {
  EchoRpcMethod,
  EchoSnapshot,
  FleetEvent,
} from "../../.build/t3code/packages/echo-contracts/src/index.ts";
import type * as Ids from "../../.build/t3code/packages/echo-contracts/src/ids.ts";
import type {
  EchoAuthenticatedUser,
  EchoHost,
  OrchestrationEngine,
} from "../../.build/t3code/packages/echo-server/src/index.ts";

type RpcName = EchoRpcMethod extends `echo.${infer Name}` ? Name : never;
type Rpc = (name: RpcName, data: Record<string, unknown>) => Promise<unknown>;
interface Baseline {
  readonly backup: string;
  readonly records: string;
  readonly saved: Record<string, unknown>;
  readonly spaceId: string;
}
interface Invocation {
  readonly checkout: string;
  readonly home: string;
  readonly previous: Baseline | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function assertBaseline(value: unknown): asserts value is Baseline {
  assert(
    isRecord(value) &&
      typeof value.backup === "string" &&
      typeof value.records === "string" &&
      typeof value.spaceId === "string" &&
      isRecord(value.saved),
    "Missing Alpha 9 backup or comparison data",
  );
}
function createdId(result: unknown): string {
  assert(
    isRecord(result) && typeof result.id === "string" && result.id.length > 0,
    "Creation returned no ID",
  );
  return result.id;
}

import { REPO_ROOT as root } from "../../scripts/shared/paths.ts";
const user: EchoAuthenticatedUser = {
  sessionId: "studio",
  subject: "owner",
  scopes: ["orchestration:read", "orchestration:operate", "settings:write", "access:write"],
};
const request = { name: "Loftline", color: "#123456", mutationId: "create-space" };
const eventId = "renderer-failed";

// Load runtime constructors from the selected checkout only, even when running the archived writer.
async function loadRelease(serverDir: string) {
  const server: { OrchestrationEngine: typeof OrchestrationEngine; LATEST_SCHEMA_VERSION: number } =
    await import(pathToFileURL(join(serverDir, "src", "index.ts")).href);
  const version = server.LATEST_SCHEMA_VERSION;
  const ids: Pick<
    typeof Ids,
    "EnvironmentId" | "ProjectId" | "ThreadId" | "RunId" | "FleetEventId"
  > = await import(pathToFileURL(join(serverDir, "..", "echo-contracts", "src", "ids.ts")).href);
  const identity = {
    environmentId: ids.EnvironmentId.make("studio-host"),
    projectId: ids.ProjectId.make("viewport"),
    threadId: ids.ThreadId.make("benchmark"),
  };
  const event: FleetEvent = {
    id: ids.FleetEventId.make(eventId),
    environmentId: identity.environmentId,
    threadId: identity.threadId,
    runId: ids.RunId.make("first-run"),
    type: "run_settled",
    dedupeKey: "viewport-failure",
    processedAt: null,
    observedAt: new Date().toISOString(),
    payload: { status: "failed", threadTitle: "Renderer", failure: "Missing reference scene" },
  };
  return { Engine: server.OrchestrationEngine, identity, event, version };
}

type Release = Awaited<ReturnType<typeof loadRelease>>;

// A development checkout can still carry the previous release's package version.
// Pin the actual Alpha 9 writer and normalize checkout-specific line endings.
const alpha9Writer = "ca487a9b66dccae29dcd98cee5748756ef072f2111db3c58fcfa7debf70d6e49";
function writerDigest(dir: string) {
  const hash = createHash("sha256");
  for (const file of [
    "api/OrchestrationEngine.ts",
    "persistence/OrchestrationDatabase.ts",
    "persistence/OrchestrationStore.ts",
    "persistence/migrations.ts",
  ]) {
    hash.update(fs.readFileSync(join(dir, "src", file), "utf8").replaceAll("\r\n", "\n"));
  }
  return hash.digest("hex");
}

async function seed(engine: OrchestrationEngine, rpc: Rpc, { identity, event }: Release) {
  const { environmentId, projectId } = identity;
  await rpc("workspace.update", { name: "Northlight", icon: "NL" });
  const spaceId = createdId(await rpc("spaces.create", request));
  await rpc("spaces.addMember", { spaceId, environmentId, projectId });
  engine.store.discoverThreads(environmentId, [identity]);
  await rpc("boards.initialize", { spaceId, template: "default" });
  await rpc("policy.update", {
    spaceId,
    patch: {
      handleSmallThings: false,
      reviewEnabled: true,
      protectedBranches: ["main", "release/*"],
    },
  });
  await rpc("rules.create", { spaceId, text: "Require a regression report before release." });
  const goalId = createdId(
    await rpc("goals.create", {
      spaceId,
      title: "Ship 2.4",
      closeMode: "manual",
      loopEnabled: false,
    }),
  );
  const checkId = createdId(
    await rpc("checks.create", {
      goalId,
      text: "Mean frame time under 12 ms",
      decider: "human",
    }),
  );
  await rpc("checks.markMet", { checkId, proofText: "11.2 ms across 500 frames" });
  assert.equal(engine.store.recordFleetEvent(event), true);
  assert.equal(engine.actionFactory.handleFleetEvent(event)?.spaceId, spaceId);
  engine.store.markFleetEventProcessed(event.id);
}

function receipts(db: DatabaseSync, expectedVersion: number) {
  assert.equal(db.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  const version = db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get();
  assert.equal(version?.value, String(expectedVersion));
  if (expectedVersion >= 18) {
    assert.equal(
      db.prepare("SELECT count(*) n FROM space_file_access WHERE workspace_root IS NOT NULL").get()
        ?.n,
      0,
    );
  }
  const requests = db.prepare("SELECT * FROM client_mutation ORDER BY mutation_id").all();
  const events = db.prepare("SELECT * FROM fleet_event ORDER BY id").all();
  assert.ok(requests.length >= 9);
  assert.ok(events.find((row) => row.id === eventId)?.processed_at);
  return JSON.stringify({ requests, events });
}

async function start(
  server: Release,
  home: string,
  previous?: Baseline,
  afterUpgrade?: (rpc: Rpc) => Promise<void>,
): Promise<Baseline | undefined> {
  const unavailable = async (): Promise<never> =>
    assert.fail("Unexpected external operation during upgrade");
  const host: EchoHost = {
    echoHome: home,
    masterEnvironmentId: server.identity.environmentId,
    masterLoopbackUrl: "http://127.0.0.1:1",
    registerOrchestratorMcp: async () => {},
    getSecret: async () => null,
    getMasterLoopbackToken: unavailable,
    setSecret: unavailable,
    deleteSecret: unavailable,
    revokeMasterSession: unavailable,
    executeMasterEffect: async () => assert.fail("Unexpected effect dispatch"),
    sendMasterOrchestratorMessage: async () => assert.fail("Unexpected agent call"),
  };
  const engine = new server.Engine({ host, disableBackgroundTimers: true });
  const rpc: Rpc = (name, data) =>
    engine.handleRpc(user, `echo.${name}`, { mutationId: "seed-" + name, ...data });
  try {
    await engine.start();
    if (!previous) await seed(engine, rpc, server);
    const snapshot = async (): Promise<EchoSnapshot> => {
      const response = await engine.handleRpc(user, "echo.sync.snapshot", {});
      assert.deepEqual(response, engine.store.getSnapshot());
      return response;
    };
    const state = await snapshot();
    const fields = [
      "spaces",
      "members",
      "threadAssignments",
      "policies",
      "rules",
      "goals",
      "checks",
      "actions",
      "boards",
      "boardWidgets",
    ] as const satisfies readonly (keyof EchoSnapshot)[];
    const saved = {
      workspace: state.workspace,
      ...Object.fromEntries(fields.map((key) => [key, state[key]])),
    };
    assert.equal(state.workspace?.name, "Northlight");
    for (const key of fields) assert.ok(state[key].length, "Missing " + key);
    const [space] = state.spaces;
    assert(space);
    assert.equal(state.goals.length, 1);
    assert.equal(state.actions[0]?.status, "open");
    const records = receipts(engine.database.db, server.version);
    if (!previous) {
      // Alpha 9 already recorded creation revisions, but its snapshot omitted them.
      // Compare the upgraded projection with the original database values.
      const creation = engine.database.db.prepare("SELECT created_revision FROM action WHERE id=?");
      const actions = state.actions.map((action) => {
        const createdRevision = creation.get(action.id)?.created_revision;
        assert.ok(typeof createdRevision === "number" && createdRevision > 0);
        return { ...action, createdRevision };
      });
      const backup = engine.database.createBackup("upgrade");
      assert.ok(backup);
      return { backup, saved: { ...saved, actions }, records, spaceId: space.id };
    }
    // Schema 21 inherits the existing choices until a role is pinned.
    assert.equal(state.rootModels?.actionModelSelection, null);
    assert.equal(state.rootModels?.widgetModelSelection, null);
    const expectedSaved = {
      ...previous.saved,
      policies: Array.isArray(previous.saved.policies)
        ? previous.saved.policies.map((policy) =>
            isRecord(policy)
              ? {
                  ...policy,
                  actionModelSelection: null,
                  reviewModelSelection: null,
                  reviewMaxRounds: null,
                  budgets: {
                    orchestratorRunsPerHour: null,
                    orchestratorRunsPerDay: null,
                    maxAutoFollowUpsWithoutProgress: null,
                    maxToolCallsPerRun: null,
                  },
                }
              : policy,
          )
        : previous.saved.policies,
    };
    assert.deepEqual(saved, expectedSaved);
    assert.equal(records, previous.records);
    // Both client retries and native event redelivery must be harmless across releases.
    assert.equal(createdId(await rpc("spaces.create", request)), space.id);
    for (const changed of [
      { name: "Changed" },
      { color: "#ef4444" },
      { description: "New request" },
    ]) {
      await assert.rejects(
        rpc("spaces.create", { ...request, ...changed }),
        (error: unknown) => isRecord(error) && error.code === "conflict",
      );
    }
    assert.equal(engine.store.recordFleetEvent(server.event), false);
    assert.equal((await snapshot()).revision, state.revision);
    assert.equal(receipts(engine.database.db, server.version), records);
    if (afterUpgrade) await afterUpgrade(rpc);
  } finally {
    engine.stop();
  }
}

async function run({ checkout, home, previous }: Invocation) {
  const serverDir = join(checkout, ".build", "t3code", "packages", "echo-server");
  const digest = writerDigest(serverDir);
  assert.equal(
    digest,
    writerDigest(join(checkout, "packages", "server")),
    "Resync the assembled checkout",
  );
  if (!previous) {
    for (const dir of [checkout, serverDir]) {
      const manifest: unknown = JSON.parse(fs.readFileSync(join(dir, "package.json"), "utf8"));
      assert(isRecord(manifest));
      assert.equal(manifest.version, "0.1.0-alpha.9");
    }
    assert.equal(digest, alpha9Writer, "Expected the archived Alpha 9 writer");
  } else {
    assert.notEqual(digest, alpha9Writer, "The target still contains the Alpha 9 writer");
  }
  const server = await loadRelease(serverDir);
  assert.equal(server.version, previous ? 24 : 17);
  if (!previous) return start(server, home);
  const { migrateSpaces } = await import("../../scripts/workspace/migrate-spaces.ts");
  const bytes = () =>
    fs
      .readdirSync(home)
      .filter((name) => name.startsWith("echo.sqlite"))
      .map((name) => [name, fs.readFileSync(join(home, name))]);
  const before = bytes();
  const plan = { from: 17, to: server.version, widgets: [], backupPath: null };
  assert.deepEqual(await migrateSpaces(home, false), plan);
  assert.deepEqual(bytes(), before);
  const applied = await migrateSpaces(home, true);
  assert.ok(applied.backupPath && fs.existsSync(applied.backupPath));
  assert.deepEqual({ ...applied, backupPath: null }, plan);
  const upgraded = bytes();
  assert.deepEqual(await migrateSpaces(home, true), { ...plan, from: server.version });
  assert.deepEqual(bytes(), upgraded);
  await start(server, home, previous);
  await start(server, home, previous);
  // Recover a fresh copy. The old backup itself must remain usable and untouched.
  const recovery = fs.mkdtempSync(join(home, "recovery-"));
  const file = join(recovery, "echo.sqlite");
  fs.copyFileSync(previous.backup, file);
  const rule = {
    mutationId: "after-upgrade",
    spaceId: previous.spaceId,
    text: "Require a rollback drill before rollout.",
  };
  await start(server, recovery, previous, async (rpc) => {
    const ruleId = createdId(await rpc("rules.create", rule));
    assert.equal(createdId(await rpc("rules.create", rule)), ruleId);
  });
  const restored = new DatabaseSync(file, { readOnly: true });
  try {
    receipts(restored, server.version);
    const saved = restored.prepare("SELECT * FROM learned_rule WHERE space_id=? AND text=?");
    assert.equal(saved.all(rule.spaceId, rule.text).length, 1);
  } finally {
    restored.close();
  }
}

// Keep the two releases' runtimes, dependency caches and widget Git settings isolated.
async function launch(checkout: string, home: string, previous?: Baseline) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(PATH|PATHEXT|SYSTEMROOT|COMSPEC|TEMP|TMP|TMPDIR|LANG)$/i.test(key),
    ),
  );
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { checkout, home, previous } satisfies Invocation,
    env: {
      ...env,
      HOME: home,
      USERPROFILE: home,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
    },
  });
  let result: unknown;
  worker.on("message", (value: unknown) => {
    result = value;
  });
  const [code] = await once(worker, "exit");
  assert.equal(code, 0);
  return result;
}

if (isMainThread) {
  test("released Alpha 9 to current host preserves workspace, evidence and replay protection", async (t) => {
    const home = fs.mkdtempSync(join(tmpdir(), "echo-upgrade-a9-"));
    t.after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 }));
    const archive = resolve(process.env.ECHO_ALPHA9_ROOT ?? join(root, ".build", "a9"));
    const previous = await launch(archive, home);
    assertBaseline(previous);
    const baseline = fs.readFileSync(previous.backup);
    const backups = () =>
      fs.readdirSync(join(home, "backups")).filter((f) => f.endsWith(".sqlite"));
    const files = backups();
    await launch(root, home, previous);
    const added = backups().filter((file) => !files.includes(file));
    assert.equal(added.length, 1);
    const preUpgrade = new DatabaseSync(join(home, "backups", added[0]!), { readOnly: true });
    try {
      assert.equal(receipts(preUpgrade, 17), previous.records);
    } finally {
      preUpgrade.close();
    }
    assert.deepEqual(fs.readFileSync(previous.backup), baseline);
  });
} else {
  globalThis.fetch = async () => assert.fail("Upgrade validation is offline");
  const input: unknown = workerData;
  assert(parentPort && isRecord(input));
  const { checkout, home, previous } = input;
  assert(typeof checkout === "string" && typeof home === "string");
  if (previous !== undefined) assertBaseline(previous);
  parentPort.postMessage(await run({ checkout, home, previous }));
}
