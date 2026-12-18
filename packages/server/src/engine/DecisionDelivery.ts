import {
  EchoRpcError,
  WORKER_REPORT_SCHEMA_TAG,
  actionSummaryContext,
  deliveryAttentionCopy,
  workerThreadTitle,
  type Action,
  type ActionId,
  type EffectId,
  type EffectPayload,
  type EnvironmentId,
  type RunId,
  type ThreadId,
} from "@echo/contracts";
import { canonicalJson, sha256Hex } from "../recordIdentity.ts";
import { isUserDenial } from "../AutomationDispatches.ts";
import { SUPERVISED_APPROVAL_EXPIRED, SUPERVISED_BROWSER_UNAVAILABLE } from "./assistanceThread.ts";
import { redactCredentials } from "../redaction.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import type { EffectExecutor } from "./EffectExecutor.ts";
import type { FleetMirror } from "../fleet/FleetMirror.ts";
import type { GatewayPendingRequest, T3Gateway } from "../fleet/T3Gateway.ts";
import { epochMillis, isoAt, nowIso } from "../time.ts";
import { finishWorkerApproval, linkWorkerApproval } from "./WorkerApproval.ts";
import { resolveServerActionLocale } from "./conversationLocale.ts";
import { CHECKOUT_CHANGED } from "../mcp/launchTargets.ts";

const DELIVERY_TIMEOUT_MS = 15 * 60_000;

interface Delivery {
  id: EffectId;
  actor: string;
  action_id: ActionId;
  decision_digest: string;
  payload_digest: string;
  state: string;
  run_id: string | null;
  assignment_revision: number | null;
  worker_environment_id: EnvironmentId;
  worker_thread_id: ThreadId | null;
  observed_run_id: RunId | null;
  kind: string;
  updated_at: string;
}
const fingerprint = (action: Action) =>
  sha256Hex(
    canonicalJson([
      action.id,
      action.spaceId,
      action.resolvedAt,
      action.resolution,
      action.payloadDigest,
    ]),
  );

function stillOffered(
  request: GatewayPendingRequest,
  payload: Extract<EffectPayload, { kind: "answer_request" }>,
  action: Action,
) {
  if (
    request.requestId !== payload.requestId ||
    request.source !== payload.source ||
    request.incomplete ||
    request.userOnly ||
    request.nativeOnly
  )
    return false;
  // A reconnected worker can still expose the same request ID while the
  // visible form or command has changed. Only forward the reviewed version.
  const native = action.source === payload.source && action.sourceRef === payload.requestId;
  if (!payload.decision)
    return (
      request.kind === "input" &&
      (!native ||
        !action.steps.length ||
        canonicalJson(action.steps) === canonicalJson(request.steps ?? []))
    );
  if (request.kind !== "approval") return false;
  if (native) {
    const command = action.evidence.find(
      (item) => item.kind === "command" && item.provenance.source === "t3_command",
    );
    const liveCommand = redactCredentials(request.command ?? "");
    if ((command?.kind === "command" ? command.command : "") !== liveCommand) return false;
    // File and permission requests can describe their entire scope in the
    // title and reason. Compare the same visible context as ActionFactory.
    const ask = redactCredentials(
      workerThreadTitle(request.title, payload.threadId) ?? "Worker needs approval",
    );
    const rendered = liveCommand ? [ask, liveCommand] : [ask];
    if (
      ask !== action.ask ||
      actionSummaryContext(redactCredentials(request.detail), rendered, []) !==
        actionSummaryContext(action.summary, rendered, [])
    )
      return false;
  }
  const nativeId =
    payload.decision === "approve"
      ? "accept"
      : payload.decision === "reject"
        ? "decline"
        : payload.decision;
  if (request.options === undefined) return nativeId === "accept" || nativeId === "decline";
  const offered = request.options.find(({ id }) => id === nativeId || id === payload.decision);
  if (!offered) return false;
  const reviewed = native && action.options.find(({ id }) => id === payload.decision);
  return (
    !reviewed ||
    (reviewed.label === redactCredentials(offered.label) &&
      (reviewed.hint ?? "") === redactCredentials(offered.hint ?? ""))
  );
}

export class DecisionDelivery {
  private readonly store: OrchestrationStore;
  private readonly executor: EffectExecutor;
  private readonly mirror: FleetMirror;
  private readonly gateway: T3Gateway;
  private reportRecoveryStartedAt = 0;
  constructor(
    store: OrchestrationStore,
    executor: EffectExecutor,
    mirror: FleetMirror,
    gateway: T3Gateway,
  ) {
    this.store = store;
    this.executor = executor;
    this.mirror = mirror;
    this.gateway = gateway;
  }
  private get db() {
    return this.store.database.db;
  }
  // Called inside the same transaction that stores the answer. The queue retains only
  // IDs, immutable digests and execution boundaries, never a second copy of the answer.
  reserve(actor: string, action: Action, payload: EffectPayload, expectedDigest: string | null) {
    const digest = fingerprint(action);
    const id = ("eff_" + sha256Hex("decision:" + digest)) as EffectId;
    const threadId = "threadId" in payload ? payload.threadId : null;
    const owner = threadId ? this.store.getThreadAssignment(payload.environmentId, threadId) : null;
    const shell = threadId ? this.mirror.getThreadShell(payload.environmentId, threadId) : null;
    if (
      owner &&
      (owner.spaceId !== action.spaceId || this.store.actions.actionPredatesMove(action.id, owner))
    )
      throw new EchoRpcError({
        code: "conflict",
        reason: "The worker moved. Refresh the decision.",
      });
    const request =
      payload.kind === "answer_request"
        ? shell?.pendingRequests.find(
            (candidate) =>
              candidate.requestId === payload.requestId && candidate.source === payload.source,
          )
        : undefined;
    if (
      payload.kind === "answer_request" &&
      (request ? !stillOffered(request, payload, action) : shell?.pendingRequestsComplete)
    )
      throw new EchoRpcError({
        code: "conflict",
        reason: "This request changed or is no longer waiting. Check the worker thread.",
      });
    const operationId = this.executor.workerApproval(action, sha256Hex(canonicalJson(payload)));
    const effect = this.executor.planApprovedEffect({
      actor,
      action,
      payload,
      expectedDigest,
      effectId: id,
    });
    this.db
      .prepare(`INSERT INTO action_delivery(id,action_id,actor,decision_digest,payload_digest,assignment_revision,run_id,kind,state,created_at,updated_at,worker_environment_id,worker_thread_id)
     VALUES(?,?,?,?,?,?,?,?,'saved',?,?,?,?)`)
      .run(
        id,
        action.id,
        actor,
        digest,
        effect.payloadDigest,
        owner?.revision ?? null,
        request?.runId ?? shell?.latestRunId ?? null,
        payload.kind,
        nowIso(),
        nowIso(),
        payload.environmentId,
        threadId ?? null,
      );
    if (operationId) linkWorkerApproval(this.store, action, operationId, id);
    return id;
  }
  private update(row: Delivery, state: string, reason: string | null = null) {
    return this.db
      .prepare("UPDATE action_delivery SET state=?,updated_at=?,failure=? WHERE id=? AND state=?")
      .run(state, nowIso(), reason, row.id, row.state).changes;
  }
  private attention(row: Delivery, cause: string, notSent = false) {
    if (!this.db.isOpen) return;
    this.store.atomic(() => {
      if (!this.update(row, "needs_attention", cause)) return;
      finishWorkerApproval(this.store, row.id, notSent ? "refused" : "unknown");
      const action = this.store.actions.getAction(row.action_id);
      if (!action || !this.current(row, action)) return;
      const locale = resolveServerActionLocale(this.store, {
        spaceId: action.spaceId,
        fallbackAction: action,
      });
      const copy = deliveryAttentionCopy(
        action.ask,
        cause,
        cause === SUPERVISED_APPROVAL_EXPIRED,
        Boolean(action.spaceId),
        locale,
      );
      this.store.actions.upsertAction("system:delivery", {
        spaceId: action.spaceId,
        checkId: action.checkId,
        environmentId: row.worker_environment_id,
        threadId: row.worker_thread_id,
        source: "engine",
        sourceRef: action.id,
        dedupeKey: "delivery:" + row.id,
        kind: "failed",
        rank: 10,
        ask: copy.ask,
        summary: copy.summary,
        options: copy.options,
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
    });
  }
  private current(row: Delivery, action: Action) {
    if (
      action.status !== "resolved" ||
      fingerprint(action) !== row.decision_digest ||
      (action.spaceId && this.store.getSpace(action.spaceId)?.status !== "active")
    )
      return false;
    if (row.worker_thread_id && row.assignment_revision !== null) {
      const owner = this.store.getThreadAssignment(row.worker_environment_id, row.worker_thread_id);
      if (owner?.spaceId !== action.spaceId || owner.revision !== row.assignment_revision)
        return false;
    }
    return true;
  }
  // A native receipt confirms the response. Only wait for a separate follow-up
  // when this specific command can actually produce a correlated Echo worker report.
  private expectsReport(
    row: Delivery,
    threadId: ThreadId | null,
    assignmentRevision: number | null,
    runId: string | null,
  ) {
    if (!["launch_thread", "answer_request", "send_message"].includes(row.kind)) return false;
    const effect = this.store.actions.getEffect(row.id)?.payload;
    if (!effect) return false;
    if (effect.kind === "launch_thread" && effect.purpose === "review") return false;
    if (effect.kind === "send_message" && effect.workerReport !== WORKER_REPORT_SCHEMA_TAG)
      return false;
    if (
      effect.kind === "answer_request" &&
      (!runId || effect.decision === "reject" || effect.decision === "cancel")
    )
      return false;
    const environmentId = row.worker_environment_id;
    if (!threadId || assignmentRevision === null) return false;
    const spaceId = this.store.actions.getAction(row.action_id)?.spaceId;
    if (
      !spaceId ||
      this.db
        .prepare("SELECT 1 FROM active_review WHERE environment_id=? AND thread_id=?")
        .get(environmentId, threadId)
    )
      return false;
    const worker = this.store.getManagedThread(environmentId, threadId);
    if (worker?.managed && worker.spaceId === spaceId) return worker.purpose !== "review";
    return this.store.goals.listOwnedWorkLinks(environmentId, threadId, true).length > 0;
  }
  private accepted(row: Delivery) {
    const receipt = this.db
      .prepare("SELECT * FROM worker_command_receipt WHERE effect_id=?")
      .get(row.id) as
      | {
          thread_id: ThreadId | null;
          run_id: string | null;
          assignment_revision: number | null;
        }
      | undefined;
    const threadId = receipt?.thread_id ?? row.worker_thread_id;
    const revision = row.assignment_revision ?? receipt?.assignment_revision ?? null;
    // Never fall back to the request's prior run_id on answer_request: message-mode
    // replies either start a new run (in receipt.run_id) or steer an active one.
    const observed = receipt?.run_id ?? null;
    const state = this.expectsReport(row, threadId, revision, observed) ? "waiting" : "completed";
    this.db
      .prepare(
        `UPDATE action_delivery SET state=?,worker_thread_id=?,assignment_revision=coalesce(assignment_revision,?),observed_run_id=?,updated_at=?,failure=NULL WHERE id=? AND state=?`,
      )
      .run(state, threadId, revision, observed, nowIso(), row.id, row.state);
  }
  recovered(id: EffectId) {
    const row = this.db
      .prepare("SELECT * FROM action_delivery WHERE id=? AND state='needs_attention'")
      .get(id) as unknown as Delivery | undefined;
    if (!row) return;
    this.accepted(row);
    const notice = this.store.actions.findActionByDedupeKey("delivery:" + id);
    if (
      notice?.source === "engine" &&
      notice.sourceRef === row.action_id &&
      (notice.status === "open" || notice.status === "snoozed")
    ) {
      this.store.actions.updateAction(
        "system:delivery",
        {
          ...notice,
          status: "resolved",
          resolvedBy: "external",
          snoozedUntil: null,
          resolvedAt: nowIso(),
          resolution: {
            note:
              resolveServerActionLocale(this.store, {
                spaceId: notice.spaceId,
                fallbackAction: notice,
              }) === "fr"
                ? "Le worker a confirmé la réception de la commande initiale."
                : "The worker confirmed receipt of the original command.",
          },
        },
        "action.resolved",
      );
    }
  }
  async dispatch(id: EffectId, recover = false) {
    const pauseId = this.store.automationPause;
    if (pauseId && (recover || this.store.automationDispatches.stopping)) return;
    const row = this.db.prepare("SELECT * FROM action_delivery WHERE id=?").get(id) as unknown as
      | Delivery
      | undefined;
    if (!row || row.state !== "saved") return;
    try {
      const effect = this.store.actions.getEffect(id);
      const action = this.store.actions.getAction(row.action_id);
      if (pauseId && (!effect || !isUserDenial(action, effect.payload))) return;
      if (
        !action ||
        !effect ||
        !this.current(row, action) ||
        effect.payloadDigest !== row.payload_digest ||
        effect.status !== "planned"
      ) {
        this.attention(row, "The original permission or worker changed.");
        return;
      }
      if (
        effect.payload.kind === "launch_thread" &&
        effect.payload.supervisedAssistance &&
        (recover || epochMillis() - Date.parse(row.updated_at) > 300_000)
      ) {
        this.attention(row, "Supervised assistance requires fresh permission.");
        return;
      }
      const payload = effect.payload;
      if (payload.kind === "answer_request") {
        const live = await this.gateway.pollShellDelta(
          payload.environmentId,
          0,
          undefined,
          payload.threadId,
        );
        const worker = live.threads.find(
          (t) => t.threadId === payload.threadId && t.environmentId === payload.environmentId,
        );
        const request = worker?.pendingRequests.find((candidate) =>
          stillOffered(candidate, payload, action),
        );
        if (
          !worker ||
          !request ||
          (row.run_id !== null && (request.runId ?? worker.latestRunId) !== row.run_id) ||
          !this.current(row, this.store.actions.getAction(row.action_id) ?? action)
        ) {
          this.attention(row, "The worker’s request changed or is no longer waiting.");
          return;
        }
      }
      const currentPause = this.store.automationPause;
      if (
        (currentPause && (currentPause !== pauseId || this.store.automationDispatches.stopping)) ||
        !this.update(row, "sending")
      )
        return;
      row.state = "sending";
      const result = await this.executor.dispatchPlannedEffect(row.actor, effect, action.spaceId);
      if (!this.db.isOpen) return;
      if (result.effect.status === "done") this.accepted(row);
      else if (result.effect.status === "planned") {
        this.update(row, "saved");
        if (!this.store.automationPause) void this.dispatch(row.id);
      } else if (
        payload.kind === "launch_thread" &&
        payload.checkoutDigest &&
        result.error === CHECKOUT_CHANGED
      ) {
        this.attention(row, CHECKOUT_CHANGED);
      } else if (
        payload.kind === "launch_thread" &&
        payload.supervisedAssistance &&
        (result.error === SUPERVISED_BROWSER_UNAVAILABLE ||
          result.error === SUPERVISED_APPROVAL_EXPIRED)
      ) {
        this.attention(row, result.error);
      } else if (result.notSent) {
        // A transport failure can release the reservation only while the same
        // approval still owns the original task. A rejected pre-send guard
        // often means that task moved while the connection was opening.
        const current = this.store.actions.getAction(row.action_id);
        let retryable = false;
        try {
          retryable = Boolean(
            current &&
            this.current(row, current) &&
            this.executor.workerApproval(current, row.payload_digest, row.id),
          );
        } catch {
          // A stale or ambiguous source cannot authorize a replacement.
        }
        if (!retryable) {
          this.attention(row, "The original permission or worker changed.");
          return;
        }
        this.attention(
          row,
          "The command could not be sent. Check the connection and request a new approval.",
          true,
        );
      } else this.attention(row, "The worker didn’t confirm receipt.");
    } catch {
      this.attention(row, "Delivery could not be confirmed.");
    }
  }
  resume() {
    this.reportRecoveryStartedAt = epochMillis();
    this.db.prepare("UPDATE action_delivery SET updated_at=? WHERE state='saved'").run(nowIso());
    for (const row of this.db.prepare("SELECT id FROM action_delivery WHERE state='saved'").all())
      void this.dispatch(row.id as EffectId, true);
  }
  reconcile(startup = false, settled?: { environmentId: EnvironmentId; threadId: ThreadId }) {
    const now = epochMillis();
    if (startup) this.reportRecoveryStartedAt = now;
    const deadline = isoAt(now - DELIVERY_TIMEOUT_MS);
    // At startup the mirror is empty. A scoped settlement can also be the
    // first of several reports in a single history page. Consume exact results
    // immediately, but only the periodic sweep may declare a report missing.
    // Give recovery a bounded window without rewriting receipt timestamps.
    const checkMissingReports =
      !settled &&
      !this.store.automationPause &&
      now - this.reportRecoveryStartedAt >= DELIVERY_TIMEOUT_MS;
    const rows = settled
      ? this.db
          .prepare(
            "SELECT * FROM action_delivery WHERE state='waiting' AND worker_environment_id=? AND worker_thread_id=?",
          )
          .all(settled.environmentId, settled.threadId)
      : this.db
          .prepare("SELECT * FROM action_delivery WHERE state IN ('saved','sending','waiting')")
          .all();
    for (const row of rows as unknown as Delivery[]) {
      if (row.state === "saved") {
        if (this.store.automationPause) continue;
        if (startup) void this.dispatch(row.id, true);
        else if (row.updated_at < deadline) this.attention(row, "Validation timed out.");
        continue;
      }
      if (row.state === "sending") {
        if (this.store.actions.getEffect(row.id)?.status === "done") this.accepted(row);
        else if (startup || row.updated_at < deadline)
          this.attention(row, "The command may already have run.");
        continue;
      }
      const action = this.store.actions.getAction(row.action_id);
      if (!action || !this.current(row, action)) {
        this.update(row, "retired");
        continue;
      }
      if (
        !this.expectsReport(row, row.worker_thread_id, row.assignment_revision, row.observed_run_id)
      ) {
        this.update(row, "completed");
        continue;
      }
      if (row.observed_run_id) {
        const result = this.db
          .prepare(
            "SELECT report_json FROM worker_result WHERE environment_id=? AND thread_id=? AND run_id=? AND assignment_revision=?",
          )
          .get(
            row.worker_environment_id,
            row.worker_thread_id,
            row.observed_run_id,
            row.assignment_revision,
          );
        if (result) {
          const report = JSON.parse(String(result.report_json));
          if (
            report.nativeStatus === "completed" &&
            report.outcome !== "cancelled" &&
            report.outcome !== "failed"
          )
            this.update(row, "completed");
          else if (report.outcome === "cancelled") this.update(row, "stopped");
          else this.attention(row, "The worker stopped before finishing the follow-up.");
          continue;
        }
      }
      if (checkMissingReports && row.updated_at < deadline) {
        // Stock workers can acknowledge only a sequence number. The matching
        // run ID may arrive at settlement, including after a long queue.
        const activity = row.worker_thread_id
          ? this.mirror.observedThreadActivity(
              row.worker_environment_id,
              row.worker_thread_id,
              row.observed_run_id,
            )
          : "unavailable";
        if (activity === "busy") continue;
        this.attention(
          row,
          activity === "unavailable"
            ? "The worker accepted your answer, but Echo can’t check the thread right now."
            : "The worker accepted your answer, but Echo hasn’t received its follow-up.",
        );
      }
    }
  }
}
