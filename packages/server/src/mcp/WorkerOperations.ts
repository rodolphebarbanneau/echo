// oxlint-disable effecttsgo/global-timers -- Short foreground deadline for a durable operation.
import type {
  ActionId,
  EffectId,
  EnvironmentId,
  ProjectId,
  RunId,
  SpaceId,
  ThreadId,
  WakeId,
} from "@echo/contracts";
import { launchCheckOperation } from "@echo/contracts";
import {
  legacyApprovalProblem,
  recoverDeclinedApprovals,
  workerApprovalKey,
} from "../engine/WorkerApproval.ts";
import type { WakeDispatcher } from "../engine/WakeDispatcher.ts";
import type { EffectExecutor } from "../engine/EffectExecutor.ts";
import { newId, sha256Hex } from "../recordIdentity.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { redactCredentials } from "../redaction.ts";
import { nowIso } from "../time.ts";

export async function boundedWorkerRead<T>(request: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error("Worker evidence timed out. Use the saved report or defer verification."),
            ),
          5000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const operations = new Set([
  "echo_launch_thread",
  "echo_send_message",
  "echo_archive_thread",
  "echo_answer_input",
  "echo_publish_branch",
  "echo_merge_pr",
  "echo_open_pr",
]);
export const isWorkerOperation = (name: string) => operations.has(name);

function queuedReceipt(id: EffectId) {
  return {
    outcome: "queued",
    operationId: id,
    effectId: id,
    reason: "Execution is pending. Return now. Echo will report the outcome.",
  };
}

// Reads and idempotent retries must report the same outcome, including after
// a decision has advanced the operation to a different execution effect.
export function readWorkerOperation(store: OrchestrationStore, spaceId: SpaceId, id: string) {
  const row = store.database.db
    .prepare(`SELECT o.id,o.effect_id,o.state,o.response_json,
      o.result_id,o.owner_revision,r.environment_id,r.thread_id,r.run_id,
      json_extract(r.report_json,'$.projectId') AS project_id,
      a.id AS action_id,a.source,a.status,a.dedupe_key,a.source_ref
    FROM worker_operation o
    LEFT JOIN worker_result r ON r.id=o.result_id AND r.space_id=o.space_id
      AND r.assignment_revision=o.owner_revision AND r.run_id=o.prior_run_id
    LEFT JOIN effect_row proposal ON proposal.id=o.id
    LEFT JOIN action a ON a.space_id=o.space_id AND a.id=CASE
      WHEN o.state='needs_project' AND json_valid(o.response_json) THEN json_extract(o.response_json,'$.actionId')
      ELSE proposal.action_id END
    WHERE (o.id=? OR o.effect_id=?) AND o.space_id=?`)
    .get(id, id, spaceId);
  if (!row) return null;
  if (row.result_id) {
    const owner =
      row.thread_id &&
      store.getThreadAssignment(row.environment_id as EnvironmentId, row.thread_id as ThreadId);
    if (
      !owner ||
      owner.spaceId !== spaceId ||
      owner.revision !== row.owner_revision ||
      !store.workerCapture.ownsReport(
        owner,
        row.run_id as RunId,
        (row.project_id ?? undefined) as ProjectId | undefined,
      )
    )
      return null;
  }
  const stale =
    row.state === "needs_project"
      ? (row.status !== "open" && row.status !== "snoozed") ||
        row.source !== "engine" ||
        row.source_ref !== row.id ||
        row.dedupe_key !== "launch-picker:" + row.id
      : row.state === "needs_approval" &&
        ((row.status !== "open" && row.status !== "snoozed") ||
          (row.source === "orchestrator" &&
            (row.source_ref !== row.id ||
              row.dedupe_key !== workerApprovalKey(store, row.id as EffectId))));
  const legacy =
    stale &&
    row.source === "orchestrator" &&
    typeof row.action_id === "string" &&
    !String(row.dedupe_key).startsWith("effect:operation:")
      ? legacyApprovalProblem(store, row.action_id)
      : null;
  const result = stale
    ? {
        outcome: "unknown",
        operationId: row.id,
        ...(legacy && { actionId: row.action_id }),
        reason:
          legacy ??
          "This decision cannot be attributed to one current request. Review its history before continuing.",
      }
    : row.response_json
      ? JSON.parse(String(row.response_json))
      : null;
  const state = stale ? "unknown" : row.state;
  // Older databases saved the original acceptance even after the exact
  // delegated run failed or was cancelled.
  if ((state === "worker_failed" || state === "worker_stopped") && result?.outcome === "executed") {
    result.outcome = state;
    result.reason =
      state === "worker_stopped" ? "The delegated run was cancelled." : "The delegated run failed.";
  }
  const summary = {
    operationId: row.id,
    state,
    effectId: row.effect_id,
    ...((!stale || legacy) && row.action_id ? { actionId: row.action_id } : {}),
  };
  return { state, result, summary };
}

// The operation and initial effect use the same opaque ID. A pending Project
// picker keeps its normalized request privately until selection or cancellation.
export class WorkerOperations {
  private readonly store: OrchestrationStore;
  private readonly dispatcher: WakeDispatcher;
  private readonly executor: EffectExecutor;
  private readonly checking = new Map<EffectId, Promise<boolean>>();
  private lastAttempt = 0;
  constructor(store: OrchestrationStore, dispatcher: WakeDispatcher, executor: EffectExecutor) {
    this.store = store;
    this.dispatcher = dispatcher;
    this.executor = executor;
  }

  /** All recovery routes join the same destination read. Failure or missing
   * evidence keeps the original reservation in place, including across keys. */
  async reconcile(spaceId: SpaceId, id: string) {
    const operation = readWorkerOperation(this.store, spaceId, id);
    if (operation?.state !== "unknown") return false;
    const effectId = operation.summary.effectId as EffectId;
    const prior = this.checking.get(effectId);
    if (prior) return prior;
    const task = this.executor
      .reconcileWorkerCommand(
        spaceId,
        effectId,
        () => readWorkerOperation(this.store, spaceId, id)?.state === "unknown",
      )
      .then((accepted) => {
        if (accepted)
          this.dispatcher.enqueueWake({
            spaceId,
            reason:
              "The worker confirmed the original command. Inspect echo_read_operation with operationId " +
              String(operation.summary.operationId) +
              ". Do not duplicate work.",
          });
        return accepted;
      })
      .catch(() => false);
    this.checking.set(effectId, task);
    try {
      return await task;
    } finally {
      this.checking.delete(effectId);
    }
  }

  reconcileOutstanding() {
    if (this.store.automationPause) return;
    // Walk the journal in bounded batches. An offline worker cannot starve
    // later recoveries, including after a long shutdown.
    const attempts = this.store.database.db
      .prepare(`SELECT o.id,o.space_id,a.rowid AS cursor
      FROM worker_dispatch_attempt a JOIN worker_operation o ON o.effect_id=a.effect_id
      WHERE o.state='unknown' AND a.rowid>?
      ORDER BY a.rowid LIMIT 8`)
      .all(this.lastAttempt);
    this.lastAttempt = attempts.length === 8 ? Number(attempts.at(-1)?.cursor) : 0;
    for (const row of attempts) void this.reconcile(row.space_id as SpaceId, String(row.id));
  }

  // The executor journals an effect before contacting a worker. Also keep
  // any approval or acceptance receipt if a later local write was interrupted.
  private releaseUncommitted(
    spaceId: SpaceId,
    id: EffectId,
    state: "running" | "failed" | "interrupted" | "refused",
  ) {
    // The only releasable automatic plan is one paused before dispatch.
    // Never infer that a command was unsent just because its receipt is absent.
    const db = this.store.database.db;
    return this.store.atomic(() => {
      const refusal =
        state === "refused"
          ? db
              .prepare(
                "SELECT json_extract(response_json,'$.actionId') as guide FROM worker_operation WHERE id=? AND space_id=?",
              )
              .get(id, spaceId)
          : null;
      const released = db
        .prepare(`DELETE FROM worker_operation
        WHERE id=? AND space_id=? AND state=? AND effect_id=id
          AND (state<>'refused' OR (tool='echo_launch_thread' AND result_id IS NOT NULL
            AND json_extract(response_json,'$.blocker') IN
              ('no_member','not_member','offline','access','source_control','unverified','repository','limit')
            AND NOT EXISTS (SELECT 1 FROM effect_row WHERE id=worker_operation.id)))
          AND NOT EXISTS (SELECT 1 FROM effect_row WHERE id=worker_operation.effect_id
            AND NOT (space_id IS worker_operation.space_id AND t3_command_id='echo:' || id
              AND status='planned' AND attempts=0 AND gate_verdict='allow'
              AND action_id IS NULL AND finished_at IS NULL))
          AND NOT EXISTS (SELECT 1 FROM worker_command_receipt WHERE effect_id=worker_operation.effect_id)
          AND NOT EXISTS (SELECT 1 FROM action WHERE source='orchestrator' AND source_ref=worker_operation.effect_id)
          AND NOT EXISTS (SELECT 1 FROM action WHERE dedupe_key='launch-picker:' || worker_operation.id)`)
        .run(id, spaceId, state);
      if (!released.changes) return false;
      if (typeof refusal?.guide === "string") {
        const guide = this.store.actions.getAction(refusal.guide as ActionId);
        if (
          guide &&
          launchCheckOperation(guide) === id &&
          (guide.status === "open" || guide.status === "snoozed")
        ) {
          this.store.actions.updateAction(
            "system:worker_target",
            { ...guide, status: "expired", resolvedAt: nowIso(), snoozedUntil: null },
            "action.expired",
          );
        }
      }
      db.prepare("DELETE FROM effect_row WHERE id=?").run(id);
      return true;
    });
  }

  // A committed selection is history, even if the host stopped before the
  // executor journaled its first attempt. Keep the key and picker immutable.
  // Only release the task for a *new* request when dispatch was impossible.
  private retireUnsentPickers(id: EffectId | null = null) {
    return this.store.atomic(() => {
      const rows = this.store.database.db
        .prepare(`UPDATE worker_operation AS o
        SET state='refused',finished_at=?,response_json=json_object(
          'outcome','refused','blocker','unsent','operationId',o.id,'reason',?)
        WHERE (? IS NULL OR o.id=?) AND o.tool='echo_launch_thread' AND o.effect_id=o.id
          AND o.state IN ('running','interrupted','failed') AND o.project_request_json IS NULL
          AND EXISTS (SELECT 1 FROM action a WHERE a.dedupe_key='launch-picker:' || o.id
            AND a.source='engine' AND a.space_id=o.space_id AND a.source_ref=o.id
            AND a.status='resolved' AND a.resolved_by='user'
            AND json_extract(a.resolution_json,'$.optionId')<>'cancel'
            AND NOT EXISTS (SELECT 1 FROM action_delivery WHERE action_id=a.id))
          AND NOT EXISTS (SELECT 1 FROM effect_row e WHERE e.id=o.id AND NOT (
            e.space_id IS o.space_id AND e.t3_command_id='echo:' || e.id AND e.status='planned'
            AND e.attempts=0 AND e.gate_verdict='allow' AND e.action_id IS NULL AND e.finished_at IS NULL))
          AND NOT EXISTS (SELECT 1 FROM worker_command_receipt WHERE effect_id=o.id)
          AND NOT EXISTS (SELECT 1 FROM action WHERE source='orchestrator' AND source_ref=o.id)
        RETURNING id,space_id`)
        .all(
          nowIso(),
          "Project selection was saved, but the launch stopped before dispatch. Review the current task before making a new request with a fresh idempotency key. Do not retry automatically.",
          id,
          id,
        );
      for (const row of rows)
        this.dispatcher.enqueueWake({
          spaceId: row.space_id as SpaceId,
          reason:
            "Worker launch stopped before dispatch. Inspect echo_read_operation with operationId " +
            String(row.id) +
            ". Do not retry automatically.",
        });
      return rows.length;
    });
  }

  private finish(
    spaceId: SpaceId,
    id: string,
    tool: string,
    state: string,
    result: unknown,
    notify: boolean,
  ) {
    if (!this.store.database.db.isOpen) return;
    return this.store.atomic(() => {
      // Pickers and recoverable preflight refusals commit their own receipts.
      const refused =
        state === "refused" &&
        tool === "echo_launch_thread" &&
        this.store.database.db
          .prepare(`SELECT 1 FROM worker_operation WHERE id=? AND space_id=? AND state='refused'
          AND project_request_json IS NOT NULL AND json_extract(response_json,'$.actionId')=?`)
          .get(id, spaceId, (result as { actionId?: string })?.actionId ?? null);
      // Never overwrite a selection that arrived while the tool was returning.
      const finished =
        state === "needs_project" ||
        refused ||
        this.store.database.db
          .prepare(
            `UPDATE worker_operation SET state=?,response_json=?,finished_at=? WHERE id=? AND finished_at IS NULL`,
          )
          .run(
            state,
            JSON.stringify(result, (_, value: unknown) =>
              typeof value === "string" ? redactCredentials(value) : value,
            ),
            nowIso(),
            id,
          ).changes;
      if (finished && notify)
        this.dispatcher.enqueueWake({
          spaceId,
          reason:
            "Worker operation " +
            tool +
            " " +
            state +
            ". Inspect echo_read_operation with operationId " +
            id +
            ". Do not duplicate work.",
        });
      if (!finished) return readWorkerOperation(this.store, spaceId, id)?.result;
    });
  }

  recover() {
    this.retireUnsentPickers();
    recoverDeclinedApprovals(this.store);
    const rows = this.store.database.db
      .prepare(`SELECT o.id,o.tool,o.space_id,o.state,e.status,e.action_id,e.gate_reason,e.attempts,
        r.effect_id AS receipt, a.status AS decision_status
      FROM worker_operation o LEFT JOIN effect_row e ON e.id=o.effect_id
        LEFT JOIN worker_command_receipt r ON r.effect_id=o.effect_id
        LEFT JOIN action a ON a.id=e.action_id
      WHERE o.finished_at IS NULL`)
      .all();
    for (const row of rows) {
      const open = row.decision_status === "open" || row.decision_status === "snoozed";
      const uncertain = row.receipt || row.attempts || (row.action_id && !open);
      const state =
        row.state === "unknown" || (row.status !== "done" && uncertain)
          ? "unknown"
          : row.status === "done"
            ? "executed"
            : row.status === "planned" && open
              ? "needs_approval"
              : "interrupted";
      this.finish(
        row.space_id as SpaceId,
        String(row.id),
        String(row.tool),
        state,
        {
          outcome: state,
          operationId: row.id,
          effectId: row.id,
          actionId: row.action_id,
          reason:
            state === "unknown"
              ? "The machine may already have accepted this command. Inspect the original target before doing anything else. Do not retry automatically."
              : (row.gate_reason ??
                "No command was authorized. Review the request and retry if appropriate."),
        },
        true,
      );
    }
  }

  async run(
    spaceId: SpaceId,
    tool: string,
    key: string,
    wakeId: WakeId | null,
    execute: (id: EffectId) => Promise<unknown>,
    digest?: string,
    resolveSource?: () => {
      resultId: string;
      itemId: string;
      ownerRevision: number;
      runId: string;
    },
  ) {
    const id = (
      key ? "eff_" + sha256Hex(JSON.stringify([spaceId, tool, key])) : newId("eff")
    ) as EffectId;
    const db = this.store.database.db;
    const receipt = queuedReceipt(id);
    const same = db
      .prepare("SELECT state,request_digest FROM worker_operation WHERE id=? AND space_id=?")
      .get(id, spaceId);
    if (same?.state === "unknown" && same.request_digest === digest)
      await this.reconcile(spaceId, id);
    if (!same && resolveSource) {
      const source = resolveSource();
      const uncertain = db
        .prepare(`SELECT id FROM worker_operation WHERE result_id=? AND item_id=?
        AND space_id=? AND owner_revision=? AND state='unknown' LIMIT 1`)
        .get(source.resultId, source.itemId, spaceId, source.ownerRevision);
      if (uncertain) await this.reconcile(spaceId, String(uncertain.id));
    }
    const replay = this.store.atomic(() => {
      const existing = db
        .prepare(
          "SELECT state,request_digest,response_json FROM worker_operation WHERE id=? AND space_id=?",
        )
        .get(id, spaceId);
      if (existing) {
        // Detached calls expose a queued receipt. Keep the error readable until
        // an explicit retry can atomically replace it with a new reservation.
        const retry =
          (existing.state === "failed" ||
            existing.state === "interrupted" ||
            (existing.state === "refused" &&
              key.startsWith("task:") &&
              existing.request_digest === digest)) &&
          this.releaseUncommitted(spaceId, id, existing.state);
        if (!retry) {
          if (existing.request_digest && existing.request_digest !== digest)
            throw new Error("This idempotency key was already used for a different request.");
          const current = readWorkerOperation(this.store, spaceId, id);
          if (!current) throw new Error("Unknown worker operation.");
          return { value: current.result ?? receipt };
        }
      }
      const source = resolveSource?.();
      if (source) {
        const other = db
          .prepare(`SELECT id FROM worker_operation
         WHERE result_id=? AND item_id=? AND space_id=? AND owner_revision=?
          AND state NOT IN ('failed','refused','worker_failed') LIMIT 1`)
          .get(source.resultId, source.itemId, spaceId, source.ownerRevision);
        if (other)
          throw new Error(
            "This task already has an operation. Check echo_read_operation with operationId " +
              String(other.id) +
              ".",
          );
      }
      db.prepare(
        `INSERT INTO worker_operation(id,space_id,tool,wake_id,created_at,effect_id,state,request_digest,result_id,item_id,owner_revision,prior_run_id)
         VALUES(?,?,?,?,?,?,'running',?,?,?,?,?)`,
      ).run(
        id,
        spaceId,
        tool,
        wakeId,
        nowIso(),
        id,
        digest ?? null,
        source?.resultId ?? null,
        source?.itemId ?? null,
        source?.ownerRevision ?? null,
        source?.runId ?? null,
      );
      if (source)
        this.store.expireSupersededLaunchChecks(
          spaceId,
          source.resultId,
          source.itemId,
          source.ownerRevision,
        );
      return null;
    });
    if (replay) return replay.value;
    return this.executeReserved(spaceId, id, tool, execute, false);
  }

  /** Called after the picker has claimed the original reservation. Always
   * notify the coordinator of the resulting operation, even for a fast launch. */
  resumeLaunch(spaceId: SpaceId, id: EffectId, execute: () => Promise<unknown>) {
    return this.executeReserved(spaceId, id, "echo_launch_thread", execute, true);
  }

  private async executeReserved(
    spaceId: SpaceId,
    id: EffectId,
    tool: string,
    execute: (id: EffectId) => Promise<unknown>,
    detached: boolean,
  ) {
    const db = this.store.database.db;
    const receipt = queuedReceipt(id);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const work = (detached ? execute(id) : Promise.resolve().then(() => execute(id))).then(
      (result) => {
        const state = String((result as { outcome?: string }).outcome ?? "finished");
        return this.finish(spaceId, id, tool, state, result, detached) ?? result;
      },
      (error: unknown) => {
        if (!db.isOpen) return receipt;
        if (detached && tool === "echo_launch_thread" && this.retireUnsentPickers(id))
          return receipt;
        if (!detached && this.releaseUncommitted(spaceId, id, "running")) throw error;

        const effect = db.prepare("SELECT status FROM effect_row WHERE id=?").get(id);
        const uncertain =
          effect?.status === "executing" ||
          effect?.status === "done" ||
          Boolean(db.prepare("SELECT 1 FROM worker_dispatch_attempt WHERE effect_id=?").get(id));
        const state = uncertain ? "unknown" : "failed";
        const reason = error instanceof Error ? error.message : "Worker operation failed.";
        this.finish(
          spaceId,
          id,
          tool,
          state,
          {
            outcome: state,
            operationId: id,
            effectId: id,
            reason: uncertain
              ? reason + " Check the original target before retrying. The command may have run."
              : reason,
          },
          detached,
        );
        if (!detached) throw error;
        return receipt;
      },
    );
    if (detached) return work;
    try {
      return await Promise.race([
        work,
        new Promise<typeof receipt>((resolve) => {
          timer = setTimeout(() => {
            detached = true;
            resolve(receipt);
          }, 150);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}
