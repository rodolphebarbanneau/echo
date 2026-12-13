// oxlint-disable effecttsgo/global-timers -- Wake buckets cancel their native coalescing timers on removal and shutdown.
import { epochMillis, nowIso } from "../time.ts";
import { cutUtf16Safe } from "../mcp/mcpResponseBudget.ts";
import { redactCredentials } from "../redaction.ts";
import {
  DEFAULT_ORCHESTRATOR_PROFILE,
  DEFAULT_SPACE_BUDGETS,
  orchestratorTitle,
  type SpaceId,
  type EnvironmentId,
  type FleetEvent,
  type ThreadId,
  type RunId,
  type WakeId,
  type WakeRecord,
} from "@echo/contracts";
import type { FleetMirror } from "../fleet/FleetMirror.ts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import { newId, type OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { WorkerInbox } from "./WorkerInbox.ts";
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
  readonly inbox: WorkerInbox;
  private stopped = false;
  private readonly threads: OrchestratorThreads;
  private readonly coalesceMs: number;
  private readonly maxCoalesceMs: number;
  private readonly inFlightTtlMs: number;
  private readonly ensureInitialThread: WakeDispatcherOptions["ensureInitialThread"];
  private readonly buckets = new Map<SpaceId | null, PendingBucket>();
  private readonly inFlight = new Map<
    SpaceId | null,
    {
      readonly wake: WakeRecord;
      readonly startedAtMs: number;
      readonly early?: Map<RunId, "failed" | "settled">;
    }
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
    this.inbox = new WorkerInbox(store, this);
    this.mirror = mirror;
    this.gateway = gateway;
    this.budgets = budgets;
    this.threads = threads;
    this.coalesceMs = options?.coalesceMs ?? 5_000;
    this.maxCoalesceMs = options?.maxCoalesceMs ?? 30_000;
    this.inFlightTtlMs = options?.inFlightTtlMs ?? DEFAULT_IN_FLIGHT_TTL_MS;
    this.ensureInitialThread = options?.ensureInitialThread;
  }

  hasEvent(id: string) {
    for (const bucket of this.buckets.values())
      if (bucket.requests.some((r) => r.events.some((e) => e.id === id))) return true;
    return false;
  }

  hasReason(spaceId: SpaceId | null, reason: string) {
    return this.buckets.get(spaceId)?.requests.some((r) => r.reason === reason) ?? false;
  }

  // Absence from the shell is not evidence that an accepted run failed.
  canInspectMissingRun(environmentId: EnvironmentId, threadId: ThreadId) {
    const machine = this.store.getEnvironment(environmentId);
    if (
      machine?.status !== "connected" ||
      !machine.lastSeenAt ||
      !(Date.parse(machine.lastSeenAt) >= epochMillis() - 60_000) ||
      this.mirror.isArchived(environmentId, threadId)
    )
      return false;
    const thread = this.mirror.getThreadShell(environmentId, threadId);
    return (
      !!thread &&
      !thread.activeRunId &&
      !thread.hasPendingWork &&
      thread.pendingRequestsComplete !== false &&
      !thread.pendingRequests.length &&
      thread.status !== "waiting" &&
      thread.status !== "working"
    );
  }

  private clearStaleInFlight(key: SpaceId | null, nowMs = epochMillis()): void {
    const entry = this.inFlight.get(key);
    if (!entry) return;
    if (nowMs - entry.startedAtMs >= this.inFlightTtlMs) {
      this.store.saveWake("system:wake_dispatcher", {
        ...entry.wake,
        status: "failed",
        reason: `${entry.wake.reason} [STALE_TTL_EXPIRED]`,
        settledAt: nowIso(),
      });
      this.inFlight.delete(key);
      const bucket = this.buckets.get(key);
      if (bucket) this.schedule(key, bucket, this.coalesceMs);
    }
  }

  getActiveWake(spaceId: SpaceId | null): WakeRecord | null {
    this.clearStaleInFlight(spaceId);
    return this.inFlight.get(spaceId)?.wake ?? null;
  }

  /** A delivered wake can lose its completion without another event ever arriving. */
  expireDeliveredWakes(nowMs = epochMillis()): void {
    for (const key of this.inFlight.keys()) {
      this.clearStaleInFlight(key, nowMs);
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
    this.stopped = false;
    for (const request of this.store.pendingWakes()) {
      if (this.store.getSpace(request.spaceId)?.status !== "active") {
        this.store.discardPendingWakes(request.spaceId);
        continue;
      }
      if (!this.buckets.get(request.spaceId)?.requests.some((r) => r.receipt === request.receipt)) {
        this.enqueueWake(request);
      }
    }
    this.inbox.recover();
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
    if (this.stopped || (input.spaceId && this.store.getSpace(input.spaceId)?.status !== "active"))
      return;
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
      // The shell can observe completion before the gateway returns the run ID.
      // Only replay a matching completion after the receipt is durably attached.
      if (entry.wake.status === "queued") {
        if (runId && entry.early && entry.early.size < 16) entry.early.set(runId, status);
        return null;
      }
      if (runId && entry.wake.runId !== runId) return null;
      this.store.atomic(() => {
        const finished = this.store.saveWake("system:wake_dispatcher", {
          ...entry.wake,
          status,
          settledAt: nowIso(),
        });
        this.inbox.settled(finished);
      });
      this.inFlight.delete(spaceId);
    }
    if (entry?.wake.status === "delivered") this.inbox.recover();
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
    const policy = spaceId && this.store.getPolicy(spaceId);
    const budget = this.budgets.checkToolCallBudget(
      active.toolCalls,
      policy || { budgets: DEFAULT_SPACE_BUDGETS },
    );
    if (!budget.ok) return budget;
    const updated: WakeRecord = { ...active, toolCalls: active.toolCalls + 1 };
    this.inFlight.set(spaceId, { ...entry, wake: updated });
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
    const batch: typeof pending.requests = [];
    let size = 0;
    for (const request of pending.requests) {
      size += Math.max(1, request.events.length);
      if (size > 10) break;
      batch.push(request);
    }
    const bucket = {
      reason: batch.map((item) => cutUtf16Safe(redactCredentials(item.reason), 300)).join("; "),
      events: batch.flatMap((item) => item.events),
    };
    const retry = (delay: number) => {
      if (this.buckets.get(spaceId) === pending) this.schedule(spaceId, pending, delay);
    };

    const policy = spaceId ? this.store.getPolicy(spaceId) : null;
    {
      const budget = this.budgets.checkWakeBudget(
        spaceId,
        policy ?? { budgets: DEFAULT_SPACE_BUDGETS },
      );
      if (!budget.ok) {
        if (budget.limitKind === "daily" && spaceId) {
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
    const early = new Map<RunId, "failed" | "settled">();
    this.inFlight.set(spaceId, { wake: queued, startedAtMs, early });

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
          (this.store.isCurrentFleetEvent(event) &&
            this.store.resolveThreadSpace(event.environmentId, event.threadId) === spaceId &&
            this.inbox.eligible(spaceId, event.id)),
      );
      const routes = [];
      const reasons: string[] = [];
      for (const item of batch) {
        const route = this.inbox.routes.forWake(spaceId, item.reason);
        if (route === null) continue;
        if (route) routes.push(route);
        if (item.events.length && !item.events.some((event) => currentEvents.includes(event)))
          continue;
        reasons.push(
          item.events.some((e) => !currentEvents.includes(e))
            ? "Review the remaining work for the current conversations only."
            : cutUtf16Safe(redactCredentials(item.reason), 300),
        );
      }
      const retireBatch = () =>
        this.store.completeDelivery(
          batch.flatMap((item) => (item.receipt ? [item.receipt] : [])),
          bucket.events,
        );
      if (!reasons.length) {
        this.store.atomic(() => {
          this.store.saveWake("system:wake_dispatcher", {
            ...queued,
            status: "skipped",
            reason: "The queued work is no longer pending.",
            eventIds: [],
            settledAt: nowIso(),
          });
          retireBatch();
        });
        this.inFlight.delete(spaceId);
        pending.requests.splice(0, batch.length);
        if (pending.requests.length) retry(1);
        else this.buckets.delete(spaceId);
        this.inbox.recover();
        return null;
      }
      const reason = reasons.join("; ");
      const reports = spaceId
        ? currentEvents.map((e) => this.inbox.wakeSummary(spaceId, e.id))
        : [];
      const revisions = new Map(
        reports.flatMap((report) => (report ? [[report.resultId, report.revision] as const] : [])),
      );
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
        reports,
        routes,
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
      const delivered = this.store.atomic(() => {
        this.threads.recordWakeDelivered(spaceId, sent.threadId);
        const wake = this.store.saveWake("system:wake_dispatcher", {
          ...current,
          reason,
          eventIds: currentEvents.map((e) => e.id),
          status: "delivered",
          orchestratorThreadId: sent.threadId,
          runId: sent.runId ?? null,
        });
        this.inbox.delivered(wake, reasons, revisions);
        retireBatch();
        return wake;
      });
      this.lastDeliveredContext.set(spaceId, { threadId: sent.threadId, fingerprint });
      this.inFlight.set(spaceId, { wake: delivered, startedAtMs });
      pending.requests.splice(0, batch.length);
      if (pending.requests.length === 0) {
        if (pending.timer) clearTimeout(pending.timer);
        this.buckets.delete(spaceId);
      } else {
        retry(this.inFlightTtlMs + 100);
      }
      const observed = sent.runId && early.get(sent.runId);
      if (observed) this.markWakeSettled(spaceId, observed, sent.runId);
      return delivered;
    } catch (error) {
      const current = this.inFlight.get(spaceId)?.wake;
      if (current?.id !== queued.id) return null;
      this.inFlight.delete(spaceId);
      const failed = this.store.saveWake("system:wake_dispatcher", {
        ...current,
        status: "failed",
        reason: `${queued.reason} [ERROR: ${cutUtf16Safe(redactCredentials(error instanceof Error ? error.message : String(error)), 200)}]`,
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
    this.inbox.routes.recover();
  }

  stop(): void {
    this.stopped = true;
    for (const bucket of this.buckets.values()) {
      if (bucket.timer) clearTimeout(bucket.timer);
    }
    this.buckets.clear();
    this.inFlight.clear();
    this.lastDeliveredContext.clear();
  }
}
