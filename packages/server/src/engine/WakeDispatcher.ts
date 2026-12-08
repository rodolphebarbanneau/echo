import {
  DEFAULT_ORCHESTRATOR_PROFILE,
  type EchoProjectId,
  type FleetEvent,
  type WakeId,
  type WakeRecord,
} from "@echo/contracts";
import type { FleetMirror } from "../fleet/FleetMirror.ts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import { newId, nowIso, type EchoStore } from "../persistence/EchoStore.ts";
import type { Budgets } from "./Budgets.ts";
import type { OrchestratorThreads } from "./OrchestratorThreads.ts";
import { buildWakePacket } from "./WakePacket.ts";

interface PendingBucket {
  reason: string;
  events: Array<FleetEvent>;
  firstEnqueuedAtMs: number;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface WakeDispatcherOptions {
  readonly coalesceMs?: number;
  readonly maxCoalesceMs?: number;
}

/**
 * Coalesced, single-in-flight wake dispatcher for project & Home orchestrators (Spec 5.3, 9.2).
 * - Coalesces events for 5s (max 30s).
 * - Guarantees at most one in-flight wake per project; never steers a running orchestrator turn.
 * - Enforces per-project hourly & daily wake budgets before waking.
 */
export class WakeDispatcher {
  private readonly store: EchoStore;
  private readonly mirror: FleetMirror;
  private readonly gateway: T3Gateway;
  private readonly budgets: Budgets;
  private readonly threads: OrchestratorThreads;
  private readonly coalesceMs: number;
  private readonly maxCoalesceMs: number;
  private readonly buckets = new Map<string, PendingBucket>();
  private readonly inFlight = new Map<string, WakeRecord>();

  constructor(
    store: EchoStore,
    mirror: FleetMirror,
    gateway: T3Gateway,
    budgets: Budgets,
    threads: OrchestratorThreads,
    options?: WakeDispatcherOptions,
  ) {
    this.store = store;
    this.mirror = mirror;
    this.gateway = gateway;
    this.budgets = budgets;
    this.threads = threads;
    this.coalesceMs = options?.coalesceMs ?? 5_000;
    this.maxCoalesceMs = options?.maxCoalesceMs ?? 30_000;
  }

  getActiveWake(echoProjectId: EchoProjectId | null): WakeRecord | null {
    return this.inFlight.get(echoProjectId ?? "home") ?? null;
  }

  enqueueWake(input: {
    readonly echoProjectId: EchoProjectId | null;
    readonly reason: string;
    readonly eventIds?: ReadonlyArray<string>;
    readonly events?: ReadonlyArray<FleetEvent>;
    readonly immediate?: boolean;
  }): void {
    const key = input.echoProjectId ?? "home";
    const now = Date.now();
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = {
        reason: input.reason,
        events: [],
        firstEnqueuedAtMs: now,
        timer: null,
      };
      this.buckets.set(key, bucket);
    } else {
      bucket.reason = `${bucket.reason}; ${input.reason}`.slice(0, 300);
    }

    if (input.events) {
      bucket.events.push(...input.events);
    }

    // If a wake is already in flight, queue until it settles (never steer a running orchestrator).
    if (this.inFlight.has(key)) {
      return;
    }

    if (input.immediate) {
      if (bucket.timer) {
        clearTimeout(bucket.timer);
        bucket.timer = null;
      }
      void this.flushScope(input.echoProjectId);
      return;
    }

    const elapsed = now - bucket.firstEnqueuedAtMs;
    const delay = Math.max(0, Math.min(this.coalesceMs, this.maxCoalesceMs - elapsed));
    if (bucket.timer) clearTimeout(bucket.timer);
    bucket.timer = setTimeout(() => {
      void this.flushScope(input.echoProjectId);
    }, delay);
    bucket.timer.unref?.();
  }

  markWakeSettled(echoProjectId: EchoProjectId | null, status: "settled" | "failed" = "settled"): void {
    const key = echoProjectId ?? "home";
    const active = this.inFlight.get(key);
    if (active) {
      this.inFlight.delete(key);
      this.store.saveWake("system:wake_dispatcher", {
        ...active,
        status,
        settledAt: nowIso(),
      });
    }
    if (this.buckets.has(key)) {
      void this.flushScope(echoProjectId);
    }
  }

  recordToolCall(echoProjectId: EchoProjectId | null): { readonly ok: boolean; readonly reason?: string } {
    const key = echoProjectId ?? "home";
    const active = this.inFlight.get(key);
    if (!active) return { ok: true };
    if (echoProjectId !== null) {
      const policy = this.store.getPolicy(echoProjectId);
      if (policy) {
        const budget = this.budgets.checkToolCallBudget(active.toolCalls, policy);
        if (!budget.ok) return budget;
      }
    }
    const updated: WakeRecord = { ...active, toolCalls: active.toolCalls + 1 };
    this.inFlight.set(key, updated);
    this.store.saveWake("system:wake_dispatcher", updated);
    return { ok: true };
  }

  async flushScope(echoProjectId: EchoProjectId | null): Promise<WakeRecord | null> {
    const key = echoProjectId ?? "home";
    if (this.inFlight.has(key)) return null;

    const bucket = this.buckets.get(key);
    if (!bucket) return null;
    if (bucket.timer) clearTimeout(bucket.timer);
    this.buckets.delete(key);

    const policy = echoProjectId ? this.store.getPolicy(echoProjectId) : null;
    if (echoProjectId && policy) {
      const budget = this.budgets.checkWakeBudget(echoProjectId, policy);
      if (!budget.ok) {
        const skipped = this.store.saveWake("system:wake_dispatcher", {
          id: newId("wake") as WakeId,
          echoProjectId,
          reason: `${bucket.reason} [SKIPPED: ${budget.reason ?? "budget"}]`,
          eventIds: bucket.events.map((e) => e.id),
          status: "skipped",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 0,
          createdAt: nowIso(),
          settledAt: nowIso(),
        });
        return skipped;
      }
    }

    const binding = await this.threads.ensureOrchestratorWorkspace(echoProjectId);
    const activeThreadId = this.threads.getActiveThreadIdOrRotate(echoProjectId);
    const prompt = buildWakePacket({
      store: this.store,
      mirror: this.mirror,
      echoProjectId,
      reason: bucket.reason,
      events: bucket.events,
    });

    const profile = policy?.orchestratorProfile ?? DEFAULT_ORCHESTRATOR_PROFILE;
    const queued: WakeRecord = this.store.saveWake("system:wake_dispatcher", {
      id: newId("wake") as WakeId,
      echoProjectId,
      reason: bucket.reason,
      eventIds: bucket.events.map((e) => e.id),
      status: "queued",
      orchestratorThreadId: activeThreadId,
      runId: null,
      toolCalls: 0,
      createdAt: nowIso(),
      settledAt: null,
    });
    this.inFlight.set(key, queued);

    try {
      const sent = await this.gateway.sendMasterOrchestratorWake({
        orchestratorThreadId: activeThreadId,
        workspacePath: binding.workspacePath,
        provider: profile.provider,
        model: profile.model,
        prompt,
      });
      this.threads.recordWakeDelivered(echoProjectId, sent.threadId);
      const delivered: WakeRecord = this.store.saveWake("system:wake_dispatcher", {
        ...queued,
        status: "delivered",
        orchestratorThreadId: sent.threadId,
        runId: sent.runId,
      });
      this.inFlight.set(key, delivered);
      for (const ev of bucket.events) {
        this.store.markFleetEventProcessed(ev.id);
      }
      return delivered;
    } catch (error) {
      this.inFlight.delete(key);
      const failed = this.store.saveWake("system:wake_dispatcher", {
        ...queued,
        status: "failed",
        reason: `${queued.reason} [ERROR: ${error instanceof Error ? error.message : String(error)}]`,
        settledAt: nowIso(),
      });
      return failed;
    }
  }

  stop(): void {
    for (const bucket of this.buckets.values()) {
      if (bucket.timer) clearTimeout(bucket.timer);
    }
    this.buckets.clear();
  }
}
