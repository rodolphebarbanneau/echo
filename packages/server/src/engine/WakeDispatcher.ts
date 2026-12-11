import {
  DEFAULT_ORCHESTRATOR_PROFILE,
  type EchoProjectId,
  type FleetEvent,
  type ThreadId,
  type WakeId,
  type WakeRecord,
} from "@echo/contracts";
import type { FleetMirror } from "../fleet/FleetMirror.ts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import { newId, nowIso, type EchoStore } from "../persistence/EchoStore.ts";
import type { Budgets } from "./Budgets.ts";
import type { OrchestratorThreads } from "./OrchestratorThreads.ts";
import {
  buildWakeNotification,
  buildWakePacket,
  computeWakeContextFingerprint,
} from "./WakePacket.ts";

interface PendingBucket {
  reason: string;
  events: Array<FleetEvent>;
  firstEnqueuedAtMs: number;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface WakeDispatcherOptions {
  readonly coalesceMs?: number;
  readonly maxCoalesceMs?: number;
  readonly inFlightTtlMs?: number;
}

const DEFAULT_IN_FLIGHT_TTL_MS = 15 * 60 * 1000;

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
  private readonly inFlightTtlMs: number;
  private readonly buckets = new Map<string, PendingBucket>();
  private readonly inFlight = new Map<string, { readonly wake: WakeRecord; readonly startedAtMs: number }>();
  private readonly lastDeliveredContext = new Map<
    string,
    { readonly threadId: ThreadId; readonly fingerprint: string }
  >();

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
    this.inFlightTtlMs = options?.inFlightTtlMs ?? DEFAULT_IN_FLIGHT_TTL_MS;
  }

  private clearStaleInFlight(key: string, nowMs = Date.now()): void {
    const entry = this.inFlight.get(key);
    if (!entry) return;
    if (nowMs - entry.startedAtMs >= this.inFlightTtlMs) {
      this.inFlight.delete(key);
      this.store.saveWake("system:wake_dispatcher", {
        ...entry.wake,
        status: "failed",
        reason: `${entry.wake.reason} [STALE_TTL_EXPIRED]`,
        settledAt: nowIso(),
      });
    }
  }

  getActiveWake(echoProjectId: EchoProjectId | null): WakeRecord | null {
    const key = echoProjectId ?? "home";
    this.clearStaleInFlight(key);
    return this.inFlight.get(key)?.wake ?? null;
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

    // Clear stale in-flight wake past TTL before checking lock
    this.clearStaleInFlight(key, now);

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
    const entry = this.inFlight.get(key);
    if (entry) {
      this.inFlight.delete(key);
      this.store.saveWake("system:wake_dispatcher", {
        ...entry.wake,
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
    this.clearStaleInFlight(key);
    const entry = this.inFlight.get(key);
    if (!entry) return { ok: true };
    const active = entry.wake;
    if (echoProjectId !== null) {
      const policy = this.store.getPolicy(echoProjectId);
      if (policy) {
        const budget = this.budgets.checkToolCallBudget(active.toolCalls, policy);
        if (!budget.ok) return budget;
      }
    }
    const updated: WakeRecord = { ...active, toolCalls: active.toolCalls + 1 };
    this.inFlight.set(key, { wake: updated, startedAtMs: entry.startedAtMs });
    this.store.saveWake("system:wake_dispatcher", updated);
    return { ok: true };
  }

  async flushScope(echoProjectId: EchoProjectId | null): Promise<WakeRecord | null> {
    const key = echoProjectId ?? "home";
    this.clearStaleInFlight(key);
    if (this.inFlight.has(key)) return null;

    const bucket = this.buckets.get(key);
    if (!bucket) return null;
    if (bucket.timer) clearTimeout(bucket.timer);
    this.buckets.delete(key);

    const policy = echoProjectId ? this.store.getPolicy(echoProjectId) : null;
    if (echoProjectId && policy) {
      const budget = this.budgets.checkWakeBudget(echoProjectId, policy);
      if (!budget.ok) {
        if (budget.limitKind === "daily") {
          const dayStamp = nowIso().slice(0, 10);
          const dedupeKey = `budget_daily:${echoProjectId}:${dayStamp}`;
          const existingBudgetAction = this.store.findActionByDedupeKey(dedupeKey);
          const shouldAlert =
            !existingBudgetAction ||
            (existingBudgetAction.status !== "dismissed" &&
              existingBudgetAction.status !== "resolved" &&
              existingBudgetAction.status !== "snoozed");
          if (shouldAlert) {
            const project = this.store.getProject(echoProjectId);
            this.store.upsertAction("system:wake_dispatcher", {
              echoProjectId,
              checkId: null,
              environmentId: null,
              threadId: null,
              source: "engine",
              sourceRef: dedupeKey,
              dedupeKey,
              kind: "failed",
              rank: 15,
              ask: `Daily orchestrator budget reached for ${project?.name ?? echoProjectId}`,
              summary: `${budget.reason ?? "Daily wake limit reached."} Automated orchestrator wakes are paused for today. Increase the daily budget in Project Policy or dismiss once reviewed.`,
              options: [{ id: "acknowledge", label: "Acknowledge", recommended: true }],
              steps: [],
              recommendation: null,
              evidence: [],
              effect: null,
              status: "open",
              snoozedUntil: null,
              resolvedBy: null,
              resolution: null,
              undo: null,
              resolvedAt: null,
            });
          }
        }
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

    const activeThreadId = this.threads.getActiveThreadIdOrRotate(echoProjectId);
    const profile =
      echoProjectId === null
        ? this.store.getHomeOrchestratorProfile()
        : (policy?.orchestratorProfile ?? DEFAULT_ORCHESTRATOR_PROFILE);

    const startedAtMs = Date.now();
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
    // Set in-flight lock BEFORE any async await to prevent concurrent flushScope races!
    this.inFlight.set(key, { wake: queued, startedAtMs });

    try {
      const binding = await this.threads.ensureOrchestratorWorkspace(echoProjectId);
      const fingerprint = computeWakeContextFingerprint({ store: this.store, echoProjectId });
      const prevContext = this.lastDeliveredContext.get(key);
      const compact =
        activeThreadId !== null &&
        prevContext !== undefined &&
        prevContext.threadId === activeThreadId &&
        prevContext.fingerprint === fingerprint;
      const prompt = buildWakePacket({
        store: this.store,
        mirror: this.mirror,
        echoProjectId,
        reason: bucket.reason,
        events: bucket.events,
        compact,
      });
      const project = echoProjectId ? this.store.getProject(echoProjectId) : null;
      const notification = buildWakeNotification({
        echoProjectId,
        projectName: project?.name ?? null,
        reason: bucket.reason,
        events: bucket.events,
        mirror: this.mirror,
      });
      const sent = await this.gateway.sendMasterOrchestratorWake({
        orchestratorThreadId: activeThreadId,
        workspacePath: binding.workspacePath,
        title:
          echoProjectId === null
            ? "Echo Home Orchestrator"
            : `Echo Orchestrator - ${project?.name ?? echoProjectId}`,
        provider: profile.provider,
        model: profile.model,
        ...(profile.effort === undefined ? {} : { effort: profile.effort }),
        prompt,
        notification,
      });
      this.threads.recordWakeDelivered(echoProjectId, sent.threadId);
      this.lastDeliveredContext.set(key, { threadId: sent.threadId, fingerprint });
      const delivered: WakeRecord = this.store.saveWake("system:wake_dispatcher", {
        ...queued,
        status: "delivered",
        orchestratorThreadId: sent.threadId,
        runId: sent.runId ?? null,
      });
      this.inFlight.set(key, { wake: delivered, startedAtMs });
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
