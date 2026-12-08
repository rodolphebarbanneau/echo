import * as Crypto from "node:crypto";
import {
  DEFAULT_ORCHESTRATOR_PROFILE,
  DEFAULT_PROJECT_BUDGETS,
  DEFAULT_PROTECTED_BRANCHES,
  type Action,
  type ActionId,
  type ActivityEntry,
  type ActivityId,
  type Board,
  type BoardId,
  type BoardSlug,
  type BoardWidget,
  type BoardWidgetId,
  type BuiltinWidgetSlug,
  type Device,
  type DeviceGrant,
  type DeviceId,
  type EchoDeltaEntity,
  type EchoProject,
  type EchoProjectId,
  type EchoSnapshot,
  type EffectId,
  type EffectRecord,
  type EnvironmentId,
  type FleetEnvironment,
  type FleetEvent,
  type FleetEventId,
  type Goal,
  type GoalCheck,
  type GoalCheckId,
  type GoalId,
  type IsoDateTime,
  type LearnedRule,
  type LearnedRuleId,
  type ManagedThread,
  type ProjectId,
  type ProjectMember,
  type ProjectPolicy,
  type ProjectPolicyPatch,
  type ThreadId,
  type ThreadLink,
  type ThreadLinkId,
  type WakeId,
  type WakeRecord,
  type WidgetApproval,
  type WidgetId,
  type WidgetManifest,
  type WidgetRecord,
  type WidgetSize,
  type WidgetSlug,
  type WidgetSnapshot,
} from "@echo/contracts";
import type { ChangeFeed } from "../api/ChangeFeed.ts";
import type { EchoDatabase } from "./EchoDatabase.ts";

export function nowIso(): IsoDateTime {
  return new Date().toISOString() as IsoDateTime;
}

export function newId(prefix: string): string {
  return `${prefix}_${Crypto.randomUUID()}`;
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export function sha256Hex(input: string): string {
  return Crypto.createHash("sha256").update(input).digest("hex");
}

const BUILTIN_WIDGET_DEFS: ReadonlyArray<{
  readonly slug: BuiltinWidgetSlug;
  readonly defaultSize: WidgetSize;
  readonly homeDefault?: boolean;
  readonly projectDefault?: boolean;
}> = [
  { slug: "brief", defaultSize: "xl", homeDefault: true, projectDefault: true },
  { slug: "by_project", defaultSize: "xl", homeDefault: true },
  { slug: "goals", defaultSize: "xl", projectDefault: true },
  { slug: "in_progress", defaultSize: "l", homeDefault: true, projectDefault: true },
  { slug: "landed", defaultSize: "l", homeDefault: true, projectDefault: true },
  { slug: "handled_for_you", defaultSize: "l", homeDefault: true, projectDefault: true },
  { slug: "pull_requests", defaultSize: "l", homeDefault: true, projectDefault: true },
  { slug: "builds", defaultSize: "l", homeDefault: true, projectDefault: true },
  { slug: "usage_and_limits", defaultSize: "s", homeDefault: true },
  { slug: "where_it_works", defaultSize: "s", projectDefault: true },
  { slug: "rules", defaultSize: "s", projectDefault: true },
];

export class EchoStore {
  readonly database: EchoDatabase;
  readonly feed: ChangeFeed;

  constructor(database: EchoDatabase, feed: ChangeFeed) {
    this.database = database;
    this.feed = feed;
    this.seedDefaults();
  }

  private get db() {
    return this.database.db;
  }

  /** Runs a write transaction, records an ACTIVITY row, bumps revision, and publishes deltas. */
  commit<T>(
    actor: string,
    verb: string,
    subjectType: string,
    subjectId: string,
    detail: Record<string, unknown>,
    fn: (emit: (delta: EchoDeltaEntity) => void) => T,
  ): T {
    const changes: Array<EchoDeltaEntity> = [];
    let revision = 0;
    const result = this.database.transaction(() => {
      const value = fn((delta) => {
        changes.push(delta);
      });
      const activity: ActivityEntry = {
        id: newId("actv") as ActivityId,
        at: nowIso(),
        actor,
        verb,
        subjectType,
        subjectId,
        detail,
      };
      this.db
        .prepare(
          `INSERT INTO activity (id, at, actor, verb, subject_type, subject_id, detail_json)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          activity.id,
          activity.at,
          activity.actor,
          activity.verb,
          activity.subjectType,
          activity.subjectId,
          JSON.stringify(activity.detail),
        );
      changes.push({ kind: "activity", value: activity });
      revision = this.database.bumpRevision();
      return value;
    });
    this.feed.publish(revision, changes);
    return result;
  }

  // ── Client mutation idempotency ─────────────────────────────────────────────

  getCachedMutation<T>(mutationId: string): T | null {
    const row = this.db
      .prepare(`SELECT response_json FROM client_mutation WHERE mutation_id = ?`)
      .get(mutationId) as { readonly response_json: string } | undefined;
    return row ? (JSON.parse(row.response_json) as T) : null;
  }

  saveCachedMutation(mutationId: string, method: string, response: unknown): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO client_mutation (mutation_id, method, response_json, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(mutationId, method, JSON.stringify(response), nowIso());
  }

  // ── Seeding built-in widgets and default Home board ─────────────────────────

  private seedDefaults(): void {
    const now = nowIso();
    this.database.transaction(() => {
      for (const def of BUILTIN_WIDGET_DEFS) {
        const id = `builtin_${def.slug}` as WidgetId;
        this.db
          .prepare(
            `INSERT OR IGNORE INTO widget (id, kind, slug, origin, status, manifest_json, manifest_digest, code_digest, git_commit_sha, updated_at)
             VALUES (?, 'builtin', ?, 'local', 'ok', NULL, 'builtin', 'builtin', NULL, ?)`,
          )
          .run(id, def.slug, now);
      }
      const existingHome = this.db
        .prepare(`SELECT id FROM board WHERE echo_project_id IS NULL AND slug = 'board'`)
        .get() as { readonly id: string } | undefined;
      if (!existingHome) {
        const boardId = "board_home_default" as BoardId;
        this.db
          .prepare(
            `INSERT INTO board (id, echo_project_id, slug, title, position) VALUES (?, NULL, 'board', 'Board', 0)`,
          )
          .run(boardId);
        let pos = 0;
        for (const def of BUILTIN_WIDGET_DEFS) {
          if (!def.homeDefault) continue;
          this.db
            .prepare(
              `INSERT INTO board_widget (id, board_id, widget_id, size, position, hidden, config_json)
               VALUES (?, ?, ?, ?, ?, 0, '{}')`,
            )
            .run(`bw_home_${def.slug}`, boardId, `builtin_${def.slug}`, def.defaultSize, pos++);
        }
      }
    });
  }

  // ── Projects & Policies ─────────────────────────────────────────────────────

  createProject(input: {
    readonly actor: string;
    readonly name: string;
    readonly color: string;
  }): EchoProject {
    const id = newId("proj") as EchoProjectId;
    const now = nowIso();
    const project: EchoProject = {
      id,
      name: input.name,
      color: input.color,
      status: "active",
      orchestratorThreadId: null,
      createdAt: now,
    };
    const policy: ProjectPolicy = {
      echoProjectId: id,
      handleSmallThings: true,
      reviewEnabled: true,
      reviewMaxRounds: 3,
      landingMode: "ask",
      landingBranches: [],
      protectedBranches: [...DEFAULT_PROTECTED_BRANCHES],
      threadRuntimeMode: "auto",
      machines: [],
      orchestratorProfile: { ...DEFAULT_ORCHESTRATOR_PROFILE },
      budgets: { ...DEFAULT_PROJECT_BUDGETS },
      updatedAt: now,
    };
    return this.commit(input.actor, "project.created", "project", id, { name: input.name }, (emit) => {
      this.db
        .prepare(
          `INSERT INTO echo_project (id, name, color, status, orchestrator_thread_id, created_at)
           VALUES (?, ?, ?, ?, NULL, ?)`,
        )
        .run(project.id, project.name, project.color, project.status, project.createdAt);
      this.insertPolicyRow(policy);
      emit({ kind: "project", value: project });
      emit({ kind: "policy", value: policy });

      // Default project board
      const boardId = newId("brd") as BoardId;
      const board: Board = {
        id: boardId,
        echoProjectId: id,
        slug: "board" as BoardSlug,
        title: "Board",
        position: 0,
      };
      this.db
        .prepare(`INSERT INTO board (id, echo_project_id, slug, title, position) VALUES (?, ?, ?, ?, ?)`)
        .run(board.id, board.echoProjectId, board.slug, board.title, board.position);
      emit({ kind: "board", value: board });
      let pos = 0;
      for (const def of BUILTIN_WIDGET_DEFS) {
        if (!def.projectDefault) continue;
        const bw: BoardWidget = {
          id: newId("bw") as BoardWidgetId,
          boardId,
          widgetId: `builtin_${def.slug}` as WidgetId,
          size: def.defaultSize,
          position: pos++,
          hidden: false,
          config: {},
        };
        this.db
          .prepare(
            `INSERT INTO board_widget (id, board_id, widget_id, size, position, hidden, config_json)
             VALUES (?, ?, ?, ?, ?, 0, '{}')`,
          )
          .run(bw.id, bw.boardId, bw.widgetId, bw.size, bw.position);
        emit({ kind: "board_widget", value: bw });
      }
      return project;
    });
  }

  private insertPolicyRow(policy: ProjectPolicy): void {
    this.db
      .prepare(
        `INSERT INTO project_policy (
          echo_project_id, handle_small_things, review_enabled, review_max_rounds,
          landing_mode, landing_branches_json, protected_branches_json, thread_runtime_mode,
          machines_json, orchestrator_profile_json, budgets_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(echo_project_id) DO UPDATE SET
          handle_small_things = excluded.handle_small_things,
          review_enabled = excluded.review_enabled,
          review_max_rounds = excluded.review_max_rounds,
          landing_mode = excluded.landing_mode,
          landing_branches_json = excluded.landing_branches_json,
          protected_branches_json = excluded.protected_branches_json,
          thread_runtime_mode = excluded.thread_runtime_mode,
          machines_json = excluded.machines_json,
          orchestrator_profile_json = excluded.orchestrator_profile_json,
          budgets_json = excluded.budgets_json,
          updated_at = excluded.updated_at`,
      )
      .run(
        policy.echoProjectId,
        policy.handleSmallThings ? 1 : 0,
        policy.reviewEnabled ? 1 : 0,
        policy.reviewMaxRounds,
        policy.landingMode,
        JSON.stringify(policy.landingBranches),
        JSON.stringify(policy.protectedBranches),
        policy.threadRuntimeMode,
        JSON.stringify(policy.machines),
        JSON.stringify(policy.orchestratorProfile),
        JSON.stringify(policy.budgets),
        policy.updatedAt,
      );
  }

  getProject(id: EchoProjectId): EchoProject | null {
    const row = this.db.prepare(`SELECT * FROM echo_project WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapProject(row) : null;
  }

  listProjects(): ReadonlyArray<EchoProject> {
    const rows = this.db.prepare(`SELECT * FROM echo_project ORDER BY created_at ASC`).all() as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => this.mapProject(r));
  }

  updateProject(
    actor: string,
    id: EchoProjectId,
    patch: {
      readonly name?: string;
      readonly color?: string;
      readonly status?: "active" | "archived";
      readonly orchestratorThreadId?: ThreadId | null;
    },
  ): EchoProject {
    const existing = this.getProject(id);
    if (!existing) throw new Error(`EchoProject not found: ${id}`);
    const updated: EchoProject = {
      ...existing,
      ...(patch.name === undefined ? {} : { name: patch.name }),
      ...(patch.color === undefined ? {} : { color: patch.color }),
      ...(patch.status === undefined ? {} : { status: patch.status }),
      ...(patch.orchestratorThreadId === undefined
        ? {}
        : { orchestratorThreadId: patch.orchestratorThreadId }),
    };
    return this.commit(actor, "project.updated", "project", id, { ...patch }, (emit) => {
      this.db
        .prepare(
          `UPDATE echo_project SET name = ?, color = ?, status = ?, orchestrator_thread_id = ? WHERE id = ?`,
        )
        .run(
          updated.name,
          updated.color,
          updated.status,
          updated.orchestratorThreadId,
          updated.id,
        );
      emit({ kind: "project", value: updated });
      return updated;
    });
  }

  addProjectMember(
    actor: string,
    echoProjectId: EchoProjectId,
    environmentId: EnvironmentId,
    t3ProjectId: ProjectId,
  ): ProjectMember {
    const member: ProjectMember = {
      echoProjectId,
      environmentId,
      t3ProjectId,
      addedAt: nowIso(),
    };
    return this.commit(
      actor,
      "project.member_added",
      "project",
      echoProjectId,
      { environmentId, t3ProjectId },
      (emit) => {
        this.db
          .prepare(
            `INSERT OR REPLACE INTO project_member (echo_project_id, environment_id, t3_project_id, added_at)
             VALUES (?, ?, ?, ?)`,
          )
          .run(member.echoProjectId, member.environmentId, member.t3ProjectId, member.addedAt);
        emit({ kind: "member", value: member });
        return member;
      },
    );
  }

  removeProjectMember(
    actor: string,
    echoProjectId: EchoProjectId,
    environmentId: EnvironmentId,
    t3ProjectId: ProjectId,
  ): boolean {
    return this.commit(
      actor,
      "project.member_removed",
      "project",
      echoProjectId,
      { environmentId, t3ProjectId },
      (emit) => {
        const res = this.db
          .prepare(
            `DELETE FROM project_member WHERE echo_project_id = ? AND environment_id = ? AND t3_project_id = ?`,
          )
          .run(echoProjectId, environmentId, t3ProjectId);
        if (Number(res.changes) > 0) {
          emit({ kind: "member_deleted", echoProjectId, environmentId, t3ProjectId });
          return true;
        }
        return false;
      },
    );
  }

  findEchoProjectForMember(
    environmentId: EnvironmentId,
    t3ProjectId: ProjectId,
  ): EchoProjectId | null {
    const row = this.db
      .prepare(
        `SELECT echo_project_id FROM project_member WHERE environment_id = ? AND t3_project_id = ? LIMIT 1`,
      )
      .get(environmentId, t3ProjectId) as { readonly echo_project_id: string } | undefined;
    return row ? (row.echo_project_id as EchoProjectId) : null;
  }

  getPolicy(echoProjectId: EchoProjectId): ProjectPolicy | null {
    const row = this.db
      .prepare(`SELECT * FROM project_policy WHERE echo_project_id = ?`)
      .get(echoProjectId) as Record<string, unknown> | undefined;
    return row ? this.mapPolicy(row) : null;
  }

  updatePolicy(
    actor: string,
    echoProjectId: EchoProjectId,
    patch: ProjectPolicyPatch,
  ): ProjectPolicy {
    const existing = this.getPolicy(echoProjectId);
    if (!existing) throw new Error(`Policy not found for project: ${echoProjectId}`);
    const updated: ProjectPolicy = {
      ...existing,
      ...(patch.handleSmallThings === undefined ? {} : { handleSmallThings: patch.handleSmallThings }),
      ...(patch.reviewEnabled === undefined ? {} : { reviewEnabled: patch.reviewEnabled }),
      ...(patch.reviewMaxRounds === undefined ? {} : { reviewMaxRounds: patch.reviewMaxRounds }),
      ...(patch.landingMode === undefined ? {} : { landingMode: patch.landingMode }),
      ...(patch.landingBranches === undefined ? {} : { landingBranches: patch.landingBranches }),
      ...(patch.protectedBranches === undefined ? {} : { protectedBranches: patch.protectedBranches }),
      ...(patch.threadRuntimeMode === undefined ? {} : { threadRuntimeMode: patch.threadRuntimeMode }),
      ...(patch.machines === undefined ? {} : { machines: patch.machines }),
      ...(patch.orchestratorProfile === undefined
        ? {}
        : { orchestratorProfile: patch.orchestratorProfile }),
      ...(patch.budgets === undefined ? {} : { budgets: patch.budgets }),
      updatedAt: nowIso(),
    };
    return this.commit(actor, "policy.updated", "policy", echoProjectId, { ...patch }, (emit) => {
      this.insertPolicyRow(updated);
      emit({ kind: "policy", value: updated });
      return updated;
    });
  }

  addLearnedRule(
    actor: string,
    echoProjectId: EchoProjectId,
    text: string,
    sourceActionId: ActionId | null,
  ): LearnedRule {
    const rule: LearnedRule = {
      id: newId("rule") as LearnedRuleId,
      echoProjectId,
      text,
      enabled: true,
      sourceActionId,
      createdAt: nowIso(),
    };
    return this.commit(actor, "rule.created", "rule", rule.id, { echoProjectId, text }, (emit) => {
      this.db
        .prepare(
          `INSERT INTO learned_rule (id, echo_project_id, text, enabled, source_action_id, created_at)
           VALUES (?, ?, ?, 1, ?, ?)`,
        )
        .run(rule.id, rule.echoProjectId, rule.text, rule.sourceActionId, rule.createdAt);
      emit({ kind: "rule", value: rule });
      return rule;
    });
  }

  toggleLearnedRule(actor: string, ruleId: LearnedRuleId, enabled: boolean): LearnedRule {
    const row = this.db.prepare(`SELECT * FROM learned_rule WHERE id = ?`).get(ruleId) as
      | Record<string, unknown>
      | undefined;
    if (!row) throw new Error(`LearnedRule not found: ${ruleId}`);
    const updated: LearnedRule = { ...this.mapRule(row), enabled };
    return this.commit(actor, "rule.toggled", "rule", ruleId, { enabled }, (emit) => {
      this.db.prepare(`UPDATE learned_rule SET enabled = ? WHERE id = ?`).run(enabled ? 1 : 0, ruleId);
      emit({ kind: "rule", value: updated });
      return updated;
    });
  }

  deleteLearnedRule(actor: string, ruleId: LearnedRuleId): boolean {
    return this.commit(actor, "rule.deleted", "rule", ruleId, {}, (emit) => {
      const res = this.db.prepare(`DELETE FROM learned_rule WHERE id = ?`).run(ruleId);
      if (Number(res.changes) > 0) {
        emit({ kind: "rule_deleted", id: ruleId });
        return true;
      }
      return false;
    });
  }

  listRulesForProject(echoProjectId: EchoProjectId, onlyEnabled = false): ReadonlyArray<LearnedRule> {
    const rows = this.db
      .prepare(
        onlyEnabled
          ? `SELECT * FROM learned_rule WHERE echo_project_id = ? AND enabled = 1 ORDER BY created_at ASC`
          : `SELECT * FROM learned_rule WHERE echo_project_id = ? ORDER BY created_at DESC`,
      )
      .all(echoProjectId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapRule(r));
  }

  // ── Goals, Checks & Links ───────────────────────────────────────────────────

  createGoal(input: {
    readonly actor: string;
    readonly echoProjectId: EchoProjectId;
    readonly title: string;
    readonly dueAt?: IsoDateTime | null;
    readonly closeMode?: Goal["closeMode"];
    readonly loopEnabled?: boolean;
    readonly loopSchedule?: string | null;
  }): Goal {
    const goal: Goal = {
      id: newId("goal") as GoalId,
      echoProjectId: input.echoProjectId,
      title: input.title,
      dueAt: input.dueAt ?? null,
      closeMode: input.closeMode ?? "all_checks",
      status: "active",
      loopEnabled: input.loopEnabled ?? false,
      loopSchedule: input.loopSchedule ?? null,
      createdAt: nowIso(),
      achievedAt: null,
    };
    return this.commit(input.actor, "goal.created", "goal", goal.id, { title: goal.title }, (emit) => {
      this.db
        .prepare(
          `INSERT INTO goal (id, echo_project_id, title, due_at, close_mode, status, loop_enabled, loop_schedule, created_at, achieved_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        )
        .run(
          goal.id,
          goal.echoProjectId,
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
    });
  }

  getGoal(goalId: GoalId): Goal | null {
    const row = this.db.prepare(`SELECT * FROM goal WHERE id = ?`).get(goalId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapGoal(row) : null;
  }

  updateGoal(
    actor: string,
    goalId: GoalId,
    patch: Partial<
      Pick<Goal, "title" | "dueAt" | "closeMode" | "status" | "loopEnabled" | "loopSchedule" | "achievedAt">
    >,
  ): Goal {
    const existing = this.getGoal(goalId);
    if (!existing) throw new Error(`Goal not found: ${goalId}`);
    const updated: Goal = { ...existing, ...patch };
    return this.commit(actor, "goal.updated", "goal", goalId, { ...patch }, (emit) => {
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
      return updated;
    });
  }

  /**
   * Enforces Invariant I2: decider === "echo" requires verifierKind !== "none".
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
      throw new Error("Invariant I2 violation: a check with decider='echo' MUST have a verifier other than 'none'.");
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
    };
    return this.commit(input.actor, "check.created", "check", check.id, { goalId: check.goalId }, (emit) => {
      this.insertCheckRow(check);
      emit({ kind: "check", value: check });
      this.reconcileGoalStatusInTx(check.goalId, emit);
      return check;
    });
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
    return row ? this.mapCheck(row) : null;
  }

  listChecksForGoal(goalId: GoalId): ReadonlyArray<GoalCheck> {
    const rows = this.db
      .prepare(`SELECT * FROM goal_check WHERE goal_id = ? AND status != 'removed' ORDER BY position ASC`)
      .all(goalId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapCheck(r));
  }

  listActiveVerifiableChecks(): ReadonlyArray<GoalCheck> {
    const rows = this.db
      .prepare(
        `SELECT gc.* FROM goal_check gc
         JOIN goal g ON g.id = gc.goal_id
         WHERE gc.status = 'active'
           AND gc.verifier_kind != 'none'
           AND g.status != 'paused'`,
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapCheck(r));
  }

  /**
   * Updates check fields while enforcing Invariants I1, I2, I3 and reconciling Goal status.
   * `caller` MUST be "user" or "verifier" to alter `met` (I1).
   */
  updateCheck(
    actor: string,
    caller: "user" | "verifier" | "system",
    checkId: GoalCheckId,
    patch: Partial<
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
      >
    >,
  ): GoalCheck {
    const existing = this.getCheck(checkId);
    if (!existing) throw new Error(`GoalCheck not found: ${checkId}`);

    if (patch.met !== undefined && caller === "system") {
      throw new Error("Invariant I1 violation: only CheckVerifier or a user session may set check.met.");
    }

    const nextDecider = patch.decider ?? existing.decider;
    const nextConfig = patch.verifierConfig ?? existing.verifierConfig;
    if (nextDecider === "echo" && nextConfig.kind === "none") {
      throw new Error("Invariant I2 violation: a check with decider='echo' MUST have a verifier other than 'none'.");
    }

    // Invariant I3: heldOpen prevents verifier from marking check met.
    if (caller === "verifier" && existing.heldOpen && patch.met === true) {
      throw new Error("Invariant I3 violation: check is heldOpen and cannot be auto-marked met.");
    }

    // Command approval digest falls when command text changes (Spec 5.2)
    let nextApprovalDigest =
      patch.verifierApprovalDigest !== undefined
        ? patch.verifierApprovalDigest
        : existing.verifierApprovalDigest;
    if (
      patch.verifierConfig !== undefined &&
      canonicalJson(patch.verifierConfig) !== canonicalJson(existing.verifierConfig)
    ) {
      nextApprovalDigest = null;
    }

    const updated: GoalCheck = {
      ...existing,
      ...patch,
      verifierKind: nextConfig.kind,
      verifierConfig: nextConfig,
      verifierApprovalDigest: nextApprovalDigest,
    };

    return this.commit(actor, "check.updated", "check", checkId, { caller, met: updated.met }, (emit) => {
      this.db
        .prepare(
          `UPDATE goal_check SET
            text = ?, status = ?, decider = ?, verifier_kind = ?, verifier_config_json = ?,
            verifier_approval_digest = ?, expected_proof = ?, met = ?, held_open = ?,
            proof_kind = ?, proof_text = ?, proof_by = ?, proof_at = ?, last_verified_at = ?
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
          updated.id,
        );
      emit({ kind: "check", value: updated });
      this.reconcileGoalStatusInTx(updated.goalId, emit);
      return updated;
    });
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
   * Enforces Invariant I13: a dismissed link suggestion is never suggested again.
   */
  upsertThreadLink(input: {
    readonly actor: string;
    readonly checkId: GoalCheckId;
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly role: ThreadLink["role"];
    readonly status: ThreadLink["status"];
    readonly createdBy: ThreadLink["createdBy"];
  }): ThreadLink | null {
    const existing = this.db
      .prepare(
        `SELECT * FROM thread_link WHERE check_id = ? AND environment_id = ? AND thread_id = ?`,
      )
      .get(input.checkId, input.environmentId, input.threadId) as Record<string, unknown> | undefined;

    if (existing) {
      const mapped = this.mapLink(existing);
      if (mapped.status === "dismissed" && input.status === "suggested") {
        // Invariant I13: dismissed suggestions are never re-suggested.
        return null;
      }
      if (mapped.status === input.status && mapped.role === input.role) {
        return mapped;
      }
      const updated: ThreadLink = { ...mapped, role: input.role, status: input.status };
      return this.commit(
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
    return this.commit(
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
    return row ? this.mapLink(row) : null;
  }

  listLinksForThread(environmentId: EnvironmentId, threadId: ThreadId): ReadonlyArray<ThreadLink> {
    const rows = this.db
      .prepare(
        `SELECT * FROM thread_link WHERE environment_id = ? AND thread_id = ? AND status = 'linked'`,
      )
      .all(environmentId, threadId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapLink(r));
  }

  removeThreadLink(actor: string, linkId: ThreadLinkId): boolean {
    const existing = this.getThreadLink(linkId);
    if (!existing) return false;
    return this.commit(actor, "link.removed", "link", linkId, { role: existing.role }, (emit) => {
      this.db.prepare(`DELETE FROM thread_link WHERE id = ?`).run(linkId);
      emit({ kind: "link_deleted", id: linkId });
      // Spec 4.3: removing a link with role='proof' sets met=false
      if (existing.role === "proof") {
        const check = this.getCheck(existing.checkId);
        if (check && check.met) {
          const unmet: GoalCheck = {
            ...check,
            met: false,
            proofKind: null,
            proofText: null,
            proofBy: null,
            proofAt: null,
          };
          this.db
            .prepare(
              `UPDATE goal_check SET met = 0, proof_kind = NULL, proof_text = NULL, proof_by = NULL, proof_at = NULL WHERE id = ?`,
            )
            .run(check.id);
          emit({ kind: "check", value: unmet });
          this.reconcileGoalStatusInTx(check.goalId, emit);
        }
      }
      return true;
    });
  }

  // ── Actions & Effects ───────────────────────────────────────────────────────

  upsertAction(
    actor: string,
    input: Omit<Action, "id" | "createdAt" | "payloadDigest"> & { readonly id?: ActionId },
  ): Action {
    const existingRow = this.db
      .prepare(`SELECT * FROM action WHERE dedupe_key = ?`)
      .get(input.dedupeKey) as Record<string, unknown> | undefined;

    const payloadDigest = input.effect ? sha256Hex(canonicalJson(input.effect)) : null;

    if (existingRow) {
      const existing = this.mapAction(existingRow);
      const updated: Action = {
        ...existing,
        ...input,
        id: existing.id,
        createdAt: existing.createdAt,
        payloadDigest,
      };
      return this.commit(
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

    const action: Action = {
      ...input,
      id: input.id ?? (newId("act") as ActionId),
      payloadDigest,
      createdAt: nowIso(),
    };
    return this.commit(
      actor,
      "action.created",
      "action",
      action.id,
      { kind: action.kind, source: action.source },
      (emit) => {
        this.saveActionRow(action);
        emit({ kind: "action", value: action });
        return action;
      },
    );
  }

  private saveActionRow(a: Action): void {
    this.db
      .prepare(
        `INSERT INTO action (
          id, echo_project_id, check_id, environment_id, thread_id, source, source_ref, dedupe_key,
          kind, rank, ask, summary, options_json, steps_json, recommendation_json, evidence_json,
          effect_json, payload_digest, status, snoozed_until, resolved_by, resolution_json,
          undo_json, created_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          echo_project_id = excluded.echo_project_id,
          check_id = excluded.check_id,
          kind = excluded.kind,
          rank = excluded.rank,
          ask = excluded.ask,
          summary = excluded.summary,
          options_json = excluded.options_json,
          steps_json = excluded.steps_json,
          recommendation_json = excluded.recommendation_json,
          evidence_json = excluded.evidence_json,
          effect_json = excluded.effect_json,
          payload_digest = excluded.payload_digest,
          status = excluded.status,
          snoozed_until = excluded.snoozed_until,
          resolved_by = excluded.resolved_by,
          resolution_json = excluded.resolution_json,
          undo_json = excluded.undo_json,
          resolved_at = excluded.resolved_at`,
      )
      .run(
        a.id,
        a.echoProjectId,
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
        a.effect ? JSON.stringify(a.effect) : null,
        a.payloadDigest,
        a.status,
        a.snoozedUntil,
        a.resolvedBy,
        a.resolution ? JSON.stringify(a.resolution) : null,
        a.undo ? JSON.stringify(a.undo) : null,
        a.createdAt,
        a.resolvedAt,
      );
  }

  getAction(id: ActionId): Action | null {
    const row = this.db.prepare(`SELECT * FROM action WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapAction(row) : null;
  }

  findActionByDedupeKey(dedupeKey: string): Action | null {
    const row = this.db.prepare(`SELECT * FROM action WHERE dedupe_key = ?`).get(dedupeKey) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapAction(row) : null;
  }

  listActions(filter?: {
    readonly echoProjectId?: EchoProjectId | null;
    readonly status?: Action["status"];
  }): ReadonlyArray<Action> {
    let sql = `SELECT * FROM action WHERE 1=1`;
    const params: Array<string> = [];
    if (filter?.echoProjectId !== undefined && filter.echoProjectId !== null) {
      sql += ` AND echo_project_id = ?`;
      params.push(filter.echoProjectId);
    }
    if (filter?.status !== undefined) {
      sql += ` AND status = ?`;
      params.push(filter.status);
    }
    sql += ` ORDER BY rank ASC, created_at ASC`;
    const rows = this.db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAction(r));
  }

  updateAction(actor: string, action: Action, verb = "action.updated"): Action {
    return this.commit(actor, verb, "action", action.id, { status: action.status }, (emit) => {
      this.saveActionRow(action);
      emit({ kind: "action", value: action });
      return action;
    });
  }

  /**
   * Invariant I4: commits EFFECT row with gateVerdict before execution.
   */
  recordEffect(actor: string, effect: EffectRecord): EffectRecord {
    return this.commit(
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
              gate_verdict, gate_reason, status, t3_command_id, attempts, created_at, finished_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
          );
        emit({ kind: "effect", value: effect });
        return effect;
      },
    );
  }

  listExecutingEffects(): ReadonlyArray<EffectRecord> {
    const rows = this.db
      .prepare(`SELECT * FROM effect_row WHERE status = 'executing' ORDER BY created_at ASC`)
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapEffect(r));
  }

  // ── Wakes, Managed Threads, Fleet & Events ──────────────────────────────────

  saveWake(actor: string, wake: WakeRecord): WakeRecord {
    return this.commit(actor, "wake.saved", "wake", wake.id, { status: wake.status }, (emit) => {
      this.db
        .prepare(
          `INSERT INTO wake (id, echo_project_id, reason, events_json, status, orchestrator_thread_id, run_id, tool_calls, created_at, settled_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             status = excluded.status,
             orchestrator_thread_id = excluded.orchestrator_thread_id,
             run_id = excluded.run_id,
             tool_calls = excluded.tool_calls,
             settled_at = excluded.settled_at`,
        )
        .run(
          wake.id,
          wake.echoProjectId,
          wake.reason,
          JSON.stringify(wake.eventIds),
          wake.status,
          wake.orchestratorThreadId,
          wake.runId,
          wake.toolCalls,
          wake.createdAt,
          wake.settledAt,
        );
      emit({ kind: "wake", value: wake });
      return wake;
    });
  }

  countWakesSince(echoProjectId: EchoProjectId, sinceIso: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM wake WHERE echo_project_id = ? AND created_at >= ? AND status != 'skipped'`,
      )
      .get(echoProjectId, sinceIso) as { readonly cnt: number };
    return row.cnt;
  }

  getManagedThread(environmentId: EnvironmentId, threadId: ThreadId): ManagedThread | null {
    const row = this.db
      .prepare(`SELECT * FROM managed_thread WHERE environment_id = ? AND thread_id = ?`)
      .get(environmentId, threadId) as Record<string, unknown> | undefined;
    return row ? this.mapManagedThread(row) : null;
  }

  upsertManagedThread(actor: string, thread: ManagedThread): ManagedThread {
    return this.commit(
      actor,
      "managed_thread.updated",
      "managed_thread",
      `${thread.environmentId}:${thread.threadId}`,
      { managed: thread.managed, purpose: thread.purpose },
      (emit) => {
        this.db
          .prepare(
            `INSERT INTO managed_thread (environment_id, thread_id, echo_project_id, launched_by_echo, managed, purpose, auto_follow_ups, review_round)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(environment_id, thread_id) DO UPDATE SET
               echo_project_id = excluded.echo_project_id,
               managed = excluded.managed,
               purpose = excluded.purpose,
               auto_follow_ups = excluded.auto_follow_ups,
               review_round = excluded.review_round`,
          )
          .run(
            thread.environmentId,
            thread.threadId,
            thread.echoProjectId,
            thread.launchedByEcho ? 1 : 0,
            thread.managed ? 1 : 0,
            thread.purpose,
            thread.autoFollowUps,
            thread.reviewRound,
          );
        emit({ kind: "managed_thread", value: thread });
        return thread;
      },
    );
  }

  recordFleetEvent(event: FleetEvent): boolean {
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO fleet_event (id, environment_id, thread_id, run_id, type, payload_json, dedupe_key, observed_at, processed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.id,
        event.environmentId,
        event.threadId,
        event.runId,
        event.type,
        JSON.stringify(event.payload),
        event.dedupeKey,
        event.observedAt,
        event.processedAt,
      );
    return Number(res.changes) > 0;
  }

  markFleetEventProcessed(eventId: FleetEventId): void {
    this.db
      .prepare(`UPDATE fleet_event SET processed_at = ? WHERE id = ?`)
      .run(nowIso(), eventId);
  }

  saveEnvironment(actor: string, env: FleetEnvironment): FleetEnvironment {
    return this.commit(
      actor,
      "environment.saved",
      "environment",
      env.environmentId,
      { status: env.status, role: env.role },
      (emit) => {
        this.db
          .prepare(
            `INSERT INTO environment (
              environment_id, name, role, endpoint_url, session_secret_ref, scopes_json,
              status, t3_version, capabilities_json, version_warning, last_seen_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(environment_id) DO UPDATE SET
              name = excluded.name,
              role = excluded.role,
              endpoint_url = excluded.endpoint_url,
              session_secret_ref = excluded.session_secret_ref,
              scopes_json = excluded.scopes_json,
              status = excluded.status,
              t3_version = excluded.t3_version,
              capabilities_json = excluded.capabilities_json,
              version_warning = excluded.version_warning,
              last_seen_at = excluded.last_seen_at`,
          )
          .run(
            env.environmentId,
            env.name,
            env.role,
            env.endpointUrl,
            env.sessionSecretRef,
            JSON.stringify(env.scopes),
            env.status,
            env.t3Version,
            JSON.stringify(env.capabilities),
            env.versionWarning,
            env.lastSeenAt,
          );
        emit({ kind: "environment", value: env });
        return env;
      },
    );
  }

  getEnvironment(environmentId: EnvironmentId): FleetEnvironment | null {
    const row = this.db
      .prepare(`SELECT * FROM environment WHERE environment_id = ?`)
      .get(environmentId) as Record<string, unknown> | undefined;
    return row ? this.mapEnvironment(row) : null;
  }

  listEnvironments(): ReadonlyArray<FleetEnvironment> {
    const rows = this.db.prepare(`SELECT * FROM environment ORDER BY name ASC`).all() as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => this.mapEnvironment(r));
  }

  saveDevice(actor: string, device: Device): Device {
    return this.commit(actor, "device.saved", "device", device.id, { label: device.label }, (emit) => {
      this.db
        .prepare(
          `INSERT INTO device (id, label, master_session_id, enrolled_at, last_seen_at, revoked_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             label = excluded.label,
             last_seen_at = excluded.last_seen_at,
             revoked_at = excluded.revoked_at`,
        )
        .run(
          device.id,
          device.label,
          device.masterSessionId,
          device.enrolledAt,
          device.lastSeenAt,
          device.revokedAt,
        );
      emit({ kind: "device", value: device });
      return device;
    });
  }

  saveDeviceGrant(actor: string, grant: DeviceGrant): DeviceGrant {
    return this.commit(
      actor,
      "device.grant_saved",
      "device",
      grant.deviceId,
      { environmentId: grant.environmentId },
      (emit) => {
        this.db
          .prepare(
            `INSERT INTO device_grant (device_id, environment_id, worker_session_id, scopes_json, issued_at, revoked_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(device_id, environment_id) DO UPDATE SET
               worker_session_id = excluded.worker_session_id,
               scopes_json = excluded.scopes_json,
               revoked_at = excluded.revoked_at`,
          )
          .run(
            grant.deviceId,
            grant.environmentId,
            grant.workerSessionId,
            JSON.stringify(grant.scopes),
            grant.issuedAt,
            grant.revokedAt,
          );
        emit({ kind: "device_grant", value: grant });
        return grant;
      },
    );
  }

  getDevice(deviceId: DeviceId): Device | null {
    const row = this.db.prepare(`SELECT * FROM device WHERE id = ?`).get(deviceId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapDevice(row) : null;
  }

  listDeviceGrants(deviceId: DeviceId): ReadonlyArray<DeviceGrant> {
    const rows = this.db
      .prepare(`SELECT * FROM device_grant WHERE device_id = ?`)
      .all(deviceId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapDeviceGrant(r));
  }

  // ── Boards & Widgets ────────────────────────────────────────────────────────

  createBoard(
    actor: string,
    echoProjectId: EchoProjectId | null,
    slug: BoardSlug,
    title: string,
  ): Board {
    const maxRow = this.db
      .prepare(
        echoProjectId === null
          ? `SELECT COALESCE(MAX(position), -1) AS maxPos FROM board WHERE echo_project_id IS NULL`
          : `SELECT COALESCE(MAX(position), -1) AS maxPos FROM board WHERE echo_project_id = ?`,
      )
      .get(...(echoProjectId === null ? [] : [echoProjectId])) as { readonly maxPos: number };
    const board: Board = {
      id: newId("brd") as BoardId,
      echoProjectId,
      slug,
      title,
      position: maxRow.maxPos + 1,
    };
    return this.commit(actor, "board.created", "board", board.id, { slug, title }, (emit) => {
      this.db
        .prepare(`INSERT INTO board (id, echo_project_id, slug, title, position) VALUES (?, ?, ?, ?, ?)`)
        .run(board.id, board.echoProjectId, board.slug, board.title, board.position);
      emit({ kind: "board", value: board });
      return board;
    });
  }

  renameBoard(actor: string, boardId: BoardId, title: string): Board {
    const row = this.db.prepare(`SELECT * FROM board WHERE id = ?`).get(boardId) as
      | Record<string, unknown>
      | undefined;
    if (!row) throw new Error(`Board not found: ${boardId}`);
    const updated: Board = { ...this.mapBoard(row), title };
    return this.commit(actor, "board.renamed", "board", boardId, { title }, (emit) => {
      this.db.prepare(`UPDATE board SET title = ? WHERE id = ?`).run(title, boardId);
      emit({ kind: "board", value: updated });
      return updated;
    });
  }

  deleteBoard(actor: string, boardId: BoardId): boolean {
    return this.commit(actor, "board.deleted", "board", boardId, {}, (emit) => {
      const res = this.db.prepare(`DELETE FROM board WHERE id = ?`).run(boardId);
      if (Number(res.changes) > 0) {
        emit({ kind: "board_deleted", id: boardId });
        return true;
      }
      return false;
    });
  }

  placeBoardWidget(
    actor: string,
    boardId: BoardId,
    widgetId: WidgetId,
    size: WidgetSize,
    position?: number,
  ): BoardWidget {
    const maxRow = this.db
      .prepare(`SELECT COALESCE(MAX(position), -1) AS maxPos FROM board_widget WHERE board_id = ?`)
      .get(boardId) as { readonly maxPos: number };
    const bw: BoardWidget = {
      id: newId("bw") as BoardWidgetId,
      boardId,
      widgetId,
      size,
      position: position ?? maxRow.maxPos + 1,
      hidden: false,
      config: {},
    };
    return this.commit(actor, "board.widget_placed", "board_widget", bw.id, { boardId, widgetId }, (emit) => {
      this.db
        .prepare(
          `INSERT INTO board_widget (id, board_id, widget_id, size, position, hidden, config_json)
           VALUES (?, ?, ?, ?, ?, 0, '{}')`,
        )
        .run(bw.id, bw.boardId, bw.widgetId, bw.size, bw.position);
      emit({ kind: "board_widget", value: bw });
      return bw;
    });
  }

  updateBoardWidget(
    actor: string,
    boardWidgetId: BoardWidgetId,
    patch: Partial<Pick<BoardWidget, "size" | "position" | "hidden" | "config">>,
  ): BoardWidget {
    const row = this.db.prepare(`SELECT * FROM board_widget WHERE id = ?`).get(boardWidgetId) as
      | Record<string, unknown>
      | undefined;
    if (!row) throw new Error(`BoardWidget not found: ${boardWidgetId}`);
    const updated: BoardWidget = { ...this.mapBoardWidget(row), ...patch };
    return this.commit(actor, "board.widget_updated", "board_widget", boardWidgetId, { ...patch }, (emit) => {
      this.db
        .prepare(
          `UPDATE board_widget SET size = ?, position = ?, hidden = ?, config_json = ? WHERE id = ?`,
        )
        .run(
          updated.size,
          updated.position,
          updated.hidden ? 1 : 0,
          JSON.stringify(updated.config),
          updated.id,
        );
      emit({ kind: "board_widget", value: updated });
      return updated;
    });
  }

  removeBoardWidget(actor: string, boardWidgetId: BoardWidgetId): boolean {
    return this.commit(actor, "board.widget_removed", "board_widget", boardWidgetId, {}, (emit) => {
      const res = this.db.prepare(`DELETE FROM board_widget WHERE id = ?`).run(boardWidgetId);
      if (Number(res.changes) > 0) {
        emit({ kind: "board_widget_deleted", id: boardWidgetId });
        return true;
      }
      return false;
    });
  }

  saveWidget(actor: string, widget: WidgetRecord): WidgetRecord {
    return this.commit(actor, "widget.saved", "widget", widget.id, { slug: widget.slug, status: widget.status }, (emit) => {
      this.db
        .prepare(
          `INSERT INTO widget (id, kind, slug, origin, status, manifest_json, manifest_digest, code_digest, git_commit_sha, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             status = excluded.status,
             manifest_json = excluded.manifest_json,
             manifest_digest = excluded.manifest_digest,
             code_digest = excluded.code_digest,
             git_commit_sha = excluded.git_commit_sha,
             updated_at = excluded.updated_at`,
        )
        .run(
          widget.id,
          widget.kind,
          widget.slug,
          widget.origin,
          widget.status,
          widget.manifest ? JSON.stringify(widget.manifest) : null,
          widget.manifestDigest,
          widget.codeDigest,
          widget.gitCommitSha,
          widget.updatedAt,
        );
      emit({ kind: "widget", value: widget });
      return widget;
    });
  }

  getWidget(widgetId: WidgetId): WidgetRecord | null {
    const row = this.db.prepare(`SELECT * FROM widget WHERE id = ?`).get(widgetId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapWidget(row) : null;
  }

  getWidgetBySlug(slug: WidgetSlug): WidgetRecord | null {
    const row = this.db.prepare(`SELECT * FROM widget WHERE slug = ?`).get(slug) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapWidget(row) : null;
  }

  saveWidgetApproval(actor: string, approval: WidgetApproval): WidgetApproval {
    return this.commit(
      actor,
      "widget.approved",
      "widget",
      approval.widgetId,
      { capabilitiesDigest: approval.capabilitiesDigest, codeDigest: approval.codeDigest },
      (emit) => {
        this.db
          .prepare(`UPDATE widget_approval SET revoked_at = ? WHERE widget_id = ? AND revoked_at IS NULL`)
          .run(nowIso(), approval.widgetId);
        this.db
          .prepare(
            `INSERT INTO widget_approval (widget_id, capabilities_digest, code_digest, approved_by_session_id, approved_at, revoked_at)
             VALUES (?, ?, ?, ?, ?, NULL)`,
          )
          .run(
            approval.widgetId,
            approval.capabilitiesDigest,
            approval.codeDigest,
            approval.approvedBySessionId,
            approval.approvedAt,
          );
        emit({ kind: "widget_approval", value: approval });
        return approval;
      },
    );
  }

  getActiveWidgetApproval(widgetId: WidgetId): WidgetApproval | null {
    const row = this.db
      .prepare(`SELECT * FROM widget_approval WHERE widget_id = ? AND revoked_at IS NULL ORDER BY approved_at DESC LIMIT 1`)
      .get(widgetId) as Record<string, unknown> | undefined;
    return row ? this.mapWidgetApproval(row) : null;
  }

  saveWidgetSnapshot(actor: string, snapshot: WidgetSnapshot): WidgetSnapshot {
    return this.commit(
      actor,
      "widget.refreshed",
      "widget",
      snapshot.widgetId,
      { size: snapshot.size, hasError: snapshot.error !== null },
      (emit) => {
        this.db
          .prepare(
            `INSERT INTO widget_snapshot (widget_id, size, config_digest, tree_json, data_json, error, refreshed_at, duration_ms)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(widget_id, size, config_digest) DO UPDATE SET
               tree_json = excluded.tree_json,
               data_json = excluded.data_json,
               error = excluded.error,
               refreshed_at = excluded.refreshed_at,
               duration_ms = excluded.duration_ms`,
          )
          .run(
            snapshot.widgetId,
            snapshot.size,
            snapshot.configDigest,
            snapshot.tree ? JSON.stringify(snapshot.tree) : null,
            snapshot.data === undefined ? null : JSON.stringify(snapshot.data),
            snapshot.error,
            snapshot.refreshedAt,
            snapshot.durationMs,
          );
        emit({ kind: "widget_snapshot", value: snapshot });
        return snapshot;
      },
    );
  }

  // ── Full Snapshot ───────────────────────────────────────────────────────────

  getSnapshot(): EchoSnapshot {
    const all = (table: string, order = "") =>
      this.db.prepare(`SELECT * FROM ${table} ${order}`).all() as Array<Record<string, unknown>>;
    return {
      revision: this.database.getRevision(),
      projects: all("echo_project", "ORDER BY created_at ASC").map((r) => this.mapProject(r)),
      members: all("project_member").map((r) => this.mapMember(r)),
      policies: all("project_policy").map((r) => this.mapPolicy(r)),
      rules: all("learned_rule", "ORDER BY created_at DESC").map((r) => this.mapRule(r)),
      goals: all("goal", "ORDER BY created_at ASC").map((r) => this.mapGoal(r)),
      checks: all("goal_check", "ORDER BY position ASC").map((r) => this.mapCheck(r)),
      links: all("thread_link").map((r) => this.mapLink(r)),
      actions: all("action", "ORDER BY rank ASC, created_at ASC").map((r) => this.mapAction(r)),
      effects: all("effect_row", "ORDER BY created_at DESC LIMIT 200").map((r) => this.mapEffect(r)),
      wakes: all("wake", "ORDER BY created_at DESC LIMIT 100").map((r) => this.mapWake(r)),
      environments: all("environment").map((r) => this.mapEnvironment(r)),
      devices: all("device").map((r) => this.mapDevice(r)),
      deviceGrants: all("device_grant").map((r) => this.mapDeviceGrant(r)),
      managedThreads: all("managed_thread").map((r) => this.mapManagedThread(r)),
      boards: all("board", "ORDER BY position ASC").map((r) => this.mapBoard(r)),
      boardWidgets: all("board_widget", "ORDER BY position ASC").map((r) => this.mapBoardWidget(r)),
      widgets: all("widget", "ORDER BY slug ASC").map((r) => this.mapWidget(r)),
      widgetApprovals: all("widget_approval").map((r) => this.mapWidgetApproval(r)),
      widgetSnapshots: all("widget_snapshot").map((r) => this.mapWidgetSnapshot(r)),
      recentActivity: all("activity", "ORDER BY at DESC LIMIT 100").map((r) => this.mapActivity(r)),
    };
  }

  // ── Row Mappers ─────────────────────────────────────────────────────────────

  private mapProject(r: Record<string, unknown>): EchoProject {
    return {
      id: r.id as EchoProjectId,
      name: String(r.name),
      color: String(r.color),
      status: r.status as EchoProject["status"],
      orchestratorThreadId: (r.orchestrator_thread_id as ThreadId | null) ?? null,
      createdAt: r.created_at as IsoDateTime,
    };
  }

  private mapMember(r: Record<string, unknown>): ProjectMember {
    return {
      echoProjectId: r.echo_project_id as EchoProjectId,
      environmentId: r.environment_id as EnvironmentId,
      t3ProjectId: r.t3_project_id as ProjectId,
      addedAt: r.added_at as IsoDateTime,
    };
  }

  private mapPolicy(r: Record<string, unknown>): ProjectPolicy {
    return {
      echoProjectId: r.echo_project_id as EchoProjectId,
      handleSmallThings: Boolean(r.handle_small_things),
      reviewEnabled: Boolean(r.review_enabled),
      reviewMaxRounds: Number(r.review_max_rounds),
      landingMode: r.landing_mode as ProjectPolicy["landingMode"],
      landingBranches: JSON.parse(String(r.landing_branches_json)),
      protectedBranches: JSON.parse(String(r.protected_branches_json)),
      threadRuntimeMode: r.thread_runtime_mode as ProjectPolicy["threadRuntimeMode"],
      machines: JSON.parse(String(r.machines_json)),
      orchestratorProfile: JSON.parse(String(r.orchestrator_profile_json)),
      budgets: JSON.parse(String(r.budgets_json)),
      updatedAt: r.updated_at as IsoDateTime,
    };
  }

  private mapRule(r: Record<string, unknown>): LearnedRule {
    return {
      id: r.id as LearnedRuleId,
      echoProjectId: r.echo_project_id as EchoProjectId,
      text: String(r.text),
      enabled: Boolean(r.enabled),
      sourceActionId: (r.source_action_id as ActionId | null) ?? null,
      createdAt: r.created_at as IsoDateTime,
    };
  }

  private mapGoal(r: Record<string, unknown>): Goal {
    return {
      id: r.id as GoalId,
      echoProjectId: r.echo_project_id as EchoProjectId,
      title: String(r.title),
      dueAt: (r.due_at as IsoDateTime | null) ?? null,
      closeMode: r.close_mode as Goal["closeMode"],
      status: r.status as Goal["status"],
      loopEnabled: Boolean(r.loop_enabled),
      loopSchedule: (r.loop_schedule as string | null) ?? null,
      createdAt: r.created_at as IsoDateTime,
      achievedAt: (r.achieved_at as IsoDateTime | null) ?? null,
    };
  }

  private mapCheck(r: Record<string, unknown>): GoalCheck {
    return {
      id: r.id as GoalCheckId,
      goalId: r.goal_id as GoalId,
      text: String(r.text),
      position: Number(r.position),
      status: r.status as GoalCheck["status"],
      decider: r.decider as GoalCheck["decider"],
      verifierKind: r.verifier_kind as GoalCheck["verifierKind"],
      verifierConfig: JSON.parse(String(r.verifier_config_json)),
      verifierApprovalDigest: (r.verifier_approval_digest as string | null) ?? null,
      expectedProof: (r.expected_proof as string | null) ?? null,
      met: Boolean(r.met),
      heldOpen: Boolean(r.held_open),
      proofKind: (r.proof_kind as GoalCheck["proofKind"]) ?? null,
      proofText: (r.proof_text as string | null) ?? null,
      proofBy: (r.proof_by as string | null) ?? null,
      proofAt: (r.proof_at as IsoDateTime | null) ?? null,
      lastVerifiedAt: (r.last_verified_at as IsoDateTime | null) ?? null,
    };
  }

  private mapLink(r: Record<string, unknown>): ThreadLink {
    return {
      id: r.id as ThreadLinkId,
      checkId: r.check_id as GoalCheckId,
      environmentId: r.environment_id as EnvironmentId,
      threadId: r.thread_id as ThreadId,
      role: r.role as ThreadLink["role"],
      status: r.status as ThreadLink["status"],
      createdBy: r.created_by as ThreadLink["createdBy"],
      createdAt: r.created_at as IsoDateTime,
    };
  }

  private mapAction(r: Record<string, unknown>): Action {
    return {
      id: r.id as ActionId,
      echoProjectId: (r.echo_project_id as EchoProjectId | null) ?? null,
      checkId: (r.check_id as GoalCheckId | null) ?? null,
      environmentId: (r.environment_id as EnvironmentId | null) ?? null,
      threadId: (r.thread_id as ThreadId | null) ?? null,
      source: r.source as Action["source"],
      sourceRef: (r.source_ref as string | null) ?? null,
      dedupeKey: String(r.dedupe_key),
      kind: r.kind as Action["kind"],
      rank: Number(r.rank),
      ask: String(r.ask),
      summary: String(r.summary),
      options: JSON.parse(String(r.options_json)),
      steps: JSON.parse(String(r.steps_json)),
      recommendation: r.recommendation_json ? JSON.parse(String(r.recommendation_json)) : null,
      evidence: JSON.parse(String(r.evidence_json)),
      effect: r.effect_json ? JSON.parse(String(r.effect_json)) : null,
      payloadDigest: (r.payload_digest as string | null) ?? null,
      status: r.status as Action["status"],
      snoozedUntil: (r.snoozed_until as IsoDateTime | null) ?? null,
      resolvedBy: (r.resolved_by as Action["resolvedBy"]) ?? null,
      resolution: r.resolution_json ? JSON.parse(String(r.resolution_json)) : null,
      undo: r.undo_json ? JSON.parse(String(r.undo_json)) : null,
      createdAt: r.created_at as IsoDateTime,
      resolvedAt: (r.resolved_at as IsoDateTime | null) ?? null,
    };
  }

  private mapEffect(r: Record<string, unknown>): EffectRecord {
    return {
      id: r.id as EffectId,
      actionId: (r.action_id as ActionId | null) ?? null,
      wakeId: (r.wake_id as WakeId | null) ?? null,
      effectClass: r.effect_class as EffectRecord["effectClass"],
      kind: r.kind as EffectRecord["kind"],
      payload: JSON.parse(String(r.payload_json)),
      payloadDigest: String(r.payload_digest),
      gateVerdict: r.gate_verdict as EffectRecord["gateVerdict"],
      gateReason: String(r.gate_reason),
      status: r.status as EffectRecord["status"],
      t3CommandId: String(r.t3_command_id),
      attempts: Number(r.attempts),
      createdAt: r.created_at as IsoDateTime,
      finishedAt: (r.finished_at as IsoDateTime | null) ?? null,
    };
  }

  private mapWake(r: Record<string, unknown>): WakeRecord {
    return {
      id: r.id as WakeId,
      echoProjectId: (r.echo_project_id as EchoProjectId | null) ?? null,
      reason: String(r.reason),
      eventIds: JSON.parse(String(r.events_json)),
      status: r.status as WakeRecord["status"],
      orchestratorThreadId: (r.orchestrator_thread_id as ThreadId | null) ?? null,
      runId: (r.run_id as WakeRecord["runId"]) ?? null,
      toolCalls: Number(r.tool_calls),
      createdAt: r.created_at as IsoDateTime,
      settledAt: (r.settled_at as IsoDateTime | null) ?? null,
    };
  }

  private mapEnvironment(r: Record<string, unknown>): FleetEnvironment {
    return {
      environmentId: r.environment_id as EnvironmentId,
      name: String(r.name),
      role: r.role as FleetEnvironment["role"],
      endpointUrl: String(r.endpoint_url),
      sessionSecretRef: String(r.session_secret_ref),
      scopes: JSON.parse(String(r.scopes_json)),
      status: r.status as FleetEnvironment["status"],
      t3Version: (r.t3_version as string | null) ?? null,
      capabilities: JSON.parse(String(r.capabilities_json)),
      versionWarning: (r.version_warning as string | null) ?? null,
      lastSeenAt: (r.last_seen_at as IsoDateTime | null) ?? null,
    };
  }

  private mapDevice(r: Record<string, unknown>): Device {
    return {
      id: r.id as DeviceId,
      label: String(r.label),
      masterSessionId: String(r.master_session_id),
      enrolledAt: r.enrolled_at as IsoDateTime,
      lastSeenAt: (r.last_seen_at as IsoDateTime | null) ?? null,
      revokedAt: (r.revoked_at as IsoDateTime | null) ?? null,
    };
  }

  private mapDeviceGrant(r: Record<string, unknown>): DeviceGrant {
    return {
      deviceId: r.device_id as DeviceId,
      environmentId: r.environment_id as EnvironmentId,
      workerSessionId: String(r.worker_session_id),
      scopes: JSON.parse(String(r.scopes_json)),
      issuedAt: r.issued_at as IsoDateTime,
      revokedAt: (r.revoked_at as IsoDateTime | null) ?? null,
    };
  }

  private mapManagedThread(r: Record<string, unknown>): ManagedThread {
    return {
      environmentId: r.environment_id as EnvironmentId,
      threadId: r.thread_id as ThreadId,
      echoProjectId: (r.echo_project_id as EchoProjectId | null) ?? null,
      launchedByEcho: Boolean(r.launched_by_echo),
      managed: Boolean(r.managed),
      purpose: r.purpose as ManagedThread["purpose"],
      autoFollowUps: Number(r.auto_follow_ups),
      reviewRound: Number(r.review_round),
    };
  }

  private mapBoard(r: Record<string, unknown>): Board {
    return {
      id: r.id as BoardId,
      echoProjectId: (r.echo_project_id as EchoProjectId | null) ?? null,
      slug: r.slug as BoardSlug,
      title: String(r.title),
      position: Number(r.position),
    };
  }

  private mapBoardWidget(r: Record<string, unknown>): BoardWidget {
    return {
      id: r.id as BoardWidgetId,
      boardId: r.board_id as BoardId,
      widgetId: r.widget_id as WidgetId,
      size: r.size as WidgetSize,
      position: Number(r.position),
      hidden: Boolean(r.hidden),
      config: JSON.parse(String(r.config_json)),
    };
  }

  private mapWidget(r: Record<string, unknown>): WidgetRecord {
    return {
      id: r.id as WidgetId,
      kind: r.kind as WidgetRecord["kind"],
      slug: r.slug as WidgetSlug,
      origin: r.origin as WidgetRecord["origin"],
      status: r.status as WidgetRecord["status"],
      manifest: r.manifest_json ? (JSON.parse(String(r.manifest_json)) as WidgetManifest) : null,
      manifestDigest: String(r.manifest_digest),
      codeDigest: String(r.code_digest),
      gitCommitSha: (r.git_commit_sha as string | null) ?? null,
      updatedAt: r.updated_at as IsoDateTime,
    };
  }

  private mapWidgetApproval(r: Record<string, unknown>): WidgetApproval {
    return {
      widgetId: r.widget_id as WidgetId,
      capabilitiesDigest: String(r.capabilities_digest),
      codeDigest: (r.code_digest as string | null) ?? null,
      approvedBySessionId: String(r.approved_by_session_id),
      approvedAt: r.approved_at as IsoDateTime,
      revokedAt: (r.revoked_at as IsoDateTime | null) ?? null,
    };
  }

  private mapWidgetSnapshot(r: Record<string, unknown>): WidgetSnapshot {
    return {
      widgetId: r.widget_id as WidgetId,
      size: r.size as WidgetSize,
      configDigest: String(r.config_digest),
      tree: r.tree_json ? JSON.parse(String(r.tree_json)) : null,
      data: r.data_json ? JSON.parse(String(r.data_json)) : null,
      error: (r.error as string | null) ?? null,
      refreshedAt: r.refreshed_at as IsoDateTime,
      durationMs: Number(r.duration_ms),
    };
  }

  private mapActivity(r: Record<string, unknown>): ActivityEntry {
    return {
      id: r.id as ActivityId,
      at: r.at as IsoDateTime,
      actor: String(r.actor),
      verb: String(r.verb),
      subjectType: String(r.subject_type),
      subjectId: String(r.subject_id),
      detail: JSON.parse(String(r.detail_json)),
    };
  }
}
