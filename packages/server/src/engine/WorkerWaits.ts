import { AuthOrchestrationReadScope } from "@t3tools/contracts";
import type {
  EffectId,
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ReportItemRunWait,
  RunId,
  SpaceId,
  ThreadId,
} from "@echo/contracts";
import type { GatewayThreadShell } from "../fleet/T3Gateway.ts";
import { cutUtf16Safe } from "../mcp/mcpResponseBudget.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { canonicalJson, sha256Hex } from "../recordIdentity.ts";
import { redactCredentials } from "../redaction.ts";
import { epochMillis, isoAt, nowIso } from "../time.ts";
import type { WakeDispatcher } from "./WakeDispatcher.ts";
import { eventById } from "./WorkerJobs.ts";
import type { ReportItem, ReportItemWaitTarget } from "./WorkerReport.ts";

const WAIT_MISSING_RUN_MS = 15 * 60_000;
const WAIT_UNCORRELATED_MAX_MS = 2 * WAIT_MISSING_RUN_MS;
const MAX_ITEM_WAITS = 3;
const MAX_SAME_TARGET_WAITS = 2;
const TERMINAL_WAIT_REVIEW_KINDS = ["failed", "cancelled", "unavailable", "missing"] as const;

export interface RunWaitInput {
  readonly environmentId: string;
  readonly threadId: string;
  readonly runId: string;
}

interface WaitChildSnapshot {
  readonly id: string;
  readonly space_id: SpaceId;
  readonly environment_id: EnvironmentId;
  readonly thread_id: ThreadId;
  readonly run_id: RunId;
  readonly assignment_revision: number;
  readonly source_event_id: string;
  readonly report_json: string;
}

type WaitEvaluation =
  | { readonly kind: "waiting"; readonly runId: RunId | null }
  | { readonly kind: "arrived"; readonly runId: RunId | null; readonly title?: string }
  | {
      readonly kind: "failed" | "cancelled" | "unavailable" | "missing" | "lost";
      readonly runId: RunId | null;
      readonly title?: string;
    };

type VisibleDisposition = Omit<NonNullable<ReportItem["disposition"]>, "wait"> & {
  readonly wait?: ReportItemRunWait;
};

interface CaptureRow {
  assignment_revision: number;
  space_id: SpaceId | null;
  project_id: ProjectId | null;
  role: string;
  capture_state: string;
  native_status: string | null;
  stop_actor: string | null;
  event_id: string | null;
  dispatch_json: string | null;
  user_message_id: string | null;
  observed_at: string;
  completed_at: string | null;
}

interface ReceiptRow {
  effect_id: string;
  environment_id: string;
  thread_id: string;
  run_id: string | null;
  accepted_at: string;
  assignment_revision: number | null;
}

function nonEmptyProjectId(value: unknown): ProjectId | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? (value.trim() as ProjectId)
    : undefined;
}

function isCancelledNativeStatus(status: string | null | undefined): boolean {
  return status === "cancelled" || status === "interrupted" || status === "rolled_back";
}

function isFailedNativeStatus(status: string | null | undefined): boolean {
  return status === "failed" || status === "timed_out" || status === "timeout";
}

function isShellRunCancelled(shell: GatewayThreadShell | null, runId: RunId | null): boolean {
  return Boolean(
    runId &&
    shell &&
    shell.latestRunId === runId &&
    (shell.latestRunStopRequested ||
      shell.status === "cancelled" ||
      isCancelledNativeStatus(shell.nativeStatus)),
  );
}

function isShellRunFailed(shell: GatewayThreadShell | null, runId: RunId | null): boolean {
  return Boolean(
    runId &&
    shell &&
    shell.latestRunId === runId &&
    (shell.status === "failed" || isFailedNativeStatus(shell.nativeStatus)),
  );
}

function isShellRunTerminalFailureOrCancel(
  shell: GatewayThreadShell | null,
  runId: RunId | null,
): boolean {
  return isShellRunCancelled(shell, runId) || isShellRunFailed(shell, runId);
}

function captureRowFor(
  store: OrchestrationStore,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  runId: RunId,
): CaptureRow | null {
  const row = store.database.db
    .prepare(
      `SELECT assignment_revision, space_id, project_id, role, capture_state, native_status,
              stop_actor, event_id, dispatch_json, user_message_id, observed_at, completed_at
       FROM worker_capture
       WHERE environment_id=? AND thread_id=? AND run_id=?`,
    )
    .get(environmentId, threadId, runId) as unknown as CaptureRow | undefined;
  return row ?? null;
}

function resolveThreadProjectId(
  store: OrchestrationStore,
  spaceId: SpaceId,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  assignmentRevision: number,
): ProjectId | undefined {
  const db = store.database.db;
  const fromCapture = db
    .prepare(
      `SELECT project_id FROM worker_capture
       WHERE environment_id=? AND thread_id=? AND assignment_revision=? AND space_id=?
         AND project_id IS NOT NULL AND trim(project_id) <> ''
       ORDER BY observed_at DESC LIMIT 1`,
    )
    .get(environmentId, threadId, assignmentRevision, spaceId) as
    | { project_id?: unknown }
    | undefined;
  const captureProject = nonEmptyProjectId(fromCapture?.project_id);
  if (captureProject) return captureProject;

  const fromResult = db
    .prepare(
      `SELECT json_extract(report_json, '$.projectId') AS project_id FROM worker_result
       WHERE space_id=? AND environment_id=? AND thread_id=? AND assignment_revision=?
         AND json_extract(report_json, '$.projectId') IS NOT NULL
         AND trim(json_extract(report_json, '$.projectId')) <> ''
       ORDER BY received_at DESC, rowid DESC LIMIT 1`,
    )
    .get(spaceId, environmentId, threadId, assignmentRevision) as
    | { project_id?: unknown }
    | undefined;
  const resultProject = nonEmptyProjectId(fromResult?.project_id);
  if (resultProject) return resultProject;

  const fromBoundary = db
    .prepare(
      `SELECT json_extract(e.payload_json, '$.projectId') AS project_id
       FROM worker_capture_boundary b
       JOIN effect_row e ON e.id = json_extract(b.launch_json, '$.operationId')
       WHERE b.environment_id=? AND b.thread_id=? AND b.assignment_revision=?
         AND e.space_id=? AND e.kind='launch_thread'
         AND json_extract(e.payload_json, '$.projectId') IS NOT NULL
         AND trim(json_extract(e.payload_json, '$.projectId')) <> ''
       LIMIT 1`,
    )
    .get(environmentId, threadId, assignmentRevision, spaceId) as
    | { project_id?: unknown }
    | undefined;
  const boundaryProject = nonEmptyProjectId(fromBoundary?.project_id);
  if (boundaryProject) return boundaryProject;

  const fromLaunchReceipt = db
    .prepare(
      `SELECT json_extract(e.payload_json, '$.projectId') AS project_id
       FROM worker_command_receipt r
       JOIN effect_row e ON e.id = r.effect_id
       WHERE r.environment_id=? AND r.thread_id=? AND r.assignment_revision=?
         AND e.space_id=? AND e.kind='launch_thread' AND e.status='done'
         AND json_extract(e.payload_json, '$.projectId') IS NOT NULL
         AND trim(json_extract(e.payload_json, '$.projectId')) <> ''
       ORDER BY r.accepted_at DESC LIMIT 1`,
    )
    .get(environmentId, threadId, assignmentRevision, spaceId) as
    | { project_id?: unknown }
    | undefined;
  return nonEmptyProjectId(fromLaunchReceipt?.project_id);
}

function resolveValidatedProjectId(
  store: OrchestrationStore,
  spaceId: SpaceId,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  assignmentRevision: number,
  role: string,
  explicitProjectId: ProjectId | undefined,
  captureProjectId: ProjectId | undefined,
  shellProjectId: ProjectId | undefined,
): ProjectId | undefined {
  const persistedProjectId = resolveThreadProjectId(
    store,
    spaceId,
    environmentId,
    threadId,
    assignmentRevision,
  );
  const candidates = [
    explicitProjectId,
    captureProjectId,
    shellProjectId,
    persistedProjectId,
  ].filter((projectId): projectId is ProjectId => projectId !== undefined);
  if (new Set(candidates).size > 1) {
    throw new Error("The run's Project does not match this thread.");
  }
  const projectId = candidates[0];
  if (role !== "helper") {
    if (!projectId) {
      throw new Error("Confirm the worker thread's Project before waiting on this run.");
    }
    if (!store.hasSpaceProject(spaceId, environmentId, projectId)) {
      throw new Error("The run's Project is no longer linked to this Space.");
    }
  }
  return projectId;
}

function waitReviewIdFor(
  kind: "failed" | "cancelled" | "unavailable" | "missing" | "lost",
  environmentId: EnvironmentId,
  threadId: ThreadId,
  assignmentRevision: number,
  runId: RunId | null,
  effectId?: EffectId,
): string {
  const key = runId
    ? ["run", kind, environmentId, threadId, assignmentRevision, runId]
    : ["effect", kind, effectId ?? "", environmentId, threadId, assignmentRevision];
  return "wait_review_" + sha256Hex(canonicalJson(key)).slice(0, 16);
}

function hasTerminalWaitReview(
  store: OrchestrationStore,
  spaceId: SpaceId,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  assignmentRevision: number,
  runId: RunId | null,
  effectId?: EffectId,
): boolean {
  const targets = new Set<string>();
  for (const kind of TERMINAL_WAIT_REVIEW_KINDS) {
    if (runId) {
      targets.add(waitReviewIdFor(kind, environmentId, threadId, assignmentRevision, runId));
    }
    if (effectId) {
      targets.add(
        waitReviewIdFor(kind, environmentId, threadId, assignmentRevision, null, effectId),
      );
    }
  }
  if (!targets.size) return false;
  const rows = store.database.db
    .prepare(
      `SELECT items_json FROM worker_result
       WHERE space_id=? AND instr(items_json, 'wait_review_') > 0`,
    )
    .all(spaceId) as Array<{ items_json: string }>;
  for (const row of rows) {
    const items = JSON.parse(row.items_json) as Array<{ id?: unknown }>;
    for (const item of items) {
      if (typeof item.id !== "string") continue;
      for (const target of targets) {
        if (item.id === target || item.id.startsWith(`${target}_`)) return true;
      }
    }
  }
  return false;
}

function isQuarantined(
  store: OrchestrationStore,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  assignmentRevision: number,
  runId: RunId,
): boolean {
  return Boolean(
    store.database.db
      .prepare(
        `SELECT 1 FROM worker_capture_quarantine
         WHERE environment_id=? AND thread_id=? AND assignment_revision=? AND run_id=?`,
      )
      .get(environmentId, threadId, assignmentRevision, runId),
  );
}

function isActiveReview(
  store: OrchestrationStore,
  environmentId: EnvironmentId,
  threadId: ThreadId,
): boolean {
  return Boolean(
    store.database.db
      .prepare("SELECT 1 FROM active_review WHERE environment_id=? AND thread_id=?")
      .get(environmentId, threadId),
  );
}

function isArchivedCapture(
  store: OrchestrationStore,
  environmentId: EnvironmentId,
  threadId: ThreadId,
): boolean {
  return Boolean(
    store.database.db
      .prepare("SELECT 1 FROM worker_capture_archive WHERE environment_id=? AND thread_id=?")
      .get(environmentId, threadId),
  );
}

function hasSettledResult(
  store: OrchestrationStore,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  runId: RunId,
): boolean {
  return Boolean(
    store.database.db
      .prepare("SELECT 1 FROM worker_result WHERE environment_id=? AND thread_id=? AND run_id=?")
      .get(environmentId, threadId, runId),
  );
}

function isTerminalCapture(
  capture: CaptureRow,
  ownerRevision: number,
  spaceId: SpaceId,
  role: string,
): boolean {
  return (
    capture.assignment_revision !== ownerRevision ||
    capture.space_id !== spaceId ||
    capture.role !== role ||
    capture.stop_actor != null ||
    capture.event_id != null ||
    capture.capture_state !== "missing" ||
    capture.native_status != null
  );
}

function findUniqueCaptureRunForEffect(
  store: OrchestrationStore,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  assignmentRevision: number,
  effectId: EffectId,
): RunId | null {
  const rows = store.database.db
    .prepare(
      `SELECT run_id FROM worker_capture
       WHERE environment_id=? AND thread_id=? AND assignment_revision=?
         AND json_extract(dispatch_json,'$.operationId')=? LIMIT 2`,
    )
    .all(environmentId, threadId, assignmentRevision, effectId) as Array<{ run_id?: unknown }>;
  return rows.length === 1 && typeof rows[0]?.run_id === "string"
    ? (rows[0].run_id as RunId)
    : null;
}

export function resolvedWaitRunId(
  store: OrchestrationStore,
  wait: ReportItemWaitTarget,
): RunId | null {
  if (wait.runId) return wait.runId;
  if (!wait.effectId) return null;
  const receipt = store.database.db
    .prepare(
      `SELECT run_id FROM worker_command_receipt
       WHERE effect_id=? AND environment_id=? AND thread_id=? AND assignment_revision=? AND run_id IS NOT NULL`,
    )
    .get(wait.effectId, wait.environmentId, wait.threadId, wait.assignmentRevision) as
    | { run_id?: unknown }
    | undefined;
  if (typeof receipt?.run_id === "string") return receipt.run_id as RunId;
  return findUniqueCaptureRunForEffect(
    store,
    wait.environmentId,
    wait.threadId,
    wait.assignmentRevision,
    wait.effectId,
  );
}

export function sameWaitTarget(
  disposition: ReportItem["disposition"] | undefined,
  reference: string | undefined,
  run: RunWaitInput | undefined,
): boolean {
  if (!disposition || disposition.kind !== "waiting" || !disposition.wait) return false;
  if (reference !== undefined && run === undefined) {
    const trimmed = reference.trim();
    return disposition.reference === trimmed && disposition.wait.effectId === trimmed;
  }
  if (run !== undefined && reference === undefined) {
    return (
      disposition.reference === undefined &&
      disposition.wait.environmentId === run.environmentId.trim() &&
      disposition.wait.threadId === run.threadId.trim() &&
      disposition.wait.runId === run.runId.trim()
    );
  }
  return false;
}

function waitEpisodeKey(wait: ReportItemWaitTarget): string {
  return canonicalJson([
    wait.environmentId,
    wait.threadId,
    wait.assignmentRevision,
    wait.effectId ?? null,
    wait.runId ?? null,
  ]);
}

function sameResolvedWaitTarget(
  store: OrchestrationStore,
  a: ReportItemWaitTarget,
  b: ReportItemWaitTarget,
): boolean {
  if (
    a.environmentId !== b.environmentId ||
    a.threadId !== b.threadId ||
    a.assignmentRevision !== b.assignmentRevision
  ) {
    return false;
  }
  if (a.effectId && b.effectId && a.effectId === b.effectId) return true;
  const runA = resolvedWaitRunId(store, a);
  const runB = resolvedWaitRunId(store, b);
  return runA !== null && runB !== null && runA === runB;
}

export function checkItemWaitChurn(
  store: OrchestrationStore,
  resultId: string,
  sourceEventId: string,
  itemIds: readonly string[],
  target: ReportItemWaitTarget,
): { readonly isReentry: boolean } {
  const rows = store.database.db
    .prepare(
      `SELECT items_json FROM worker_item_history
       WHERE result_id=? AND source_event_id IS ?
       ORDER BY revision ASC`,
    )
    .all(resultId, sourceEventId) as Array<{ items_json: string }>;
  const states = new Map<
    string,
    {
      activeWaitKey: string | null;
      activeWaitAt: string | null;
      totalWaits: number;
      sameTargetWaits: number;
    }
  >();
  for (const itemId of itemIds) {
    states.set(itemId, {
      activeWaitKey: null,
      activeWaitAt: null,
      totalWaits: 0,
      sameTargetWaits: 0,
    });
  }
  for (const row of rows) {
    const snapshot = JSON.parse(row.items_json) as ReportItem[];
    for (const itemId of itemIds) {
      const state = states.get(itemId)!;
      const snapItem = snapshot.find((candidate) => candidate.id === itemId);
      const disp = snapItem?.disposition;
      if (disp?.kind === "waiting" && disp.wait) {
        const key = waitEpisodeKey(disp.wait);
        if (state.activeWaitKey !== key || state.activeWaitAt !== disp.at) {
          state.totalWaits += 1;
          if (sameResolvedWaitTarget(store, disp.wait, target)) {
            state.sameTargetWaits += 1;
          }
          state.activeWaitKey = key;
          state.activeWaitAt = disp.at;
        }
      } else {
        state.activeWaitKey = null;
        state.activeWaitAt = null;
      }
    }
  }
  let isReentry = false;
  for (const state of states.values()) {
    if (state.totalWaits > 0) isReentry = true;
    if (state.sameTargetWaits >= MAX_SAME_TARGET_WAITS) {
      throw new Error(
        "Wait limit reached for this run. Reassess the item directly or record a concrete dependency.",
      );
    }
    if (state.totalWaits >= MAX_ITEM_WAITS) {
      throw new Error(
        "Wait limit reached for this item. Reassess the item directly or record a concrete dependency.",
      );
    }
  }
  return { isReentry };
}

function checkWaitAccess(
  store: OrchestrationStore,
  dispatcher: WakeDispatcher,
  spaceId: SpaceId,
  wait: ReportItemWaitTarget,
  runId: RunId | null,
  hasChild: boolean,
):
  | {
      readonly status: "ok";
      readonly role: string;
      readonly capture: CaptureRow | null;
      readonly projectId: ProjectId | undefined;
      readonly shell: GatewayThreadShell | null;
    }
  | {
      readonly status: "retrying";
      readonly role: string;
      readonly projectId: ProjectId | undefined;
    }
  | { readonly status: "lost" } {
  const owner = store.getThreadAssignment(wait.environmentId, wait.threadId);
  if (!owner || owner.spaceId !== spaceId || owner.revision !== wait.assignmentRevision) {
    return { status: "lost" };
  }
  if (store.getSpace(spaceId)?.status !== "active") return { status: "lost" };
  const env = store.fleet.getEnvironment(wait.environmentId);
  if (
    !env ||
    env.status === "removed" ||
    env.status === "revocation_pending" ||
    env.status === "auth_failed" ||
    (env.role === "worker" && !env.scopes.includes(AuthOrchestrationReadScope)) ||
    (env.role === "master" && store.internalThreadIds().has(wait.threadId))
  ) {
    return { status: "lost" };
  }
  if (
    isArchivedCapture(store, wait.environmentId, wait.threadId) ||
    dispatcher.isThreadArchived(wait.environmentId, wait.threadId) ||
    isActiveReview(store, wait.environmentId, wait.threadId)
  ) {
    return { status: "lost" };
  }
  const managed = store.getManagedThread(wait.environmentId, wait.threadId);
  const role = managed?.managed && managed.spaceId === spaceId ? managed.purpose : "linked";
  if (
    role === "linked" &&
    store.goals.listOwnedWorkLinks(wait.environmentId, wait.threadId, true).length === 0
  ) {
    return { status: "lost" };
  }
  const shell = dispatcher.liveRunShell(wait.environmentId, wait.threadId);
  if (shell?.parentThreadId) {
    return { status: "lost" };
  }
  const capture = runId ? captureRowFor(store, wait.environmentId, wait.threadId, runId) : null;
  if (
    capture &&
    (capture.assignment_revision !== owner.revision ||
      capture.space_id !== spaceId ||
      capture.role !== role)
  ) {
    return { status: "lost" };
  }
  const waitProjectId = nonEmptyProjectId(wait.projectId);
  const captureProjectId = nonEmptyProjectId(capture?.project_id);
  const shellProjectId = nonEmptyProjectId(shell?.projectId);
  if (
    (waitProjectId && captureProjectId && waitProjectId !== captureProjectId) ||
    (waitProjectId && shellProjectId && waitProjectId !== shellProjectId) ||
    (captureProjectId && shellProjectId && captureProjectId !== shellProjectId)
  ) {
    return { status: "lost" };
  }
  const projectId =
    waitProjectId ??
    captureProjectId ??
    shellProjectId ??
    resolveThreadProjectId(store, spaceId, wait.environmentId, wait.threadId, owner.revision);
  if (
    projectId &&
    role !== "helper" &&
    !store.hasSpaceProject(spaceId, wait.environmentId, projectId)
  ) {
    return { status: "lost" };
  }
  if (runId && isQuarantined(store, wait.environmentId, wait.threadId, owner.revision, runId)) {
    return { status: "lost" };
  }
  if (wait.effectId) {
    const effect = store.actions.getEffect(wait.effectId);
    const effectSpace = store.actions.getEffectSpace(wait.effectId);
    if (
      !effect ||
      effectSpace !== spaceId ||
      effect.status !== "done" ||
      (effect.payload.kind !== "launch_thread" && effect.payload.kind !== "send_message")
    ) {
      return { status: "lost" };
    }
    const receipt = store.database.db
      .prepare(
        `SELECT effect_id, environment_id, thread_id, run_id, accepted_at, assignment_revision
         FROM worker_command_receipt WHERE effect_id=?`,
      )
      .get(wait.effectId) as unknown as ReceiptRow | undefined;
    if (
      !receipt ||
      receipt.environment_id !== wait.environmentId ||
      receipt.thread_id !== wait.threadId ||
      Number(receipt.assignment_revision) !== wait.assignmentRevision ||
      (wait.runId && receipt.run_id && receipt.run_id !== wait.runId)
    ) {
      return { status: "lost" };
    }
    if (!hasChild) {
      const op = store.database.db
        .prepare("SELECT state FROM worker_operation WHERE effect_id=?")
        .get(wait.effectId) as { state?: unknown } | undefined;
      if (op && op.state !== "executed") return { status: "lost" };
    }
  }
  if (env.status !== "connected") return { status: "retrying", role, projectId };
  return { status: "ok", role, capture, projectId, shell };
}

export function resolveWaitTarget(
  store: OrchestrationStore,
  dispatcher: WakeDispatcher,
  spaceId: SpaceId,
  reference: string | undefined,
  run: RunWaitInput | undefined,
): ReportItemWaitTarget {
  const hasRef = typeof reference === "string" && reference.trim().length > 0;
  if ((hasRef && run) || (!hasRef && !run)) {
    throw new Error(
      "Wait on a current run by providing either reference (executed worker effect ID) or run ({ environmentId, threadId, runId }), not both.",
    );
  }
  if (store.getSpace(spaceId)?.status !== "active") {
    throw new Error("Choose a current run in this Space.");
  }

  if (hasRef) {
    const effectId = reference.trim() as EffectId;
    const effect = store.actions.getEffect(effectId);
    const effectSpace = store.actions.getEffectSpace(effectId);
    if (
      !effect ||
      effectSpace !== spaceId ||
      effect.status !== "done" ||
      (effect.payload.kind !== "launch_thread" && effect.payload.kind !== "send_message")
    ) {
      throw new Error("Reference an executed worker run in this Space.");
    }
    store.workerCapture.reconcileCommand(effectId);
    const receipt = store.database.db
      .prepare(
        `SELECT effect_id, environment_id, thread_id, run_id, accepted_at, assignment_revision
         FROM worker_command_receipt WHERE effect_id=?`,
      )
      .get(effectId) as unknown as ReceiptRow | undefined;
    if (
      !receipt ||
      receipt.assignment_revision == null ||
      receipt.environment_id !== effect.payload.environmentId ||
      (effect.payload.kind === "send_message" && receipt.thread_id !== effect.payload.threadId)
    ) {
      throw new Error("Reference an executed worker run with a current command receipt.");
    }
    const op = store.database.db
      .prepare("SELECT state FROM worker_operation WHERE effect_id=?")
      .get(effectId) as { state?: unknown } | undefined;
    if (op && op.state !== "executed") {
      throw new Error("This worker run is no longer active.");
    }
    const environmentId = receipt.environment_id as EnvironmentId;
    const threadId = receipt.thread_id as ThreadId;
    const owner = store.getThreadAssignment(environmentId, threadId);
    if (
      !owner ||
      owner.spaceId !== spaceId ||
      owner.revision !== Number(receipt.assignment_revision)
    ) {
      throw new Error("Choose a current run in this Space.");
    }
    if (isActiveReview(store, environmentId, threadId)) {
      throw new Error("This run cannot be waited on from a worker report.");
    }
    const effectiveRunId =
      (typeof receipt.run_id === "string" ? (receipt.run_id as RunId) : null) ??
      findUniqueCaptureRunForEffect(store, environmentId, threadId, owner.revision, effectId);
    if (
      !store.canAccessWorkerResult(
        environmentId,
        threadId,
        spaceId,
        owner.revision,
        effectiveRunId ?? undefined,
      )
    ) {
      throw new Error("Choose an authorized active run in this Space.");
    }
    const managed = store.getManagedThread(environmentId, threadId);
    const role = managed?.managed && managed.spaceId === spaceId ? managed.purpose : "linked";
    if (
      role === "linked" &&
      store.goals.listOwnedWorkLinks(environmentId, threadId, true).length === 0
    ) {
      throw new Error("Choose a tracked worker run in this Space.");
    }
    const shell = dispatcher.liveRunShell(environmentId, threadId);
    if (shell?.parentThreadId) {
      throw new Error("This run cannot be waited on from a worker report.");
    }
    const capture = effectiveRunId
      ? captureRowFor(store, environmentId, threadId, effectiveRunId)
      : null;
    const projectId = resolveValidatedProjectId(
      store,
      spaceId,
      environmentId,
      threadId,
      owner.revision,
      role,
      effect.payload.kind === "launch_thread"
        ? nonEmptyProjectId(effect.payload.projectId)
        : undefined,
      nonEmptyProjectId(capture?.project_id),
      nonEmptyProjectId(shell?.projectId),
    );
    if (
      hasTerminalWaitReview(
        store,
        spaceId,
        environmentId,
        threadId,
        owner.revision,
        effectiveRunId,
        effectId,
      )
    ) {
      throw new Error("This run already timed out, failed, or could not be captured.");
    }
    if (effectiveRunId) {
      if (isQuarantined(store, environmentId, threadId, owner.revision, effectiveRunId)) {
        throw new Error("This run is no longer eligible to wait on.");
      }
      if (hasSettledResult(store, environmentId, threadId, effectiveRunId)) {
        throw new Error("This run already has a worker report. Read that report instead.");
      }
      if (capture && isTerminalCapture(capture, owner.revision, spaceId, role)) {
        throw new Error("This run already settled or stopped.");
      }
      if (isShellRunTerminalFailureOrCancel(shell, effectiveRunId)) {
        throw new Error("This run already failed or stopped.");
      }
    }
    const startedAt = receipt.accepted_at as IsoDateTime;
    if (startedAt <= isoAt(epochMillis() - WAIT_MISSING_RUN_MS)) {
      if (!effectiveRunId) {
        throw new Error("This run is overdue with no correlated or captured result.");
      }
      if (dispatcher.canInspectMissingRun(environmentId, threadId, effectiveRunId)) {
        throw new Error("This run is overdue and idle with no captured result.");
      }
    }
    return {
      effectId,
      environmentId,
      threadId,
      assignmentRevision: owner.revision,
      ...(projectId ? { projectId } : {}),
      ...(effectiveRunId ? { runId: effectiveRunId } : {}),
      startedAt,
    };
  }

  const environmentId = run!.environmentId.trim() as EnvironmentId;
  const threadId = run!.threadId.trim() as ThreadId;
  const runId = run!.runId.trim() as RunId;
  if (!environmentId || !threadId || !runId) {
    throw new Error("Provide non-empty environmentId, threadId, and runId.");
  }
  const owner = store.getThreadAssignment(environmentId, threadId);
  if (!owner || owner.spaceId !== spaceId) {
    throw new Error("Choose a current run in this Space.");
  }
  if (isActiveReview(store, environmentId, threadId)) {
    throw new Error("This run cannot be waited on from a worker report.");
  }
  if (!store.canAccessWorkerResult(environmentId, threadId, spaceId, owner.revision, runId)) {
    throw new Error("Choose an authorized active run in this Space.");
  }
  const managed = store.getManagedThread(environmentId, threadId);
  const role = managed?.managed && managed.spaceId === spaceId ? managed.purpose : "linked";
  if (
    role === "linked" &&
    store.goals.listOwnedWorkLinks(environmentId, threadId, true).length === 0
  ) {
    throw new Error("Choose a tracked worker run in this Space.");
  }
  const shell = dispatcher.liveRunShell(environmentId, threadId);
  if (shell?.parentThreadId) {
    throw new Error("This run cannot be waited on from a worker report.");
  }
  const receipt = store.database.db
    .prepare(
      `SELECT r.effect_id, r.accepted_at, e.payload_json
       FROM worker_command_receipt r
       JOIN effect_row e ON e.id = r.effect_id
       WHERE r.environment_id=? AND r.thread_id=? AND r.assignment_revision=? AND r.run_id=?
         AND e.space_id=? AND e.status='done' AND e.kind IN ('launch_thread','send_message')
       ORDER BY r.accepted_at DESC LIMIT 1`,
    )
    .get(environmentId, threadId, owner.revision, runId, spaceId) as
    | { effect_id: string; accepted_at: string; payload_json: string }
    | undefined;
  if (
    hasTerminalWaitReview(
      store,
      spaceId,
      environmentId,
      threadId,
      owner.revision,
      runId,
      receipt?.effect_id as EffectId | undefined,
    )
  ) {
    throw new Error("This run already timed out, failed, or could not be captured.");
  }
  let effectProjectId: ProjectId | undefined;
  if (receipt) {
    const op = store.database.db
      .prepare("SELECT state FROM worker_operation WHERE effect_id=?")
      .get(receipt.effect_id) as { state?: unknown } | undefined;
    if (op && op.state !== "executed") {
      throw new Error("This worker run is no longer active.");
    }
    if (isShellRunTerminalFailureOrCancel(shell, runId)) {
      throw new Error("This run already failed or stopped.");
    }
    if (
      receipt.accepted_at <= isoAt(epochMillis() - WAIT_MISSING_RUN_MS) &&
      dispatcher.canInspectMissingRun(environmentId, threadId, runId)
    ) {
      throw new Error("This run is overdue and idle with no captured result.");
    }
    const payload = JSON.parse(receipt.payload_json) as { kind?: string; projectId?: string };
    if (payload.kind === "launch_thread") {
      effectProjectId = nonEmptyProjectId(payload.projectId);
    }
  } else {
    if (!shell || !store.workerCapture.canReadRun(owner, runId, shell)) {
      throw new Error("Wait only on a positively observed current run in this Space.");
    }
    if (isShellRunTerminalFailureOrCancel(shell, runId)) {
      throw new Error("This run already failed or stopped.");
    }
    const activeOnShell =
      shell.activeRunId === runId ||
      (shell.latestRunId === runId &&
        (!shell.activeRunId || shell.activeRunId === runId) &&
        (shell.status === "working" ||
          shell.status === "waiting" ||
          shell.hasPendingWork ||
          shell.nativeStatus === "queued")) ||
      shell.pendingRequests.some((req) => req.runId === runId);
    if (!activeOnShell) {
      throw new Error("The referenced run is not currently active.");
    }
  }
  const capture = captureRowFor(store, environmentId, threadId, runId);
  const projectId = resolveValidatedProjectId(
    store,
    spaceId,
    environmentId,
    threadId,
    owner.revision,
    role,
    effectProjectId,
    nonEmptyProjectId(capture?.project_id),
    nonEmptyProjectId(shell?.projectId),
  );
  if (isQuarantined(store, environmentId, threadId, owner.revision, runId)) {
    throw new Error("This run is no longer eligible to wait on.");
  }
  if (hasSettledResult(store, environmentId, threadId, runId)) {
    throw new Error("This run already has a worker report. Read that report instead.");
  }
  if (capture && isTerminalCapture(capture, owner.revision, spaceId, role)) {
    throw new Error("This run already settled or stopped.");
  }
  return {
    environmentId,
    threadId,
    assignmentRevision: owner.revision,
    ...(projectId ? { projectId } : {}),
    runId,
    startedAt: receipt ? (receipt.accepted_at as IsoDateTime) : nowIso(),
  };
}

export function visibleWaitDisposition(
  store: OrchestrationStore,
  dispatcher: WakeDispatcher,
  spaceId: SpaceId,
  disposition: NonNullable<ReportItem["disposition"]>,
): VisibleDisposition {
  if (disposition.kind !== "waiting" || !disposition.wait) return disposition;
  const runId = resolvedWaitRunId(store, disposition.wait);
  const access = checkWaitAccess(store, dispatcher, spaceId, disposition.wait, runId, false);
  if (access.status === "lost" || (access.role !== "helper" && !access.projectId)) {
    return {
      kind: disposition.kind,
      reason: disposition.reason,
      at: disposition.at,
    };
  }
  const wait: ReportItemRunWait = {
    environmentId: disposition.wait.environmentId,
    threadId: disposition.wait.threadId,
    ...(runId ? { runId } : {}),
    ...(disposition.wait.effectId ? { effectId: disposition.wait.effectId } : {}),
  };
  return {
    kind: disposition.kind,
    reason: disposition.reason,
    at: disposition.at,
    ...(disposition.reference ? { reference: disposition.reference } : {}),
    wait,
  };
}

function dispatchOperationId(raw: string | null): string | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as { operationId?: unknown };
    return typeof parsed.operationId === "string" ? parsed.operationId : undefined;
  } catch {
    return undefined;
  }
}

function isOverdueUncorrelatedEffectMissing(
  store: OrchestrationStore,
  spaceId: SpaceId,
  wait: ReportItemWaitTarget,
  shell: GatewayThreadShell | null,
  nowMs: number,
): boolean {
  const effectId = wait.effectId;
  if (!effectId) return false;
  const effect = store.actions.getEffect(effectId);
  const expectedUserMessageId = effect ? `msg_${effect.t3CommandId}` : null;
  const db = store.database.db;
  const activeRunId = shell?.activeRunId ?? null;
  const latestRunId = shell?.latestRunId ?? null;

  // 1. A post-wait run was already observed/settled on this assignment without correlating
  //    to wait.effectId (reconcileCommand already ran before this check).
  const subsequentCaptures = db
    .prepare(
      `SELECT run_id, capture_state, completed_at, dispatch_json, user_message_id
       FROM worker_capture
       WHERE environment_id=? AND thread_id=? AND assignment_revision=? AND space_id=?
         AND observed_at > ?`,
    )
    .all(
      wait.environmentId,
      wait.threadId,
      wait.assignmentRevision,
      spaceId,
      wait.startedAt,
    ) as Array<{
    run_id: string;
    capture_state: string;
    completed_at: string | null;
    dispatch_json: string | null;
    user_message_id: string | null;
  }>;
  for (const row of subsequentCaptures) {
    const opId = dispatchOperationId(row.dispatch_json);
    if (
      (opId !== undefined && opId !== wait.effectId) ||
      (row.user_message_id !== null &&
        expectedUserMessageId !== null &&
        row.user_message_id !== expectedUserMessageId) ||
      row.capture_state !== "missing" ||
      row.completed_at !== null ||
      ((activeRunId !== null || latestRunId !== null) &&
        row.run_id !== activeRunId &&
        row.run_id !== latestRunId)
    ) {
      return true;
    }
  }

  // Also check worker_result directly for post-wait settlements (excluding prior runs
  // observed in worker_capture at or before wait.startedAt).
  const subsequentResult = db
    .prepare(
      `SELECT 1 FROM worker_result r
       WHERE r.space_id=? AND r.environment_id=? AND r.thread_id=? AND r.assignment_revision=?
         AND r.received_at > ?
         AND NOT EXISTS (
           SELECT 1 FROM worker_capture c
           WHERE c.environment_id=r.environment_id AND c.thread_id=r.thread_id
             AND c.run_id=r.run_id AND c.observed_at <= ?
         )
       LIMIT 1`,
    )
    .get(
      spaceId,
      wait.environmentId,
      wait.threadId,
      wait.assignmentRevision,
      wait.startedAt,
      wait.startedAt,
    );
  if (subsequentResult) return true;

  // Remaining checks require a live, fresh shell observation of the thread.
  const env = store.fleet.getEnvironment(wait.environmentId);
  if (!shell || !env?.lastSeenAt || !(Date.parse(env.lastSeenAt) >= nowMs - 60_000)) {
    return false;
  }

  const foreground =
    shell.activeRunId ??
    (shell.status === "waiting" || (shell.status === "working" && !shell.hasPendingWork)
      ? shell.latestRunId
      : null);
  const noQueuedOrHeld =
    shell.nativeStatus !== "queued" &&
    !shell.mayHaveHeldRuns &&
    shell.pendingRequestsComplete !== false;

  const isRunBoundToOtherEffect = (candidateRunId: RunId, requirePostWaitReceipt: boolean) => {
    const otherReceipt = db
      .prepare(
        `SELECT accepted_at FROM worker_command_receipt
         WHERE environment_id=? AND thread_id=? AND assignment_revision=? AND run_id=? AND effect_id<>?
         ORDER BY accepted_at DESC LIMIT 1`,
      )
      .get(wait.environmentId, wait.threadId, wait.assignmentRevision, candidateRunId, effectId) as
      | { accepted_at?: string }
      | undefined;
    if (
      otherReceipt &&
      (!requirePostWaitReceipt || (otherReceipt.accepted_at ?? "") > wait.startedAt)
    ) {
      return true;
    }
    const cap = captureRowFor(store, wait.environmentId, wait.threadId, candidateRunId);
    if (
      cap &&
      cap.assignment_revision === wait.assignmentRevision &&
      cap.space_id === spaceId &&
      (!requirePostWaitReceipt || cap.observed_at > wait.startedAt)
    ) {
      const opId = dispatchOperationId(cap.dispatch_json);
      if (
        (opId !== undefined && opId !== wait.effectId) ||
        (cap.user_message_id !== null &&
          expectedUserMessageId !== null &&
          cap.user_message_id !== expectedUserMessageId)
      ) {
        return true;
      }
    }
    return false;
  };

  // 2. Shell foreground run is provably another effect/message or predates wait with no queued work.
  if (foreground && noQueuedOrHeld) {
    if (isRunBoundToOtherEffect(foreground, false)) return true;
    if (shell.startedAt != null && shell.startedAt < wait.startedAt) return true;
  }

  // 3. Even with queued/held flags, a newer command's run is already on the shell.
  for (const candidateRunId of new Set(
    [shell.activeRunId, shell.latestRunId].filter((id): id is RunId => Boolean(id)),
  )) {
    if (isRunBoundToOtherEffect(candidateRunId, true)) return true;
  }

  // 4. A subsequent command receipt was accepted on this thread and nothing is queued/held.
  if (noQueuedOrHeld) {
    const laterReceipt = db
      .prepare(
        `SELECT 1 FROM worker_command_receipt
         WHERE environment_id=? AND thread_id=? AND assignment_revision=?
           AND effect_id<>? AND accepted_at > ?
         LIMIT 1`,
      )
      .get(
        wait.environmentId,
        wait.threadId,
        wait.assignmentRevision,
        wait.effectId,
        wait.startedAt,
      );
    if (laterReceipt) return true;
  }

  // 5. The active shell turn started only after the missing-run window had already elapsed.
  const startedMs = Date.parse(wait.startedAt);
  if (
    shell.startedAt != null &&
    Number.isFinite(startedMs) &&
    shell.startedAt >= isoAt(startedMs + WAIT_MISSING_RUN_MS)
  ) {
    return true;
  }

  // 6. Bound uncorrelated waits on continuously busy threads so they can never stall indefinitely.
  return wait.startedAt <= isoAt(nowMs - WAIT_UNCORRELATED_MAX_MS);
}

export function evaluateRunWait(
  store: OrchestrationStore,
  dispatcher: WakeDispatcher,
  spaceId: SpaceId,
  wait: ReportItemWaitTarget,
  preloadedChild?: WaitChildSnapshot,
): WaitEvaluation {
  if (wait.effectId && !wait.runId) {
    store.workerCapture.reconcileCommand(wait.effectId);
  }
  const runId = resolvedWaitRunId(store, wait);
  const child =
    preloadedChild &&
    preloadedChild.space_id === spaceId &&
    preloadedChild.environment_id === wait.environmentId &&
    preloadedChild.thread_id === wait.threadId &&
    preloadedChild.assignment_revision === wait.assignmentRevision &&
    runId !== null &&
    preloadedChild.run_id === runId
      ? preloadedChild
      : runId
        ? ((store.database.db
            .prepare(
              `SELECT id, space_id, environment_id, thread_id, run_id, assignment_revision, source_event_id, report_json
               FROM worker_result
               WHERE space_id=? AND environment_id=? AND thread_id=? AND assignment_revision=? AND run_id=?`,
            )
            .get(spaceId, wait.environmentId, wait.threadId, wait.assignmentRevision, runId) as
            | WaitChildSnapshot
            | undefined) ?? null)
        : null;

  const access = checkWaitAccess(store, dispatcher, spaceId, wait, runId, Boolean(child));
  if (access.status === "retrying") return { kind: "waiting", runId };
  if (access.status === "lost") return { kind: "lost", runId };

  if (child) {
    const childReport = JSON.parse(child.report_json) as {
      title?: string;
      outcome?: string;
      nativeStatus?: string;
      coverage?: string;
      captured?: boolean;
      projectId?: string | null;
    };
    const childProjectId = nonEmptyProjectId(childReport.projectId);
    if (
      (childProjectId && access.projectId && childProjectId !== access.projectId) ||
      (childProjectId &&
        access.role !== "helper" &&
        !store.hasSpaceProject(spaceId, wait.environmentId, childProjectId))
    ) {
      return { kind: "lost", runId };
    }
    const title =
      typeof childReport.title === "string" && childReport.title.trim()
        ? cutUtf16Safe(redactCredentials(childReport.title), 80)
        : undefined;
    const sourceEvent = eventById(store, child.source_event_id);
    if (
      childReport.outcome === "cancelled" ||
      isCancelledNativeStatus(childReport.nativeStatus) ||
      isCancelledNativeStatus(access.capture?.native_status) ||
      Boolean(access.capture?.stop_actor) ||
      Boolean(sourceEvent?.payload.stopActor)
    ) {
      return { kind: "cancelled", runId, ...(title ? { title } : {}) };
    }
    if (
      childReport.outcome === "failed" ||
      isFailedNativeStatus(access.capture?.native_status) ||
      (childReport.nativeStatus !== undefined && childReport.nativeStatus !== "completed")
    ) {
      return { kind: "failed", runId, ...(title ? { title } : {}) };
    }
    if (childReport.coverage === "missing" && access.capture?.capture_state === "missing") {
      return { kind: "waiting", runId };
    }
    if (
      childReport.coverage === "unavailable" ||
      childReport.coverage === "missing" ||
      (childReport.coverage === "empty" && childReport.captured === false)
    ) {
      return { kind: "unavailable", runId, ...(title ? { title } : {}) };
    }
    return { kind: "arrived", runId, ...(title ? { title } : {}) };
  }

  const shell = access.shell;
  // Definitive persisted or exact-run terminal proof must release the wait
  // even when other turns, pending work, or mirror freshness block missing-run inspection.
  if (
    access.capture?.stop_actor != null ||
    isCancelledNativeStatus(access.capture?.native_status) ||
    isShellRunCancelled(shell, runId)
  ) {
    return { kind: "cancelled", runId };
  }
  if (isFailedNativeStatus(access.capture?.native_status) || isShellRunFailed(shell, runId)) {
    return { kind: "failed", runId };
  }
  if (access.capture?.capture_state === "unavailable") {
    return { kind: "unavailable", runId };
  }

  const nowMs = epochMillis();
  if (wait.startedAt <= isoAt(nowMs - WAIT_MISSING_RUN_MS)) {
    if (dispatcher.canInspectMissingRun(wait.environmentId, wait.threadId, runId)) {
      return { kind: "missing", runId };
    }
    if (
      runId === null &&
      wait.effectId &&
      isOverdueUncorrelatedEffectMissing(store, spaceId, wait, shell, nowMs)
    ) {
      return { kind: "missing", runId: null };
    }
  }

  return { kind: "waiting", runId };
}

export function waitReviewItem(
  wait: ReportItemWaitTarget,
  evaluation: Extract<
    WaitEvaluation,
    { kind: "failed" | "cancelled" | "unavailable" | "missing" | "lost" }
  >,
): ReportItem {
  const id = waitReviewIdFor(
    evaluation.kind,
    wait.environmentId,
    wait.threadId,
    wait.assignmentRevision,
    evaluation.runId,
    wait.effectId,
  );
  const title = evaluation.title;
  switch (evaluation.kind) {
    case "failed":
      return {
        id,
        kind: "review",
        text: title
          ? `The waited run in “${title}” failed. Reassess the linked items before taking further action; do not infer completion, stop linked work, or repeat the command.`
          : "The waited run failed. Reassess the linked items before taking further action; do not infer completion, stop linked work, or repeat the command.",
      };
    case "cancelled":
      return {
        id,
        kind: "review",
        text: title
          ? `The waited run in “${title}” was cancelled. Reassess the linked items without inferring completion, stopping linked work, or repeating the command.`
          : "The waited run was cancelled. Reassess the linked items without inferring completion, stopping linked work, or repeating the command.",
      };
    case "unavailable":
      return {
        id,
        kind: "review",
        text: title
          ? `The waited run in “${title}” finished, but its result could not be captured. Inspect the worker and reassess the linked items without inferring completion or repeating the command.`
          : "The waited run finished, but its result could not be captured. Inspect the worker and reassess the linked items without inferring completion or repeating the command.",
      };
    case "missing":
      return {
        id,
        kind: "review",
        text: "No matching result arrived for the waited run within 15 minutes and no matching run is confirmed active. Inspect the worker and reassess the linked items without inferring completion or repeating the command.",
      };
    case "lost":
      return {
        id,
        kind: "review",
        text: "Access to the waited run or its thread changed before a matching result arrived. Reassess the linked items without inferring completion, stopping linked work, or repeating the command.",
      };
  }
}

export function appendWaitReview(
  existingItems: readonly ReportItem[],
  extraReviews: ReportItem[],
  wait: ReportItemWaitTarget,
  evaluation: Extract<
    WaitEvaluation,
    { kind: "failed" | "cancelled" | "unavailable" | "missing" | "lost" }
  >,
): void {
  const base = waitReviewItem(wait, evaluation);
  const matchesBase = (id: string) => id === base.id || id.startsWith(`${base.id}_`);
  if (
    existingItems.some((existing) => !existing.disposition && matchesBase(existing.id)) ||
    extraReviews.some((existing) => matchesBase(existing.id))
  ) {
    return;
  }
  const usedIds = new Set<string>([
    ...existingItems.map((existing) => existing.id),
    ...extraReviews.map((existing) => existing.id),
  ]);
  let id = base.id;
  let suffix = 2;
  while (usedIds.has(id)) {
    id = `${base.id}_${suffix}`;
    suffix += 1;
  }
  extraReviews.push(id === base.id ? base : { ...base, id });
}
