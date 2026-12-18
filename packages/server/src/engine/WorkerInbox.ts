import type {
  Action,
  ActionId,
  DismissExtraction,
  DismissExtractions,
  EnvironmentId,
  FleetEvent,
  FleetEventId,
  GoalCheckId,
  IsoDateTime,
  PendingReportCursor,
  ProjectId,
  ReportItemDecision,
  ReportItemPrerequisiteState,
  ReportItemPrerequisiteStatus,
  ReportItemSelection,
  RunId,
  SpaceId,
  ThreadAssignment,
  ThreadId,
  WakeId,
  WakeRecord,
  WorkerApprovalSource,
} from "@echo/contracts";
import {
  EchoRpcError,
  isProjectPicker,
  isTargetGuidance,
  PENDING_REPORT_PAGE_SIZE,
  reportDecisionContext,
  workerRecoveryCopy,
  workerThreadTitle,
} from "@echo/contracts";
import { canonicalJson, sha256Hex } from "../recordIdentity.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { epochMillis, isoAt, nowIso } from "../time.ts";
import { redactCredentials } from "../redaction.ts";
import { cutUtf16Safe } from "../mcp/mcpResponseBudget.ts";
import { eventById } from "./WorkerJobs.ts";
import type { WorkerJob, WorkerJobs } from "./WorkerJobs.ts";
import type { analyzeEvidence } from "./WorkerAnalysis.ts";
import {
  itemKey,
  type ReportItem,
  type ReportItemWaitTarget,
  parseWorkerReport,
  proseLines,
} from "./WorkerReport.ts";
import {
  extendProseDecisionSource,
  mergeProseDecisionSource,
  proseDecisionContextFromLines,
  stripReportFences,
} from "./WorkerProseContext.ts";
import { workerProgress } from "./WorkerProgress.ts";
import {
  readRecovery,
  recordRecovery,
  recoveryVersion,
  type RecoveryMember,
} from "./WorkerRecovery.ts";
import {
  type AssistanceStatusReport,
  isAssistanceViewDiagnostic,
  isSupervisedAssistanceThread,
} from "./assistanceDiagnostics.ts";
import { routeWorkerDecisions } from "./WorkerDecisions.ts";
import { RootRoutes, type RouteOptions } from "./RootRoutes.ts";
import { decisionState } from "./WorkerDependencies.ts";
import { workerApprovalTask } from "./WorkerApproval.ts";
import {
  canManageReportDecision,
  canRestartReportItem,
  checkReportStop,
  isActionThreadCurrentInSpace,
  reportStopHistory,
} from "./ReportDecision.ts";
import { correctCandidates } from "./WorkerCorrections.ts";
import {
  correctionCandidates,
  extractionOperations,
  extractionReviews,
  recoveryPreview,
} from "./WorkerExtraction.ts";
import { resolveServerActionLocale } from "./conversationLocale.ts";
import type { WakeDispatcher } from "./WakeDispatcher.ts";
import {
  appendWaitReview,
  checkItemWaitChurn,
  evaluateRunWait,
  resolveWaitTarget,
  resolvedWaitRunId,
  sameWaitTarget,
  visibleWaitDisposition,
  type RunWaitInput,
} from "./WorkerWaits.ts";

export interface AssistanceStatusCheck {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly assignmentRevision: number;
  readonly status: AssistanceStatusReport;
}

interface ResultRow {
  id: FleetEventId;
  space_id: SpaceId;
  environment_id: EnvironmentId;
  thread_id: ThreadId;
  run_id: RunId;
  received_at: IsoDateTime;
  revision: number;
  source_event_id: string;
  progress: number;
  delivered_progress: number;
  assignment_revision: number;
  report_json: string;
  items_json: string;
  wake_id: WakeId | null;
  attempts: number;
  handled_at: IsoDateTime | null;
}
type Report = ReturnType<typeof parseWorkerReport>["report"] & {
  title: string;
  checkIds: GoalCheckId[];
  captured: boolean;
  checks?: Record<string, string>;
  analysis?: string;
  analysisCoverage?: Awaited<ReturnType<typeof analyzeEvidence>>["coverage"];
  corrections?: Array<ReturnType<typeof correctCandidates>["correction"] & { revision: number }>;
  coverage?: string;
  projectId?: string | null;
  nativeStatus?: string;
  digest?: string;
  sourceRevision?: number;
  completedAt?: string;
  hasProgress?: boolean;
};
const itemsOf = (row: ResultRow) => JSON.parse(row.items_json) as ReportItem[];
const reportOf = (row: ResultRow) => JSON.parse(row.report_json) as Report;
// This only settles the parser's housekeeping marker. A partial result, a
// missing analysis, a Goal check or an actual observation needs its own review.
const completeForReview = (report: Report) =>
  report.nativeStatus === "completed" &&
  (report.outcome === "completed" || report.outcome === "unverified") &&
  report.coverage === "complete" &&
  !report.truncated &&
  !report.inconsistent &&
  (report.analysis === "complete" || report.analysis === "not_required") &&
  report.checkIds.length === 0;
const isReviewMarker = (item: ReportItem) =>
  item.id === "review" && item.kind === "review" && !item.origin && !item.suggestedKind;
const workerReply = ({ payload }: FleetEvent) =>
  String(payload.latestReply || payload.failure || "");
const inferredPrerequisites = (items: ReportItem[]) =>
  items
    .filter(
      (item) =>
        (item.kind === "decision" || item.kind === "blocker") &&
        item.disposition?.kind !== "extraction_error",
    )
    .map((item) => item.id);
const itemIdentity = (item: ReportItem) => JSON.stringify([item.id, item.kind, item.text]);
const linkedDecisions = (items: ReportItem[]) =>
  new Set(
    items.flatMap(({ disposition }) =>
      (disposition?.kind === "action" || disposition?.kind === "blocked") && disposition.reference
        ? [disposition.reference as ActionId]
        : [],
    ),
  );
const isPending = (item: ReportItem) =>
  !item.disposition ||
  (item.disposition.kind === "deferred" && Date.parse(item.disposition.until!) <= epochMillis());
const needsAnalysis = (item: ReportItem) =>
  item.id === "review" ||
  (item.kind === "review" && item.origin === "analysis") ||
  (item.kind === "task" && /\b(?:after|once|until|après|ensuite)\b/iu.test(item.text));

function blockedDecisionError(decision: Action, taskReason?: string) {
  const subject = taskReason === undefined ? "A prerequisite for this task" : "This task";
  const path = `/echo/actions/${encodeURIComponent(decision.id)}`;
  const status = decision.status === "snoozed" ? "snoozed" : "open";
  // For a dependency, name only the authorized decision, without copying
  // the reasons or text of any intervening report items.
  const reason = cutUtf16Safe(redactCredentials(taskReason ?? decision.ask).trim(), 300);
  const detail = reason ? `: ${/[.!?…]$/u.test(reason) ? reason : `${reason}.`}` : ".";
  return new Error(
    `${subject} is blocked on ${status} decision ${decision.id} (${path})${detail} Open ${path} or wait for the decision instead of creating a duplicate request.`,
  );
}

function compactEvent(row: ResultRow): FleetEvent {
  const report = reportOf(row);
  return {
    id: row.id,
    type: "run_settled",
    environmentId: row.environment_id,
    threadId: row.thread_id,
    runId: row.run_id,
    dedupeKey: row.id,
    observedAt: row.received_at,
    processedAt: null,
    payload: {
      spaceId: row.space_id,
      assignmentRevision: row.assignment_revision,
      status: report.outcome === "failed" ? "failed" : "completed",
      threadTitle: report.title,
    },
  };
}

// An accepted notification is a delivery receipt only. Each run keeps its own
// obligations, ownership generation and retry count across rotations and restarts.
export class WorkerInbox {
  private readonly store: OrchestrationStore;
  private readonly dispatcher: WakeDispatcher;
  readonly routes: RootRoutes;
  constructor(store: OrchestrationStore, dispatcher: WakeDispatcher) {
    this.routes = new RootRoutes(store, dispatcher);
    this.store = store;
    this.dispatcher = dispatcher;
  }
  private get db() {
    return this.store.database.db;
  }

  private owns(row: ResultRow, purpose: "access" | "recovery" = "access") {
    const owner = this.store.getThreadAssignment(row.environment_id, row.thread_id);
    return (
      !!owner &&
      owner.spaceId === row.space_id &&
      owner.revision === row.assignment_revision &&
      this.store.workerCapture.ownsReport(
        owner,
        row.run_id,
        (reportOf(row).projectId ?? undefined) as ProjectId | undefined,
        purpose,
      )
    );
  }

  private ownsSource(row: ResultRow) {
    return this.store.canAccessWorkerResult(
      row.environment_id,
      row.thread_id,
      row.space_id,
      row.assignment_revision,
      row.run_id,
    );
  }

  private row(spaceId: SpaceId, id: string) {
    const row = this.db
      .prepare("SELECT * FROM worker_result WHERE space_id=? AND id=?")
      .get(spaceId, id) as unknown as ResultRow | undefined;
    return row && this.owns(row) ? row : null;
  }

  private resetFollowUps(environmentId: EnvironmentId, threadId: ThreadId, spaceId: SpaceId) {
    const managed = this.store.getManagedThread(environmentId, threadId);
    if (managed?.managed && managed.spaceId === spaceId && managed.autoFollowUps > 0) {
      this.store.upsertManagedThread("system:worker_report", { ...managed, autoFollowUps: 0 });
    }
  }

  private recordProgress(owner: ThreadAssignment, report: Report) {
    const { environmentId, threadId, spaceId, revision } = owner;
    if (!spaceId) return;
    const fresh = new Set(workerProgress(report));
    if (!fresh.size) return;
    // Compare recent substantive reports for this assignment. Blockers and
    // retries cannot push the last real result out of the comparison window.
    // Older reports have no flag, so evaluate them using the same rules.
    const history = this.db
      .prepare(`SELECT report_json FROM worker_result WHERE environment_id=? AND thread_id=?
        AND space_id=? AND assignment_revision=?
        AND coalesce(json_extract(report_json,'$.hasProgress'),1)=1
        ORDER BY rowid DESC LIMIT 8`)
      .iterate(environmentId, threadId, spaceId, revision);
    for (const row of history) {
      for (const claim of workerProgress(JSON.parse(String(row.report_json)) as Report)) {
        fresh.delete(claim);
      }
      if (!fresh.size) return;
    }
    report.hasProgress = true;
    this.resetFollowUps(environmentId, threadId, spaceId);
  }

  // A recapture can complete the explanation after someone has already answered
  // the prompt. Its stable item ID keeps the dependency edges, but the original
  // answer must never be attributed to context the person did not see.
  private reviewChangedQuestions(
    row: ResultRow,
    prior: Report,
    current: ReturnType<typeof parseWorkerReport>,
    items: ReportItem[],
  ) {
    const sources = current.report.proseSource?.items;
    if (prior.structured || !sources) return;
    const changed = new Set<string>();
    const expired = new Set<string>();
    for (const item of items) {
      const next = sources[item.id];
      const link = item.disposition;
      if (
        item.kind !== "decision" ||
        (item.origin !== "prose" && item.origin !== "analysis") ||
        !next ||
        next.digest === prior.proseSource?.items?.[item.id]?.digest ||
        link?.kind !== "action" ||
        !link.reference
      )
        continue;
      const action = this.store.actions.getAction(link.reference as ActionId);
      if (
        action?.source !== "engine" ||
        action.kind !== "input" ||
        !action.dedupeKey.startsWith("report-question:")
      )
        continue;
      changed.add(item.id);
      // Only retire a pending form owned by this report. A replay may point
      // to another run whose question and answer are still valid.
      if (
        action.sourceRef === row.id &&
        action.spaceId === row.space_id &&
        action.environmentId === row.environment_id &&
        action.threadId === row.thread_id &&
        (action.status === "open" || action.status === "snoozed")
      ) {
        this.store.actions.updateAction("system:worker_report", {
          ...action,
          status: "expired",
          snoozedUntil: null,
          resolvedAt: nowIso(),
        });
        expired.add(action.id);
      }
    }
    for (const [index, item] of items.entries()) {
      if (
        item.kind === "decision" &&
        (changed.has(item.id) || expired.has(item.disposition?.reference ?? ""))
      ) {
        const { disposition: _, ...pending } = item;
        const fresh = current.items.find((candidate) => candidate.id === item.id);
        items[index] = { ...pending, ...fresh, kind: "review", suggestedKind: "decision" };
      }
    }
  }

  capture(spaceId: SpaceId, event: FleetEvent, title: string) {
    const { environmentId, threadId, runId } = event;
    if (
      !threadId ||
      !runId ||
      event.type !== "run_settled" ||
      !this.store.isCurrentFleetEvent(event)
    )
      return;
    const owner = this.store.getThreadAssignment(environmentId, threadId);
    if (!owner || owner.spaceId !== spaceId || this.store.getSpace(spaceId)?.status !== "active")
      return;
    const p = event.payload;
    const stopped = p.status === "cancelled" || p.stopActor === "user";
    const reply = workerReply(event);
    const digest = String(
      p.sourceDigest ??
        sha256Hex(JSON.stringify([p.status, reply, p.nativeOutput, p.captureState])),
    );
    const previous = this.db
      .prepare("SELECT * FROM worker_result WHERE environment_id=? AND thread_id=? AND run_id=?")
      .get(environmentId, threadId, runId) as unknown as ResultRow | undefined;
    const prior = previous && reportOf(previous);
    if (
      previous &&
      (!this.ownsSource(previous) ||
        (prior?.digest === digest && prior?.coverage === (p.captureState ?? prior?.coverage)) ||
        (prior?.captured && !reply && !p.nativeOutput) ||
        (typeof p.sourceRevision === "number" &&
          prior?.sourceRevision != null &&
          p.sourceRevision <= prior.sourceRevision))
    )
      return;
    const id = previous?.id ?? event.id;
    const { report, items } = parseWorkerReport(
      reply,
      String(p.status),
      p.replyTruncated === true || p.captureState === "truncated",
      p.nativeOutput,
    );
    const checkIds =
      prior?.checkIds ??
      this.store.goals.listOwnedWorkLinks(environmentId, threadId).map((l) => l.checkId);
    const coverage = String(
      p.captureState ??
        (report.truncated ? "truncated" : reply || p.nativeOutput ? "complete" : "missing"),
    );
    const needsAnalysis = !stopped && report.analysisRequired;
    const details: Report = {
      ...report,
      ...(prior?.decisionDetails
        ? {
            decisionDetails: { ...report.decisionDetails, ...prior.decisionDetails },
          }
        : {}),
      ...(!report.structured && prior?.proseSource && report.proseSource
        ? {
            proseSource: mergeProseDecisionSource(prior.proseSource, report.proseSource),
          }
        : {}),
      digest,
      hasProgress: prior?.hasProgress ?? false,
      coverage,
      nativeStatus: String(p.nativeStatus ?? p.status),
      completedAt: typeof p.completedAt === "string" ? p.completedAt : event.observedAt,
      sourceRevision: Number(p.sourceRevision ?? 0),
      title: cutUtf16Safe(redactCredentials(workerThreadTitle(title, threadId) ?? "Worker"), 120),
      checkIds,
      captured: !!reply || p.nativeOutput != null,
      analysis: needsAnalysis ? "pending" : "not_required",
      projectId: typeof p.projectId === "string" ? p.projectId : null,
      checks:
        prior?.checks ?? Object.fromEntries(checkIds.map((cid) => [cid, this.checkDigest(cid)])),
    };
    const releasedWaitIds: string[] = [];
    this.store.atomic(() => {
      if (
        !details.hasProgress &&
        !stopped &&
        p.status === "completed" &&
        !p.nativeOutputPending &&
        (coverage === "complete" || report.structured)
      )
        this.recordProgress(owner, details);
      const old = previous ? itemsOf(previous) : [];
      const merged: ReportItem[] = old.filter((i) => i.id !== "review");
      for (const item of items) {
        const index = merged.findIndex(
          (i) =>
            i.id === item.id ||
            (item.origin === "prose" && itemKey(i.kind, i.text) === itemKey(item.kind, item.text)),
        );
        if (index < 0) merged.push(item);
      }
      if (previous && prior)
        this.reviewChangedQuestions(previous, prior, { report, items }, merged);
      const mapped = stopped
        ? merged
        : routeWorkerDecisions(this.store, spaceId, environmentId, threadId, details, id, merged);
      if (previous) this.history(previous);
      this.store.commit(
        "system:worker_report",
        "worker.reported",
        "worker_result",
        id,
        { spaceId, environmentId, threadId, runId, count: mapped.length },
        () => {
          this.db
            .prepare(`INSERT INTO worker_result (id,space_id,environment_id,thread_id,run_id,assignment_revision,received_at,report_json,items_json,source_event_id,handled_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET report_json=excluded.report_json,items_json=excluded.items_json,
          revision=revision+1,source_event_id=excluded.source_event_id,wake_id=NULL,attempts=0,handled_at=excluded.handled_at`)
            .run(
              id,
              spaceId,
              environmentId,
              threadId,
              runId,
              owner.revision,
              event.observedAt,
              JSON.stringify(details),
              JSON.stringify(mapped),
              event.id,
              stopped ? nowIso() : null,
            );
        },
      );
      if (needsAnalysis) this.jobs?.enqueue("analysis", event, spaceId, owner.revision);
      releasedWaitIds.push(...this.reconcileRunWaitsFor(spaceId, id));
    });
    if (!stopped) this.schedule(this.row(spaceId, id)!);
    for (const releasedId of releasedWaitIds) {
      const refreshed = this.row(spaceId, releasedId);
      if (refreshed && !refreshed.handled_at && this.actionable(refreshed).length)
        this.schedule(refreshed);
    }
  }

  jobs?: WorkerJobs;

  private checkDigest(id: GoalCheckId) {
    const check = this.store.goals.getCheck(id);
    return sha256Hex(
      JSON.stringify(
        check && [
          check.id,
          check.goalId,
          check.text,
          check.decider,
          check.status,
          check.heldOpen,
          check.verifierKind,
          check.verifierConfig,
          ...(check.verifierApprovalDigest ? [check.verifierApprovalDigest] : []),
        ],
      ),
    );
  }
  private history(row: ResultRow) {
    this.db
      .prepare(
        "INSERT INTO worker_item_history(result_id,revision,items_json,source_event_id,at) VALUES (?,?,?,?,?)",
      )
      .run(row.id, row.revision, row.items_json, row.source_event_id, nowIso());
  }
  verificationCurrent(job: WorkerJob, checkId: GoalCheckId) {
    return !!this.verificationRow(job, checkId, false);
  }

  private verificationRow(
    job: WorkerJob,
    checkId: GoalCheckId,
    afterProof: boolean,
  ): ResultRow | null {
    const check = this.store.goals.getCheck(checkId);
    if (check?.status !== "active") return null;
    const goal = this.store.goals.getGoal(check.goalId);
    if (goal?.status !== "active" && !(afterProof && check.met && goal?.status === "achieved"))
      return null;
    const row = this.db
      .prepare(
        "SELECT * FROM worker_result WHERE source_event_id=? AND space_id=? AND assignment_revision=?",
      )
      .get(job.source_id, job.space_id, job.owner_revision) as unknown as ResultRow | undefined;
    if (
      !row ||
      !this.ownsSource(row) ||
      reportOf(row).checks?.[checkId] !== this.checkDigest(checkId) ||
      !this.store.goals
        .listOwnedWorkLinks(row.environment_id, row.thread_id)
        .some((link) => link.checkId === checkId)
    )
      return null;
    return row;
  }
  verificationResult(
    job: WorkerJob,
    results: readonly import("../proof/CheckVerifier.ts").VerificationResult[],
  ) {
    for (const result of results) {
      if (!result.verified || result.skippedReason) continue;
      const row = this.verificationRow(job, result.checkId, true);
      if (!row) continue;
      const check = this.store.goals.getCheck(result.checkId);
      if (
        !check?.met ||
        check.proofKind !== "verifier" ||
        !check.proofAt ||
        check.proofText !== result.proofText
      )
        continue;
      this.db
        .prepare(
          "INSERT OR REPLACE INTO worker_check_proof(source_id,check_id,digest,proof_at) VALUES (?,?,?,?)",
        )
        .run(job.source_id, result.checkId, this.checkDigest(result.checkId), check.proofAt);
      if (result.newlyMet) this.resetFollowUps(row.environment_id, row.thread_id, row.space_id);
    }
  }

  analysisResult(
    job: WorkerJob,
    event: FleetEvent,
    result?: Awaited<ReturnType<typeof analyzeEvidence>>,
    unavailable = false,
  ) {
    const row = this.db
      .prepare("SELECT * FROM worker_result WHERE source_event_id=?")
      .get(job.source_id) as unknown as ResultRow | undefined;
    if (
      !row ||
      row.space_id !== job.space_id ||
      row.assignment_revision !== job.owner_revision ||
      event.id !== row.source_event_id ||
      !this.ownsSource(row)
    )
      return;
    const report = reportOf(row);
    const items = itemsOf(row);
    const additional: ReportItem[] = [];
    for (const entry of result?.items ?? []) {
      const matched = items.findIndex(
        (i) =>
          i.id === entry.id ||
          (!entry.options?.length && itemKey(i.kind, i.text) === itemKey(entry.kind, entry.text)),
      );
      if (matched >= 0) {
        const existing = items[matched]!;
        if (existing.kind === "review" && entry.suggestedKind && !existing.disposition)
          items[matched] = { ...existing, suggestedKind: entry.suggestedKind };
        if (existing.kind === "task" && entry.dependsOn?.length)
          items[matched] = {
            ...existing,
            dependsOn: [...new Set([...(existing.dependsOn ?? []), ...entry.dependsOn])],
          };
        continue;
      }
      // Reanalysis of the same complete source can downgrade a previously
      // dismissed task to an observation. A change of label alone supplies
      // no new evidence. New captures, decisions and specific hints survive.
      if (
        report.analysis === "complete" &&
        entry.kind === "review" &&
        entry.origin === "analysis" &&
        entry.offset !== undefined &&
        !entry.suggestedKind &&
        items.some(
          (item) =>
            item.disposition?.kind === "extraction_error" &&
            item.offset === entry.offset &&
            item.text === entry.text,
        )
      )
        continue;
      additional.push(entry);
    }
    let routingReport = report;
    if (!report.structured && additional.some((i) => i.kind === "decision" && !i.disposition)) {
      const rawReply = workerReply(event);
      const prose = stripReportFences(redactCredentials(cutUtf16Safe(rawReply, 64_000)));
      const allDecisions = [...items, ...additional].filter(
        (i) => i.kind === "decision" && (i.origin === "prose" || i.origin === "analysis"),
      );
      const updated = proseDecisionContextFromLines(
        prose,
        proseLines(prose),
        allDecisions,
        report.truncated || rawReply.length > 64_000,
      );
      routingReport = {
        ...report,
        ...(updated.actionContext !== undefined ? { actionContext: updated.actionContext } : {}),
        proseSource: extendProseDecisionSource(report.proseSource, updated.proseSource),
      };
    }
    const decisionIds = inferredPrerequisites([...items, ...additional]);
    items.push(
      ...routeWorkerDecisions(
        this.store,
        row.space_id,
        row.environment_id,
        row.thread_id,
        routingReport,
        row.id,
        additional,
      ),
    );
    // A requirement extracted by the second pass can be a prerequisite of a
    // task already found by the deterministic parser, in either sentence order.
    if (decisionIds.length)
      for (const [index, item] of items.entries()) {
        if (
          item.kind === "task" &&
          (item.origin === "prose" || item.origin === "analysis") &&
          /\b(?:after|once|until|après|ensuite)\b/iu.test(item.text)
        )
          items[index] = {
            ...item,
            dependsOn: [...new Set([...(item.dependsOn ?? []), ...decisionIds])],
          };
      }
    const analysis =
      !result || unavailable ? "unavailable" : result.incomplete ? "incomplete" : "complete";
    const review = items.findIndex((item) => item.id === "review" && !item.disposition);
    if (review >= 0 && analysis === "complete" && report.analysis === "unavailable") {
      items[review] = {
        ...items[review]!,
        text: "Verify the result, check for missed decisions and account for further work.",
      };
    }
    if (review >= 0 && analysis !== "complete") {
      items[review] = {
        ...items[review]!,
        text:
          analysis === "unavailable"
            ? "Automated review was unavailable. Check the original evidence for missed decisions and next steps."
            : "Only part of this output was reviewed. Inspect the remaining evidence for missed decisions and next steps.",
      };
    }
    this.db
      .prepare(
        "UPDATE worker_job SET version=CASE WHEN error='attempts_exhausted' THEN COALESCE(version,?) ELSE ? END,cost=? WHERE kind=? AND source_id=?",
      )
      .run(
        result?.version ?? "local-2",
        result?.version ?? "local-2",
        result?.cost ?? 0,
        job.kind,
        job.source_id,
      );
    this.db.prepare("UPDATE worker_result SET report_json=? WHERE id=?").run(
      JSON.stringify({
        ...routingReport,
        analysis,
        ...(result?.coverage ? { analysisCoverage: result.coverage } : {}),
      }),
      row.id,
    );
    // Completing a previously unreviewable report gives the coordinator its
    // first opportunity. A wake sent before then cannot count as a missed one.
    const released =
      !this.awaitingAnalysis(row) && !itemsOf(row).some((i) => isPending(i) && !needsAnalysis(i));
    this.saveItems(row, items, released);
  }

  private schedule(row: ResultRow) {
    if (this.dispatcher.hasEvent(row.id) || !this.owns(row)) return;
    const report = reportOf(row);
    this.dispatcher.enqueueWake({
      spaceId: row.space_id,
      events: [compactEvent(row)],
      reason: row.attempts
        ? "Account for remaining items in the worker report."
        : 'Thread "' + report.title + '" settled (' + report.outcome + ")",
    });
  }

  read(spaceId: SpaceId, id: string) {
    const row = this.row(spaceId, id);
    if (!row) throw new Error("No worker report for this Space.");
    // The paged worker summary must stay small. Supporting facts are
    // sensitive, per-question data exposed via actionsWorkerContext only.
    const {
      decisionDetails: _decisionDetails,
      proseSource: _proseSource,
      ...report
    } = reportOf(row);
    const source = this.ownsSource(row);
    return {
      resultId: row.id,
      revision: row.revision,
      environmentId: row.environment_id,
      threadId: row.thread_id,
      runId: row.run_id,
      receivedAt: row.received_at,
      handledAt: row.handled_at,
      attempts: row.attempts,
      ...report,
      ...(!source ? { changes: [], verification: [], evidence: [] } : {}),
      items: itemsOf(row).map((item) =>
        item.disposition?.kind === "waiting"
          ? {
              ...item,
              disposition: visibleWaitDisposition(
                this.store,
                this.dispatcher,
                spaceId,
                item.disposition,
              ),
            }
          : item,
      ),
    };
  }

  summary(spaceId: SpaceId, id: string) {
    const row = this.row(spaceId, id);
    return row ? this.summaryFor(row) : null;
  }

  wakeSummary(spaceId: SpaceId, id: string) {
    const row = this.row(spaceId, id);
    if (!row) return null;
    const report = reportOf(row);
    const pending = this.actionable(row);
    const restarted = pending.filter((item) => item.userDecisions?.at(-1)?.operation === "restart");
    const priority = (item: ReportItem) =>
      item.kind === "decision" || item.kind === "blocker" ? 0 : item.kind === "task" ? 1 : 2;
    pending.sort((a, b) => priority(a) - priority(b));
    const base =
      row.attempts || itemsOf(row).some((item) => item.userDecisions?.length)
        ? {
            resultId: row.id,
            revision: row.revision,
            analysis: report.analysis,
            coverage: report.coverage,
            retry: true,
          }
        : this.summaryFor(row);
    return {
      ...base,
      ...(restarted.length
        ? {
            restartedCount: restarted.length,
            restartedItemIds: restarted.slice(0, 32).map((item) => item.id),
          }
        : {}),
      outstanding: pending.slice(0, 32).map((i) => i.id),
      remaining: pending.length,
      next: pending
        .slice(0, 3)
        .map((i) => ({ id: i.id, kind: i.kind, text: cutUtf16Safe(i.text, 120) })),
    };
  }

  eligible(spaceId: SpaceId, id: string) {
    const row = this.db.prepare("SELECT * FROM worker_result WHERE id=?").get(id) as unknown as
      | ResultRow
      | undefined;
    return (
      !row ||
      (row.space_id === spaceId &&
        this.owns(row) &&
        !row.handled_at &&
        // Keep the initial settlement notification, even during analysis.
        ((!row.wake_id && !itemsOf(row).some((i) => i.disposition?.kind === "waiting")) ||
          this.actionable(row).length > 0))
    );
  }

  private summaryFor(row: ResultRow) {
    const report = reportOf(row);
    const items = itemsOf(row);
    return {
      resultId: row.id,
      revision: row.revision,
      analysis: report.analysis,
      coverage: report.coverage,
      outcome: report.outcome,
      summary: cutUtf16Safe(report.summary, 360),
      truncated: report.truncated,
      checkIds: report.checkIds.slice(0, 3),
      outstanding: items.filter(isPending).map((i) => i.id),
      decisions: [...linkedDecisions(items)].slice(0, 4),
      next: items
        .filter(isPending)
        .slice(0, 3)
        .map((i) => ({ id: i.id, kind: i.kind, text: cutUtf16Safe(i.text, 120) })),
    };
  }

  pendingCount(spaceId: SpaceId | null) {
    return Number(
      this.db
        .prepare(`SELECT count(*) AS n FROM worker_result r
      JOIN space s ON s.id=r.space_id AND s.status='active'
      JOIN thread_assignment t ON t.environment_id=r.environment_id AND t.thread_id=r.thread_id
        AND t.space_id=r.space_id AND t.revision=r.assignment_revision
      WHERE r.handled_at IS NULL AND (? IS NULL OR r.space_id=?)`)
        .get(spaceId, spaceId)?.n,
    );
  }

  // Resolve current ownership before LIMIT. Archived Spaces and reassigned runs
  // must neither leak into Root nor push a live Space's recent reports off the page.
  private rows(
    spaceId: SpaceId | null,
    limit: number,
    id?: string,
    matches?: (row: ResultRow) => boolean,
    pending?: { readonly before: PendingReportCursor | undefined },
  ) {
    const query = `SELECT r.* FROM worker_result r
      JOIN space s ON s.id=r.space_id AND s.status='active'
      JOIN thread_assignment t ON t.environment_id=r.environment_id AND t.thread_id=r.thread_id
        AND t.space_id=r.space_id AND t.revision=r.assignment_revision`;
    // Eligibility and handled_at can change between reads. Seek by immutable
    // values so that removing a result (even the boundary) cannot shift the next page.
    const before = pending?.before;
    const rows = pending
      ? this.db
          .prepare(`${query} WHERE r.space_id=?
          ${before ? "AND (r.received_at,r.id)<(?,?)" : ""}
          ORDER BY r.received_at DESC,r.id DESC`)
          .iterate(spaceId, ...(before ? [before.receivedAt, before.resultId] : []))
      : this.db
          .prepare(`${query} WHERE (? IS NULL OR r.space_id=?) AND (? IS NULL OR r.id=?)
        ORDER BY r.handled_at IS NULL DESC, r.received_at DESC, r.rowid DESC`)
          .iterate(spaceId, spaceId, id ?? null, id ?? null);
    const results: ResultRow[] = [];
    for (const raw of rows) {
      const row = raw as unknown as ResultRow;
      if ((!matches || matches(row)) && this.owns(row)) results.push(row);
      if (results.length >= limit) break;
    }
    return results;
  }

  evidence(spaceId: SpaceId, id: string) {
    const row = this.row(spaceId, id);
    if (!row) throw new Error("Report unavailable for this Space.");
    const event = eventById(this.store, row.source_event_id);
    if (!event || event.runId !== row.run_id || !this.ownsSource(row))
      throw new Error("Evidence is no longer available.");
    return redactCredentials(workerReply(event));
  }

  correct(
    spaceId: SpaceId,
    id: string,
    revision: unknown,
    reason: string,
    candidates: unknown,
    replaceIds: unknown = [],
  ) {
    const row = this.row(spaceId, id);
    if (!row || row.revision !== revision || row.handled_at)
      throw new Error("Read the current pending report before correcting its items.");
    const report = reportOf(row);
    const current = itemsOf(row);
    if (this.awaitingAnalysis(row) || !current.some((i) => i.id === "review" && isPending(i)))
      throw new Error("Wait for analysis and correct an open review only.");
    const event = eventById(this.store, row.source_event_id);
    if (!event || !this.store.isCurrentFleetEvent(event))
      throw new Error("The source changed. Read the current report.");
    const evidence = this.evidence(spaceId, id);
    const { keep, added, correction } = correctCandidates(
      evidence,
      current,
      candidates,
      replaceIds,
      reason,
    );
    if (keep.length + added.length > 256)
      throw new Error("The report is too large to extend. Request a scoped review.");
    let routingReport = report;
    if (!report.structured && added.some((i) => i.kind === "decision" && !i.disposition)) {
      const prose = stripReportFences(evidence);
      const allDecisions = [...keep, ...added].filter(
        (i) => i.kind === "decision" && (i.origin === "prose" || i.origin === "analysis"),
      );
      const updated = proseDecisionContextFromLines(
        prose,
        proseLines(prose),
        allDecisions,
        report.truncated || evidence.length > 64_000,
      );
      routingReport = {
        ...report,
        ...(updated.actionContext !== undefined ? { actionContext: updated.actionContext } : {}),
        proseSource: extendProseDecisionSource(report.proseSource, updated.proseSource),
      };
    }
    const decisionIds = inferredPrerequisites([...keep, ...added]);
    return this.store.atomic(() => {
      const items = [
        ...keep,
        ...routeWorkerDecisions(
          this.store,
          spaceId,
          row.environment_id,
          row.thread_id,
          routingReport,
          id,
          added,
          true,
        ),
      ].map((item) =>
        !item.disposition &&
        item.kind === "task" &&
        decisionIds.length &&
        (item.origin === "prose" || item.origin === "analysis") &&
        /\b(?:after|once|until|après|ensuite)\b/iu.test(item.text)
          ? { ...item, dependsOn: [...new Set([...(item.dependsOn ?? []), ...decisionIds])] }
          : item,
      );
      this.db.prepare("UPDATE worker_result SET report_json=? WHERE id=? AND revision=?").run(
        JSON.stringify({
          ...routingReport,
          corrections: [...(report.corrections ?? []), { ...correction, revision }],
        }),
        id,
        revision,
      );
      this.saveItems(row, items);
      return {
        resultId: id,
        revision: revision + 1,
        added: correction.added,
        replaced: correction.replaced,
      };
    });
  }

  private reviewExtractions(
    row: ResultRow,
    items: ReportItem[],
    mode: "single" | "group" = "single",
  ) {
    if (reportOf(row).analysis === "pending" || this.awaitingAnalysis(row) || !this.ownsSource(row))
      return null;
    const event = eventById(this.store, row.source_event_id);
    if (
      !event ||
      event.runId !== row.run_id ||
      event.environmentId !== row.environment_id ||
      event.threadId !== row.thread_id ||
      !this.store.isCurrentFleetEvent(event)
    )
      return null;
    // An operation can be created without changing the report revision.
    // Even a failed attempt belongs to execution history.
    const operations = extractionOperations(this.store, row, (id) =>
      this.accessiblePendingDecision(row.space_id, id),
    );
    // A group takes ownership before confirmation. Keep recheckable launches
    // on their existing Actions until the user explicitly dismisses one task.
    if (mode === "group") {
      for (const id of this.store.pendingLaunchCheckItems(
        row.space_id,
        row.id,
        row.assignment_revision,
        row.run_id,
      )) {
        if (!operations.has(id)) operations.set(id, null);
      }
    }
    return extractionReviews(
      redactCredentials(workerReply(event)),
      items,
      operations,
      row.handled_at !== null,
      (item) => this.pendingRecovery(row.space_id, item.disposition) !== null,
    );
  }

  /** Used by the Space Orchestrator only to queue a review. All actual
   * corrections go through the authenticated report-control transaction. */
  proposeExtractionCorrections(spaceId: SpaceId, input: unknown) {
    const candidates = correctionCandidates(input);
    const proposals = new Map<string, Map<string, string>>();
    const rows: ResultRow[] = [];
    const excluded: { index: number; reason: string }[] = [];
    const existing = new Set<ActionId>();
    let suggested = 0;
    for (const id of new Set(candidates.map((item) => item.resultId))) {
      const row = this.row(spaceId, id);
      const items = row ? itemsOf(row) : [];
      const reviews = row && this.reviewExtractions(row, items, "group");
      const reasons = new Map<string, string>();
      candidates.forEach((candidate, index) => {
        if (candidate.resultId !== id) return;
        const { itemId, revision, reason } = candidate;
        const review = reviews?.get(itemId);
        const item = items.find((value) => value.id === itemId);
        if (!row || !review || !item || row.revision !== revision || review.blockedBy) {
          excluded.push({
            index,
            reason:
              row && row.revision === revision && review
                ? (review.blockedBy ?? "unavailable")
                : "changed_or_unavailable",
          });
          return;
        }
        const recovery = this.pendingRecovery(spaceId, item.disposition);
        if (recovery) existing.add(recovery);
        if (recovery && item.disposition?.proposedCorrection) return;
        reasons.set(itemId, cutUtf16Safe(redactCredentials(reason), 500));
        suggested++;
      });
      if (row && reasons.size) {
        proposals.set(id, reasons);
        rows.push(row);
      }
    }
    if (existing.size > 1)
      throw new Error("Review these items in their existing separate Actions.");
    const prior = [...existing][0];
    const actionId = rows.length
      ? this.groupRecovery(spaceId, rows, undefined, proposals, prior)
      : prior;
    return {
      ...(actionId ? { actionId, path: `/echo/actions/${encodeURIComponent(actionId)}` } : {}),
      suggested,
      alreadyPending: candidates.length - suggested - excluded.length,
      excluded,
      corrected: 0,
    };
  }

  /** Recheck the entire selection before writing any part of it. One
   * per-item audit record and revision are retained, even for one click. */
  dismissExtractions(actor: string, input: DismissExtractions) {
    const { spaceId, actionId } = input;
    const action = this.store.actions.getAction(actionId);
    const conflict = (reason: string): never => {
      throw new EchoRpcError({ code: "conflict", reason });
    };
    if (
      !input.confirmed ||
      !action ||
      action.status !== "open" ||
      action.spaceId !== spaceId ||
      action.source !== "engine" ||
      !action.dedupeKey.startsWith("worker-recovery:") ||
      recoveryVersion(action, this.recoveryMembers(action)) !== input.recoveryVersion
    )
      return conflict("The reports, revision or access changed. Review the current list.");
    const selections = new Map<string, DismissExtraction[]>();
    for (const entry of input.items) {
      const group = selections.get(entry.resultId) ?? [];
      if (group.some((candidate) => candidate.itemId === entry.itemId))
        return conflict("Select each extraction once.");
      group.push({ ...entry, spaceId, confirmed: true });
      selections.set(entry.resultId, group);
    }
    for (const [resultId, group] of selections) {
      const row = this.row(spaceId, resultId);
      if (!row) return conflict("An original report is no longer available.");
      const items = itemsOf(row);
      const reviews = this.reviewExtractions(row, items, "group");
      for (const entry of group) {
        const item = items.find((value) => value.id === entry.itemId);
        const review = reviews?.get(entry.itemId);
        if (
          !review ||
          row.revision !== entry.revision ||
          row.assignment_revision !== entry.assignmentRevision ||
          this.pendingRecovery(spaceId, item?.disposition) !== actionId
        )
          return conflict("The item or its source changed. Review the current list.");
        if (review.blockedBy)
          return conflict(`This extraction now needs separate review (${review.blockedBy}).`);
      }
    }
    for (const group of selections.values())
      group.forEach((entry, index) =>
        this.dismissExtraction(actor, { ...entry, revision: entry.revision + index }, false),
      );
    this.refreshRecovery(spaceId, actionId);
    return { corrected: input.items.length };
  }

  /** Called only in the authenticated report-control transaction. */
  dismissExtraction(actor: string, input: DismissExtraction, refresh = true) {
    const { spaceId, resultId, revision, assignmentRevision, itemId } = input;
    const row = this.row(spaceId, resultId);
    const items = row ? itemsOf(row) : [];
    const review =
      row && row.revision === revision && row.assignment_revision === assignmentRevision
        ? this.reviewExtractions(row, items)?.get(itemId)
        : null;
    if (!row || !review || review.blockedBy || !input.confirmed)
      throw new EchoRpcError({
        code: "conflict",
        reason: "This item changed or needs separate review. Reopen the current report.",
      });
    const disposition = {
      kind: "extraction_error" as const,
      reason: cutUtf16Safe(redactCredentials(input.reason.trim()), 500),
      at: nowIso(),
    };
    const recovery = this.pendingRecovery(spaceId, items.find((i) => i.id === itemId)?.disposition);
    const updated = items.map((item) => (item.id === itemId ? { ...item, disposition } : item));
    const marker = updated.findIndex(isReviewMarker);
    const previous = updated[marker]?.disposition;
    if (
      marker >= 0 &&
      (!previous || (recovery && previous.kind === "action" && previous.reference === recovery)) &&
      completeForReview(reportOf(row)) &&
      updated.every(
        (item, index) => index === marker || item.disposition?.kind === "extraction_error",
      )
    ) {
      updated[marker] = {
        ...updated[marker]!,
        disposition: {
          kind: "handled",
          reason: "All extracted items were individually dismissed as extraction errors.",
          at: disposition.at,
        },
      };
    }
    // Keep sibling attempts, wake receipts and all dependency edges intact.
    this.saveItems(row, updated, false, { actor, extraction: itemId });
    if (recovery && refresh) this.refreshRecovery(spaceId, recovery);
    return { revision: revision + 1 };
  }

  private isDiagnosticBlocker(row: ResultRow, item: ReportItem) {
    return (
      item.kind === "blocker" &&
      isAssistanceViewDiagnostic(item.text, item.options) &&
      isSupervisedAssistanceThread(this.store, row.space_id, row.environment_id, row.thread_id)
    );
  }

  private prerequisiteState(
    row: ResultRow,
    item: ReportItem | undefined,
    treatUserStopAsStopped = false,
  ): ReportItemPrerequisiteStatus {
    if (!item) return "review";
    const outcome = item.disposition;
    if (
      !outcome ||
      outcome.kind === "deferred" ||
      outcome.kind === "blocked" ||
      outcome.kind === "waiting"
    )
      return "waiting";
    // A user stop is item-specific. Unselected dependants need review, and
    // must not be executed or silently closed by this prerequisite.
    if (outcome.kind === "stopped")
      return !treatUserStopAsStopped && item.userDecisions?.at(-1)?.operation === "stop"
        ? "review"
        : "stopped";
    // Reanalysis may later discover an edge to a dismissed extraction.
    if (outcome.kind === "extraction_error") return "review";
    // Only a verified, visible helper view can satisfy a display prerequisite.
    // General report review is still never proof that work was performed.
    if (outcome.kind === "handled" && this.isDiagnosticBlocker(row, item)) return "ready";
    if (outcome.kind === "action")
      return decisionState(this.store, row.space_id, outcome.reference, outcome.stepId ?? item.id);
    if (outcome.kind === "verification") {
      const check = this.store.goals.getCheck(outcome.reference as GoalCheckId);
      return check?.met &&
        check.status === "active" &&
        check.proofAt &&
        this.db
          .prepare(
            "SELECT 1 FROM worker_check_proof WHERE source_id=? AND check_id=? AND digest=? AND proof_at=?",
          )
          .get(row.source_event_id, check.id, this.checkDigest(check.id), check.proofAt)
        ? "ready"
        : "review";
    }
    if (outcome.kind === "delegated") {
      const child = this.db
        .prepare(
          "SELECT c.* FROM worker_command_receipt r JOIN worker_result c ON c.environment_id=r.environment_id AND c.thread_id=r.thread_id AND c.assignment_revision=r.assignment_revision AND c.run_id=r.run_id WHERE r.effect_id=? AND c.space_id=?",
        )
        .get(outcome.reference ?? "", row.space_id) as unknown as ResultRow | undefined;
      if (!child) return "waiting";
      if (!this.ownsSource(child)) return "review";
      const report = reportOf(child);
      if (report.outcome === "cancelled") return "stopped";
      if (report.nativeStatus !== "completed" || report.outcome !== "completed") return "review";
      return child.handled_at ? "ready" : "waiting";
    }
    return "review";
  }

  private prerequisites(row: ResultRow, items: ReportItem[], item: ReportItem) {
    const statuses = (item.dependsOn ?? []).map((id) =>
      this.prerequisiteState(
        row,
        items.find((i) => i.id === id),
      ),
    );
    if (statuses.includes("stopped")) return "stopped";
    if (statuses.includes("waiting")) return "waiting";
    return statuses.includes("review") ? "review" : "ready";
  }

  // Use one live view of dependencies for the Work UI and conversational
  // restart links. A delegated run or answered question may already be ready.
  private reportPrerequisites(row: ResultRow, items: readonly ReportItem[]) {
    const byId = new Map(items.map((item) => [item.id, item]));
    const cache = new Map<string, ReportItemPrerequisiteStatus>();
    const directStatus = (depId: string) => {
      const cached = cache.get(depId);
      if (cached) return cached;
      const status = this.prerequisiteState(row, byId.get(depId), true);
      cache.set(depId, status);
      return status;
    };
    return {
      byId,
      prerequisites: (item: ReportItem) => this.itemPrerequisiteSummary(byId, directStatus, item),
    };
  }

  private itemPrerequisiteSummary(
    byId: ReadonlyMap<string, ReportItem>,
    directStatus: (depId: string) => ReportItemPrerequisiteStatus,
    item: ReportItem,
  ): ReportItemPrerequisiteState | undefined {
    if (!item.dependsOn?.length) return undefined;
    const visited = new Set<string>([item.id]);
    const stoppedIds: string[] = [];
    let hasWaiting = false;
    let hasReview = false;
    const queue = [...item.dependsOn];
    while (queue.length > 0) {
      const depId = queue.shift()!;
      if (visited.has(depId)) continue;
      visited.add(depId);
      const status = directStatus(depId);
      if (status === "stopped") {
        stoppedIds.push(depId);
      } else if (status === "waiting") {
        hasWaiting = true;
      } else if (status === "review") {
        hasReview = true;
      }
      const dep = byId.get(depId);
      if (status !== "ready" && dep?.dependsOn?.length) {
        for (const next of dep.dependsOn) {
          if (!visited.has(next)) queue.push(next);
        }
      }
    }
    const status: ReportItemPrerequisiteStatus =
      stoppedIds.length > 0 ? "stopped" : hasWaiting ? "waiting" : hasReview ? "review" : "ready";
    return { status, stoppedIds, hasWaiting, hasReview };
  }

  private blockingDecision(spaceId: SpaceId, item: ReportItem) {
    const link = item.disposition;
    if (link?.kind !== "blocked" && link?.kind !== "action") return null;
    const action = this.accessiblePendingDecision(spaceId, link.reference);
    if (
      !action ||
      action.dedupeKey.startsWith("worker-recovery:") ||
      isProjectPicker(action) ||
      isTargetGuidance(action)
    )
      return null;
    return action;
  }

  private firstPrerequisiteDecision(row: ResultRow, items: ReportItem[], item: ReportItem) {
    if (!item.dependsOn?.length) return null;
    const byId = new Map(items.map((entry) => [entry.id, entry]));
    const visited = new Set<string>([item.id]);
    const queue = [...item.dependsOn];
    let decision: Action | null = null;
    // Breadth-first in report order. A user stop anywhere on an unresolved
    // path takes priority, even after finding a nearer pending decision.
    while (queue.length > 0) {
      const depId = queue.shift()!;
      if (visited.has(depId)) continue;
      visited.add(depId);
      const dep = byId.get(depId);
      if (!dep) continue;
      checkReportStop(this.store, row.space_id, dep, true);
      const state = this.prerequisiteState(row, dep);
      if (state === "waiting") decision ??= this.blockingDecision(row.space_id, dep);
      if (state !== "ready" && dep.dependsOn?.length) {
        for (const next of dep.dependsOn) {
          if (!visited.has(next)) queue.push(next);
        }
      }
    }
    return decision;
  }

  // Budget deferrals retain the local analysis with an "unavailable" label.
  // The job, not that label, is authoritative about whether a retry is owed.
  private awaitingAnalysis(row: ResultRow) {
    return !!this.db
      .prepare(
        "SELECT 1 FROM worker_job WHERE kind='analysis' AND source_id=? AND state IN ('pending','running')",
      )
      .get(row.source_event_id);
  }

  // An item behind a live dependency remains outstanding, but it does not
  // consume the coordinator's no-progress budget while waiting on someone else.
  private actionable(row: ResultRow, items = itemsOf(row)) {
    const analyzing = this.awaitingAnalysis(row);
    // A task can already be waiting for a decision when the coordinator
    // settles. Recovery must not replace it with a second, conflicting Action.
    const waiting = new Set(
      this.db
        .prepare(`SELECT o.item_id FROM worker_operation o
          LEFT JOIN effect_row e ON e.id=o.id AND e.gate_verdict='ask' AND e.status='planned'
          LEFT JOIN action a ON a.space_id=o.space_id AND a.id=CASE
            WHEN o.state='needs_project' AND json_valid(o.response_json)
              THEN json_extract(o.response_json,'$.actionId')
            ELSE e.action_id END
          WHERE o.result_id=? AND o.space_id=? AND o.owner_revision=? AND o.prior_run_id=?
            AND (o.state IN ('running','queued') OR (a.status IN ('open','snoozed')
              AND (o.state='needs_approval' OR (o.state='needs_project' AND a.source='engine'
                AND a.source_ref=o.id AND a.dedupe_key='launch-picker:' || o.id))))`)
        .all(row.id, row.space_id, row.assignment_revision, row.run_id)
        .map((op) => op.item_id),
    );
    for (const itemId of this.store.pendingLaunchCheckItems(
      row.space_id,
      row.id,
      row.assignment_revision,
      row.run_id,
    ))
      waiting.add(itemId);
    const pending = items.filter((item) => {
      if (!isPending(item) || waiting.has(item.id) || (analyzing && needsAnalysis(item)))
        return false;
      const state = this.prerequisites(row, items, item);
      return state === "ready" || state === "review";
    });
    if (
      pending.length === 1 &&
      pending[0]?.id === "review" &&
      items.some((item) => waiting.has(item.id) && isPending(item))
    ) {
      const report = reportOf(row);
      if (
        report.coverage === "complete" &&
        !report.truncated &&
        !report.inconsistent &&
        !report.checkIds.length &&
        (report.analysis === "complete" || report.analysis === "not_required")
      )
        return [];
    }
    return pending;
  }

  private reconcileWaitingItems(row: ResultRow, onlyChild?: ResultRow) {
    const items = itemsOf(row);
    let changed = false;
    let anyArrived = false;
    const extraReviews: ReportItem[] = [];
    const updated = items.map((item) => {
      if (item.disposition?.kind !== "waiting") return item;
      const wait = item.disposition.wait;
      if (!wait) {
        changed = true;
        const { disposition: _, ...pending } = item;
        return pending;
      }
      if (onlyChild) {
        if (
          wait.environmentId !== onlyChild.environment_id ||
          wait.threadId !== onlyChild.thread_id ||
          wait.assignmentRevision !== onlyChild.assignment_revision
        )
          return item;
        if (wait.effectId && !wait.runId) {
          this.store.workerCapture.reconcileCommand(wait.effectId);
        }
        if (resolvedWaitRunId(this.store, wait) !== onlyChild.run_id) return item;
      }
      const evaluation = evaluateRunWait(
        this.store,
        this.dispatcher,
        row.space_id,
        wait,
        onlyChild,
      );
      if (evaluation.kind === "waiting") return item;
      changed = true;
      if (evaluation.kind === "arrived") {
        anyArrived = true;
      } else {
        appendWaitReview(items, extraReviews, wait, evaluation);
      }
      const { disposition: _, ...pending } = item;
      return pending;
    });
    if (!changed) return row;
    this.saveItems(row, [...updated, ...extraReviews], anyArrived);
    return this.row(row.space_id, row.id);
  }

  private reconcileRunWaitsFor(spaceId: SpaceId, childId: string) {
    const child = this.db
      .prepare("SELECT * FROM worker_result WHERE space_id=? AND id=?")
      .get(spaceId, childId) as unknown as ResultRow | undefined;
    if (!child) return [];
    const candidates = this.db
      .prepare(
        `SELECT * FROM worker_result
         WHERE space_id=? AND handled_at IS NULL AND id<>? AND instr(items_json, '"waiting"') > 0
         ORDER BY received_at, rowid`,
      )
      .all(spaceId, childId) as unknown as ResultRow[];
    const released: string[] = [];
    for (const candidate of candidates) {
      if (!this.owns(candidate)) continue;
      const next = this.reconcileWaitingItems(candidate, child);
      if (next && next !== candidate) released.push(candidate.id);
    }
    return released;
  }

  private recheckDependencies(row: ResultRow) {
    const current = this.reconcileWaitingItems(row);
    if (!current) return null;
    const items = itemsOf(current);
    let changed = false;
    const updated = items.map((item) => {
      const blocked = item.disposition?.kind === "blocked";
      if (!blocked && (!item.dependsOn?.length || !isPending(item))) return item;
      const state = blocked
        ? decisionState(this.store, current.space_id, item.disposition?.reference)
        : this.prerequisites(current, items, item);
      if (state === "stopped") {
        changed = true;
        return {
          ...item,
          disposition: {
            kind: "stopped" as const,
            reason: "The prerequisite was declined or stopped.",
            at: nowIso(),
          },
        };
      }
      if (!blocked || state === "waiting") return item;
      changed = true;
      const { disposition: _, ...pending } = item;
      return pending;
    });
    if (!changed) return current;
    this.saveItems(current, updated);
    return this.row(current.space_id, current.id);
  }

  private accessiblePendingDecision(spaceId: SpaceId, reference: string | undefined) {
    if (!reference || this.store.getSpace(spaceId)?.status !== "active") return null;
    const action = this.store.actions.getAction(reference as ActionId);
    if (
      !action ||
      action.spaceId !== spaceId ||
      (action.status !== "open" && action.status !== "snoozed") ||
      !isActionThreadCurrentInSpace(this.store, action, spaceId)
    )
      return null;
    return action;
  }

  approvalSource(action: Action): WorkerApprovalSource | null {
    const op = workerApprovalTask(this.store, action);
    return op ? this.requestSource(op) : null;
  }

  requestSource(op: {
    space_id: SpaceId;
    result_id: string | null;
    item_id: string | null;
    owner_revision: number | null;
    prior_run_id: string | null;
  }): WorkerApprovalSource | null {
    if (!op.result_id) return null;
    const row = this.row(op.space_id, op.result_id);
    if (
      !row ||
      row.assignment_revision !== op.owner_revision ||
      row.run_id !== op.prior_run_id ||
      !this.ownsSource(row)
    )
      return null;
    const item = itemsOf(row).find((candidate) => candidate.id === op.item_id);
    if (item?.kind !== "task") return null;
    return {
      environmentId: row.environment_id,
      threadId: row.thread_id,
      runId: row.run_id,
      itemId: item.id,
      assignmentRevision: row.assignment_revision,
      title: redactCredentials(reportOf(row).title),
      task: redactCredentials(item.text),
    };
  }

  operationSource(spaceId: SpaceId, resultId: string, itemId: string, approvalId?: ActionId) {
    const row = this.row(spaceId, resultId);
    const items = row ? itemsOf(row) : [];
    const item = items.find((i) => i.id === itemId);
    if (item) checkReportStop(this.store, spaceId, item, false);
    const awaitingThisApproval =
      approvalId &&
      item?.disposition?.kind === "blocked" &&
      item.disposition.reference === approvalId;
    if (
      row &&
      item &&
      item.kind === "task" &&
      item.disposition?.kind === "blocked" &&
      !awaitingThisApproval
    ) {
      const prerequisite = this.firstPrerequisiteDecision(row, items, item);
      const decision = this.blockingDecision(spaceId, item);
      if (decision) throw blockedDecisionError(decision, item.disposition.reason);
      if (prerequisite) throw blockedDecisionError(prerequisite);
    }
    if (
      !row ||
      !item ||
      (!isPending(item) && !awaitingThisApproval) ||
      item.kind !== "task" ||
      (approvalId && !this.ownsSource(row))
    )
      throw new Error("Reference a pending task in this Space.");
    if (needsAnalysis(item) && this.awaitingAnalysis(row))
      throw new Error("Wait for prerequisite analysis before starting this task.");
    if (this.prerequisites(row, items, item) !== "ready") {
      const decision = this.firstPrerequisiteDecision(row, items, item);
      if (decision) throw blockedDecisionError(decision);
      throw new Error("A prerequisite is still open. Continue independent work.");
    }
    return { resultId, itemId, ownerRevision: row.assignment_revision, runId: row.run_id };
  }

  recent(spaceId: SpaceId | null, limit = 60) {
    return this.rows(spaceId, limit).map((r) => ({
      spaceId: r.space_id,
      environmentId: r.environment_id,
      threadId: r.thread_id,
      runId: r.run_id,
      receivedAt: r.received_at,
      handledAt: r.handled_at,
      attempts: r.attempts,
      ...this.summaryFor(r),
    }));
  }

  private analysisJob(row: ResultRow, report: Report) {
    const job = this.db
      .prepare(
        "SELECT attempts,state,error,due_at,version FROM worker_job WHERE kind='analysis' AND source_id=?",
      )
      .get(row.source_event_id ?? row.id);
    if (!job) return {};
    return {
      analysisJob: {
        attempts: Number(job.attempts),
        reason: typeof job.error === "string" ? job.error : null,
        retryAt: job.state === "pending" && job.error ? String(job.due_at) : null,
        method: String(job.version).startsWith("labels-")
          ? ("isolated" as const)
          : ("local" as const),
        reviewedExcerpts: report.analysisCoverage?.covered.length ?? 0,
        submittedExcerpts: report.analysisCoverage?.submitted.length ?? 0,
      },
    };
  }

  private pendingRecovery(spaceId: SpaceId, disposition: ReportItem["disposition"]) {
    if (disposition?.kind !== "action" || !disposition.reference) return null;
    const notice = this.store.actions.getAction(disposition.reference as ActionId);
    return notice?.source === "engine" &&
      notice.spaceId === spaceId &&
      notice.dedupeKey.startsWith("worker-recovery:") &&
      (notice.status === "open" || notice.status === "snoozed")
      ? notice.id
      : null;
  }

  private canStop(row: ResultRow, item: ReportItem, action?: Action) {
    if (item.kind !== "task" && item.kind !== "blocker") return false;
    const outcome = item.disposition;
    if (outcome?.kind === "action") {
      if (!this.pendingRecovery(row.space_id, outcome)) return false;
    } else if (
      row.handled_at ||
      (outcome &&
        outcome.kind !== "deferred" &&
        outcome.kind !== "blocked" &&
        outcome.kind !== "waiting")
    )
      return false;
    if (
      action &&
      ((action.status !== "resolved" && outcome?.kind !== "blocked") ||
        (outcome?.kind === "blocked" && outcome.reference !== action.id))
    )
      return false;
    // A report stop cannot cancel a queued operation, overwrite an execution
    // receipt or claim that a worker with an uncertain outcome was stopped.
    return !this.db
      .prepare(`SELECT 1 FROM worker_operation
        WHERE result_id=? AND item_id=? AND space_id=? AND owner_revision=?
        AND state NOT IN ('failed','refused','worker_failed','declined') LIMIT 1`)
      .get(row.id, item.id, row.space_id, row.assignment_revision);
  }

  hasSupervisedDependency(spaceId: SpaceId, actionId: ActionId) {
    return this.dependencyRows(spaceId, actionId).some((row) =>
      isSupervisedAssistanceThread(this.store, spaceId, row.environment_id, row.thread_id),
    );
  }

  private dependencyRows(spaceId: SpaceId, actionId: ActionId) {
    const candidates = this.db
      .prepare(`SELECT * FROM worker_result WHERE space_id=? AND handled_at IS NULL
        AND instr(items_json, ?) > 0 ORDER BY received_at DESC, rowid DESC`)
      .all(spaceId, actionId) as unknown as ResultRow[];
    return candidates.filter(
      (row) => linkedDecisions(itemsOf(row)).has(actionId) && this.owns(row),
    );
  }

  // Resolving a decision clears its dependencies so work can continue. The
  // prior revision identifies which pending items belonged to this answer,
  // including decisions saved by earlier versions. Only the current report
  // and its current owner can establish whether a stop is still possible.
  private releasedItems(action: Action) {
    const released = new Map<string, Map<string, ReportItem>>();
    if (!action.spaceId || !action.resolvedAt) return released;
    const snapshots = this.db
      .prepare(`SELECT h.result_id,h.items_json FROM worker_result r
        JOIN worker_item_history h ON h.result_id=r.id AND h.revision<r.revision
          AND h.source_event_id IS r.source_event_id
        WHERE r.space_id=? AND (r.handled_at IS NULL OR r.handled_at>=?)
          AND h.at>=? AND instr(h.items_json,?)>0`)
      .iterate(action.spaceId, action.resolvedAt, action.resolvedAt, action.id);
    for (const snapshot of snapshots) {
      const id = String(snapshot.result_id);
      for (const item of JSON.parse(String(snapshot.items_json)) as ReportItem[]) {
        const link = item.disposition;
        if (
          link?.kind !== "blocked" ||
          link.reference !== action.id ||
          link.at > action.resolvedAt ||
          (item.kind !== "task" && item.kind !== "blocker")
        )
          continue;
        const items = released.get(id) ?? new Map<string, ReportItem>();
        items.set(itemIdentity(item), item);
        released.set(id, items);
      }
    }
    return released;
  }

  // Undo the release in the same transaction that reopens the decision. A
  // later deferral, operation, recovery or a different decision takes priority.
  restoreDecisionLinks(previous: Action) {
    const { spaceId } = previous;
    if (
      !spaceId ||
      previous.resolvedBy !== "user" ||
      !isActionThreadCurrentInSpace(this.store, previous, spaceId)
    )
      return;
    for (const [resultId, released] of this.releasedItems(previous)) {
      const row = this.row(spaceId, resultId);
      if (!row || row.handled_at) continue;
      let changed = false;
      const items = itemsOf(row).map((item) => {
        if (item.disposition) return item;
        const original = released.get(itemIdentity(item));
        if (!original) return item;
        const { disposition, ...before } = original;
        if (
          !disposition ||
          canonicalJson(before) !== canonicalJson(item) ||
          !this.canStop(row, item)
        )
          return item;
        changed = true;
        return { ...item, disposition: { ...disposition, at: nowIso() } };
      });
      if (changed) this.saveItems(row, items, false);
    }
  }

  // Filter by ownership and item state before the preview limit. Older tasks
  // can be selected explicitly even after the worker thread was archived.
  activity(spaceId: SpaceId | null, id?: string, action?: Action, includePending = false) {
    return this.activityPage(spaceId, id, action, includePending).results;
  }

  activityPage(
    spaceId: SpaceId | null,
    id?: string,
    action?: Action,
    includePending = false,
    before?: PendingReportCursor,
    selectedPendingId?: string,
    canReviewExtractions = false,
  ) {
    const released = action?.status === "resolved" ? this.releasedItems(action) : undefined;
    const wasReleased = (row: ResultRow, item: ReportItem) =>
      released?.get(row.id)?.has(itemIdentity(item));
    const linked = (row: ResultRow, item: ReportItem) =>
      action !== undefined &&
      ((item.disposition?.kind === "blocked" && item.disposition.reference === action.id) ||
        item.userDecisions?.some((decision) => decision.actionId === action.id) ||
        Boolean(wasReleased(row, item)));
    const matches = action
      ? (row: ResultRow) => {
          if (!includePending && !released?.has(row.id) && !row.items_json.includes(action.id))
            return false;
          const items = itemsOf(row);
          return includePending
            ? items.some((item) => !linked(row, item) && this.canStop(row, item, action))
            : items.some((item) => linked(row, item));
        }
      : undefined;
    // Keep an Action's own links accessible after saving, too. History excludes
    // them from "other pending items", so truncation would strand older ones.
    const pending =
      includePending && action?.spaceId && !id
        ? { before, spaceId: action.spaceId, actionId: action.id }
        : undefined;
    const limit = id ? 1 : pending ? PENDING_REPORT_PAGE_SIZE + 1 : action ? Infinity : 80;
    const rows =
      spaceId &&
      (action?.status === "open" || action?.status === "snoozed") &&
      matches &&
      !id &&
      !includePending
        ? this.dependencyRows(spaceId, action.id).filter(matches)
        : this.rows(spaceId, limit, id, matches, pending);
    let nextPendingCursor: PendingReportCursor | null = null;
    if (pending && rows.length > PENDING_REPORT_PAGE_SIZE) {
      rows.pop();
      const last = rows[PENDING_REPORT_PAGE_SIZE - 1]!;
      nextPendingCursor = {
        spaceId: pending.spaceId,
        actionId: pending.actionId,
        receivedAt: last.received_at,
        resultId: last.id,
      };
    }
    const project = (row: ResultRow) => {
      const report = reportOf(row);
      const items = itemsOf(row);
      const source = id && this.ownsSource(row);
      const reviews = source && canReviewExtractions ? this.reviewExtractions(row, items) : null;
      const dependencies = id || action ? this.reportPrerequisites(row, items) : undefined;
      return {
        id: row.id,
        spaceId: row.space_id,
        environmentId: row.environment_id,
        threadId: row.thread_id,
        runId: row.run_id,
        title: report.title,
        summary: report.summary,
        completedAt: report.completedAt ?? row.received_at,
        nativeStatus: report.nativeStatus ?? report.outcome,
        coverage: report.coverage ?? (report.captured ? "complete" : "missing"),
        analysis: report.analysis ?? "not_required",
        ...(id ? this.analysisJob(row, report) : {}),
        outstanding: items.filter(isPending).length,
        waiting: [...linkedDecisions(items)].filter((actionId) =>
          Boolean(this.accessiblePendingDecision(row.space_id, actionId)),
        ).length,
        handledAt: row.handled_at,
        attempts: row.attempts,
        outcome: report.outcome,
        truncated: report.truncated,
        checkIds: report.checkIds,
        itemCount: items.filter((i) => i.kind !== "review").length,
        revision: row.revision,
        assignmentRevision: row.assignment_revision,
        ...(source
          ? { sourceExcerpt: cutUtf16Safe(this.evidence(row.space_id, row.id), 16000) }
          : {}),
        items:
          id || action
            ? items
                .map((item) => {
                  const canStop = this.canStop(row, item, action);
                  const extractionReview = reviews?.get(item.id);
                  return {
                    ...item,
                    canStop,
                    ...(extractionReview ? { extractionReview } : {}),
                    ...(wasReleased(row, item) ? { linkedToDecision: true } : {}),
                  };
                })
                .filter((item) => !includePending || (item.canStop && !linked(row, item)))
                .map((item) => {
                  const prerequisiteState = dependencies?.prerequisites(item);
                  const projected = prerequisiteState ? { ...item, prerequisiteState } : item;
                  if (projected.disposition?.kind === "waiting") {
                    return {
                      ...projected,
                      disposition: visibleWaitDisposition(
                        this.store,
                        this.dispatcher,
                        row.space_id,
                        projected.disposition,
                      ),
                    };
                  }
                  if (projected.disposition?.kind === "delegated") {
                    const receipt = this.db
                      .prepare(
                        "SELECT environment_id,thread_id,run_id,assignment_revision FROM worker_command_receipt WHERE effect_id=?",
                      )
                      .get(projected.disposition.reference!);
                    if (receipt?.run_id) {
                      const environmentId = receipt.environment_id as EnvironmentId,
                        threadId = receipt.thread_id as ThreadId,
                        runId = receipt.run_id as RunId;
                      const owner = this.store.getThreadAssignment(environmentId, threadId);
                      if (
                        owner?.spaceId === row.space_id &&
                        owner.revision === receipt.assignment_revision &&
                        this.store.canAccessWorkerResult(
                          environmentId,
                          threadId,
                          row.space_id,
                          owner.revision,
                          runId,
                        )
                      )
                        return { ...projected, execution: { environmentId, threadId, runId } };
                    }
                  }
                  if (
                    projected.disposition?.kind !== "action" &&
                    projected.disposition?.kind !== "blocked"
                  )
                    return projected;
                  const state = this.db
                    .prepare(
                      "SELECT state FROM action_delivery WHERE action_id=? ORDER BY rowid DESC LIMIT 1",
                    )
                    .get(projected.disposition.reference!)?.state;
                  return state && state !== "retired"
                    ? { ...projected, delivery: state }
                    : projected;
                })
            : [],
        verification: source ? report.verification : [],
        changes: source ? report.changes : [],
        evidence: source ? report.evidence : [],
      };
    };
    // Keep the cursor and the page size independent of selection. A selection is
    // never a grant to read a detail view, a linked sibling, or a moved worker.
    const selected =
      pending && selectedPendingId && !rows.some((row) => row.id === selectedPendingId)
        ? this.row(pending.spaceId, selectedPendingId)
        : null;
    return {
      results: rows.map(project),
      nextPendingCursor,
      selectedPendingReport: selected && matches?.(selected) ? project(selected) : null,
    };
  }

  /** Only version selectable follow-ups. A new link can leave the Action and
   * every previously shown report unchanged. Also cover ownership changes and
   * operation receipts that can change eligibility without revising a report. */
  reportDecisionSnapshot(action: Action, results?: ReturnType<WorkerInbox["activity"]>) {
    const rows =
      action.spaceId && !isActionThreadCurrentInSpace(this.store, action, action.spaceId)
        ? []
        : (results ?? this.activity(action.spaceId, undefined, action));
    const links = rows.flatMap((row) => {
      const itemIds = row.items.filter((item) => item.canStop).map((item) => item.id);
      return itemIds.length
        ? [{ id: row.id, revision: row.revision, owner: row.assignmentRevision, itemIds }]
        : [];
    });
    const { id, spaceId, status } = action;
    return {
      reportVersion: sha256Hex(
        canonicalJson({ id, spaceId, status, ...reportDecisionContext(action), links }),
      ),
      reportItemCount: links.reduce((count, row) => count + row.itemIds.length, 0),
    };
  }

  /** Called inside the user's decision or report-control transaction only.
   * MCP may propose a dependency, but cannot select or retire items. */
  applyReportDecision(
    actor: string,
    action: Action,
    selection: ReportItemSelection,
    operation: "stop" | "restart",
    linkedOnly = false,
  ) {
    const option = action.options.find((choice) => choice.id === action.resolution?.optionId);
    const { spaceId } = action;
    if (!spaceId || !option || !canManageReportDecision(this.store, action))
      throw new EchoRpcError({
        code: "conflict",
        reason: "Choose an existing user decision in this Space.",
      });
    const row = this.row(spaceId, selection.resultId);
    const ids = new Set(selection.itemIds);
    const conflict = () =>
      new EchoRpcError({
        code: "conflict",
        reason: "The selected report items changed or are unavailable. Refresh before deciding.",
      });
    if (
      !row ||
      row.revision !== selection.revision ||
      !ids.size ||
      ids.size !== selection.itemIds.length ||
      (operation === "restart" && linkedOnly)
    )
      throw conflict();
    const decision: ReportItemDecision = {
      actionId: action.id,
      optionId: option.id,
      label: cutUtf16Safe(redactCredentials(option.label), 520),
      operation,
      phase: linkedOnly ? "initial" : "later",
      at: nowIso(),
    };
    const recoveries = new Set<ActionId>();
    const items = itemsOf(row).map((item): ReportItem => {
      if (!ids.delete(item.id)) return item;
      const { disposition, ...pending } = item;
      const userDecisions = [...(item.userDecisions ?? []), decision];
      if (operation === "restart") {
        if (!canRestartReportItem(action, item)) throw conflict();
        return { ...pending, userDecisions };
      }
      if ((linkedOnly && disposition?.kind !== "blocked") || !this.canStop(row, item, action))
        throw conflict();
      if (disposition?.kind === "action") recoveries.add(disposition.reference as ActionId);
      return {
        ...pending,
        userDecisions,
        disposition: {
          kind: "stopped",
          reference: action.id,
          reason: "The user stopped this item.",
          at: decision.at,
        },
      };
    });
    if (ids.size) throw conflict();
    this.saveItems(row, items, operation === "restart", {
      actor,
      decision,
      itemIds: selection.itemIds,
    });
    for (const id of recoveries) this.refreshRecovery(spaceId, id);
    return { revision: row.revision + 1 };
  }

  reportStopHistory(action: Action) {
    const { spaceId } = action;
    const visible = canManageReportDecision(this.store, action);
    return reportStopHistory(action, (id) => {
      const row = spaceId && visible && this.row(spaceId, id);
      return row ? this.reportPrerequisites(row, itemsOf(row)) : undefined;
    });
  }

  // Both the original operation and its executed effect are stable references.
  // Store the latter so dependencies, history and independent run waits always
  // follow the actual command receipt. An Action alone is never a receipt.
  private delegationEffect(row: ResultRow, itemId: string, reference: string) {
    const effect = this.db
      .prepare(`SELECT e.id,r.environment_id,r.thread_id,r.assignment_revision,r.run_id
        FROM worker_operation o
        JOIN effect_row e ON e.id=o.effect_id AND e.space_id=o.space_id
        JOIN worker_command_receipt r ON r.effect_id=e.id
        WHERE (o.id=? OR e.id=?) AND o.space_id=? AND o.result_id=? AND o.item_id=?
          AND o.owner_revision=? AND o.state='executed' AND e.status='done'
          AND e.kind IN ('send_message','launch_thread') AND r.run_id IS NOT NULL
          AND (o.id=e.id OR EXISTS (
            SELECT 1 FROM action_delivery d JOIN effect_row proposal ON proposal.id=o.id
            WHERE d.id=e.id AND d.action_id=e.action_id AND d.action_id=proposal.action_id
              AND d.payload_digest=e.payload_digest AND d.payload_digest=proposal.payload_digest
              AND e.t3_command_id='echo:user:' || d.action_id || ':' || d.id
              AND d.worker_environment_id=r.environment_id
              AND (d.worker_thread_id IS NULL OR d.worker_thread_id=r.thread_id)
              AND (d.assignment_revision IS NULL OR d.assignment_revision=r.assignment_revision)
              AND (d.observed_run_id IS NULL OR d.observed_run_id=r.run_id)))`)
      .get(reference, reference, row.space_id, row.id, itemId, row.assignment_revision);
    if (
      !effect ||
      !this.store.canAccessWorkerResult(
        effect.environment_id as EnvironmentId,
        effect.thread_id as ThreadId,
        row.space_id,
        Number(effect.assignment_revision),
        effect.run_id as RunId,
      )
    )
      throw new Error(
        "Use the effect ID returned for this exact resultId and itemId after execution. A thread ID or a queued operation is not proof of delegation.",
      );
    return String(effect.id);
  }

  account(
    spaceId: SpaceId,
    id: string,
    itemId: string,
    kind: string,
    reason: string,
    reference?: string,
    revision?: number,
    relatedItemIds: readonly string[] = [],
    run?: RunWaitInput,
    viewer?: AssistanceStatusCheck,
  ) {
    const row = this.row(spaceId, id);
    if (!row || !reason.trim()) throw new Error("A current worker result and reason are required.");
    if (kind === "extraction_error") throw new Error("Only a user can dismiss an extraction.");
    if (kind === "stopped" || kind === "restart")
      throw new Error("Only a user can stop or restart a report item.");
    if (run !== undefined && kind !== "waiting")
      throw new Error("The run target is only valid with outcome waiting.");
    const items = itemsOf(row);
    const item = items.find((i) => i.id === itemId);
    if (!item) throw new Error("Unknown report item.");
    // A task waiting on a person's decision is not itself that decision.
    // Keep it pending until the answer arrives, even if the caller used "action".
    const dependency = item.kind === "task" || item.kind === "blocker";
    if (kind === "action" && dependency) kind = "blocked";
    // One report can contain many observations about the same decision.
    // Batch only bookkeeping. Proof and execution receipts remain one-to-one.
    const isDiagnosticBlocker = (candidate: ReportItem) => this.isDiagnosticBlocker(row, candidate);
    const ids = new Set([itemId, ...relatedItemIds]);
    const group = items.filter((candidate) => ids.has(candidate.id));
    if (
      relatedItemIds.length &&
      (revision === undefined ||
        ids.size !== relatedItemIds.length + 1 ||
        group.length !== ids.size ||
        !group.every((candidate) =>
          kind === "handled"
            ? candidate.kind === "review" || isDiagnosticBlocker(candidate)
            : (kind === "blocked" || kind === "waiting") &&
              (candidate.kind === "task" || candidate.kind === "blocker"),
        ))
    )
      throw new Error(
        "Group distinct review items with handled or dependent tasks and blockers with blocked or waiting. Include the current revision.",
      );
    const report = reportOf(row);
    if (kind === "delegated") reference = this.delegationEffect(row, itemId, reference ?? "");
    if (!group.every(isPending)) {
      if (
        item.disposition &&
        group.every(
          (candidate) =>
            candidate.disposition?.kind === kind &&
            (kind === "waiting"
              ? sameWaitTarget(candidate.disposition, reference, run)
              : candidate.disposition.reference === reference) &&
            candidate.disposition.reason === cutUtf16Safe(redactCredentials(reason), 500),
        )
      )
        return {
          itemId,
          disposition: visibleWaitDisposition(
            this.store,
            this.dispatcher,
            spaceId,
            item.disposition,
          ),
          revision: row.revision,
        };
      throw new Error("Disposition conflict. Read the current report.");
    }
    if (revision !== undefined && revision !== row.revision)
      throw new Error("Stale worker report. Read the current revision.");
    if (group.some(needsAnalysis) && this.awaitingAnalysis(row))
      throw new Error("Wait for analysis before accounting for this item.");
    const diagnosticHandled = isDiagnosticBlocker(item);
    if (
      kind === "handled" &&
      ((item.kind !== "review" && (!diagnosticHandled || revision === undefined)) ||
        reason.trim().length < 12 ||
        /^(?:handled|done|reviewed|checked|complete|ok)[.! ]*$/iu.test(reason.trim()) ||
        (ids.has("review") &&
          (this.actionable(row, items).some((i) => !ids.has(i.id) && !i.disposition) ||
            (revision === undefined &&
              (report.truncated ||
                report.inconsistent ||
                report.coverage !== "complete" ||
                report.analysis === "incomplete" ||
                report.analysis === "unavailable")))))
    )
      throw new Error(
        item.kind !== "review" && !diagnosticHandled
          ? "Link this item to a decision, its own delegation receipt or a verified check. Only reviews can be marked handled."
          : diagnosticHandled
            ? "Include the current revision and a specific reason describing the verified shared-view status."
            : "Link outstanding work first. For a partial report, inspect the source and include the latest revision and a specific reason. Closing review does not verify a Goal.",
      );
    if (
      kind === "handled" &&
      group.some(isDiagnosticBlocker) &&
      (!viewer ||
        viewer.environmentId !== row.environment_id ||
        viewer.threadId !== row.thread_id ||
        viewer.assignmentRevision !== row.assignment_revision ||
        viewer.status.state !== "active" ||
        !viewer.status.visible ||
        viewer.status.controlOwner !== "agent")
    ) {
      throw new Error(
        "Echo couldn’t verify an active shared view under helper control. Check assistanceStatus and keep the blocker open or link a genuine user decision.",
      );
    }
    if (kind === "deferred" && (item.deferrals ?? 0) >= 2)
      throw new Error("Deferral limit reached. Record a concrete dependency.");
    if (!reference && kind !== "handled" && kind !== "deferred" && kind !== "waiting")
      throw new Error("Reference the outcome for this item.");
    let waitTarget: ReportItemWaitTarget | undefined;
    let waitIsReentry = false;
    if (kind === "action" || kind === "blocked") {
      const action = this.store.actions.getAction(reference as ActionId);
      const currentDecision =
        action &&
        !isProjectPicker(action) &&
        !isTargetGuidance(action) &&
        action.spaceId === spaceId &&
        (action.status === "open" || action.status === "snoozed") &&
        isActionThreadCurrentInSpace(this.store, action, spaceId);
      if (!currentDecision)
        throw new Error("Choose a current open or snoozed Action in this Space.");
      if (kind === "blocked" && dependency) {
        if (
          revision === undefined ||
          reason.trim().length < 12 ||
          action.dedupeKey.startsWith("worker-recovery:")
        ) {
          throw new Error(
            "Use the current report revision and explain how this task depends on a pending decision. A recovery notice isn't a decision.",
          );
        }
      } else {
        const key = itemKey("decision", item.text);
        const matches =
          itemKey("decision", action.ask) === key ||
          action.steps.some((step) => itemKey("decision", step.question) === key);
        const sameSource =
          action.sourceRef === id ||
          action.evidence.some(
            ({ provenance }) =>
              provenance?.source === "t3_thread" &&
              provenance.environmentId === row.environment_id &&
              provenance.threadId === row.thread_id &&
              provenance.runId === row.run_id,
          ) ||
          (action.threadId === row.thread_id &&
            action.environmentId === row.environment_id &&
            action.createdAt >= row.received_at);
        if (!matches || !sameSource)
          throw new Error(
            "Use the Action for this exact question and worker run. For a dependent task use blocked with its current revision and the pending Action ID.",
          );
      }
    } else if (kind === "verification") {
      const check = this.store.goals.getCheck(reference as GoalCheckId);
      if (
        !check ||
        !reportOf(row).checkIds.includes(check.id) ||
        !check.met ||
        check.status !== "active" ||
        !check.proofKind ||
        report.checks?.[check.id] !== this.checkDigest(check.id) ||
        this.store.goals.getGoal(check.goalId)?.spaceId !== spaceId ||
        !check.proofAt ||
        check.proofAt < row.received_at ||
        !this.db
          .prepare(
            "SELECT 1 FROM worker_check_proof WHERE source_id=? AND check_id=? AND digest=? AND proof_at=?",
          )
          .get(row.source_event_id, check.id, this.checkDigest(check.id), check.proofAt)
      )
        throw new Error("A current verification is required.");
    } else if (kind === "waiting") {
      if (!dependency || revision === undefined || reason.trim().length < 12 || row.handled_at) {
        throw new Error(
          "Wait only for pending tasks or blockers using the current report revision and a specific reason.",
        );
      }
      waitTarget = resolveWaitTarget(this.store, this.dispatcher, spaceId, reference, run);
      waitIsReentry = checkItemWaitChurn(
        this.store,
        row.id,
        row.source_event_id,
        group.map((candidate) => candidate.id),
        waitTarget,
      ).isReentry;
    } else if (kind !== "handled" && kind !== "deferred" && kind !== "delegated")
      throw new Error("Unknown disposition.");
    const normalizedReference = kind === "waiting" ? waitTarget?.effectId : reference;
    const disposition: NonNullable<ReportItem["disposition"]> = {
      kind,
      reason: cutUtf16Safe(redactCredentials(reason), 500),
      at: nowIso(),
      ...(normalizedReference ? { reference: normalizedReference } : {}),
      ...(kind === "deferred" ? { until: isoAt(epochMillis() + 15 * 60_000) } : {}),
      ...(waitTarget ? { wait: waitTarget } : {}),
    };
    const updated = items.map((i) =>
      ids.has(i.id)
        ? {
            ...i,
            disposition,
            ...(kind === "deferred" ? { deferrals: (item.deferrals ?? 0) + 1 } : {}),
          }
        : i,
    );
    this.store.atomic(() => this.saveItems(row, updated, kind !== "deferred" && !waitIsReentry));
    return {
      itemId,
      disposition: visibleWaitDisposition(this.store, this.dispatcher, spaceId, disposition),
      revision: row.revision + 1,
    };
  }

  private linkedRecoveryRows(spaceId: SpaceId, actionId: ActionId) {
    return this.db
      .prepare(`SELECT r.* FROM worker_result r
      WHERE space_id=? AND EXISTS (SELECT 1 FROM json_each(r.items_json)
        WHERE json_extract(value,'$.disposition.kind')='action'
          AND json_extract(value,'$.disposition.reference')=?) ORDER BY r.id`)
      .all(spaceId, actionId) as unknown as ResultRow[];
  }

  private recoveryRows(spaceId: SpaceId, actionId: ActionId) {
    // Keep the entire batch through a disconnect. Closing the notice while
    // skipping an offline report would leave its items linked to a dead Action.
    return this.linkedRecoveryRows(spaceId, actionId).filter((row) => this.owns(row, "recovery"));
  }

  // A read grant or Project link can return without a change of assignment.
  // Retain a pointer, never the contents or a decision about undisclosed work.
  private holdExcludedReports(action: Action) {
    if (!action.spaceId) return;
    for (const row of this.linkedRecoveryRows(action.spaceId, action.id)) {
      if (this.owns(row, "recovery")) continue;
      const owner = this.store.getThreadAssignment(row.environment_id, row.thread_id);
      if (owner?.spaceId === action.spaceId && owner.revision === row.assignment_revision)
        this.db
          .prepare("INSERT OR IGNORE INTO worker_recovery_hold VALUES (?,?)")
          .run(action.id, row.id);
    }
  }

  private restoreHeldReports() {
    const held = this.db
      .prepare(`SELECT h.action_id, r.* FROM worker_recovery_hold h
      JOIN worker_result r ON r.id=h.result_id JOIN space s ON s.id=r.space_id
      WHERE s.status='active' ORDER BY r.id`)
      .all() as unknown as (ResultRow & { action_id: ActionId })[];
    for (const row of held) {
      const owner = this.store.getThreadAssignment(row.environment_id, row.thread_id);
      const assigned =
        owner?.spaceId === row.space_id && owner.revision === row.assignment_revision;
      if (assigned && !this.owns(row)) continue;
      this.store.atomic(() => {
        this.db
          .prepare("DELETE FROM worker_recovery_hold WHERE action_id=? AND result_id=?")
          .run(row.action_id, row.id);
        if (!assigned) return;
        const fresh = this.row(row.space_id, row.id);
        if (
          fresh &&
          itemsOf(fresh).some(
            (item) =>
              item.disposition?.kind === "action" && item.disposition.reference === row.action_id,
          )
        )
          this.groupRecovery(row.space_id, [fresh], row.action_id);
      });
    }
  }

  private recoveryMembers(action: Action): RecoveryMember[] {
    if (!action.spaceId || (action.status !== "open" && action.status !== "snoozed")) return [];
    return this.recoveryRows(action.spaceId, action.id).map((row) => {
      const report = reportOf(row);
      const items = itemsOf(row);
      const linked = items.filter(
        (item) => item.disposition?.kind === "action" && item.disposition.reference === action.id,
      );
      const review = linked.find((item) => item.id === "review");
      const remaining = linked.filter((item) => item.id !== "review");
      const proposedItems = remaining
        .filter((item) => item.disposition?.proposedCorrection)
        .map((item) => item.id);
      return {
        resultId: row.id,
        environmentId: row.environment_id,
        threadId: row.thread_id,
        runId: row.run_id,
        assignment: row.assignment_revision,
        ...(proposedItems.length ? { proposedItems } : {}),
        projectId: (report.projectId ?? null) as ProjectId | null,
        title: report.title,
        ...(review ? { review: review.text } : {}),
        summary:
          !remaining.length &&
          items.some((item) => item.userDecisions?.at(-1)?.operation === "stop")
            ? "Review the remaining observations without retrying stopped work."
            : report.summary,
        items: remaining.map(({ id, kind, text, options, dependsOn, origin }) => ({
          id,
          kind,
          text,
          ...(origin ? { origin } : {}),
          ...(options ? { options } : {}),
          ...(dependsOn ? { dependsOn } : {}),
        })),
        unavailable: !this.owns(row),
      };
    });
  }

  recoveryPage(action: Action, offset = 0, canCorrect = false) {
    return readRecovery(this.store, action, this.recoveryMembers(action), offset, (member) => {
      const row = action.spaceId && this.row(action.spaceId, member.resultId);
      if (!row) return {};
      const items = itemsOf(row);
      const reviews =
        canCorrect && action.status === "open" ? this.reviewExtractions(row, items, "group") : null;
      const linked = items.filter(
        (item) =>
          item.disposition?.kind === "action" &&
          item.disposition.reference === action.id &&
          (item.id !== "review" || !member.items.length),
      );
      return {
        previews: linked.map((item) => recoveryPreview(item, items, reviews?.get(item.id))),
        ...(reviews?.size
          ? {
              correctionSource: {
                resultId: row.id,
                revision: row.revision,
                assignmentRevision: row.assignment_revision,
              },
            }
          : {}),
      };
    });
  }

  recordRecoveryDecision(action: Action, version: unknown) {
    recordRecovery(this.store, action, this.recoveryMembers(action), version);
    this.holdExcludedReports(action);
  }

  // Reconcile inside the decision transaction. Periodic recovery skips reports
  // with an in-flight wake, which may be the very turn waiting for this answer.
  recheckAction(action: Action) {
    if (!action.spaceId) return false;
    // A worker can already be waiting on the approval when a person takes
    // over. Its prerequisite still points to that approval, not the new card.
    const decisions = [action.id];
    if (
      action.source === "engine" &&
      action.sourceRef &&
      action.dedupeKey === `handoff:${action.sourceRef}`
    )
      decisions.push(action.sourceRef as ActionId);
    let changed = false;
    for (const decision of decisions)
      for (const row of this.dependencyRows(action.spaceId, decision)) {
        if (this.recheckDependencies(row) !== row) changed = true;
      }
    return changed;
  }

  resume(action: Action) {
    if (
      !action.spaceId ||
      action.source !== "engine" ||
      !action.dedupeKey.startsWith("worker-recovery:")
    )
      throw new Error("Choose a worker recovery decision in this Space.");
    const rows = this.recoveryRows(action.spaceId, action.id);
    if (!rows.length) throw new Error("There are no current reports for this decision.");
    for (const row of rows) {
      this.history(row);
      const items = itemsOf(row).map((item) => {
        if (item.disposition?.kind !== "action" || item.disposition.reference !== action.id)
          return item;
        const { disposition: _, ...pending } = item;
        return pending;
      });
      const result = this.db
        .prepare(
          "UPDATE worker_result SET items_json=?,revision=revision+1,handled_at=NULL,attempts=0,wake_id=NULL WHERE id=? AND revision=?",
        )
        .run(JSON.stringify(items), row.id, row.revision);
      if (!result.changes) throw new Error("Worker report changed. Refresh and retry.");
    }
  }

  private saveItems(
    row: ResultRow,
    items: ReportItem[],
    progress = true,
    change?:
      | { actor: string; decision: ReportItemDecision; itemIds: readonly string[] }
      | { actor: string; extraction: string; decision?: never },
  ) {
    const done = items.every(
      (i) =>
        i.disposition &&
        i.disposition.kind !== "deferred" &&
        i.disposition.kind !== "blocked" &&
        i.disposition.kind !== "waiting",
    );
    this.store.commit(
      change?.actor ?? "system:worker_report",
      change?.decision
        ? change.decision.operation === "stop"
          ? "worker.items_stopped"
          : "worker.item_restarted"
        : change
          ? "worker.extraction_dismissed"
          : done
            ? "worker.handled"
            : "worker.progress",
      "worker_result",
      row.id,
      {
        spaceId: row.space_id,
        ...(change?.decision
          ? {
              actionId: change.decision.actionId,
              optionId: change.decision.optionId,
              itemIds: change.itemIds,
            }
          : change
            ? { itemId: change.extraction, revision: row.revision }
            : {}),
      },
      (emit) => {
        this.history(row);
        // A report restart creates new work for review. A queued or delivered
        // wake for the older revision must not suppress or count that review.
        // The dispatcher still serializes turns and deduplicates queued events.
        const changed = this.db
          .prepare(
            `UPDATE worker_result SET items_json=?,handled_at=?,revision=revision+1,
              progress=progress+?,attempts=CASE WHEN ?=1 THEN 0 ELSE attempts END,
              wake_id=CASE WHEN ?=1 THEN NULL ELSE wake_id END WHERE id=? AND revision=?`,
          )
          .run(
            JSON.stringify(items),
            done ? nowIso() : null,
            progress ? 1 : 0,
            progress ? 1 : 0,
            change?.decision?.operation === "restart" ? 1 : 0,
            row.id,
            row.revision,
          );
        if (!changed.changes) throw new Error("Worker report changed. Read the current revision.");
        if (change && change.decision?.operation !== "restart")
          this.store.expireUnavailableLaunchChecks(row.space_id, emit, row.id);
      },
    );
  }

  // Bind the receipt and retire the queue entry in the same SQLite transaction.
  delivered(wake: WakeRecord, reasons: readonly string[], revisions: ReadonlyMap<string, number>) {
    for (const id of wake.eventIds)
      this.db
        .prepare(
          "UPDATE worker_result SET wake_id=?,delivered_progress=progress WHERE id=? AND space_id=? AND revision=? AND handled_at IS NULL",
        )
        .run(wake.id, id, wake.spaceId, revisions.get(id) ?? -1);
    this.routes.delivered(wake, reasons);
  }

  settled(wake: WakeRecord) {
    if (wake.status !== "settled") return;
    this.routes.settled(wake);
    const rows = this.db
      .prepare("SELECT * FROM worker_result WHERE wake_id=? AND handled_at IS NULL")
      .all(wake.id) as unknown as ResultRow[];
    for (const row of rows) {
      if (!this.actionable(row).length) continue;
      this.db
        .prepare(
          "UPDATE worker_result SET attempts=CASE WHEN progress=delivered_progress THEN attempts+1 ELSE 0 END WHERE id=?",
        )
        .run(row.id);
    }
  }

  // Accepted delegation accounts for a task only while its exact child run is valid.
  // Never infer fulfillment from a later successful run on the same thread.
  private reconcileDelegations() {
    const failures = this.db
      .prepare(`SELECT o.id,o.effect_id,o.result_id,o.item_id,o.space_id,child.id AS child_id,
        r.environment_id,r.thread_id,r.assignment_revision,r.run_id
      FROM worker_operation o
      JOIN worker_command_receipt r ON r.effect_id=o.effect_id
      JOIN worker_result parent ON parent.id=o.result_id AND parent.assignment_revision=o.owner_revision
      LEFT JOIN worker_result child ON child.environment_id=r.environment_id AND child.thread_id=r.thread_id
        AND child.run_id=r.run_id AND child.space_id=o.space_id AND child.assignment_revision=r.assignment_revision
      WHERE o.result_id IS NOT NULL AND o.state='executed'
        AND (json_extract(child.report_json,'$.outcome') IN ('failed','cancelled')
          OR json_extract(child.report_json,'$.nativeStatus')='failed'
          OR (child.id IS NULL AND r.run_id IS NOT NULL AND r.accepted_at <= ?)
          OR (child.id IS NOT NULL AND instr(parent.items_json, 'receipt_review_' || o.id)>0))`)
      .all(isoAt(epochMillis() - 15 * 60_000));
    for (const entry of failures) {
      const row = this.row(entry.space_id as SpaceId, String(entry.result_id));
      if (!row) continue;
      const reviewId = "receipt_review_" + String(entry.id);
      if (!entry.child_id) {
        const items = itemsOf(row);
        const task = items.find(
          (item) =>
            item.id === entry.item_id &&
            item.disposition?.kind === "delegated" &&
            item.disposition.reference === entry.effect_id,
        );
        const environmentId = entry.environment_id as EnvironmentId,
          threadId = entry.thread_id as ThreadId;
        if (
          !task ||
          items.some((item) => item.id === reviewId) ||
          !this.store.canAccessWorkerResult(
            environmentId,
            threadId,
            row.space_id,
            Number(entry.assignment_revision),
            entry.run_id as RunId,
          ) ||
          !this.dispatcher.canInspectMissingRun(environmentId, threadId)
        )
          continue;
        // Keep the accepted operation linked and non-repeatable. Only its
        // receipt needs investigation. A later exact result clears this review.
        this.saveItems(row, [
          ...items,
          {
            id: reviewId,
            kind: "review",
            text:
              "Check the accepted operation for “" +
              cutUtf16Safe(task.text, 180) +
              "”. No matching run result arrived within 15 minutes. Inspect the worker without repeating the command.",
          },
        ]);
        continue;
      }
      const child = this.row(row.space_id, String(entry.child_id));
      if (!child || !this.ownsSource(child)) continue;
      const result = reportOf(child);
      const stopped = result.outcome === "cancelled";
      const failed = result.outcome === "failed" || result.nativeStatus === "failed";
      this.store.atomic(() => {
        const items = itemsOf(row);
        const review = items.findIndex((i) => i.kind === "review" && i.id === reviewId);
        const disposition = items[review]?.disposition;
        // A missing receipt may already be awaiting a human decision. Retire
        // only that live warning, preserving ordinary links and past decisions.
        const recovery = this.pendingRecovery(row.space_id, disposition);
        const retire = review !== -1 && (!disposition || recovery !== null);
        if (retire) items.splice(review, 1);
        const index =
          stopped || failed
            ? items.findIndex(
                (i) =>
                  i.id === entry.item_id &&
                  i.disposition?.kind === "delegated" &&
                  i.disposition.reference === entry.effect_id,
              )
            : -1;
        if (index !== -1) {
          const { disposition: _, ...item } = items[index]!;
          items[index] = stopped
            ? {
                ...item,
                disposition: {
                  kind: "stopped",
                  reason: "The delegated run was cancelled.",
                  at: nowIso(),
                  reference: String(entry.effect_id),
                },
              }
            : item;
        }
        if (retire || index !== -1) this.saveItems(row, items);
        if (recovery) this.refreshRecovery(row.space_id, recovery);
        if (!stopped && !failed) return;
        if (index !== -1) {
          this.db
            .prepare("UPDATE worker_result SET attempts=0,wake_id=NULL WHERE id=?")
            .run(row.id);
        }
        const outcome = stopped ? "worker_stopped" : "worker_failed";
        const reason = stopped ? "The delegated run was cancelled." : "The delegated run failed.";
        this.db
          .prepare(`UPDATE worker_operation SET state=?,
            response_json=json_set(response_json,'$.outcome',?,'$.reason',?)
            WHERE id=? AND state='executed'`)
          .run(outcome, outcome, reason, entry.id!);
      });
    }
  }

  // Never publish report text or thread pointers through replayable deltas.
  // Titles and the detailed list are loaded with live access checks.
  private recoveryDetails(
    spaceId: SpaceId,
    reports: readonly ResultRow[],
    previous?: Action | null,
    additions?: ReadonlyMap<string, ReadonlySet<string>>,
    hasProposals = false,
  ) {
    let itemCount = 0;
    const reportTexts = reports.flatMap((row) => {
      const report = reportOf(row);
      const linked = itemsOf(row).filter(
        (item) =>
          additions?.get(row.id)?.has(item.id) ||
          (previous &&
            item.disposition?.kind === "action" &&
            item.disposition.reference === previous.id),
      );
      itemCount += linked.filter((item) => item.id !== "review").length || (linked.length ? 1 : 0);
      hasProposals ||= linked.some((item) => item.disposition?.proposedCorrection);
      return [report.title, report.summary, ...linked.map((item) => item.text)];
    });
    const locale = resolveServerActionLocale(this.store, {
      spaceId,
      primaryTexts: reportTexts,
      fallbackAction: previous,
      preferLiveConversation: true,
    });
    const copy = workerRecoveryCopy(reports.length, locale, itemCount, hasProposals);
    return {
      checkId: null,
      environmentId: null,
      threadId: null,
      sourceRef: null,
      ask: copy.ask,
      summary: copy.summary,
      options: copy.options,
      evidence: [],
    };
  }

  private refreshRecovery(spaceId: SpaceId, id: ActionId) {
    const previous = this.store.actions.getAction(id);
    if (!previous) return;
    const reports = this.recoveryRows(spaceId, id);
    if (!reports.length) this.holdExcludedReports(previous);
    this.store.actions.updateAction("system:worker_report", {
      ...previous,
      ...(reports.length
        ? this.recoveryDetails(spaceId, reports, previous)
        : { status: "expired" as const, snoozedUntil: null, resolvedAt: nowIso() }),
    });
  }

  recover() {
    if (this.store.automationPause) return;
    // A transfer, unlink or revocation can remove the last member even
    // though all of the report rows have already been marked handled.
    const notices = this.db
      .prepare(`SELECT a.id, a.space_id FROM action a JOIN space s ON s.id=a.space_id
      WHERE s.status='active' AND a.source='engine'
      AND a.dedupe_key GLOB 'worker-recovery:*' AND a.status IN ('open','snoozed')`)
      .all();
    for (const notice of notices) {
      const id = notice.id as ActionId;
      const spaceId = notice.space_id as SpaceId;
      if (!this.recoveryRows(spaceId, id).length)
        this.store.atomic(() => this.refreshRecovery(spaceId, id));
    }
    this.restoreHeldReports();
    this.reconcileDelegations();
    const rows = this.db
      .prepare(`SELECT r.* FROM worker_result r JOIN space s ON r.space_id=s.id LEFT JOIN wake w ON w.id=r.wake_id
      WHERE s.status='active' AND r.handled_at IS NULL AND (w.status IS NULL OR w.status NOT IN ('queued','delivered')) ORDER BY r.received_at`)
      .all() as unknown as ResultRow[];
    const stalled = new Map<SpaceId, ResultRow[]>();
    for (const candidate of rows) {
      if (!this.owns(candidate)) {
        // Preserve history. A reassignment cannot resolve an obligation.
        continue;
      }
      const row = this.recheckDependencies(candidate);
      if (!row || row.handled_at) continue;
      const pending = this.actionable(row);
      if (!pending.length || this.dispatcher.hasEvent(row.id)) continue;
      // One completed delivery is sufficient for unchanged bookkeeping.
      // Keep the full retry budget for any unaccounted work or observation.
      if (
        row.attempts >= 1 &&
        pending.length === 1 &&
        isReviewMarker(pending[0]!) &&
        completeForReview(reportOf(row)) &&
        itemsOf(row).every(
          (item) =>
            item.id === "review" ||
            (item.disposition &&
              [
                "action",
                "handled",
                "delegated",
                "verification",
                "stopped",
                "extraction_error",
              ].includes(item.disposition.kind)),
        )
      ) {
        this.saveItems(
          row,
          itemsOf(row).map((item) =>
            item.id !== "review"
              ? item
              : {
                  ...item,
                  disposition: {
                    kind: "handled",
                    reason: "The complete report was delivered. No unlinked work remains.",
                    at: nowIso(),
                  },
                },
          ),
        );
        continue;
      }
      if (row.attempts < 2) {
        this.schedule(row);
        continue;
      }
      const group = stalled.get(row.space_id) ?? [];
      group.push(row);
      stalled.set(row.space_id, group);
    }
    for (const [spaceId, group] of stalled)
      this.store.atomic(() => this.groupRecovery(spaceId, group));
    this.routes.recover();
  }

  private groupRecovery(
    spaceId: SpaceId,
    group: ResultRow[],
    heldFrom?: ActionId,
    proposals?: ReadonlyMap<string, ReadonlyMap<string, string>>,
    existingId?: ActionId,
  ) {
    // Consecutive runs often settle in separate polls. Append to the same
    // pending recovery without resetting a user's snooze or their chat.
    const existing = this.db
      .prepare(
        "SELECT id FROM action WHERE space_id=? AND source='engine' AND dedupe_key GLOB 'worker-recovery:*' AND status IN ('open','snoozed') ORDER BY rowid DESC LIMIT 1",
      )
      .get(spaceId);
    const previous = existingId
      ? this.store.actions.getAction(existingId)
      : existing && this.store.actions.getAction(existing.id as ActionId);
    const prior = previous ? this.recoveryRows(spaceId, previous.id) : [];
    const reports = [...new Map([...prior, ...group].map((row) => [row.id, row])).values()];
    const additions = new Map<string, Set<string>>();
    for (const row of group) {
      const items = itemsOf(row);
      const proposed = proposals?.get(row.id);
      const selected = proposed
        ? new Set(proposed.keys())
        : new Set(
            (heldFrom
              ? items.filter(
                  (item) =>
                    item.disposition?.kind === "action" && item.disposition.reference === heldFrom,
                )
              : this.actionable(row, items)
            ).map((item) => item.id),
          );
      // Avoid waking again solely for the bookkeeping marker. Independent
      // work and incomplete reports keep their own review and retry budget.
      if (
        proposed &&
        completeForReview(reportOf(row)) &&
        items.some((item) => isReviewMarker(item) && !item.disposition) &&
        items.every(
          (item) =>
            isReviewMarker(item) ||
            selected.has(item.id) ||
            item.disposition?.kind === "extraction_error" ||
            (previous &&
              item.disposition?.kind === "action" &&
              item.disposition.reference === previous.id),
        )
      )
        selected.add("review");
      additions.set(row.id, selected);
    }
    const update = this.recoveryDetails(spaceId, reports, previous ?? null, additions, !!proposals);
    const action = previous
      ? this.store.actions.updateAction("system:worker_report", { ...previous, ...update })
      : this.store.actions.upsertAction("system:worker_report", {
          ...update,
          spaceId,
          source: "engine",
          dedupeKey:
            "worker-recovery:" +
            sha256Hex(JSON.stringify(group.map((row) => [row.id, row.wake_id, row.revision]))),
          kind: "failed",
          rank: 14,
          steps: [],
          recommendation: null,
          effect: null,
          status: "open",
          snoozedUntil: null,
          resolvedBy: null,
          resolution: null,
          undo: null,
          resolvedAt: null,
        });
    for (const row of group) {
      const items = itemsOf(row);
      const selected = additions.get(row.id)!;
      const proposed = proposals?.get(row.id);
      this.saveItems(
        row,
        items.map((i) =>
          selected.has(i.id)
            ? {
                ...i,
                disposition: {
                  kind: "action",
                  reason:
                    proposed?.get(i.id) ??
                    (proposed ? "Review proposed extraction corrections" : "Coordination stalled"),
                  ...(proposed?.has(i.id) ? { proposedCorrection: true as const } : {}),
                  reference: action.id,
                  at: nowIso(),
                },
              }
            : i,
        ),
        !proposals,
      );
    }
    return action.id;
  }

  route(spaceId: SpaceId, message: string, parentId?: string, options?: RouteOptions) {
    return this.routes.route(spaceId, message, parentId, options);
  }
  resumeRoute(id: string) {
    this.routes.resumeRoute(id);
  }
  acknowledge(id: string, reason: string, kind?: unknown, reference?: unknown) {
    return this.routes.acknowledge(id, reason, kind, reference);
  }
  readRoute(spaceId: SpaceId | null, id: string) {
    return this.routes.readRoute(spaceId, id);
  }
  respond(spaceId: SpaceId, id: string, outcome: string, kind?: unknown) {
    return this.routes.respond(spaceId, id, outcome, kind);
  }
}
