import { AuthOrchestrationReadScope } from "@t3tools/contracts";
import type {
  EffectId,
  EffectRecord,
  EnvironmentId,
  FleetEvent,
  FleetEventId,
  ProjectId,
  RunId,
  SpaceId,
  ThreadAssignment,
  ThreadId,
} from "@echo/contracts";
import type { GatewayRunQuery, GatewayThreadShell, GatewayWorkerRun } from "../fleet/T3Gateway.ts";
import { epochMillis, nowIso } from "../time.ts";
import { canonicalJson, sha256Hex } from "../recordIdentity.ts";
import type { OrchestrationStore } from "./OrchestrationStore.ts";

interface Capture {
  run_id: RunId;
  assignment_revision: number;
  space_id: SpaceId | null;
  project_id: ProjectId | null;
  role: string;
  ordinal: number | null;
  native_status: string | null;
  event_id: FleetEventId | null;
  source_digest: string | null;
  source_revision: number;
  capture_state: string;
  shell_revision: string | null;
  stop_actor: string | null;
  dispatch_json: string | null;
  user_message_id: string | null;
  attempts: number;
  retry_at: number;
}
interface Boundary {
  adopt_run_id: RunId | null;
  exclude_run_id: RunId | null;
  from_start: number;
  launch_json: string | null;
}
interface Gap {
  first_ordinal: number;
  last_ordinal: number;
  attempts: number;
}
export interface CaptureRead {
  owner: ThreadAssignment;
  query: GatewayRunQuery;
  gap?: Gap;
  repair?: RunId;
}

const ownerKey = (owner: ThreadAssignment) =>
  [owner.environmentId, owner.threadId, owner.revision] as const;
const retryAt = (attempt: number) =>
  attempt < 3 ? 0 : epochMillis() + Math.min(300_000, 5000 * 2 ** (attempt - 3));

/** SQLite is authoritative for both discovery and source coverage. Poll state
 * can be discarded between any two reads, including in the middle of a batch. */
export class WorkerCapture {
  private readonly store: OrchestrationStore;

  constructor(store: OrchestrationStore) {
    this.store = store;
  }

  private get db() {
    return this.store.database.db;
  }

  private boundary(owner: ThreadAssignment) {
    return this.db
      .prepare(`SELECT * FROM worker_capture_boundary WHERE
      environment_id=? AND thread_id=? AND assignment_revision=?`)
      .get(...ownerKey(owner)) as unknown as Boundary | undefined;
  }

  private row(owner: ThreadAssignment, runId: RunId) {
    return this.db
      .prepare(`SELECT * FROM worker_capture WHERE
      environment_id=? AND thread_id=? AND run_id=?`)
      .get(owner.environmentId, owner.threadId, runId) as unknown as Capture | undefined;
  }

  register(
    owner: ThreadAssignment,
    fromStart: boolean,
    adoptRunId?: RunId | null,
    excluded?: RunId | null,
  ) {
    this.db
      .prepare(`INSERT INTO worker_capture_boundary
      (environment_id,thread_id,assignment_revision,space_id,created_at,from_start,adopt_run_id,exclude_run_id)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT DO UPDATE SET
        adopt_run_id=coalesce(excluded.adopt_run_id, worker_capture_boundary.adopt_run_id),
        from_start=excluded.from_start`)
      .run(
        ...ownerKey(owner),
        owner.spaceId,
        nowIso(),
        Number(fromStart),
        adoptRunId ?? null,
        excluded ?? null,
      );
  }

  private role(owner: ThreadAssignment) {
    const managed = this.store.getManagedThread(owner.environmentId, owner.threadId);
    return managed?.managed && managed.spaceId === owner.spaceId ? managed.purpose : "linked";
  }

  archive(environmentId: EnvironmentId, threadId: ThreadId, archived: boolean) {
    this.db
      .prepare(
        archived
          ? "INSERT OR IGNORE INTO worker_capture_archive VALUES (?,?)"
          : "DELETE FROM worker_capture_archive WHERE environment_id=? AND thread_id=?",
      )
      .run(environmentId, threadId);
  }

  authorized(
    owner: ThreadAssignment,
    projectId?: ProjectId | null,
    runId?: RunId,
    sourceRevision?: number,
  ) {
    if (
      this.db
        .prepare("SELECT 1 FROM worker_capture_archive WHERE environment_id=? AND thread_id=?")
        .get(owner.environmentId, owner.threadId)
    )
      return false;
    return this.ownsRun(owner, projectId, runId, sourceRevision);
  }

  /** Archiving a native thread revokes access to its source. Already recorded
   * report items still belong to their original Space and assignment. */
  ownsReport(
    owner: ThreadAssignment,
    runId: RunId,
    projectId?: ProjectId,
    purpose: "access" | "recovery" = "access",
  ) {
    return this.ownsRun(owner, projectId, runId, undefined, purpose);
  }

  private ownsRun(
    owner: ThreadAssignment,
    projectId?: ProjectId | null,
    runId?: RunId,
    sourceRevision?: number,
    purpose: "access" | "recovery" = "access",
  ) {
    const { environmentId, threadId, spaceId } = owner;
    const environment = this.store.fleet.getEnvironment(environmentId);
    const current = this.store.getThreadAssignment(environmentId, threadId);
    if (
      current?.revision !== owner.revision ||
      current.spaceId !== spaceId ||
      !environment ||
      // An existing recovery can retain or release a local queue entry while
      // disconnected. Reading its contents or dispatching still requires access.
      (environment.status !== "connected" &&
        !(
          purpose === "recovery" &&
          (environment.status === "retrying" || environment.status === "auth_failed")
        )) ||
      (environment.role === "worker" && !environment.scopes.includes(AuthOrchestrationReadScope)) ||
      (spaceId && this.store.getSpace(spaceId)?.status !== "active")
    )
      return false;
    if (environment.role === "master" && this.store.internalThreadIds().has(threadId)) return false;
    const prior = runId && this.row(owner, runId);
    const role = this.role(owner);
    if (
      prior &&
      (prior.assignment_revision !== owner.revision ||
        prior.space_id !== spaceId ||
        prior.role !== role ||
        (sourceRevision !== undefined && sourceRevision !== prior.source_revision) ||
        (prior.project_id && projectId !== undefined && prior.project_id !== projectId))
    )
      return false;
    const project = projectId ?? prior?.project_id;
    if (
      spaceId &&
      project &&
      role !== "helper" &&
      !this.store.hasSpaceProject(spaceId, environmentId, project)
    )
      return false;
    return (
      role !== "linked" ||
      this.store.goals.listOwnedWorkLinks(environmentId, threadId, true).length > 0
    );
  }

  private quarantine(owner: ThreadAssignment, runId: RunId, reason: string) {
    this.db
      .prepare(`INSERT OR IGNORE INTO worker_capture_quarantine
      (environment_id,thread_id,assignment_revision,run_id,observed_at,reason) VALUES (?,?,?,?,?,?)`)
      .run(...ownerKey(owner), runId, nowIso(), reason);
    return null;
  }

  /** Show the current operator that history is incomplete without revealing
   * previous assignments, run IDs, or any of the quarantined source. */
  diagnostics(
    environmentId: EnvironmentId,
    threadId: ThreadId,
    spaceId: SpaceId,
    projectId?: ProjectId | null,
  ) {
    const owner = this.store.getThreadAssignment(environmentId, threadId);
    if (
      !owner ||
      owner.spaceId !== spaceId ||
      projectId === undefined ||
      !this.authorized(owner, projectId)
    )
      return {};
    const gap = this.db
      .prepare(`SELECT count(*) AS n,min(observed_at) AS since FROM worker_capture_gap
      WHERE environment_id=? AND thread_id=? AND assignment_revision=?`)
      .get(...ownerKey(owner));
    const quarantine = this.db
      .prepare(`SELECT min(observed_at) AS since FROM worker_capture_quarantine
      WHERE environment_id=? AND thread_id=? AND assignment_revision=?`)
      .get(...ownerKey(owner));
    const since = [gap?.since, quarantine?.since]
      .filter((v): v is string => typeof v === "string")
      .sort()[0];
    if (!since) return {};
    return {
      captureHealth: { gaps: Number(gap?.n ?? 0), quarantined: !!quarantine?.since, since },
    };
  }

  /** An explicit run lookup must fall in the recorded assignment. Before an
   * initial capture only a newly launched or positively observed current run
   * can be read. An adoption never authorizes earlier personal history. */
  canReadRun(owner: ThreadAssignment, runId: RunId | null, shell: GatewayThreadShell | null) {
    const { environmentId, threadId, spaceId } = owner;
    const environment = this.store.fleet.getEnvironment(environmentId);
    if (
      this.store.getThreadAssignment(environmentId, threadId)?.revision !== owner.revision ||
      (shell && (shell.environmentId !== environmentId || shell.threadId !== threadId)) ||
      !spaceId ||
      this.store.getSpace(spaceId)?.status !== "active" ||
      environment?.status !== "connected" ||
      (environment.role === "worker" && !environment.scopes.includes(AuthOrchestrationReadScope)) ||
      this.db
        .prepare("SELECT 1 FROM worker_capture_archive WHERE environment_id=? AND thread_id=?")
        .get(environmentId, threadId) ||
      (environment.role === "master" && this.store.internalThreadIds().has(threadId))
    )
      return false;
    if (runId && this.row(owner, runId)) return this.authorized(owner, shell?.projectId, runId);
    const boundary = this.boundary(owner);
    if (boundary?.exclude_run_id && boundary.exclude_run_id === runId) return false;
    if (owner.source === "move" && (!runId || boundary?.adopt_run_id !== runId)) return false;
    if (boundary?.from_start) return this.authorized(owner, shell?.projectId);
    if (
      !shell ||
      !shell.projectId ||
      !this.store.hasSpaceProject(spaceId, environmentId, shell.projectId)
    )
      return false;
    return runId === shell.latestRunId || (runId !== null && runId === boundary?.adopt_run_id);
  }

  /** Record an exact native identity before remote I/O. Conflicting claims
   * never overwrite the owner or copy the previous run's text into a new scope. */
  private observe(owner: ThreadAssignment, runId: RunId, projectId: ProjectId | null) {
    this.db
      .prepare(`INSERT OR IGNORE INTO worker_capture (
      environment_id,thread_id,assignment_revision,run_id,space_id,role,project_id,observed_at,capture_state
    ) VALUES (?,?,?,?,?,?,?,?,'missing')`)
      .run(...ownerKey(owner), runId, owner.spaceId, this.role(owner), projectId, nowIso());
    const row = this.row(owner, runId)!;
    if (
      row.assignment_revision !== owner.revision ||
      row.space_id !== owner.spaceId ||
      (row.project_id && projectId && row.project_id !== projectId) ||
      row.role !== this.role(owner)
    )
      return this.quarantine(owner, runId, "conflicting_owner");
    return row;
  }

  stop(owner: ThreadAssignment, runId: RunId, actor: string) {
    if (!this.observe(owner, runId, null)) return;
    this.db
      .prepare(`UPDATE worker_capture SET stop_actor=coalesce(stop_actor,?)
      WHERE environment_id=? AND thread_id=? AND run_id=?`)
      .run(actor, owner.environmentId, owner.threadId, runId);
  }

  dispatch(owner: ThreadAssignment, effect: EffectRecord, runId: RunId | null) {
    const links = this.store.goals.listOwnedWorkLinks(owner.environmentId, owner.threadId);
    const metadata = JSON.stringify({
      operationId: effect.id,
      decisionId: effect.actionId,
      commandId: effect.t3CommandId,
      ...("workerReport" in effect.payload ? { reportSchema: effect.payload.workerReport } : {}),
      checks: links.map(({ checkId }) => {
        const check = this.store.goals.getCheck(checkId);
        const goal = check && this.store.goals.getGoal(check.goalId);
        return {
          checkId,
          goalId: check?.goalId,
          checkRevision: sha256Hex(canonicalJson(check)),
          goalRevision: sha256Hex(canonicalJson(goal)),
        };
      }),
    });
    if (effect.payload.kind === "launch_thread") {
      this.db
        .prepare(`UPDATE worker_capture_boundary SET launch_json=?
        WHERE environment_id=? AND thread_id=? AND assignment_revision=?`)
        .run(metadata, ...ownerKey(owner));
    }
    if (!runId || !this.observe(owner, runId, null)) return;
    this.db
      .prepare(`UPDATE worker_capture SET dispatch_json=coalesce(dispatch_json,?)
      WHERE environment_id=? AND thread_id=? AND run_id=?`)
      .run(metadata, owner.environmentId, owner.threadId, runId);
  }

  /** Stock T3 can acknowledge only a sequence number before the native run
   * exists. The capture and the accepted command may arrive in either order.
   * Bind once, inside the writer's transaction, only on exact evidence. */
  reconcileCommand(effectId: EffectId) {
    const receipt = this.db
      .prepare(`SELECT * FROM worker_command_receipt WHERE effect_id=? AND run_id IS NULL`)
      .get(effectId);
    if (!receipt || receipt.assignment_revision == null) return;
    const effect = this.store.actions.getEffect(effectId);
    if (
      !effect ||
      (effect.status !== "done" && effect.status !== "executing") ||
      (effect.payload.kind !== "send_message" && effect.payload.kind !== "launch_thread") ||
      effect.payload.environmentId !== receipt.environment_id ||
      (effect.payload.kind === "send_message" && effect.payload.threadId !== receipt.thread_id)
    )
      return;
    const owner = this.store.getThreadAssignment(
      effect.payload.environmentId,
      receipt.thread_id as ThreadId,
    );
    if (
      !owner ||
      owner.revision !== receipt.assignment_revision ||
      owner.spaceId !== this.store.actions.getEffectSpace(effectId)
    )
      return;
    const matches = this.db
      .prepare(`SELECT * FROM worker_capture WHERE environment_id=? AND thread_id=?
        AND assignment_revision=? AND user_message_id=? LIMIT 2`)
      .all(...ownerKey(owner), "msg_" + effect.t3CommandId) as unknown as Capture[];
    const row = matches[0];
    if (
      matches.length !== 1 ||
      !row ||
      !this.authorized(owner, row.project_id, row.run_id) ||
      (row.dispatch_json && JSON.parse(row.dispatch_json).operationId !== effectId)
    )
      return;
    this.db
      .prepare(`UPDATE worker_command_receipt SET run_id=?
      WHERE effect_id=? AND run_id IS NULL`)
      .run(row.run_id, effectId);
    // A receipt found during dispatch will be picked up by accepted(). A late
    // one must only advance a live wait, never resurrect a retired decision.
    this.db
      .prepare(`UPDATE action_delivery SET observed_run_id=?,updated_at=?
      WHERE id=? AND worker_environment_id=? AND worker_thread_id=? AND assignment_revision=?
        AND state='waiting' AND observed_run_id IS NULL`)
      .run(row.run_id, nowIso(), effectId, ...ownerKey(owner));
    if (!row.dispatch_json) this.dispatch(owner, effect, row.run_id);
  }

  private correlate(owner: ThreadAssignment, row: Capture, run: GatewayWorkerRun) {
    const message = run.userMessageId;
    if (
      !message ||
      !message.startsWith("msg_echo:") ||
      (row.user_message_id && row.user_message_id !== message)
    )
      return row;
    const pending = this.db
      .prepare(`SELECT e.id FROM worker_command_receipt r
      JOIN effect_row e ON e.id=r.effect_id
      WHERE r.environment_id=? AND r.thread_id=? AND r.assignment_revision=? AND r.run_id IS NULL
        AND e.t3_command_id=? AND e.kind IN ('send_message','launch_thread') LIMIT 2`)
      .all(...ownerKey(owner), message.slice(4));
    if (!row.user_message_id)
      this.db
        .prepare(`UPDATE worker_capture SET user_message_id=? WHERE environment_id=? AND thread_id=?
        AND assignment_revision=? AND run_id=?`)
        .run(message, ...ownerKey(owner), row.run_id);
    if (pending.length !== 1) return row;
    this.reconcileCommand(pending[0]!.id as EffectId);
    return this.row(owner, row.run_id)!;
  }

  latest(environmentId: EnvironmentId, threadId: ThreadId) {
    return (
      (this.db
        .prepare(`SELECT c.run_id AS runId,c.ordinal,
        json_extract(e.payload_json,'$.resultDigest') AS resultDigest
      FROM worker_capture c JOIN thread_assignment a USING(environment_id,thread_id)
      LEFT JOIN fleet_event e ON e.id=c.event_id
      WHERE c.environment_id=? AND c.thread_id=? AND c.assignment_revision=a.revision
        AND c.ordinal IS NOT NULL ORDER BY c.ordinal DESC LIMIT 1`)
        .get(environmentId, threadId) as
        | { runId: RunId; ordinal: number; resultDigest: string | null }
        | undefined) ?? null
    );
  }

  reads(shell: GatewayThreadShell, ready: boolean): CaptureRead[] {
    const { environmentId, threadId, latestRunId: through, projectId } = shell;
    const owner = this.store.getThreadAssignment(environmentId, threadId);
    if (!owner || !through || shell.parentThreadId) return [];
    if (!this.authorized(owner, projectId)) return [];
    let boundary = this.boundary(owner);
    if (!boundary) {
      // When the previous owner left no cursor, the first observed run may
      // belong to that owner. Exclude it from the new Space's history.
      const managed = this.store.getManagedThread(environmentId, threadId);
      this.register(
        owner,
        !!managed?.launchedByEcho,
        through,
        owner.source === "move" ? through : null,
      );
      boundary = this.boundary(owner)!;
    }
    if (boundary.exclude_run_id === through) {
      this.quarantine(owner, through, "previous_assignment");
      return [];
    }
    if (
      !boundary.from_start &&
      (!boundary.adopt_run_id || boundary.adopt_run_id === boundary.exclude_run_id)
    ) {
      this.register(owner, false, through);
      boundary = this.boundary(owner)!;
    }
    const current = this.observe(owner, through, projectId);
    if (!current) return [];
    if (shell.latestRunStopRequested) this.stop(owner, through, "user");
    const after = this.latest(environmentId, threadId);
    const reads: CaptureRead[] = [];
    const changed = current.shell_revision !== shell.updatedAt;
    if (
      after?.runId !== through &&
      (ready || (changed && (after || boundary.from_start || boundary.adopt_run_id !== through))) &&
      (current.retry_at <= epochMillis() || changed)
    ) {
      reads.push({
        owner,
        query: {
          threadId,
          through,
          after,
          ...(!after && boundary.from_start ? { fromStart: true } : {}),
          ...(!after && !boundary.from_start && boundary.adopt_run_id
            ? { adoptRunId: boundary.adopt_run_id }
            : {}),
          ...(current.attempts >= 2 ? { fullHistory: true } : {}),
        },
      });
    } else if (ready && changed && after?.runId === through && current.source_digest !== null) {
      reads.push({
        owner,
        repair: through,
        query: { threadId, through, after: null, adoptRunId: through },
      });
    }
    // A previous missing answer or gap cannot prevent discovery of later runs.
    const pending = this.db
      .prepare(`SELECT * FROM worker_capture WHERE
      environment_id=? AND thread_id=? AND assignment_revision=?
      AND capture_state IN ('missing','unavailable') AND retry_at<=? AND run_id<>?
      ORDER BY retry_at,attempts,observed_at LIMIT 4`)
      .all(
        ...ownerKey(owner),
        epochMillis(),
        reads.length || !ready ? through : "",
      ) as unknown as Capture[];
    for (const row of pending) {
      reads.push({
        owner,
        repair: row.run_id,
        query: {
          threadId,
          through: row.run_id,
          after: null,
          adoptRunId: row.run_id,
          ...(row.attempts >= 2 ? { fullHistory: true } : {}),
        },
      });
    }
    const gap = this.db
      .prepare(`SELECT * FROM worker_capture_gap WHERE
      environment_id=? AND thread_id=? AND assignment_revision=? AND retry_at<=?
      ORDER BY retry_at,attempts,first_ordinal LIMIT 1`)
      .get(...ownerKey(owner), epochMillis()) as unknown as Gap | undefined;
    if (gap)
      reads.push({
        owner,
        gap,
        query: {
          threadId,
          through,
          after: null,
          firstOrdinal: gap.first_ordinal,
          lastOrdinal: gap.last_ordinal,
          fullHistory: true,
        },
      });
    return reads.map((read) => ({ ...read, query: { ...read.query, projectId } }));
  }

  private gap(owner: ThreadAssignment, first: number, last: number, attempts = 0) {
    if (last < first) return;
    this.db
      .prepare(`INSERT OR IGNORE INTO worker_capture_gap (
      environment_id,thread_id,assignment_revision,first_ordinal,last_ordinal,observed_at,attempts,retry_at
    ) VALUES (?,?,?,?,?,?,?,?)`)
      .run(...ownerKey(owner), first, last, nowIso(), attempts, retryAt(attempts));
  }

  missed(read: CaptureRead, shell: GatewayThreadShell, active = false) {
    const { owner, query, gap } = read;
    if (active) {
      this.db
        .prepare(`UPDATE worker_capture SET shell_revision=? WHERE
        environment_id=? AND thread_id=? AND assignment_revision=? AND run_id=?`)
        .run(shell.updatedAt, ...ownerKey(owner), query.through);
      return;
    }
    if (gap) {
      this.db
        .prepare(`UPDATE worker_capture_gap SET attempts=attempts+1,retry_at=?
        WHERE environment_id=? AND thread_id=? AND assignment_revision=? AND first_ordinal=?`)
        .run(retryAt(gap.attempts + 1), ...ownerKey(owner), gap.first_ordinal);
      return;
    }
    const current = this.row(owner, query.through);
    if (
      !current ||
      current.assignment_revision !== owner.revision ||
      current.capture_state === "complete"
    )
      return;
    const attempts = current.attempts + 1;
    this.db
      .prepare(`UPDATE worker_capture SET attempts=?,retry_at=?,shell_revision=?,
      capture_state=CASE WHEN ?>=3 THEN 'unavailable' ELSE capture_state END
      WHERE environment_id=? AND thread_id=? AND run_id=?`)
      .run(
        attempts,
        retryAt(attempts),
        shell.updatedAt,
        attempts,
        owner.environmentId,
        owner.threadId,
        query.through,
      );
  }

  /** A terminal shell with no readable run must still become visible after
   * bounded retries. Its ordinal stays NULL so discovery cannot skip history. */
  unavailable(
    read: CaptureRead,
    shell: GatewayThreadShell,
    makeEvent: (source: Record<string, unknown>) => FleetEvent | null,
  ) {
    const { owner, query } = read;
    if (query.through !== shell.latestRunId || read.gap) return null;
    const row = this.row(owner, query.through);
    if (
      !row ||
      row.event_id ||
      row.capture_state !== "unavailable" ||
      row.assignment_revision !== owner.revision
    )
      return null;
    const sourceDigest = sha256Hex(canonicalJson([shell.status, shell.failure, shell.completedAt]));
    const event = makeEvent({
      role: row.role,
      sourceDigest,
      sourceRevision: 1,
      captureState: "unavailable",
      nativeStatus: shell.nativeStatus ?? shell.status,
      ...(row.stop_actor ? { stopActor: row.stop_actor } : {}),
    });
    if (event)
      this.db
        .prepare(`UPDATE worker_capture SET source_revision=1,source_digest=?,event_id=?,
      native_status=?,completed_at=? WHERE environment_id=? AND thread_id=? AND run_id=?`)
        .run(
          sourceDigest,
          event.id,
          shell.nativeStatus ?? shell.status,
          shell.completedAt ?? null,
          owner.environmentId,
          owner.threadId,
          query.through,
        );
    return event;
  }

  /** Commit cursor, holes, revision and pending delivery together. Listeners
   * run only after this transaction commits. */
  save(
    read: CaptureRead,
    shell: GatewayThreadShell,
    runs: readonly GatewayWorkerRun[],
    makeEvent: (run: GatewayWorkerRun, metadata: Record<string, unknown>) => FleetEvent | null,
  ) {
    return this.store.atomic(() => {
      const { owner, query, gap, repair } = read;
      const events: FleetEvent[] = [];
      if (
        owner.environmentId !== shell.environmentId ||
        owner.threadId !== shell.threadId ||
        (query.projectId !== undefined && query.projectId !== shell.projectId) ||
        !this.authorized(owner, shell.projectId)
      )
        return events;
      if (gap)
        this.db
          .prepare(`DELETE FROM worker_capture_gap WHERE
        environment_id=? AND thread_id=? AND assignment_revision=? AND first_ordinal=?`)
          .run(...ownerKey(owner), gap.first_ordinal);
      let expected =
        gap?.first_ordinal ??
        (query.after?.ordinal != null ? query.after.ordinal + 1 : query.fromStart ? 1 : 0);
      for (const run of runs) {
        if (
          !Number.isSafeInteger(run.ordinal) ||
          run.ordinal <= 0 ||
          (repair && run.runId !== repair) ||
          run.ordinal < expected ||
          (gap && run.ordinal > gap.last_ordinal)
        )
          continue;
        if (expected > 0) this.gap(owner, expected, run.ordinal - 1, gap ? gap.attempts + 1 : 0);
        expected = run.ordinal + 1;
        const observed = this.observe(owner, run.runId, shell.projectId);
        if (!observed || (observed.ordinal != null && observed.ordinal !== run.ordinal)) continue;
        const row = this.correlate(owner, observed, run);
        const answerState =
          run.captureState ??
          (run.replyTruncated ? "truncated" : run.latestReply ? "complete" : "missing");
        const prior =
          row.event_id &&
          this.db.prepare("SELECT payload_json FROM fleet_event WHERE id=?").get(row.event_id);
        const priorPayload = prior
          ? (JSON.parse(String(prior.payload_json)) as Record<string, unknown>)
          : {};
        const nativeOutput =
          run.nativeOutput === undefined ? priorPayload.nativeOutput : run.nativeOutput;
        const state =
          run.nativeOutputPending && nativeOutput === undefined
            ? "missing"
            : run.nativeOutputOmitted
              ? "truncated"
              : answerState;
        // A sparse refresh is not grounds to delete either previously observed
        // channel or to re-open an assessment of an unchanged complete source.
        if (
          row.event_id &&
          (answerState === "missing" || answerState === "empty") &&
          priorPayload.latestReply &&
          run.nativeOutput === undefined &&
          row.native_status === (run.nativeStatus ?? run.status)
        ) {
          this.missed({ ...read, query: { ...query, through: run.runId } }, shell, true);
          continue;
        }
        const attempts = state === "missing" ? row.attempts + 1 : 0;
        const captureState = attempts >= 3 ? "unavailable" : state;
        const stopActor = row.stop_actor ?? run.stopActor;
        const status = run.nativeStatus ?? run.status;
        const source = run.sourceDigest ?? sha256Hex(canonicalJson(run));
        const digest = sha256Hex(canonicalJson([source, captureState, stopActor]));
        const changing = row.source_digest !== digest;
        const dispatch =
          row.dispatch_json ?? (run.ordinal === 1 ? this.boundary(owner)?.launch_json : null);
        const sourceRevision = row.source_revision + Number(changing);
        const event = changing
          ? makeEvent(run, {
              assignmentRevision: owner.revision,
              spaceId: owner.spaceId,
              role: this.role(owner),
              sourceRevision,
              sourceDigest: source,
              captureState,
              nativeStatus: status,
              answerState,
              ...(nativeOutput !== undefined ? { nativeOutput } : {}),
              ...(run.nativeOutputPending && nativeOutput === undefined
                ? { nativeOutputPending: true }
                : {}),
              ...(stopActor ? { stopActor } : {}),
              ...(dispatch ? { dispatch: JSON.parse(dispatch) } : {}),
            })
          : null;
        this.db
          .prepare(`UPDATE worker_capture SET project_id=?,ordinal=?,native_status=?,completed_at=?,
          capture_state=?,event_id=coalesce(?,event_id),source_digest=?,source_revision=?,attempts=?,
          retry_at=?,stop_actor=?,shell_revision=?,dispatch_json=?
          WHERE environment_id=? AND thread_id=? AND run_id=?`)
          .run(
            shell.projectId,
            run.ordinal,
            status,
            run.completedAt,
            captureState,
            event?.id ?? null,
            digest,
            sourceRevision,
            attempts,
            retryAt(attempts),
            stopActor ?? null,
            shell.updatedAt,
            dispatch ?? null,
            owner.environmentId,
            owner.threadId,
            run.runId,
          );
        if (event) events.push(event);
      }
      if (gap) this.gap(owner, expected, gap.last_ordinal, gap.attempts + 1);
      return events;
    });
  }
}
