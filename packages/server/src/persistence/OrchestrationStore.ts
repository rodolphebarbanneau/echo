// oxlint-disable effecttsgo/node-builtin-import -- Record IDs and approval digests are computed in synchronous SQLite transactions.
import { epochMillis, isoAt, nowIso } from "../time.ts";
import * as NodeCrypto from "node:crypto";
import {
  BOARD_LAYOUT_COLUMNS,
  BOARD_LAYOUT_MAX_ROW,
  BUILTIN_WIDGET_DEFS,
  DEFAULT_ORCHESTRATOR_PROFILE,
  DEFAULT_SPACE_BUDGETS,
  DEFAULT_PROTECTED_BRANCHES,
  EMPTY_WIDGET_CONFIG_DIGEST,
  ECHO_RPC_METHODS,
  EchoRpcError,
  boardColumnRows,
  boardColumnWidth,
  groupBoardColumns,
  normalizeBoardLayout,
  placeBoardWidgetBeside,
  removeBoardLayoutItem,
  resolveBoardLayout,
  sameBoardWidgetLayout,
  scopedThreadIdentityKey,
  stackBoardWidget,
  type Action,
  type ActionId,
  type ActivityEntry,
  type ActivityId,
  type AnyWidgetSlug,
  type Board,
  type BoardId,
  type BoardLayoutCommit,
  type BoardLayoutItem,
  type BoardLayoutUpdate,
  type BoardSlug,
  type BoardTemplate,
  type BoardWidget,
  type BoardWidgetId,
  type BoardWidgetLayout,
  type Device,
  type DeviceGrant,
  type DeviceId,
  type EchoDeltaEntity,
  type Space,
  type SpaceId,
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
  type OrchestratorProfile,
  type ProjectId,
  type SpaceProject,
  type SpacePolicy,
  type SpacePolicyPatch,
  type RunId,
  type ThreadAssignment,
  type ThreadId,
  type ThreadLink,
  type ThreadLinkId,
  type WakeId,
  type WakeRecord,
  type WidgetAppearance,
  type WidgetApproval,
  type WidgetId,
  type WidgetManifest,
  type WidgetRecord,
  type WidgetSize,
  type WidgetSnapshot,
} from "@echo/contracts";
import type { GatewayNativeReferences, NativeThreadIdentity } from "../fleet/T3Gateway.ts";
import type { ChangeFeed } from "../api/ChangeFeed.ts";
import type { OrchestrationDatabase } from "./OrchestrationDatabase.ts";
import { WorkerCapture } from "./WorkerCapture.ts";

export function newId(prefix: string): string {
  return `${prefix}_${NodeCrypto.randomUUID()}`;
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
  return NodeCrypto.createHash("sha256").update(input).digest("hex");
}

export function widgetConfigDigest(config: BoardWidget["config"]): string {
  return Object.keys(config).length === 0
    ? EMPTY_WIDGET_CONFIG_DIGEST
    : sha256Hex(canonicalJson(config));
}

// Hidden placements keep their neighbours privately. A saved column alone
// cannot distinguish a new line in a stack from a card beside another.
type StackAnchor = {
  above: BoardWidgetId | null;
  below: BoardWidgetId | null;
  left?: BoardWidgetId;
  right?: BoardWidgetId;
  peers?: readonly BoardWidgetId[];
};
type RestoreAnchor = { id: BoardWidgetId; row: number } | StackAnchor;

function restoreAnchor(
  items: readonly BoardLayoutItem[],
  index: number,
): RestoreAnchor | undefined {
  const { id, layout } = items[index]!;
  const following = items[index + 1];
  if (layout.stack || following?.layout.stack) {
    const column = groupBoardColumns(items).find((group) => group.some((card) => card.id === id))!;
    const rows = boardColumnRows(column);
    const y = rows.findIndex((line) => line.some((card) => card.id === id));
    const line = rows[y]!;
    const x = line.findIndex((card) => card.id === id);
    // Hiding the only card above or below a split line dissolves the
    // remaining line into ordinary columns. Keep its membership privately.
    const peers = rows.length === 2 && line.length === 1 ? rows[1 - y] : undefined;
    return {
      above: rows[y - 1]?.at(-1)?.id ?? null,
      below: rows[y + 1]?.[0]?.id ?? null,
      ...(x > 0 && { left: line[x - 1]!.id }),
      ...(x + 1 < line.length && { right: line[x + 1]!.id }),
      ...(peers && peers.length > 1 && { peers: peers.map((peer) => peer.id) }),
    };
  }
  // When the whole row disappears, reopen it before the same successor.
  if (layout.column === 0 && following && following.layout.row > layout.row) {
    return { id: following.id, row: following.layout.row };
  }
  return undefined;
}

function storedLayout(value: unknown) {
  if (!value) return {};
  const { anchor, ...layout } = JSON.parse(String(value)) as BoardWidgetLayout & {
    anchor?: RestoreAnchor;
  };
  return { layout, anchor };
}

function restoreInStack(
  items: readonly BoardLayoutItem[],
  card: BoardLayoutItem,
  anchor: StackAnchor,
): readonly BoardLayoutItem[] | null {
  const right = items.find((item) => item.id === anchor.right);
  const horizontal = right ?? items.find((item) => item.id === anchor.left);
  const below = items.find((item) => item.id === anchor.below);
  const target = horizontal ?? below ?? items.find((item) => item.id === anchor.above);
  if (!target) return null;

  const side = target === right || target === below ? "before" : "after";
  const staged = [...items, card];
  const peers = anchor.peers;
  if (peers) {
    // Only regroup the original peers if they are still adjacent standalone
    // columns in order. Never capture another card or tear apart a new stack.
    const start = items.findIndex((item) => item.id === peers[0]);
    if (start < 0) return null;
    for (const [offset, id] of peers.entries()) {
      const peer = items[start + offset];
      if (
        peer?.id !== id ||
        peer.layout.row !== target.layout.row ||
        peer.layout.stack ||
        items[start + offset + 1]?.layout.stack
      ) {
        return null;
      }
      if (offset > 0) {
        staged[start + offset] = {
          id,
          layout: { ...peer.layout, stack: offset, beside: true },
        };
      }
    }
  }
  const next = horizontal
    ? placeBoardWidgetBeside(staged, card.id, target.id, side)
    : stackBoardWidget(staged, card.id, target.id, side, true);
  // A drag can fit a card into a smaller slot, but restoring should preserve
  // its saved width. A rejected insertion leaves the card on its staging row.
  const restored = next.find((item) => item.id === card.id)?.layout;
  return restored?.row === target.layout.row && restored.width === card.layout.width ? next : null;
}

function matchesPlacement(
  widget: BoardWidget | undefined,
  position: number,
  size: WidgetSize,
  layout: BoardWidgetLayout | null,
): boolean {
  return (
    widget?.position === position &&
    widget.size === size &&
    sameBoardWidgetLayout(widget.layout, layout)
  );
}

function validateLayoutUpdate(
  current: ReadonlyMap<BoardWidgetId, BoardWidget>,
  { expected, placements }: BoardLayoutUpdate,
): void {
  if (
    expected.length !== current.size ||
    new Set(expected.map((entry) => entry.boardWidgetId)).size !== current.size ||
    expected.some(
      ({ boardWidgetId, position, size, layout }) =>
        !matchesPlacement(current.get(boardWidgetId), position, size, layout),
    )
  ) {
    throw new EchoRpcError({
      code: "conflict",
      reason: "The board layout changed while you were editing. Reload the layout and try again.",
    });
  }
  if (
    placements.length !== current.size ||
    new Set(placements.map((entry) => entry.boardWidgetId)).size !== current.size ||
    placements.some((entry) => !current.has(entry.boardWidgetId))
  ) {
    throw new EchoRpcError({
      code: "invalid_input",
      reason: "Include each visible widget on this board exactly once.",
    });
  }
  // Undo can restore a mix of manual and automatic placements. Only the manual
  // slots reserve cells. Reject edits that would change when rendered.
  const manual = placements.flatMap(({ boardWidgetId: id, layout }) =>
    layout ? [{ id, layout }] : [],
  );
  const canonical = normalizeBoardLayout(manual);
  if (
    manual.some(
      ({ layout }, index) =>
        layout.column + layout.width > BOARD_LAYOUT_COLUMNS ||
        !sameBoardWidgetLayout(layout, canonical[index]?.layout),
    )
  ) {
    throw new EchoRpcError({
      code: "invalid_input",
      reason:
        "Place widgets from the top left without gaps or overlaps. Keep cards in reading order within each stack and leave at most one blank row between groups.",
    });
  }
}

export const BUILTIN_WIDGET_SLUGS: ReadonlySet<string> = new Set<string>(
  BUILTIN_WIDGET_DEFS.map((d) => d.slug),
);

export function isBuiltinWidgetSlug(slug: string): boolean {
  return BUILTIN_WIDGET_SLUGS.has(slug);
}

const MUTATION_CACHE_MAX_ROWS = 1_000;
const MUTATION_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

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

export class OrchestrationStore {
  readonly database: OrchestrationDatabase;
  readonly feed: ChangeFeed;
  readonly workerCapture = new WorkerCapture(this);
  private mutationSavesSincePrune = 0;

  constructor(database: OrchestrationDatabase, feed: ChangeFeed) {
    this.database = database;
    this.feed = feed;
    // Treat any persisted enrolment response as sensitive, even after an interrupted upgrade.
    this.db
      .prepare(
        "UPDATE client_mutation SET response_json = '{}' WHERE method = ? AND response_json != '{}'",
      )
      .run(ECHO_RPC_METHODS.fleetEnrolDevice);
    this.seedDefaults();
  }

  private get db() {
    return this.database.db;
  }

  private batchChanges: Array<{ revision: number; changes: EchoDeltaEntity[] }> | null = null;

  /** Publish all deltas only after the outer SQLite transaction has committed. */
  atomic<T>(write: () => T): T {
    if (this.batchChanges) return write();
    const batch: NonNullable<OrchestrationStore["batchChanges"]> = [];
    this.batchChanges = batch;
    let result: T;
    try {
      result = this.database.transaction(write);
    } finally {
      this.batchChanges = null;
    }
    for (const { revision, changes } of batch) this.feed.publish(revision, changes);
    return result;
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
    const write = () => {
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
    };
    const result = this.batchChanges ? write() : this.database.transaction(write);
    if (this.batchChanges) this.batchChanges.push({ revision, changes });
    else this.feed.publish(revision, changes);
    return result;
  }

  // ── Client mutation idempotency (scoped by mutationId + method + actor) ─────

  mutationCacheKey(mutationId: string, method: string, actor: string): string {
    return `${actor}\u001f${method}\u001f${mutationId}`;
  }

  getCachedMutation<T>(mutationId: string, method: string, actor: string): T | null {
    const scopedKey = this.mutationCacheKey(mutationId, method, actor);
    const row = this.db
      .prepare(
        `SELECT response_json, created_at FROM client_mutation WHERE mutation_id = ? AND method = ?`,
      )
      .get(scopedKey, method) as
      | { readonly response_json: string; readonly created_at: string }
      | undefined;
    if (!row) return null;
    const createdAtMs = Date.parse(row.created_at);
    if (Number.isFinite(createdAtMs) && epochMillis() - createdAtMs > MUTATION_CACHE_TTL_MS) {
      this.db.prepare(`DELETE FROM client_mutation WHERE mutation_id = ?`).run(scopedKey);
      return null;
    }
    if (row.response_json === "null") {
      throw new EchoRpcError({
        code: "conflict",
        reason: "This operation already completed. Refresh to see the current state.",
      });
    }
    return JSON.parse(row.response_json) as T;
  }

  saveCachedMutation(mutationId: string, method: string, actor: string, response: unknown): void {
    const scopedKey = this.mutationCacheKey(mutationId, method, actor);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO client_mutation (mutation_id, method, response_json, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(
        scopedKey,
        method,
        method === ECHO_RPC_METHODS.fleetEnrolDevice ? "{}" : JSON.stringify(response),
        nowIso(),
      );
    this.mutationSavesSincePrune += 1;
    if (this.mutationSavesSincePrune >= 32) {
      this.mutationSavesSincePrune = 0;
      this.pruneCachedMutations();
    }
  }

  pruneCachedMutations(nowMs = epochMillis(), maxRows = MUTATION_CACHE_MAX_ROWS): number {
    const cutoffIso = isoAt(nowMs - MUTATION_CACHE_TTL_MS);
    const expiredRes = this.db
      .prepare(`DELETE FROM client_mutation WHERE created_at < ?`)
      .run(cutoffIso);
    const excessRes = this.db
      .prepare(
        `DELETE FROM client_mutation
         WHERE mutation_id NOT IN (
           SELECT mutation_id FROM client_mutation ORDER BY created_at DESC LIMIT ?
         )`,
      )
      .run(maxRows);
    return Number(expiredRes.changes) + Number(excessRes.changes);
  }

  // ── Seeding built-in widgets and default Root board ─────────────────────────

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
      const existingRoot = this.db
        .prepare(`SELECT id FROM board WHERE space_id IS NULL AND slug = 'board'`)
        .get() as { readonly id: string } | undefined;
      if (!existingRoot) this.insertInitialBoard("board_root_default" as BoardId, null, "default");
    });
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
      reviewMaxRounds: 3,
      landingMode: "ask",
      landingBranches: [],
      protectedBranches: [...DEFAULT_PROTECTED_BRANCHES],
      threadRuntimeMode: "auto",
      workerModelSelection: null,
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
          machines_json, orchestrator_profile_json, worker_model_selection_json, budgets_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
        JSON.stringify(policy.budgets),
        policy.updatedAt,
      );
  }

  getSpace(id: SpaceId): Space | null {
    const row = this.db.prepare(`SELECT * FROM space WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapSpace(row) : null;
  }

  listSpaces(): ReadonlyArray<Space> {
    const rows = this.db
      .prepare(`SELECT * FROM space ORDER BY position, created_at`)
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapSpace(r));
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
      for (const action of expired) emit({ kind: "action", value: this.mapAction(action) });
      // Deleting a Space must not turn its workers into globally managed threads.
      const detached = this.db
        .prepare(
          "UPDATE managed_thread SET space_id = NULL, managed = 0, launched_by_echo = 0 WHERE space_id = ? RETURNING *",
        )
        .all(id);
      for (const thread of detached)
        emit({ kind: "managed_thread", value: this.mapManagedThread(thread) });
      const unassigned = this.db
        .prepare(`
        UPDATE thread_assignment SET space_id = NULL, source = 'move', revision = ?
        WHERE space_id = ? RETURNING *
      `)
        .all(this.database.getRevision() + 1, id);
      if (unassigned.length) {
        emit({
          kind: "thread_assignments",
          values: unassigned.map((row) => this.mapThreadAssignment(row)),
        });
      }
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
        emit({ kind: "member", value: member });
        return member;
      },
    );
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
          return true;
        }
        return false;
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

  getThreadAssignment(environmentId: EnvironmentId, threadId: ThreadId): ThreadAssignment | null {
    const row = this.db
      .prepare("SELECT * FROM thread_assignment WHERE environment_id = ? AND thread_id = ?")
      .get(environmentId, threadId);
    return row ? this.mapThreadAssignment(row) : null;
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
      this.getEnvironment(environmentId)?.role === "master" ? this.internalThreadIds() : null;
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
          return this.mapThreadAssignment(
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
    const assignment = this.mapThreadAssignment(row!);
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
          if (input.boundaryRunId !== undefined)
            this.workerCapture.register(owner, false, undefined, input.boundaryRunId);
          for (const row of this.db
            .prepare(`SELECT dedupe_key FROM action
            WHERE environment_id=? AND thread_id=? AND status IN ('open','snoozed')
              AND source IN ('engine','t3_request','t3_workflow')`)
            .all(environmentId, threadId))
            this.expireActionInTx(String(row.dedupe_key), emit);
        }
        return owner;
      },
    );
  }

  getPolicy(spaceId: SpaceId): SpacePolicy | null {
    const row = this.db.prepare(`SELECT * FROM space_policy WHERE space_id = ?`).get(spaceId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapPolicy(row) : null;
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
    return row ? this.mapRule(row) : null;
  }

  toggleLearnedRule(actor: string, ruleId: LearnedRuleId, enabled: boolean): LearnedRule {
    const row = this.db.prepare(`SELECT * FROM learned_rule WHERE id = ?`).get(ruleId) as
      | Record<string, unknown>
      | undefined;
    if (!row) throw new Error(`LearnedRule not found: ${ruleId}`);
    const updated: LearnedRule = { ...this.mapRule(row), enabled };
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
    return rows.map((r) => this.mapRule(r));
  }

  // ── Goals, Checks & Links ───────────────────────────────────────────────────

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
    return this.commit(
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
    return row ? this.mapGoal(row) : null;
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
      if (
        closeMode !== existing.closeMode ||
        (existing.status === "paused" && status === "active")
      ) {
        this.reconcileGoalStatusInTx(goalId, emit);
        return this.getGoal(goalId)!;
      }
      return updated;
    });
  }

  deleteGoal(actor: string, goalId: GoalId): boolean {
    const existing = this.getGoal(goalId);
    if (!existing) return false;
    return this.commit(actor, "goal.deleted", "goal", goalId, { title: existing.title }, (emit) => {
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
    });
  }

  private expireGoalActionsInTx(goalId: GoalId, emit: (delta: EchoDeltaEntity) => void): void {
    this.expireActionInTx(`goal_proposal:${goalId}`, emit);
    this.expireActionInTx(`stalled_goal:${goalId}`, emit);
    const proposals = this.db
      .prepare(`SELECT dedupe_key FROM action WHERE status IN ('open', 'snoozed')
      AND json_extract(proposal_json, '$.goalId') = ?`)
      .all(goalId) as { dedupe_key: string }[];
    for (const row of proposals) this.expireActionInTx(row.dedupe_key, emit);
    for (const check of this.listChecksForGoal(goalId)) {
      this.expireActionInTx(`check_proposal:${check.id}`, emit);
      this.expireActionInTx(`verifier_ready:${check.id}`, emit);
    }
  }

  private expireActionInTx(dedupeKey: string, emit: (delta: EchoDeltaEntity) => void): void {
    const action = this.findActionByDedupeKey(dedupeKey);
    if (!action || (action.status !== "open" && action.status !== "snoozed")) return;
    const expired: Action = {
      ...action,
      status: "expired",
      snoozedUntil: null,
      resolvedAt: nowIso(),
    };
    this.saveActionRow(expired);
    emit({ kind: "action", value: expired });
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
      throw new Error(
        "Invariant I2 violation: a check with decider='echo' MUST have a verifier other than 'none'.",
      );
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
    return this.commit(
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
    return row ? this.mapCheck(row) : null;
  }

  listChecksForGoal(goalId: GoalId): ReadonlyArray<GoalCheck> {
    const rows = this.db
      .prepare(
        `SELECT * FROM goal_check WHERE goal_id = ? AND status != 'removed' ORDER BY position ASC`,
      )
      .all(goalId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapCheck(r));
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
    patch: CheckPatch,
  ): GoalCheck {
    const change = this.prepareCheckUpdate(caller, checkId, patch);
    return this.commit(
      actor,
      "check.updated",
      "check",
      checkId,
      { caller, met: change.updated.met },
      (emit) => this.saveCheckInTx(change, emit),
    );
  }

  private prepareCheckUpdate(
    caller: "user" | "verifier" | "system",
    checkId: GoalCheckId,
    patch: CheckPatch,
  ) {
    const existing = this.getCheck(checkId);
    if (!existing) throw new Error(`GoalCheck not found: ${checkId}`);

    if (patch.met !== undefined && caller === "system") {
      throw new Error(
        "Invariant I1 violation: only CheckVerifier or a user session may set check.met.",
      );
    }

    const nextDecider = patch.decider ?? existing.decider;
    const nextConfig = patch.verifierConfig ?? existing.verifierConfig;
    if (nextDecider === "echo" && nextConfig.kind === "none") {
      throw new Error(
        "Invariant I2 violation: a check with decider='echo' MUST have a verifier other than 'none'.",
      );
    }

    // Invariant I3: heldOpen prevents verifier from marking check met.
    if (caller === "verifier" && existing.heldOpen && patch.met === true) {
      throw new Error("Invariant I3 violation: check is heldOpen and cannot be auto-marked met.");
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
    return { updated, expireConfirmation };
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
    if (updated.status !== "proposed") this.expireActionInTx(`check_proposal:${updated.id}`, emit);
    if (expireConfirmation) this.expireActionInTx(`verifier_ready:${updated.id}`, emit);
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
      .get(input.checkId, input.environmentId, input.threadId) as
      | Record<string, unknown>
      | undefined;

    if (existing) {
      const mapped = this.mapLink(existing);
      if (input.status === "suggested") {
        // A suggestion cannot revive a dismissal or downgrade a confirmed link.
        if (mapped.status === "dismissed") return null;
        if (mapped.status === "linked") return mapped;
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
      .map((row) => this.mapLink(row));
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
      this.removeThreadLinkInTx(existing, emit);
      return true;
    });
  }

  private removeThreadLinkInTx(existing: ThreadLink, emit: (delta: EchoDeltaEntity) => void): void {
    this.db.prepare("DELETE FROM thread_link WHERE id = ?").run(existing.id);
    emit({ kind: "link_deleted", id: existing.id });
    // Spec 4.3: removing a confirmed proof link invalidates the dependent check.
    if (existing.role !== "proof" || existing.status !== "linked") return;
    this.expireActionInTx(`verifier_ready:${existing.checkId}`, emit);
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
      const enrich =
        actor === "system:action_factory" &&
        (restrict ||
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
        payloadDigest,
        sideChatThreadId: input.sideChatThreadId ?? existing.sideChatThreadId ?? null,
        askHistory: input.askHistory ?? existing.askHistory ?? [],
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
      sideChatThreadId: input.sideChatThreadId ?? null,
      askHistory: input.askHistory ?? [],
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
          id, space_id, check_id, environment_id, thread_id, source, source_ref, dedupe_key,
          kind, rank, ask, summary, options_json, steps_json, recommendation_json, evidence_json,
          proposal_json, effect_json, payload_digest, status, snoozed_until, resolved_by, resolution_json,
          undo_json, side_chat_thread_id, ask_history_json, created_at, resolved_at, created_revision
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
        this.database.getRevision() + 1,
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

  /** Reuse a still-open question across runs without erasing a previous decision. */
  pendingWorkerQuestion(key: string): Action | null {
    const row = this.db
      .prepare(
        "SELECT * FROM action WHERE dedupe_key GLOB ? AND status IN ('open','snoozed') ORDER BY rowid DESC LIMIT 1",
      )
      .get(key + ":*") as Record<string, unknown> | undefined;
    return row ? this.mapAction(row) : null;
  }

  findPendingProposal(spaceId: SpaceId, sourceRef: string): Action | null {
    const row = this.db
      .prepare(`SELECT * FROM action WHERE space_id = ? AND source = 'engine' AND source_ref = ?
      AND status IN ('open', 'snoozed', 'dismissed') ORDER BY rowid DESC LIMIT 1`)
      .get(spaceId, sourceRef) as Record<string, unknown> | undefined;
    return row ? this.mapAction(row) : null;
  }

  listActions(filter?: {
    readonly spaceId?: SpaceId | null;
    readonly status?: Action["status"];
  }): ReadonlyArray<Action> {
    let sql = `SELECT * FROM action WHERE 1=1`;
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
  recordEffect(actor: string, effect: EffectRecord, spaceId: SpaceId | null = null): EffectRecord {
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
    return row ? this.mapEffect(row) : null;
  }

  listExecutingEffects(): ReadonlyArray<EffectRecord> {
    const rows = this.db
      .prepare(`SELECT * FROM effect_row WHERE status = 'executing' ORDER BY created_at ASC`)
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapEffect(r));
  }

  // ── Wakes, Managed Threads, Fleet & Events ──────────────────────────────────

  // Delivery receipts are internal queue state, not user-visible mutations.
  queueWake(spaceId: SpaceId, reason: string, events: readonly FleetEvent[]): string {
    const id = newId("pending");
    this.db
      .prepare(
        "INSERT INTO pending_wake (id, space_id, reason, events_json, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(id, spaceId, reason, JSON.stringify(events), nowIso());
    return id;
  }

  pendingWakes() {
    const rows = this.db
      .prepare("SELECT id, space_id, reason, events_json FROM pending_wake ORDER BY rowid")
      .all() as Array<{ id: string; space_id: SpaceId; reason: string; events_json: string }>;
    return rows.map((row) => ({
      receipt: row.id,
      spaceId: row.space_id,
      reason: row.reason,
      events: JSON.parse(row.events_json) as FleetEvent[],
    }));
  }

  completeDelivery(receipts: readonly string[], events: readonly FleetEvent[]): void {
    this.atomic(() => {
      const remove = this.db.prepare("DELETE FROM pending_wake WHERE id = ?");
      for (const id of receipts) remove.run(id);
      for (const event of events) this.markFleetEventProcessed(event.id);
    });
  }

  discardPendingWakes(spaceId: SpaceId): void {
    this.db.prepare("DELETE FROM pending_wake WHERE space_id = ?").run(spaceId);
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
    return rows.map((row) => this.mapWake(row));
  }

  getWake(wakeId: WakeId): WakeRecord | null {
    const row = this.db.prepare(`SELECT * FROM wake WHERE id = ?`).get(wakeId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapWake(row) : null;
  }

  countWakesSince(spaceId: SpaceId | null, sinceIso: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM wake WHERE space_id IS ? AND created_at >= ? AND status != 'skipped'`,
      )
      .get(spaceId, sinceIso) as { readonly cnt: number };
    return row.cnt;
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
          const change = this.prepareCheckUpdate("system", row.id as GoalCheckId, {
            decider: "human",
            verifierConfig: { kind: "none" },
          });
          this.saveCheckInTx(change, emit);
        }
        const links = this.db
          .prepare(`
          SELECT * FROM thread_link WHERE environment_id = ?
            AND thread_id IN (SELECT value FROM json_each(?))
        `)
          .all(environmentId, threadList);
        for (const row of links) this.removeThreadLinkInTx(this.mapLink(row), emit);
        const removedAssignments = this.db
          .prepare(`
          DELETE FROM thread_assignment WHERE environment_id = ?
            AND thread_id IN (SELECT value FROM json_each(?)) RETURNING thread_id
        `)
          .all(environmentId, threadList);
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
        for (const row of outdated) this.expireActionInTx(String(row.dedupe_key), emit);
        const detached = this.db
          .prepare(`
          UPDATE action SET side_chat_thread_id = NULL WHERE environment_id = ?
            AND side_chat_thread_id IN (SELECT value FROM json_each(?)) RETURNING *
        `)
          .all(environmentId, threadList);
        for (const row of detached) emit({ kind: "action", value: this.mapAction(row) });

        if (env.role !== "master") return;
        const now = nowIso();
        const spaces = this.db
          .prepare(`
          UPDATE space SET orchestrator_thread_id = NULL, updated_at = ?
            WHERE orchestrator_thread_id IN (SELECT value FROM json_each(?)) RETURNING *
        `)
          .all(now, threadList);
        for (const row of spaces) emit({ kind: "space", value: this.mapSpace(row) });
        const widgets = this.db
          .prepare(`
          UPDATE widget SET builder_thread_id = NULL, updated_at = ?
            WHERE builder_thread_id IN (SELECT value FROM json_each(?)) RETURNING *
        `)
          .all(now, threadList);
        for (const row of widgets) emit({ kind: "widget", value: this.mapWidget(row) });
        const root = this.getRootOrchestratorThreadId();
        if (root && threads.has(root)) {
          this.db.prepare("DELETE FROM echo_meta WHERE key = 'root_orchestrator_thread_id'").run();
          emit({ kind: "root_orchestrator_thread", threadId: null });
        }
      },
    );
  }

  getManagedThread(environmentId: EnvironmentId, threadId: ThreadId): ManagedThread | null {
    const row = this.db
      .prepare(`SELECT * FROM managed_thread WHERE environment_id = ? AND thread_id = ?`)
      .get(environmentId, threadId) as Record<string, unknown> | undefined;
    return row ? this.mapManagedThread(row) : null;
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

  lastWorkerResultDigest(environmentId: EnvironmentId, threadId: ThreadId): string | null {
    const row = this.db
      .prepare(`SELECT json_extract(payload_json, '$.resultDigest') AS digest
      FROM fleet_event WHERE type = 'run_settled' AND environment_id = ? AND thread_id = ?
      AND json_extract(payload_json, '$.status') = 'completed' AND json_extract(payload_json,'$.resultDigest') IS NOT NULL
      ORDER BY rowid DESC LIMIT 1`)
      .get(environmentId, threadId) as { digest: string } | undefined;
    return row?.digest ?? null;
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
    this.db.prepare(`UPDATE fleet_event SET processed_at = ? WHERE id = ?`).run(nowIso(), eventId);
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
    return this.commit(
      actor,
      "device.saved",
      "device",
      device.id,
      { label: device.label },
      (emit) => {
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
      },
    );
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

  listDevices(): ReadonlyArray<Device> {
    const rows = this.db.prepare(`SELECT * FROM device ORDER BY enrolled_at DESC`).all() as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => this.mapDevice(r));
  }

  listDeviceGrants(deviceId: DeviceId): ReadonlyArray<DeviceGrant> {
    const rows = this.db
      .prepare(`SELECT * FROM device_grant WHERE device_id = ?`)
      .all(deviceId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapDeviceGrant(r));
  }

  listDeviceGrantsForEnvironment(environmentId: EnvironmentId): ReadonlyArray<DeviceGrant> {
    const rows = this.db
      .prepare(`SELECT * FROM device_grant WHERE environment_id = ?`)
      .all(environmentId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapDeviceGrant(r));
  }

  cleanupWorkerEnvironment(
    actor: string,
    environmentId: EnvironmentId,
  ): {
    readonly removedGrants: number;
    readonly removedMembers: number;
  } {
    const now = nowIso();
    return this.commit(
      actor,
      "environment.cleaned_up",
      "environment",
      environmentId,
      {},
      (emit) => {
        const grants = this.listDeviceGrantsForEnvironment(environmentId);
        const members = this.db
          .prepare(`SELECT space_id, project_id FROM space_project WHERE environment_id = ?`)
          .all(environmentId) as Array<{
          readonly space_id: string;
          readonly project_id: string;
        }>;

        const grantRes = this.db
          .prepare(`DELETE FROM device_grant WHERE environment_id = ?`)
          .run(environmentId);
        for (const grant of grants) {
          emit({ kind: "device_grant", value: { ...grant, revokedAt: grant.revokedAt ?? now } });
        }

        const memberRes = this.db
          .prepare(`DELETE FROM space_project WHERE environment_id = ?`)
          .run(environmentId);
        for (const member of members) {
          emit({
            kind: "member_deleted",
            spaceId: member.space_id as SpaceId,
            environmentId,
            projectId: member.project_id as ProjectId,
          });
        }

        return {
          removedGrants: Number(grantRes.changes),
          removedMembers: Number(memberRes.changes),
        };
      },
    );
  }

  // ── Boards & Widgets ────────────────────────────────────────────────────────

  getBoard(boardId: BoardId): Board | null {
    const row = this.db.prepare(`SELECT * FROM board WHERE id = ?`).get(boardId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapBoard(row) : null;
  }

  getBoardWidget(boardWidgetId: BoardWidgetId): BoardWidget | null {
    const row = this.db.prepare(`SELECT * FROM board_widget WHERE id = ?`).get(boardWidgetId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapBoardWidget(row) : null;
  }

  initializeBoard(actor: string, spaceId: SpaceId, template: BoardTemplate): Board {
    const boardId = newId("brd") as BoardId;
    return this.commit(actor, "board.created", "board", boardId, { spaceId, template }, (emit) => {
      // Check inside the write transaction so two clients cannot seed the same Space.
      if (this.db.prepare("SELECT 1 FROM board WHERE space_id = ? LIMIT 1").get(spaceId)) {
        throw new EchoRpcError({
          code: "conflict",
          reason: "This Space already has a board. Refresh to see it.",
        });
      }
      return this.insertInitialBoard(boardId, spaceId, template, emit);
    });
  }

  private insertInitialBoard(
    boardId: BoardId,
    spaceId: SpaceId | null,
    template: BoardTemplate,
    emit?: (delta: EchoDeltaEntity) => void,
  ): Board {
    const board: Board = {
      id: boardId,
      spaceId,
      slug: "board" as BoardSlug,
      title: "Board",
      position: 0,
    };
    this.insertBoard(board);
    emit?.({ kind: "board", value: board });
    if (template === "blank") return board;

    const root = spaceId === null;
    let position = 0;
    for (const def of BUILTIN_WIDGET_DEFS) {
      if (!(root ? def.rootDefault : def.spaceDefault)) continue;
      const placement = this.insertBoardWidget({
        id: (root ? `bw_root_${def.slug}` : newId("bw")) as BoardWidgetId,
        boardId,
        widgetId: this.getWidgetBySlug(def.slug)!.id,
        size: def.defaultSize,
        position: position++,
      });
      emit?.({ kind: "board_widget", value: placement });
    }
    return board;
  }

  private insertBoard(board: Board): void {
    this.db
      .prepare(`INSERT INTO board (id, space_id, slug, title, position) VALUES (?, ?, ?, ?, ?)`)
      .run(board.id, board.spaceId, board.slug, board.title, board.position);
  }

  createBoard(actor: string, spaceId: SpaceId | null, slug: BoardSlug, title: string): Board {
    const existingRows = this.db
      .prepare(
        spaceId === null
          ? `SELECT slug FROM board WHERE space_id IS NULL`
          : `SELECT slug FROM board WHERE space_id = ?`,
      )
      .all(...(spaceId === null ? [] : [spaceId])) as Array<{ readonly slug: string }>;
    if (spaceId !== null && existingRows.length === 0) {
      throw new EchoRpcError({
        code: "conflict",
        reason: "Choose the first board for this Space before adding another board.",
      });
    }
    const existingSlugs = new Set<string>(existingRows.map((r) => r.slug));
    // Reserve "board" exclusively for the default Root / space board.
    existingSlugs.add("board");

    let uniqueSlug: string = slug;
    if (existingSlugs.has(uniqueSlug)) {
      let suffix = 2;
      while (true) {
        const suffixText = `-${suffix}`;
        const candidate = `${slug.slice(0, Math.max(1, 63 - suffixText.length))}${suffixText}`;
        if (!existingSlugs.has(candidate)) {
          uniqueSlug = candidate;
          break;
        }
        suffix += 1;
      }
    }

    const maxRow = this.db
      .prepare(
        spaceId === null
          ? `SELECT COALESCE(MAX(position), -1) AS maxPos FROM board WHERE space_id IS NULL`
          : `SELECT COALESCE(MAX(position), -1) AS maxPos FROM board WHERE space_id = ?`,
      )
      .get(...(spaceId === null ? [] : [spaceId])) as { readonly maxPos: number };
    const board: Board = {
      id: newId("brd") as BoardId,
      spaceId,
      slug: uniqueSlug as BoardSlug,
      title,
      position: maxRow.maxPos + 1,
    };
    return this.commit(
      actor,
      "board.created",
      "board",
      board.id,
      { slug: board.slug, title },
      (emit) => {
        this.insertBoard(board);
        emit({ kind: "board", value: board });
        return board;
      },
    );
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

  reorderBoards(actor: string, spaceId: SpaceId | null, ids: readonly BoardId[]): readonly Board[] {
    return this.commit(actor, "boards.reordered", "boards", spaceId ?? "root", { ids }, (emit) => {
      const current = this.db.prepare("SELECT * FROM board WHERE space_id IS ?").all(spaceId);
      const byId = new Map(current.map((row) => [row.id, this.mapBoard(row)]));
      if (
        !ids.length ||
        ids.length !== current.length ||
        ids.some((id) => !byId.has(id)) ||
        new Set(ids).size !== ids.length
      ) {
        throw new EchoRpcError({
          code: "conflict",
          reason: "Supply each board in the selected scope exactly once. Refresh and retry.",
        });
      }
      const move = this.db.prepare("UPDATE board SET position = ? WHERE id = ?");
      return ids.map((id, position) => {
        const board = byId.get(id)!;
        if (board.position === position) return board;
        move.run(position, id);
        const updated = { ...board, position };
        emit({ kind: "board", value: updated });
        return updated;
      });
    });
  }

  deleteBoard(actor: string, boardId: BoardId): boolean {
    const existing = this.getBoard(boardId);
    if (!existing) return false;
    if (existing.slug === "board" || existing.id === ("board_root_default" as BoardId)) {
      throw new Error("Cannot delete the default board.");
    }
    return this.commit(actor, "board.deleted", "board", boardId, {}, (emit) => {
      const placements = this.db
        .prepare(`SELECT id FROM board_widget WHERE board_id = ?`)
        .all(boardId) as Array<{ readonly id: string }>;
      const res = this.db.prepare(`DELETE FROM board WHERE id = ?`).run(boardId);
      if (Number(res.changes) > 0) {
        for (const p of placements) {
          emit({ kind: "board_widget_deleted", id: p.id as BoardWidgetId });
        }
        emit({ kind: "board_deleted", id: boardId });
        return true;
      }
      return false;
    });
  }

  private insertBoardWidget(
    placement: Pick<BoardWidget, "id" | "boardId" | "widgetId" | "size" | "position">,
  ): BoardWidget {
    this.db
      .prepare(
        `INSERT INTO board_widget (id, board_id, widget_id, size, position, hidden, config_json)
         VALUES (?, ?, ?, ?, ?, 0, '{}')`,
      )
      .run(placement.id, placement.boardId, placement.widgetId, placement.size, placement.position);
    return { ...placement, hidden: false, config: {}, configDigest: EMPTY_WIDGET_CONFIG_DIGEST };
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
    const id = newId("bw") as BoardWidgetId;
    return this.commit(
      actor,
      "board.widget_placed",
      "board_widget",
      id,
      { boardId, widgetId },
      (emit) => {
        const bw = this.insertBoardWidget({
          id,
          boardId,
          widgetId,
          size,
          position: position ?? maxRow.maxPos + 1,
        });
        emit({ kind: "board_widget", value: bw });
        return bw;
      },
    );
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
    const current = this.mapBoardWidget(row);
    const size = patch.size ?? current.size;
    const savedAnchor = current.hidden ? storedLayout(row.layout_json).anchor : undefined;
    return this.commit(
      actor,
      "board.widget_updated",
      "board_widget",
      boardWidgetId,
      { ...patch },
      (emit) => {
        let position = patch.position ?? current.position;
        let layout =
          size === current.size && position === current.position ? current.layout : undefined;
        let anchor = savedAnchor;
        if (!current.hidden && current.layout && (patch.hidden === true || !layout)) {
          // A direct size or position change returns this widget to automatic
          // placement. Its former stack still needs contiguous positions.
          const previous = this.closePlacementGaps([current], emit);
          // Older sparse layouts can differ from the normalized slots the user saw.
          if (layout) {
            const index = previous.findIndex((item) => item.id === boardWidgetId);
            layout = previous[index]!.layout;
            anchor = restoreAnchor(previous, index);
            if (anchor) position = index;
          } else if (patch.position === undefined) {
            position = previous.length - 1;
          }
        } else if (current.hidden && patch.hidden === false) {
          ({ position, layout } = this.restorePlacement(
            current,
            position,
            layout,
            savedAnchor,
            emit,
          ));
          anchor = undefined;
        }
        const row = this.db
          .prepare(
            `UPDATE board_widget SET size = ?, position = ?, hidden = ?, config_json = ?,
              layout_json = ?
             WHERE id = ? RETURNING *`,
          )
          .get(
            size,
            position,
            (patch.hidden ?? current.hidden) ? 1 : 0,
            JSON.stringify(patch.config ?? current.config),
            layout ? JSON.stringify({ ...layout, anchor }) : null,
            boardWidgetId,
          )!;
        const updated = this.mapBoardWidget(row);
        emit({ kind: "board_widget", value: updated });
        return updated;
      },
    );
  }

  private visibleBoardWidgets(boardId: BoardId): BoardWidget[] {
    return this.db
      .prepare("SELECT * FROM board_widget WHERE board_id = ? AND hidden = 0 ORDER BY position, id")
      .all(boardId)
      .map((row) => this.mapBoardWidget(row));
  }

  private layoutWriter(emit: (delta: EchoDeltaEntity) => void) {
    const move = this.db.prepare(
      `UPDATE board_widget SET position = ?, size = ?, layout_json = ? WHERE id = ? RETURNING *`,
    );
    return (
      widget: BoardWidget,
      position: number,
      size: WidgetSize,
      layout: BoardWidgetLayout | null,
    ) => {
      if (matchesPlacement(widget, position, size, layout)) return;
      const updated = this.mapBoardWidget(
        move.get(position, size, layout && JSON.stringify(layout), widget.id)!,
      );
      emit({ kind: "board_widget", value: updated });
    };
  }

  // Resolve all removals on a single board before publishing its final sibling
  // positions, and return the original visual slots so hide can be reversed.
  private closePlacementGaps(
    removed: readonly BoardWidget[],
    emit: (delta: EchoDeltaEntity) => void,
  ): readonly BoardLayoutItem[] {
    const manual = removed.find((entry) => entry.layout && !entry.hidden);
    if (!manual) return [];
    const visible = this.visibleBoardWidgets(manual.boardId);
    const current = new Map(visible.map((entry) => [entry.id, entry]));
    const previous = resolveBoardLayout(visible);
    let next = previous;
    for (const entry of removed) {
      if (!entry.hidden) next = removeBoardLayoutItem(next, entry.id);
    }
    const move = this.layoutWriter(emit);
    next.forEach((item, index) => {
      const source = current.get(item.id)!;
      move(source, index, source.size, item.layout);
    });
    return previous;
  }

  private restorePlacement(
    widget: BoardWidget,
    position: number,
    layout: BoardWidgetLayout | undefined,
    anchor: RestoreAnchor | undefined,
    emit: (delta: EchoDeltaEntity) => void,
  ) {
    const visible = this.visibleBoardWidgets(widget.boardId);
    const append = (visible.at(-1)?.position ?? -1) + 1;
    if (!layout) {
      const taken = visible.some((entry) => entry.position === position);
      return { position: taken ? append : position, layout };
    }
    // A board reset while this widget was hidden removed all saved slots.
    // Reintroducing just this one would move every automatic widget below it.
    if (visible.length && visible.every((entry) => !entry.layout)) {
      return { position: append, layout: undefined };
    }

    const current = new Map(visible.map((entry) => [entry.id, entry]));
    const next = this.reinsertPlacement(current, widget, position, layout, anchor);
    if (next.at(-1)!.layout.row > BOARD_LAYOUT_MAX_ROW) {
      throw new EchoRpcError({
        code: "conflict",
        reason: "Make room on this board before restoring the widget.",
      });
    }
    const move = this.layoutWriter(emit);
    next.forEach((item, index) => {
      if (item.id === widget.id) return;
      const source = current.get(item.id)!;
      move(source, index, source.size, item.layout);
    });
    const index = next.findIndex((entry) => entry.id === widget.id);
    return { position: index, layout: next[index]!.layout };
  }

  private reinsertPlacement(
    current: ReadonlyMap<BoardWidgetId, BoardWidget>,
    widget: BoardWidget,
    position: number,
    saved: BoardWidgetLayout,
    anchor: RestoreAnchor | undefined,
  ): readonly BoardLayoutItem[] {
    // Reserve automatic additions too. If both neighbours disappeared, restore
    // as a standalone card rather than joining a different stack by accident.
    const items = resolveBoardLayout([...current.values()]);
    const { stack: _stack, beside: _beside, ...layout } = saved;
    if (anchor && "above" in anchor && items.length) {
      const row = items.at(-1)!.layout.row + 1;
      const card = { id: widget.id, layout: { ...layout, row, column: 0 } };
      const next = restoreInStack(items, card, anchor);
      if (next) return next;
    }
    // Only reopen a row when the same successor still starts at this position.
    // A shared row or an intervening rearrangement uses the available space below.
    const following = items[position];
    const reopen =
      anchor &&
      "row" in anchor &&
      following?.id === anchor.id &&
      following.layout.column === 0 &&
      following.layout.row <= anchor.row &&
      (items[position - 1]?.layout.row ?? -1) < layout.row
        ? anchor.row - following.layout.row
        : 0;
    // Reverse the slide only when the whole suffix still fits. A resized card
    // crossing the insertion point from the left must stay where it was put.
    const row = groupBoardColumns(items.filter((entry) => entry.layout.row === layout.row));
    const used = row.reduce((sum, column) => sum + boardColumnWidth(column), 0);
    const slide =
      row.some(([head]) => head!.layout.column === layout.column) &&
      used + layout.width <= BOARD_LAYOUT_COLUMNS;
    const reserved = items.map(({ id, layout: slot }, index) => ({
      ...current.get(id)!,
      layout:
        reopen && index >= position
          ? { ...slot, row: slot.row + reopen }
          : slide && slot.row === layout.row && slot.column >= layout.column
            ? { ...slot, column: slot.column + layout.width }
            : slot,
      position: index,
    }));
    return resolveBoardLayout([
      ...reserved,
      { ...widget, layout, position: reserved.length, hidden: false },
    ]);
  }

  setBoardLayout(actor: string, update: BoardLayoutUpdate): BoardLayoutCommit {
    const { boardId, placements } = update;
    this.commit(actor, "board.layout_updated", "board", boardId, {}, (emit) => {
      if (!this.getBoard(boardId)) {
        throw new EchoRpcError({ code: "not_found", reason: `Board not found: ${boardId}` });
      }
      const visible = this.visibleBoardWidgets(boardId);
      const current = new Map(visible.map((widget) => [widget.id, widget]));
      validateLayoutUpdate(current, update);
      const move = this.layoutWriter(emit);
      placements.forEach(({ boardWidgetId, size, layout }, position) => {
        move(current.get(boardWidgetId)!, position, size, layout);
      });
    });
    return { revision: this.database.getRevision() };
  }

  removeBoardWidget(actor: string, boardWidgetId: BoardWidgetId): boolean {
    return this.commit(actor, "board.widget_removed", "board_widget", boardWidgetId, {}, (emit) => {
      const widget = this.getBoardWidget(boardWidgetId);
      if (!widget) return false;
      this.closePlacementGaps([widget], emit);
      this.db.prepare(`DELETE FROM board_widget WHERE id = ?`).run(boardWidgetId);
      emit({ kind: "board_widget_deleted", id: boardWidgetId });
      return true;
    });
  }

  saveWidget(actor: string, widget: WidgetRecord): WidgetRecord {
    const existingById = this.getWidget(widget.id);
    const existingBySlug = this.getWidgetBySlug(widget.slug);
    const existing = existingById ?? existingBySlug;
    if (widget.kind === "custom") {
      if (isBuiltinWidgetSlug(widget.slug)) {
        throw new Error(`Cannot overwrite reserved built-in widget slug "${widget.slug}".`);
      }
      if (existingById?.kind === "builtin") {
        throw new Error(`Cannot overwrite built-in widget "${existingById.slug}".`);
      }
      if (existingBySlug?.kind === "builtin") {
        throw new Error(`Cannot overwrite built-in widget "${existingBySlug.slug}".`);
      }
    }
    const builderThreadId = Object.prototype.hasOwnProperty.call(widget, "builderThreadId")
      ? (widget.builderThreadId ?? null)
      : (existing?.builderThreadId ?? null);
    const pendingBoardId = Object.prototype.hasOwnProperty.call(widget, "pendingBoardId")
      ? (widget.pendingBoardId ?? null)
      : (existing?.pendingBoardId ?? null);
    const buildPrompt = Object.prototype.hasOwnProperty.call(widget, "buildPrompt")
      ? (widget.buildPrompt ?? null)
      : (existing?.buildPrompt ?? null);
    // Builder writes omit appearance. Only an explicit null clears the user's choices.
    const appearance =
      widget.appearance === undefined ? (existing?.appearance ?? null) : widget.appearance;
    const persisted: WidgetRecord = {
      ...widget,
      appearance,
      builderThreadId,
      pendingBoardId,
      buildPrompt,
    };
    return this.commit(
      actor,
      "widget.saved",
      "widget",
      persisted.id,
      { slug: persisted.slug, status: persisted.status },
      (emit) => {
        this.db
          .prepare(
            `INSERT INTO widget (
               id, kind, slug, origin, status, manifest_json, manifest_digest, code_digest, git_commit_sha,
               builder_thread_id, pending_board_id, build_prompt, appearance_json, updated_at
             )
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               origin = excluded.origin,
               status = excluded.status,
               manifest_json = excluded.manifest_json,
               manifest_digest = excluded.manifest_digest,
               code_digest = excluded.code_digest,
               git_commit_sha = excluded.git_commit_sha,
               builder_thread_id = excluded.builder_thread_id,
               pending_board_id = excluded.pending_board_id,
               build_prompt = excluded.build_prompt,
               appearance_json = excluded.appearance_json,
               updated_at = excluded.updated_at`,
          )
          .run(
            persisted.id,
            persisted.kind,
            persisted.slug,
            persisted.origin,
            persisted.status,
            persisted.manifest ? JSON.stringify(persisted.manifest) : null,
            persisted.manifestDigest,
            persisted.codeDigest,
            persisted.gitCommitSha,
            builderThreadId,
            pendingBoardId,
            buildPrompt,
            appearance ? JSON.stringify(appearance) : null,
            persisted.updatedAt,
          );
        emit({ kind: "widget", value: persisted });
        return persisted;
      },
    );
  }

  deleteWidget(actor: string, widgetId: WidgetId): boolean {
    const existing = this.getWidget(widgetId);
    if (!existing) return false;
    if (existing.kind === "builtin" || isBuiltinWidgetSlug(existing.slug)) {
      throw new Error(`Cannot delete built-in widget "${existing.slug}".`);
    }
    return this.commit(
      actor,
      "widget.deleted",
      "widget",
      widgetId,
      { slug: existing.slug },
      (emit) => {
        const placements = this.db
          .prepare(
            `SELECT * FROM board_widget WHERE widget_id = ? ORDER BY board_id, position DESC, id DESC`,
          )
          .all(widgetId)
          .map((row) => this.mapBoardWidget(row));
        for (const removed of Map.groupBy(placements, (entry) => entry.boardId).values()) {
          this.closePlacementGaps(removed, emit);
        }
        const res = this.db.prepare(`DELETE FROM widget WHERE id = ?`).run(widgetId);
        if (Number(res.changes) === 0) return false;
        for (const p of placements) {
          emit({ kind: "board_widget_deleted", id: p.id });
        }
        emit({ kind: "widget_deleted", id: widgetId });
        return true;
      },
    );
  }

  getWidget(widgetId: WidgetId): WidgetRecord | null {
    const row = this.db.prepare(`SELECT * FROM widget WHERE id = ?`).get(widgetId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapWidget(row) : null;
  }

  getWidgetBySlug(slug: AnyWidgetSlug | string): WidgetRecord | null {
    const row = this.db.prepare(`SELECT * FROM widget WHERE slug = ?`).get(slug) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapWidget(row) : null;
  }

  revokeWidgetApproval(actor: string, widgetId: WidgetId): void {
    const approval = this.getActiveWidgetApproval(widgetId);
    if (!approval) return;
    this.commit(actor, "widget.approval_revoked", "widget", widgetId, {}, (emit) => {
      const revokedAt = nowIso();
      this.db
        .prepare(
          `UPDATE widget_approval SET revoked_at = ? WHERE widget_id = ? AND revoked_at IS NULL`,
        )
        .run(revokedAt, widgetId);
      emit({ kind: "widget_approval", value: { ...approval, revokedAt } });
    });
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
          .prepare(
            `UPDATE widget_approval SET revoked_at = ? WHERE widget_id = ? AND revoked_at IS NULL`,
          )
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
      .prepare(
        `SELECT * FROM widget_approval WHERE widget_id = ? AND revoked_at IS NULL ORDER BY approved_at DESC LIMIT 1`,
      )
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

  // ── Persistent Metadata (echo_meta) ─────────────────────────────────────────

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
      ...(typeof profile.effort === "string" && profile.effort.trim().length > 0
        ? { effort: profile.effort.trim() }
        : {}),
    };
    return this.setMeta(actor, "root_orchestrator_profile", normalized);
  }

  // ── Full Snapshot ───────────────────────────────────────────────────────────

  getSnapshot(): EchoSnapshot {
    const workspace = this.getMeta<NonNullable<EchoSnapshot["workspace"]>>("workspace.display");
    const all = (table: string, order = "") =>
      this.db.prepare(`SELECT * FROM ${table} ${order}`).all() as Array<Record<string, unknown>>;
    return {
      ...(workspace ? { workspace } : {}),
      revision: this.database.getRevision(),
      rootOrchestratorThreadId: this.getRootOrchestratorThreadId(),
      spaces: all("space", "ORDER BY position, created_at").map((r) => this.mapSpace(r)),
      members: all("space_project").map((r) => this.mapMember(r)),
      policies: all("space_policy").map((r) => this.mapPolicy(r)),
      rules: all("learned_rule", "ORDER BY created_at DESC").map((r) => this.mapRule(r)),
      goals: all("goal", "ORDER BY created_at ASC").map((r) => this.mapGoal(r)),
      checks: all("goal_check", "ORDER BY position ASC").map((r) => this.mapCheck(r)),
      links: all("thread_link").map((r) => this.mapLink(r)),
      actions: all("action", "ORDER BY rank ASC, created_at ASC").map((r) => this.mapAction(r)),
      effects: all("effect_row", "ORDER BY created_at DESC LIMIT 200").map((r) =>
        this.mapEffect(r),
      ),
      wakes: all("wake", "ORDER BY created_at DESC LIMIT 100").map((r) => this.mapWake(r)),
      environments: all("environment").map((r) => this.mapEnvironment(r)),
      devices: all("device").map((r) => this.mapDevice(r)),
      deviceGrants: all("device_grant").map((r) => this.mapDeviceGrant(r)),
      threadAssignments: all("thread_assignment").map((r) => this.mapThreadAssignment(r)),
      managedThreads: all("managed_thread").map((r) => this.mapManagedThread(r)),
      boards: all("board", "ORDER BY position ASC").map((r) => this.mapBoard(r)),
      boardWidgets: all("board_widget", "ORDER BY position, id").map((r) => this.mapBoardWidget(r)),
      widgets: all("widget", "ORDER BY slug ASC").map((r) => this.mapWidget(r)),
      widgetApprovals: all("widget_approval").map((r) => this.mapWidgetApproval(r)),
      widgetSnapshots: all("widget_snapshot").map((r) => this.mapWidgetSnapshot(r)),
      // The live feed prepends every write, including events in the same millisecond.
      recentActivity: all("activity", "ORDER BY at DESC, rowid DESC LIMIT 100").map((r) =>
        this.mapActivity(r),
      ),
    };
  }

  // ── Row Mappers ─────────────────────────────────────────────────────────────

  private mapSpace(r: Record<string, unknown>): Space {
    return {
      id: r.id as SpaceId,
      name: String(r.name),
      color: String(r.color),
      description: String(r.description),
      pinned: r.pinned === 1,
      icon: r.icon_json === null ? null : (JSON.parse(String(r.icon_json)) as Space["icon"]),
      position: Number(r.position),
      updatedAt: r.updated_at as IsoDateTime,
      status: r.status as Space["status"],
      orchestratorThreadId: (r.orchestrator_thread_id as ThreadId | null) ?? null,
      createdAt: r.created_at as IsoDateTime,
    };
  }

  private mapMember(r: Record<string, unknown>): SpaceProject {
    return {
      spaceId: r.space_id as SpaceId,
      project: {
        environmentId: r.environment_id as EnvironmentId,
        projectId: r.project_id as ProjectId,
      },
      addedAt: r.added_at as IsoDateTime,
    };
  }

  private mapPolicy(r: Record<string, unknown>): SpacePolicy {
    return {
      spaceId: r.space_id as SpaceId,
      handleSmallThings: Boolean(r.handle_small_things),
      reviewEnabled: Boolean(r.review_enabled),
      reviewMaxRounds: Number(r.review_max_rounds),
      landingMode: r.landing_mode as SpacePolicy["landingMode"],
      landingBranches: JSON.parse(String(r.landing_branches_json)),
      protectedBranches: JSON.parse(String(r.protected_branches_json)),
      threadRuntimeMode: r.thread_runtime_mode as SpacePolicy["threadRuntimeMode"],
      workerModelSelection:
        r.worker_model_selection_json === null
          ? null
          : JSON.parse(String(r.worker_model_selection_json)),
      machines: JSON.parse(String(r.machines_json)),
      orchestratorProfile: JSON.parse(String(r.orchestrator_profile_json)),
      budgets: JSON.parse(String(r.budgets_json)),
      updatedAt: r.updated_at as IsoDateTime,
    };
  }

  private mapRule(r: Record<string, unknown>): LearnedRule {
    return {
      id: r.id as LearnedRuleId,
      spaceId: r.space_id as SpaceId,
      text: String(r.text),
      enabled: Boolean(r.enabled),
      sourceActionId: (r.source_action_id as ActionId | null) ?? null,
      createdAt: r.created_at as IsoDateTime,
    };
  }

  private mapGoal(r: Record<string, unknown>): Goal {
    return {
      id: r.id as GoalId,
      spaceId: r.space_id as SpaceId,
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
      lastCommandResult: r.last_command_result_json
        ? JSON.parse(String(r.last_command_result_json))
        : null,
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
      spaceId: (r.space_id as SpaceId | null) ?? null,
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
      ...(r.proposal_json ? { proposal: JSON.parse(String(r.proposal_json)) } : {}),
      effect: r.effect_json ? JSON.parse(String(r.effect_json)) : null,
      payloadDigest: (r.payload_digest as string | null) ?? null,
      status: r.status as Action["status"],
      snoozedUntil: (r.snoozed_until as IsoDateTime | null) ?? null,
      resolvedBy: (r.resolved_by as Action["resolvedBy"]) ?? null,
      resolution: r.resolution_json ? JSON.parse(String(r.resolution_json)) : null,
      undo: r.undo_json ? JSON.parse(String(r.undo_json)) : null,
      sideChatThreadId: (r.side_chat_thread_id as ThreadId | null) ?? null,
      askHistory: r.ask_history_json ? JSON.parse(String(r.ask_history_json)) : [],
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
      spaceId: (r.space_id as SpaceId | null) ?? null,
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

  private mapThreadAssignment(row: Record<string, unknown>): ThreadAssignment {
    return {
      environmentId: row.environment_id as EnvironmentId,
      threadId: row.thread_id as ThreadId,
      spaceId: row.space_id as SpaceId | null,
      revision: Number(row.revision),
      source: row.source as ThreadAssignment["source"],
    };
  }

  private mapManagedThread(r: Record<string, unknown>): ManagedThread {
    return {
      environmentId: r.environment_id as EnvironmentId,
      threadId: r.thread_id as ThreadId,
      spaceId: (r.space_id as SpaceId | null) ?? null,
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
      spaceId: (r.space_id as SpaceId | null) ?? null,
      slug: r.slug as BoardSlug,
      title: String(r.title),
      position: Number(r.position),
    };
  }

  private mapBoardWidget(r: Record<string, unknown>): BoardWidget {
    const config: BoardWidget["config"] = JSON.parse(String(r.config_json));
    const { layout } = storedLayout(r.layout_json);
    return {
      id: r.id as BoardWidgetId,
      boardId: r.board_id as BoardId,
      widgetId: r.widget_id as WidgetId,
      size: r.size as WidgetSize,
      position: Number(r.position),
      ...(layout && { layout }),
      hidden: Boolean(r.hidden),
      config,
      configDigest: widgetConfigDigest(config),
    };
  }

  private mapWidget(r: Record<string, unknown>): WidgetRecord {
    return {
      id: r.id as WidgetId,
      kind: r.kind as WidgetRecord["kind"],
      slug: r.slug as AnyWidgetSlug,
      origin: r.origin as WidgetRecord["origin"],
      status: r.status as WidgetRecord["status"],
      appearance: r.appearance_json
        ? (JSON.parse(String(r.appearance_json)) as WidgetAppearance)
        : null,
      manifest: r.manifest_json ? (JSON.parse(String(r.manifest_json)) as WidgetManifest) : null,
      manifestDigest: String(r.manifest_digest),
      codeDigest: String(r.code_digest),
      gitCommitSha: (r.git_commit_sha as string | null) ?? null,
      builderThreadId: (r.builder_thread_id as ThreadId | null) ?? null,
      pendingBoardId: (r.pending_board_id as BoardId | null) ?? null,
      buildPrompt: (r.build_prompt as string | null) ?? null,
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
