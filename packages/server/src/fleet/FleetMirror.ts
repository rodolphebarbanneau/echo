// oxlint-disable effecttsgo/global-timers -- Polling owns an unref'ed interval that stops with the mirror.
import { epochMillis, nowIso } from "../time.ts";
import { scopedThreadIdentityKey } from "@echo/contracts";
import { AuthOrchestrationReadScope } from "@t3tools/contracts";
import type {
  EnvironmentId,
  FleetEnvironment,
  FleetEvent,
  FleetEventId,
  RunId,
  ThreadId,
} from "@echo/contracts";
import { newId, sha256Hex, type OrchestrationStore } from "../persistence/OrchestrationStore.ts";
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

interface EnvMirrorState {
  readonly endpointUrl: string;
  readonly sessionSecretRef: string;
  cursor: number;
  threads: Map<ThreadId, GatewayThreadShell>;
  archived?: Set<ThreadId>;
  waits?: Map<ThreadId, number>;
  pending?: Promise<ReadonlyArray<FleetEvent>>;
  inspected?: { at: number; sequence: number; offset: number };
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

/**
 * State-based fleet mirror (Spec 5.1, M1).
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
    if (!state || !sameSession(this.store.getEnvironment(environmentId), state)) return null;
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

  listThreadShells(environmentId?: EnvironmentId): ReadonlyArray<GatewayThreadShell> {
    const all: Array<GatewayThreadShell> = [];
    for (const [id, state] of this.states) {
      if (environmentId !== undefined && id !== environmentId) continue;
      if (!sameSession(this.store.getEnvironment(id), state)) continue;
      for (const shell of state.threads.values()) all.push(this.visibleShell(shell));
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
    const envs = this.store.listEnvironments().filter(readable);
    await Promise.all(envs.map((env) => this.pollEnvironment(env.environmentId)));
  }

  async pollEnvironment(environmentId: EnvironmentId): Promise<ReadonlyArray<FleetEvent>> {
    const env = this.store.getEnvironment(environmentId);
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
      const current = this.store.getEnvironment(environmentId);
      if (sameSession(current, state)) return current;
      this.forgetEnvironment(environmentId);
      return null;
    };
    try {
      const current = currentEnvironment();
      if (!current) return [];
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
      if (env.status !== "connected" || staleLastSeen) {
        this.store.saveEnvironment("system:fleet_mirror", {
          ...env,
          status: "connected",
          lastSeenAt: now,
        });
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
        this.store.saveEnvironment("system:fleet_mirror", {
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

    const newArchived = archived.filter(
      (t) => t.environmentId === environmentId && !state.archived?.has(t.threadId),
    );
    const newcomers = [...incoming.filter((t) => !state.threads.has(t.threadId)), ...newArchived];
    const ids = new Set<ThreadId>();
    const ambiguous = new Set<ThreadId>();
    for (const item of [...incoming, ...archived]) {
      if (item.environmentId !== environmentId) continue;
      if (ids.has(item.threadId)) ambiguous.add(item.threadId);
      ids.add(item.threadId);
    }
    this.store.discoverThreads(
      environmentId,
      newcomers.filter((t) => !ambiguous.has(t.threadId)),
    );
    if (newArchived.length) {
      state.archived ??= new Set();
      for (const thread of newArchived) {
        if (ambiguous.has(thread.threadId)) continue;
        state.archived.add(thread.threadId);
        state.threads.delete(thread.threadId);
        this.store.workerCapture.archive(environmentId, thread.threadId, true);
      }
    }
    for (const observed of incoming) {
      if (observed.environmentId !== environmentId || ambiguous.has(observed.threadId)) continue;
      state.archived?.delete(observed.threadId);
      if (!state.threads.has(observed.threadId)) {
        this.store.workerCapture.archive(environmentId, observed.threadId, false);
        for (const outstanding of this.store.listUnprocessedFleetEvents(
          environmentId,
          observed.threadId,
        )) {
          this.notify(outstanding, observed);
        }
      }
    }
    const restored = new Map<ThreadId, GatewayPendingRequest[]>();
    if (newcomers.length) {
      // The first complete snapshot must close requests a user answered while
      // the Master was offline. A missing thread is never a resolution.
      for (const status of ["open", "snoozed"] as const) {
        for (const action of this.store.listActions({ status })) {
          if (
            action.environmentId !== environmentId ||
            !action.threadId ||
            !action.sourceRef ||
            (action.source !== "t3_request" && action.source !== "t3_workflow")
          )
            continue;
          const prior = restored.get(action.threadId) ?? [];
          const first = action.steps[0];
          const restricted =
            (first?.kind === "native" || first?.kind === "secret") &&
            first.heading !== "Loading worker request";
          prior.push({
            requestId: action.sourceRef,
            source: action.source,
            kind: action.kind === "approval" ? "approval" : "input",
            title: action.ask,
            detail: "",
            incomplete: !restricted,
            ...(restricted ? { userOnly: true, nativeOnly: first.kind === "native" } : {}),
          });
          restored.set(action.threadId, prior);
        }
      }
    }
    const workers = this.gateway.readWorkerRuns
      ? this.store.listWorkerThreadIds(environmentId)
      : new Set<ThreadId>();
    const capture: Array<{ shell: GatewayThreadShell; revision: number }> = [];
    for (const observed of incoming) {
      if (observed.environmentId !== environmentId || ambiguous.has(observed.threadId)) continue;
      const prev = state.threads.get(observed.threadId);
      const previous = prev?.pendingRequests ?? restored.get(observed.threadId) ?? [];
      const requestKey = (r: GatewayPendingRequest) => JSON.stringify([r.source, r.requestId]);
      const prior = new Map(previous.map((req) => [requestKey(req), req]));
      const current = new Map(observed.pendingRequests.map((req) => [requestKey(req), req]));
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
        if (
          (!current.has(key) &&
            observed.pendingRequestsComplete === false &&
            !(request.requestId.startsWith("waiting:") && current.size)) ||
          (current.get(key)?.incomplete && !request.incomplete) ||
          // A later partial or stale projection must never make a private
          // request answerable. A new request ID starts a fresh form.
          (request.userOnly &&
            !request.incomplete &&
            current.has(key) &&
            !current.get(key)?.userOnly)
        )
          current.set(key, request);
      }
      const next = { ...observed, pendingRequests: [...current.values()] };
      state.threads.set(next.threadId, next);

      // 1. Pending request additions -> needs_input or workflow_needs_input
      for (const req of next.pendingRequests) {
        const old = prior.get(requestKey(req));
        if (!old || (old.incomplete && !req.incomplete) || (!old.userOnly && req.userOnly)) {
          const eventType = req.source === "t3_workflow" ? "workflow_needs_input" : "needs_input";
          const prefix = req.incomplete ? "provisional:" : req.userOnly ? "private:" : "";
          const ev = this.emitIfNew({
            environmentId,
            threadId: next.threadId,
            runId: req.runId ?? next.latestRunId,
            type: eventType,
            dedupeKey: `${prefix}${eventType}:${scopedThreadIdentityKey(environmentId, next.threadId)}:${req.requestId}`,
            payload: { ...serializePendingRequest(req, next), userOnly: req.userOnly === true },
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

      // Changes to managed ownership must trigger a read even when the shell
      // itself did not change (a worker can finish before launch returns).
      if (workers.has(next.threadId) && next.latestRunId && !next.parentThreadId) {
        const owner = this.store.getThreadAssignment(environmentId, next.threadId);
        if (owner) capture.push({ shell: next, revision: owner.revision });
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
    if (!read) return emitted;
    const queue = capture.values();
    const drain = async () => {
      for (const { shell, revision } of queue) {
        const { threadId, latestRunId } = shell;
        if (this.states.get(environmentId) !== state || !latestRunId) return;
        if (this.store.getThreadAssignment(environmentId, threadId)?.revision !== revision)
          continue;
        const jobs = this.store.workerCapture.reads(shell, ready(shell));
        for (const job of jobs) {
          const current = () => {
            if (this.states.get(environmentId) !== state) return false;
            const active = this.store.getEnvironment(environmentId);
            return (
              sameSession(active, state) &&
              active.status === "connected" &&
              this.store.workerCapture.authorized(job.owner, shell.projectId)
            );
          };
          if (!current()) break;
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
    await Promise.all(Array.from({ length: Math.min(4, capture.length) }, drain));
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
        resultDigest,
        progressed:
          resultDigest !== null &&
          resultDigest !== this.store.lastWorkerResultDigest(environmentId, threadId),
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

  private notify(event: FleetEvent, thread: GatewayThreadShell): void {
    if (!this.store.isCurrentFleetEvent(event)) return;
    try {
      for (const listener of this.listeners) listener(event, thread);
    } catch (error) {
      const state = this.states.get(thread.environmentId);
      if (state) {
        state.threads.delete(thread.threadId);
        state.waits?.delete(thread.threadId);
      }
      throw error;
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
    options: req.userOnly ? [] : (req.options ?? []),
    ...(req.nativeOnly ? { nativeOnly: true } : {}),
    ...(!req.userOnly && req.steps ? { steps: req.steps } : {}),
    projectId: thread.projectId,
    threadTitle: redactCredentials(thread.title),
    branch: thread.branch && redactCredentials(thread.branch),
  };
}
