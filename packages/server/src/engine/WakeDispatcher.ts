// oxlint-disable effecttsgo/global-timers -- Wake buckets cancel their native coalescing timers on removal and shutdown.
import { epochMillis, nowIso } from "../time.ts";
import {
  DEFAULT_ORCHESTRATOR_PROFILE,
  orchestratorTitle,
  type SpaceId,
  type FleetEvent,
  type ThreadId,
  type RunId,
  type WakeId,
  type WakeRecord,
} from "@echo/contracts";
import type { FleetMirror } from "../fleet/FleetMirror.ts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import { newId, type OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import type { Budgets } from "./Budgets.ts";
import type { OrchestratorThreads } from "./OrchestratorThreads.ts";
import {
  buildWakeNotification,
  buildWakePacket,
  computeWakeContextFingerprint,
} from "./WakePacket.ts";

interface PendingBucket {
  requests: Array<{ reason: string; events: readonly FleetEvent[]; receipt: string | null }>;
  firstEnqueuedAtMs: number;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface WakeDispatcherOptions {
  readonly coalesceMs?: number;
  readonly maxCoalesceMs?: number;
  readonly inFlightTtlMs?: number;
  /** Share first conversation creation with interactive opens in the same scope. */
  readonly ensureInitialThread?: (spaceId: SpaceId | null) => Promise<ThreadId>;
}

const DEFAULT_IN_FLIGHT_TTL_MS = 15 * 60 * 1000;

/**
 * Coalesced, single-in-flight wake dispatcher for space & Root orchestrators (Spec 5.3, 9.2).
 * - Coalesces events for 5s (max 30s).
 * - Guarantees at most one in-flight wake per space; never steers a running orchestrator turn.
 * - Enforces per-space hourly & daily wake budgets before waking.
 */
export class WakeDispatcher {
  private readonly store: OrchestrationStore;
  private readonly mirror: FleetMirror;
  private readonly gateway: T3Gateway;
  private readonly budgets: Budgets;
  private readonly threads: OrchestratorThreads;
  private readonly coalesceMs: number;
  private readonly maxCoalesceMs: number;
  private readonly inFlightTtlMs: number;
  private readonly ensureInitialThread: WakeDispatcherOptions["ensureInitialThread"];
  private readonly buckets = new Map<SpaceId | null, PendingBucket>();
  private readonly inFlight = new Map<
    SpaceId | null,
    { readonly wake: WakeRecord; readonly startedAtMs: number }
  >();
  private readonly lastDeliveredContext = new Map<
    SpaceId | null,
    { readonly threadId: ThreadId; readonly fingerprint: string }
  >();

  constructor(
    store: OrchestrationStore,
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
    this.ensureInitialThread = options?.ensureInitialThread;
  }

  private clearStaleInFlight(key: SpaceId | null, nowMs = epochMillis()): void {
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

  getActiveWake(spaceId: SpaceId | null): WakeRecord | null {
    this.clearStaleInFlight(spaceId);
    return this.inFlight.get(spaceId)?.wake ?? null;
  }

  /** A delivered wake can lose its completion without another event ever arriving. */
  expireDeliveredWakes(nowMs = epochMillis()): void {
    for (const [key, entry] of this.inFlight) {
      if (entry.wake.status === "delivered") this.clearStaleInFlight(key, nowMs);
    }
  }

  restorePending(): void {
    // Restore the native run binding before the first shell poll. Replaying a
    // delivered prompt would start a second turn on the same thread.
    for (const wake of this.store.unfinishedWakes()) {
      const key = wake.spaceId;
      const space = wake.spaceId ? this.store.getSpace(wake.spaceId) : null;
      const owner = wake.spaceId ? space?.orchestratorThreadId : this.threads.getRootThreadId();
      const startedAtMs = Date.parse(wake.createdAt);
      if (
        wake.status === "delivered" &&
        owner &&
        owner === wake.orchestratorThreadId &&
        (!wake.spaceId || space?.status === "active") &&
        !this.inFlight.has(key) &&
        epochMillis() - startedAtMs < this.inFlightTtlMs
      ) {
        this.inFlight.set(key, { wake, startedAtMs });
      } else if (this.inFlight.get(key)?.wake.id !== wake.id) {
        this.store.saveWake("system:wake_dispatcher", {
          ...wake,
          status: "failed",
          settledAt: nowIso(),
        });
      }
    }
    for (const request of this.store.pendingWakes()) {
      if (this.store.getSpace(request.spaceId)?.status !== "active") {
        this.store.discardPendingWakes(request.spaceId);
        continue;
      }
      if (!this.buckets.get(request.spaceId)?.requests.some((r) => r.receipt === request.receipt)) {
        this.enqueueWake(request);
      }
    }
  }

  private schedule(spaceId: SpaceId | null, bucket: PendingBucket, afterMs: number): void {
    if (bucket.timer) clearTimeout(bucket.timer);
    bucket.timer = setTimeout(
      () => {
        bucket.timer = null;
        void this.flushScope(spaceId);
      },
      Math.max(1, afterMs),
    );
    bucket.timer.unref?.();
  }

  enqueueWake(input: {
    readonly spaceId: SpaceId | null;
    readonly reason: string;
    readonly eventIds?: ReadonlyArray<string>;
    readonly events?: ReadonlyArray<FleetEvent>;
    readonly immediate?: boolean;
    readonly receipt?: string;
  }): void {
    if (input.spaceId && this.store.getSpace(input.spaceId)?.status !== "active") return;
    const key = input.spaceId;
    const now = epochMillis();
    const bucket: PendingBucket = this.buckets.get(key) ?? {
      requests: [],
      firstEnqueuedAtMs: now,
      timer: null,
    };
    this.buckets.set(key, bucket);
    const events = input.events ?? [];
    for (let i = 0; i < Math.max(1, events.length); i += 10) {
      const batch = events.slice(i, i + 10);
      const receipt =
        input.receipt ??
        (input.spaceId ? this.store.queueWake(input.spaceId, input.reason, batch) : null);
      bucket.requests.push({ reason: input.reason, events: batch, receipt });
    }
    this.clearStaleInFlight(key, now);
    const active = this.inFlight.get(key);
    if (active) {
      // A missed native completion must never require another user prompt to unblock this queue.
      this.schedule(input.spaceId, bucket, active.startedAtMs + this.inFlightTtlMs - now + 100);
      return;
    }

    if (input.immediate) {
      if (bucket.timer) {
        clearTimeout(bucket.timer);
        bucket.timer = null;
      }
      void this.flushScope(input.spaceId);
      return;
    }

    const elapsed = now - bucket.firstEnqueuedAtMs;
    const delay = Math.max(0, Math.min(this.coalesceMs, this.maxCoalesceMs - elapsed));
    this.schedule(input.spaceId, bucket, delay);
  }

  markWakeSettled(
    spaceId: SpaceId | null,
    status: "settled" | "failed" = "settled",
    runId?: RunId | null,
  ): WakeRecord | null {
    const entry = this.inFlight.get(spaceId);
    if (entry) {
      if (
        runId &&
        (entry.wake.status === "queued" || (entry.wake.runId && entry.wake.runId !== runId))
      )
        return null;
      this.inFlight.delete(spaceId);
      this.store.saveWake("system:wake_dispatcher", {
        ...entry.wake,
        status,
        settledAt: nowIso(),
      });
    }
    if (this.buckets.has(spaceId)) {
      void this.flushScope(spaceId);
      return null;
    }
    return entry?.wake ?? null;
  }

  recordToolCall(spaceId: SpaceId | null): { readonly ok: boolean; readonly reason?: string } {
    this.clearStaleInFlight(spaceId);
    const entry = this.inFlight.get(spaceId);
    if (!entry) return { ok: true };
    const active = entry.wake;
    if (spaceId !== null) {
      const policy = this.store.getPolicy(spaceId);
      if (policy) {
        const budget = this.budgets.checkToolCallBudget(active.toolCalls, policy);
        if (!budget.ok) return budget;
      }
    }
    const updated: WakeRecord = { ...active, toolCalls: active.toolCalls + 1 };
    this.inFlight.set(spaceId, { wake: updated, startedAtMs: entry.startedAtMs });
    this.store.saveWake("system:wake_dispatcher", updated);
    return { ok: true };
  }

  async flushScope(spaceId: SpaceId | null): Promise<WakeRecord | null> {
    if (spaceId && this.store.getSpace(spaceId)?.status !== "active") {
      this.forgetSpace(spaceId);
      return null;
    }
    this.clearStaleInFlight(spaceId);
    const pending = this.buckets.get(spaceId);
    if (!pending || this.inFlight.has(spaceId)) return null;
    if (pending.timer) clearTimeout(pending.timer);
    pending.timer = null;
    const batch = [];
    let size = 0;
    for (const request of pending.requests) {
      size += Math.max(1, request.events.length);
      if (size > 10) break;
      batch.push(request);
    }
    const bucket = {
      reason: batch.map((item) => item.reason.slice(0, 300)).join("; "),
      events: batch.flatMap((item) => item.events),
    };
    const retry = (delay: number) => {
      if (this.buckets.get(spaceId) === pending) this.schedule(spaceId, pending, delay);
    };

    const policy = spaceId ? this.store.getPolicy(spaceId) : null;
    if (spaceId && policy) {
      const budget = this.budgets.checkWakeBudget(spaceId, policy);
      if (!budget.ok) {
        if (budget.limitKind === "daily") {
          const dayStamp = nowIso().slice(0, 10);
          const dedupeKey = `budget_daily:${spaceId}:${dayStamp}`;
          const existingBudgetAction = this.store.findActionByDedupeKey(dedupeKey);
          const shouldAlert =
            !existingBudgetAction ||
            (existingBudgetAction.status !== "dismissed" &&
              existingBudgetAction.status !== "resolved" &&
              existingBudgetAction.status !== "snoozed");
          if (shouldAlert) {
            const space = this.store.getSpace(spaceId);
            this.store.upsertAction("system:wake_dispatcher", {
              spaceId,
              checkId: null,
              environmentId: null,
              threadId: null,
              source: "engine",
              sourceRef: dedupeKey,
              dedupeKey,
              kind: "failed",
              rank: 15,
              ask: space?.name
                ? `Daily orchestrator budget reached for ${space.name}`
                : "Daily orchestrator budget reached",
              summary: `${budget.reason ?? "Daily wake limit reached."} Automated orchestrator wakes are paused for today. Increase the daily budget in Space Policy or dismiss once reviewed.`,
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
          spaceId,
          reason: `${bucket.reason} [SKIPPED: ${budget.reason ?? "budget"}]`,
          eventIds: bucket.events.map((e) => e.id),
          status: "skipped",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 0,
          createdAt: nowIso(),
          settledAt: nowIso(),
        });
        retry(5 * 60_000);
        return skipped;
      }
    }

    const activeThreadId = this.threads.getActiveThreadIdOrRotate(spaceId);
    const profile =
      spaceId === null
        ? this.store.getRootOrchestratorProfile()
        : (policy?.orchestratorProfile ?? DEFAULT_ORCHESTRATOR_PROFILE);

    const startedAtMs = epochMillis();
    const queued: WakeRecord = this.store.saveWake("system:wake_dispatcher", {
      id: newId("wake") as WakeId,
      spaceId,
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
    this.inFlight.set(spaceId, { wake: queued, startedAtMs });

    try {
      // A scheduled rotation intentionally starts fresh. Only an empty scope shares
      // its first thread allocation with the New Thread picker and composer.
      let targetThreadId = activeThreadId;
      if (!targetThreadId && this.ensureInitialThread) {
        const prior =
          spaceId === null
            ? this.threads.getRootThreadId()
            : this.store.getSpace(spaceId)?.orchestratorThreadId;
        if (!prior) targetThreadId = await this.ensureInitialThread(spaceId);
        if (this.inFlight.get(spaceId)?.wake.id !== queued.id) return null;
      }
      const binding = await this.threads.ensureOrchestratorWorkspace(spaceId);
      if (this.inFlight.get(spaceId)?.wake.id !== queued.id) return null;
      // Requests may survive a restart or wait behind another run. Do not fetch
      // fresh worker output for a former owner when a queued wake finally runs.
      const currentEvents = bucket.events.filter(
        (event) =>
          !spaceId ||
          !event.threadId ||
          this.store.resolveThreadSpace(event.environmentId, event.threadId) === spaceId,
      );
      const reason =
        currentEvents.length === bucket.events.length
          ? bucket.reason
          : "A conversation left this Space. Review the remaining work before continuing.";
      const fingerprint = computeWakeContextFingerprint({ store: this.store, spaceId });
      const prevContext = this.lastDeliveredContext.get(spaceId);
      const compact =
        activeThreadId !== null &&
        prevContext !== undefined &&
        prevContext.threadId === activeThreadId &&
        prevContext.fingerprint === fingerprint;
      const prompt = buildWakePacket({
        store: this.store,
        mirror: this.mirror,
        spaceId,
        reason,
        events: currentEvents,
        compact,
      });
      const space = spaceId ? this.store.getSpace(spaceId) : null;
      const notification = buildWakeNotification({
        spaceId,
        spaceName: space?.name ?? null,
        reason,
        events: currentEvents,
        mirror: this.mirror,
      });
      const sent = await this.gateway.sendMasterOrchestratorWake({
        orchestratorThreadId: targetThreadId,
        workspacePath: binding.workspacePath,
        title: orchestratorTitle(space?.name ?? spaceId),
        provider: profile.provider,
        model: profile.model,
        ...(profile.effort === undefined ? {} : { effort: profile.effort }),
        prompt,
        notification,
      });
      // Delivery may complete after a TTL, settlement, space removal or shutdown.
      const current = this.inFlight.get(spaceId)?.wake;
      if (current?.id !== queued.id) return null;
      this.threads.recordWakeDelivered(spaceId, sent.threadId);
      this.lastDeliveredContext.set(spaceId, { threadId: sent.threadId, fingerprint });
      const delivered: WakeRecord = this.store.saveWake("system:wake_dispatcher", {
        ...current,
        status: "delivered",
        orchestratorThreadId: sent.threadId,
        runId: sent.runId ?? null,
      });
      this.inFlight.set(spaceId, { wake: delivered, startedAtMs });
      this.store.completeDelivery(
        batch.flatMap((item) => (item.receipt ? [item.receipt] : [])),
        bucket.events,
      );
      pending.requests.splice(0, batch.length);
      if (pending.requests.length === 0) {
        if (pending.timer) clearTimeout(pending.timer);
        this.buckets.delete(spaceId);
      } else {
        retry(this.inFlightTtlMs + 100);
      }
      return delivered;
    } catch (error) {
      const current = this.inFlight.get(spaceId)?.wake;
      if (current?.id !== queued.id) return null;
      this.inFlight.delete(spaceId);
      const failed = this.store.saveWake("system:wake_dispatcher", {
        ...current,
        status: "failed",
        reason: `${queued.reason} [ERROR: ${error instanceof Error ? error.message : String(error)}]`,
        settledAt: nowIso(),
      });
      retry(30_000);
      return failed;
    }
  }

  forgetSpace(spaceId: SpaceId): void {
    this.store.discardPendingWakes(spaceId);
    const bucket = this.buckets.get(spaceId);
    if (bucket?.timer) clearTimeout(bucket.timer);
    this.buckets.delete(spaceId);
    const wake = this.inFlight.get(spaceId)?.wake;
    this.inFlight.delete(spaceId);
    if (wake && this.store.getWake(wake.id)) {
      this.store.saveWake("system:wake_dispatcher", {
        ...wake,
        status: "failed",
        reason: `${wake.reason} [SPACE_ARCHIVED]`,
        settledAt: nowIso(),
      });
    }
    this.lastDeliveredContext.delete(spaceId);
  }

  stop(): void {
    for (const bucket of this.buckets.values()) {
      if (bucket.timer) clearTimeout(bucket.timer);
    }
    this.buckets.clear();
    this.inFlight.clear();
    this.lastDeliveredContext.clear();
  }
}
