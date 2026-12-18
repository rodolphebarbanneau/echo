import type { EchoClientState } from "@echo/client/sync";
import {
  isReportDecision,
  scopedThreadIdentityKey,
  workerThreadTitle,
  type Action,
  type ActionId,
  type ActionLocale,
  type Goal,
  type GoalCheck,
  type OrchestratorWork,
  type ScopedThreadRef,
  type SpaceId,
  type ThreadAssignment,
  type WorkerResult,
} from "@echo/contracts";

type Worker = OrchestratorWork["workers"][number];
export const workerKey = (ref: ScopedThreadRef) =>
  scopedThreadIdentityKey(ref.environmentId, ref.threadId);
export const workGroups = [
  "Working",
  "Waiting on you",
  "Recently completed",
  "Other workers",
] as const;
export interface WorkerRow {
  readonly worker: Worker;
  readonly title: string;
  readonly group: (typeof workGroups)[number];
  readonly status: string;
  readonly result: WorkerResult | null;
  readonly pending: readonly Action[];
  readonly related: readonly { readonly goal: Goal; readonly check: GoalCheck }[];
}
type WorkState = Pick<
  EchoClientState,
  "actions" | "goals" | "checks" | "links" | "recentActivity" | "threadAssignments" | "effects"
> &
  Partial<Pick<EchoClientState, "spaces" | "environments" | "hydrated">>;
type Item = WorkerResult["items"][number];

export function currentOwner(state: WorkState, row: Worker | WorkerResult) {
  const owner = state.threadAssignments.get(workerKey(row));
  if (!owner) return row.assignmentRevision === undefined;
  return (
    owner.spaceId === row.spaceId &&
    (row.assignmentRevision === undefined || row.assignmentRevision === owner.revision)
  );
}

export function reportOutcome(result: WorkerResult, locale: ActionLocale = "en") {
  const fr = locale === "fr";
  switch (result.nativeStatus) {
    case "cancelled":
      return fr ? "Arrêté" : "Stopped";
    case "interrupted":
      return fr ? "Interrompu" : "Interrupted";
    case "rolled_back":
      return fr ? "Modifications annulées" : "Rolled back";
    case "timeout":
    case "timed_out":
      return fr ? "Délai dépassé" : "Timed out";
    case "failed":
      return fr ? "Échec" : "Failed";
  }
  switch (result.outcome) {
    case "cancelled":
      return fr ? "Arrêté" : "Stopped";
    case "failed":
      return fr ? "Échec" : "Failed";
    case "blocked":
      return fr ? "Bloqué" : "Blocked";
    case "partial":
      return fr ? "Résultat partiel" : "Partial result";
    default:
      return fr ? "Rapport reçu" : "Reported";
  }
}

export function reportNotice(result: WorkerResult) {
  if (result.coverage === "missing")
    return "Part of the result is still missing. Echo will check this run again.";
  if (result.coverage === "unavailable")
    return "Echo could not retrieve the full result. It will retry when the machine is available.";
  if (result.truncated || result.coverage === "truncated")
    return "This report covers only part of the output. Check the original run for additional work.";
  if (result.coverage === "empty") return "The worker returned an empty final message.";
  if (result.analysisJob?.reason === "analysis_budget" && result.analysisJob.retryAt)
    return (
      "Local review is available. The analysis limit resets " +
      new Date(result.analysisJob.retryAt).toLocaleString() +
      ". Echo will retry then."
    );
  if (result.analysisJob?.reason === "waiting_for_machine")
    return "Review will resume when the worker reconnects.";
  if (result.analysisJob?.reason === "retry_pending")
    return "Review was interrupted. Echo will retry automatically.";
  if (result.analysis === "pending")
    return "Echo is checking the reply for decisions and follow-up work.";
  if (result.analysis === "incomplete" || result.analysis === "unavailable")
    return "Echo could not finish reviewing this reply. Some follow-up work may still be missing.";
  return null;
}

export function captureNotice(worker: Worker) {
  const health = worker.captureHealth;
  if (!health) return null;
  const notices: string[] = [];
  if (health.gaps > 0)
    notices.push(
      "Part of the run history is missing. Keep this machine connected while Echo retries.",
    );
  if (health.quarantined)
    notices.push(
      "Echo could not confirm ownership of earlier work. Ask the original Space owner to review it before starting a new run.",
    );
  return notices.join(" ") || null;
}

export function reportProgress(result: WorkerResult) {
  if (result.outcome === "cancelled") return "No automatic retry";
  if (result.waiting)
    return result.waiting + (result.waiting === 1 ? " open Action" : " open Actions");
  if (result.coverage === "missing" || result.analysis === "pending") return "Reviewing result";
  if (reportNotice(result)) return "Needs review";
  if (result.outstanding)
    return result.outstanding + (result.outstanding === 1 ? " item pending" : " items pending");
  return result.handledAt ? "Review recorded" : "Awaiting review";
}

export function actionPredatesThreadMove(
  action: Pick<Action, "createdRevision">,
  owner: Pick<ThreadAssignment, "source" | "revision">,
): boolean {
  return (
    owner.source === "move" &&
    (action.createdRevision === undefined || action.createdRevision < owner.revision)
  );
}

export function actionThreadCurrentInSpace(
  state: Pick<EchoClientState, "threadAssignments"> &
    Partial<Pick<EchoClientState, "environments">>,
  spaceId: SpaceId,
  action: Pick<Action, "environmentId" | "threadId" | "createdRevision">,
): boolean {
  if (action.environmentId && state.environments?.get(action.environmentId)?.status === "removed")
    return false;
  if (!action.threadId) return true;
  if (!action.environmentId) return false;
  const owner = state.threadAssignments.get(
    workerKey({ environmentId: action.environmentId, threadId: action.threadId }),
  );
  return owner?.spaceId === spaceId && !actionPredatesThreadMove(action, owner);
}

export function actionThreadInSpace(
  state: Pick<EchoClientState, "threadAssignments"> &
    Partial<Pick<EchoClientState, "environments">>,
  report: Pick<WorkerResult, "spaceId" | "environmentId" | "threadId">,
  action: Pick<Action, "environmentId" | "threadId" | "createdRevision">,
) {
  return actionThreadCurrentInSpace(state, report.spaceId, action);
}

export function itemAction(
  state: WorkState,
  report: WorkerResult,
  item: Item,
  scopeSpaceId?: SpaceId | null,
) {
  const ref = item.disposition?.reference;
  if (
    !ref ||
    (scopeSpaceId && report.spaceId !== scopeSpaceId) ||
    !currentOwner(state, report) ||
    !["action", "blocked"].includes(item.disposition?.kind ?? "")
  )
    return null;
  const space = state.spaces?.get(report.spaceId);
  if (space ? space.status !== "active" : state.hydrated === true) return null;
  const action = state.actions.get(ref as ActionId);
  if (
    !action ||
    action.spaceId !== report.spaceId ||
    action.status === "expired" ||
    (action.environmentId && state.environments?.get(action.environmentId)?.status === "removed")
  )
    return null;
  // The coordinator may link work to a Space-level decision or another thread
  // currently assigned to the same Space. Visibility never grants stop rights.
  if (item.disposition?.kind === "blocked") {
    if (
      actionThreadInSpace(state, report, action) &&
      !action.dedupeKey?.startsWith("worker-recovery:") &&
      (action.status === "open" ||
        action.status === "snoozed" ||
        (item.canStop && isReportDecision(action)))
    )
      return action;
    return null;
  }
  if (
    (action.environmentId && action.environmentId !== report.environmentId) ||
    (action.threadId && action.threadId !== report.threadId)
  )
    return null;
  if (action.environmentId && action.threadId) {
    const owner = state.threadAssignments.get(
      workerKey({ environmentId: action.environmentId, threadId: action.threadId }),
    );
    if (owner && (owner.spaceId !== report.spaceId || actionPredatesThreadMove(action, owner)))
      return null;
  }
  if (
    action.sourceRef === report.id ||
    (action.environmentId === report.environmentId && action.threadId === report.threadId)
  )
    return action;
  return null;
}

export function reportHistoryAction(state: WorkState, report: WorkerResult, id: ActionId) {
  const action = state.actions.get(id);
  if (
    !action ||
    action.status === "expired" ||
    action.spaceId !== report.spaceId ||
    state.spaces?.get(report.spaceId)?.status !== "active" ||
    !currentOwner(state, report) ||
    !actionThreadInSpace(state, report, action) ||
    (action.environmentId && state.environments?.get(action.environmentId)?.status === "removed")
  )
    return null;
  return action;
}

/** Review navigation only. An operation is never an item's answer or proof. */
export function extractionOperationAction(state: WorkState, report: WorkerResult, item: Item) {
  const ref = item.extractionReview?.operationActionId;
  const action = ref && state.actions.get(ref);
  if (
    !action ||
    !currentOwner(state, report) ||
    state.spaces?.get(report.spaceId)?.status !== "active" ||
    action.spaceId !== report.spaceId ||
    (action.status !== "open" && action.status !== "snoozed") ||
    (action.environmentId && state.environments?.get(action.environmentId)?.status === "removed") ||
    !actionThreadInSpace(state, report, action)
  )
    return null;
  return action;
}

export function itemProgress(item: Item, action: Action | null, locale: ActionLocale = "en") {
  const fr = locale === "fr";
  switch (item.delivery) {
    case "saved":
      return fr ? "Réponse enregistrée" : "Answer saved";
    case "sending":
      return fr ? "Envoi du suivi" : "Sending follow-up";
    case "waiting":
      return fr ? "En attente de l’agent" : "Waiting for worker";
    case "completed":
      return fr ? "Suivi terminé" : "Follow-up finished";
    case "stopped":
      return fr ? "Suivi arrêté" : "Follow-up stopped";
    case "needs_attention":
      return fr ? "Suivi à vérifier" : "Follow-up needs attention";
  }
  if (action?.status === "open") return fr ? "En attente de votre réponse" : "Waiting on you";
  if (action?.status === "snoozed") return fr ? "Reporté" : "Snoozed";
  if (item.canStop && item.disposition?.kind === "blocked" && action?.status === "resolved")
    return fr ? "Toujours en attente" : "Still pending";
  if (action?.status === "resolved") return fr ? "Répondu" : "Answered";
  if (action?.status === "dismissed") return fr ? "Écarté" : "Dismissed";
  switch (item.disposition?.kind) {
    case "waiting":
      return fr ? "En attente d’une exécution partagée" : "Waiting for a shared run";
    case "verification":
      return fr ? "Preuve enregistrée" : "Proof recorded";
    case "action":
      return fr ? "Décision liée" : "Decision linked";
    case "blocked":
      return fr ? "Bloqué" : "Blocked";
    case "delegated":
      return fr ? "Confié à un agent" : "Assigned to worker";
    case "deferred":
      return fr ? "Différé" : "Deferred";
    case "extraction_error":
      return fr ? "Écarté pour erreur de classement" : "Dismissed as extraction error";
    case "stopped":
      return fr ? "Arrêté" : "Stopped";
    case "handled":
      return fr ? "Examiné" : "Reviewed";
    default:
      return item.dependsOn?.length
        ? fr
          ? "Prérequis à satisfaire"
          : "Has prerequisites"
        : fr
          ? "À examiner"
          : "Pending review";
  }
}

function workerStatus(worker: Worker, result: WorkerResult | null, actions: readonly Action[]) {
  if (worker.status === "offline") return "Disconnected";
  if (actions.some((a) => a.status === "open" && a.kind !== "failed") || result?.waiting)
    return "Waiting on you";
  if (worker.status === "working" || worker.runningSubagentCount > 0) return "Working";
  if (worker.hasPendingWork || worker.status === "waiting") return "Waiting on another task";
  if (worker.status === "failed") return "Failed";
  if (worker.status === "cancelled") return "Stopped";
  if (result && result.outcome === "cancelled") return "Stopped";
  if (result?.coverage === "missing" || result?.analysis === "pending") return "Reviewing result";
  if (worker.captureHealth?.gaps || (result && reportNotice(result))) return "Needs review";
  if (worker.status === "completed") return "Finished";
  return "Idle";
}

/** Match by both machine and thread. A transfer must not expose the old Space's decisions. */
export function workerRows(
  state: WorkState,
  work: OrchestratorWork,
  spaceId: SpaceId | null,
): WorkerRow[] {
  const results = new Map<string, WorkerResult>();
  const activeRuns = new Map(work.workers.map((w) => [workerKey(w), w.latestRunId]));
  const pending = new Map<string, Action[]>();
  const related = new Map<string, WorkerRow["related"][number][]>();
  const scopedKey = (ref: ScopedThreadRef, space: SpaceId) =>
    JSON.stringify([space, workerKey(ref)]);
  for (const result of work.results) {
    if (!currentOwner(state, result)) continue;
    const key = scopedKey(result, result.spaceId);
    const previous = results.get(key);
    const currentRun = activeRuns.get(workerKey(result));
    if (
      !previous ||
      result.runId === currentRun ||
      (previous.runId !== currentRun && previous.completedAt < result.completedAt)
    )
      results.set(key, result);
  }
  for (const action of state.actions.values()) {
    if (
      (action.status !== "open" && action.status !== "snoozed") ||
      !action.spaceId ||
      !action.environmentId ||
      !action.threadId
    )
      continue;
    const key = scopedKey(
      { environmentId: action.environmentId, threadId: action.threadId },
      action.spaceId,
    );
    const list = pending.get(key) ?? [];
    list.push(action);
    pending.set(key, list);
  }
  for (const link of state.links.values()) {
    if (link.status !== "linked") continue;
    const check = state.checks.get(link.checkId);
    const goal = check && state.goals.get(check.goalId);
    if (!goal || !check || check.status !== "active") continue;
    const key = scopedKey(link, goal.spaceId);
    const list = related.get(key) ?? [];
    if (!list.some((item) => item.check.id === check.id)) list.push({ check, goal });
    related.set(key, list);
  }
  return work.workers
    .filter(
      (worker) => (spaceId === null || worker.spaceId === spaceId) && currentOwner(state, worker),
    )
    .map((worker): WorkerRow => {
      const key = scopedKey(worker, worker.spaceId);
      const actions = (pending.get(key) ?? []).sort((a, b) => a.rank - b.rank);
      const result = results.get(key) ?? null;
      const status = workerStatus(
        worker,
        result?.runId === worker.latestRunId ? result : null,
        actions,
      );
      const group =
        actions.some((action) => action.status === "open") || status === "Waiting on you"
          ? "Waiting on you"
          : ["Working", "Reviewing result", "Waiting on another task"].includes(status)
            ? "Working"
            : status === "Finished"
              ? "Recently completed"
              : "Other workers";
      return {
        worker,
        group,
        status,
        title: workerThreadTitle(worker.title, worker.threadId) ?? "Worker",
        pending: actions,
        related: related.get(key) ?? [],
        result,
      };
    })
    .sort((a, b) => b.worker.updatedAt.localeCompare(a.worker.updatedAt));
}

export type WorkEntry = {
  readonly at: string;
  readonly id: string;
  readonly event: string;
  readonly title: string;
} & (
  | { readonly kind: "worker"; readonly worker: Worker }
  | { readonly kind: "capture" }
  | { readonly kind: "result"; readonly result: WorkerResult }
  | { readonly kind: "action"; readonly action: Action }
  | { readonly kind: "goal"; readonly goal: Goal }
);

/** Build the human timeline from scoped entities. Never surface raw audit payloads. */
export function activityEntries(
  state: WorkState,
  work: OrchestratorWork,
  spaceId: SpaceId | null,
): WorkEntry[] {
  const entries: WorkEntry[] = [];
  const scoped = (entity: { readonly spaceId: SpaceId | null }) =>
    spaceId === null || entity.spaceId === spaceId;
  const workers = new Map(
    work.workers.filter((w) => scoped(w) && currentOwner(state, w)).map((w) => [workerKey(w), w]),
  );
  const reports = new Map(
    work.results
      .filter((r) => scoped(r) && currentOwner(state, r))
      .map((result) => [result.id, result]),
  );
  for (const worker of workers.values()) {
    const notice = captureNotice(worker);
    if (worker.captureHealth && notice)
      entries.push({
        id: "capture:" + workerKey(worker),
        at: worker.captureHealth.since,
        event:
          "Incomplete history · " + (workerThreadTitle(worker.title, worker.threadId) ?? "Worker"),
        kind: "capture",
        title: notice,
      });
    if (worker.startedAt)
      entries.push({
        id: "started:" + workerKey(worker),
        at: worker.startedAt,
        event: "Started work",
        kind: "worker",
        title: workerThreadTitle(worker.title, worker.threadId) ?? "Worker",
        worker,
      });
  }
  for (const result of reports.values()) {
    const count = result.itemCount ?? result.items.length;
    const outcome = reportOutcome(result);
    const event = outcome + (count ? " · " + count + (count === 1 ? " item" : " items") : "");
    entries.push({
      id: "report:" + result.id,
      at: result.completedAt,
      event,
      kind: "result",
      title: workerThreadTitle(result.title, result.threadId) ?? "Worker report",
      result,
    });
    if (result.handledAt && result.outcome !== "cancelled" && outcome !== "Stopped")
      entries.push({
        id: "handled:" + result.id,
        at: result.handledAt,
        event: result.waiting ? "Waiting for a decision" : "Review recorded",
        kind: "result",
        title: workerThreadTitle(result.title, result.threadId) ?? "Worker report",
        result,
      });
  }
  for (const action of state.actions.values()) {
    if (!scoped(action)) continue;
    entries.push({
      id: "asked:" + action.id,
      at: action.createdAt,
      kind: "action",
      event: "Created action",
      title: action.ask,
      action,
    });
    if (action.resolvedAt)
      entries.push({
        id: "resolved:" + action.id,
        at: action.resolvedAt,
        kind: "action",
        event:
          action.status === "expired"
            ? "Action expired"
            : action.status === "dismissed"
              ? "Dismissed"
              : action.resolvedBy === "echo"
                ? "Handled by Echo"
                : action.resolvedBy === "external"
                  ? "Answered in T3"
                  : "Answered by you",
        title: action.ask,
        action,
      });
  }
  // Show the accepted command once. A command receipt never establishes
  // completion of the follow-up run, which has its own report in the timeline.
  const receipts = new Set<string>();
  for (const effect of state.effects.values()) {
    if (
      !effect.actionId ||
      !effect.finishedAt ||
      !["done", "failed"].includes(effect.status) ||
      !["send_message", "launch_thread", "answer_request"].includes(effect.kind)
    )
      continue;
    const action = state.actions.get(effect.actionId);
    if (
      !action ||
      !scoped(action) ||
      action.status !== "resolved" ||
      receipts.has(effect.t3CommandId)
    )
      continue;
    receipts.add(effect.t3CommandId);
    entries.push({
      id: "delivery:" + effect.id,
      at: effect.finishedAt,
      kind: "action",
      action,
      title: action.ask,
      event:
        effect.status === "failed"
          ? "Follow-up not confirmed"
          : effect.kind === "answer_request"
            ? "Answer sent to worker"
            : "Follow-up sent",
    });
  }
  for (const check of state.checks.values()) {
    const goal = state.goals.get(check.goalId);
    if (goal && scoped(goal) && check.met && check.proofAt)
      entries.push({
        id: "verified:" + check.id,
        at: check.proofAt,
        event: "Check passed",
        kind: "goal",
        title: check.text,
        goal,
      });
  }
  for (const record of state.recentActivity) {
    if (record.verb !== "goal.created" && record.verb !== "goal.updated") continue;
    const goal = state.goals.get(record.subjectId as Goal["id"]);
    if (!goal || !scoped(goal)) continue;
    const event =
      record.verb === "goal.created"
        ? "Created goal"
        : record.detail.status === "achieved"
          ? "Goal achieved"
          : record.detail.status === "paused"
            ? "Paused goal"
            : record.detail.status === "active"
              ? "Activated goal"
              : null;
    if (event)
      entries.push({ id: record.id, at: record.at, kind: "goal", title: goal.title, goal, event });
  }
  return entries.sort((a, b) => b.at.localeCompare(a.at));
}
