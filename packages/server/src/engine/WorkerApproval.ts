import {
  EchoRpcError,
  type Action,
  type ActionId,
  type EffectId,
  type SpaceId,
} from "@echo/contracts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { canonicalJson, sha256Hex } from "../recordIdentity.ts";
import { nowIso } from "../time.ts";
import type { WorkerInbox } from "./WorkerInbox.ts";

interface Operation {
  id: EffectId;
  effect_id: EffectId;
  space_id: SpaceId;
  result_id: string | null;
  item_id: string | null;
  owner_revision: number | null;
  prior_run_id: string | null;
}

// The operation ID is also the ID of the immutable gate proposal. Only
// effect_id advances, once, to the effect reserved by the user's decision.
function approvalKey(op: Operation) {
  return (
    (op.result_id ? "effect:operation:task:" : "effect:operation:") +
    sha256Hex(
      canonicalJson([
        op.id,
        op.space_id,
        op.result_id,
        op.item_id,
        op.owner_revision,
        op.prior_run_id,
      ]),
    )
  );
}

export function workerApprovalKey(store: OrchestrationStore, id: EffectId) {
  const op = store.database.db
    .prepare("SELECT * FROM worker_operation WHERE id=?")
    .get(id) as unknown as Operation | undefined;
  return op && approvalKey(op);
}

// Scope shown to a reviewer comes from the original proposal and its
// reservation. The Action snapshot never carries a report title or task text.
export function workerApprovalTask(store: OrchestrationStore, action: Action) {
  if (action.source !== "orchestrator" || !action.dedupeKey.startsWith("effect:operation:task:"))
    return null;
  const op = store.database.db
    .prepare(`SELECT o.* FROM worker_operation o JOIN effect_row e ON e.id=o.id
      WHERE o.id=? AND e.action_id=? AND e.gate_verdict='ask' AND e.payload_digest=?`)
    .get(action.sourceRef, action.id, action.payloadDigest) as unknown as Operation | undefined;
  return op && op.space_id === action.spaceId && approvalKey(op) === action.dedupeKey ? op : null;
}

function changed(): never {
  throw new EchoRpcError({
    code: "conflict",
    reason:
      "This approval no longer identifies one current worker request. Review the original task before continuing.",
  });
}

// Before schema 23 a single Action could represent several unrelated plans.
// Neither the last sourceRef nor a single surviving proposal proves consent.
// A negative decision can retire the entire set only when every plan was
// stopped at the gate and no delivery or execution was ever reserved.
type Journal = Pick<OrchestrationStore, "database">;
function approvalStatus(store: Journal, actionId: string) {
  const row = store.database.db
    .prepare(`SELECT count(*) AS plans, count(o.id) AS operations,
      count(CASE WHEN e.gate_verdict='ask' AND e.status='planned' AND e.attempts=0
        AND e.finished_at IS NULL AND e.t3_command_id='echo:' || e.id
        AND e.payload_digest=a.payload_digest AND (e.space_id IS NULL OR e.space_id=a.space_id)
        AND o.space_id=a.space_id AND o.id=o.effect_id AND o.state IN ('running','needs_approval')
        AND r.effect_id IS NULL AND d.id IS NULL THEN 1 END) AS unsent
    FROM action a JOIN effect_row e ON e.action_id=a.id
    LEFT JOIN worker_operation o ON o.id=e.id
    LEFT JOIN worker_command_receipt r ON r.effect_id=e.id
    LEFT JOIN action_delivery d ON d.action_id=a.id
    WHERE a.id=? AND a.source='orchestrator'
      AND a.dedupe_key GLOB 'effect:*'`)
    .get(actionId);
  if (!row?.operations) return null;
  return row.plans === row.unsent ? "unsent" : "uncertain";
}

export function legacyApprovalProblem(store: OrchestrationStore, actionId: string) {
  const status = approvalStatus(store, actionId);
  if (!status) return null;
  return status === "unsent"
    ? "This older approval cannot verify the original scope. Dismiss it, then review each task and request a new approval for any work still needed."
    : "This older approval may already have reached a worker. Check its delivery and worker history before making any new request.";
}

export function recoverDeclinedApprovals(store: OrchestrationStore) {
  const declined = store.database.db
    .prepare(`SELECT DISTINCT a.id FROM worker_operation o
    JOIN effect_row e ON e.id=o.id JOIN action a ON a.id=e.action_id
    WHERE o.state IN ('running','needs_approval') AND a.source='orchestrator'
      AND a.status IN ('dismissed','resolved','expired') AND a.dedupe_key GLOB 'effect:*'`)
    .all();
  for (const row of declined) {
    const action = store.actions.getAction(row.id as ActionId);
    if (action) syncUnsentApproval(store, action);
  }
}

// Never adopt a historical approval by following its mutable sourceRef.
// Older content-based approvals could cover several independent requests.
export function checkWorkerApproval(
  store: OrchestrationStore,
  action: Action,
  payloadDigest: string,
  source: WorkerInbox["operationSource"] | undefined,
  deliveryId?: EffectId,
) {
  if (action.source !== "orchestrator" || !action.dedupeKey.startsWith("effect:")) return;
  if (!action.dedupeKey.startsWith("effect:operation:")) {
    const reason = legacyApprovalProblem(store, action.id);
    if (reason) throw new EchoRpcError({ code: "conflict", reason });
    // Review loop proposals have their own journal.
    return;
  }
  const rows = store.database.db
    .prepare(`SELECT o.*,e.payload_digest FROM effect_row e
    JOIN worker_operation o ON o.id=e.id
    WHERE e.action_id=? AND e.gate_verdict='ask' AND e.status='planned' LIMIT 2`)
    .all(action.id) as unknown as (Operation & { payload_digest: string })[];
  const op = rows[0];
  if (
    !op ||
    rows.length !== 1 ||
    action.dedupeKey !== approvalKey(op) ||
    op.space_id !== action.spaceId ||
    op.id !== action.sourceRef ||
    op.effect_id !== (deliveryId ?? op.id) ||
    op.payload_digest !== payloadDigest ||
    action.payloadDigest !== payloadDigest ||
    action.status !== "resolved" ||
    action.resolvedBy !== "user" ||
    action.resolution?.optionId !== "approve"
  )
    changed();
  if (op.result_id !== null) {
    try {
      const current = op.item_id && source?.(op.space_id, op.result_id, op.item_id, action.id);
      if (
        !current ||
        current.ownerRevision !== op.owner_revision ||
        current.runId !== op.prior_run_id
      )
        changed();
    } catch {
      changed();
    }
  }
  return op.id;
}

// These updates share the transaction that reserves the delivery, commits
// the native receipt or declares an uncertain delivery. They never dispatch.
export function linkWorkerApproval(
  store: OrchestrationStore,
  action: Action,
  operationId: EffectId,
  effectId: EffectId,
) {
  const receipt = {
    outcome: "queued",
    operationId,
    effectId,
    actionId: action.id,
    reason: "Approval saved. Wait for the worker receipt before accounting for this operation.",
  };
  if (
    !store.database.db
      .prepare(`UPDATE worker_operation
    SET effect_id=?,state='queued',response_json=?,finished_at=?
    WHERE id=? AND effect_id=id AND state IN ('running','needs_approval')`)
      .run(effectId, JSON.stringify(receipt), nowIso(), operationId).changes
  )
    changed();
}

export function finishWorkerApproval(
  store: OrchestrationStore,
  effectId: EffectId,
  outcome: "executed" | "unknown" | "refused",
) {
  const reason =
    outcome === "executed"
      ? "The worker accepted the approved command."
      : outcome === "refused"
        ? "The approved command did not reach the worker. Correct the connection and request a new approval."
        : "Delivery is uncertain. Inspect the original request without repeating the command.";
  store.database.db
    .prepare(`UPDATE worker_operation
    SET state=?, response_json=json_set(response_json,'$.outcome',?,'$.reason',?),finished_at=?
    WHERE effect_id=? AND id<>effect_id AND state='queued'`)
    .run(outcome, outcome, reason, nowIso(), effectId);
}

export function syncUnsentApproval(store: Journal, action: Action) {
  if (action.source !== "orchestrator" || !action.dedupeKey.startsWith("effect:")) return;
  const expired = action.status === "expired";
  if (
    !expired &&
    !(
      action.resolvedBy === "user" &&
      (action.status === "dismissed" ||
        (action.status === "resolved" && action.resolution?.optionId === "dismiss"))
    )
  )
    return;
  if (approvalStatus(store, action.id) !== "unsent") return;
  const legacy = !action.dedupeKey.startsWith("effect:operation:");
  const state = expired || legacy ? "refused" : "declined";
  const reason = expired
    ? "This approval expired before dispatch. Check that the target still exists before making a new request."
    : legacy
      ? "The user dismissed this older approval without sending a command. Do not retry. If the task is still needed, review it and use a new idempotency key."
      : "The user did not approve this request.";
  // The client may respond to action.created before the original MCP call
  // returns. Complete its receipt here so a late finish cannot overwrite it.
  store.database.db
    .prepare(`UPDATE worker_operation
    SET state=?,finished_at=coalesce(finished_at,?),response_json=json_object(
      'outcome',?,'operationId',id,'effectId',id,'actionId',?,'reason',?)
    WHERE effect_id=id AND state IN ('running','needs_approval') AND id IN (
      SELECT id FROM effect_row WHERE action_id=? AND gate_verdict='ask')`)
    .run(state, nowIso(), state, action.id, reason, action.id);
}
