// oxlint-disable effecttsgo/global-timers -- Polling owns an unref'ed interval that stops with the mirror.
import { epochMillis, nowIso } from "../time.ts";
import { deriveProviderInputAsk, scopedThreadIdentityKey } from "@echo/contracts";
import { AuthOrchestrationReadScope } from "@t3tools/contracts";
import type {
  EnvironmentId,
  FleetEnvironment,
  FleetEvent,
  FleetEventId,
  RunId,
  ThreadId,
} from "@echo/contracts";
import { canonicalJson, newId, sha256Hex } from "../recordIdentity.ts";
import { type OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { redactCredentials } from "../redaction.ts";
import type {
  GatewayPendingRequest,
  GatewayThreadShell,
  GatewayWorkerRun,
  NativeThreadIdentity,
  T3Gateway,
} from "./T3Gateway.ts";

export interface FleetMirrorListener {
  (event: FleetEvent, thread: GatewayThreadShell): void;
}

/** A recorded event one listener has not accepted yet. */
interface Redelivery {
  readonly listener: FleetMirrorListener;
  readonly event: FleetEvent;
  readonly thread: GatewayThreadShell;
  attempts: number;
  dueAt: number;
}

const REDELIVERY_ATTEMPTS = 6;
const REDELIVERY_QUEUE = 512;
const RECOVERY_PROBE_MS = 15 * 60_000;
const redeliveryDelay = (attempts: number) => Math.min(60_000, 2_500 * 2 ** (attempts - 1));

interface EnvMirrorState {
  readonly endpointUrl: string;
  readonly sessionSecretRef: string;
  cursor: number;
  threads: Map<ThreadId, GatewayThreadShell>;
  capturing?: ReadonlySet<ThreadId>;
  archived?: Set<ThreadId>;
  waits?: Map<ThreadId, number>;
  pending?: Promise<ReadonlyArray<FleetEvent>>;
  inspected?: { at: number; sequence: number; offset: number };
  redeliveries?: Redelivery[];
}

function readable(env: FleetEnvironment | null): env is FleetEnvironment {
  return (
    !!env &&
    env.status !== "removed" &&
    env.status !== "revocation_pending" &&
    (env.role === "master" || env.scopes.includes(AuthOrchestrationReadScope))
  );
}

function sameSession(env: FleetEnvironment | null, state: EnvMirrorState): env is FleetEnvironment {
  return (
    readable(env) &&
    env.endpointUrl === state.endpointUrl &&
    env.sessionSecretRef === state.sessionSecretRef
  );
}

function requestKey(r: GatewayPendingRequest): string {
  return `${r.source}\0${r.requestId}`;
}

function stripReply(shell: GatewayThreadShell): GatewayThreadShell {
  const { latestReply: _, failure: _failure, ...metadata } = shell;
  return metadata;
}

/**
 * State-based fleet mirror.
 * Tracks per-environment thread shells, computes deltas from state transitions,
 * deduplicates FLEET_EVENT rows, and marks stale environments cleanly on disconnect.
 */
export class FleetMirror {
  private readonly store: OrchestrationStore;
  private readonly gateway: T3Gateway;
  private readonly states = new Map<EnvironmentId, EnvMirrorState>();
  private readonly listeners = new Set<FleetMirrorListener>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(store: OrchestrationStore, gateway: T3Gateway) {
    this.store = store;
    this.gateway = gateway;
  }

  onEvent(listener: FleetMirrorListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getThreadShell(environmentId: EnvironmentId, threadId: ThreadId): GatewayThreadShell | null {
    const state = this.states.get(environmentId);
    if (!state || !sameSession(this.store.fleet.getEnvironment(environmentId), state)) return null;
    const shell = state.threads.get(threadId);
    return shell ? this.visibleShell(shell) : null;
  }

  private visibleShell(shell: GatewayThreadShell) {
    const { environmentId, threadId } = shell;
    if (shell.latestReply !== undefined && shell.latestRunId) {
      const owner = this.store.getThreadAssignment(environmentId, threadId);
      if (
        !owner ||
        !this.store.workerCapture.authorized(owner, shell.projectId, shell.latestRunId)
      ) {
        const { latestReply: _, failure: _failure, ...metadata } = shell;
        return metadata;
      }
    }
    return shell;
  }

  isArchived(environmentId: EnvironmentId, threadId: ThreadId): boolean {
    return this.states.get(environmentId)?.archived?.has(threadId) ?? false;
  }

  /** A shell can become idle before its run history finishes downloading.
   * Absence or a stale busy indicator cannot establish what the worker did. */
  observedThreadActivity(environmentId: EnvironmentId, threadId: ThreadId, runId?: RunId | null) {
    const machine = this.store.fleet.getEnvironment(environmentId);
    if (
      machine?.status !== "connected" ||
      !machine.lastSeenAt ||
      !(Date.parse(machine.lastSeenAt) >= epochMillis() - 60_000) ||
      this.isArchived(environmentId, threadId)
    )
      return "unavailable";
    const thread = this.getThreadShell(environmentId, threadId);
    if (!thread) return "unavailable";
    if (this.states.get(environmentId)?.capturing?.has(threadId)) return "busy";
    // The latest unheld run can be queued behind the active one. Only
    // discount a different turn when the foreground and latest run agree.
    // Waiting runs can own an input card without an interruptible active run.
    const foreground =
      thread.activeRunId ??
      (thread.status === "waiting" || (thread.status === "working" && !thread.hasPendingWork)
        ? thread.latestRunId
        : null);
    if (
      runId &&
      foreground &&
      foreground === thread.latestRunId &&
      foreground !== runId &&
      thread.nativeStatus !== "queued" &&
      !thread.mayHaveHeldRuns &&
      thread.pendingRequestsComplete !== false &&
      !thread.pendingRequests.some((request) => request.runId === runId)
    )
      return "idle";
    if (
      thread.activeRunId ||
      thread.hasPendingWork ||
      thread.pendingRequests.length ||
      thread.status === "waiting" ||
      thread.status === "working"
    )
      return "busy";
    return thread.pendingRequestsComplete === false ? "unavailable" : "idle";
  }

  listThreadShells(environmentId?: EnvironmentId): ReadonlyArray<GatewayThreadShell> {
    const all: Array<GatewayThreadShell> = [];
    for (const [id, state] of this.states) {
      if (environmentId !== undefined && id !== environmentId) continue;
      const env = this.store.fleet.getEnvironment(id);
      if (!sameSession(env, state)) continue;
      if (state.threads.size === 0) continue;

      let needsAuthCheck = false;
      for (const shell of state.threads.values()) {
        if (shell.latestReply !== undefined && shell.latestRunId) {
          needsAuthCheck = true;
          break;
        }
      }
      if (!needsAuthCheck) {
        for (const shell of state.threads.values()) all.push(shell);
        continue;
      }

      if (
        env.status !== "connected" ||
        (env.role === "worker" && !env.scopes.includes(AuthOrchestrationReadScope))
      ) {
        for (const shell of state.threads.values()) {
          all.push(
            shell.latestReply !== undefined && shell.latestRunId ? stripReply(shell) : shell,
          );
        }
        continue;
      }

      const db = this.store.database.db;
      const internalIds = env.role === "master" ? this.store.internalThreadIds() : null;
      const activeSpaces = new Set<string>(
        (
          db.prepare("SELECT id FROM space WHERE status = 'active'").all() as Array<{ id: string }>
        ).map((r) => r.id),
      );
      const archivedThreads = new Set<string>(
        (
          db
            .prepare("SELECT thread_id FROM worker_capture_archive WHERE environment_id = ?")
            .all(id) as Array<{ thread_id: string }>
        ).map((r) => r.thread_id),
      );
      const assignments = new Map<string, { spaceId: string | null; revision: number }>();
      for (const row of db
        .prepare(
          "SELECT thread_id, space_id, revision FROM thread_assignment WHERE environment_id = ?",
        )
        .all(id) as Array<{ thread_id: string; space_id: string | null; revision: number }>) {
        assignments.set(row.thread_id, { spaceId: row.space_id, revision: Number(row.revision) });
      }
      const managed = new Map<
        string,
        { spaceId: string | null; managed: number; purpose: string }
      >();
      for (const row of db
        .prepare(
          "SELECT thread_id, space_id, managed, purpose FROM managed_thread WHERE environment_id = ?",
        )
        .all(id) as Array<{
        thread_id: string;
        space_id: string | null;
        managed: number;
        purpose: string;
      }>) {
        managed.set(row.thread_id, {
          spaceId: row.space_id,
          managed: Number(row.managed),
          purpose: row.purpose,
        });
      }
      const spaceProjects = new Set<string>();
      for (const row of db
        .prepare("SELECT space_id, project_id FROM space_project WHERE environment_id = ?")
        .all(id) as Array<{ space_id: string; project_id: string }>) {
        spaceProjects.add(`${row.space_id}\0${row.project_id}`);
      }
      const activeWorkLinks = new Set<string>(
        (
          db
            .prepare(
              `SELECT DISTINCT l.thread_id FROM thread_assignment t
               JOIN thread_link l ON l.environment_id = t.environment_id AND l.thread_id = t.thread_id
               JOIN goal_check c ON c.id = l.check_id
               JOIN goal g ON g.id = c.goal_id AND g.space_id = t.space_id
               WHERE t.environment_id = ? AND l.status = 'linked' AND l.role = 'works_for'
                 AND c.status = 'active' AND g.status = 'active'`,
            )
            .all(id) as Array<{ thread_id: string }>
        ).map((r) => r.thread_id),
      );
      const captures = new Map<
        string,
        {
          assignmentRevision: number;
          spaceId: string | null;
          role: string;
          projectId: string | null;
        }
      >();
      for (const row of db
        .prepare(
          `SELECT thread_id, run_id, assignment_revision, space_id, role, project_id
           FROM worker_capture WHERE environment_id = ?`,
        )
        .all(id) as Array<{
        thread_id: string;
        run_id: string;
        assignment_revision: number;
        space_id: string | null;
        role: string;
        project_id: string | null;
      }>) {
        captures.set(`${row.thread_id}\0${row.run_id}`, {
          assignmentRevision: Number(row.assignment_revision),
          spaceId: row.space_id,
          role: row.role,
          projectId: row.project_id,
        });
      }

      for (const shell of state.threads.values()) {
        if (shell.latestReply === undefined || !shell.latestRunId) {
          all.push(shell);
          continue;
        }
        const owner = assignments.get(shell.threadId);
        if (
          !owner ||
          (owner.spaceId && !activeSpaces.has(owner.spaceId)) ||
          archivedThreads.has(shell.threadId) ||
          internalIds?.has(shell.threadId)
        ) {
          all.push(stripReply(shell));
          continue;
        }
        const m = managed.get(shell.threadId);
        const role = m && m.managed === 1 && m.spaceId === owner.spaceId ? m.purpose : "linked";
        const prior = captures.get(`${shell.threadId}\0${shell.latestRunId}`);
        if (
          prior &&
          (prior.assignmentRevision !== owner.revision ||
            prior.spaceId !== owner.spaceId ||
            prior.role !== role ||
            (prior.projectId &&
              shell.projectId !== undefined &&
              prior.projectId !== shell.projectId))
        ) {
          all.push(stripReply(shell));
          continue;
        }
        const project = shell.projectId ?? prior?.projectId;
        if (
          owner.spaceId &&
          project &&
          role !== "helper" &&
          !spaceProjects.has(`${owner.spaceId}\0${project}`)
        ) {
          all.push(stripReply(shell));
          continue;
        }
        if (role === "linked" && !activeWorkLinks.has(shell.threadId)) {
          all.push(stripReply(shell));
          continue;
        }
        all.push(shell);
      }
    }
    return all;
  }

  start(pollIntervalMs = 2_500): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.pollAll();
    }, pollIntervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.states.clear();
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  forgetEnvironment(environmentId: EnvironmentId): void {
    this.states.delete(environmentId);
  }

  async pollAll(): Promise<void> {
    const envs = this.store.fleet.listEnvironments().filter(readable);
    await Promise.all(envs.map((env) => this.pollEnvironment(env.environmentId)));
  }

  async pollEnvironment(environmentId: EnvironmentId): Promise<ReadonlyArray<FleetEvent>> {
    const env = this.store.fleet.getEnvironment(environmentId);
    if (!readable(env)) {
      this.forgetEnvironment(environmentId);
      return [];
    }

    let state = this.states.get(environmentId);
    if (!state || !sameSession(env, state)) {
      state = {
        endpointUrl: env.endpointUrl,
        sessionSecretRef: env.sessionSecretRef,
        cursor: 0,
        threads: new Map(),
      };
      this.states.set(environmentId, state);
    }

    // Deduplicate per worker so a slow remote never blocks updates from the Master.
    if (state.pending) return state.pending;
    state.pending = this.pollOnce(environmentId, state);
    try {
      return await state.pending;
    } finally {
      delete state.pending;
    }
  }

  private async pollOnce(
    environmentId: EnvironmentId,
    state: EnvMirrorState,
  ): Promise<ReadonlyArray<FleetEvent>> {
    const currentEnvironment = () => {
      // stop() clears the map before the engine closes the database.
      if (this.states.get(environmentId) !== state) return null;
      const current = this.store.fleet.getEnvironment(environmentId);
      if (sameSession(current, state)) return current;
      this.forgetEnvironment(environmentId);
      return null;
    };
    try {
      const current = currentEnvironment();
      if (!current) return [];
      // Independent of the network: the events are already recorded locally.
      this.redeliver(state);
      // Confirm native deletions less often than fetching active runs. A missed probe is retried
      // independently of the shell cursor and never constitutes an instruction to prune anything.
      const due = !state.inspected || epochMillis() - state.inspected.at >= 30_000;
      const references = due ? this.store.nativeReferences(current) : null;
      const probe = references
        ? {
            projectIds: references.projectIds,
            threadIds: [...new Set([...references.threadIds, ...state.threads.keys()])],
            afterSequence: state.inspected?.sequence ?? 0,
            offset: state.inspected?.offset ?? 0,
          }
        : undefined;
      const revision = this.store.database.getRevision();
      const delta = await this.gateway.pollShellDelta(environmentId, state.cursor, probe);
      const env = currentEnvironment();
      if (!env || delta.environmentId !== environmentId) return [];
      // The response can predate an adoption or move even when the original
      // Space owns the thread again. Wait for a fresh shell in that case.
      const moved = new Set(
        this.store.database.getRevision() === revision
          ? []
          : this.store.database.db
              .prepare(
                "SELECT thread_id FROM thread_assignment WHERE environment_id=? AND revision>?",
              )
              .all(environmentId, revision)
              .map((row) => row.thread_id as ThreadId),
      );
      const unchanged = (id: ThreadId) => !moved.has(id);
      const fresh = (thread: NativeThreadIdentity) =>
        thread.environmentId === environmentId && unchanged(thread.threadId);
      const now = nowIso();
      const lastSeenMs = env.lastSeenAt ? Date.parse(env.lastSeenAt) : Number.NaN;
      const staleLastSeen = Number.isNaN(lastSeenMs) || epochMillis() - lastSeenMs >= 25_000;
      if (env.status !== "connected") {
        this.store.fleet.saveEnvironment("system:fleet_mirror", {
          ...env,
          status: "connected",
          lastSeenAt: now,
        });
      } else if (staleLastSeen) {
        this.store.fleet.recordHeartbeat(environmentId, now);
      }
      if (delta.deletions) {
        const visible = new Set(
          [...delta.threads, ...(delta.archivedThreads ?? [])]
            .filter((thread) => thread.environmentId === environmentId)
            .map((thread) => thread.threadId),
        );
        const threadIds = delta.deletions.threadIds.filter(
          (id) => !visible.has(id) && unchanged(id),
        );
        this.store.reconcileNativeDeletions(env, { ...delta.deletions, threadIds });
        for (const id of threadIds) {
          state.threads.delete(id);
          state.archived?.delete(id);
          state.waits?.delete(id);
        }
      }
      if (probe) {
        state.inspected = {
          at: epochMillis(),
          sequence: delta.retryReplay ? probe.afterSequence : delta.cursor,
          offset: probe.offset + 1,
        };
      }
      const events = await this.reconcileThreads(
        environmentId,
        state,
        delta.threads.filter(fresh),
        delta.archivedThreads?.filter(fresh),
      );
      state.cursor = delta.cursor;
      return events;
    } catch (error) {
      const env = currentEnvironment();
      if (!env) return [];
      const message = error instanceof Error ? error.message : String(error);
      const nextStatus =
        message.includes("401") || message.includes("403") ? "auth_failed" : "retrying";
      if (env.status !== nextStatus) {
        this.store.fleet.saveEnvironment("system:fleet_mirror", {
          ...env,
          status: nextStatus,
        });
      }
      return [];
    }
  }

  /**
   * Reconciles incoming thread shells against last known state.
   * Never expires open Actions on partial/empty snapshots when an env disconnects.
   */
  private async reconcileThreads(
    environmentId: EnvironmentId,
    state: EnvMirrorState,
    incoming: ReadonlyArray<GatewayThreadShell>,
    archived: ReadonlyArray<NativeThreadIdentity> = [],
  ): Promise<ReadonlyArray<FleetEvent>> {
    const emitted: Array<FleetEvent> = [];
    const now = nowIso();

    const db = this.store.database.db;
    const newArchived: NativeThreadIdentity[] = [];
    for (const t of archived) {
      if (t.environmentId === environmentId && !state.archived?.has(t.threadId)) {
        newArchived.push(t);
      }
    }
    const ids = new Set<ThreadId>();
    const ambiguous = new Set<ThreadId>();
    for (const item of incoming) {
      if (item.environmentId !== environmentId) continue;
      if (ids.has(item.threadId)) ambiguous.add(item.threadId);
      else ids.add(item.threadId);
    }
    for (const item of archived) {
      if (item.environmentId !== environmentId) continue;
      if (ids.has(item.threadId)) ambiguous.add(item.threadId);
      else ids.add(item.threadId);
    }

    const incomingNewcomers: GatewayThreadShell[] = [];
    for (const t of incoming) {
      if (t.environmentId === environmentId && !state.threads.has(t.threadId)) {
        incomingNewcomers.push(t);
      }
    }
    const newcomers: NativeThreadIdentity[] = [...incomingNewcomers, ...newArchived];
    if (newcomers.length) {
      const unambiguousNewcomers = ambiguous.size
        ? newcomers.filter((t) => !ambiguous.has(t.threadId))
        : newcomers;
      if (unambiguousNewcomers.length) {
        this.store.discoverThreads(environmentId, unambiguousNewcomers);
      }
    }

    if (newArchived.length || incomingNewcomers.length) {
      const archivedInDb = new Set<ThreadId>(
        (
          db
            .prepare("SELECT thread_id FROM worker_capture_archive WHERE environment_id = ?")
            .all(environmentId) as Array<{ thread_id: ThreadId }>
        ).map((r) => r.thread_id),
      );
      if (newArchived.length) {
        state.archived ??= new Set();
        const toArchive: ThreadId[] = [];
        for (const thread of newArchived) {
          if (ambiguous.has(thread.threadId)) continue;
          state.archived.add(thread.threadId);
          state.threads.delete(thread.threadId);
          if (!archivedInDb.has(thread.threadId)) toArchive.push(thread.threadId);
        }
        if (toArchive.length) {
          this.store.atomic(() => {
            for (const threadId of toArchive) {
              this.store.workerCapture.archive(environmentId, threadId, true);
            }
          });
        }
      }
      if (incomingNewcomers.length) {
        const toUnarchive: ThreadId[] = [];
        for (const observed of incomingNewcomers) {
          if (ambiguous.has(observed.threadId)) continue;
          if (archivedInDb.has(observed.threadId)) toUnarchive.push(observed.threadId);
        }
        if (toUnarchive.length) {
          this.store.atomic(() => {
            for (const threadId of toUnarchive) {
              this.store.workerCapture.archive(environmentId, threadId, false);
            }
          });
        }
      }
    }

    if (incomingNewcomers.length) {
      const unprocessedByThread = new Map<ThreadId, FleetEvent[]>();
      const rawUnprocessed = db
        .prepare(
          `SELECT id, environment_id AS environmentId, thread_id AS threadId,
                  run_id AS runId, type, dedupe_key AS dedupeKey, observed_at AS observedAt,
                  processed_at AS processedAt, payload_json AS payload
           FROM fleet_event
           WHERE environment_id = ? AND thread_id IS NOT NULL AND processed_at IS NULL
           ORDER BY rowid`,
        )
        .all(environmentId) as Array<Record<string, unknown>>;
      for (const row of rawUnprocessed) {
        const tid = row.threadId as ThreadId;
        let list = unprocessedByThread.get(tid);
        if (!list) {
          list = [];
          unprocessedByThread.set(tid, list);
        }
        list.push({ ...row, payload: JSON.parse(String(row.payload)) } as FleetEvent);
      }
      for (const observed of incomingNewcomers) {
        if (ambiguous.has(observed.threadId)) continue;
        state.archived?.delete(observed.threadId);
        const outstandingList = unprocessedByThread.get(observed.threadId);
        if (outstandingList) {
          for (const outstanding of outstandingList) {
            this.notify(outstanding, observed);
          }
        }
      }
    }
    if (state.archived?.size) {
      for (const observed of incoming) {
        if (observed.environmentId !== environmentId || ambiguous.has(observed.threadId)) continue;
        state.archived.delete(observed.threadId);
      }
    }

    const restored = new Map<ThreadId, GatewayPendingRequest[]>();
    if (newcomers.length) {
      // The first complete snapshot must close requests a user answered while
      // the Master was offline. A missing thread is never a resolution.
      const rows = db
        .prepare(
          `SELECT thread_id, source, source_ref, kind, ask, steps_json
           FROM action
           WHERE status IN ('open', 'snoozed')
             AND environment_id = ?
             AND thread_id IS NOT NULL
             AND source_ref IS NOT NULL
             AND source IN ('t3_request', 't3_workflow')
           ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END, rank ASC, created_at ASC`,
        )
        .all(environmentId) as Array<{
        thread_id: ThreadId;
        source: "t3_request" | "t3_workflow";
        source_ref: string;
        kind: string;
        ask: string;
        steps_json: string;
      }>;
      for (const action of rows) {
        const prior = restored.get(action.thread_id) ?? [];
        const steps = JSON.parse(action.steps_json) as Array<{ kind?: string; heading?: string }>;
        const first = steps[0];
        const restricted =
          (first?.kind === "native" || first?.kind === "secret") &&
          first.heading !== "Loading worker request";
        prior.push({
          requestId: action.source_ref,
          source: action.source,
          kind: action.kind === "approval" ? "approval" : "input",
          title: action.ask,
          detail: "",
          incomplete: !restricted,
          ...(restricted ? { userOnly: true, nativeOnly: first.kind === "native" } : {}),
        });
        restored.set(action.thread_id, prior);
      }
    }

    const workers = this.gateway.readWorkerRuns
      ? this.store.listWorkerThreadIds(environmentId)
      : new Set<ThreadId>();

    // Batch read ownership and capture cursor metadata once per poll to skip
    // mathematically unchanged worker threads without running per-thread writes.
    const assignmentsByThread = new Map<ThreadId, { spaceId: string | null; revision: number }>();
    const managedByThread = new Map<
      ThreadId,
      { spaceId: string | null; managed: number; purpose: string }
    >();
    const boundariesByThreadRev = new Map<
      string,
      { fromStart: number; adoptRunId: string | null; excludeRunId: string | null }
    >();
    const capturesByThreadRun = new Map<
      string,
      {
        assignmentRevision: number;
        spaceId: string | null;
        role: string;
        projectId: string | null;
        ordinal: number | null;
        captureState: string;
        shellRevision: string | null;
        stopActor: string | null;
      }
    >();
    const maxOrdinalByThreadRev = new Map<string, { ordinal: number; runId: string }>();
    const dueRetriesByThreadRev = new Map<string, Set<string>>();
    const dueGapsByThreadRev = new Set<string>();

    if (workers.size > 0) {
      const nowMs = epochMillis();
      for (const row of db
        .prepare(
          "SELECT thread_id, space_id, revision FROM thread_assignment WHERE environment_id = ?",
        )
        .all(environmentId) as Array<{
        thread_id: ThreadId;
        space_id: string | null;
        revision: number;
      }>) {
        assignmentsByThread.set(row.thread_id, {
          spaceId: row.space_id,
          revision: Number(row.revision),
        });
      }
      for (const row of db
        .prepare(
          "SELECT thread_id, space_id, managed, purpose FROM managed_thread WHERE environment_id = ?",
        )
        .all(environmentId) as Array<{
        thread_id: ThreadId;
        space_id: string | null;
        managed: number;
        purpose: string;
      }>) {
        managedByThread.set(row.thread_id, {
          spaceId: row.space_id,
          managed: Number(row.managed),
          purpose: row.purpose,
        });
      }
      for (const row of db
        .prepare(
          `SELECT thread_id, assignment_revision, from_start, adopt_run_id, exclude_run_id
           FROM worker_capture_boundary WHERE environment_id = ?`,
        )
        .all(environmentId) as Array<{
        thread_id: ThreadId;
        assignment_revision: number;
        from_start: number;
        adopt_run_id: string | null;
        exclude_run_id: string | null;
      }>) {
        boundariesByThreadRev.set(`${row.thread_id}\0${Number(row.assignment_revision)}`, {
          fromStart: Number(row.from_start),
          adoptRunId: row.adopt_run_id,
          excludeRunId: row.exclude_run_id,
        });
      }
      for (const row of db
        .prepare(
          `SELECT thread_id, run_id, assignment_revision, space_id, role, project_id,
                  ordinal, capture_state, shell_revision, stop_actor, retry_at
           FROM worker_capture WHERE environment_id = ?`,
        )
        .all(environmentId) as Array<{
        thread_id: ThreadId;
        run_id: string;
        assignment_revision: number;
        space_id: string | null;
        role: string;
        project_id: string | null;
        ordinal: number | null;
        capture_state: string;
        shell_revision: string | null;
        stop_actor: string | null;
        retry_at: number;
      }>) {
        const rev = Number(row.assignment_revision);
        const revKey = `${row.thread_id}\0${rev}`;
        const ord = row.ordinal === null ? null : Number(row.ordinal);
        capturesByThreadRun.set(`${row.thread_id}\0${row.run_id}`, {
          assignmentRevision: rev,
          spaceId: row.space_id,
          role: row.role,
          projectId: row.project_id,
          ordinal: ord,
          captureState: row.capture_state,
          shellRevision: row.shell_revision,
          stopActor: row.stop_actor,
        });
        if (ord !== null) {
          const prevMax = maxOrdinalByThreadRev.get(revKey);
          if (!prevMax || ord > prevMax.ordinal) {
            maxOrdinalByThreadRev.set(revKey, { ordinal: ord, runId: row.run_id });
          }
        }
        if (
          (row.capture_state === "missing" || row.capture_state === "unavailable") &&
          Number(row.retry_at) <= nowMs
        ) {
          let set = dueRetriesByThreadRev.get(revKey);
          if (!set) {
            set = new Set();
            dueRetriesByThreadRev.set(revKey, set);
          }
          set.add(row.run_id);
        }
      }
      for (const row of db
        .prepare(
          `SELECT DISTINCT thread_id, assignment_revision
           FROM worker_capture_gap WHERE environment_id = ? AND retry_at <= ?`,
        )
        .all(environmentId, nowMs) as Array<{ thread_id: ThreadId; assignment_revision: number }>) {
        dueGapsByThreadRev.add(`${row.thread_id}\0${Number(row.assignment_revision)}`);
      }
    }

    const capture: Array<{ shell: GatewayThreadShell; revision: number }> = [];
    for (const observed of incoming) {
      if (observed.environmentId !== environmentId || ambiguous.has(observed.threadId)) continue;
      const prev = state.threads.get(observed.threadId);
      const previous = prev?.pendingRequests ?? restored.get(observed.threadId) ?? [];
      let next: GatewayThreadShell;

      if (
        previous.length === 0 &&
        observed.pendingRequests.length === 0 &&
        observed.status !== "waiting"
      ) {
        state.waits?.delete(observed.threadId);
        next = observed;
        state.threads.set(next.threadId, next);
      } else {
        const prior = new Map<string, GatewayPendingRequest>();
        for (const req of previous) prior.set(requestKey(req), req);
        const current = new Map<string, GatewayPendingRequest>();
        for (const req of observed.pendingRequests) current.set(requestKey(req), req);
        if (
          observed.status === "waiting" &&
          !current.size &&
          !previous.some((r) => !r.requestId.startsWith("waiting:"))
        ) {
          state.waits ??= new Map();
          const polls = (state.waits.get(observed.threadId) ?? 0) + 1;
          state.waits.set(observed.threadId, polls);
          if (polls >= 3) {
            const diagnostic: GatewayPendingRequest = {
              requestId: "waiting:" + (observed.latestRunId ?? "unknown"),
              source: "t3_request",
              kind: "input",
              userOnly: true,
              nativeOnly: true,
              title: "Check the waiting worker in T3",
              detail: "",
            };
            current.set(requestKey(diagnostic), diagnostic);
          }
        } else state.waits?.delete(observed.threadId);
        for (const [key, request] of prior) {
          const cur = current.get(key);
          if (
            (!cur &&
              observed.pendingRequestsComplete === false &&
              !(request.requestId.startsWith("waiting:") && current.size)) ||
            (cur?.incomplete && !request.incomplete) ||
            // A later partial or stale projection must never make a private
            // request answerable. A new request ID starts a fresh form.
            (request.userOnly && !request.incomplete && cur && !cur.userOnly)
          )
            current.set(key, request);
        }
        next = { ...observed, pendingRequests: [...current.values()] };
        state.threads.set(next.threadId, next);

        // 1. Pending request additions -> needs_input or workflow_needs_input
        for (const req of next.pendingRequests) {
          const old = prior.get(requestKey(req));
          // A title change is metadata, not a second request. Updating only ask
          // also handles repeated renames without disturbing a snooze or draft.
          if (
            old &&
            !old.userOnly &&
            !req.incomplete &&
            !req.userOnly &&
            !req.backgroundTask &&
            req.kind === "input" &&
            old.kind === "input" &&
            req.steps?.length &&
            old.title !== req.title
          ) {
            const action = this.store.actions.findActionByDedupeKey(
              `${req.source}:${scopedThreadIdentityKey(environmentId, next.threadId)}:${req.requestId}`,
            );
            if (
              action?.source === req.source &&
              action.kind === "input" &&
              action.sourceRef === req.requestId &&
              action.threadId === next.threadId &&
              action.environmentId === environmentId &&
              action.spaceId === this.store.resolveThreadSpace(environmentId, next.threadId) &&
              (action.status === "open" || action.status === "snoozed") &&
              canonicalJson(action.steps) === canonicalJson(req.steps)
            ) {
              const ask = deriveProviderInputAsk(action, { subject: next.title });
              if (ask !== action.ask)
                this.store.actions.updateAction("system:fleet_mirror", { ...action, ask });
            }
          }
          if (!old || (old.incomplete && !req.incomplete) || (!old.userOnly && req.userOnly)) {
            const eventType = req.source === "t3_workflow" ? "workflow_needs_input" : "needs_input";
            const prefix = req.incomplete ? "provisional:" : req.userOnly ? "private:" : "";
            const scope = `${scopedThreadIdentityKey(environmentId, next.threadId)}:${req.requestId}`;
            const key = `${eventType}:${scope}`;
            // Before approval cards included the provider category and app, the
            // same request was stored under a different title and summary. Only
            // revisit a restored, public approval, never an internal guard reply.
            const approval = !prefix && req.kind === "approval";
            const previousApprovalId =
              approval &&
              old?.incomplete &&
              old.kind === "approval" &&
              db
                .prepare(
                  `SELECT a.id FROM action a LEFT JOIN fleet_event f ON f.dedupe_key = ?
                     WHERE a.dedupe_key = ? AND a.status IN ('open','snoozed')
                     AND a.kind = 'approval' AND a.steps_json = '[]'
                     AND json_extract(f.payload_json, '$.approvalContext') IS NULL`,
                )
                .get(key, `${req.source}:${scope}`)?.id;
            const restoredInputRefresh =
              !prefix &&
              req.kind === "input" &&
              !req.backgroundTask &&
              Boolean(req.steps?.length) &&
              old?.kind === "input" &&
              old.title !== "Loading worker request" &&
              old.title !== req.title &&
              Boolean(old.incomplete);
            const ev = this.emitIfNew({
              environmentId,
              threadId: next.threadId,
              runId: req.runId ?? next.latestRunId,
              type: eventType,
              dedupeKey:
                (previousApprovalId
                  ? "approval-context:"
                  : restoredInputRefresh
                    ? "input-identity:"
                    : prefix) + key,
              payload: {
                ...serializePendingRequest(req, next),
                userOnly: req.userOnly === true,
                ...(approval ? { approvalContext: true } : {}),
                ...(previousApprovalId ? { previousApprovalId } : {}),
              },
              observedAt: now,
            });
            if (ev) {
              emitted.push(ev);
              this.notify(ev, next);
            }
          }
        }

        // 2. Pending request removals -> input_resolved
        if (next.pendingRequestsComplete !== false || current.size) {
          for (const oldReq of previous) {
            if (next.pendingRequestsComplete === false && !oldReq.requestId.startsWith("waiting:"))
              continue;
            if (!current.has(requestKey(oldReq))) {
              const ev = this.emitIfNew({
                environmentId,
                threadId: next.threadId,
                runId: oldReq.runId ?? next.latestRunId,
                type: "input_resolved",
                dedupeKey: `input_resolved:${scopedThreadIdentityKey(environmentId, next.threadId)}:${oldReq.source}:${oldReq.requestId}`,
                payload: {
                  requestId: oldReq.requestId,
                  source: oldReq.source,
                  projectId: next.projectId,
                  threadTitle: next.title,
                  ...(next.parentThreadId ? { parentThreadId: next.parentThreadId } : {}),
                },
                observedAt: now,
              });
              if (ev) {
                emitted.push(ev);
                this.notify(ev, next);
              }
            }
          }
        }
      }

      // Changes to managed ownership must trigger a read even when the shell
      // itself did not change (a worker can finish before launch returns).
      if (workers.has(next.threadId) && next.latestRunId && !next.parentThreadId) {
        const owner = assignmentsByThread.get(next.threadId);
        if (owner) {
          const revKey = `${next.threadId}\0${owner.revision}`;
          const boundary = boundariesByThreadRev.get(revKey);
          const cap = capturesByThreadRun.get(`${next.threadId}\0${next.latestRunId}`);
          const m = managedByThread.get(next.threadId);
          const currentRole =
            m && m.managed === 1 && m.spaceId === owner.spaceId ? m.purpose : "linked";
          const isReady = ready(next);
          const hasAfter = maxOrdinalByThreadRev.has(revKey);
          const dueRetries = dueRetriesByThreadRev.get(revKey);
          const hasOtherDueRetry = dueRetries
            ? isReady
              ? dueRetries.size > 0
              : dueRetries.size > 1 || (dueRetries.size === 1 && !dueRetries.has(next.latestRunId))
            : false;
          const upToDate =
            boundary !== undefined &&
            boundary.excludeRunId !== next.latestRunId &&
            (boundary.fromStart === 1 ||
              (boundary.adoptRunId !== null && boundary.adoptRunId !== boundary.excludeRunId)) &&
            cap !== undefined &&
            cap.assignmentRevision === owner.revision &&
            cap.spaceId === owner.spaceId &&
            cap.role === currentRole &&
            (!cap.projectId || !next.projectId || cap.projectId === next.projectId) &&
            !(next.latestRunStopRequested && !cap.stopActor) &&
            !hasOtherDueRetry &&
            !dueGapsByThreadRev.has(revKey) &&
            (isReady
              ? cap.shellRevision === next.updatedAt &&
                cap.ordinal !== null &&
                cap.captureState !== "missing" &&
                cap.captureState !== "unavailable" &&
                maxOrdinalByThreadRev.get(revKey)?.runId === next.latestRunId
              : cap.shellRevision === next.updatedAt ||
                (!hasAfter &&
                  boundary.fromStart === 0 &&
                  boundary.adoptRunId === next.latestRunId));
          if (!upToDate) {
            capture.push({ shell: next, revision: owner.revision });
          }
        }
        if (
          prev?.latestRunId === next.latestRunId &&
          prev.latestReply !== undefined &&
          prev.updatedAt === next.updatedAt
        )
          state.threads.set(next.threadId, { ...next, latestReply: prev.latestReply });
        continue;
      }
      if (
        ready(next) &&
        next.latestRunId &&
        (!prev ||
          prev.latestRunId !== next.latestRunId ||
          prev.status !== next.status ||
          !ready(prev))
      ) {
        const event = this.settled(next, next.latestRunId);
        if (event) emitted.push(event);
      }
    }

    // Reconcile native requests before issuing any potentially slow history
    // reads. Bound concurrency and retry individual failures at the next poll.
    const read = this.gateway.readWorkerRuns;
    if (!read || capture.length === 0) return emitted;
    const queue = capture.values();
    const drain = async () => {
      for (const { shell, revision } of queue) {
        const { threadId, latestRunId } = shell;
        if (this.states.get(environmentId) !== state || !latestRunId) return;
        if (this.store.getThreadAssignment(environmentId, threadId)?.revision !== revision)
          continue;
        const jobs = this.store.atomic(() => this.store.workerCapture.reads(shell, ready(shell)));
        for (let jobIndex = 0; jobIndex < jobs.length; jobIndex++) {
          const job = jobs[jobIndex]!;
          const current = () => {
            if (this.states.get(environmentId) !== state) return false;
            const active = this.store.fleet.getEnvironment(environmentId);
            return (
              sameSession(active, state) &&
              active.status === "connected" &&
              this.store.workerCapture.authorized(job.owner, shell.projectId)
            );
          };
          if (jobIndex === 0) {
            if (
              this.states.get(environmentId) !== state ||
              !sameSession(this.store.fleet.getEnvironment(environmentId), state)
            )
              break;
          } else if (!current()) {
            break;
          }
          const missed = () => {
            const event = this.store.atomic(() => {
              this.store.workerCapture.missed(job, shell, !ready(shell) && !job.gap && !job.repair);
              return ready(shell)
                ? this.store.workerCapture.unavailable(job, shell, (source) =>
                    this.settled(shell, latestRunId, undefined, source),
                  )
                : null;
            });
            if (event) {
              emitted.push(event);
              this.notify(event, shell);
            }
          };
          let runs: readonly GatewayWorkerRun[];
          try {
            runs = await read.call(this.gateway, environmentId, job.query);
          } catch {
            if (current()) missed();
            continue;
          }
          if (!current()) break;
          const terminal = runs.filter((run) => run.runId !== latestRunId || ready(shell));
          if (!terminal.length) {
            missed();
            continue;
          }
          const snapshots = new Map<RunId, GatewayThreadShell>();
          const events = this.store.workerCapture.save(job, shell, terminal, (run, source) => {
            const {
              latestReply: _,
              failure: _failure,
              completedAt: _completedAt,
              ...metadata
            } = shell;
            const snapshot: GatewayThreadShell = {
              ...metadata,
              status: source.stopActor ? "cancelled" : run.status,
              latestRunId: run.runId,
              latestReply: run.latestReply,
              pendingRequests: [],
              hasPendingWork: false,
              ...(run.completedAt ? { completedAt: run.completedAt } : {}),
              ...(run.runId === latestRunId && shell.failure ? { failure: shell.failure } : {}),
              ...(run.failure ? { failure: run.failure } : {}),
            };
            snapshots.set(run.runId, snapshot);
            return this.settled(snapshot, run.runId, run, source);
          });
          for (const event of events) {
            const snapshot = snapshots.get(event.runId!)!;
            if (event.runId === latestRunId)
              state.threads.set(threadId, { ...shell, latestReply: snapshot.latestReply ?? "" });
            emitted.push(event);
            this.notify(event, snapshot);
          }
        }
      }
    };
    state.capturing = new Set(capture.map(({ shell }) => shell.threadId));
    try {
      await Promise.all(Array.from({ length: Math.min(4, capture.length) }, drain));
    } finally {
      delete state.capturing;
    }
    return emitted;
  }

  private settled(
    shell: GatewayThreadShell,
    runId: RunId,
    captured?: GatewayWorkerRun,
    source?: Record<string, unknown>,
  ) {
    const { environmentId, threadId } = shell;
    const status =
      source?.stopActor || (!source && shell.latestRunStopRequested) ? "cancelled" : shell.status;
    const reply = redactCredentials(shell.latestReply ?? "");
    const resultDigest =
      status === "completed"
        ? (captured?.resultDigest ?? (reply.trim() ? sha256Hex(reply.trim()) : null))
        : null;
    const key = scopedThreadIdentityKey(environmentId, threadId);
    const event = this.emitIfNew({
      environmentId,
      threadId,
      runId,
      type: "run_settled",
      dedupeKey: source
        ? "worker_result:" +
          JSON.stringify([environmentId, threadId, runId, source?.sourceRevision])
        : "run_settled:" + key + ":" + runId + ":" + status,
      payload: {
        ...source,
        ...(!source && this.gateway.readWorkerRuns && !reply ? { captureState: "missing" } : {}),
        ...(captured?.nativeOutput !== undefined ? { nativeOutput: captured.nativeOutput } : {}),
        ...(captured?.nativeOutputOmitted ? { nativeOutputOmitted: true } : {}),
        ...(captured?.requestedAt ? { requestedAt: captured.requestedAt } : {}),
        ...(!captured && shell.nativeStatus ? { nativeStatus: shell.nativeStatus } : {}),
        ...(!captured && shell.latestRunStopRequested ? { stopActor: "user" } : {}),
        // The capture cursor needs the raw digest. Only the inbox has the
        // parsed result and assignment history needed to judge progress.
        resultDigest,
        status,
        projectId: shell.projectId,
        threadTitle: redactCredentials(shell.title),
        branch: shell.branch && redactCredentials(shell.branch),
        latestReply: reply.slice(0, 16_000),
        replyTruncated:
          captured?.nativeOutputOmitted || (captured?.replyTruncated ?? reply.length > 16_000),
        excerptRange: {
          start: 0,
          end: Math.min(reply.length, 16_000),
          totalChars: captured?.totalChars ?? reply.length,
        },
        ...(captured ? { ordinal: captured.ordinal } : {}),
        ...(shell.completedAt ? { completedAt: shell.completedAt } : {}),
        ...(shell.failure ? { failure: redactCredentials(shell.failure).slice(0, 1000) } : {}),
        ...(shell.parentThreadId ? { parentThreadId: shell.parentThreadId } : {}),
      },
      observedAt: nowIso(),
    });
    if (event && !source) this.notify(event, shell);
    return event;
  }

  private emitIfNew(input: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId | null;
    readonly runId: RunId | null;
    readonly type: FleetEvent["type"];
    readonly dedupeKey: string;
    readonly payload: Record<string, unknown>;
    readonly observedAt: FleetEvent["observedAt"];
  }): FleetEvent | null {
    const owner = input.threadId
      ? this.store.getThreadAssignment(input.environmentId, input.threadId)
      : null;
    const event: FleetEvent = {
      id: newId("fev") as FleetEventId,
      environmentId: input.environmentId,
      threadId: input.threadId,
      runId: input.runId,
      type: input.type,
      payload: {
        ...input.payload,
        assignmentRevision: owner?.revision ?? null,
        spaceId: owner?.spaceId ?? null,
      },
      dedupeKey: input.dedupeKey,
      observedAt: input.observedAt,
      processedAt: null,
    };
    const inserted = this.store.recordFleetEvent(event);
    return inserted ? event : null;
  }

  /**
   * A listener failure belongs to one event of one thread. It never aborts the poll,
   * so other threads keep their updates, the cursor advances and the connection stays
   * healthy. The event is already recorded: keep offering it to the listener that
   * failed. After a burst of failures, probe infrequently until recovery or restart.
   */
  private notify(event: FleetEvent, thread: GatewayThreadShell): void {
    if (!this.store.isCurrentFleetEvent(event)) return;
    for (const listener of this.listeners) {
      try {
        listener(event, thread);
      } catch (error) {
        this.listenerFailed({ listener, event, thread, attempts: 1, dueAt: 0 }, error);
      }
    }
  }

  private listenerFailed(item: Redelivery, error: unknown): void {
    const state = this.states.get(item.event.environmentId);
    const queue = state && (state.redeliveries ??= []);
    const retry = !!queue && queue.length < REDELIVERY_QUEUE;
    const probing = item.attempts >= REDELIVERY_ATTEMPTS;
    if (retry) {
      item.dueAt = epochMillis() + (probing ? RECOVERY_PROBE_MS : redeliveryDelay(item.attempts));
      queue.push(item);
    }
    if (retry && item.attempts !== 1 && item.attempts !== REDELIVERY_ATTEMPTS) return;
    try {
      this.store.commit(
        "system:fleet_mirror",
        !retry
          ? "fleet_event.listener_abandoned"
          : probing
            ? "fleet_event.listener_deferred"
            : "fleet_event.listener_failed",
        "fleet_event",
        item.event.id,
        {
          type: item.event.type,
          environmentId: item.event.environmentId,
          threadId: item.event.threadId,
          attempts: item.attempts,
          reason: redactCredentials(error instanceof Error ? error.message : String(error)).slice(
            0,
            500,
          ),
        },
        () => undefined,
      );
    } catch {
      // The database can close while a poll is finishing. The event itself is durable.
    }
  }

  private redeliver(state: EnvMirrorState): void {
    const queue = state.redeliveries;
    if (!queue?.length) return;
    const now = epochMillis();
    delete state.redeliveries;
    for (const item of queue) {
      if (item.dueAt > now) {
        (state.redeliveries ??= []).push(item);
        continue;
      }
      // Ownership can change and a listener can unsubscribe while an event waits.
      if (!this.listeners.has(item.listener) || !this.store.isCurrentFleetEvent(item.event))
        continue;
      try {
        item.listener(item.event, item.thread);
      } catch (error) {
        item.attempts += 1;
        this.listenerFailed(item, error);
      }
    }
  }
}

function ready(thread: GatewayThreadShell): boolean {
  return (
    (thread.status === "completed" ||
      thread.status === "failed" ||
      thread.status === "cancelled") &&
    !thread.hasPendingWork &&
    thread.pendingRequestsComplete !== false &&
    !thread.pendingRequests.length
  );
}

function serializePendingRequest(
  req: GatewayPendingRequest,
  thread: GatewayThreadShell,
): Record<string, unknown> {
  return {
    requestId: req.requestId,
    source: req.source,
    kind: req.kind,
    ...(req.incomplete ? { incomplete: true } : {}),
    ...(req.backgroundTask ? { backgroundTask: true } : {}),
    ...(req.subagentId ? { subagentId: req.subagentId } : {}),
    ...(thread.parentThreadId ? { parentThreadId: thread.parentThreadId } : {}),
    ...(req.supportsFeedback ? { supportsFeedback: true } : {}),
    title: req.backgroundTask ? req.title : req.userOnly ? "Complete this step in T3" : req.title,
    detail: req.userOnly ? "" : req.detail,
    command: req.userOnly ? null : (req.command ?? null),
    ...(req.userOnly ? { options: [] } : req.options !== undefined ? { options: req.options } : {}),
    ...(req.nativeOnly ? { nativeOnly: true } : {}),
    ...(!req.userOnly && req.steps ? { steps: req.steps } : {}),
    projectId: thread.projectId,
    threadTitle: redactCredentials(thread.title),
    branch: thread.branch && redactCredentials(thread.branch),
  };
}
