import type {
  Action,
  ActionId,
  ActionStep,
  EnvironmentId,
  GoalCheckId,
  ProjectId,
  SpaceId,
  ThreadId,
} from "@echo/contracts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { sha256Hex } from "../recordIdentity.ts";
import { isPrivateSetup } from "../redaction.ts";
import { nowIso } from "../time.ts";
import { proposeAssistance } from "./ActionProposals.ts";
import { replayedChoice } from "./WorkerDependencies.ts";
import { explicitDecisionRequest, isDraftContext } from "./WorkerQuestions.ts";
import { itemKey, unsafeCandidate, type ReportItem } from "./WorkerReport.ts";

type Report = {
  title: string;
  summary: string;
  actionContext?: string;
  projectId?: string | null;
  checks?: Record<string, string>;
  checkIds: GoalCheckId[];
  structured: boolean;
  nativeStatus?: string;
};

function stepFor(item: ReportItem, index: number): ActionStep {
  return {
    id: item.id,
    heading: "Question " + (index + 1),
    question: item.text,
    kind: item.options?.length ? "choice" : "text",
    allowCustomAnswer: item.allowCustom !== false,
    ...(item.options?.length
      ? {
          choices: item.options.map((label, i) => ({
            label,
            ...(item.recommendation?.index === i
              ? { recommended: true, hint: item.recommendation.rationale }
              : {}),
          })),
        }
      : {}),
  };
}

const STRIPPED_MARKER = "\uE000";

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function questionPattern(text: string): RegExp | null {
  const normalized = text.replace(/\s+\?/gu, "?").trim();
  if (!normalized) return null;
  const tokens = normalized.split(/\s+/u).map((token) => {
    if (token.endsWith("?") && token.length > 1) {
      return `(?:\\*{1,2})?${escapeRegExp(token.slice(0, -1))}(?:\\*{1,2})?\\s*\\?(?:\\*{1,2})?`;
    }
    return `(?:\\*{1,2})?${escapeRegExp(token)}(?:\\*{1,2})?`;
  });
  const boundary = /^[\p{L}\p{N}]/u.test(normalized) ? "(?<![\\p{L}\\p{N}])" : "";
  return new RegExp(`${boundary}${tokens.join("\\s+")}`, "gu");
}

function contextFor(report: Report, questions: readonly ReportItem[]) {
  // The thread link identifies the source. Keep its useful context once, with
  // no second copy as an evidence card or as part of the question.
  let context = (report.actionContext ?? report.summary)
    .replaceAll(STRIPPED_MARKER, "")
    .replace(/\s+\?/gu, "?");
  const ordered = [...questions].sort((a, b) => b.text.length - a.text.length);
  for (const question of ordered) {
    const pattern = questionPattern(question.text);
    if (pattern) context = context.replace(pattern, ` ${STRIPPED_MARKER} `);
  }
  context = context.replace(/\s+/gu, " ").trim();
  // Remove list, heading, checkbox and emphasis shells left behind by stripped questions.
  let previous: string;
  do {
    previous = context;
    context = context
      .replace(/(?:^|\s)#{1,6}\s+(?=\uE000)/gu, " ")
      .replace(/(?:^|\s)\[\s?\]\s+(?=\uE000)/gu, " ")
      .replace(/(?:^|\s)[-*+•\u2013\u2014]\s+(?=\uE000)/gu, " ")
      .replace(
        /(?:^|\s)(?:\(\d+\)|\d+\)|\*{1,2}(?:\(\d+\)|\d+[.)])(?:\*{1,2})?)\s+(?=\uE000)/gu,
        " ",
      )
      .replace(/(?:^|\s)\d+\.\s+\uE000(?:\s+\d+\.\s+\uE000)+/gu, ` ${STRIPPED_MARKER} `)
      .replace(/(?:^|(?<=[.!?:;·\u2013\u2014\uE000#*+•-]\s))\d+\.\s+(?=\uE000)/gu, "")
      .replace(/(?:^|\s)\*{1,2}\s*\uE000(?:\s*\*{1,2})?/gu, ` ${STRIPPED_MARKER} `)
      .replace(/\uE000(?:\s*\uE000)+/gu, STRIPPED_MARKER)
      .replace(/\s+/gu, " ")
      .trim();
  } while (context !== previous);
  const trimmed = context
    .replaceAll(STRIPPED_MARKER, " ")
    .replace(/\s+/gu, " ")
    .replace(/^[\s,:·\u2013\u2014]+/u, "")
    .replace(/[\s,:·\u2013\u2014-]+$/u, "")
    .trim();
  return trimmed === report.title || isPrivateSetup(trimmed) ? "" : trimmed;
}

// Each question still has its own identity and dependencies. A single form
// delivers the answers to one run together without grouping private requests,
// native permission cards or decisions already linked to another Action.
export function routeWorkerDecisions(
  store: OrchestrationStore,
  spaceId: SpaceId,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  report: Report,
  resultId: string,
  items: ReportItem[],
  corrected = false,
) {
  const candidates = items.filter(
    (item) =>
      !item.disposition &&
      (item.kind === "decision" || item.kind === "blocker") &&
      !unsafeCandidate.test([item.text, ...(item.options ?? [])].join(" ")),
  );
  if (!candidates.length) return items;
  const owner = store.getThreadAssignment(environmentId, threadId)!;
  const scope = [spaceId, environmentId, threadId, owner.revision, report.projectId, report.checks];
  const groupPrefix = "report-question:group:" + sha256Hex(JSON.stringify(scope)) + ":";
  const native = store.actions.pendingNativeRequests(environmentId, threadId);
  const links = new Map<string, ActionId>();
  const review = new Set<string>();
  const questions: ReportItem[] = [];
  const base = {
    spaceId,
    checkId: report.checkIds.length === 1 ? report.checkIds[0]! : null,
    environmentId,
    threadId,
    source: "engine" as const,
    sourceRef: resultId,
    rank: 12,
    evidence: [],
    effect: null,
    status: "open" as const,
    snoozedUntil: null,
    resolvedBy: null,
    resolution: null,
    undo: null,
    resolvedAt: null,
  };
  // An omitted allowCustom on prose and an explicit true in structured
  // output mean the same thing. Look up both forms of the persisted key.
  const keyFor = (item: ReportItem, explicit = false) =>
    "report-question:" +
    sha256Hex(
      JSON.stringify([
        ...scope,
        itemKey(item.kind, item.text, item.options),
        item.allowCustom === false ? false : explicit ? true : null,
      ]),
    );
  const prior = store.database.db.prepare(`
      SELECT id,dedupe_key,steps_json,kind,status,ask,options_json FROM action
      WHERE status <> 'expired' AND space_id=? AND environment_id=? AND thread_id=?
        AND (dedupe_key GLOB ? OR dedupe_key GLOB ? OR dedupe_key GLOB ?
          OR (? AND kind='input' AND dedupe_key GLOB 'report-question:[0-9a-f]*'
            AND (steps_json <> '[]' OR options_json <> '[]')))
      ORDER BY rowid DESC`);
  function previousQuestion(item: ReportItem, inferred: boolean) {
    const key = keyFor(item) + ":";
    const explicitKey = keyFor(item, true) + ":";
    const prose = inferred && item.kind === "decision" && !item.options?.length;
    const matches = prior.iterate(
      spaceId,
      environmentId,
      threadId,
      key + "*",
      explicitKey + "*",
      groupPrefix + "*",
      Number(prose),
    );
    for (const row of matches) {
      const saved = String(row.dedupe_key);
      if (saved.startsWith(key) || saved.startsWith(explicitKey)) return row;
      if (!saved.startsWith(groupPrefix)) {
        // A single choice uses either inline options or one closed step.
        // Recreate its full scoped key before linking a replay without labels.
        if (itemKey("decision", String(row.ask)) !== item.id) continue;
        const [step] = JSON.parse(String(row.steps_json)) as ActionStep[];
        const choices =
          step?.choices ?? (JSON.parse(String(row.options_json)) as Action["options"]);
        const original = {
          ...item,
          options: choices.map((choice) => choice.label),
          allowCustom: !step,
        };
        if (
          saved.startsWith(keyFor(original) + ":") ||
          saved.startsWith(keyFor(original, true) + ":")
        )
          return row;
        continue;
      }
      const steps = JSON.parse(String(row.steps_json)) as ActionStep[];
      if (
        steps.some(
          (step) => step.id === item.id && step.allowCustomAnswer === (item.allowCustom !== false),
        ) ||
        (prose && replayedChoice(steps, item.id))
      )
        return row;
    }
  }
  // Capture, delayed analysis and corrections share one private step per
  // report. Browser proposals belong to a Project, not the originating
  // thread. Follow the stored link even after the helper prompt or title
  // changes, and respect an answer or manual handoff already in progress.
  function linkedSetup() {
    const row = store.database.db
      .prepare(`
      SELECT a.id FROM worker_result r, json_each(r.items_json) item
      JOIN action a ON a.id=json_extract(item.value,'$.disposition.reference')
      WHERE r.id=? AND r.space_id=? AND r.environment_id=? AND r.thread_id=?
        AND r.assignment_revision=? AND json_extract(r.report_json,'$.projectId') IS ?
        AND json_extract(item.value,'$.disposition.kind')='action'
        AND a.space_id=r.space_id AND a.environment_id=r.environment_id
        AND a.source='engine' AND a.status<>'expired' AND (
          (a.thread_id=r.thread_id AND a.kind='review' AND a.dedupe_key GLOB 'report-question:*')
          OR (a.thread_id IS NULL AND a.kind='approval' AND a.dedupe_key GLOB 'proposal:*'
            AND json_extract(a.effect_json,'$.kind')='launch_thread'
            AND json_extract(a.effect_json,'$.supervisedAssistance')=1
            AND json_extract(a.effect_json,'$.projectId')=? AND a.check_id IS ?))
      ORDER BY a.status IN ('open','snoozed') DESC, a.rowid DESC LIMIT 1`)
      .get(
        resultId,
        spaceId,
        environmentId,
        threadId,
        owner.revision,
        report.projectId ?? null,
        report.projectId ?? null,
        report.checkIds[0] ?? null,
      );
    // getAction also checks the consent deadline when maintenance is delayed.
    const action = row && store.actions.getAction(row.id as ActionId);
    return action?.status === "expired" ? undefined : action?.id;
  }
  let setup: ActionId | undefined;
  for (const item of candidates) {
    const privateStep = isPrivateSetup(
      [item.text, ...(item.options ?? []), item.recommendation?.rationale ?? ""].join("\n"),
    );
    if (!privateStep && item.kind !== "decision") continue;
    const match = (ask: string) => itemKey("decision", ask) === itemKey("decision", item.text);
    const pending = native.find(
      (a) =>
        a.spaceId === spaceId && (match(a.ask) || a.steps.some((step) => match(step.question))),
    );
    if (privateStep && !pending) {
      setup ??= linkedSetup();
      if (setup) {
        links.set(item.id, setup);
        continue;
      }
    }
    const inferred = item.origin === "prose" || item.origin === "analysis";
    const existing = pending ?? previousQuestion(item, inferred);
    if (existing) {
      if (
        privateStep &&
        !pending &&
        existing.kind === "review" &&
        (existing.status === "open" || existing.status === "snoozed")
      )
        setup ??= existing.id as ActionId;
      links.set(item.id, existing.id as ActionId);
      continue;
    }
    if (!privateStep) {
      // An inferred question beside an explicit result, or in a partial
      // failure, needs coordinator review. Do not silently drop it and do
      // not hand it to the person as though the worker had asked them.
      if (
        !corrected &&
        ((inferred && (report.structured || report.nativeStatus === "failed")) ||
          isDraftContext(item.text) ||
          (!item.options?.length &&
            !item.text.endsWith("?") &&
            !explicitDecisionRequest(item.text)))
      ) {
        review.add(item.id);
        continue;
      }
      questions.push(item);
      continue;
    }
    if (
      !setup &&
      report.projectId &&
      store.hasSpaceProject(spaceId, environmentId, report.projectId as ProjectId)
    ) {
      try {
        setup = proposeAssistance(
          store,
          "system:worker_report",
          spaceId,
          environmentId,
          report.projectId as ProjectId,
          "Help the user complete private setup for " +
            report.title +
            ". Keep credentials in the user's browser.",
          report.checkIds[0],
        ).actionId;
      } catch {
        // A person can still sign in directly when assistance is unavailable.
      }
    }
    setup ??= store.actions.upsertAction("system:worker_report", {
      ...base,
      dedupeKey: keyFor(item) + ":" + resultId,
      kind: "review",
      ask: "Complete private setup for " + report.title,
      summary:
        "Open the worker on its machine and sign in privately. Never paste passwords or verification codes into Echo.",
      options: [
        { id: "ready", label: "Setup complete, verify access" },
        { id: "dismiss", label: "Stop here" },
      ],
      steps: [],
      recommendation: null,
    }).id;
    links.set(item.id, setup);
  }
  const first = questions[0];
  if (first) {
    const grouped = questions.length > 1;
    const form = grouped || (first.allowCustom === false && !!first.options?.length);
    const key = grouped
      ? groupPrefix + sha256Hex(JSON.stringify(questions.map((item) => keyFor(item)).sort()))
      : keyFor(first);
    const action: Action = store.actions.upsertAction("system:worker_report", {
      ...base,
      dedupeKey: key + ":" + resultId,
      kind: "input",
      ask: grouped ? report.title + " · " + questions.length + " questions" : first.text,
      // Repeated questions already linked to another Action are not context
      // for this one. Keep only the report's explanation of the new decision.
      summary: contextFor(report, [
        ...questions,
        ...candidates.filter((item) => links.has(item.id)),
      ]),
      options: form ? [] : (first.options ?? []).map((label, i) => ({ id: "choice-" + i, label })),
      steps: form ? questions.map(stepFor) : [],
      recommendation:
        !form && first.recommendation
          ? {
              optionId: "choice-" + first.recommendation.index,
              rationale: first.recommendation.rationale,
            }
          : null,
    });
    for (const item of questions) links.set(item.id, action.id);
  }
  return items.map((item): ReportItem => {
    if (review.has(item.id)) return { ...item, kind: "review", suggestedKind: "decision" };
    const reference = links.get(item.id);
    return reference
      ? {
          ...item,
          disposition: { kind: "action", reference, reason: "Linked decision", at: nowIso() },
        }
      : item;
  });
}
