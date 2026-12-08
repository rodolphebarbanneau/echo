import type {
  EnvironmentId,
  FleetEvent,
  FleetEventId,
  RunId,
  ThreadId,
} from "@echo/contracts";
import { newId, nowIso, type EchoStore } from "../persistence/EchoStore.ts";
import type { GatewayPendingRequest, GatewayThreadShell, T3Gateway } from "./T3Gateway.ts";

export interface FleetMirrorListener {
  (event: FleetEvent, thread: GatewayThreadShell): void;
}

interface EnvMirrorState {
  cursor: number;
  threads: Map<ThreadId, GatewayThreadShell>;
}

/**
 * State-based fleet mirror (Spec 5.1, M1).
 * Tracks per-environment thread shells, computes deltas from state transitions,
 * deduplicates FLEET_EVENT rows, and marks stale environments cleanly on disconnect.
 */
export class FleetMirror {
  private readonly store: EchoStore;
  private readonly gateway: T3Gateway;
  private readonly states = new Map<EnvironmentId, EnvMirrorState>();
  private readonly listeners = new Set<FleetMirrorListener>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private polling = false;

  constructor(store: EchoStore, gateway: T3Gateway) {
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
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async pollAll(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      const envs = this.store.listEnvironments().filter((e) => e.status !== "removed");
      await Promise.all(envs.map((env) => this.pollEnvironment(env.environmentId)));
    } finally {
      this.polling = false;
    }
  }

  async pollEnvironment(environmentId: EnvironmentId): Promise<ReadonlyArray<FleetEvent>> {
    const env = this.store.getEnvironment(environmentId);
    if (!env || env.status === "removed") return [];

    let state = this.states.get(environmentId);
    if (!state) {
      state = { cursor: 0, threads: new Map() };
      this.states.set(environmentId, state);
    }

    try {
      const delta = await this.gateway.pollShellDelta(environmentId, state.cursor);
      state.cursor = delta.cursor;
      const now = nowIso();
      const lastSeenMs = env.lastSeenAt ? Date.parse(env.lastSeenAt) : Number.NaN;
      const staleLastSeen = Number.isNaN(lastSeenMs) || Date.now() - lastSeenMs >= 25_000;
      if (env.status !== "connected" || staleLastSeen) {
        this.store.saveEnvironment("system:fleet_mirror", {
          ...env,
          status: "connected",
          lastSeenAt: now,
        });
      }
      return this.reconcileThreads(environmentId, state, delta.threads);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const nextStatus = message.includes("401") || message.includes("403") ? "auth_failed" : "retrying";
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
  ): ReadonlyArray<FleetEvent> {
    const emitted: Array<FleetEvent> = [];
    const now = nowIso();

    for (const next of incoming) {
      const prev = state.threads.get(next.threadId);
      state.threads.set(next.threadId, next);

      // 1. Pending request additions -> needs_input or workflow_needs_input
      const prevReqIds = new Set((prev?.pendingRequests ?? []).map((r) => r.requestId));
      const nextReqIds = new Set(next.pendingRequests.map((r) => r.requestId));

      for (const req of next.pendingRequests) {
        if (!prevReqIds.has(req.requestId)) {
          const eventType = req.source === "t3_workflow" ? "workflow_needs_input" : "needs_input";
          const ev = this.emitIfNew({
            environmentId,
            threadId: next.threadId,
            runId: next.latestRunId,
            type: eventType,
            dedupeKey: `${eventType}:${environmentId}:${next.threadId}:${req.requestId}`,
            payload: serializePendingRequest(req, next),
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
          if (!nextReqIds.has(oldReq.requestId)) {
            const ev = this.emitIfNew({
              environmentId,
              threadId: next.threadId,
              runId: next.latestRunId,
              type: "input_resolved",
              dedupeKey: `input_resolved:${environmentId}:${next.threadId}:${oldReq.requestId}`,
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
        (prev.status === "completed" || prev.status === "failed" || prev.status === "cancelled");

      if (isSettledStatus && next.latestRunId !== null && !wasSameSettledRun) {
        const ev = this.emitIfNew({
          environmentId,
          threadId: next.threadId,
          runId: next.latestRunId,
          type: "run_settled",
          dedupeKey: `run_settled:${environmentId}:${next.threadId}:${next.latestRunId}:${next.status}`,
          payload: {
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
    title: req.title,
    detail: req.detail,
    command: req.command ?? null,
    options: req.options ?? [],
    projectId: thread.projectId,
    threadTitle: thread.title,
    branch: thread.branch,
  };
}
