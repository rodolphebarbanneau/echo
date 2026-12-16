// oxlint-disable effecttsgo/global-timers -- Wake buckets cancel their native coalescing timers on removal and shutdown.
import { epochMillis, isoAt, nowIso } from "../time.ts";
import { cutUtf16Safe } from "../mcp/mcpResponseBudget.ts";
import { redactCredentials } from "../redaction.ts";
import {
  DEFAULT_ORCHESTRATOR_PROFILE,
  DEFAULT_SPACE_BUDGETS,
  orchestratorTitle,
  EchoRpcError,
  type SpaceId,
  type EnvironmentId,
  type FleetEvent,
  type ThreadId,
  type RunId,
  type WakeId,
  type WakeRecord,
} from "@echo/contracts";
import type { FleetMirror } from "../fleet/FleetMirror.ts";
import { isWakeNotDelivered, type T3Gateway } from "../fleet/T3Gateway.ts";
import { newId } from "../recordIdentity.ts";
import type { OrchestrationStore, PendingWake } from "../persistence/OrchestrationStore.ts";
import { WorkerInbox } from "./WorkerInbox.ts";
import type { Budgets } from "./Budgets.ts";
import type { OrchestratorThreads } from "./OrchestratorThreads.ts";
import {
  buildWakeNotification,
  buildWakePacket,
  computeWakeContextFingerprint,
} from "./WakePacket.ts";

interface PendingBucket {
  requests: PendingWake[];
  firstEnqueuedAtMs: number;
  timer: ReturnType<typeof setTimeout> | null;
  budgetHold?: { readonly retryAt: number; readonly wake: WakeRecord };
  budgetNotice?: string;
}

interface ParkedDelivery {
  readonly wake: WakeRecord;
  readonly requests: readonly PendingWake[];
}

function nextBatch(requests: readonly PendingWake[]) {
  const batch: PendingWake[] = [];
  let size = 0;
  for (const request of requests) {
    size += Math.max(1, request.events.length);
    if (size > 10) break;
    batch.push(request);
  }
  return batch;
}

function uncertainKey(wake: WakeRecord) {
  return `wake_delivery:${wake.spaceId ?? "root"}:check:${wake.id}`;
}

/** Consecutive delivery failures of one scope. Cleared by the next delivered wake. */
interface DeliveryHold {
  failures: number;
  /** No attempt before this instant, whatever asks for one. */
  retryAt: number;
  alertKey: string | null;
}

type WakeOutcome = "settled" | "failed" | "cancelled";

export interface WakeDispatcherOptions {
  readonly onIdle?: (wake: WakeRecord, failed: boolean) => void;
  readonly coalesceMs?: number;
  readonly maxCoalesceMs?: number;
  readonly inFlightTtlMs?: number;
  /** First delay after a failed delivery. Doubles per consecutive failure. */
  readonly deliveryRetryMs?: number;
  readonly maxDeliveryRetryMs?: number;
  /** Timer-driven attempts per outage. Later attempts need new work, and stay paced. */
  readonly maxDeliveryAttempts?: number;
  /** Share first conversation creation with interactive opens in the same scope. */
  readonly ensureInitialThread?: (spaceId: SpaceId | null) => Promise<ThreadId>;
}

const DEFAULT_IN_FLIGHT_TTL_MS = 15 * 60 * 1000;
const DEFAULT_DELIVERY_RETRY_MS = 30_000;
const DEFAULT_MAX_DELIVERY_RETRY_MS = 15 * 60 * 1000;
const DEFAULT_MAX_DELIVERY_ATTEMPTS = 5;

/**
 * Coalesced, single-in-flight wake dispatcher for space & Root orchestrators.
 * - Coalesces events for 5s (max 30s).
 * - Guarantees at most one in-flight wake per space; never steers a running orchestrator turn.
 * - Enforces per-space hourly & daily wake budgets before waking.
 * - A wake that provably never left is retried with backoff, a bounded number of times, and
 *   costs no budget. Only a person can release an unconfirmed batch for another attempt.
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
  private readonly deliveryRetryMs: number;
  private readonly maxDeliveryRetryMs: number;
  private readonly maxDeliveryAttempts: number;
  private readonly parked = new Map<string, ParkedDelivery>();
  private readonly holds = new Map<SpaceId | null, DeliveryHold>();
  // A delivery receipt clears transport backoff, but the native turn can still fail.
  private readonly failedTurns = new Map<SpaceId | null, number>();
  private readonly onIdle: WakeDispatcherOptions["onIdle"];
  private readonly ensureInitialThread: WakeDispatcherOptions["ensureInitialThread"];
  private readonly buckets = new Map<SpaceId | null, PendingBucket>();
  private readonly inFlight = new Map<
    SpaceId | null,
    {
      readonly wake: WakeRecord;
      readonly startedAtMs: number;
      readonly batch?: readonly PendingWake[];
      readonly early?: Map<RunId, WakeOutcome>;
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
    this.deliveryRetryMs = options?.deliveryRetryMs ?? DEFAULT_DELIVERY_RETRY_MS;
    this.maxDeliveryRetryMs = options?.maxDeliveryRetryMs ?? DEFAULT_MAX_DELIVERY_RETRY_MS;
    this.maxDeliveryAttempts = options?.maxDeliveryAttempts ?? DEFAULT_MAX_DELIVERY_ATTEMPTS;
    this.ensureInitialThread = options?.ensureInitialThread;
    this.onIdle = options?.onIdle;
  }

  hasEvent(id: string) {
    for (const batch of this.parked.values())
      if (batch.requests.some((r) => r.events.some((e) => e.id === id))) return true;
    for (const bucket of this.buckets.values())
      if (bucket.requests.some((r) => r.events.some((e) => e.id === id))) return true;
    return false;
  }

  hasQueuedGoal(spaceId: SpaceId, goalId: string) {
    const matches = (request: PendingWake) => request.reason.includes(`Goal [${goalId}]`);
    if (this.buckets.get(spaceId)?.requests.some(matches)) return true;
    for (const batch of this.parked.values())
      if (batch.wake.spaceId === spaceId && batch.requests.some(matches)) return true;
    return false;
  }

  hasReason(spaceId: SpaceId | null, reason: string) {
    for (const batch of this.parked.values())
      if (batch.wake.spaceId === spaceId && batch.requests.some((r) => r.reason === reason))
        return true;
    return this.buckets.get(spaceId)?.requests.some((r) => r.reason === reason) ?? false;
  }

  // Absence from the shell is not evidence that an accepted run failed.
  canInspectMissingRun(environmentId: EnvironmentId, threadId: ThreadId, runId?: RunId | null) {
    return this.mirror.observedThreadActivity(environmentId, threadId, runId) === "idle";
  }

  liveRunShell(environmentId: EnvironmentId, threadId: ThreadId) {
    return this.mirror.isArchived(environmentId, threadId)
      ? null
      : this.mirror.getThreadShell(environmentId, threadId);
  }

  isThreadArchived(environmentId: EnvironmentId, threadId: ThreadId) {
    return this.mirror.isArchived(environmentId, threadId);
  }

  private clearStaleInFlight(key: SpaceId | null, nowMs = epochMillis()): void {
    const entry = this.inFlight.get(key);
    if (!entry) return;
    if (nowMs - entry.startedAtMs >= this.inFlightTtlMs) {
      if (entry.wake.status === "queued" && entry.batch) {
        this.inFlight.delete(key);
        this.parkDelivery(entry.wake, entry.batch, "Timed out waiting for a delivery receipt.");
        return;
      }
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

  private activeEntry(spaceId: SpaceId | null, runId?: RunId) {
    this.clearStaleInFlight(spaceId);
    const entry = this.inFlight.get(spaceId);
    // A native wake can be queued behind a different turn on this same thread.
    // Only the run in its receipt may spend its budget or claim its provenance.
    return runId === undefined || entry?.wake.runId === runId ? entry : undefined;
  }

  getActiveWake(spaceId: SpaceId | null, runId?: RunId): WakeRecord | null {
    return this.activeEntry(spaceId, runId)?.wake ?? null;
  }

  /** A delivered wake can lose its completion without another event ever arriving. */
  expireDeliveredWakes(nowMs = epochMillis()): void {
    for (const key of this.inFlight.keys()) {
      this.clearStaleInFlight(key, nowMs);
    }
  }

  restorePending(): void {
    this.stopped = false;
    const pending = this.store.pendingWakes();
    const byId = new Map(pending.map((request) => [request.receipt, request]));
    const reserved = new Set<string>();
    const attempts = this.store.wakeAttempts();
    for (const attempt of attempts) {
      const wake = this.store.getWake(attempt.wakeId);
      if (!wake || (wake.spaceId && this.store.getSpace(wake.spaceId)?.status !== "active")) {
        this.store.releaseWakeAttempt(attempt.wakeId);
        continue;
      }
      const requests = attempt.receipts.map((id) => {
        const request = byId.get(id);
        if (!request || request.spaceId !== wake.spaceId || reserved.has(id))
          throw new Error("Cannot recover an inconsistent Orchestrator delivery receipt.");
        reserved.add(id);
        return request;
      });
      if (this.inFlight.get(wake.spaceId)?.wake.id === wake.id) continue;
      if (wake.status === "queued") {
        this.parkDelivery(wake, requests, "Echo restarted before receiving delivery confirmation.");
      } else {
        this.parked.set(uncertainKey(wake), { wake, requests });
      }
    }
    // Restore the native run binding before the first shell poll. Replaying a
    // delivered prompt would start a second turn on the same thread.
    for (const wake of this.store.unfinishedWakes()) {
      const key = wake.spaceId;
      if (wake.status === "queued" && this.inFlight.get(key)?.wake.id !== wake.id) {
        // A queued wake from an older installation has no journal. It could
        // only send the head of this scope's FIFO queue, never a later batch.
        const requests = nextBatch(
          pending.filter((r) => r.spaceId === key && !reserved.has(r.receipt)),
        );
        if (requests.length && (!key || this.store.getSpace(key)?.status === "active")) {
          this.store.recordWakeAttempt(wake, requests);
          for (const request of requests) reserved.add(request.receipt);
          this.parkDelivery(
            wake,
            requests,
            "Echo restarted before receiving delivery confirmation.",
          );
          continue;
        }
      }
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
    for (const request of pending) {
      if (reserved.has(request.receipt)) continue;
      if (request.spaceId && this.store.getSpace(request.spaceId)?.status !== "active") {
        this.store.discardPendingWakes(request.spaceId);
        continue;
      }
      if (!this.buckets.get(request.spaceId)?.requests.some((r) => r.receipt === request.receipt)) {
        this.enqueueWake(request);
      }
    }
    for (const notice of this.store.actions.pendingBudgetNotices()) {
      const bucket = this.buckets.get(notice.spaceId);
      if (bucket) bucket.budgetNotice = notice.dedupeKey;
    }
    this.inbox.recover();
  }

  private schedule(spaceId: SpaceId | null, bucket: PendingBucket, afterMs: number): void {
    if (bucket.timer) clearTimeout(bucket.timer);
    bucket.timer = setTimeout(
      () => {
        bucket.timer = null;
        // Every timer is already set no earlier than the delivery backoff allows.
        void this.flushScope(spaceId, true);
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
      const receipt = input.receipt ?? this.store.queueWake(input.spaceId, input.reason, batch);
      bucket.requests.push({
        spaceId: input.spaceId,
        reason: input.reason,
        events: batch,
        receipt,
      });
    }
    if (this.store.automationPause) return;
    if (bucket.budgetHold && bucket.timer) return;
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
      // An explicit request from a person is worth one attempt now.
      void this.flushScope(input.spaceId, true);
      return;
    }

    const elapsed = now - bucket.firstEnqueuedAtMs;
    const delay = Math.max(0, Math.min(this.coalesceMs, this.maxCoalesceMs - elapsed));
    // New work never shortens a delivery backoff. Events arrive faster than an outage clears.
    const hold = this.holds.get(key);
    this.schedule(input.spaceId, bucket, hold ? Math.max(delay, hold.retryAt - now) : delay);
  }

  /** Keep manual decisions and their receipts in the same transaction. The
   * returned function touches timers and memory only after that commit. */
  decideDelivery(spaceId: SpaceId | null, key: string, option: string | undefined) {
    if (option !== "acknowledge" && option !== "retry") {
      throw new EchoRpcError({
        code: "invalid_input",
        reason: "Choose how to handle this delivery.",
      });
    }
    const parked = this.parked.get(key);
    if (!parked) {
      if (key.startsWith(`wake_delivery:${spaceId ?? "root"}:check:`))
        throw new EchoRpcError({ code: "conflict", reason: "This delivery is no longer pending." });
      return () => this.retryDelivery(spaceId);
    }
    const { wake, requests } = parked;
    if (
      wake.spaceId !== spaceId ||
      (spaceId && this.store.getSpace(spaceId)?.status !== "active")
    ) {
      throw new EchoRpcError({
        code: "conflict",
        reason: "The delivery scope is no longer available.",
      });
    }
    // A user who saw the turn in the conversation can close this receipt.
    // Unfinished inbox work keeps its own independent review obligations.
    if (option === "acknowledge") {
      this.store.completeDelivery(
        requests.map((r) => r.receipt),
        requests.flatMap((r) => r.events),
      );
    }
    this.store.releaseWakeAttempt(wake.id);
    return () => {
      this.parked.delete(key);
      if (option === "retry") {
        for (const request of requests) this.enqueueWake(request);
        this.retryDelivery(spaceId);
      }
    };
  }

  /** Restart a bounded retry series only for explicitly released or unsent work. */
  retryDelivery(spaceId: SpaceId | null): void {
    this.failedTurns.delete(spaceId);
    const hold = this.holds.get(spaceId);
    if (hold) {
      hold.failures = 0;
      hold.retryAt = 0;
      if (
        hold.alertKey &&
        this.store.actions.findActionByDedupeKey(hold.alertKey)?.status === "resolved"
      )
        hold.alertKey = null;
    }
    const bucket = this.buckets.get(spaceId);
    if (bucket && !this.stopped) this.schedule(spaceId, bucket, 1);
  }

  private parkDelivery(
    wake: WakeRecord,
    requests: readonly PendingWake[],
    detail: string,
  ): WakeRecord {
    const spaceId = wake.spaceId;
    const unconfirmed: WakeRecord = {
      ...wake,
      status: "failed",
      reason: `${wake.reason} [DELIVERY UNCONFIRMED: ${detail}]`,
      settledAt: nowIso(),
    };
    const key = uncertainKey(wake);
    this.parked.set(key, { wake: unconfirmed, requests });
    const pending = this.buckets.get(spaceId);
    const hold = pending && this.deliveryFailed(spaceId);
    if (pending && hold) {
      const receipts = new Set(requests.map((r) => r.receipt));
      pending.requests = pending.requests.filter((r) => !receipts.has(r.receipt));
      if (pending.timer) clearTimeout(pending.timer);
      pending.timer = null;
      if (!pending.requests.length) this.buckets.delete(spaceId);
      else this.schedule(spaceId, pending, hold.retryAt - epochMillis());
    }
    this.store.atomic(() => {
      this.store.saveWake("system:wake_dispatcher", unconfirmed);
      this.reportDelivery(wake, key, "uncertain", detail);
    });
    return unconfirmed;
  }

  private deliveryFailed(spaceId: SpaceId | null, turnFailures?: number): DeliveryHold {
    const hold = this.holds.get(spaceId) ?? {
      failures: 0,
      retryAt: 0,
      alertKey: null,
    };
    hold.failures = turnFailures ?? hold.failures + 1;
    hold.retryAt =
      epochMillis() +
      Math.min(
        this.maxDeliveryRetryMs,
        this.deliveryRetryMs * 2 ** Math.min(hold.failures - 1, 20),
      );
    this.holds.set(spaceId, hold);
    return hold;
  }

  private deliveryRecovered(spaceId: SpaceId | null): void {
    const hold = this.holds.get(spaceId);
    if (!hold) return;
    this.holds.delete(spaceId);
    if (!hold.alertKey) return;
    this.expireNotice(hold.alertKey);
  }

  private expireNotice(key: string) {
    const action = this.store.actions.findActionByDedupeKey(key);
    if (action && (action.status === "open" || action.status === "snoozed")) {
      this.store.actions.updateAction("system:wake_dispatcher", {
        ...action,
        status: "expired",
        snoozedUntil: null,
        resolvedAt: nowIso(),
      });
    }
  }

  private reportDelivery(
    wake: WakeRecord,
    dedupeKey: string,
    failure: "uncertain" | "undelivered" | "turn",
    detail?: string,
  ): void {
    const spaceId = wake.spaceId;
    const name = spaceId ? this.store.getSpace(spaceId)?.name : null;
    const scope = name ? ` for ${name}` : "";
    const uncertain = failure === "uncertain";
    const ask =
      failure === "turn"
        ? `Orchestrator turns keep failing${scope}`
        : uncertain
          ? `Check the Orchestrator${scope}: an update may not have arrived`
          : `Orchestrator updates are not being delivered${scope}`;
    const summary =
      failure === "turn"
        ? "The Orchestrator accepted the updates, but its turns failed repeatedly. Echo kept the pending work and stopped timed retries. New work can trigger another attempt. Check the conversation and provider before retrying."
        : uncertain
          ? `Delivery could not be confirmed (${detail}). This update is on hold. Check the Orchestrator conversation before sending again, because a second turn could repeat the work.\n\n${cutUtf16Safe(redactCredentials(wake.reason), 600)}`
          : `Repeated delivery attempts failed (${detail}). Nothing reached the Orchestrator, no wake budget was used and the queued updates are kept. Echo stopped retrying on a timer and tries again when new work arrives. Check the Orchestrator account and model on the Master.`;
    const existing = this.store.actions.findActionByDedupeKey(dedupeKey);
    if (
      existing &&
      (existing.status === "dismissed" ||
        existing.status === "resolved" ||
        existing.status === "snoozed" ||
        (existing.status === "open" && existing.ask === ask && existing.summary === summary))
    )
      return;
    this.store.actions.upsertAction("system:wake_dispatcher", {
      spaceId,
      checkId: null,
      environmentId: null,
      threadId: null,
      source: "engine",
      sourceRef: dedupeKey,
      dedupeKey,
      kind: "failed",
      rank: 15,
      ask,
      summary,
      options: uncertain
        ? [
            { id: "acknowledge", label: "I confirmed it arrived" },
            { id: "retry", label: "I checked, send again" },
          ]
        : [{ id: "acknowledge", label: "Retry delivery", recommended: true }],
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

  /** A cancelled queued wake may never become the shell's latest run.
   * Only a confirmed stop of its own thread can release it by thread ID. */
  threadStopped(threadId: ThreadId): void {
    for (const [scope, { wake }] of this.inFlight) {
      if (wake.status === "delivered" && wake.orchestratorThreadId === threadId)
        this.markWakeSettled(scope, "cancelled", wake.runId);
    }
  }

  markWakeSettled(
    spaceId: SpaceId | null,
    status: WakeOutcome = "settled",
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
    if (entry?.wake.status === "delivered") {
      this.inbox.recover();
      if (status === "failed") this.backOffFailedTurn(entry.wake);
      else this.failedTurns.delete(spaceId);
    }
    // Process the matching completion even when a different update is waiting.
    // The native event can arrive before or after the dispatch receipt.
    const flushNext = this.buckets.has(spaceId);
    if (entry && status !== "cancelled") this.onIdle?.(entry.wake, status === "failed");
    if (flushNext) void this.flushScope(spaceId);
    return entry?.wake ?? null;
  }

  private backOffFailedTurn(wake: WakeRecord): void {
    const { spaceId } = wake;
    const failures = (this.failedTurns.get(spaceId) ?? 0) + 1;
    this.failedTurns.set(spaceId, failures);
    // Let a transient failure recover once immediately. Repeated failures must
    // pace the recovered inbox work without consuming its no-progress attempts.
    const pending = this.buckets.get(spaceId);
    if (!pending || (failures === 1 && failures < this.maxDeliveryAttempts)) return;
    if (pending.timer) clearTimeout(pending.timer);
    pending.timer = null;
    const hold = this.deliveryFailed(spaceId, failures);
    if (failures >= this.maxDeliveryAttempts) {
      hold.alertKey = "wake_delivery:" + (spaceId ?? "root") + ":retry:" + wake.id;
      this.reportDelivery(wake, hold.alertKey, "turn");
    }
  }

  recordToolCall(
    spaceId: SpaceId | null,
    runId?: RunId,
  ): { readonly ok: boolean; readonly reason?: string } {
    const entry = this.activeEntry(spaceId, runId);
    if (!entry) return { ok: true };
    const active = entry.wake;
    const budgets = spaceId
      ? (this.store.getPolicy(spaceId)?.budgets ?? DEFAULT_SPACE_BUDGETS)
      : this.store.getRootBudgets();
    const budget = this.budgets.checkToolCallBudget(active.toolCalls, { budgets });
    if (!budget.ok) return budget;
    const updated: WakeRecord = { ...active, toolCalls: active.toolCalls + 1 };
    this.inFlight.set(spaceId, { ...entry, wake: updated });
    this.store.saveWake("system:wake_dispatcher", updated);
    return { ok: true };
  }

  /** Recheck a blocked batch after the policy commits. Leave unrelated backoffs alone. */
  budgetsChanged(spaceId: SpaceId | null) {
    const pending = this.buckets.get(spaceId);
    if (!pending?.budgetHold) return;
    delete pending.budgetHold;
    if (!this.store.automationPause) this.schedule(spaceId, pending, 1);
  }

  resume() {
    this.expireDeliveredWakes();
    this.inbox.recover();
    for (const [key, bucket] of this.buckets) {
      const active = this.inFlight.get(key);
      if (active && !bucket.timer)
        this.schedule(
          key,
          bucket,
          Math.max(1, this.inFlightTtlMs - (epochMillis() - active.startedAtMs) + 100),
        );
      else void this.flushScope(key);
    }
  }

  /** `due` marks a call the backoff already accounts for: a timer or an explicit request. */
  async flushScope(spaceId: SpaceId | null, due = false): Promise<WakeRecord | null> {
    if (this.stopped || this.store.automationPause) return null;
    if (spaceId && this.store.getSpace(spaceId)?.status !== "active") {
      this.forgetSpace(spaceId);
      return null;
    }
    this.clearStaleInFlight(spaceId);
    const pending = this.buckets.get(spaceId);
    if (!pending || this.inFlight.has(spaceId)) return null;
    // A settlement or an unrelated flush must not turn a delivery backoff into a loop.
    const held = this.holds.get(spaceId);
    if (
      held &&
      !due &&
      (held.failures >= this.maxDeliveryAttempts || epochMillis() < held.retryAt)
    ) {
      if (!pending.timer && held.failures < this.maxDeliveryAttempts)
        this.schedule(spaceId, pending, held.retryAt - epochMillis());
      return null;
    }
    if (pending.timer) clearTimeout(pending.timer);
    pending.timer = null;
    const batch = nextBatch(pending.requests);
    const bucket = {
      reason: batch.map((item) => cutUtf16Safe(redactCredentials(item.reason), 300)).join("; "),
      events: batch.flatMap((item) => item.events),
    };
    const retry = (delay: number) => {
      if (this.buckets.get(spaceId) === pending) this.schedule(spaceId, pending, delay);
    };

    if (pending.budgetHold && pending.budgetHold.retryAt > epochMillis()) {
      retry(pending.budgetHold.retryAt - epochMillis());
      return pending.budgetHold.wake;
    }
    delete pending.budgetHold;

    const policy = spaceId ? this.store.getPolicy(spaceId) : null;
    const scopeBudgets = spaceId
      ? (policy?.budgets ?? DEFAULT_SPACE_BUDGETS)
      : this.store.getRootBudgets();
    {
      const budget = this.budgets.checkWakeBudget(spaceId, { budgets: scopeBudgets });
      if (pending.budgetNotice && (budget.ok || budget.limitKind !== "daily")) {
        this.expireNotice(pending.budgetNotice);
        delete pending.budgetNotice;
      }
      if (!budget.ok) {
        if (budget.limitKind === "daily") {
          const dayStamp = nowIso().slice(0, 10);
          const dedupeKey = pending.budgetNotice ?? `budget_daily:${spaceId ?? "root"}:${dayStamp}`;
          const existingBudgetAction = this.store.actions.findActionByDedupeKey(dedupeKey);
          const summary = `Echo has kept your updates in the queue. The next slot opens at ${isoAt(budget.retryAt).slice(0, 19).replace("T", " ")} UTC. To continue sooner, raise or turn off the daily limit in ${spaceId ? "Space settings → Automation limits" : "Settings → Spaces → Root automation limits"}.`;
          if (
            existingBudgetAction?.status === "open" ||
            existingBudgetAction?.status === "snoozed"
          ) {
            // A changed cap can move the retry without releasing the queue.
            if (existingBudgetAction.summary !== summary)
              this.store.actions.updateAction("system:wake_dispatcher", {
                ...existingBudgetAction,
                summary,
              });
          } else if (!existingBudgetAction || existingBudgetAction.status === "expired") {
            const space = spaceId ? this.store.getSpace(spaceId) : null;
            this.store.actions.upsertAction("system:wake_dispatcher", {
              spaceId,
              checkId: null,
              environmentId: null,
              threadId: null,
              source: "engine",
              sourceRef: dedupeKey,
              dedupeKey,
              kind: "failed",
              rank: 15,
              ask: spaceId
                ? space?.name
                  ? `Daily wake limit reached for ${space.name}`
                  : "Daily wake limit reached"
                : "Daily Root wake limit reached",
              summary,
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
          pending.budgetNotice = dedupeKey;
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
        pending.budgetHold = { retryAt: budget.retryAt, wake: skipped };
        retry(budget.retryAt - epochMillis());
        return skipped;
      }
    }

    const activeThreadId = this.threads.getActiveThreadIdOrRotate(spaceId);
    const profile =
      spaceId === null
        ? this.store.getRootOrchestratorProfile()
        : (policy?.orchestratorProfile ?? DEFAULT_ORCHESTRATOR_PROFILE);

    const startedAtMs = epochMillis();
    const queued: WakeRecord = {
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
    };
    this.store.atomic(() => {
      this.store.saveWake("system:wake_dispatcher", queued);
      this.store.recordWakeAttempt(queued, batch);
    });
    // Set in-flight lock BEFORE any async await to prevent concurrent flushScope races!
    const early = new Map<RunId, WakeOutcome>();
    this.inFlight.set(spaceId, { wake: queued, startedAtMs, early, batch });
    const retireBatch = () => {
      this.store.releaseWakeAttempt(queued.id);
      this.store.completeDelivery(
        batch.map((item) => item.receipt),
        bucket.events,
      );
    };
    // Until the gateway is called nothing can have reached the Orchestrator.
    let release: (() => void) | undefined;
    let dispatched = false;
    let delivered: WakeRecord | null = null;
    // Pausing during setup is neither a failed attempt nor an uncertain send.
    // Keep the original receipt so resume picks up exactly this batch.
    const deferUntilResume = () => {
      this.inFlight.delete(spaceId);
      this.store.atomic(() => {
        this.store.releaseWakeAttempt(queued.id);
        this.store.saveWake("system:wake_dispatcher", {
          ...queued,
          status: "skipped",
          settledAt: nowIso(),
        });
      });
      return null;
    };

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
      if (this.store.automationPause) return deferUntilResume();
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
      release = this.store.automationDispatches.begin();
      dispatched = true;
      const sent = await this.gateway.sendMasterOrchestratorWake({
        orchestratorThreadId: targetThreadId,
        workspacePath: binding.workspacePath,
        title: orchestratorTitle(space?.name ?? spaceId),
        ...profile,
        prompt,
        notification,
      });
      // Delivery may complete after a TTL, settlement, space removal or shutdown.
      const current = this.inFlight.get(spaceId)?.wake;
      if (current?.id !== queued.id) return null;
      delivered = this.store.atomic(() => {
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
      this.deliveryRecovered(spaceId);
      const observed = sent.runId && early.get(sent.runId);
      if (observed) this.markWakeSettled(spaceId, observed, sent.runId);
      return delivered;
    } catch (error) {
      // The wake is recorded and its batch retired. A later bookkeeping failure
      // must neither fail a turn that is running nor drop the next batch.
      if (delivered) return delivered;
      const current = this.inFlight.get(spaceId)?.wake;
      if (current?.id !== queued.id) return null;
      if (this.store.automationPause && (!dispatched || isWakeNotDelivered(error)))
        return deferUntilResume();
      this.inFlight.delete(spaceId);
      const detail = cutUtf16Safe(
        redactCredentials(error instanceof Error ? error.message : String(error)),
        200,
      );
      const now = epochMillis();
      if (!dispatched || isWakeNotDelivered(error)) {
        // Nothing left this process. Keep the batch, back off, and stop after a bounded
        // number of attempts. `skipped` keeps an undelivered wake out of the wake budget.
        const hold = this.deliveryFailed(spaceId);
        const undelivered = this.store.atomic(() => {
          this.store.releaseWakeAttempt(queued.id);
          return this.store.saveWake("system:wake_dispatcher", {
            ...current,
            status: "skipped",
            reason: `${queued.reason} [NOT DELIVERED: ${detail}]`,
            settledAt: nowIso(),
          });
        });
        if (hold.failures < this.maxDeliveryAttempts) retry(hold.retryAt - now);
        else {
          hold.alertKey ??= "wake_delivery:" + (spaceId ?? "root") + ":retry:" + queued.id;
          this.reportDelivery(queued, hold.alertKey, "undelivered", detail);
        }
        return undelivered;
      }
      // Only the user can release this exact batch. New work remains runnable.
      return this.parkDelivery(current, batch, detail);
    } finally {
      release?.();
    }
  }

  forgetSpace(spaceId: SpaceId): void {
    this.store.discardPendingWakes(spaceId);
    for (const [key, batch] of this.parked)
      if (batch.wake.spaceId === spaceId) this.parked.delete(key);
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
    this.holds.delete(spaceId);
    this.failedTurns.delete(spaceId);
    this.inbox.routes.recover();
  }

  stop(): void {
    this.stopped = true;
    for (const bucket of this.buckets.values()) {
      if (bucket.timer) clearTimeout(bucket.timer);
    }
    this.buckets.clear();
    this.inFlight.clear();
    this.holds.clear();
    this.failedTurns.clear();
    this.parked.clear();
    this.lastDeliveredContext.clear();
  }
}
