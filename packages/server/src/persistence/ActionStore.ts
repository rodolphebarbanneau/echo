import { epochMillis, isoAt, nowIso } from "../time.ts";
import {
  ASSISTANCE_TTL_MS,
  assistanceExpiresAt,
  assistanceWindowClosed,
  formatProviderInputTitle,
  isPublicActionStep,
  isProjectPicker,
  isTargetGuidance,
  launchCheckOperation,
  needsDerivedProviderInputAsk,
} from "@echo/contracts";
import type {
  Action,
  ActionId,
  EchoDeltaEntity,
  SpaceId,
  EffectId,
  EffectRecord,
  EnvironmentId,
  ThreadId,
  ThreadAssignment,
  WakeId,
} from "@echo/contracts";
import { newId, canonicalJson, sha256Hex } from "../recordIdentity.ts";
import { syncUnsentApproval } from "../engine/WorkerApproval.ts";
import { mapAction, mapEffect } from "./rows.ts";
import type { StoreTransactions } from "./StoreTransactions.ts";

// Keep delivery eligibility identical to actionsReopen. In particular, retiring
// the newest delivery must not expose an older operation for the same Action.
const selectActions = `SELECT action.*,
  CASE WHEN status IN ('resolved','dismissed') THEN (
    SELECT CASE WHEN state <> 'retired' THEN id END FROM action_delivery
    WHERE action_id = action.id ORDER BY rowid DESC LIMIT 1
  ) END AS delivery_id FROM action`;

/** Resolution emits its delta before the same transaction reserves delivery.
 * Read the final receipt before commit without creating a second revision. */
export function projectActionDeliveries(
  database: StoreTransactions["database"],
  changes: EchoDeltaEntity[],
): void {
  for (const [index, change] of changes.entries()) {
    if (change.kind !== "action") continue;
    const action = change.value;
    const closed = action.status === "resolved" || action.status === "dismissed";
    if (!closed && !action.deliveryId) continue;
    const receipt = closed
      ? database.db
          .prepare(`SELECT delivery_id FROM (${selectActions}) WHERE id = ?`)
          .get(action.id)?.delivery_id
      : null;
    if (typeof receipt === "string") {
      changes[index] = { kind: "action", value: { ...action, deliveryId: receipt } };
    } else if (action.deliveryId) {
      const value = { ...action };
      delete value.deliveryId;
      changes[index] = { kind: "action", value };
    }
  }
}

export class ActionStore {
  private readonly transactions: StoreTransactions;

  constructor(transactions: StoreTransactions) {
    this.transactions = transactions;
  }

  private get db() {
    return this.transactions.database.db;
  }

  expireActionInTx(dedupeKey: string, emit: (delta: EchoDeltaEntity) => void): void {
    const action = this.findActionByDedupeKey(dedupeKey);
    if (!action || (action.status !== "open" && action.status !== "snoozed")) return;
    const expired: Action = {
      ...action,
      ...(assistanceExpiresAt(action) !== null ? { options: [] } : {}),
      status: "expired",
      snoozedUntil: null,
      resolvedAt: nowIso(),
    };
    this.saveActionRow(expired);
    if (isProjectPicker(expired)) {
      this.db
        .prepare(`UPDATE worker_operation SET state='refused', project_request_json=NULL,
        response_json=json_object('outcome','refused','operationId',id,'reason',?), finished_at=?
        WHERE id=? AND space_id=? AND state='needs_project' AND json_extract(response_json,'$.actionId')=?`)
        .run(
          "The original task or linked Projects changed. Nothing was launched. Review the current Space before making a new request.",
          expired.resolvedAt,
          expired.sourceRef,
          expired.spaceId,
          expired.id,
        );
    }
    syncUnsentApproval(this.transactions, expired);
    emit({ kind: "action", value: expired });
  }

  /** Older approvals omitted the provider identity. A client can still have
   * the old form open, so give the newly projected card a fresh decision ID.
   * Keep the original request key on the card that native resolution closes. */
  refreshNativeApproval(
    previousId: string,
    input: Omit<Action, "id" | "createdAt" | "payloadDigest">,
  ): Action | null {
    const old = this.findActionByDedupeKey(input.dedupeKey);
    if (
      !old ||
      old.id !== previousId ||
      old.kind !== "approval" ||
      old.source !== input.source ||
      old.sourceRef !== input.sourceRef ||
      old.environmentId !== input.environmentId ||
      old.threadId !== input.threadId ||
      old.spaceId !== input.spaceId ||
      old.steps.length ||
      (old.status !== "open" && old.status !== "snoozed")
    )
      return null;
    const actor = "system:action_factory";
    return this.transactions.atomic(() => {
      const dedupeKey = "retired-approval:" + old.id;
      this.db.prepare("UPDATE action SET dedupe_key=? WHERE id=?").run(dedupeKey, old.id);
      this.updateAction(actor, {
        ...old,
        dedupeKey,
        status: "expired",
        snoozedUntil: null,
        resolvedAt: nowIso(),
      });
      return this.upsertAction(actor, {
        ...input,
        status: old.status,
        snoozedUntil: old.snoozedUntil,
      });
    });
  }

  upsertAction(
    actor: string,
    input: Omit<Action, "id" | "createdAt" | "payloadDigest"> & { readonly id?: ActionId },
  ): Action {
    const existingRow = this.db
      .prepare(`${selectActions} WHERE dedupe_key = ?`)
      .get(input.dedupeKey) as Record<string, unknown> | undefined;

    const payloadDigest = input.effect ? sha256Hex(canonicalJson(input.effect)) : null;

    if (existingRow) {
      const existing = mapAction(existingRow);
      // A repeated native observation cannot re-home a pending request, change its
      // payload or reissue a worker decision after reassignment.
      // A worker can classify an existing prompt as private after an earlier
      // projection. Allow only the downgrade to a read-only native step.
      const restrict =
        (input.source === "t3_request" || input.source === "t3_workflow") &&
        input.source === existing.source &&
        input.sourceRef === existing.sourceRef &&
        input.environmentId === existing.environmentId &&
        input.threadId === existing.threadId &&
        input.effect === null &&
        input.options.length === 0 &&
        input.evidence.length === 0 &&
        input.steps.length === 1 &&
        (input.steps[0]?.kind === "native" || input.steps[0]?.kind === "secret");
      const rawExistingAsk = String(existingRow.ask);
      const subjectlessAsk = formatProviderInputTitle(existing.steps);
      const canUpgradeSubject =
        existing.steps.length > 1 &&
        subjectlessAsk !== null &&
        rawExistingAsk === subjectlessAsk &&
        input.ask.endsWith(` · ${subjectlessAsk}`);
      const refreshInputTitle =
        (input.source === "t3_request" || input.source === "t3_workflow") &&
        input.kind === "input" &&
        existing.kind === "input" &&
        input.source === existing.source &&
        input.sourceRef === existing.sourceRef &&
        input.environmentId === existing.environmentId &&
        input.threadId === existing.threadId &&
        input.effect === null &&
        existing.effect === null &&
        input.steps.length > 0 &&
        input.steps.every(isPublicActionStep) &&
        canonicalJson(existing.steps) === canonicalJson(input.steps) &&
        rawExistingAsk !== input.ask &&
        (needsDerivedProviderInputAsk({ ...existing, ask: rawExistingAsk }) || canUpgradeSubject);
      const enrich =
        actor === "system:action_factory" &&
        (restrict ||
          refreshInputTitle ||
          (existing.steps[0]?.heading === "Loading worker request" && existing.effect === null)) &&
        input.spaceId === existing.spaceId &&
        input.steps[0]?.heading !== "Loading worker request" &&
        (existing.status === "open" || existing.status === "snoozed");
      if (actor === "system:action_factory" && input.status === "open" && !enrich) return existing;
      if (existing.source === "orchestrator" && existing.status === "resolved") return existing;
      // Replaying worker events after reconnect must not resurrect completed requests or failed runs.
      if (
        input.status === "open" &&
        (existing.status === "dismissed" ||
          (existing.status === "snoozed" && !enrich) ||
          (existing.status === "resolved" &&
            (existing.source === "t3_request" ||
              existing.source === "t3_workflow" ||
              existing.dedupeKey.startsWith("failed:"))))
      ) {
        return existing;
      }
      const updated: Action = {
        ...existing,
        ...input,
        ...(enrich ? { status: existing.status, snoozedUntil: existing.snoozedUntil } : {}),
        id: existing.id,
        createdAt: existing.createdAt,
        ...(existing.createdRevision !== undefined
          ? { createdRevision: existing.createdRevision }
          : {}),
        payloadDigest,
        sideChatThreadId: input.sideChatThreadId ?? existing.sideChatThreadId ?? null,
        askHistory: input.askHistory ?? existing.askHistory ?? [],
      };
      return this.transactions.commit(
        actor,
        "action.updated",
        "action",
        updated.id,
        { kind: updated.kind, status: updated.status },
        (emit) => {
          this.saveActionRow(updated);
          emit({ kind: "action", value: updated });
          return updated;
        },
      );
    }

    const baseAction: Action = {
      ...input,
      id: input.id ?? (newId("act") as ActionId),
      payloadDigest,
      sideChatThreadId: input.sideChatThreadId ?? null,
      askHistory: input.askHistory ?? [],
      createdAt: nowIso(),
    };
    return this.transactions.commit(
      actor,
      "action.created",
      "action",
      baseAction.id,
      { kind: baseAction.kind, source: baseAction.source },
      (emit) => {
        const action: Action = {
          ...baseAction,
          createdRevision: this.transactions.database.getRevision() + 1,
        };
        this.saveActionRow(action);
        emit({ kind: "action", value: action });
        return action;
      },
    );
  }

  private saveActionRow(a: Action): void {
    // Drop retained preflight input when the user closes the notice. A picker
    // has its own lifecycle and its checked selection is retained separately.
    const check = launchCheckOperation(a);
    if (
      a.status !== "open" &&
      a.status !== "snoozed" &&
      (check || (isTargetGuidance(a) && a.resolvedBy === "user"))
    ) {
      // A user cancellation is terminal, even for deterministic task keys.
      this.db
        .prepare(`UPDATE worker_operation SET project_request_json=NULL,
        response_json=CASE WHEN ?=1 THEN json_object('outcome','refused','operationId',id,
          'blocker','cancelled','actionId',?,'launchPurpose',
          CASE WHEN json_valid(project_request_json) THEN json_extract(project_request_json,'$.request.launch.purpose') END,
          'reason','The user closed the launch request. Nothing was launched. Do not retry.')
          ELSE response_json END
        WHERE space_id=? AND tool='echo_launch_thread' AND state='refused'
          AND json_valid(response_json) AND json_extract(response_json,'$.actionId')=?
          AND (id=? OR (? IS NULL AND project_request_json IS NULL
            AND json_extract(response_json,'$.blocker')=?
            AND NOT EXISTS (SELECT 1 FROM effect_row e WHERE e.id=worker_operation.effect_id)
            AND NOT EXISTS (SELECT 1 FROM worker_dispatch_attempt d WHERE d.effect_id=worker_operation.effect_id)
            AND NOT EXISTS (SELECT 1 FROM worker_command_receipt r WHERE r.effect_id=worker_operation.effect_id)))`)
        .run(Number(a.resolvedBy === "user"), a.id, a.spaceId, a.id, check, check, a.sourceRef);
    }
    this.db
      .prepare(
        `INSERT INTO action (
          id, space_id, check_id, environment_id, thread_id, source, source_ref, dedupe_key,
          kind, rank, ask, summary, options_json, steps_json, recommendation_json, evidence_json,
          proposal_json, effect_json, payload_digest, status, snoozed_until, resolved_by, resolution_json,
          undo_json, side_chat_thread_id, ask_history_json, created_at, resolved_at, created_revision, review_revision, conversation_locale
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          space_id = excluded.space_id,
          check_id = excluded.check_id,
          environment_id = excluded.environment_id,
          thread_id = excluded.thread_id,
          source = excluded.source,
          source_ref = excluded.source_ref,
          kind = excluded.kind,
          rank = excluded.rank,
          ask = excluded.ask,
          summary = excluded.summary,
          options_json = excluded.options_json,
          steps_json = excluded.steps_json,
          recommendation_json = excluded.recommendation_json,
          evidence_json = excluded.evidence_json,
          proposal_json = excluded.proposal_json,
          effect_json = excluded.effect_json,
          payload_digest = excluded.payload_digest,
          status = excluded.status,
          snoozed_until = excluded.snoozed_until,
          resolved_by = excluded.resolved_by,
          resolution_json = excluded.resolution_json,
          undo_json = excluded.undo_json,
          side_chat_thread_id = excluded.side_chat_thread_id,
          ask_history_json = excluded.ask_history_json,
          review_revision = excluded.review_revision,
          resolved_at = excluded.resolved_at`,
      )
      .run(
        a.id,
        a.spaceId,
        a.checkId,
        a.environmentId,
        a.threadId,
        a.source,
        a.sourceRef,
        a.dedupeKey,
        a.kind,
        a.rank,
        a.ask,
        a.summary,
        JSON.stringify(a.options),
        JSON.stringify(a.steps),
        a.recommendation ? JSON.stringify(a.recommendation) : null,
        JSON.stringify(a.evidence),
        a.proposal ? JSON.stringify(a.proposal) : null,
        a.effect ? JSON.stringify(a.effect) : null,
        a.payloadDigest,
        a.status,
        a.snoozedUntil,
        a.resolvedBy,
        a.resolution ? JSON.stringify(a.resolution) : null,
        a.undo ? JSON.stringify(a.undo) : null,
        a.sideChatThreadId ?? null,
        JSON.stringify(a.askHistory ?? []),
        a.createdAt,
        a.resolvedAt,
        a.createdRevision ?? this.transactions.database.getRevision() + 1,
        a.reviewRevision ?? 0,
        a.conversationLocale ?? null,
      );
  }

  /** Reconcile before paging or counting, including after sleep and before replay.
   * Only load full payloads for overdue offers. Return the next server deadline. */
  expireAssistance(now = epochMillis()): number | null {
    const pending = this.db
      .prepare(`SELECT id, created_at FROM action
        WHERE status IN ('open','snoozed') AND kind='approval'
          AND json_extract(effect_json, '$.kind')='launch_thread'
          AND json_extract(effect_json, '$.supervisedAssistance')=1`)
      .all();
    const due: ActionId[] = [];
    let next: number | null = null;
    for (const row of pending) {
      const deadline = Date.parse(String(row.created_at)) + ASSISTANCE_TTL_MS;
      if (assistanceWindowClosed(deadline, now)) due.push(row.id as ActionId);
      else if (next === null || deadline < next) next = deadline;
    }
    if (due.length) {
      const read = this.db.prepare("SELECT * FROM action WHERE id=?");
      this.transactions.atomic(() => {
        for (const id of due) {
          const row = read.get(id);
          if (row) this.expireIfDue(mapAction(row), now);
        }
      });
    }
    return next;
  }

  private expireIfDue(action: Action, now = epochMillis()): Action {
    if (action.status !== "open" && action.status !== "snoozed") return action;
    const deadline = assistanceExpiresAt(action);
    if (deadline === null || !assistanceWindowClosed(deadline, now)) return action;
    return this.updateAction(
      "system:assistance_timer",
      {
        ...action,
        status: "expired",
        options: [],
        snoozedUntil: null,
        resolvedAt: isoAt(deadline <= now ? deadline : now),
      },
      "action.expired",
    );
  }

  getAction(id: ActionId): Action | null {
    const row = this.db.prepare(`${selectActions} WHERE id = ?`).get(id);
    return row ? this.expireIfDue(mapAction(row)) : null;
  }

  /** An ambiguous link cannot establish which Action the side chat is about. */
  findActionBySideChat(threadId: ThreadId): Action | null {
    const rows = this.db
      .prepare("SELECT id FROM action WHERE side_chat_thread_id = ? LIMIT 2")
      .all(threadId);
    return rows.length === 1 ? this.getAction(rows[0]!.id as ActionId) : null;
  }

  findActionByDedupeKey(dedupeKey: string): Action | null {
    const row = this.db.prepare(`${selectActions} WHERE dedupe_key = ?`).get(dedupeKey) as
      | Record<string, unknown>
      | undefined;
    return row ? mapAction(row) : null;
  }

  pendingBudgetNotices(): readonly Pick<Action, "spaceId" | "dedupeKey">[] {
    return this.db
      .prepare(
        `SELECT space_id AS spaceId, dedupe_key AS dedupeKey FROM action
       WHERE dedupe_key GLOB 'budget_daily:*' AND source = 'engine' AND status IN ('open','snoozed')`,
      )
      .all() as Array<Pick<Action, "spaceId" | "dedupeKey">>;
  }

  /** Reuse a still-open question across runs without erasing a previous decision. */
  pendingWorkerQuestion(key: string): Action | null {
    const row = this.db
      .prepare(
        "SELECT * FROM action WHERE dedupe_key GLOB ? AND status IN ('open','snoozed') ORDER BY rowid DESC LIMIT 1",
      )
      .get(key + ":*") as Record<string, unknown> | undefined;
    return row ? mapAction(row) : null;
  }

  findPendingProposal(spaceId: SpaceId, sourceRef: string): Action | null {
    const row = this.db
      .prepare(`${selectActions} WHERE space_id = ? AND source = 'engine' AND source_ref = ?
      AND status IN ('open', 'snoozed', 'dismissed') ORDER BY rowid DESC LIMIT 1`)
      .get(spaceId, sourceRef);
    const action = row ? this.expireIfDue(mapAction(row)) : null;
    return action?.status === "expired" ? null : action;
  }

  /** Match only current native requests on this exact worker. Historical
   * decisions and their evidence can be much larger than the waiting set. */
  pendingNativeRequests(environmentId: EnvironmentId, threadId: ThreadId): readonly Action[] {
    return this.db
      .prepare(`SELECT * FROM action
        WHERE status IN ('open','snoozed') AND source IN ('t3_request','t3_workflow')
          AND environment_id = ? AND thread_id = ?
        ORDER BY rank, created_at, rowid`)
      .all(environmentId, threadId)
      .map(mapAction);
  }

  listActions(
    filter?: {
      readonly spaceId?: SpaceId | null;
      readonly status?: Action["status"];
    },
    now = epochMillis(),
  ): ReadonlyArray<Action> {
    this.expireAssistance(now);
    let sql = `${selectActions} WHERE 1=1`;
    const params: Array<string> = [];
    if (filter?.spaceId !== undefined && filter.spaceId !== null) {
      sql += ` AND space_id = ?`;
      params.push(filter.spaceId);
    }
    if (filter?.status !== undefined) {
      sql += ` AND status = ?`;
      params.push(filter.status);
    }
    sql += ` ORDER BY rank ASC, created_at ASC`;
    const rows = this.db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    return rows.map(mapAction);
  }

  // Keep the full replay history in SQLite. A wake only includes the first
  // fifteen open decisions, without any evidence bodies or effect payloads.
  wakeActions(spaceId: SpaceId | null) {
    this.expireAssistance();
    return this.db
      .prepare(`
      SELECT id, kind, status, ask, thread_id AS threadId FROM action
      WHERE status IN ('open','snoozed') AND (? IS NULL OR space_id=?)
      ORDER BY rank, created_at, rowid LIMIT 15`)
      .all(spaceId, spaceId) as Array<Pick<Action, "id" | "kind" | "status" | "ask" | "threadId">>;
  }

  hasWorkerEffect(wakeId: WakeId) {
    return !!this.db
      .prepare(`
      SELECT 1 FROM effect_row WHERE wake_id=? AND status='done'
        AND kind IN ('launch_thread','send_message','answer_request') LIMIT 1
      `)
      .get(wakeId);
  }

  // Page identities first. Sorting large evidence blobs or decoding the full
  // history for counts would make a small context response grow with the log.
  contextPage(spaceId: SpaceId | null, kind: "open" | "recent", limit: number) {
    const open = kind === "open";
    if (open) this.expireAssistance();
    const filter = open
      ? "status IN ('open','snoozed')"
      : "status='resolved' AND resolved_by IN ('echo','user')";
    const order = open
      ? "rank, created_at DESC, rowid"
      : "coalesce(resolved_at, created_at) DESC, rank, created_at, rowid";
    const where = `FROM action WHERE ${filter} AND (? IS NULL OR space_id=?)`;
    const count = this.db.prepare(`SELECT COUNT(*) AS n ${where}`).get(spaceId, spaceId);
    const actions =
      limit > 0
        ? this.db
            .prepare(`${selectActions} WHERE rowid IN
          (SELECT rowid ${where} ORDER BY ${order} LIMIT ?) ORDER BY ${order}`)
            .all(spaceId, spaceId, limit)
            .map(mapAction)
        : [];
    return { total: Number(count?.n), actions };
  }

  updateAction(actor: string, action: Action, verb = "action.updated"): Action {
    return this.transactions.commit(
      actor,
      verb,
      "action",
      action.id,
      {
        status: action.status,
        ...(verb === "action.launch_rechecked" && {
          outcome: isProjectPicker(action) ? "needs_project" : action.sourceRef,
        }),
      },
      (emit) => {
        if (verb === "action.launch_rechecked") {
          const previous = this.getAction(action.id);
          const operation = previous && launchCheckOperation(previous);
          if (
            !previous ||
            !operation ||
            previous.status !== "open" ||
            previous.spaceId !== action.spaceId ||
            (isProjectPicker(action) ? action.sourceRef : launchCheckOperation(action)) !==
              operation
          )
            throw new Error("The launch request changed.");
          this.db
            .prepare("UPDATE action SET dedupe_key=? WHERE id=?")
            .run(action.dedupeKey, action.id);
        }
        const stored =
          action.createdRevision === undefined
            ? (this.db
                .prepare("SELECT created_revision FROM action WHERE id = ?")
                .get(action.id) as { created_revision?: unknown } | undefined)
            : undefined;
        const saved: Action =
          stored?.created_revision !== undefined && stored.created_revision !== null
            ? { ...action, createdRevision: Number(stored.created_revision) }
            : action;
        this.saveActionRow(saved);
        emit({ kind: "action", value: saved });
        return saved;
      },
    );
  }

  /**
   * commits EFFECT row with gateVerdict before execution.
   */
  recordEffect(actor: string, effect: EffectRecord, spaceId: SpaceId | null = null): EffectRecord {
    return this.transactions.commit(
      actor,
      "effect.recorded",
      "effect",
      effect.id,
      { kind: effect.kind, gateVerdict: effect.gateVerdict, status: effect.status },
      (emit) => {
        this.db
          .prepare(
            `INSERT INTO effect_row (
              id, action_id, wake_id, effect_class, kind, payload_json, payload_digest,
              gate_verdict, gate_reason, status, t3_command_id, attempts, created_at, finished_at, space_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              status = excluded.status,
              attempts = excluded.attempts,
              finished_at = excluded.finished_at`,
          )
          .run(
            effect.id,
            effect.actionId,
            effect.wakeId,
            effect.effectClass,
            effect.kind,
            JSON.stringify(effect.payload),
            effect.payloadDigest,
            effect.gateVerdict,
            effect.gateReason,
            effect.status,
            effect.t3CommandId,
            effect.attempts,
            effect.createdAt,
            effect.finishedAt,
            spaceId,
          );
        emit({ kind: "effect", value: effect });
        return effect;
      },
    );
  }

  actionPredatesMove(actionId: ActionId, assignment: ThreadAssignment): boolean {
    if (assignment.source !== "move") return false;
    const row = this.db.prepare("SELECT created_revision FROM action WHERE id = ?").get(actionId);
    return !row || Number(row.created_revision) < assignment.revision;
  }

  getEffectSpace(id: EffectId): SpaceId | null {
    const row = this.db.prepare("SELECT space_id FROM effect_row WHERE id = ?").get(id);
    return (row?.space_id as SpaceId | null) ?? null;
  }

  getEffect(id: EffectId) {
    const row = this.db.prepare("SELECT * FROM effect_row WHERE id=?").get(id);
    return row ? mapEffect(row) : null;
  }

  listExecutingEffects(): ReadonlyArray<EffectRecord> {
    const rows = this.db
      .prepare(`SELECT * FROM effect_row WHERE status = 'executing' ORDER BY created_at ASC`)
      .all() as Array<Record<string, unknown>>;
    return rows.map(mapEffect);
  }
}
