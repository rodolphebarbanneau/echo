import type {
  Action,
  ActionId,
  EffectId,
  EffectPayload,
  EnvironmentId,
  ThreadId,
} from "@echo/contracts";
import { canonicalJson, sha256Hex } from "../recordIdentity.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import type { EffectExecutor } from "./EffectExecutor.ts";
import type { FleetMirror } from "../fleet/FleetMirror.ts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import { epochMillis, isoAt, nowIso } from "../time.ts";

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
  observed_run_id: string | null;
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
export class DecisionDelivery {
  private readonly store: OrchestrationStore;
  private readonly executor: EffectExecutor;
  private readonly mirror: FleetMirror;
  private readonly gateway: T3Gateway;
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
      throw new Error("The worker moved. Refresh the decision.");
    if (
      payload.kind === "answer_request" &&
      shell?.pendingRequestsComplete &&
      !shell.pendingRequests.some(
        (p) =>
          p.requestId === payload.requestId &&
          p.source === payload.source &&
          !p.incomplete &&
          !p.userOnly &&
          !p.nativeOnly,
      )
    )
      throw new Error("This request is no longer waiting.");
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
        shell?.latestRunId ?? null,
        payload.kind,
        nowIso(),
        nowIso(),
        payload.environmentId,
        threadId ?? null,
      );
    return id;
  }
  private update(row: Delivery, state: string, reason: string | null = null) {
    return this.db
      .prepare("UPDATE action_delivery SET state=?,updated_at=?,failure=? WHERE id=? AND state=?")
      .run(state, nowIso(), reason, row.id, row.state).changes;
  }
  private attention(row: Delivery, cause: string) {
    if (!this.db.isOpen) return;
    this.store.atomic(() => {
      if (!this.update(row, "needs_attention", cause)) return;
      const action = this.store.actions.getAction(row.action_id);
      if (!action || !this.current(row, action)) return;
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
        ask: "Check delivery of your answer",
        summary:
          "Your answer was saved. " +
          cause +
          " Check the original request before trying again. Echo will not repeat the operation automatically.",
        options: [
          ...(action.spaceId
            ? [{ id: "inspect_delivery", label: "Ask the Orchestrator to check the outcome" }]
            : []),
          { id: "dismiss", label: "I’ll check it myself" },
        ],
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
  private accepted(row: Delivery) {
    const receipt = this.db
      .prepare("SELECT * FROM worker_command_receipt WHERE effect_id=?")
      .get(row.id);
    if (!["launch_thread", "answer_request", "send_message"].includes(row.kind)) {
      this.update(row, "completed");
      return;
    }
    const threadId = (receipt?.thread_id as ThreadId | undefined) ?? row.worker_thread_id;
    const revision = receipt?.assignment_revision;
    this.db
      .prepare(
        `UPDATE action_delivery SET state='waiting',worker_thread_id=?,assignment_revision=coalesce(assignment_revision,?),observed_run_id=?,updated_at=? WHERE id=? AND state=?`,
      )
      .run(
        threadId,
        revision ?? null,
        receipt?.run_id ?? (row.kind === "answer_request" ? row.run_id : null),
        nowIso(),
        row.id,
        row.state,
      );
  }
  async dispatch(id: EffectId, recover = false) {
    const row = this.db.prepare("SELECT * FROM action_delivery WHERE id=?").get(id) as unknown as
      | Delivery
      | undefined;
    if (!row || row.state !== "saved") return;
    try {
      const effect = this.store.actions.getEffect(id);
      const action = this.store.actions.getAction(row.action_id);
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
      if (payload.kind === "answer_request" && row.run_id) {
        const live = await this.gateway.pollShellDelta(
          payload.environmentId,
          0,
          undefined,
          payload.threadId,
        );
        const worker = live.threads.find(
          (t) => t.threadId === payload.threadId && t.environmentId === payload.environmentId,
        );
        if (
          !worker ||
          worker.latestRunId !== row.run_id ||
          !worker.pendingRequests.some(
            (p) =>
              p.requestId === payload.requestId &&
              p.source === payload.source &&
              !p.incomplete &&
              !p.userOnly &&
              !p.nativeOnly,
          ) ||
          !this.current(row, this.store.actions.getAction(row.action_id) ?? action)
        ) {
          this.attention(row, "The worker is no longer waiting for that request.");
          return;
        }
      }
      if (!this.update(row, "sending")) return;
      row.state = "sending";
      const result = await this.executor.dispatchPlannedEffect(row.actor, effect, action.spaceId);
      if (!this.db.isOpen) return;
      if (result.effect.status === "done") this.accepted(row);
      else this.attention(row, "The machine did not confirm delivery.");
    } catch {
      this.attention(row, "Delivery could not be confirmed.");
    }
  }
  reconcile(startup = false) {
    const deadline = isoAt(epochMillis() - 15 * 60_000);
    for (const row of this.db
      .prepare("SELECT * FROM action_delivery WHERE state IN ('saved','sending','waiting')")
      .all() as unknown as Delivery[]) {
      if (row.state === "saved") {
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
      if (row.updated_at < deadline)
        this.attention(row, "No matching worker result arrived within 15 minutes.");
    }
  }
}
