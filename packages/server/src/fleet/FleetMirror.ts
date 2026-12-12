// oxlint-disable effecttsgo/global-timers -- Polling owns an unref'ed interval that stops with the mirror.
import { epochMillis, nowIso } from "../time.ts";
import { scopedThreadIdentityKey } from "@echo/contracts";
import type { EnvironmentId, FleetEvent, FleetEventId, RunId, ThreadId } from "@echo/contracts";
import { newId, sha256Hex, type OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import type {
  GatewayPendingRequest,
  GatewayThreadShell,
  NativeThreadIdentity,
  T3Gateway,
} from "./T3Gateway.ts";

export interface FleetMirrorListener {
  (event: FleetEvent, thread: GatewayThreadShell): void;
}

interface EnvMirrorState {
  cursor: number;
  threads: Map<ThreadId, GatewayThreadShell>;
  archived?: Set<ThreadId>;
  pending?: Promise<ReadonlyArray<FleetEvent>>;
  inspected?: { at: number; sequence: number; offset: number };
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
    return this.states.get(environmentId)?.threads.get(threadId) ?? null;
  }

  listThreadShells(environmentId?: EnvironmentId): ReadonlyArray<GatewayThreadShell> {
    if (environmentId !== undefined) {
      return [...(this.states.get(environmentId)?.threads.values() ?? [])];
    }
    const all: Array<GatewayThreadShell> = [];
    for (const state of this.states.values()) {
      for (const thread of state.threads.values()) {
        all.push(thread);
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
    const envs = this.store.listEnvironments().filter((e) => e.status !== "removed");
    await Promise.all(envs.map((env) => this.pollEnvironment(env.environmentId)));
  }

  async pollEnvironment(environmentId: EnvironmentId): Promise<ReadonlyArray<FleetEvent>> {
    const env = this.store.getEnvironment(environmentId);
    if (!env || env.status === "removed") {
      this.forgetEnvironment(environmentId);
      return [];
    }

    let state = this.states.get(environmentId);
    if (!state) {
      state = { cursor: 0, threads: new Map() };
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
      if (current && current.status !== "removed") return current;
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
      const delta = await this.gateway.pollShellDelta(environmentId, state.cursor, probe);
      const env = currentEnvironment();
      if (!env || delta.environmentId !== environmentId) return [];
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
        const threadIds = delta.deletions.threadIds.filter((id) => !visible.has(id));
        this.store.reconcileNativeDeletions(env, { ...delta.deletions, threadIds });
        for (const id of threadIds) {
          state.threads.delete(id);
          state.archived?.delete(id);
        }
      }
      if (probe) {
        state.inspected = {
          at: epochMillis(),
          sequence: delta.retryReplay ? probe.afterSequence : delta.cursor,
          offset: probe.offset + 1,
        };
      }
      const events = this.reconcileThreads(
        environmentId,
        state,
        delta.threads,
        delta.archivedThreads,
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
  reconcileThreads(
    environmentId: EnvironmentId,
    state: EnvMirrorState,
    incoming: ReadonlyArray<GatewayThreadShell>,
    archived: ReadonlyArray<NativeThreadIdentity> = [],
  ): ReadonlyArray<FleetEvent> {
    const emitted: Array<FleetEvent> = [];
    const now = nowIso();

    const newArchived = archived.filter(
      (t) => t.environmentId === environmentId && !state.archived?.has(t.threadId),
    );
    const newcomers = [...incoming.filter((t) => !state.threads.has(t.threadId)), ...newArchived];
    const ids = new Set<ThreadId>();
    const ambiguous = new Set<ThreadId>();
    for (const item of newcomers) {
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
      for (const thread of newArchived)
        if (!ambiguous.has(thread.threadId)) state.archived.add(thread.threadId);
    }
    for (const next of incoming) {
      if (next.environmentId !== environmentId || ambiguous.has(next.threadId)) continue;
      const prev = state.threads.get(next.threadId);
      state.threads.set(next.threadId, next);

      // 1. Pending request additions -> needs_input or workflow_needs_input
      const requestKey = (r: GatewayPendingRequest) => `${r.source}:${r.requestId}`;
      const prevReqIds = new Set((prev?.pendingRequests ?? []).map(requestKey));
      const nextReqIds = new Set(next.pendingRequests.map(requestKey));

      for (const req of next.pendingRequests) {
        if (!prevReqIds.has(requestKey(req))) {
          const eventType = req.source === "t3_workflow" ? "workflow_needs_input" : "needs_input";
          const ev = this.emitIfNew({
            environmentId,
            threadId: next.threadId,
            runId: next.latestRunId,
            type: eventType,
            dedupeKey: `${eventType}:${scopedThreadIdentityKey(environmentId, next.threadId)}:${req.requestId}`,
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
      if (prev) {
        for (const oldReq of prev.pendingRequests) {
          if (!nextReqIds.has(requestKey(oldReq))) {
            const ev = this.emitIfNew({
              environmentId,
              threadId: next.threadId,
              runId: next.latestRunId,
              type: "input_resolved",
              dedupeKey: `input_resolved:${scopedThreadIdentityKey(environmentId, next.threadId)}:${requestKey(oldReq)}`,
              payload: {
                requestId: oldReq.requestId,
                source: oldReq.source,
                projectId: next.projectId,
                threadTitle: next.title,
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

      // 3. Run settled transition (working/waiting -> completed/failed/cancelled, or new settled runId)
      const isSettledStatus =
        next.status === "completed" || next.status === "failed" || next.status === "cancelled";
      const wasSameSettledRun =
        prev !== undefined &&
        prev.latestRunId === next.latestRunId &&
        prev.status === next.status &&
        !prev.hasPendingWork &&
        prev.pendingRequests.length === 0;

      if (
        isSettledStatus &&
        !next.hasPendingWork &&
        next.pendingRequests.length === 0 &&
        next.latestRunId !== null &&
        !wasSameSettledRun
      ) {
        // Compare terminal results, never a partial streaming snapshot from this very run.
        const resultDigest =
          next.status === "completed" && next.latestReply?.trim()
            ? sha256Hex(next.latestReply.trim())
            : null;
        const ev = this.emitIfNew({
          environmentId,
          threadId: next.threadId,
          runId: next.latestRunId,
          type: "run_settled",
          dedupeKey: `run_settled:${scopedThreadIdentityKey(environmentId, next.threadId)}:${next.latestRunId}:${next.status}`,
          payload: {
            resultDigest,
            progressed:
              resultDigest !== null &&
              resultDigest !== this.store.lastWorkerResultDigest(environmentId, next.threadId),
            status: next.status,
            projectId: next.projectId,
            threadTitle: next.title,
            branch: next.branch,
          },
          observedAt: now,
        });
        if (ev) {
          emitted.push(ev);
          this.notify(ev, next);
        }
      }
    }

    return emitted;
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
    const event: FleetEvent = {
      id: newId("fev") as FleetEventId,
      environmentId: input.environmentId,
      threadId: input.threadId,
      runId: input.runId,
      type: input.type,
      payload: input.payload,
      dedupeKey: input.dedupeKey,
      observedAt: input.observedAt,
      processedAt: null,
    };
    const inserted = this.store.recordFleetEvent(event);
    return inserted ? event : null;
  }

  private notify(event: FleetEvent, thread: GatewayThreadShell): void {
    for (const listener of this.listeners) {
      listener(event, thread);
    }
  }
}

function serializePendingRequest(
  req: GatewayPendingRequest,
  thread: GatewayThreadShell,
): Record<string, unknown> {
  return {
    requestId: req.requestId,
    source: req.source,
    kind: req.kind,
    title: req.userOnly ? "Complete this step in T3" : req.title,
    detail: req.userOnly ? "" : req.detail,
    command: req.userOnly ? null : (req.command ?? null),
    options: req.userOnly ? [] : (req.options ?? []),
    ...(req.nativeOnly ? { nativeOnly: true } : {}),
    ...(!req.userOnly && req.steps ? { steps: req.steps } : {}),
    projectId: thread.projectId,
    threadTitle: thread.title,
    branch: thread.branch,
  };
}
