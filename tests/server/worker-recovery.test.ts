// Kill only the disposable child in this file. Keep the receiver's log outside
// the Master's transaction so an uncertain send cannot hide a duplicate.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { installFixtureGuard } from "../../scripts/offline/guard.ts";
import { offlineEnvironment } from "../../scripts/offline/environment.ts";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  EnvironmentId,
  ProjectId,
  RunId,
  ThreadId,
} from "../../.build/t3code/packages/contracts/src/index.ts";
import type {
  EchoAuthenticatedUser,
  EchoHost,
  T3Gateway,
} from "../../.build/t3code/packages/echo-server/src/index.ts";
import { OrchestrationEngine } from "../../.build/t3code/packages/echo-server/src/api/OrchestrationEngine.ts";
import {
  captureWorkerRuns,
  workerRunSelection,
} from "../../.build/t3code/packages/echo-server/src/fleet/nativeProjection.ts";

const user: EchoAuthenticatedUser = {
  sessionId: "test",
  subject: "owner",
  scopes: [AuthOrchestrationOperateScope, AuthOrchestrationReadScope, AuthSettingsWriteScope],
};
const identity = {
  environmentId: EnvironmentId.make("master"),
  threadId: ThreadId.make("worker"),
  projectId: ProjectId.make("project"),
};
const cuts = {
  observation: "AFTER INSERT ON fleet_event",
  report: "AFTER INSERT ON worker_result",
  job: "AFTER INSERT ON worker_job",
  action: "AFTER INSERT ON action",
  analysis: "AFTER UPDATE ON worker_job WHEN NEW.kind='analysis' AND NEW.state='finished'",
  wake: "AFTER INSERT ON wake",
  notifying: null,
  decision: "AFTER INSERT ON action_delivery",
  saved: "BEFORE UPDATE ON action_delivery WHEN NEW.state='sending'",
  accepted: null,
  receipt: "AFTER INSERT ON worker_command_receipt",
  observing: "BEFORE UPDATE ON action_delivery WHEN NEW.state='waiting'",
  completed: "BEFORE UPDATE ON action_delivery WHEN NEW.state='completed'",
  reviewIntent: "AFTER INSERT ON review_intent WHEN json_extract(NEW.data,'$.reviewer') IS NULL",
  reviewRegistration: "AFTER INSERT ON active_review",
  reviewRegistered: "BEFORE UPDATE ON worker_job WHEN NEW.kind='review' AND NEW.state='finished'",
  reviewFindings:
    "AFTER INSERT ON review_intent WHEN json_extract(NEW.data,'$.reviewer') IS NOT NULL",
  reviewForwardReceipt: "BEFORE INSERT ON worker_command_receipt WHEN NEW.thread_id='worker'",
  reviewForwarded: "BEFORE UPDATE ON active_review WHEN NEW.finished_at IS NOT NULL",
  verificationProof: "AFTER INSERT ON worker_check_proof",
  routeCreate: "AFTER INSERT ON root_route",
  routeResponse: "AFTER UPDATE OF outcome ON root_route",
  routeAck: "AFTER UPDATE OF returned_at ON root_route",
};

type CutPoint = keyof typeof cuts;

function isCutPoint(point: string | undefined): point is CutPoint {
  return point !== undefined && Object.hasOwn(cuts, point);
}

function teamSpaceId(engine: OrchestrationEngine) {
  const team = engine.store.listSpaces().find((space) => space.name === "Team");
  assert(team, "The Team space must survive the restart");
  return team.id;
}

function exerciseRoute(engine: OrchestrationEngine, point: CutPoint, injecting: boolean) {
  const { store, wakeDispatcher } = engine;
  const db = store.database.db;
  const { inbox } = wakeDispatcher;
  const spaceId = teamSpaceId(engine);
  if (!injecting) {
    const row = db.prepare("SELECT outcome,returned_at FROM root_route").get();
    if (point === "routeCreate") assert.equal(row, undefined);
    if (point === "routeResponse") assert.equal(row?.outcome, null);
    if (point === "routeAck") {
      assert(row);
      assert.equal(row.outcome, "The release is ready.");
      assert.equal(row.returned_at, null);
    }
  }
  const route = () =>
    inbox.route(spaceId, "Check the release.", "release-parent", { idempotencyKey: "request-1" });
  const id = route();
  const disposition = "The checks passed. No follow up needed.";
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal(route(), id);
    inbox.respond(spaceId, id, "The release is ready.");
    inbox.acknowledge(id, disposition);
  }
  assert(!injecting, "Missed interruption at " + point);
  assert.equal(db.prepare("SELECT count(*) n FROM root_route").get()?.n, 1);
  const result = inbox.readRoute(null, id);
  assert.equal(result.state, "acknowledged");
  assert("acknowledgment" in result);
  assert.equal(result.acknowledgment, disposition);
}

async function exerciseHandoff(
  engine: OrchestrationEngine,
  point: CutPoint,
  injecting: boolean,
  receiver: string,
) {
  const { store, mirror, workerJobs } = engine;
  const db = store.database.db;
  const proof = point === "verificationProof";
  if (proof && injecting) {
    const spaceId = teamSpaceId(engine);
    const goal = store.goals.createGoal({ actor: "user", spaceId, title: "Verify" });
    const check = store.goals.createCheck({
      actor: "user",
      goalId: goal.id,
      text: "Result exists",
      decider: "echo",
      verifierConfig: {
        kind: "file_exists",
        relativePath: "result.md",
        environmentId: identity.environmentId,
        projectId: identity.projectId,
      },
    });
    store.goals.upsertThreadLink({
      ...identity,
      actor: "user",
      checkId: check.id,
      role: "works_for",
      status: "linked",
      createdBy: "echo",
    });
  }
  const status = () =>
    db.prepare("SELECT json_extract(data,'$.outcome') AS outcome FROM active_review").get()
      ?.outcome;
  const uncertain = point === "reviewRegistration" || point === "reviewForwardReceipt";
  const recovery = () =>
    store.actions.listActions({ status: "open" }).filter((action) => action.kind === "review");
  const confirmed = () =>
    proof
      ? db.prepare("SELECT 1 FROM worker_check_proof").get()
      : uncertain
        ? recovery().length > 0
        : status() === "sent_findings";
  for (let attempt = 0; attempt < 100; attempt++) {
    await mirror.pollEnvironment(identity.environmentId);
    workerJobs.pump();
    await delay(10);
    if (confirmed()) break;
  }
  assert(!injecting, "Missed interruption at " + point);
  assert(confirmed(), point);
  if (proof) {
    const row = db
      .prepare(`SELECT c.met,g.status,count(*) AS n FROM worker_check_proof p
      JOIN goal_check c ON c.id=p.check_id AND c.proof_at=p.proof_at
      JOIN goal g ON g.id=c.goal_id JOIN worker_result r ON p.source_id=r.source_event_id`)
      .get();
    assert(row);
    assert.equal(row.n, 1);
    assert.equal(row.met, 1);
    assert.equal(row.status, "achieved");
    assert(!existsSync(receiver));
  } else {
    const commands = readFileSync(receiver, "utf8")
      .trim()
      .split("\n")
      .map((line) => {
        const entry: unknown = JSON.parse(line);
        assert(
          entry && typeof entry === "object" && "kind" in entry && typeof entry.kind === "string",
        );
        return entry.kind;
      });
    assert.deepEqual(
      commands,
      point === "reviewRegistration" ? ["launch_thread"] : ["launch_thread", "send_message"],
    );
    assert.equal(recovery().length, Number(uncertain));
    if (uncertain) {
      const [action] = recovery();
      assert(action);
      assert.match(action.summary, /couldn't confirm/);
    }
    assert.equal(
      db.prepare("SELECT count(*) n FROM worker_result WHERE thread_id='reviewer'").get()?.n,
      0,
    );
    if (!uncertain) assert.equal(status(), "sent_findings");
  }
  assert.equal(db.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
}

async function exercise(home: string, point: CutPoint, injecting: boolean) {
  const marker = join(home, "cut");
  const receiver = join(home, "received");
  const crash = (): never => {
    assert(injecting && process.permission && process.cwd() === home && process.env.HOME === home);
    writeFileSync(marker, point);
    process.kill(process.pid, "SIGKILL");
    throw new Error("Process termination failed");
  };
  let ordinal = 1;
  const review = point.startsWith("review");
  const proof = point === "verificationProof";
  const reviewer = { ...identity, threadId: ThreadId.make("reviewer") };
  const findings = "REVIEW_FINDINGS: Fix the missing test.";
  const now = new Date().toISOString();
  const unexpected = async (): Promise<never> =>
    assert.fail("Unexpected external operation in worker recovery test");
  const host: EchoHost = {
    echoHome: home,
    masterEnvironmentId: identity.environmentId,
    masterLoopbackUrl: "http://127.0.0.1:1",
    masterVersion: "test",
    getMasterLoopbackToken: async () => "fake",
    getSecret: async () => null,
    revokeMasterSession: unexpected,
    setSecret: async () => {},
    deleteSecret: async () => {},
    registerOrchestratorMcp: async () => {},
    ensureMasterOrchestratorThread: async () => ({
      threadId: ThreadId.make("coordinator"),
      projectId: ProjectId.make("internal"),
    }),
  };
  const gateway: T3Gateway = {
    redeemPairingUrl: unexpected,
    createScopedPairingCredential: unexpected,
    revokeMachineSession: unexpected,
    readPullRequest: unexpected,
    runApprovedCommand: unexpected,
    pollShellDelta: async (environmentId) => ({
      environmentId,
      cursor: ordinal,
      threads: [
        ...(review && existsSync(receiver)
          ? [
              {
                ...reviewer,
                title: "Reviewer",
                status: "completed" as const,
                latestRunId: RunId.make("1"),
                pendingRequests: [],
                updatedAt: now,
                branch: null,
              },
            ]
          : []),
        {
          ...identity,
          title: "Worker",
          status: "completed",
          latestRunId: RunId.make(String(ordinal)),
          pendingRequests: [],
          updatedAt: now,
          branch: null,
        },
      ],
    }),
    readWorkerRuns: async (_environmentId, query) => {
      const runs = Array.from({ length: ordinal }, (_, i) => ({
        id: String(i + 1),
        ordinal: i + 1,
        status: "completed",
        completedAt: now,
      }));
      const projection = {
        thread: { id: query.threadId },
        runs,
        turnItems: runs.map((run) => ({
          runId: run.id,
          type: "assistant_message",
          text:
            query.threadId === reviewer.threadId
              ? findings
              : run.ordinal === 1 && !review && !proof
                ? "Which region should we use?"
                : "All changes are complete.",
        })),
      };
      return captureWorkerRuns(query, workerRunSelection(query, projection).runs, projection);
    },
    readThreadDiff: async (environment, thread, runId) => {
      assert.equal(environment, identity.environmentId);
      assert.equal(thread, identity.threadId);
      assert.equal(runId, "1");
      return {
        repository: "repo",
        fromBranch: "feature",
        toBranch: "main",
        additions: 1,
        deletions: 0,
        patch: "+ok",
        files: [{ path: "a.ts", additions: 1, deletions: 0 }],
        truncated: false,
      };
    },
    readThreadDigest: async (environment, thread, _limit, runId) => {
      assert.equal(thread, reviewer.threadId);
      return {
        environmentId: environment,
        threadId: thread,
        title: "Reviewer",
        runId: runId ?? null,
        changedFiles: [],
        pullRequests: [],
        status: "completed",
        latestReply: findings,
        pendingRequests: [],
      };
    },
    checkFileExists: async () => true,
    executeEffect: async (payload, commandId) => {
      if (review) {
        assert(payload.kind === "launch_thread" || payload.kind === "send_message");
        appendFileSync(receiver, JSON.stringify({ kind: payload.kind, commandId }) + "\n");
        if (payload.kind === "launch_thread") {
          assert.equal(payload.purpose, "review");
          // The reviewer is already settled before its launch receipt reaches the Master.
          await delay(1);
          await engine.mirror.pollEnvironment(identity.environmentId);
          return { threadId: reviewer.threadId, runId: RunId.make("1") };
        }
        assert.equal(payload.threadId, identity.threadId);
        assert.match(payload.message, /missing test/);
        return { runId: RunId.make("2") };
      }
      assert.equal(payload.kind, "send_message");
      assert.match(payload.message, /EU west/);
      appendFileSync(receiver, commandId + "\n");
      if (injecting && point === "accepted") crash();
      return { runId: RunId.make("2") };
    },
    sendMasterOrchestratorWake: async () => {
      if (injecting && point === "notifying") crash();
      return { threadId: ThreadId.make("coordinator"), runId: RunId.make("wake") };
    },
  };
  const engine = new OrchestrationEngine({
    host,
    gateway,
    dbPath: join(home, "master.db"),
    disableBackgroundTimers: true,
  });
  const { store, mirror, deliveries } = engine;
  const db = store.database.db;
  const state = () => {
    const value = db.prepare("SELECT state FROM action_delivery").get()?.state;
    assert(value === undefined || typeof value === "string");
    return value;
  };
  try {
    if (proof && !injecting) {
      assert.equal(db.prepare("SELECT met FROM goal_check").get()?.met, 0);
      assert.equal(db.prepare("SELECT * FROM worker_check_proof").get(), undefined);
    }
    await engine.start();
    if (injecting) {
      const space = store.createSpace({ actor: "test", name: "Team", color: "#222222" });
      store.addSpaceProject("test", space.id, identity.environmentId, identity.projectId);
      store.updatePolicy("test", space.id, { reviewEnabled: review });
      store.upsertManagedThread("test", {
        ...identity,
        spaceId: space.id,
        managed: true,
        launchedByEcho: true,
        purpose: "work",
        autoFollowUps: 0,
        reviewRound: 0,
      });
      if (cuts[point]) {
        db.function("cut_here", crash);
        db.exec("CREATE TEMP TRIGGER cut_here " + cuts[point] + " BEGIN SELECT cut_here(); END");
      }
    }
    if (point.startsWith("route")) return exerciseRoute(engine, point, injecting);
    if (review || proof) return await exerciseHandoff(engine, point, injecting, receiver);
    await mirror.pollEnvironment(identity.environmentId);
    if (point === "analysis") {
      const analyzed = () =>
        db.prepare("SELECT state FROM worker_job WHERE kind='analysis'").get()?.state;
      engine.workerJobs.pump();
      for (let i = 0; i < 100 && analyzed() !== "finished"; i++) await delay(10);
      assert.equal(analyzed(), "finished");
    }
    const questions = store.actions
      .listActions({})
      .filter((a) => a.kind === "input" && a.ask.includes("region"));
    assert.equal(questions.length, 1, point);
    const [question] = questions;
    assert(question);
    if (injecting && (point === "wake" || point === "notifying")) {
      await engine.wakeDispatcher.flushScope(question.spaceId);
    }
    const answer = {
      actionId: question.id,
      mutationId: "region",
      resolution: { note: "EU west" },
    };
    if (
      !injecting &&
      [
        "observation",
        "report",
        "job",
        "action",
        "analysis",
        "wake",
        "notifying",
        "decision",
      ].includes(point)
    ) {
      assert.equal(question.status, "open");
      assert.equal(state(), undefined);
      assert(!existsSync(receiver));
    }
    await engine.handleRpc(user, "echo.actions.resolve", answer);
    for (
      let i = 0;
      i < 100 && !["waiting", "needs_attention", "completed"].includes(state() ?? "");
      i++
    )
      await delay(10);
    if (point === "completed") {
      ordinal = 2;
      await mirror.pollEnvironment(identity.environmentId);
      deliveries.reconcile();
    }
    if (injecting) assert.fail("Missed interruption at " + point);
    await engine.handleRpc(user, "echo.actions.resolve", answer);
    deliveries.reconcile();
    const uncertain = ["accepted", "receipt"].includes(point);
    assert.equal(
      state(),
      uncertain ? "needs_attention" : point === "completed" ? "completed" : "waiting",
      point,
    );
    assert.equal(store.actions.getAction(answer.actionId)?.resolution?.note, "EU west");
    assert.equal(db.prepare("SELECT count(*) n FROM action_delivery").get()?.n, 1);
    assert.equal(db.prepare("SELECT count(*) n FROM worker_result WHERE run_id='1'").get()?.n, 1);
    assert.equal(readFileSync(receiver, "utf8").trim().split("\n").length, 1);
    const notices = store.actions
      .listActions({ status: "open" })
      .filter((a) => a.dedupeKey.startsWith("delivery:"));
    assert.equal(notices.length, Number(uncertain));
    if (uncertain) {
      assert.equal(notices[0]?.sourceRef, question.id);
      assert.ok(notices[0]?.ask.includes(question.ask));
    }
    assert.equal(db.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
  } finally {
    engine.stop();
  }
}

if (process.argv[2] === "--cut") {
  const point = process.argv[3];
  assert(isCutPoint(point) && process.permission && process.env.HOME === process.cwd());
  installFixtureGuard(1, (counter) => {
    throw new Error("Blocked in crash test: " + counter);
  });
  await exercise(process.cwd(), point, true);
} else {
  for (const point of Object.keys(cuts).filter(isCutPoint))
    test("Worker restart after " + point, async () => {
      const home = mkdtempSync(join(tmpdir(), "echo-cut-"));
      try {
        const result = spawnSync(
          process.execPath,
          [
            "--permission",
            "--allow-child-process",
            "--allow-fs-read=" + home,
            "--allow-fs-write=" + home,
            "--allow-fs-read=" + import.meta.dirname,
            "--allow-fs-read=" + resolve(import.meta.dirname, "../../scripts/offline"),
            "--allow-fs-read=" + resolve(import.meta.dirname, "../../.build/t3code"),
            import.meta.filename,
            "--cut",
            point,
          ],
          {
            cwd: home,
            env: offlineEnvironment(home),
            windowsHide: true,
            encoding: "utf8",
            timeout: 45000,
          },
        );
        assert.ifError(result.error);
        assert(result.status !== 0 && existsSync(join(home, "cut")), result.stderr);
        assert.equal(readFileSync(join(home, "cut"), "utf8"), point);
        await exercise(home, point, false);
      } finally {
        rmSync(home, { recursive: true, force: true, maxRetries: 5 });
      }
    });
}
