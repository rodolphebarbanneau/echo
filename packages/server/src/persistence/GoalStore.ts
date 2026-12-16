import { nowIso } from "../time.ts";
import type {
  Action,
  EchoDeltaEntity,
  SpaceId,
  EnvironmentId,
  Goal,
  GoalCheck,
  GoalCheckId,
  GoalId,
  IsoDateTime,
  ThreadId,
  ThreadLink,
  ThreadLinkId,
} from "@echo/contracts";
import { EchoRpcError } from "@echo/contracts";
import { newId, canonicalJson, sha256Hex } from "../recordIdentity.ts";
import { mapGoal, mapCheck, mapLink } from "./rows.ts";
import type { StoreTransactions } from "./StoreTransactions.ts";
import type { ActionStore } from "./ActionStore.ts";

type CheckPatch = Partial<
  Pick<
    GoalCheck,
    | "text"
    | "status"
    | "decider"
    | "verifierKind"
    | "verifierConfig"
    | "verifierApprovalDigest"
    | "expectedProof"
    | "met"
    | "heldOpen"
    | "proofKind"
    | "proofText"
    | "proofBy"
    | "proofAt"
    | "lastVerifiedAt"
    | "lastCommandResult"
  >
>;

export class GoalStore {
  private readonly transactions: StoreTransactions;
  private readonly actions: ActionStore;

  constructor(transactions: StoreTransactions, actions: ActionStore) {
    this.transactions = transactions;
    this.actions = actions;
  }

  private get db() {
    return this.transactions.database.db;
  }

  listGoals(spaceId?: SpaceId | null): readonly Goal[] {
    const rows = spaceId
      ? this.db
          .prepare("SELECT * FROM goal WHERE space_id=? ORDER BY created_at, rowid")
          .all(spaceId)
      : this.db.prepare("SELECT * FROM goal ORDER BY created_at, rowid").all();
    return rows.map(mapGoal);
  }

  listChecks(spaceId?: SpaceId | null): readonly GoalCheck[] {
    const rows = spaceId
      ? this.db
          .prepare(`SELECT c.* FROM goal_check c JOIN goal g ON c.goal_id=g.id
        WHERE g.space_id=? ORDER BY c.position, c.rowid`)
          .all(spaceId)
      : this.db.prepare("SELECT * FROM goal_check ORDER BY position, rowid").all();
    return rows.map(mapCheck);
  }

  // Match the packet's existing eight Goals and ten checks per Goal. Compute
  // totals across *all* its checks even when the packet shows only a subset.
  wakeGoals(spaceId: SpaceId | null) {
    const goals = this.db
      .prepare(`SELECT id, title, loop_enabled FROM goal
      WHERE status='active' AND (? IS NULL OR space_id=?) ORDER BY created_at, rowid LIMIT 8`)
      .all(spaceId, spaceId);
    const totals = this.db.prepare(`SELECT count(*) AS total, count(*) FILTER (WHERE met=1) AS met
      FROM goal_check WHERE goal_id=? AND status='active'`);
    const checks = this.db.prepare(`SELECT id, text, status, met, held_open, decider, verifier_kind
      FROM goal_check WHERE goal_id=? AND status!='removed' ORDER BY position, rowid LIMIT 10`);
    return goals.map((goal) => {
      const id = goal.id as GoalId;
      const counts = totals.get(id)!;
      return {
        id,
        title: String(goal.title),
        loopEnabled: Boolean(goal.loop_enabled),
        totalCount: Number(counts.total),
        metCount: Number(counts.met),
        checks: checks.all(id).map((check) => ({
          id: check.id as GoalCheckId,
          text: String(check.text),
          status: check.status as GoalCheck["status"],
          met: Boolean(check.met),
          heldOpen: Boolean(check.held_open),
          decider: check.decider as GoalCheck["decider"],
          verifierKind: check.verifier_kind as GoalCheck["verifierKind"],
        })),
      };
    });
  }

  listLoopGoals(spaceId?: SpaceId, scheduledOnly = false): readonly Goal[] {
    return this.db
      .prepare(`
      SELECT g.* FROM goal g JOIN space s ON s.id=g.space_id
      WHERE g.status='active' AND g.loop_enabled=1 AND s.status='active'
        AND (? IS NULL OR g.space_id=?) AND (?=0 OR g.loop_schedule IS NOT NULL)
      ORDER BY g.created_at ASC, g.rowid ASC
    `)
      .all(spaceId ?? null, spaceId ?? null, Number(scheduledOnly))
      .map(mapGoal);
  }

  // The scheduler needs identities only. Keep proof text, Action evidence,
  // widget snapshots and unrelated Spaces out of the polling path.
  loopWork(goals: readonly Goal[]) {
    this.actions.expireAssistance();
    const ids = JSON.stringify(goals.map((goal) => goal.id));
    const checks = this.db
      .prepare(`
      SELECT id,goal_id AS goalId, status='active' AND met=0 AND held_open=0 AS unmet
      FROM goal_check
      WHERE goal_id IN (SELECT value FROM json_each(?))
        AND status!='removed'
    `)
      .all(ids) as Array<Pick<GoalCheck, "id" | "goalId"> & { unmet: number }>;
    const links = this.db
      .prepare(`
      SELECT l.check_id AS checkId,l.environment_id AS environmentId,l.thread_id AS threadId
      FROM thread_link l
      JOIN goal_check c ON c.id=l.check_id
      JOIN goal g ON g.id=c.goal_id
      JOIN thread_assignment t ON t.environment_id=l.environment_id
        AND t.thread_id=l.thread_id AND t.space_id=g.space_id
      WHERE c.goal_id IN (SELECT value FROM json_each(?))
        AND c.status!='removed' AND l.status='linked' AND l.role='works_for'
    `)
      .all(ids) as Array<Pick<ThreadLink, "checkId" | "environmentId" | "threadId">>;
    const actions = this.db
      .prepare(`
      SELECT space_id AS spaceId, check_id AS checkId, source_ref AS sourceRef,
        environment_id AS environmentId, thread_id AS threadId, created_at AS createdAt,
        CASE WHEN json_extract(proposal_json, '$.kind')='goal'
             THEN json_extract(proposal_json, '$.goalId') END AS proposedGoalId
      FROM action
      WHERE status IN ('open','snoozed') AND space_id IN
        (SELECT space_id FROM goal WHERE id IN (SELECT value FROM json_each(?)))
    `)
      .all(ids) as Array<
      Pick<
        Action,
        "spaceId" | "checkId" | "sourceRef" | "environmentId" | "threadId" | "createdAt"
      > & { proposedGoalId: GoalId | null }
    >;
    return {
      checks: Map.groupBy(checks, (c) => c.goalId),
      links: Map.groupBy(links, (l) => l.checkId),
      actions: Map.groupBy(actions, (a) => a.spaceId),
    };
  }

  createGoal(input: {
    readonly actor: string;
    readonly spaceId: SpaceId;
    readonly title: string;
    readonly dueAt?: IsoDateTime | null;
    readonly closeMode?: Goal["closeMode"];
    readonly status?: Goal["status"];
    readonly loopEnabled?: boolean;
    readonly loopSchedule?: string | null;
  }): Goal {
    const goal: Goal = {
      id: newId("goal") as GoalId,
      spaceId: input.spaceId,
      title: input.title,
      dueAt: input.dueAt ?? null,
      closeMode: input.closeMode ?? "all_checks",
      status: input.status ?? "active",
      loopEnabled: input.loopEnabled ?? false,
      loopSchedule: input.loopSchedule ?? null,
      createdAt: nowIso(),
      achievedAt: null,
    };
    return this.transactions.commit(
      input.actor,
      "goal.created",
      "goal",
      goal.id,
      { title: goal.title },
      (emit) => {
        this.db
          .prepare(
            `INSERT INTO goal (id, space_id, title, due_at, close_mode, status, loop_enabled, loop_schedule, created_at, achieved_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
          )
          .run(
            goal.id,
            goal.spaceId,
            goal.title,
            goal.dueAt,
            goal.closeMode,
            goal.status,
            goal.loopEnabled ? 1 : 0,
            goal.loopSchedule,
            goal.createdAt,
          );
        emit({ kind: "goal", value: goal });
        return goal;
      },
    );
  }

  getGoal(goalId: GoalId): Goal | null {
    const row = this.db.prepare(`SELECT * FROM goal WHERE id = ?`).get(goalId) as
      | Record<string, unknown>
      | undefined;
    return row ? mapGoal(row) : null;
  }

  updateGoal(
    actor: string,
    goalId: GoalId,
    patch: Partial<
      Pick<
        Goal,
        "title" | "dueAt" | "closeMode" | "status" | "loopEnabled" | "loopSchedule" | "achievedAt"
      >
    >,
  ): Goal {
    const existing = this.getGoal(goalId);
    if (!existing) throw new Error(`Goal not found: ${goalId}`);
    const closeMode = patch.closeMode ?? existing.closeMode;
    const status = patch.status ?? existing.status;
    const updated: Goal = {
      ...existing,
      ...patch,
      status: closeMode === "standing" && status === "achieved" ? "active" : status,
      achievedAt:
        closeMode === "standing" || status !== "achieved"
          ? null
          : (patch.achievedAt ?? existing.achievedAt ?? nowIso()),
    };
    const detail: Record<string, unknown> = { ...patch };
    return this.transactions.commit(actor, "goal.updated", "goal", goalId, detail, (emit) => {
      this.db
        .prepare(
          `UPDATE goal SET title = ?, due_at = ?, close_mode = ?, status = ?, loop_enabled = ?, loop_schedule = ?, achieved_at = ? WHERE id = ?`,
        )
        .run(
          updated.title,
          updated.dueAt,
          updated.closeMode,
          updated.status,
          updated.loopEnabled ? 1 : 0,
          updated.loopSchedule,
          updated.achievedAt,
          updated.id,
        );
      emit({ kind: "goal", value: updated });
      let final = updated;
      if (
        closeMode !== existing.closeMode ||
        (existing.status === "paused" && status === "active")
      ) {
        this.reconcileGoalStatusInTx(goalId, emit);
        final = this.getGoal(goalId)!;
      }
      const changedFields: Array<string> = [];
      if (final.status !== existing.status) {
        detail.previousStatus = existing.status;
        detail.status = final.status;
        changedFields.push("status");
      } else {
        delete detail.status;
      }
      if (final.title !== existing.title) {
        detail.previousTitle = existing.title;
        detail.title = final.title;
        changedFields.push("title");
      }
      if (final.dueAt !== existing.dueAt) {
        detail.previousDueAt = existing.dueAt;
        detail.dueAt = final.dueAt;
        changedFields.push("dueAt");
      }
      if (final.closeMode !== existing.closeMode) {
        detail.previousCloseMode = existing.closeMode;
        detail.closeMode = final.closeMode;
        changedFields.push("closeMode");
      }
      if (final.loopEnabled !== existing.loopEnabled) {
        detail.previousLoopEnabled = existing.loopEnabled;
        detail.loopEnabled = final.loopEnabled;
        changedFields.push("loopEnabled");
      }
      if (final.loopSchedule !== existing.loopSchedule) {
        detail.previousLoopSchedule = existing.loopSchedule;
        detail.loopSchedule = final.loopSchedule;
        changedFields.push("loopSchedule");
      }
      if (changedFields.length > 0) {
        detail.changedFields = changedFields;
      }
      return final;
    });
  }

  deleteGoal(actor: string, goalId: GoalId): boolean {
    const existing = this.getGoal(goalId);
    if (!existing) return false;
    return this.transactions.commit(
      actor,
      "goal.deleted",
      "goal",
      goalId,
      { title: existing.title },
      (emit) => {
        const links = this.db
          .prepare(
            `SELECT tl.id FROM thread_link tl
           JOIN goal_check gc ON gc.id = tl.check_id
           WHERE gc.goal_id = ?`,
          )
          .all(goalId) as Array<{ readonly id: string }>;
        this.expireGoalActionsInTx(goalId, emit);
        const res = this.db.prepare(`DELETE FROM goal WHERE id = ?`).run(goalId);
        if (Number(res.changes) === 0) return false;
        for (const l of links) {
          emit({ kind: "link_deleted", id: l.id as ThreadLinkId });
        }
        emit({ kind: "goal_deleted", id: goalId });
        return true;
      },
    );
  }

  private expireGoalActionsInTx(goalId: GoalId, emit: (delta: EchoDeltaEntity) => void): void {
    this.actions.expireActionInTx(`goal_proposal:${goalId}`, emit);
    this.actions.expireActionInTx(`stalled_goal:${goalId}`, emit);
    const proposals = this.db
      .prepare(`SELECT dedupe_key FROM action WHERE status IN ('open', 'snoozed')
      AND json_extract(proposal_json, '$.goalId') = ?`)
      .all(goalId) as { dedupe_key: string }[];
    for (const row of proposals) this.actions.expireActionInTx(row.dedupe_key, emit);
    for (const check of this.listChecksForGoal(goalId)) {
      this.actions.expireActionInTx(`check_proposal:${check.id}`, emit);
      this.actions.expireActionInTx(`verifier_ready:${check.id}`, emit);
    }
  }

  /**
   * decider === "echo" requires verifierKind !== "none".
   */
  createCheck(input: {
    readonly actor: string;
    readonly goalId: GoalId;
    readonly text: string;
    readonly status?: "proposed" | "active";
    readonly decider: GoalCheck["decider"];
    readonly verifierConfig: GoalCheck["verifierConfig"];
    readonly expectedProof?: string | null;
  }): GoalCheck {
    if (input.decider === "echo" && input.verifierConfig.kind === "none") {
      throw new Error("An Echo-decided check requires a verifier.");
    }
    const maxRow = this.db
      .prepare(`SELECT COALESCE(MAX(position), -1) AS maxPos FROM goal_check WHERE goal_id = ?`)
      .get(input.goalId) as { readonly maxPos: number };
    const check: GoalCheck = {
      id: newId("chk") as GoalCheckId,
      goalId: input.goalId,
      text: input.text,
      position: maxRow.maxPos + 1,
      status: input.status ?? "active",
      decider: input.decider,
      verifierKind: input.verifierConfig.kind,
      verifierConfig: input.verifierConfig,
      verifierApprovalDigest: null,
      expectedProof: input.expectedProof ?? null,
      met: false,
      heldOpen: false,
      proofKind: null,
      proofText: null,
      proofBy: null,
      proofAt: null,
      lastVerifiedAt: null,
      lastCommandResult: null,
    };
    return this.transactions.commit(
      input.actor,
      "check.created",
      "check",
      check.id,
      { goalId: check.goalId },
      (emit) => {
        this.insertCheckRow(check);
        emit({ kind: "check", value: check });
        this.reconcileGoalStatusInTx(check.goalId, emit);
        return check;
      },
    );
  }

  private insertCheckRow(c: GoalCheck): void {
    this.db
      .prepare(
        `INSERT INTO goal_check (
          id, goal_id, text, position, status, decider, verifier_kind, verifier_config_json,
          verifier_approval_digest, expected_proof, met, held_open, proof_kind, proof_text,
          proof_by, proof_at, last_verified_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        c.id,
        c.goalId,
        c.text,
        c.position,
        c.status,
        c.decider,
        c.verifierKind,
        JSON.stringify(c.verifierConfig),
        c.verifierApprovalDigest,
        c.expectedProof,
        c.met ? 1 : 0,
        c.heldOpen ? 1 : 0,
        c.proofKind,
        c.proofText,
        c.proofBy,
        c.proofAt,
        c.lastVerifiedAt,
      );
  }

  getCheck(checkId: GoalCheckId): GoalCheck | null {
    const row = this.db.prepare(`SELECT * FROM goal_check WHERE id = ?`).get(checkId) as
      | Record<string, unknown>
      | undefined;
    return row ? mapCheck(row) : null;
  }

  listChecksForGoal(goalId: GoalId): ReadonlyArray<GoalCheck> {
    const rows = this.db
      .prepare(
        `SELECT * FROM goal_check WHERE goal_id = ? AND status != 'removed' ORDER BY position ASC`,
      )
      .all(goalId) as Array<Record<string, unknown>>;
    return rows.map(mapCheck);
  }

  listActiveVerifiableChecks(): ReadonlyArray<GoalCheck> {
    const rows = this.db
      .prepare(
        `SELECT gc.* FROM goal_check gc
         JOIN goal g ON g.id = gc.goal_id
         JOIN space s ON s.id = g.space_id
         WHERE s.status = 'active' AND gc.status = 'active'
           AND gc.verifier_kind != 'none'
           AND g.status != 'paused'`,
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map(mapCheck);
  }

  /**
   * Updates check fields while reconciling Goal status.
   * `caller` MUST be "user" or "verifier" to alter `met`.
   */
  updateCheck(
    actor: string,
    caller: "user" | "verifier" | "system",
    checkId: GoalCheckId,
    {
      verificationOutcome,
      ...patch
    }: CheckPatch & {
      /** Activity metadata only. The standing verdict can survive a failed probe. */
      readonly verificationOutcome?: "passed" | "failed" | "inconclusive";
    },
  ): GoalCheck {
    const change = this.prepareCheckUpdate(caller, checkId, patch);
    const { existing, updated, verifierChanged } = change;
    const goalBefore = this.getGoal(existing.goalId)?.status ?? null;
    const changedFields: Array<string> = [];
    if (updated.met !== existing.met) changedFields.push("met");
    if (updated.heldOpen !== existing.heldOpen) changedFields.push("heldOpen");
    if (updated.status !== existing.status) changedFields.push("status");
    if (updated.text !== existing.text) changedFields.push("text");
    if (verifierChanged) changedFields.push("verifier");
    if (updated.expectedProof !== existing.expectedProof) changedFields.push("expectedProof");
    if (
      updated.verifierApprovalDigest !== null &&
      updated.verifierApprovalDigest !== existing.verifierApprovalDigest
    ) {
      changedFields.push("commandApproval");
    }
    if (patch.lastVerifiedAt !== undefined) changedFields.push("verification");
    const detail: Record<string, unknown> = {
      goalId: updated.goalId,
      caller,
      met: updated.met,
      previousMet: existing.met,
      ...(updated.heldOpen !== existing.heldOpen
        ? { heldOpen: updated.heldOpen, previousHeldOpen: existing.heldOpen }
        : updated.heldOpen
          ? { heldOpen: true }
          : {}),
      ...(updated.status !== existing.status
        ? { status: updated.status, previousStatus: existing.status }
        : {}),
      ...(updated.proofKind !== null ? { proofKind: updated.proofKind } : {}),
      ...(caller === "verifier" || verifierChanged ? { verifierKind: updated.verifierKind } : {}),
      ...(caller === "verifier" && verificationOutcome
        ? { verificationOutcome, verified: verificationOutcome === "passed" }
        : {}),
      ...(caller === "verifier" && (verificationOutcome === "failed" || patch.met === false)
        ? { verificationFailed: true }
        : {}),
      ...(patch.lastCommandResult?.exitCode === null &&
      /^Timed out after \d+ ms$/u.test(patch.lastCommandResult.error ?? "")
        ? { commandTimedOut: true }
        : {}),
      ...(changedFields.length > 0 ? { changedFields } : {}),
    };
    return this.transactions.commit(actor, "check.updated", "check", checkId, detail, (emit) => {
      const saved = this.saveCheckInTx(change, emit);
      const goalAfter = this.getGoal(existing.goalId)?.status ?? null;
      if (goalBefore && goalAfter && goalAfter !== goalBefore) {
        detail.goalStatusBefore = goalBefore;
        detail.goalStatusAfter = goalAfter;
      }
      return saved;
    });
  }

  detachVerifierInTx(checkId: GoalCheckId, emit: (delta: EchoDeltaEntity) => void): void {
    const change = this.prepareCheckUpdate("system", checkId, {
      decider: "human",
      verifierConfig: { kind: "none" },
    });
    this.saveCheckInTx(change, emit);
  }

  // Only a removal from the active checklist can be undone. An expired
  // proposal, or a token from a previous remove/restore cycle, cannot qualify.
  private removalVersion(actor: string, check: GoalCheck): string | null {
    if (check.status !== "removed") return null;
    const change = this.db
      .prepare(`SELECT id, actor, verb FROM activity WHERE subject_type='check'
        AND subject_id=? ORDER BY rowid DESC LIMIT 1`)
      .get(check.id);
    if (change?.verb !== "check.removed" || change.actor !== actor) return null;
    const goal = this.getGoal(check.goalId);
    if (!goal) return null;
    const links = this.db
      .prepare("SELECT * FROM thread_link WHERE check_id=? ORDER BY id")
      .all(check.id)
      .map(mapLink);
    return sha256Hex(canonicalJson([change.id, check, goal, links]));
  }

  removeActiveCheck(actor: string, checkId: GoalCheckId) {
    return this.transactions.atomic(() => {
      if (this.getCheck(checkId)?.status !== "active") {
        throw new EchoRpcError({ code: "conflict", reason: "This check is no longer active." });
      }
      const change = this.prepareCheckUpdate("user", checkId, { status: "removed" });
      const check = this.transactions.commit(
        actor,
        "check.removed",
        "check",
        checkId,
        { goalId: change.updated.goalId },
        (emit) => this.saveCheckInTx(change, emit),
      );
      const restoreVersion = this.removalVersion(actor, check);
      if (!restoreVersion) throw new Error("Missing check removal record.");
      return { ...check, restoreVersion };
    });
  }

  restoreCheck(actor: string, checkId: GoalCheckId, restoreVersion: string): GoalCheck {
    return this.transactions.atomic(() => {
      const check = this.getCheck(checkId);
      if (!check || this.removalVersion(actor, check) !== restoreVersion) {
        throw new EchoRpcError({
          code: "conflict",
          reason:
            "The Goal, check or its links changed. Reopen the Goal to review the latest checklist before adding a replacement.",
        });
      }
      // Only status changes. Keep identity, position, evidence, approval
      // digest, holds and every link exactly as they were, including dismissals.
      const change = this.prepareCheckUpdate("user", checkId, { status: "active" });
      return this.transactions.commit(
        actor,
        "check.restored",
        "check",
        checkId,
        { goalId: check.goalId },
        (emit) => this.saveCheckInTx(change, emit),
      );
    });
  }

  private prepareCheckUpdate(
    caller: "user" | "verifier" | "system",
    checkId: GoalCheckId,
    patch: CheckPatch,
  ) {
    const existing = this.getCheck(checkId);
    if (!existing) throw new Error(`GoalCheck not found: ${checkId}`);

    if (patch.met !== undefined && caller === "system") {
      throw new Error("Only CheckVerifier or a user session may set check.met.");
    }

    const nextDecider = patch.decider ?? existing.decider;
    const nextConfig = patch.verifierConfig ?? existing.verifierConfig;
    if (nextDecider === "echo" && nextConfig.kind === "none") {
      throw new Error("An Echo-decided check requires a verifier.");
    }

    // heldOpen prevents verifier from marking check met.
    if (caller === "verifier" && existing.heldOpen && patch.met === true) {
      throw new Error("A check held open by the user cannot be marked met automatically.");
    }

    // Both command approval and automated proof belong to the exact verifier.
    const configChanged =
      patch.verifierConfig !== undefined &&
      canonicalJson(nextConfig) !== canonicalJson(existing.verifierConfig);
    const verifierChanged = configChanged || nextDecider !== existing.decider;

    const updated: GoalCheck = {
      ...existing,
      ...patch,
      verifierKind: nextConfig.kind,
      verifierConfig: nextConfig,
      verifierApprovalDigest: configChanged
        ? null
        : patch.verifierApprovalDigest === undefined
          ? existing.verifierApprovalDigest
          : patch.verifierApprovalDigest,
      ...(verifierChanged ? { lastVerifiedAt: null, lastCommandResult: null } : {}),
      ...(verifierChanged && existing.proofKind === "verifier"
        ? { met: false, proofKind: null, proofText: null, proofBy: null, proofAt: null }
        : {}),
    };

    const expireConfirmation =
      verifierChanged ||
      updated.status !== "active" ||
      updated.heldOpen ||
      updated.met ||
      (caller === "verifier" && patch.met === false);
    return { existing, updated, expireConfirmation, verifierChanged };
  }

  private saveCheckInTx(
    { updated, expireConfirmation }: { updated: GoalCheck; expireConfirmation: boolean },
    emit: (delta: EchoDeltaEntity) => void,
  ): GoalCheck {
    this.db
      .prepare(
        `UPDATE goal_check SET
        text = ?, status = ?, decider = ?, verifier_kind = ?, verifier_config_json = ?,
        verifier_approval_digest = ?, expected_proof = ?, met = ?, held_open = ?,
        proof_kind = ?, proof_text = ?, proof_by = ?, proof_at = ?, last_verified_at = ?,
        last_command_result_json = ?
      WHERE id = ?`,
      )
      .run(
        updated.text,
        updated.status,
        updated.decider,
        updated.verifierKind,
        JSON.stringify(updated.verifierConfig),
        updated.verifierApprovalDigest,
        updated.expectedProof,
        updated.met ? 1 : 0,
        updated.heldOpen ? 1 : 0,
        updated.proofKind,
        updated.proofText,
        updated.proofBy,
        updated.proofAt,
        updated.lastVerifiedAt,
        updated.lastCommandResult ? JSON.stringify(updated.lastCommandResult) : null,
        updated.id,
      );
    emit({ kind: "check", value: updated });
    if (updated.status !== "proposed")
      this.actions.expireActionInTx(`check_proposal:${updated.id}`, emit);
    if (expireConfirmation) this.actions.expireActionInTx(`verifier_ready:${updated.id}`, emit);
    this.reconcileGoalStatusInTx(updated.goalId, emit);
    return updated;
  }

  private reconcileGoalStatusInTx(goalId: GoalId, emit: (delta: EchoDeltaEntity) => void): void {
    const goal = this.getGoal(goalId);
    if (!goal || goal.closeMode !== "all_checks" || goal.status === "paused") return;
    const activeChecks = this.listChecksForGoal(goalId).filter((c) => c.status === "active");
    const allMet = activeChecks.length > 0 && activeChecks.every((c) => c.met);
    if (allMet && goal.status !== "achieved") {
      const updated: Goal = { ...goal, status: "achieved", achievedAt: nowIso() };
      this.db
        .prepare(`UPDATE goal SET status = 'achieved', achieved_at = ? WHERE id = ?`)
        .run(updated.achievedAt, goalId);
      emit({ kind: "goal", value: updated });
    } else if (!allMet && goal.status === "achieved") {
      const updated: Goal = { ...goal, status: "active", achievedAt: null };
      this.db
        .prepare(`UPDATE goal SET status = 'active', achieved_at = NULL WHERE id = ?`)
        .run(goalId);
      emit({ kind: "goal", value: updated });
    }
  }

  /**
   * a dismissed link suggestion is never suggested again.
   */
  upsertThreadLink(input: {
    readonly actor: string;
    readonly checkId: GoalCheckId;
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly role: ThreadLink["role"];
    readonly status: ThreadLink["status"];
    readonly createdBy: ThreadLink["createdBy"];
    readonly requireUnlinked?: boolean;
  }): ThreadLink | null {
    const existing = this.db
      .prepare(
        `SELECT * FROM thread_link WHERE check_id = ? AND environment_id = ? AND thread_id = ?`,
      )
      .get(input.checkId, input.environmentId, input.threadId) as
      | Record<string, unknown>
      | undefined;

    if (existing) {
      const mapped = mapLink(existing);
      if (input.requireUnlinked && mapped.status !== "dismissed") {
        throw new EchoRpcError({
          code: "conflict",
          reason: "This thread already has a link or suggestion. Review it before continuing.",
        });
      }
      if (input.status === "suggested") {
        // A suggestion cannot revive a dismissal or downgrade a confirmed link.
        if (mapped.status === "dismissed") return null;
        if (mapped.status === "linked") return mapped;
      }
      if (mapped.status === input.status && mapped.role === input.role) {
        return mapped;
      }
      const updated: ThreadLink = { ...mapped, role: input.role, status: input.status };
      return this.transactions.commit(
        input.actor,
        "link.updated",
        "link",
        updated.id,
        { status: updated.status },
        (emit) => {
          this.db
            .prepare(`UPDATE thread_link SET role = ?, status = ? WHERE id = ?`)
            .run(updated.role, updated.status, updated.id);
          emit({ kind: "link", value: updated });
          return updated;
        },
      );
    }

    const link: ThreadLink = {
      id: newId("lnk") as ThreadLinkId,
      checkId: input.checkId,
      environmentId: input.environmentId,
      threadId: input.threadId,
      role: input.role,
      status: input.status,
      createdBy: input.createdBy,
      createdAt: nowIso(),
    };
    return this.transactions.commit(
      input.actor,
      "link.created",
      "link",
      link.id,
      { checkId: link.checkId, threadId: link.threadId, status: link.status },
      (emit) => {
        this.db
          .prepare(
            `INSERT INTO thread_link (id, check_id, environment_id, thread_id, role, status, created_by, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            link.id,
            link.checkId,
            link.environmentId,
            link.threadId,
            link.role,
            link.status,
            link.createdBy,
            link.createdAt,
          );
        emit({ kind: "link", value: link });
        return link;
      },
    );
  }

  getThreadLink(linkId: ThreadLinkId): ThreadLink | null {
    const row = this.db.prepare(`SELECT * FROM thread_link WHERE id = ?`).get(linkId) as
      | Record<string, unknown>
      | undefined;
    return row ? mapLink(row) : null;
  }

  /** Only work links in the owning Space may drive worker activity or verification. */
  listOwnedWorkLinks(
    environmentId: EnvironmentId,
    threadId: ThreadId,
    activeOnly = false,
  ): ReadonlyArray<ThreadLink> {
    return this.db
      .prepare(`
      SELECT l.* FROM thread_assignment t
      JOIN thread_link l ON l.environment_id = t.environment_id AND l.thread_id = t.thread_id
      JOIN goal_check c ON c.id = l.check_id
      JOIN goal g ON g.id = c.goal_id AND g.space_id = t.space_id
      WHERE t.environment_id = ? AND t.thread_id = ? AND l.status = 'linked' AND l.role = 'works_for'
        AND (? = 0 OR (c.status = 'active' AND g.status = 'active'))
    `)
      .all(environmentId, threadId, Number(activeOnly))
      .map(mapLink);
  }

  listLinksForThread(environmentId: EnvironmentId, threadId: ThreadId): ReadonlyArray<ThreadLink> {
    const rows = this.db
      .prepare(
        `SELECT * FROM thread_link WHERE environment_id = ? AND thread_id = ? AND status = 'linked'`,
      )
      .all(environmentId, threadId) as Array<Record<string, unknown>>;
    return rows.map(mapLink);
  }

  removeThreadLink(actor: string, linkId: ThreadLinkId): boolean {
    const existing = this.getThreadLink(linkId);
    if (!existing) return false;
    return this.transactions.commit(
      actor,
      "link.removed",
      "link",
      linkId,
      { role: existing.role },
      (emit) => {
        this.removeThreadLinkInTx(existing, emit);
        return true;
      },
    );
  }

  removeThreadLinkInTx(existing: ThreadLink, emit: (delta: EchoDeltaEntity) => void): void {
    this.db.prepare("DELETE FROM thread_link WHERE id = ?").run(existing.id);
    emit({ kind: "link_deleted", id: existing.id });
    // Removing a confirmed proof link invalidates the dependent check.
    if (existing.role !== "proof" || existing.status !== "linked") return;
    this.actions.expireActionInTx(`verifier_ready:${existing.checkId}`, emit);
    const check = this.getCheck(existing.checkId);
    if (!check?.met) return;
    this.saveCheckInTx(
      {
        updated: {
          ...check,
          met: false,
          proofKind: null,
          proofText: null,
          proofBy: null,
          proofAt: null,
        },
        expireConfirmation: false,
      },
      emit,
    );
  }
}
