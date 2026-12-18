import type {
  Action,
  ActionId,
  ProjectId,
  RunId,
  ThreadAssignment,
  WorkerQuestionContext,
} from "@echo/contracts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { canonicalJson } from "../recordIdentity.ts";
import type { DecisionDetail, ReportItem } from "./WorkerReport.ts";

interface QuestionReport {
  title: string;
  summary: string;
  actionContext?: string;
  structured: boolean;
  projectId?: string | null;
  checks?: Record<string, string>;
  decisionDetails?: Record<string, DecisionDetail>;
}

function normalized(text: string) {
  return text
    .normalize("NFKC")
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/[.?!]+$/u, "")
    .trimEnd();
}

// Accept only interchangeable forms with the same literal property and target.
// Never infer a decision from embedding similarity, common option labels or a
// worker-provided key. Other possible paraphrases go to coordinator review.
function promptIdentity(text: string) {
  const clean = normalized(text).toLowerCase();
  const a = /^(?:Which|What) ([\p{L}-]+) should (?:I|we) use for (.{1,140})$/iu.exec(clean);
  const b = /^(?:Which|What) ([\p{L}-]+) should (.{1,140}) use$/iu.exec(clean);
  const match = a ?? b;
  return match ? canonicalJson(["target", match[1], match[2]]) : canonicalJson(["literal", clean]);
}

function topic(detail: DecisionDetail | undefined) {
  return canonicalJson([detail?.subject ?? "", detail?.facts ?? []]);
}

function choices(item: ReportItem) {
  return canonicalJson([item.allowCustom !== false, [...(item.options ?? [])].sort()]);
}

export function needsDisambiguation(a: ReportItem, b: ReportItem, report: QuestionReport) {
  if (promptIdentity(a.text) !== promptIdentity(b.text)) return false;
  const left = report.decisionDetails?.[a.id];
  const right = report.decisionDetails?.[b.id];
  // Both the person and the receiving worker must be able to tell the
  // choices apart. A redacted key can't be used to address one of two steps.
  if ((left || right) && (!left?.key || !right?.key)) return true;
  return choices(a) === choices(b) && topic(left) === topic(right);
}

interface ReplayContext {
  summary: string;
  elided: boolean;
  digest?: string;
  unshown?: boolean;
}

function obscured(item: ReportItem, detail: DecisionDetail | undefined) {
  // Captures from before this flag could retain the key but lose every fact.
  return detail?.redacted ?? (!!item.evidenceKeys?.length && !detail?.facts.length);
}

interface Prior extends ReplayContext {
  actionId: ActionId;
  status: Action["status"];
  item: ReportItem;
  detail?: DecisionDetail;
  runId: RunId;
}

type Match =
  | { kind: "review" }
  | { kind: "reuse"; actionId: ActionId; stepId: string }
  | { kind: "changed"; previous: NonNullable<DecisionDetail["previous"]> };

// Read only original decisions for this worker generation. A subsequent
// paraphrase that referred to an earlier Action cannot become its own source.
export function questionHistory(
  store: OrchestrationStore,
  owner: ThreadAssignment,
  report: QuestionReport,
  getContext: (
    report: QuestionReport,
    items: readonly ReportItem[],
    item: ReportItem,
  ) => ReplayContext,
) {
  const { environmentId, threadId, spaceId, revision } = owner;
  let history: Prior[] | undefined;
  function collect() {
    const rows = store.database.db
      .prepare(
        "SELECT a.id,a.status,r.run_id,r.report_json,r.items_json FROM worker_result r " +
          "JOIN action a ON a.source_ref=r.id AND a.space_id=r.space_id AND a.environment_id=r.environment_id AND a.thread_id=r.thread_id " +
          "WHERE r.space_id=? AND r.environment_id=? AND r.thread_id=? AND r.assignment_revision=? " +
          "AND a.source='engine' AND a.kind='input' AND a.dedupe_key GLOB 'report-question:*' ORDER BY a.rowid DESC",
      )
      .iterate(spaceId, environmentId, threadId, revision);
    const prior: Prior[] = [];
    for (const row of rows) {
      const original = JSON.parse(String(row.report_json)) as QuestionReport;
      if (
        (report.projectId ?? null) !== (original.projectId ?? null) ||
        canonicalJson(report.checks ?? {}) !== canonicalJson(original.checks ?? {})
      )
        continue;
      if (typeof original.summary !== "string") continue;
      const items = JSON.parse(String(row.items_json)) as ReportItem[];
      for (const item of items) {
        if (
          item.kind !== "decision" ||
          item.disposition?.kind !== "action" ||
          item.disposition.reference !== row.id ||
          (item.disposition.stepId && item.disposition.stepId !== item.id)
        )
          continue;
        const context = getContext(original, items, item);
        const detail = original.decisionDetails?.[item.id];
        prior.push({
          actionId: row.id as ActionId,
          status: row.status as Action["status"],
          item,
          ...context,
          runId: row.run_id as RunId,
          ...(detail ? { detail } : {}),
        });
      }
    }
    return prior;
  }

  return (
    item: ReportItem,
    { summary, elided, digest, unshown }: ReplayContext,
  ): Match | undefined => {
    if (!spaceId) return;
    history ??= collect();
    const detail = report.decisionDetails?.[item.id];
    const hasSubject = Boolean(detail?.subject || detail?.facts.length);
    const prose = (item.origin === "prose" || item.origin === "analysis") && !item.options?.length;
    const prompt = promptIdentity(item.text);
    const possible = history.filter((p) => promptIdentity(p.item.text) === prompt);
    if (!possible.some((p) => p.status !== "expired")) return;
    if (elided || obscured(item, detail)) return { kind: "review" };
    if (
      prose &&
      !summary &&
      new Set(
        possible.map((p) =>
          canonicalJson([topic(p.detail), normalized(p.summary), p.digest ?? ""]),
        ),
      ).size > 1
    )
      return { kind: "review" };
    const scoped = possible.filter((p) => {
      // Older reports may only have a clipped prefix. A new complete
      // source must not silently inherit consent from that prefix.
      if (prose && digest && p.digest && digest !== p.digest) return false;
      if (detail?.subject || p.detail?.subject)
        return !!detail?.subject && detail.subject === p.detail?.subject;
      if (hasSubject || p.detail?.facts.length) return topic(detail) === topic(p.detail);
      return normalized(summary) === normalized(p.summary) || (prose && !summary);
    });
    if (!scoped.length) {
      // A context-free echo of a question for two different documents cannot
      // choose either answer. Keep its tasks waiting for the coordinator.
      if (possible.length && !hasSubject && !summary) return { kind: "review" };
      return;
    }
    const latest = scoped[0]!;
    const siblings = scoped.filter((p) => p.actionId === latest.actionId);
    const matching = siblings.filter((p) => choices(p.item) === choices(item));
    if (siblings.length > 1 && (prose || matching.length !== 1)) return { kind: "review" };
    const prior = matching[0] ?? latest;
    if (prior.status === "expired") return;
    if (
      !store.workerCapture.authorized(
        owner,
        (report.projectId ?? undefined) as ProjectId | undefined,
        prior.runId,
      )
    )
      return { kind: "review" };
    if (prior.elided || obscured(prior.item, prior.detail)) return { kind: "review" };
    if ((unshown && !prior.digest) || (prior.unshown && !digest)) return { kind: "review" };
    const changed =
      !prose && choices(prior.item) !== choices(item)
        ? "The available choices changed."
        : topic(prior.detail) !== topic(detail) ||
            (normalized(prior.summary) !== normalized(summary) && !prose)
          ? "The worker reported new information."
          : canonicalJson(prior.detail?.consequences ?? []) !==
              canonicalJson(detail?.consequences ?? [])
            ? "The consequences of the choices changed."
            : null;
    if (changed)
      return {
        kind: "changed",
        previous: { actionId: prior.actionId, stepId: prior.item.id, change: changed },
      };
    return { kind: "reuse", actionId: prior.actionId, stepId: prior.item.id };
  };
}

function source(store: OrchestrationStore, action: Action) {
  const { id, sourceRef, spaceId, environmentId, threadId } = action;
  if (
    !spaceId ||
    !environmentId ||
    !threadId ||
    !sourceRef ||
    action.status === "expired" ||
    action.source !== "engine" ||
    action.kind !== "input" ||
    !action.dedupeKey.startsWith("report-question:")
  )
    return;
  const row = store.database.db
    .prepare(
      "SELECT assignment_revision,run_id,report_json,items_json FROM worker_result WHERE id=? AND space_id=? AND environment_id=? AND thread_id=?",
    )
    .get(sourceRef, spaceId, environmentId, threadId);
  if (!row) return;
  const owner = store.getThreadAssignment(environmentId, threadId);
  const report = JSON.parse(String(row.report_json)) as QuestionReport;
  if (
    !owner ||
    owner.spaceId !== spaceId ||
    owner.revision !== row.assignment_revision ||
    !store.workerCapture.authorized(
      owner,
      (report.projectId ?? undefined) as ProjectId | undefined,
      row.run_id as RunId,
    )
  )
    return;
  const items = (JSON.parse(String(row.items_json)) as ReportItem[]).filter(
    (i) =>
      i.kind === "decision" && i.disposition?.kind === "action" && i.disposition.reference === id,
  );
  return { report, items };
}

function previousAnswer(
  store: OrchestrationStore,
  action: Action,
  previous: NonNullable<DecisionDetail["previous"]>,
) {
  const old = store.actions.getAction(previous.actionId);
  if (
    !old ||
    old.spaceId !== action.spaceId ||
    old.environmentId !== action.environmentId ||
    old.threadId !== action.threadId ||
    old.status === "expired" ||
    !source(store, old)?.items.some((item) => item.id === previous.stepId)
  )
    return;
  const answer =
    old.status === "resolved"
      ? (old.resolution?.answers?.[previous.stepId] ??
        old.options.find((o) => o.id === old.resolution?.optionId)?.label ??
        old.resolution?.note)
      : undefined;
  return { actionId: old.id, change: previous.change, ...(answer ? { answer } : {}) };
}

/** Trace the exact source on every read. No report-supplied key causes a remote fetch. */
export function workerQuestionContext(
  store: OrchestrationStore,
  action: Action,
): WorkerQuestionContext[] {
  const record = source(store, action);
  if (!record) return [];
  return action.steps.flatMap((step) => {
    const detail = record.report.decisionDetails?.[step.id];
    if (!step.workerContext || !detail || !record.items.some((i) => i.id === step.id)) return [];
    const repeated = new Set([step.question, action.summary, action.ask].map(normalized));
    const subject =
      detail.subject && !repeated.has(normalized(detail.subject)) ? detail.subject : undefined;
    if (subject) repeated.add(normalized(subject));
    const previous = detail.previous && previousAnswer(store, action, detail.previous);
    return [
      {
        stepId: step.id,
        ...(detail.redacted ? { redacted: true } : {}),
        ...(subject ? { subject } : {}),
        facts: detail.facts.filter((fact) => !repeated.has(normalized(fact))),
        consequences: detail.consequences,
        ...(previous ? { previous } : {}),
      },
    ];
  });
}

export function workerAnswerTargets(store: OrchestrationStore, action: Action) {
  if (!action.steps.some((step) => step.workerContext)) return new Map<string, string>();
  const record = source(store, action);
  const targets = new Map<string, string>();
  if (
    !record ||
    action.steps.some((step) => step.workerContext && !record.items.some((i) => i.id === step.id))
  )
    return null;
  for (const item of record.items) {
    const detail = record.report.decisionDetails?.[item.id];
    if (detail?.key) targets.set(item.id, detail.key);
  }
  return targets;
}
