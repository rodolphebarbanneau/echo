// oxlint-disable effecttsgo/global-timers -- A fake timer stands in for a command that runs for minutes.
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type {
  EnvironmentId,
  FleetEvent,
  FleetEventId,
  ProjectId,
  RunId,
  ThreadId,
} from "@echo/contracts";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { computeCommandApprovalDigest } from "../proof/CheckVerifier.ts";
import { epochMillis, isoAt, nowIso } from "../time.ts";
import { JOB_TIMEOUT_MS, WorkerJobs, type JobKind } from "./WorkerJobs.ts";

const environmentId = "worker" as EnvironmentId;
const projectId = "project" as ProjectId;
const threadId = "work" as ThreadId;

const closers: Array<() => void> = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
  vi.useRealTimers();
});

function fixture(run: ConstructorParameters<typeof WorkerJobs>[1]) {
  vi.useFakeTimers();
  const database = new OrchestrationDatabase(":memory:");
  const store = new OrchestrationStore(database, new ChangeFeed());
  const space = store.createSpace({ actor: "user", name: "One", color: "#123" });
  store.fleet.saveEnvironment("test", {
    environmentId,
    role: "worker",
    name: "Worker",
    status: "connected",
    endpointUrl: "http://localhost",
    sessionSecretRef: "test",
    scopes: ["orchestration:read", "orchestration:operate"],
    t3Version: null,
    capabilities: [],
    versionWarning: null,
    lastSeenAt: null,
  });
  store.addSpaceProject("test", space.id, environmentId, projectId);
  store.upsertManagedThread("test", {
    environmentId,
    threadId,
    spaceId: space.id,
    managed: true,
    launchedByEcho: true,
    purpose: "work",
    autoFollowUps: 0,
    reviewRound: 0,
  });
  const goal = store.goals.createGoal({ actor: "user", spaceId: space.id, title: "Verify" });
  const event: FleetEvent = {
    id: "event" as FleetEventId,
    type: "run_settled",
    environmentId,
    threadId,
    runId: "work-1" as RunId,
    dedupeKey: "event",
    observedAt: nowIso(),
    processedAt: null,
    payload: { status: "completed", latestReply: "Tests done.", projectId },
  };
  store.recordFleetEvent(event);
  const blocked = vi.fn();
  const jobs = new WorkerJobs(store, run, blocked);
  closers.push(() => {
    jobs.stop();
    database.close();
  });
  return {
    store,
    space,
    event,
    jobs,
    blocked,
    /** A command check this worker owns. Only an approved one may run. */
    commandCheck(timeoutMs: number, approved = true) {
      const verifierConfig = {
        kind: "command",
        environmentId,
        projectId,
        mode: "shell",
        command: `npm test -- ${timeoutMs}`,
        timeoutMs,
      } as const;
      const check = store.goals.createCheck({
        actor: "user",
        goalId: goal.id,
        text: `Tests pass within ${timeoutMs}`,
        decider: "echo",
        verifierConfig,
      });
      if (approved) {
        store.goals.updateCheck("user", "user", check.id, {
          verifierApprovalDigest: computeCommandApprovalDigest(verifierConfig),
        });
      }
      store.goals.upsertThreadLink({
        actor: "user",
        environmentId,
        threadId,
        checkId: check.id,
        role: "works_for",
        status: "linked",
        createdBy: "echo",
      });
    },
    start(kind: JobKind) {
      jobs.enqueue(
        kind,
        event,
        space.id,
        store.getThreadAssignment(environmentId, threadId)!.revision,
      );
      jobs.pump();
    },
    row: (kind: JobKind) =>
      database.db
        .prepare(
          "SELECT state,attempts,generation,due_at AS dueAt,error FROM worker_job WHERE kind=?",
        )
        .get(kind) as {
        state: string;
        attempts: number;
        generation: number;
        dueAt: string;
        error: string | null;
      },
  };
}

describe("WorkerJobs leases", () => {
  it("keeps finished receipts for deduplication while recovering outstanding jobs of every kind", async () => {
    const run = vi.fn(async () => () => {});
    const h = fixture(run);
    const db = h.store.database.db;
    const owner = h.store.getThreadAssignment(h.event.environmentId, h.event.threadId!)!;
    db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<500)
      INSERT INTO worker_job(kind,source_id,space_id,owner_revision,due_at,state)
      SELECT 'review','done_'||i,?,?,?,'finished' FROM n`).run(
      h.space.id,
      owner.revision,
      nowIso(),
    );
    db.prepare(`INSERT INTO worker_result(id,space_id,environment_id,thread_id,run_id,assignment_revision,received_at,report_json,items_json,source_event_id)
       VALUES (?,?,?,?,?,?,?,'{}','[]',?)`).run(
      h.event.id,
      h.space.id,
      environmentId,
      threadId,
      h.event.runId,
      owner.revision,
      nowIso(),
      h.event.id,
    );
    const kinds = ["analysis", "verification", "review"] as const;
    for (const kind of kinds) h.jobs.enqueue(kind, h.event, h.space.id, owner.revision);
    db.prepare("UPDATE worker_job SET state='running' WHERE source_id=?").run(h.event.id);
    h.jobs.resume();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(3);
    for (const kind of kinds) h.start(kind);
    expect(run).toHaveBeenCalledTimes(3);
    expect(db.prepare("SELECT count(*) AS n FROM worker_job WHERE state='finished'").get()?.n).toBe(
      503,
    );
  });

  it("holds one claim for as long as an approved command check may run", async () => {
    const commit = vi.fn();
    const signals: AbortSignal[] = [];
    // A two minute test suite: far beyond the thirty seconds other jobs get.
    const h = fixture(
      (_job, _event, signal) =>
        new Promise((resolve) => {
          signals.push(signal);
          setTimeout(() => resolve(commit), 120_000);
        }),
    );
    h.commandCheck(150_000);
    h.commandCheck(60_000);
    h.commandCheck(300_000, false);
    const started = epochMillis();
    h.start("verification");

    // Each approved command may wait for a run in flight and then run itself.
    const budget = JOB_TIMEOUT_MS + 2 * (150_000 + 60_000);
    expect(h.jobs.timeoutFor({ kind: "verification" } as never, h.event)).toBe(budget);
    expect(h.row("verification")).toMatchObject({
      state: "running",
      attempts: 1,
      dueAt: isoAt(started + budget + 5_000),
    });

    // The maintenance pump keeps firing while the command runs.
    for (let elapsed = 0; elapsed < 110_000; elapsed += 10_000) {
      await vi.advanceTimersByTimeAsync(10_000);
      h.jobs.pump();
    }
    expect(signals).toHaveLength(1);
    expect(signals[0]!.aborted).toBe(false);
    expect(h.row("verification")).toMatchObject({ state: "running", attempts: 1, generation: 1 });

    await vi.advanceTimersByTimeAsync(10_000);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(h.row("verification")).toMatchObject({ state: "finished", attempts: 1, error: null });
    expect(h.blocked).not.toHaveBeenCalled();
  });

  it("cuts a verification off at its own deadline and cancels the work it started", async () => {
    const signals: AbortSignal[] = [];
    const h = fixture(
      (_job, _event, signal) =>
        new Promise(() => {
          signals.push(signal);
        }),
    );
    h.commandCheck(60_000);
    h.start("verification");
    await vi.advanceTimersByTimeAsync(JOB_TIMEOUT_MS + 2 * 60_000 - 1_000);
    expect(signals[0]!.aborted).toBe(false);
    expect(h.row("verification").state).toBe("running");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(signals[0]!.aborted).toBe(true);
    expect(h.row("verification")).toMatchObject({
      state: "pending",
      attempts: 1,
      error: "retry_pending",
    });
  });

  it("keeps the thirty second limit for jobs that run no approved command", async () => {
    const signals: AbortSignal[] = [];
    const h = fixture(
      (_job, _event, signal) =>
        new Promise(() => {
          signals.push(signal);
        }),
    );
    h.commandCheck(300_000, false);
    const started = epochMillis();
    h.start("verification");
    h.start("review");
    expect(h.row("verification").dueAt).toBe(isoAt(started + JOB_TIMEOUT_MS + 5_000));
    expect(h.row("review").dueAt).toBe(isoAt(started + JOB_TIMEOUT_MS + 5_000));
    await vi.advanceTimersByTimeAsync(JOB_TIMEOUT_MS);
    expect(signals).toHaveLength(2);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(h.row("review")).toMatchObject({ state: "pending", error: "retry_pending" });
  });

  it("cancels a long verification as soon as its worker loses the Space", async () => {
    const signals: AbortSignal[] = [];
    const h = fixture(
      (_job, _event, signal) =>
        new Promise(() => {
          signals.push(signal);
        }),
    );
    h.commandCheck(300_000);
    h.start("verification");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(signals[0]!.aborted).toBe(false);
    h.store.updateSpace("user", h.space.id, { status: "archived" });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(signals[0]!.aborted).toBe(true);
    expect(h.row("verification").state).not.toBe("running");
    expect(h.blocked).not.toHaveBeenCalled();
  });
});
