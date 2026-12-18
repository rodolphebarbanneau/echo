import { AutomationDispatches } from "../AutomationDispatches.ts";
import { nowIso } from "../time.ts";
import {
  DEFAULT_ORCHESTRATOR_PROFILE,
  DEFAULT_ROOT_BUDGETS,
  DEFAULT_SPACE_BUDGETS,
  DEFAULT_PROTECTED_BRANCHES,
  EchoRpcError,
  launchCheckOperation,
  scopedThreadIdentityKey,
  type ActionId,
  type BoardId,
  type BoardWidgetId,
  type EchoDeltaEntity,
  type Space,
  type SpaceId,
  type EchoSnapshot,
  type EffectRecord,
  type EnvironmentId,
  type FleetEnvironment,
  type FileAccessPolicy,
  type FleetEvent,
  type FleetEventId,
  type GoalCheckId,
  type GoalId,
  type IsoDateTime,
  type LearnedRule,
  type LearnedRuleId,
  type ManagedThread,
  type OrchestratorProfile,
  type ProjectId,
  type RootBudgets,
  type RootModelOverride,
  type RootModelSettings,
  type SpaceProject,
  type SpacePolicy,
  type SpacePolicyPatch,
  type RunId,
  type ThreadAssignment,
  type ThreadId,
  type ThreadLinkId,
  type WakeId,
  type WakeRecord,
} from "@echo/contracts";
import type { GatewayNativeReferences, NativeThreadIdentity } from "../fleet/T3Gateway.ts";
import type { ChangeFeed } from "../api/ChangeFeed.ts";
import type { OrchestrationDatabase } from "./OrchestrationDatabase.ts";
import { WorkerCapture } from "./WorkerCapture.ts";
import { newId } from "../recordIdentity.ts";
import {
  mapSpace,
  mapMember,
  mapPolicy,
  mapRule,
  mapLink,
  mapEffect,
  mapWake,
  mapEnvironment,
  mapDevice,
  mapDeviceGrant,
  mapThreadAssignment,
  mapManagedThread,
  mapAction,
  mapBoardWidget,
  mapWidget,
  mapWidgetApproval,
  mapWidgetSnapshot,
  mapActivity,
} from "./rows.ts";
import { StoreTransactions } from "./StoreTransactions.ts";
import { ActionStore } from "./ActionStore.ts";
import { GoalStore } from "./GoalStore.ts";
import { FleetStore } from "./FleetStore.ts";
import { BoardStore } from "./BoardStore.ts";
import { MutationCache } from "./MutationCache.ts";

export interface PendingWake {
  readonly receipt: string;
  readonly spaceId: SpaceId | null;
  readonly reason: string;
  readonly events: readonly FleetEvent[];
}

export interface WakeAttempt {
  readonly wakeId: WakeId;
  readonly spaceId: SpaceId | null;
  readonly receipts: readonly string[];
}

// A preflight refusal can survive changes to project membership, since the
// user may be repairing those links. Its authority still belongs to exactly
// one unsent operation and (for report launches) one task and assignment.
const retainedLaunchChecks = `
  SELECT a.*,o.id AS operation_id,o.item_id AS launch_item_id FROM worker_operation o
  JOIN action a ON a.space_id=o.space_id AND a.id=CASE WHEN json_valid(o.response_json)
    THEN json_extract(o.response_json,'$.actionId') END
  WHERE o.state='refused' AND o.tool='echo_launch_thread' AND o.effect_id=o.id
    AND o.project_request_json IS NOT NULL AND a.source='engine' AND a.status IN ('open','snoozed')
    AND NOT EXISTS (SELECT 1 FROM effect_row e WHERE e.id=o.id)
    AND NOT EXISTS (SELECT 1 FROM worker_command_receipt r WHERE r.effect_id=o.id)`;

const supersededLaunchCheck = `EXISTS (
  SELECT 1 FROM worker_operation other WHERE other.space_id=o.space_id AND other.result_id=o.result_id
    AND other.item_id=o.item_id AND other.owner_revision=o.owner_revision AND other.id<>o.id
    AND other.state NOT IN ('failed','refused','worker_failed')
)`;

const isCurrentLaunchCheck = (row: Record<string, unknown>) =>
  launchCheckOperation(mapAction(row)) === row.operation_id;

// Only the current assignment can link back to its supervised approval. A move
// or re-adoption must never expose an earlier Space's decision to a new owner.
const selectManagedThreads = `
  SELECT m.*, CASE WHEN m.managed=1 AND m.purpose='helper' AND m.launched_by_echo=1 THEN (
    SELECT launch.action_id FROM worker_capture_boundary b
    JOIN thread_assignment a ON a.environment_id=b.environment_id AND a.thread_id=b.thread_id
      AND a.revision=b.assignment_revision AND a.space_id=b.space_id
    JOIN effect_row launch ON launch.id=json_extract(b.launch_json, '$.operationId')
    WHERE b.environment_id=m.environment_id AND b.thread_id=m.thread_id AND b.space_id=m.space_id
      AND launch.space_id=m.space_id AND launch.kind='launch_thread'
      AND json_extract(launch.payload_json, '$.supervisedAssistance')=1
  ) END AS assistance_action_id FROM managed_thread m`;

// Moving a thread clears its managed role. On re-adoption it can look like ordinary work,
// but one-task assistance stays supervised across every assignment of this native thread.
// Pre-schema-15 helpers have no launch receipt. Their activity still identifies them
// after a move, but cannot distinguish ordinary helpers from supervised assistance.
// Build that fallback set once per query, only when checking adopted workers.
const workerModeEditable = `
  NOT EXISTS (
    SELECT 1 FROM worker_capture_boundary b
    JOIN effect_row launch ON launch.id=json_extract(b.launch_json, '$.operationId')
    WHERE b.environment_id=m.environment_id AND b.thread_id=m.thread_id
      AND launch.kind='launch_thread' AND coalesce(json_extract(launch.payload_json, '$.supervisedAssistance'), 0)<>0
  ) AND CASE
    WHEN m.purpose<>'helper' AND m.launched_by_echo=1 THEN 1
    WHEN EXISTS (
      SELECT 1 FROM worker_capture_boundary b
      JOIN effect_row launch ON launch.id=json_extract(b.launch_json, '$.operationId')
      WHERE b.environment_id=m.environment_id AND b.thread_id=m.thread_id
        AND (m.purpose<>'helper' OR b.assignment_revision=a.revision)
        AND launch.kind='launch_thread' AND json_extract(launch.payload_json, '$.purpose')='helper'
    ) THEN 1
    WHEN m.purpose='helper' THEN 0
    ELSE json_array(m.environment_id, m.thread_id) NOT IN (
      SELECT subject_id FROM activity
      WHERE verb='managed_thread.updated' AND subject_type='managed_thread'
        AND json_valid(detail_json) AND json_extract(detail_json, '$.purpose')='helper'
    )
  END`;

/** Coordinates workspace ownership, native reconciliation and snapshots.
 * Repositories share this transaction boundary and publish only after commit. */
export class OrchestrationStore extends StoreTransactions {
  readonly mutations = new MutationCache(this.database);
  readonly actions = new ActionStore(this);
  readonly goals = new GoalStore(this, this.actions);
  readonly boards = new BoardStore(this);
  readonly fleet = new FleetStore(this);
  readonly automationDispatches = new AutomationDispatches();
  readonly workerCapture = new WorkerCapture(this);

  constructor(database: OrchestrationDatabase, feed: ChangeFeed) {
    super(database, feed);
    this.boards.seedDefaults();
    this.expireUnavailableLaunchChecks(null);
  }

  // ── Spaces & Policies ─────────────────────────────────────────────────────

  createSpace(input: {
    readonly actor: string;
    readonly name: string;
    readonly color: string;
    readonly description?: string;
  }): Space {
    const id = newId("space") as SpaceId;
    const now = nowIso();
    const next = this.db
      .prepare("SELECT coalesce(max(position), -1) + 1 AS position FROM space")
      .get();
    const space: Space = {
      id,
      name: input.name,
      color: input.color,
      description: input.description ?? "",
      icon: null,
      pinned: false,
      position: Number(next?.position),
      status: "active",
      orchestratorThreadId: null,
      createdAt: now,
      updatedAt: now,
    };
    const policy: SpacePolicy = {
      spaceId: id,
      handleSmallThings: true,
      reviewEnabled: true,
      reviewMaxRounds: null,
      landingMode: "ask",
      landingBranches: [],
      protectedBranches: [...DEFAULT_PROTECTED_BRANCHES],
      threadRuntimeMode: "auto",
      workerModelSelection: null,
      reviewModelSelection: null,
      actionModelSelection: null,
      machines: [],
      orchestratorProfile: { ...DEFAULT_ORCHESTRATOR_PROFILE },
      budgets: { ...DEFAULT_SPACE_BUDGETS },
      updatedAt: now,
    };
    return this.commit(input.actor, "space.created", "space", id, { name: input.name }, (emit) => {
      this.db
        .prepare(
          `INSERT INTO space (id, name, color, description, position, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(space.id, space.name, space.color, space.description, space.position, now, now);
      this.insertPolicyRow(policy);
      emit({ kind: "space", value: space });
      emit({ kind: "policy", value: policy });
      return space;
    });
  }

  private insertPolicyRow(policy: SpacePolicy): void {
    this.db
      .prepare(
        `INSERT INTO space_policy (
          space_id, handle_small_things, review_enabled, review_max_rounds,
          landing_mode, landing_branches_json, protected_branches_json, thread_runtime_mode,
          machines_json, orchestrator_profile_json, worker_model_selection_json,
          review_model_selection_json, action_model_selection_json, budgets_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(space_id) DO UPDATE SET
          handle_small_things = excluded.handle_small_things,
          review_enabled = excluded.review_enabled,
          review_max_rounds = excluded.review_max_rounds,
          landing_mode = excluded.landing_mode,
          landing_branches_json = excluded.landing_branches_json,
          protected_branches_json = excluded.protected_branches_json,
          thread_runtime_mode = excluded.thread_runtime_mode,
          machines_json = excluded.machines_json,
          orchestrator_profile_json = excluded.orchestrator_profile_json,
          worker_model_selection_json = excluded.worker_model_selection_json,
          review_model_selection_json = excluded.review_model_selection_json,
          action_model_selection_json = excluded.action_model_selection_json,
          budgets_json = excluded.budgets_json,
          updated_at = excluded.updated_at`,
      )
      .run(
        policy.spaceId,
        policy.handleSmallThings ? 1 : 0,
        policy.reviewEnabled ? 1 : 0,
        policy.reviewMaxRounds,
        policy.landingMode,
        JSON.stringify(policy.landingBranches),
        JSON.stringify(policy.protectedBranches),
        policy.threadRuntimeMode,
        JSON.stringify(policy.machines),
        JSON.stringify(policy.orchestratorProfile),
        policy.workerModelSelection ? JSON.stringify(policy.workerModelSelection) : null,
        policy.reviewModelSelection ? JSON.stringify(policy.reviewModelSelection) : null,
        policy.actionModelSelection ? JSON.stringify(policy.actionModelSelection) : null,
        JSON.stringify(policy.budgets),
        policy.updatedAt,
      );
  }

  getSpace(id: SpaceId): Space | null {
    const row = this.db.prepare(`SELECT * FROM space WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? mapSpace(row) : null;
  }

  listSpaces(): ReadonlyArray<Space> {
    const rows = this.db
      .prepare(`SELECT * FROM space ORDER BY position, created_at`)
      .all() as Array<Record<string, unknown>>;
    return rows.map(mapSpace);
  }

  /** Exchange the visible peers atomically. Hidden and archived siblings keep their slots. */
  swapSpacePositions(actor: string, first: Space, second: Space): Space {
    return this.commit(
      actor,
      "space.updated",
      "space",
      first.id,
      { swapWith: second.id },
      (emit) => {
        const move = this.db.prepare("UPDATE space SET position = ? WHERE id = ?");
        move.run(second.position, first.id);
        move.run(first.position, second.id);
        const updated = { ...first, position: second.position };
        emit({ kind: "space", value: updated });
        emit({ kind: "space", value: { ...second, position: first.position } });
        return updated;
      },
    );
  }

  updateSpace(
    actor: string,
    id: SpaceId,
    patch: Partial<
      Pick<
        Space,
        | "name"
        | "color"
        | "description"
        | "pinned"
        | "position"
        | "icon"
        | "status"
        | "orchestratorThreadId"
      >
    >,
    png?: Uint8Array,
  ): Space {
    const existing = this.getSpace(id);
    if (!existing) throw new Error(`Space not found: ${id}`);
    const ordered =
      patch.position === undefined ? null : this.listSpaces().filter((s) => s.id !== id);
    const position = ordered ? Math.min(patch.position!, ordered.length) : existing.position;
    const updated: Space = {
      ...existing,
      ...patch,
      position,
      updatedAt: nowIso(),
    };
    return this.commit(actor, "space.updated", "space", id, { ...patch }, (emit) => {
      if (patch.icon?.kind === "image") {
        if (!png) throw new Error("Missing Space image data.");
        this.db
          .prepare("INSERT OR REPLACE INTO space_image (space_id, digest, png) VALUES (?, ?, ?)")
          .run(id, patch.icon.digest, png);
      } else if (patch.icon !== undefined) {
        this.db.prepare("DELETE FROM space_image WHERE space_id = ?").run(id);
      }
      if (ordered) {
        const move = this.db.prepare("UPDATE space SET position = ? WHERE id = ?");
        ordered.forEach((s, index) => {
          const next = index < position ? index : index + 1;
          if (next === s.position) return;
          move.run(next, s.id);
          emit({ kind: "space", value: { ...s, position: next } });
        });
      }
      this.db
        .prepare(
          `UPDATE space SET name = ?, color = ?, status = ?, orchestrator_thread_id = ?,
             description = ?, pinned = ?, position = ?, icon_json = ?, updated_at = ? WHERE id = ?`,
        )
        .run(
          updated.name,
          updated.color,
          updated.status,
          updated.orchestratorThreadId,
          updated.description,
          updated.pinned ? 1 : 0,
          updated.position,
          updated.icon === null ? null : JSON.stringify(updated.icon),
          updated.updatedAt,
          updated.id,
        );
      emit({ kind: "space", value: updated });
      if (updated.status === "archived") this.expireUnavailableLaunchChecks(id, emit);
      return updated;
    });
  }

  getSpaceImage(spaceId: SpaceId, digest: string): string | null {
    const image = this.db
      .prepare("SELECT png FROM space_image WHERE space_id = ? AND digest = ?")
      .get(spaceId, digest);
    return image?.png instanceof Uint8Array ? Buffer.from(image.png).toString("base64") : null;
  }

  deleteSpace(actor: string, id: SpaceId): boolean {
    const existing = this.getSpace(id);
    if (!existing) return false;
    return this.commit(actor, "space.deleted", "space", id, { name: existing.name }, (emit) => {
      const boards = this.db.prepare(`SELECT id FROM board WHERE space_id = ?`).all(id) as Array<{
        readonly id: string;
      }>;
      const boardWidgets = this.db
        .prepare(
          `SELECT bw.id FROM board_widget bw
           JOIN board b ON b.id = bw.board_id
           WHERE b.space_id = ?`,
        )
        .all(id) as Array<{ readonly id: string }>;
      const goals = this.db.prepare(`SELECT id FROM goal WHERE space_id = ?`).all(id) as Array<{
        readonly id: string;
      }>;
      const links = this.db
        .prepare(
          `SELECT tl.id FROM thread_link tl
           JOIN goal_check gc ON gc.id = tl.check_id
           JOIN goal g ON g.id = gc.goal_id
           WHERE g.space_id = ?`,
        )
        .all(id) as Array<{ readonly id: string }>;
      const rules = this.db
        .prepare(`SELECT id FROM learned_rule WHERE space_id = ?`)
        .all(id) as Array<{ readonly id: string }>;
      const members = this.db
        .prepare(`SELECT environment_id, project_id FROM space_project WHERE space_id = ?`)
        .all(id) as Array<{ readonly environment_id: string; readonly project_id: string }>;

      // Native worker requests survive unlinking. Echo decisions lose their authority
      // when the Space goes away, including proposals and supervised assistance.
      const expired = this.db
        .prepare(
          `UPDATE action SET status = 'expired', snoozed_until = NULL, resolved_at = ?
         WHERE space_id = ? AND status IN ('open', 'snoozed')
           AND source IN ('orchestrator', 'engine')
         RETURNING *`,
        )
        .all(nowIso(), id) as Array<Record<string, unknown>>;
      for (const action of expired) emit({ kind: "action", value: mapAction(action) });
      // Deleting a Space must not turn its workers into globally managed threads.
      const detached = this.db
        .prepare(
          "UPDATE managed_thread SET space_id = NULL, managed = 0, launched_by_echo = 0 WHERE space_id = ? RETURNING *",
        )
        .all(id);
      for (const thread of detached)
        emit({ kind: "managed_thread", value: mapManagedThread(thread) });
      const unassigned = this.db
        .prepare(`
        UPDATE thread_assignment SET space_id = NULL, source = 'move', revision = ?
        WHERE space_id = ? RETURNING *
      `)
        .all(this.database.getRevision() + 1, id);
      if (unassigned.length) {
        emit({
          kind: "thread_assignments",
          values: unassigned.map(mapThreadAssignment),
        });
      }
      this.clearWakeAttempts(id);
      const res = this.db.prepare(`DELETE FROM space WHERE id = ?`).run(id);
      if (Number(res.changes) === 0) return false;

      for (const bw of boardWidgets) {
        emit({ kind: "board_widget_deleted", id: bw.id as BoardWidgetId });
      }
      for (const b of boards) {
        emit({ kind: "board_deleted", id: b.id as BoardId });
      }
      for (const l of links) {
        emit({ kind: "link_deleted", id: l.id as ThreadLinkId });
      }
      for (const g of goals) {
        emit({ kind: "goal_deleted", id: g.id as GoalId });
      }
      for (const r of rules) {
        emit({ kind: "rule_deleted", id: r.id as LearnedRuleId });
      }
      for (const m of members) {
        emit({
          kind: "member_deleted",
          spaceId: id,
          environmentId: m.environment_id as EnvironmentId,
          projectId: m.project_id as ProjectId,
        });
      }
      emit({ kind: "space_deleted", id });
      return true;
    });
  }

  addSpaceProject(
    actor: string,
    spaceId: SpaceId,
    environmentId: EnvironmentId,
    projectId: ProjectId,
    options?: { readonly defaultFileAccess?: boolean },
  ): SpaceProject {
    // Relinking an existing membership must preserve its creation cutoff.
    const existing = this.db
      .prepare(
        "SELECT added_at FROM space_project WHERE space_id = ? AND environment_id = ? AND project_id = ?",
      )
      .get(spaceId, environmentId, projectId);
    if (existing)
      return {
        spaceId,
        project: { environmentId, projectId },
        addedAt: existing.added_at as IsoDateTime,
      };
    const defaultFileAccess = options?.defaultFileAccess ?? true;
    const member: SpaceProject = {
      spaceId,
      project: { environmentId, projectId },
      addedAt: nowIso(),
    };
    return this.commit(
      actor,
      "space.member_added",
      "space",
      spaceId,
      { environmentId, projectId },
      (emit) => {
        this.db
          .prepare(
            `INSERT INTO space_project (space_id, environment_id, project_id, added_at)
             VALUES (?, ?, ?, ?)`,
          )
          .run(member.spaceId, environmentId, projectId, member.addedAt);
        // A newly linked Project must never accept a grant prepared for a prior link.
        this.db
          .prepare(
            "INSERT INTO space_file_access (space_id,environment_id,project_id,policy,revision,explicit) VALUES (?,?,?,?,?,?)",
          )
          .run(
            member.spaceId,
            environmentId,
            projectId,
            JSON.stringify(
              defaultFileAccess
                ? { wholeProject: true, locations: [] }
                : { wholeProject: false, locations: [] },
            ),
            newId("access"),
            defaultFileAccess ? 0 : 1,
          );
        emit({ kind: "member", value: member });
        return member;
      },
    );
  }

  pinDefaultFileAccess(
    spaceId: SpaceId,
    environmentId: EnvironmentId,
    projectId: ProjectId,
    expectedRevision: string,
    workspaceRoot: string,
    projectCreatedAt: string,
  ): boolean {
    const res = this.db
      .prepare(
        `UPDATE space_file_access
         SET workspace_root = ?, project_created_at = ?
         WHERE space_id = ? AND environment_id = ? AND project_id = ?
           AND revision = ? AND explicit = 0 AND workspace_root IS NULL`,
      )
      .run(workspaceRoot, projectCreatedAt, spaceId, environmentId, projectId, expectedRevision);
    return Number(res.changes) > 0;
  }

  private expireLaunchChecks(
    rows: Record<string, unknown>[],
    emit?: (delta: EchoDeltaEntity) => void,
  ) {
    for (const row of rows) {
      if (!isCurrentLaunchCheck(row)) continue;
      const key = String(row.dedupe_key);
      if (emit) this.actions.expireActionInTx(key, emit);
      else
        this.commit(
          "system:worker_target",
          "action.expired",
          "action",
          String(row.id),
          { spaceId: row.space_id },
          (publish) => this.actions.expireActionInTx(key, publish),
        );
    }
  }

  /** Only a live, recheckable request holds off recovery. A historical
   * refusal or a different task's notice cannot stand in for a decision. */
  pendingLaunchCheckItems(spaceId: SpaceId, resultId: string, ownerRevision: number, runId: RunId) {
    return this.db
      .prepare(`${retainedLaunchChecks}
        AND o.space_id=? AND o.result_id=? AND o.owner_revision=? AND o.prior_run_id=?
        AND CASE WHEN json_valid(o.project_request_json) AND json_valid(o.response_json)
          THEN json_type(o.project_request_json,'$.request.launch.prompt')='text'
            AND json_extract(o.response_json,'$.blocker')=a.source_ref END
        AND NOT ${supersededLaunchCheck}`)
      .all(spaceId, resultId, ownerRevision, runId)
      .filter(isCurrentLaunchCheck)
      .map((row) => String(row.launch_item_id));
  }

  /** Called after reserving a different operation on this exact task, in
   * the reservation transaction. A rollback must restore the notice too. */
  expireSupersededLaunchChecks(
    spaceId: SpaceId,
    resultId: string,
    itemId: string,
    ownerRevision: number,
  ) {
    const rows = this.db
      .prepare(`${retainedLaunchChecks}
      AND o.space_id=? AND o.result_id=? AND o.item_id=? AND o.owner_revision=?
      AND ${supersededLaunchCheck}`)
      .all(spaceId, resultId, itemId, ownerRevision);
    this.expireLaunchChecks(rows);
  }

  /** Reconcile cold databases as well as live ownership and report changes.
   * A temporary disconnection, deferral or missing project is repairable. */
  expireUnavailableLaunchChecks(
    spaceId: SpaceId | null,
    emit?: (delta: EchoDeltaEntity) => void,
    resultId: string | null = null,
  ) {
    const rows = this.db
      .prepare(`${retainedLaunchChecks}
      AND (? IS NULL OR o.space_id=?) AND (? IS NULL OR o.result_id=?)
      AND (EXISTS (SELECT 1 FROM space s WHERE s.id=o.space_id AND s.status='archived')
        OR (o.result_id IS NOT NULL AND (
          NOT EXISTS (
            SELECT 1 FROM worker_result r JOIN thread_assignment t
              ON t.environment_id=r.environment_id AND t.thread_id=r.thread_id
              JOIN json_each(r.items_json) item
            WHERE r.id=o.result_id AND r.space_id=o.space_id AND r.run_id=o.prior_run_id
              AND r.assignment_revision=o.owner_revision AND t.space_id=o.space_id
              AND t.revision=o.owner_revision AND json_extract(item.value,'$.id')=o.item_id
              AND json_extract(item.value,'$.kind')='task'
              AND coalesce(json_extract(item.value,'$.disposition.kind'),'')
                NOT IN ('stopped','extraction_error','handled','verification','delegated')
          ) OR ${supersededLaunchCheck}
        )))`)
      .all(spaceId, spaceId, resultId, resultId);
    this.expireLaunchChecks(rows, emit);
  }

  /** Pickers are Space decisions, not thread actions. Their private launch
   * reservations identify the original task and the exact links offered. */
  private expireUnavailablePickers(spaceId: SpaceId, emit: (delta: EchoDeltaEntity) => void) {
    this.expireUnavailableLaunchChecks(spaceId, emit);
    const obsolete = this.db
      .prepare(`SELECT o.id FROM worker_operation o
      WHERE o.space_id=? AND o.state='needs_project' AND (
        (o.result_id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM worker_result r JOIN thread_assignment t
            ON t.environment_id=r.environment_id AND t.thread_id=r.thread_id
          WHERE r.id=o.result_id AND t.space_id=o.space_id AND t.revision=o.owner_revision
        )) OR NOT EXISTS (
          SELECT 1 FROM json_each(o.project_request_json,'$.targets') target
          JOIN space_file_access link ON link.space_id=o.space_id
            AND link.environment_id=json_extract(target.value,'$.environmentId')
            AND link.project_id=json_extract(target.value,'$.projectId')
            AND link.revision=json_extract(target.value,'$.linkRevision')
        )
      )`)
      .all(spaceId);
    for (const row of obsolete) this.actions.expireActionInTx("launch-picker:" + row.id, emit);
  }

  removeSpaceProject(
    actor: string,
    spaceId: SpaceId,
    environmentId: EnvironmentId,
    projectId: ProjectId,
  ): boolean {
    return this.commit(
      actor,
      "space.member_removed",
      "space",
      spaceId,
      { environmentId, projectId },
      (emit) => {
        const res = this.db
          .prepare(
            `DELETE FROM space_project WHERE space_id = ? AND environment_id = ? AND project_id = ?`,
          )
          .run(spaceId, environmentId, projectId);
        if (Number(res.changes) > 0) {
          emit({ kind: "member_deleted", spaceId, environmentId, projectId });
          this.expireUnavailablePickers(spaceId, emit);
          return true;
        }
        return false;
      },
    );
  }

  getFileAccess(spaceId: SpaceId, environmentId: EnvironmentId, projectId: ProjectId) {
    const row = this.db
      .prepare(
        "SELECT workspace_root, project_created_at, policy, revision, explicit FROM space_file_access WHERE space_id=? AND environment_id=? AND project_id=?",
      )
      .get(spaceId, environmentId, projectId);
    return row
      ? {
          workspaceRoot: row.workspace_root === null ? null : String(row.workspace_root),
          projectCreatedAt: row.project_created_at === null ? null : String(row.project_created_at),
          policy: JSON.parse(String(row.policy)) as FileAccessPolicy,
          revision: String(row.revision),
          explicit: Boolean(row.explicit),
        }
      : null;
  }

  setFileAccess(
    actor: string,
    spaceId: SpaceId,
    environmentId: EnvironmentId,
    projectId: ProjectId,
    expectedRevision: string | null,
    workspaceRoot: string | null,
    projectCreatedAt: string | null,
    policy: FileAccessPolicy,
  ) {
    return this.commit(
      actor,
      "space.file_access_updated",
      "space",
      spaceId,
      {
        environmentId,
        projectId,
        wholeProject: policy.wholeProject,
        locationCount: policy.locations.length,
      },
      () => {
        if (
          !this.hasSpaceProject(spaceId, environmentId, projectId) ||
          (this.getFileAccess(spaceId, environmentId, projectId)?.revision ?? null) !==
            expectedRevision
        ) {
          throw new EchoRpcError({
            code: "conflict",
            reason: "Project access changed. Reopen File access to review it.",
          });
        }
        // Keep a fresh revision even when Off. A stale editor cannot undo revocation.
        this.db
          .prepare(`INSERT INTO space_file_access
            (space_id,environment_id,project_id,workspace_root,project_created_at,policy,revision,explicit) VALUES (?,?,?,?,?,?,?,1)
            ON CONFLICT(space_id,environment_id,project_id) DO UPDATE SET workspace_root=excluded.workspace_root,
              project_created_at=excluded.project_created_at, policy=excluded.policy, revision=excluded.revision, explicit=1`)
          .run(
            spaceId,
            environmentId,
            projectId,
            workspaceRoot,
            projectCreatedAt,
            JSON.stringify(policy),
            newId("access"),
          );
        return { saved: true };
      },
    );
  }

  hasSpaceProject(spaceId: SpaceId, environmentId: EnvironmentId, projectId: ProjectId): boolean {
    return !!this.db
      .prepare(
        "SELECT 1 FROM space_project WHERE space_id = ? AND environment_id = ? AND project_id = ?",
      )
      .get(spaceId, environmentId, projectId);
  }

  listSpaceProjects(spaceId?: SpaceId | null) {
    const rows = spaceId
      ? this.db
          .prepare("SELECT * FROM space_project WHERE space_id = ? ORDER BY rowid")
          .all(spaceId)
      : this.db.prepare("SELECT * FROM space_project").all();
    return rows.map(mapMember);
  }

  getThreadAssignment(environmentId: EnvironmentId, threadId: ThreadId): ThreadAssignment | null {
    const row = this.db
      .prepare("SELECT * FROM thread_assignment WHERE environment_id = ? AND thread_id = ?")
      .get(environmentId, threadId);
    return row ? mapThreadAssignment(row) : null;
  }

  /** Reads never reinterpret Project membership, visible Goals, or management consent. */
  resolveThreadSpace(environmentId: EnvironmentId, threadId: ThreadId | null): SpaceId | null {
    return threadId ? (this.getThreadAssignment(environmentId, threadId)?.spaceId ?? null) : null;
  }

  /** Resolve positive native identities once, before any worker events are routed.
   * A missing row on an offline machine is not evidence of an unassigned thread. */
  discoverThreads(environmentId: EnvironmentId, threads: readonly NativeThreadIdentity[]): void {
    if (!threads.length) return;
    const identities = new Map<ThreadId, NativeThreadIdentity>();
    const internal =
      this.fleet.getEnvironment(environmentId)?.role === "master" ? this.internalThreadIds() : null;
    for (const item of threads) {
      if (
        item.environmentId !== environmentId ||
        !item.threadId ||
        internal?.has(item.threadId) ||
        item.projectId === undefined ||
        item.projectId?.startsWith("echo_internal_")
      )
        continue;
      identities.set(item.threadId, item);
    }
    if (!identities.size) return;
    const unknown = this.db
      .prepare(`
      SELECT value FROM json_each(?) incoming WHERE NOT EXISTS (
        SELECT 1 FROM thread_assignment t
        WHERE t.environment_id = ? AND t.thread_id = incoming.value
      )
    `)
      .all(JSON.stringify([...identities.keys()]), environmentId);
    if (!unknown.length) return;

    const cutover = this.db
      .prepare("SELECT value FROM schema_meta WHERE key = 'thread_assignment_cutover'")
      .get()?.value;
    const initialMembership = this.db.prepare(`
      SELECT CASE WHEN COUNT(*) = 1 THEN MIN(p.space_id) END AS space_id
      FROM space_project p JOIN space s ON s.id = p.space_id AND s.status = 'active'
      WHERE p.environment_id = ? AND p.project_id = ? AND (? IS NULL OR p.added_at <= ?)
    `);
    const baseline = this.db.prepare(`
      SELECT space_id FROM thread_assignment_baseline WHERE environment_id = ? AND project_id = ?
    `);
    const work = this.db.prepare(`
      SELECT DISTINCT g.space_id FROM thread_link l
      JOIN goal_check c ON c.id = l.check_id JOIN goal g ON g.id = c.goal_id
      WHERE l.environment_id = ? AND l.thread_id = ? AND l.status = 'linked'
        AND l.role = 'works_for' LIMIT 2
    `);
    this.commit(
      "system:fleet_mirror",
      "thread.discovered",
      "environment",
      environmentId,
      { count: unknown.length },
      (emit) => {
        const insert = this.db.prepare(`
          INSERT INTO thread_assignment (environment_id, thread_id, space_id, source, revision)
          VALUES (?, ?, ?, 'discovery', ?) RETURNING *
        `);
        const revision = this.database.getRevision() + 1;
        const values = unknown.map(({ value }) => {
          const { threadId, projectId, createdAt = null } = identities.get(value as ThreadId)!;
          const linked = work.all(environmentId, threadId);
          const member =
            linked.length !== 0
              ? linked.length === 1
                ? linked[0]
                : null
              : createdAt && typeof cutover === "string" && createdAt <= cutover
                ? baseline.get(environmentId, projectId)
                : initialMembership.get(environmentId, projectId, createdAt, createdAt);
          return mapThreadAssignment(
            insert.get(environmentId, threadId, member?.space_id ?? null, revision)!,
          );
        });
        emit({ kind: "thread_assignments", values });
      },
    );
  }

  private writeAssignment(
    input: Omit<ThreadAssignment, "revision">,
    emit: (delta: EchoDeltaEntity) => void,
  ): ThreadAssignment {
    const row = this.db
      .prepare(`
      INSERT INTO thread_assignment (environment_id, thread_id, space_id, source, revision)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT (environment_id, thread_id) DO UPDATE SET
        space_id = excluded.space_id, source = excluded.source, revision = excluded.revision
      RETURNING *
    `)
      .get(
        input.environmentId,
        input.threadId,
        input.spaceId,
        input.source,
        this.database.getRevision() + 1,
      );
    const assignment = mapThreadAssignment(row!);
    emit({ kind: "thread_assignments", values: [assignment] });
    return assignment;
  }

  assignThread(
    actor: string,
    input: Pick<ThreadAssignment, "environmentId" | "threadId" | "spaceId"> & {
      readonly mode: "move" | "bind";
      readonly expectedRevision?: number;
      readonly boundaryRunId?: RunId | null;
    },
  ): ThreadAssignment {
    const { environmentId, threadId, spaceId, mode } = input;
    const existing = this.getThreadAssignment(environmentId, threadId);
    if (existing?.source === mode && existing.spaceId === spaceId) return existing;
    // Draft promotion may race the first mirror poll. Never supersede a later
    // user move, an Echo launch, or an earlier authoritative assignment.
    if (
      mode === "bind"
        ? existing && existing.source !== "discovery"
        : (existing?.revision ?? 0) !== input.expectedRevision
    ) {
      throw new EchoRpcError({
        code: "conflict",
        reason: "This conversation’s Space changed. Refresh and use Move to Space to change it.",
      });
    }
    const changing = existing?.spaceId !== spaceId;
    if (
      changing &&
      this.db
        .prepare(`
        SELECT 1 FROM effect_row WHERE status = 'executing' AND
          json_extract(payload_json, '$.environmentId') = ? AND
          json_extract(payload_json, '$.threadId') = ?
      `)
        .get(environmentId, threadId)
    ) {
      throw new EchoRpcError({
        code: "conflict",
        reason: "Echo is working on this thread. Wait for the operation to finish and try again.",
      });
    }
    return this.commit(
      actor,
      "thread.assigned",
      "thread",
      threadId,
      { environmentId, spaceId, mode },
      (emit) => {
        if (changing) {
          // A move never transfers consent, original launch rights or budgets.
          const removed = this.db
            .prepare("DELETE FROM managed_thread WHERE environment_id = ? AND thread_id = ?")
            .run(environmentId, threadId);
          if (removed.changes) emit({ kind: "managed_thread_deleted", environmentId, threadId });
        }
        const owner = this.writeAssignment(
          { environmentId, threadId, spaceId, source: mode },
          emit,
        );
        if (mode === "move" && changing) {
          if (existing?.spaceId) this.expireUnavailablePickers(existing.spaceId, emit);
          if (input.boundaryRunId !== undefined)
            this.workerCapture.register(owner, false, undefined, input.boundaryRunId);
          for (const row of this.db
            .prepare(`SELECT dedupe_key FROM action
            WHERE environment_id=? AND thread_id=? AND status IN ('open','snoozed')
              AND source IN ('engine','t3_request','t3_workflow')`)
            .all(environmentId, threadId))
            this.actions.expireActionInTx(String(row.dedupe_key), emit);
        }
        return owner;
      },
    );
  }

  listPolicies() {
    return this.db.prepare("SELECT * FROM space_policy").all().map(mapPolicy);
  }

  getPolicy(spaceId: SpaceId): SpacePolicy | null {
    const row = this.db.prepare(`SELECT * FROM space_policy WHERE space_id = ?`).get(spaceId) as
      | Record<string, unknown>
      | undefined;
    return row ? mapPolicy(row) : null;
  }

  updatePolicy(actor: string, spaceId: SpaceId, patch: SpacePolicyPatch): SpacePolicy {
    const existing = this.getPolicy(spaceId);
    if (!existing) throw new Error(`Policy not found for space: ${spaceId}`);
    const updated: SpacePolicy = {
      ...existing,
      ...(patch.handleSmallThings === undefined
        ? {}
        : { handleSmallThings: patch.handleSmallThings }),
      ...(patch.reviewEnabled === undefined ? {} : { reviewEnabled: patch.reviewEnabled }),
      ...(patch.reviewMaxRounds === undefined ? {} : { reviewMaxRounds: patch.reviewMaxRounds }),
      ...(patch.landingMode === undefined ? {} : { landingMode: patch.landingMode }),
      ...(patch.landingBranches === undefined ? {} : { landingBranches: patch.landingBranches }),
      ...(patch.protectedBranches === undefined
        ? {}
        : { protectedBranches: patch.protectedBranches }),
      ...(patch.threadRuntimeMode === undefined
        ? {}
        : { threadRuntimeMode: patch.threadRuntimeMode }),
      ...(patch.workerModelSelection === undefined
        ? {}
        : { workerModelSelection: patch.workerModelSelection }),
      ...(patch.reviewModelSelection === undefined
        ? {}
        : { reviewModelSelection: patch.reviewModelSelection }),
      ...(patch.actionModelSelection === undefined
        ? {}
        : { actionModelSelection: patch.actionModelSelection }),
      ...(patch.machines === undefined ? {} : { machines: patch.machines }),
      ...(patch.orchestratorProfile === undefined
        ? {}
        : { orchestratorProfile: patch.orchestratorProfile }),
      ...(patch.budgets === undefined ? {} : { budgets: patch.budgets }),
      updatedAt: nowIso(),
    };
    return this.commit(actor, "policy.updated", "policy", spaceId, { ...patch }, (emit) => {
      this.insertPolicyRow(updated);
      emit({ kind: "policy", value: updated });
      return updated;
    });
  }

  addLearnedRule(
    actor: string,
    spaceId: SpaceId,
    text: string,
    sourceActionId: ActionId | null,
  ): LearnedRule {
    const rule: LearnedRule = {
      id: newId("rule") as LearnedRuleId,
      spaceId,
      text,
      enabled: true,
      sourceActionId,
      createdAt: nowIso(),
    };
    return this.commit(actor, "rule.created", "rule", rule.id, { spaceId, text }, (emit) => {
      this.db
        .prepare(
          `INSERT INTO learned_rule (id, space_id, text, enabled, source_action_id, created_at)
           VALUES (?, ?, ?, 1, ?, ?)`,
        )
        .run(rule.id, rule.spaceId, rule.text, rule.sourceActionId, rule.createdAt);
      emit({ kind: "rule", value: rule });
      return rule;
    });
  }

  getLearnedRule(ruleId: LearnedRuleId): LearnedRule | null {
    const row = this.db.prepare(`SELECT * FROM learned_rule WHERE id = ?`).get(ruleId) as
      | Record<string, unknown>
      | undefined;
    return row ? mapRule(row) : null;
  }

  toggleLearnedRule(actor: string, ruleId: LearnedRuleId, enabled: boolean): LearnedRule {
    const row = this.db.prepare(`SELECT * FROM learned_rule WHERE id = ?`).get(ruleId) as
      | Record<string, unknown>
      | undefined;
    if (!row) throw new Error(`LearnedRule not found: ${ruleId}`);
    const updated: LearnedRule = { ...mapRule(row), enabled };
    return this.commit(actor, "rule.toggled", "rule", ruleId, { enabled }, (emit) => {
      this.db
        .prepare(`UPDATE learned_rule SET enabled = ? WHERE id = ?`)
        .run(enabled ? 1 : 0, ruleId);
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

  listRulesForSpace(spaceId: SpaceId, onlyEnabled = false): ReadonlyArray<LearnedRule> {
    const rows = this.db
      .prepare(
        onlyEnabled
          ? `SELECT * FROM learned_rule WHERE space_id = ? AND enabled = 1 ORDER BY created_at ASC`
          : `SELECT * FROM learned_rule WHERE space_id = ? ORDER BY created_at DESC`,
      )
      .all(spaceId) as Array<Record<string, unknown>>;
    return rows.map(mapRule);
  }

  // ── Wakes, Managed Threads, Fleet & Events ──────────────────────────────────

  // Delivery receipts are internal queue state, not user-visible mutations.
  queueWake(spaceId: SpaceId | null, reason: string, events: readonly FleetEvent[]): string {
    const id = newId("pending");
    // Root has no Space foreign key. Its receipts use the same local metadata
    // table as its thread binding, and are retired with the same transaction.
    if (!spaceId) {
      this.db
        .prepare("INSERT INTO echo_meta (key,value_json,updated_at) VALUES (?,?,?)")
        .run("root_wake:" + id, JSON.stringify({ receipt: id, spaceId, reason, events }), nowIso());
      return id;
    }
    this.db
      .prepare(
        "INSERT INTO pending_wake (id, space_id, reason, events_json, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(id, spaceId, reason, JSON.stringify(events), nowIso());
    return id;
  }

  pendingWakes(): PendingWake[] {
    const rows = this.db
      .prepare("SELECT id, space_id, reason, events_json FROM pending_wake ORDER BY rowid")
      .all() as Array<{ id: string; space_id: SpaceId; reason: string; events_json: string }>;
    const pending: PendingWake[] = rows.map((row) => ({
      receipt: row.id,
      spaceId: row.space_id,
      reason: row.reason,
      events: JSON.parse(row.events_json) as FleetEvent[],
    }));
    const roots = this.db
      .prepare("SELECT value_json FROM echo_meta WHERE key GLOB 'root_wake:*' ORDER BY rowid")
      .all();
    for (const row of roots) pending.push(JSON.parse(String(row.value_json)) as PendingWake);
    return pending;
  }

  // A queued wake and its exact receipts are journaled before dispatch. A
  // restart cannot infer the attempted batch from a human-readable summary.
  recordWakeAttempt(wake: WakeRecord, requests: readonly PendingWake[]): void {
    const attempt: WakeAttempt = {
      wakeId: wake.id,
      spaceId: wake.spaceId,
      receipts: requests.map((r) => r.receipt),
    };
    this.db
      .prepare("INSERT INTO echo_meta (key,value_json,updated_at) VALUES (?,?,?)")
      .run("wake_attempt:" + wake.id, JSON.stringify(attempt), nowIso());
  }

  wakeAttempts(): WakeAttempt[] {
    return this.db
      .prepare("SELECT value_json FROM echo_meta WHERE key GLOB 'wake_attempt:*' ORDER BY rowid")
      .all()
      .map((row) => JSON.parse(String(row.value_json)) as WakeAttempt);
  }

  releaseWakeAttempt(id: WakeId): void {
    this.db.prepare("DELETE FROM echo_meta WHERE key = ?").run("wake_attempt:" + id);
  }

  completeDelivery(receipts: readonly string[], events: readonly FleetEvent[]): void {
    this.atomic(() => {
      const remove = this.db.prepare("DELETE FROM pending_wake WHERE id = ?");
      for (const id of receipts) {
        if (!remove.run(id).changes)
          this.db.prepare("DELETE FROM echo_meta WHERE key=?").run("root_wake:" + id);
      }
      for (const event of events) this.markFleetEventProcessed(event.id);
    });
  }

  private clearWakeAttempts(spaceId: SpaceId): void {
    this.db
      .prepare(
        "DELETE FROM echo_meta WHERE key GLOB 'wake_attempt:*' AND json_extract(value_json, '$.spaceId') = ?",
      )
      .run(spaceId);
  }
  discardPendingWakes(spaceId: SpaceId): void {
    this.atomic(() => {
      this.db.prepare("DELETE FROM pending_wake WHERE space_id = ?").run(spaceId);
      this.clearWakeAttempts(spaceId);
    });
  }

  saveWake(actor: string, wake: WakeRecord): WakeRecord {
    return this.commit(actor, "wake.saved", "wake", wake.id, { status: wake.status }, (emit) => {
      this.db
        .prepare(
          `INSERT INTO wake (id, space_id, reason, events_json, status, orchestrator_thread_id, run_id, tool_calls, created_at, settled_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             reason = excluded.reason,
             events_json = excluded.events_json,
             status = excluded.status,
             orchestrator_thread_id = excluded.orchestrator_thread_id,
             run_id = excluded.run_id,
             tool_calls = excluded.tool_calls,
             settled_at = excluded.settled_at`,
        )
        .run(
          wake.id,
          wake.spaceId,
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

  unfinishedWakes(): readonly WakeRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM wake WHERE status IN ('queued','delivered') ORDER BY rowid DESC")
      .all();
    return rows.map(mapWake);
  }

  getWake(wakeId: WakeId): WakeRecord | null {
    const row = this.db.prepare(`SELECT * FROM wake WHERE id = ?`).get(wakeId) as
      | Record<string, unknown>
      | undefined;
    return row ? mapWake(row) : null;
  }

  countWakesSince(spaceId: SpaceId | null, sinceIso: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM wake WHERE space_id IS ? AND created_at >= ? AND status != 'skipped'`,
      )
      .get(spaceId, sinceIso) as { readonly cnt: number };
    return row.cnt;
  }

  /** The Nth most recent charged wake releases the next slot, even after a cap was lowered. */
  wakeBudgetRetryAt(spaceId: SpaceId | null, limit: number, windowMs: number): number {
    const row = this.db
      .prepare(
        `SELECT created_at FROM wake WHERE space_id IS ? AND status != 'skipped'
         ORDER BY created_at DESC LIMIT 1 OFFSET ?`,
      )
      .get(spaceId, limit - 1) as { readonly created_at: string };
    // countWakesSince includes the boundary instant.
    return Date.parse(row.created_at) + windowMs + 1;
  }

  /** Only request native records referenced by live Echo data, never historical audit entries. */
  nativeReferences(env: FleetEnvironment): GatewayNativeReferences {
    const id = env.environmentId;
    const projectIds = this.db
      .prepare(`
      SELECT project_id AS id FROM space_project WHERE environment_id = ?
      UNION SELECT json_extract(verifier_config_json, '$.projectId') FROM goal_check
        WHERE json_extract(verifier_config_json, '$.environmentId') = ?
      UNION SELECT json_extract(effect_json, '$.projectId') FROM action
        WHERE status IN ('open', 'snoozed') AND json_extract(effect_json, '$.environmentId') = ?
    `)
      .all(id, id, id)
      .flatMap((row) => (row.id ? [row.id as ProjectId] : []));
    const threadIds = this.db
      .prepare(`
      SELECT thread_id AS id FROM managed_thread WHERE environment_id = ?
      UNION SELECT thread_id FROM thread_assignment WHERE environment_id = ?
      UNION SELECT thread_id FROM thread_link WHERE environment_id = ?
      UNION SELECT thread_id FROM action WHERE environment_id = ? AND status IN ('open', 'snoozed')
      UNION SELECT side_chat_thread_id FROM action WHERE environment_id = ?
      UNION SELECT json_extract(effect_json, '$.threadId') FROM action
        WHERE status IN ('open', 'snoozed') AND json_extract(effect_json, '$.environmentId') = ?
    `)
      .all(id, id, id, id, id, id)
      .flatMap((row) => (row.id ? [row.id as ThreadId] : []));
    if (env.role === "master") threadIds.push(...this.internalThreadIds());
    return { projectIds, threadIds };
  }

  internalThreadIds(): ReadonlySet<ThreadId> {
    const ids = new Set<ThreadId>();
    const root = this.getRootOrchestratorThreadId();
    if (root) ids.add(root);
    for (const row of this.db
      .prepare(`
      SELECT orchestrator_thread_id AS id FROM space WHERE orchestrator_thread_id IS NOT NULL
      UNION ALL SELECT builder_thread_id FROM widget WHERE builder_thread_id IS NOT NULL
      UNION ALL SELECT side_chat_thread_id FROM action WHERE side_chat_thread_id IS NOT NULL
    `)
      .all())
      ids.add(row.id as ThreadId);
    return ids;
  }

  /** Reconcile an explicit native deletion in one revision. Never cascade a Project into its threads. */
  reconcileNativeDeletions(env: FleetEnvironment, deleted: GatewayNativeReferences): void {
    if (!deleted.projectIds.length && !deleted.threadIds.length) return;
    const references = this.nativeReferences(env);
    const projects = new Set(deleted.projectIds);
    const threads = new Set(deleted.threadIds);
    const projectIds = references.projectIds.filter((id) => projects.has(id));
    const threadIds = references.threadIds.filter((id) => threads.has(id));
    if (!projectIds.length && !threadIds.length) return;
    const environmentId = env.environmentId;
    const projectList = JSON.stringify(projectIds);
    const threadList = JSON.stringify(threadIds);
    this.commit(
      "system:fleet_mirror",
      "environment.native_deleted",
      "environment",
      environmentId,
      { projectIds, threadIds },
      (emit) => {
        const members = this.db
          .prepare(`
          DELETE FROM space_project WHERE environment_id = ?
            AND project_id IN (SELECT value FROM json_each(?)) RETURNING space_id, project_id
        `)
          .all(environmentId, projectList);
        for (const row of members) {
          emit({
            kind: "member_deleted",
            environmentId,
            projectId: row.project_id as ProjectId,
            spaceId: row.space_id as SpaceId,
          });
        }
        const checks = this.db
          .prepare(`
          SELECT id FROM goal_check WHERE json_extract(verifier_config_json, '$.environmentId') = ?
            AND json_extract(verifier_config_json, '$.projectId') IN (SELECT value FROM json_each(?))
        `)
          .all(environmentId, projectList);
        for (const row of checks) {
          // A deleted target can no longer certify the goal. Keep the text and human attestations.
          this.goals.detachVerifierInTx(row.id as GoalCheckId, emit);
        }
        const links = this.db
          .prepare(`
          SELECT * FROM thread_link WHERE environment_id = ?
            AND thread_id IN (SELECT value FROM json_each(?))
        `)
          .all(environmentId, threadList);
        for (const row of links) this.goals.removeThreadLinkInTx(mapLink(row), emit);
        const removedAssignments = this.db
          .prepare(`
          DELETE FROM thread_assignment WHERE environment_id = ?
            AND thread_id IN (SELECT value FROM json_each(?)) RETURNING thread_id, space_id
        `)
          .all(environmentId, threadList);
        for (const spaceId of new Set(
          [...members, ...removedAssignments].map((row) => row.space_id),
        ))
          if (spaceId) this.expireUnavailablePickers(spaceId as SpaceId, emit);
        if (removedAssignments.length) {
          emit({
            kind: "thread_assignments_deleted",
            environmentId,
            threadIds: removedAssignments.map((row) => row.thread_id as ThreadId),
          });
        }
        const managed = this.db
          .prepare(`
          DELETE FROM managed_thread WHERE environment_id = ?
            AND thread_id IN (SELECT value FROM json_each(?)) RETURNING thread_id
        `)
          .all(environmentId, threadList);
        for (const row of managed) {
          emit({
            kind: "managed_thread_deleted",
            environmentId,
            threadId: row.thread_id as ThreadId,
          });
        }
        const outdated = this.db
          .prepare(`
          SELECT dedupe_key FROM action WHERE status IN ('open', 'snoozed') AND (
            (environment_id = ? AND thread_id IN (SELECT value FROM json_each(?))) OR
            (json_extract(effect_json, '$.environmentId') = ? AND (
              json_extract(effect_json, '$.threadId') IN (SELECT value FROM json_each(?)) OR
              json_extract(effect_json, '$.projectId') IN (SELECT value FROM json_each(?))
            ))
          )
        `)
          .all(environmentId, threadList, environmentId, threadList, projectList);
        for (const row of outdated) this.actions.expireActionInTx(String(row.dedupe_key), emit);
        const detached = this.db
          .prepare(`
          UPDATE action SET side_chat_thread_id = NULL WHERE environment_id = ?
            AND side_chat_thread_id IN (SELECT value FROM json_each(?)) RETURNING *
        `)
          .all(environmentId, threadList);
        for (const row of detached) emit({ kind: "action", value: mapAction(row) });

        if (env.role !== "master") return;
        const now = nowIso();
        const spaces = this.db
          .prepare(`
          UPDATE space SET orchestrator_thread_id = NULL, updated_at = ?
            WHERE orchestrator_thread_id IN (SELECT value FROM json_each(?)) RETURNING *
        `)
          .all(now, threadList);
        for (const row of spaces) emit({ kind: "space", value: mapSpace(row) });
        const widgets = this.db
          .prepare(`
          UPDATE widget SET builder_thread_id = NULL, updated_at = ?
            WHERE builder_thread_id IN (SELECT value FROM json_each(?)) RETURNING *
        `)
          .all(now, threadList);
        for (const row of widgets) emit({ kind: "widget", value: mapWidget(row) });
        const root = this.getRootOrchestratorThreadId();
        if (root && threads.has(root)) {
          this.db.prepare("DELETE FROM echo_meta WHERE key = 'root_orchestrator_thread_id'").run();
          emit({ kind: "root_orchestrator_thread", threadId: null });
        }
      },
    );
  }

  supervisedBrowserThreads(environmentId: EnvironmentId) {
    return this.db
      .prepare(`SELECT DISTINCT b.thread_id FROM worker_capture_boundary b
      JOIN effect_row launch ON launch.id=json_extract(b.launch_json, '$.operationId')
      WHERE b.environment_id=? AND launch.kind='launch_thread'
        AND json_extract(launch.payload_json, '$.supervisedAssistance')=1`)
      .all(environmentId)
      .map((row) => String(row.thread_id));
  }

  listManagedThreads(spaceId?: SpaceId | null) {
    const rows = spaceId
      ? this.db.prepare(`${selectManagedThreads} WHERE m.space_id=? ORDER BY m.rowid`).all(spaceId)
      : this.db.prepare(selectManagedThreads).all();
    return rows.map(mapManagedThread);
  }

  canChangeWorkerMode(
    spaceId: SpaceId,
    environmentId: EnvironmentId,
    threadId: ThreadId,
    assignmentRevision: number,
  ): boolean {
    return Boolean(
      this.db
        .prepare(`
      SELECT 1 FROM managed_thread m
      JOIN thread_assignment a ON a.environment_id=m.environment_id AND a.thread_id=m.thread_id
        AND a.space_id=m.space_id
      WHERE m.managed=1 AND m.space_id=? AND m.environment_id=? AND m.thread_id=? AND a.revision=?
        AND (${workerModeEditable})
    `)
        .get(spaceId, environmentId, threadId, assignmentRevision),
    );
  }

  // The work view includes only current assignments in active Spaces. Joining
  // the revision and connection state here avoids three queries per worker.
  activeWorkers(spaceId: SpaceId | null) {
    return this.db
      .prepare(`
      SELECT m.*, a.revision AS assignment_revision, e.status AS machine_status,
        (${workerModeEditable}) AS mode_editable
      FROM managed_thread m
      JOIN space s ON s.id=m.space_id AND s.status='active'
      JOIN thread_assignment a ON a.environment_id=m.environment_id AND a.thread_id=m.thread_id
        AND a.space_id=m.space_id
      LEFT JOIN environment e ON e.environment_id=m.environment_id
      WHERE m.managed=1 AND (? IS NULL OR m.space_id=?) ORDER BY m.rowid`)
      .all(spaceId, spaceId)
      .map((row) => ({
        ...mapManagedThread(row),
        spaceId: row.space_id as SpaceId,
        assignmentRevision: Number(row.assignment_revision),
        modeEditable: row.mode_editable === 1,
        connected: row.machine_status === "connected",
      }));
  }

  getManagedThread(environmentId: EnvironmentId, threadId: ThreadId): ManagedThread | null {
    const row = this.db
      .prepare(`${selectManagedThreads} WHERE m.environment_id = ? AND m.thread_id = ?`)
      .get(environmentId, threadId) as Record<string, unknown> | undefined;
    return row ? mapManagedThread(row) : null;
  }

  upsertManagedThread(
    actor: string,
    thread: ManagedThread,
    adoptionRunId?: RunId | null,
  ): ManagedThread {
    return this.commit(
      actor,
      "managed_thread.updated",
      "managed_thread",
      scopedThreadIdentityKey(thread.environmentId, thread.threadId),
      { managed: thread.managed, purpose: thread.purpose },
      (emit) => {
        const { environmentId, threadId, spaceId } = thread;
        const assignment = this.getThreadAssignment(environmentId, threadId);
        const prior = this.getManagedThread(environmentId, threadId);
        if (!assignment || (thread.launchedByEcho && assignment.source === "discovery")) {
          this.writeAssignment({ environmentId, threadId, spaceId, source: "worker" }, emit);
        } else if (assignment.spaceId !== spaceId) {
          throw new EchoRpcError({
            code: "conflict",
            reason: "The conversation has a different owner. Move it before enabling management.",
          });
        } else if (prior?.managed && (!thread.managed || prior.purpose !== thread.purpose)) {
          // A later opt-in cannot replay work done during revoked consent.
          this.writeAssignment(
            { environmentId, threadId, spaceId, source: assignment.source },
            emit,
          );
        }
        this.db
          .prepare(
            `INSERT INTO managed_thread (environment_id, thread_id, space_id, launched_by_echo, managed, purpose, auto_follow_ups, review_round)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(environment_id, thread_id) DO UPDATE SET
               space_id = excluded.space_id,
               launched_by_echo = excluded.launched_by_echo,
               managed = excluded.managed,
               purpose = excluded.purpose,
               auto_follow_ups = excluded.auto_follow_ups,
               review_round = excluded.review_round`,
          )
          .run(
            thread.environmentId,
            thread.threadId,
            thread.spaceId,
            thread.launchedByEcho ? 1 : 0,
            thread.managed ? 1 : 0,
            thread.purpose,
            thread.autoFollowUps,
            thread.reviewRound,
          );
        if (thread.managed && !prior?.managed) {
          const owner = this.getThreadAssignment(environmentId, threadId)!;
          const fresh = thread.launchedByEcho && !prior && owner.source === "worker";
          if (fresh || adoptionRunId !== undefined)
            this.workerCapture.register(owner, fresh, adoptionRunId);
          if (fresh && assignment?.source === "discovery") {
            // A successful atomic launch receipt supersedes provisional
            // discovery. Never rebind receipts of a moved or adopted thread.
            this.db
              .prepare(`UPDATE fleet_event SET payload_json=json_set(payload_json,
              '$.assignmentRevision',?,'$.spaceId',?) WHERE environment_id=? AND thread_id=?
              AND type='run_settled' AND json_extract(payload_json,'$.assignmentRevision')=?
              AND json_extract(payload_json,'$.sourceRevision') IS NULL`)
              .run(owner.revision, owner.spaceId, environmentId, threadId, assignment.revision);
          }
        }
        emit({ kind: "managed_thread", value: thread });
        return thread;
      },
    );
  }

  /** One indexed read per poll, including user-owned work with an active Goal link. */
  listWorkerThreadIds(environmentId: EnvironmentId): Set<ThreadId> {
    const rows = this.db
      .prepare(`
      SELECT thread_id AS id FROM managed_thread WHERE environment_id = ? AND managed = 1
      UNION
      SELECT l.thread_id AS id FROM thread_link l
      JOIN thread_assignment t ON t.environment_id = l.environment_id AND t.thread_id = l.thread_id
      JOIN goal_check c ON c.id = l.check_id
      JOIN goal g ON g.id = c.goal_id AND g.space_id = t.space_id
      WHERE l.environment_id = ? AND l.status = 'linked' AND l.role = 'works_for'
        AND c.status = 'active' AND g.status = 'active'
    `)
      .all(environmentId, environmentId);
    return new Set(rows.map((row) => row.id as ThreadId));
  }

  latestCapturedRun(environmentId: EnvironmentId, threadId: ThreadId) {
    return this.workerCapture.latest(environmentId, threadId);
  }

  recordWorkerStop(environmentId: EnvironmentId, threadId: ThreadId, runId: RunId, actor: string) {
    const owner = this.getThreadAssignment(environmentId, threadId);
    if (owner) this.workerCapture.stop(owner, runId, actor);
  }

  recordWorkerDispatch(effect: EffectRecord, threadId: ThreadId, runId: RunId | null) {
    if (effect.payload.kind !== "launch_thread" && effect.payload.kind !== "send_message") return;
    const owner = this.getThreadAssignment(effect.payload.environmentId, threadId);
    if (owner) this.workerCapture.dispatch(owner, effect, runId);
  }

  canAccessWorkerResult(
    environmentId: EnvironmentId,
    threadId: ThreadId,
    spaceId: SpaceId,
    revision: number,
    runId?: RunId,
  ) {
    const owner = this.getThreadAssignment(environmentId, threadId);
    return (
      !!owner &&
      owner.spaceId === spaceId &&
      owner.revision === revision &&
      this.workerCapture.authorized(owner, undefined, runId)
    );
  }

  isCurrentFleetEvent(event: FleetEvent): boolean {
    const { environmentId, threadId, payload } = event;
    if (!threadId) return true;
    const owner = this.getThreadAssignment(environmentId, threadId);
    if (payload.assignmentRevision === undefined) return owner?.source !== "move";
    if (
      payload.assignmentRevision !== (owner?.revision ?? null) ||
      payload.spaceId !== (owner?.spaceId ?? null)
    )
      return false;
    if (owner?.spaceId && this.getSpace(owner.spaceId)?.status !== "active") return false;
    if (payload.sourceRevision !== undefined) {
      return (
        !!owner &&
        !!event.runId &&
        this.workerCapture.authorized(
          owner,
          typeof payload.projectId === "string" ? (payload.projectId as ProjectId) : null,
          event.runId,
          Number(payload.sourceRevision),
        )
      );
    }
    return true;
  }

  threadSettlements(environmentId: EnvironmentId, threadId: ThreadId) {
    return this.db
      .prepare(`SELECT id, environment_id AS environmentId, thread_id AS threadId,
      run_id AS runId, type, dedupe_key AS dedupeKey, observed_at AS observedAt,
      processed_at AS processedAt, payload_json AS payload FROM fleet_event
      WHERE environment_id=? AND thread_id=? AND type='run_settled'
      AND rowid IN (SELECT MAX(rowid) FROM fleet_event f WHERE f.type='run_settled'
        AND f.environment_id=? AND f.thread_id=? GROUP BY run_id)
      ORDER BY rowid`)
      .all(environmentId, threadId, environmentId, threadId)
      .map((row) => ({ ...row, payload: JSON.parse(String(row.payload)) }) as FleetEvent)
      .filter((event) => this.isCurrentFleetEvent(event));
  }

  listUnprocessedFleetEvents(environmentId: EnvironmentId, threadId: ThreadId): FleetEvent[] {
    return this.db
      .prepare(`SELECT id, environment_id AS environmentId, thread_id AS threadId,
      run_id AS runId, type, dedupe_key AS dedupeKey, observed_at AS observedAt,
      processed_at AS processedAt, payload_json AS payload FROM fleet_event
      WHERE environment_id=? AND thread_id=? AND processed_at IS NULL ORDER BY rowid`)
      .all(environmentId, threadId)
      .map((row) => ({ ...row, payload: JSON.parse(String(row.payload)) }) as FleetEvent);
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
      .prepare(`UPDATE fleet_event SET processed_at = ? WHERE id = ? AND processed_at IS NULL`)
      .run(nowIso(), eventId);
  }

  get automationPause(): string | null {
    return this.getMeta<string>("automation.pause");
  }

  setAutomationPause(actor: string, value: string | null) {
    return this.setMeta(actor, "automation.pause", value, { kind: "automation_pause", value });
  }

  getMeta<T>(key: string): T | null {
    const row = this.db.prepare(`SELECT value_json FROM echo_meta WHERE key = ?`).get(key) as
      | { readonly value_json: string }
      | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.value_json) as T;
    } catch {
      return null;
    }
  }

  setMeta<T>(actor: string, key: string, value: T, extraDelta?: EchoDeltaEntity): T {
    return this.commit(actor, "meta.updated", "meta", key, { key }, (emit) => {
      this.db
        .prepare(
          `INSERT INTO echo_meta (key, value_json, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET
             value_json = excluded.value_json,
             updated_at = excluded.updated_at`,
        )
        .run(key, JSON.stringify(value), nowIso());
      if (extraDelta) {
        emit(extraDelta);
      }
      return value;
    });
  }

  getRootOrchestratorThreadId(): ThreadId | null {
    const value = this.getMeta<ThreadId | null>("root_orchestrator_thread_id");
    return typeof value === "string" && value.length > 0 ? value : null;
  }

  setRootOrchestratorThreadId(actor: string, threadId: ThreadId | null): ThreadId | null {
    return this.setMeta(actor, "root_orchestrator_thread_id", threadId, {
      kind: "root_orchestrator_thread",
      threadId,
    });
  }

  getRootOrchestratorProfile(): OrchestratorProfile {
    const stored = this.getMeta<OrchestratorProfile>("root_orchestrator_profile");
    if (
      stored &&
      typeof stored.provider === "string" &&
      stored.provider.trim().length > 0 &&
      typeof stored.model === "string" &&
      stored.model.trim().length > 0
    ) {
      return {
        provider: stored.provider.trim(),
        model: stored.model.trim(),
        ...(stored.options !== undefined ? { options: stored.options } : {}),
        ...(typeof stored.effort === "string" && stored.effort.trim().length > 0
          ? { effort: stored.effort.trim() }
          : {}),
      };
    }
    return { ...DEFAULT_ORCHESTRATOR_PROFILE };
  }

  setRootOrchestratorProfile(actor: string, profile: OrchestratorProfile): OrchestratorProfile {
    const normalized: OrchestratorProfile = {
      provider: profile.provider.trim(),
      model: profile.model.trim(),
      ...(profile.options !== undefined ? { options: profile.options } : {}),
      ...(typeof profile.effort === "string" && profile.effort.trim().length > 0
        ? { effort: profile.effort.trim() }
        : {}),
    };
    return this.setMeta(actor, "root_orchestrator_profile", normalized, {
      kind: "root_models",
      value: { ...this.getRootModels(), orchestratorProfile: normalized },
    });
  }

  getRootModels(): RootModelSettings {
    return {
      orchestratorProfile: this.getRootOrchestratorProfile(),
      actionModelSelection:
        this.getMeta<RootModelSettings["actionModelSelection"]>("root_action_model") ?? null,
      widgetModelSelection:
        this.getMeta<RootModelSettings["widgetModelSelection"]>("root_widget_model") ?? null,
    };
  }

  setRootModel(actor: string, override: RootModelOverride): RootModelSettings {
    const models = this.getRootModels();
    const action = override.role === "action";
    const updated = action
      ? { ...models, actionModelSelection: override.selection }
      : { ...models, widgetModelSelection: override.selection };
    this.setMeta(actor, action ? "root_action_model" : "root_widget_model", override.selection, {
      kind: "root_models",
      value: updated,
    });
    return updated;
  }

  getRootBudgets(): RootBudgets {
    const stored = this.getMeta<Partial<RootBudgets>>("root_budgets");
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) {
      return { ...DEFAULT_ROOT_BUDGETS };
    }
    const valid = (value: unknown): number | null =>
      typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : null;
    return {
      orchestratorRunsPerHour: valid(stored.orchestratorRunsPerHour),
      orchestratorRunsPerDay: valid(stored.orchestratorRunsPerDay),
      maxToolCallsPerRun: valid(stored.maxToolCallsPerRun),
    };
  }

  setRootBudgets(actor: string, budgets: RootBudgets): RootBudgets {
    const normalized: RootBudgets = {
      orchestratorRunsPerHour: budgets.orchestratorRunsPerHour,
      orchestratorRunsPerDay: budgets.orchestratorRunsPerDay,
      maxToolCallsPerRun: budgets.maxToolCallsPerRun,
    };
    return this.setMeta(actor, "root_budgets", normalized, {
      kind: "root_budgets",
      value: normalized,
    });
  }

  // ── Full Snapshot ───────────────────────────────────────────────────────────

  snapshotEnvironments() {
    return this.db.prepare("SELECT * FROM environment").all().map(mapEnvironment);
  }

  // Widget reads use the same domain rows as sync. Keep device grants,
  // historical receipts and the rendered widgets themselves out of this path.
  readCoreState() {
    // Listing Actions can commit a missed assistance deadline. Capture its revision too.
    const actions = this.actions.listActions();
    return {
      revision: this.database.getRevision(),
      spaces: this.listSpaces(),
      goals: this.goals.listGoals(),
      checks: this.goals.listChecks(),
      actions,
      environments: this.snapshotEnvironments(),
    };
  }

  getSnapshot(): EchoSnapshot {
    const workspace = this.getMeta<NonNullable<EchoSnapshot["workspace"]>>("workspace.display");
    const all = (table: string, order = "") =>
      this.db.prepare(`SELECT * FROM ${table} ${order}`).all() as Array<Record<string, unknown>>;
    // Sort only identities across history. Load the selected payloads last,
    // preserving the original insertion order for equal timestamps.
    const recent = (table: "effect_row" | "wake", limit: number) =>
      this.db
        .prepare(`SELECT * FROM ${table} WHERE rowid IN
        (SELECT rowid FROM ${table} ORDER BY created_at DESC, rowid LIMIT ?)
        ORDER BY created_at DESC, rowid`)
        .all(limit);
    const state = this.readCoreState();
    return {
      ...(workspace ? { workspace } : {}),
      revision: state.revision,
      rootOrchestratorThreadId: this.getRootOrchestratorThreadId(),
      rootModels: this.getRootModels(),
      rootBudgets: this.getRootBudgets(),
      automationPause: this.automationPause,
      spaces: state.spaces,
      members: this.listSpaceProjects(),
      policies: this.listPolicies(),
      rules: all("learned_rule", "ORDER BY created_at DESC").map(mapRule),
      goals: state.goals,
      checks: state.checks,
      links: all("thread_link").map(mapLink),
      actions: state.actions,
      // These windows apply only to the client snapshot. Recovery, delivery
      // and budgeting query their own records regardless of their age or rank.
      effects: recent("effect_row", 200).map(mapEffect),
      wakes: recent("wake", 100).map(mapWake),
      environments: state.environments,
      devices: all("device").map(mapDevice),
      deviceGrants: all("device_grant").map(mapDeviceGrant),
      threadAssignments: all("thread_assignment").map(mapThreadAssignment),
      managedThreads: this.listManagedThreads(),
      boards: this.boards.listBoards(),
      boardWidgets: all("board_widget", "ORDER BY position, id").map(mapBoardWidget),
      widgets: this.boards.listWidgets(),
      widgetApprovals: all("widget_approval").map(mapWidgetApproval),
      widgetSnapshots: all("widget_snapshot").map(mapWidgetSnapshot),
      // The live feed prepends every write, including events in the same millisecond.
      recentActivity: all("activity", "ORDER BY at DESC, rowid DESC LIMIT 100").map(mapActivity),
    };
  }
}
