import type { EchoClientState } from "@echo/client/sync";
import {
  acceptsStepAnswer,
  isReportDecision,
  reportDecisionContext,
  workerThreadTitle,
  type Action,
  type ActionId,
  type ActionLocale,
  type GoalCheckId,
  type OrchestratorWork,
  type ReportItemDecision,
  type ReportItemSelection,
  type WorkerResult,
} from "@echo/contracts";
import { resolveClientActionLocale } from "./actionLocale";
import { actionThreadCurrentInSpace, currentOwner, itemProgress } from "../orchestrator/work";

type Item = WorkerResult["items"][number];

export type ReportCommit = {
  readonly reportVersion: string | undefined;
  readonly answerOnly: boolean;
  readonly reportCommand?: "answer" | "stop";
  readonly recoveryVersion?: string;
};

/** Ordinary coordinator review or input decisions with no attached operation,
 * proposal, or multi-step form. Covers both option picks and written replies
 * (unlike `isReportDecision`, which requires a matching optionId when resolved). */
export function isOrdinaryReviewDecision(action: Action): boolean {
  if (
    (action.spaceId === null &&
      !(action.status === "resolved" && action.resolution?.stopItems?.length)) ||
    action.source !== "orchestrator" ||
    (action.kind !== "review" && action.kind !== "input") ||
    action.dedupeKey.startsWith("goal_proposal:") ||
    action.proposal ||
    action.deliveryId ||
    action.effect ||
    action.steps.length > 0 ||
    action.options.some((option) => option.effect)
  ) {
    return false;
  }
  if (action.status === "open" || action.status === "snoozed") {
    return isReportDecision(action) || (action.options.length === 0 && !action.threadId);
  }
  if (action.status === "resolved") {
    if (action.resolvedBy !== "user") return false;
    if (isReportDecision(action) || action.resolution?.stopItems?.length) return true;
    const hasWrittenNote = Boolean(
      action.resolution?.note?.trim() || action.resolution?.sideChatNote?.trim(),
    );
    const hasOptionId = Boolean(action.resolution?.optionId);
    return !hasOptionId && hasWrittenNote && (action.options.length > 0 || !action.threadId);
  }
  return false;
}

export interface RecordedStopRef {
  readonly resultId: string;
  readonly itemId: string;
}

/** Unique `(resultId, itemId)` pairs recorded on the saved resolution.
 * Stopping, restarting, and stopping the same item again appends a second
 * entry in `stopItems`; deduplicate so counts stay exact. */
export function recordedStopRefs(action: Action): readonly RecordedStopRef[] {
  const stopItems = action.resolution?.stopItems;
  if (!stopItems?.length) return [];
  const seen = new Set<string>();
  const refs: RecordedStopRef[] = [];
  for (const entry of stopItems) {
    for (const itemId of entry.itemIds) {
      const key = JSON.stringify([entry.resultId, itemId]);
      if (seen.has(key)) continue;
      seen.add(key);
      refs.push({ resultId: entry.resultId, itemId });
    }
  }
  return refs;
}

export function recordedStopCount(action: Action): number {
  return recordedStopRefs(action).length;
}

// A freshly loaded report version can postdate the Action on screen if the
// change feed lags. Check both snapshots, even on an answer-only retry.
export function reportCommitFields(action: Action, commit?: ReportCommit) {
  const review = action.reviewRevision ? { expectedReviewRevision: action.reviewRevision } : {};
  if (!commit) return review;
  if (commit.recoveryVersion) return { recoveryVersion: commit.recoveryVersion };
  return {
    ...review,
    expectedDecision: reportDecisionContext(action),
    ...(commit.reportCommand ? { reportCommand: commit.reportCommand } : {}),
    ...(commit.reportVersion ? { reportVersion: commit.reportVersion } : {}),
  };
}

function answerOnlyDetail(action: Action, fr: boolean) {
  const intent = action.options.find(
    (option) => option.id === action.resolution?.optionId,
  )?.reportIntent;
  if (intent === "restart")
    return fr
      ? "Cette réponse n’a relancé aucun élément. Confirmez la reprise dans la décision d’arrêt d’origine."
      : "This answer did not restart any items. Confirm the restart in the original stop decision.";
  return fr ? "Les rappels restent possibles." : "Reminders are still possible.";
}

export function reportStopNotice(action: Action, commit?: ReportCommit) {
  const count = recordedStopCount(action);
  const fr = resolveClientActionLocale(action).locale === "fr";
  if (!count) {
    if (!commit?.answerOnly) {
      const title = reportDecisionListReceipt(action);
      return title
        ? { title, description: answerOnlyDetail(action, fr), type: "success" as const }
        : null;
    }
    return {
      title: fr
        ? "Réponse enregistrée · Aucun suivi arrêté"
        : "Answer saved · No follow-ups stopped",
      description: answerOnlyDetail(action, fr),
      type: "success" as const,
    };
  }
  return {
    title: fr
      ? `Décision enregistrée · ${count} ${count === 1 ? "élément arrêté" : "éléments arrêtés"}`
      : `Decision saved · ${count} ${count === 1 ? "item" : "items"} stopped`,
    description: fr
      ? "Ces éléments resteront à l’arrêt jusqu’à leur reprise depuis l’historique des Actions."
      : "Stopped items can’t run until restarted. Manage them in Actions → By you.",
    type: "success" as const,
  };
}

export function canStopItem(action: Action, item: Item) {
  if (!item.canStop || (item.kind !== "task" && item.kind !== "blocker")) return false;
  return item.disposition?.kind === "blocked"
    ? item.disposition.reference === action.id
    : action.status === "resolved";
}

export function canRestartItem(action: Action, item: Item) {
  const last = item.userDecisions?.at(-1);
  return (
    action.status === "resolved" &&
    item.disposition?.kind === "stopped" &&
    item.disposition.reference === action.id &&
    last?.operation === "stop" &&
    last.actionId === action.id &&
    last.optionId === action.resolution?.optionId
  );
}

export type ItemPrerequisiteStatus = "ready" | "stopped" | "waiting" | "review";

export interface ItemPrerequisiteState {
  readonly status: ItemPrerequisiteStatus;
  readonly stoppedIds: readonly string[];
  readonly hasWaiting: boolean;
  readonly hasReview: boolean;
}

const READY_PREREQUISITE: ItemPrerequisiteState = {
  status: "ready",
  stoppedIds: [],
  hasWaiting: false,
  hasReview: false,
};

function normalizePrerequisiteState(
  state: NonNullable<Item["prerequisiteState"]>,
): ItemPrerequisiteState {
  const stoppedIds = [...state.stoppedIds];
  const hasWaiting = state.hasWaiting;
  const hasReview = state.hasReview;
  const status: ItemPrerequisiteStatus =
    stoppedIds.length > 0 || state.status === "stopped"
      ? "stopped"
      : hasWaiting
        ? "waiting"
        : hasReview
          ? "review"
          : "ready";
  return { status, stoppedIds, hasWaiting, hasReview };
}

const NEGATIVE_DECISION_VALUE =
  /^(?:no|reject|decline|dismiss|blocked|cancel|stop|non|refuser|annuler|arrêter|nein)(?:[.! ]*)$/iu;

type PrerequisiteState = Pick<EchoClientState, "actions" | "threadAssignments"> &
  Partial<Pick<EchoClientState, "checks" | "environments" | "spaces" | "hydrated">>;

function dependencyDecisionStatus(
  state: PrerequisiteState,
  report: WorkerResult,
  dependency: Item,
): ItemPrerequisiteStatus {
  if (dependency.delivery === "stopped") return "stopped";
  if (
    dependency.delivery === "saved" ||
    dependency.delivery === "sending" ||
    dependency.delivery === "waiting"
  )
    return "waiting";
  if (dependency.delivery === "needs_attention") return "review";
  const ref = dependency.disposition?.reference;
  const action = ref ? state.actions?.get(ref as ActionId) : undefined;
  if (
    !action ||
    action.spaceId !== report.spaceId ||
    !actionThreadCurrentInSpace(state, report.spaceId, action)
  )
    return "review";
  if (action.status === "open" || action.status === "snoozed") return "waiting";
  const coordinatorQuestion =
    action.source === "orchestrator" &&
    !action.effect &&
    !action.options.some((option) => option.effect);
  if (action.status === "dismissed") return coordinatorQuestion ? "review" : "stopped";
  if (action.status !== "resolved") return "review";
  const option = action.resolution?.optionId;
  const label = action.options.find((choice) => choice.id === option)?.label;
  const answers = action.resolution?.answers;
  if (
    action.steps.length > 0 &&
    action.source === "engine" &&
    action.dedupeKey.startsWith("report-question:") &&
    (!answers ||
      action.steps.some(
        (step) => !Object.hasOwn(answers, step.id) || !acceptsStepAnswer(step, answers[step.id]!),
      ))
  )
    return "review";
  const stepId = dependency.disposition?.stepId ?? dependency.id;
  const relevantAnswers =
    answers && Object.hasOwn(answers, stepId) ? [answers[stepId]] : Object.values(answers ?? {});
  if (
    !coordinatorQuestion &&
    [option, label, ...(answers ? [] : [action.resolution?.note]), ...relevantAnswers].some(
      (value) => typeof value === "string" && NEGATIVE_DECISION_VALUE.test(value.trim()),
    )
  )
    return "stopped";
  if (
    option === "manual" &&
    action.effect?.kind === "launch_thread" &&
    action.effect.supervisedAssistance
  ) {
    const handoffKey = "handoff:" + action.id;
    let handoff: Action | undefined;
    for (const candidate of state.actions?.values() ?? []) {
      if (candidate.dedupeKey === handoffKey) {
        handoff = candidate;
        break;
      }
    }
    if (!handoff || handoff.spaceId !== report.spaceId || handoff.sourceRef !== action.id)
      return "stopped";
    if (handoff.status === "open" || handoff.status === "snoozed") return "waiting";
    if (handoff.status !== "resolved" || handoff.resolution?.optionId !== "ready") return "stopped";
  }
  if (!action.resolution && !dependency.delivery) return "review";
  return "ready";
}

function directDependencyStatus(
  state: PrerequisiteState | undefined,
  report: WorkerResult,
  dependency: Item | undefined,
): ItemPrerequisiteStatus {
  if (!dependency) return "review";
  const outcome = dependency.disposition;
  if (
    !outcome ||
    outcome.kind === "deferred" ||
    outcome.kind === "blocked" ||
    outcome.kind === "waiting" ||
    outcome.kind === "delegated"
  )
    return "waiting";
  if (outcome.kind === "stopped") return "stopped";
  if (outcome.kind === "extraction_error") return "review";
  if (outcome.kind === "action") {
    return state ? dependencyDecisionStatus(state, report, dependency) : "review";
  }
  if (outcome.kind === "verification") {
    const check =
      state && outcome.reference ? state.checks?.get(outcome.reference as GoalCheckId) : undefined;
    return check?.met && check.status === "active" && check.proofAt ? "ready" : "review";
  }
  return "review";
}

function computeItemPrerequisiteState(
  state: PrerequisiteState | undefined,
  report: WorkerResult,
  byId: ReadonlyMap<string, Item>,
  item: Item,
): ItemPrerequisiteState {
  if (!item.dependsOn?.length) return READY_PREREQUISITE;
  const visited = new Set<string>([item.id]);
  const stoppedIds: string[] = [];
  let hasWaiting = false;
  let hasReview = false;
  const queue = [...item.dependsOn];
  while (queue.length > 0) {
    const depId = queue.shift()!;
    if (visited.has(depId)) continue;
    visited.add(depId);
    const dep = byId.get(depId);
    const status = directDependencyStatus(state, report, dep);
    if (status === "stopped") {
      stoppedIds.push(depId);
    } else if (status === "waiting") {
      hasWaiting = true;
    } else if (status === "review") {
      hasReview = true;
    }
    if (status !== "ready" && dep?.dependsOn?.length) {
      for (const next of dep.dependsOn) {
        if (!visited.has(next)) queue.push(next);
      }
    }
  }
  if (stoppedIds.length > 0) return { status: "stopped", stoppedIds, hasWaiting, hasReview };
  if (hasWaiting) return { status: "waiting", stoppedIds: [], hasWaiting: true, hasReview };
  if (hasReview) return { status: "review", stoppedIds: [], hasWaiting: false, hasReview: true };
  return READY_PREREQUISITE;
}

const decisionReportPrerequisites = new WeakMap<
  DecisionReport,
  ReadonlyMap<string, ItemPrerequisiteState>
>();

interface StoppedPrerequisite {
  readonly actionId: ActionId;
  readonly text: string;
  readonly itemId: string;
}

// Keep names out of the Action snapshot. A server-projected prerequisite ID
// alone is neither a visible name nor a grant to open a different decision.
const visiblePrerequisites = new WeakMap<
  DecisionReport,
  ReadonlyMap<string, StoppedPrerequisite>
>();

export function stoppedPrerequisites(
  report: DecisionReport,
  item: Item,
  checked?: ReadonlySet<string>,
) {
  const visible = visiblePrerequisites.get(report);
  return itemPrerequisiteState(report, item).stoppedIds.flatMap((id) => {
    const dependency = visible?.get(id);
    return dependency && !checked?.has(reportItemKeyById(report, id)) ? [dependency] : [];
  });
}

export function canLookupReportDecision(
  state: Pick<EchoClientState, "threadAssignments"> &
    Partial<Pick<EchoClientState, "spaces" | "environments" | "hydrated">>,
  action: Action,
): boolean {
  if (!isReportDecision(action) || action.spaceId === null) return false;
  const space = state.spaces?.get(action.spaceId);
  if (space ? space.status !== "active" : state.hydrated === true) return false;
  return actionThreadCurrentInSpace(state, action.spaceId, action);
}

/** A pending answer can only stop work explicitly blocked on that Action.
 * Other pending work is opt-in from history, even on the same worker run. */
export function decisionReports(
  state: EchoClientState,
  action: Action,
  reports: readonly WorkerResult[],
  includePending = false,
) {
  if (action.status === "snoozed" || !canLookupReportDecision(state, action)) return [];
  return reports.flatMap((report) => {
    if (
      report.spaceId !== action.spaceId ||
      report.revision === undefined ||
      !currentOwner(state, report)
    )
      return [];
    const byId = new Map(report.items.map((item) => [item.id, item]));
    const items = report.items.filter((item) => {
      if (item.kind !== "task" && item.kind !== "blocker") return false;
      const linked =
        (action.status === "resolved" && item.linkedToDecision === true) ||
        (action.status === "resolved" &&
          item.disposition?.kind === "stopped" &&
          item.disposition.reference === action.id) ||
        (item.disposition?.kind === "blocked" && item.disposition.reference === action.id) ||
        item.userDecisions?.some((decision) => decision.actionId === action.id);
      if (includePending)
        return !linked && action.status === "resolved" && canStopItem(action, item);
      return linked && (action.status === "resolved" || canStopItem(action, item));
    });
    if (!items.length) return [];
    const filtered = { ...report, revision: report.revision, items };
    const prerequisites = new Map<string, ItemPrerequisiteState>();
    const visible = new Map<string, StoppedPrerequisite>();
    for (const item of items) {
      if (item.prerequisiteState) {
        prerequisites.set(item.id, normalizePrerequisiteState(item.prerequisiteState));
      } else if (item.dependsOn?.length) {
        prerequisites.set(item.id, computeItemPrerequisiteState(state, report, byId, item));
      }
      for (const id of prerequisites.get(item.id)?.stoppedIds ?? []) {
        const dependency = byId.get(id);
        const ref = dependency?.disposition?.reference;
        if (visible.has(id) || !dependency || !ref) continue;
        const target = ref === action.id ? action : state.actions.get(ref as ActionId);
        if (
          target?.spaceId === report.spaceId &&
          canLookupReportDecision(state, target) &&
          canRestartItem(target, dependency)
        ) {
          visible.set(id, { actionId: target.id, itemId: dependency.id, text: dependency.text });
        }
      }
    }
    decisionReportPrerequisites.set(filtered, prerequisites);
    visiblePrerequisites.set(filtered, visible);
    return [filtered];
  });
}

export type DecisionReport = ReturnType<typeof decisionReports>[number];

export function reportItemKeyById(report: Pick<DecisionReport, "id" | "revision">, itemId: string) {
  return JSON.stringify([report.id, report.revision, itemId]);
}

export function itemPrerequisiteState(report: DecisionReport, item: Item): ItemPrerequisiteState {
  const cached = decisionReportPrerequisites.get(report)?.get(item.id);
  if (cached) return cached;
  if (item.prerequisiteState) return normalizePrerequisiteState(item.prerequisiteState);
  if (!item.dependsOn?.length) return READY_PREREQUISITE;
  const byId = new Map(report.items.map((entry) => [entry.id, entry]));
  return computeItemPrerequisiteState(undefined, report, byId, item);
}

export function hasUncheckedStoppedPrerequisite(
  report: DecisionReport,
  item: Item,
  checked: ReadonlySet<string>,
): boolean {
  const { status, stoppedIds } = itemPrerequisiteState(report, item);
  return (
    (status === "stopped" && stoppedIds.length === 0) ||
    stoppedIds.some((id) => !checked.has(reportItemKeyById(report, id)))
  );
}

export function prerequisiteStatusLabel(
  prerequisite: ItemPrerequisiteState,
  locale: ActionLocale = "en",
): string | null {
  const fr = locale === "fr";
  switch (prerequisite.status) {
    case "stopped":
      return fr
        ? "Exécution bloquée par un prérequis à l’arrêt"
        : "Blocked by a stopped prerequisite";
    case "waiting":
      return fr ? "En attente d’un prérequis" : "Waiting on an open prerequisite";
    case "review":
      return fr ? "En attente de la vérification d’un prérequis" : "Waiting on prerequisite review";
    case "ready":
      return null;
  }
}

/** An incomplete projection (for example a pending ownership update) must
 * never be treated as an empty list that authorizes automatic submission. */
export function reportsForChoice(
  state: EchoClientState,
  action: Action,
  work: Pick<OrchestratorWork, "results" | "reportItemCount">,
) {
  const reports = decisionReports(state, action, work.results);
  const expected =
    work.reportItemCount ??
    work.results.reduce(
      (count, report) =>
        count +
        report.items.filter(
          (item) =>
            (item.kind === "task" || item.kind === "blocker") &&
            item.disposition?.kind === "blocked" &&
            item.disposition.reference === action.id &&
            item.canStop !== false,
        ).length,
      0,
    );
  return reports.reduce((count, report) => count + report.items.length, 0) === expected
    ? reports
    : null;
}

export function reportItemKey(report: DecisionReport, item: Item) {
  return JSON.stringify([report.id, report.revision, item.id]);
}

const labelKey = (text: string) =>
  text.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();

// Equal timestamps and duplicate items can occur within one run. Derive
// ordinals from stable identities, never from selection, revision or list order.
function duplicateOrdinals(entries: readonly { id: string; label: string }[]) {
  const groups = new Map<string, string[]>();
  for (const { id, label } of entries) {
    const group = groups.get(label);
    if (group) group.push(id);
    else groups.set(label, [id]);
  }
  const ordinals = new Map<string, number>();
  for (const group of groups.values()) {
    if (group.length > 1) group.sort().forEach((id, i) => ordinals.set(id, i + 1));
  }
  return ordinals;
}

/** Label only authorized rows. Compare names across the whole decision before
 * splitting it into stopped and remaining work, including on a later restart. */
export function labelDecisionReports(
  reports: readonly DecisionReport[],
  locale: ActionLocale = "en",
) {
  const fr = locale === "fr";
  const names = new Set<string>();
  const repeatedNames = new Set<string>();
  const sources = reports.map((report) => {
    for (const item of report.items) {
      const name = labelKey(item.text);
      if (names.has(name)) repeatedNames.add(name);
      names.add(name);
    }
    const name = workerThreadTitle(report.title, report.threadId);
    const title =
      name && name !== report.id && name !== report.runId
        ? name
        : fr
          ? "Rapport de l’agent"
          : "Worker report";
    const date = new Date(report.completedAt);
    const time = Number.isFinite(date.getTime())
      ? date.toLocaleString(fr ? "fr-FR" : undefined)
      : fr
        ? "Date inconnue"
        : "Time unavailable";
    return { report, title, time };
  });
  const repeatedTitles = duplicateOrdinals(
    sources.map(({ report, title }) => ({ id: report.id, label: labelKey(title) })),
  );
  const sameTime = duplicateOrdinals(
    sources.map(({ report, title, time }) => ({
      id: report.id,
      label: labelKey(title) + "\n" + time,
    })),
  );
  return sources.map(({ report, title, time }) => {
    const number = sameTime.get(report.id);
    const heading = number ? `${title} · ${fr ? "Rapport" : "Report"} ${number}` : title;
    const source = repeatedTitles.has(report.id) ? `${heading} · ${time}` : heading;
    const numbers = duplicateOrdinals(
      report.items.map((item) => ({ id: item.id, label: labelKey(item.text) })),
    );
    const items = report.items.map((item) => {
      const ordinal = numbers.get(item.id);
      const text = ordinal ? `${item.text} · ${fr ? "Élément" : "Item"} ${ordinal}` : item.text;
      const label = repeatedNames.has(labelKey(item.text)) ? `${text} (${source})` : text;
      return { item, text, label };
    });
    return { report, heading, time, source, items };
  });
}

/** Never carry a check mark across report revisions or silently drop a stale selection. */
export function selectedItems(
  action: Action,
  reports: readonly DecisionReport[],
  checked: ReadonlySet<string>,
  operation: "stop" | "restart" = "stop",
): ReportItemSelection[] | null {
  const eligible = operation === "restart" ? canRestartItem : canStopItem;
  const selection: ReportItemSelection[] = [];
  let count = 0;
  for (const report of reports) {
    const itemIds = report.items
      .filter((item) => eligible(action, item) && checked.has(reportItemKey(report, item)))
      .map((item) => item.id);
    if (!itemIds.length) continue;
    if (itemIds.length > 256) return null;
    count += itemIds.length;
    selection.push({ resultId: report.id, revision: report.revision, itemIds });
  }
  const limit = operation === "restart" ? 256 : action.status === "resolved" ? 1 : 80;
  if (count !== checked.size || selection.length > limit) return null;
  return selection;
}

const maxInlineNames = 3;

function formatItemNameList(names: readonly string[], fr: boolean): string {
  const maxListed = maxInlineNames;
  const cleaned = names.map((name) => name.trim()).filter(Boolean);
  if (fr) {
    const quoted = cleaned.map((name) => `« ${name} »`);
    if (quoted.length > maxListed)
      return `${quoted.slice(0, maxListed - 1).join(", ")} et ${quoted.length - maxListed + 1} autres`;
    return quoted.length <= 1
      ? (quoted[0] ?? "")
      : `${quoted.slice(0, -1).join(", ")} et ${quoted.at(-1)}`;
  }
  if (cleaned.length === 0) return "";
  if (cleaned.length === 1) return `“${cleaned[0]}”`;
  if (cleaned.length === 2) return `“${cleaned[0]}” and “${cleaned[1]}”`;
  if (cleaned.length <= maxListed) {
    return `${cleaned
      .slice(0, -1)
      .map((name) => `“${name}”`)
      .join(", ")}, and “${cleaned.at(-1)}”`;
  }
  const shown = cleaned
    .slice(0, maxListed - 1)
    .map((name) => `“${name}”`)
    .join(", ");
  const rest = cleaned.length - (maxListed - 1);
  return `${shown}, and ${rest} more`;
}

export interface PendingDecisionPreview {
  readonly decision: string;
  readonly work: string;
  readonly followUps: string;
  readonly more?: readonly { key: string; label: string; stop: boolean }[];
}

/** Live three-line preview shown before saving an ordinary coordinator review.
 * Never infers execution, delivery, cancellation, or completion from wording. */
export function buildPendingDecisionPreview({
  optionLabel,
  reports,
  checked,
  action,
  loading,
  readFailed,
  outdated,
  locale = "en",
}: {
  readonly optionLabel: string;
  readonly reports: readonly DecisionReport[];
  readonly checked: ReadonlySet<string>;
  readonly action: Action;
  readonly loading: boolean;
  readonly readFailed: boolean;
  readonly outdated: boolean;
  readonly locale?: ActionLocale;
}): PendingDecisionPreview {
  const fr = locale === "fr";
  const work = fr
    ? "Votre décision sera transmise au coordinateur. Aucune opération automatique n’est prévue."
    : "Queue this decision for the coordinator. No automated operation is attached.";
  if (loading) {
    return {
      decision: optionLabel,
      work,
      followUps: fr ? "Vérification des suivis liés…" : "Checking linked follow-ups…",
    };
  }
  if (readFailed) {
    return {
      decision: optionLabel,
      work,
      followUps: fr
        ? "Impossible de vérifier les suivis actuels. Enregistrer seulement votre réponse les laisse en attente."
        : "Current linked follow-ups couldn't be verified. Saving answer only leaves follow-ups eligible.",
    };
  }
  if (outdated) {
    return {
      decision: optionLabel,
      work,
      followUps: fr
        ? "Les suivis sélectionnés ont changé. Retirez les sélections périmées, puis vérifiez la liste actuelle."
        : "Selected follow-ups changed. Clear outdated checks and review the current list before saving.",
    };
  }
  const stoppable = labelDecisionReports(reports, locale).flatMap(({ report, items }) =>
    items
      .filter(({ item }) => canStopItem(action, item))
      .map(({ item, label }) => ({ key: reportItemKey(report, item), text: label })),
  );
  if (stoppable.length === 0) {
    return {
      decision: optionLabel,
      work,
      followUps: fr ? "Aucun suivi lié à arrêter." : "No linked follow-ups to stop.",
    };
  }
  const selected = stoppable.filter((entry) => checked.has(entry.key));
  const remaining = stoppable.filter((entry) => !checked.has(entry.key));
  const omitted = (entries: typeof stoppable, stop: boolean) =>
    entries.length <= maxInlineNames
      ? []
      : entries.slice(maxInlineNames - 1).map(({ key, text }) => ({ key, label: text, stop }));
  const more = [...omitted(selected, true), ...omitted(remaining, false)];
  const selectedNames = selected.map((entry) => entry.text);
  const remainingNames = remaining.map((entry) => entry.text);

  const chosen = formatItemNameList(selectedNames, fr);
  const rest = formatItemNameList(remainingNames, fr);
  const stop =
    selected.length === 0
      ? fr
        ? "Aucun suivi arrêté."
        : "No follow-ups stopped."
      : fr
        ? `Après confirmation, ces suivis resteront à l’arrêt jusqu’à leur reprise · ${chosen}.`
        : `If you confirm the stop, ${chosen} cannot run until restarted.`;
  const followUps =
    remaining.length === 0
      ? stop
      : fr
        ? `${stop} Suivis laissés en attente · ${rest}.`
        : `${stop} Leave ${rest} eligible.`;
  return {
    decision: optionLabel,
    work,
    followUps,
    ...(more.length ? { more } : {}),
  };
}

/** Compact saved receipt line for Actions → By you so written replies,
 * answer-only saves, and explicit stops are immediately distinguishable. */
export function reportDecisionListReceipt(
  action: Action,
  locale: ActionLocale = resolveClientActionLocale(action).locale,
): string | null {
  const fr = locale === "fr";
  if (action.status !== "resolved" || !isOrdinaryReviewDecision(action)) return null;
  const count = recordedStopCount(action);
  if (count > 0) {
    return fr
      ? `Réponse enregistrée · ${count} ${count === 1 ? "arrêt enregistré" : "arrêts enregistrés"}`
      : `Answer saved · ${count} ${count === 1 ? "stop" : "stops"} recorded`;
  }
  if (
    !action.resolution?.optionId &&
    (action.resolution?.note?.trim() || action.resolution?.sideChatNote?.trim())
  ) {
    return fr
      ? "Réponse écrite enregistrée · Aucun suivi arrêté"
      : "Written reply saved · No follow-ups stopped";
  }
  return fr ? "Réponse enregistrée · Aucun suivi arrêté" : "Answer saved · No follow-ups stopped";
}

function initialStopLabelForPhase(
  phase: ReportItemDecision["phase"],
  fr: boolean,
): StoppedFollowUpReceiptItem["initialStopLabel"] {
  if (phase === "initial") return fr ? "Arrêté avec cette réponse" : "Stopped with this answer";
  if (phase === "later")
    return fr ? "Arrêté après cette réponse" : "Stopped later under this answer";
  return fr ? "Arrêté dans le cadre de cette décision" : "Stopped under this answer";
}

export function formatReportItemDecisionLabel(
  action: Action,
  decision: ReportItemDecision,
  hasPriorStopForAction: boolean,
  locale: ActionLocale = "en",
): string {
  const fr = locale === "fr";
  if (decision.actionId !== action.id) {
    return decision.operation === "stop"
      ? fr
        ? "Arrêté"
        : "Stopped"
      : fr
        ? "Relancé"
        : "Restarted";
  }
  if (decision.operation === "restart")
    return fr ? "Reprise confirmée plus tard" : "Restarted later";
  if (hasPriorStopForAction) return fr ? "Arrêté à nouveau" : "Stopped again later";
  return initialStopLabelForPhase(decision.phase, fr);
}

export interface StoppedFollowUpReceiptItem {
  readonly key: string;
  readonly resultId: string;
  readonly itemId: string;
  readonly kind: "task" | "blocker";
  readonly text: string;
  readonly reportTitle: string;
  readonly initialStopLabel: string;
  readonly initialStopAt: string | null;
  readonly laterChanges: readonly {
    readonly key: string;
    readonly label: string;
    readonly at: string | null;
  }[];
  readonly currentStatus: string | null;
  readonly blocked: boolean;
  readonly prerequisites: readonly StoppedPrerequisite[];
}

export interface PendingLinkedFollowUpItem {
  readonly key: string;
  readonly resultId: string;
  readonly itemId: string;
  readonly kind: "task" | "blocker";
  readonly text: string;
  readonly reportTitle: string;
  readonly status: string;
  readonly prerequisites: readonly StoppedPrerequisite[];
}

export interface SavedDecisionReceipt {
  readonly summaryHeadline: string;
  readonly decisionKind: "option" | "written_reply";
  readonly workStatus: string;
  readonly followUpsSummary: string;
  readonly stoppedItems: readonly StoppedFollowUpReceiptItem[];
  readonly unavailableStoppedCount: number;
  readonly unstoppedLinkedItems: readonly PendingLinkedFollowUpItem[];
  readonly lookupState: "ready" | "loading" | "error";
  readonly statusNotice: string | null;
}

function describeLaterItemStatus(
  action: Action,
  item: Item,
  lastOperation: "stop" | "restart" | null,
  prerequisite: ItemPrerequisiteState,
  locale: ActionLocale,
): string | null {
  if (item.disposition?.kind === "stopped") {
    return item.disposition.reference === action.id
      ? null
      : locale === "fr"
        ? "Arrêté par une autre décision"
        : "Stopped by another decision";
  }
  if (!item.disposition) {
    const prereqStatus = prerequisiteStatusLabel(prerequisite, locale);
    if (prereqStatus) return prereqStatus;
    return lastOperation === "restart" ? null : locale === "fr" ? "À examiner" : "Pending review";
  }
  if (item.disposition.kind === "deferred" && prerequisite.status === "stopped") {
    return prerequisiteStatusLabel(prerequisite, locale);
  }
  if (item.disposition.kind === "blocked" && item.disposition.reference !== action.id) {
    return locale === "fr" ? "En attente d’une autre décision" : "Waiting on another Action";
  }
  return itemProgress(item, null, locale);
}

function describeUnstoppedLinkedStatus(
  action: Action,
  item: Item,
  prerequisite: ItemPrerequisiteState,
  locale: ActionLocale,
): string {
  if (item.disposition?.kind === "blocked" && item.disposition.reference !== action.id) {
    return locale === "fr" ? "En attente d’une autre décision" : "Waiting on another Action";
  }
  if (item.disposition?.kind === "stopped" && item.disposition.reference !== action.id) {
    return locale === "fr" ? "Arrêté par une autre décision" : "Stopped by another decision";
  }
  const prereqStatus =
    !item.disposition ||
    item.disposition.kind === "deferred" ||
    (item.disposition.kind === "blocked" && item.disposition.reference === action.id)
      ? prerequisiteStatusLabel(prerequisite, locale)
      : null;
  if (canStopItem(action, item)) {
    if (locale === "fr")
      return prereqStatus ? `Arrêt possible · ${prereqStatus}` : "Toujours en attente";
    return prereqStatus ? `Eligible to stop · ${prereqStatus}` : "Still eligible";
  }
  return prereqStatus ?? itemProgress(item, null, locale);
}

/** Build the persisted receipt for a resolved ordinary coordinator review.
 * Preserves confirmed stops alongside separate later restarts, respects access
 * changes, distinguishes read failures from zero stops, and works with older records. */
export function buildSavedDecisionReceipt({
  action,
  reports,
  lookup,
  locale = resolveClientActionLocale(action).locale,
}: {
  readonly action: Action;
  readonly reports: readonly DecisionReport[];
  readonly locale?: ActionLocale;
  readonly lookup: "not_needed" | "loading" | "ready" | "error";
}): SavedDecisionReceipt | null {
  if (action.status !== "resolved" || !isOrdinaryReviewDecision(action)) return null;

  const fr = locale === "fr";
  const listReceipt = reportDecisionListReceipt(action, locale)!;
  const workStatus = fr
    ? "Réponse en attente de transmission au coordinateur. Aucune opération automatique n’était prévue. L’exécution reste à vérifier."
    : "Queued for the coordinator. No automated operation was attached. Coordinator execution is not confirmed here.";
  const isWrittenReply =
    !action.resolution?.optionId &&
    Boolean(action.resolution?.note?.trim() || action.resolution?.sideChatNote?.trim());

  if (isWrittenReply && !recordedStopCount(action)) {
    return {
      summaryHeadline: listReceipt,
      decisionKind: "written_reply",
      workStatus,
      followUpsSummary: fr
        ? "Aucun suivi arrêté par cette réponse. Les suivis liés restent en attente."
        : "No follow-ups stopped by this answer. Written replies leave linked follow-ups eligible.",
      stoppedItems: [],
      unavailableStoppedCount: 0,
      unstoppedLinkedItems: [],
      lookupState: "ready",
      statusNotice: null,
    };
  }

  const recordedRefs = recordedStopRefs(action);
  const recordedCount = recordedRefs.length;

  if (lookup === "not_needed") {
    return {
      summaryHeadline: listReceipt,
      decisionKind: "option",
      workStatus: fr
        ? "Réponse enregistrée. Aucune opération automatique n’était prévue."
        : "Your answer was saved. No automated operation was attached.",
      followUpsSummary: fr
        ? "Le détail des suivis de cette décision est indisponible."
        : "Current follow-up details are unavailable for this decision.",
      stoppedItems: [],
      unavailableStoppedCount: recordedCount,
      unstoppedLinkedItems: [],
      lookupState: "ready",
      statusNotice: null,
    };
  }
  if (lookup === "loading") {
    return {
      summaryHeadline:
        recordedCount > 0
          ? listReceipt
          : fr
            ? "Réponse enregistrée · Vérification des suivis…"
            : "Answer saved · Checking follow-up status…",
      decisionKind: "option",
      workStatus,
      followUpsSummary:
        recordedCount > 0
          ? fr
            ? "Chargement des suivis arrêtés…"
            : "Loading stopped follow-up details…"
          : fr
            ? "Vérification des suivis liés…"
            : "Checking linked follow-ups…",
      stoppedItems: [],
      unavailableStoppedCount: 0,
      unstoppedLinkedItems: [],
      lookupState: "loading",
      statusNotice: null,
    };
  }

  if (lookup === "error") {
    return {
      summaryHeadline:
        recordedCount > 0
          ? listReceipt
          : fr
            ? "Réponse enregistrée · État des suivis indisponible"
            : "Answer saved · Follow-up status unavailable",
      decisionKind: "option",
      workStatus,
      followUpsSummary:
        recordedCount > 0
          ? fr
            ? `Nombre de suivis arrêtés · ${recordedCount}. Noms et état actuel indisponibles.`
            : `${recordedCount} ${recordedCount === 1 ? "follow-up" : "follow-ups"} recorded as stopped. Item names and current status couldn't be loaded.`
          : fr
            ? "Aucun arrêt enregistré. Impossible de vérifier l’état actuel des suivis."
            : "No stops are recorded on this answer, but current follow-up status couldn't be verified.",
      stoppedItems: [],
      unavailableStoppedCount: 0,
      unstoppedLinkedItems: [],
      lookupState: "error",
      statusNotice:
        recordedCount > 0
          ? fr
            ? "Impossible de charger le détail des suivis ou de vérifier les changements ultérieurs."
            : "Couldn't load follow-up details or check whether anything changed later."
          : fr
            ? "Impossible de charger les suivis liés ou de vérifier leur état actuel."
            : "Couldn't load linked follow-ups or verify current status.",
    };
  }

  const pairKey = (resultId: string, itemId: string) => JSON.stringify([resultId, itemId]);
  const recordedKeys = new Set(recordedRefs.map((ref) => pairKey(ref.resultId, ref.itemId)));
  const matchedRecordedKeys = new Set<string>();
  const stoppedItems: StoppedFollowUpReceiptItem[] = [];
  const unstoppedLinkedItems: PendingLinkedFollowUpItem[] = [];

  let withAnswerCount = 0;
  let laterOnlyCount = 0;
  let restartedCount = 0;
  let stoppedAgainCount = 0;
  for (const { report, source: reportTitle, items } of labelDecisionReports(reports, locale)) {
    for (const { item, text } of items) {
      if (item.kind !== "task" && item.kind !== "blocker") continue;
      const key = pairKey(report.id, item.id);
      const decisions = (item.userDecisions ?? []).filter((d) => d.actionId === action.id);
      const firstStopIdx = decisions.findIndex((d) => d.operation === "stop");
      const stoppedByDisposition =
        item.disposition?.kind === "stopped" && item.disposition.reference === action.id;
      const wasStopped = firstStopIdx !== -1 || recordedKeys.has(key) || stoppedByDisposition;

      if (wasStopped) {
        if (recordedKeys.has(key)) matchedRecordedKeys.add(key);
        const firstStop = firstStopIdx !== -1 ? decisions[firstStopIdx] : undefined;
        const initialStopAt =
          firstStop?.at ?? (stoppedByDisposition ? (item.disposition?.at ?? null) : null);
        if (firstStop?.phase === "initial") withAnswerCount++;
        if (firstStop?.phase === "later") laterOnlyCount++;
        const initialStopLabel = initialStopLabelForPhase(firstStop?.phase, fr);
        const laterChanges: Array<StoppedFollowUpReceiptItem["laterChanges"][number]> = [];
        if (firstStopIdx !== -1) {
          for (let i = firstStopIdx + 1; i < decisions.length; i++) {
            const entry = decisions[i]!;
            laterChanges.push({
              key: JSON.stringify([entry.actionId, entry.operation, entry.at, i]),
              label: formatReportItemDecisionLabel(action, entry, true, locale),
              at: entry.at,
            });
          }
        }
        const lastOp = decisions.at(-1)?.operation ?? null;
        const prerequisite = itemPrerequisiteState(report, item);
        if (laterChanges.length && lastOp === "restart") restartedCount++;
        if (laterChanges.length && lastOp === "stop") stoppedAgainCount++;
        const blocked =
          (!item.disposition || item.disposition.kind === "deferred") &&
          prerequisite.status === "stopped";
        stoppedItems.push({
          key,
          resultId: report.id,
          itemId: item.id,
          kind: item.kind,
          text,
          reportTitle,
          initialStopLabel,
          initialStopAt,
          laterChanges,
          currentStatus: describeLaterItemStatus(action, item, lastOp, prerequisite, locale),
          blocked,
          prerequisites: blocked ? stoppedPrerequisites(report, item) : [],
        });
        continue;
      }

      if (
        item.linkedToDecision === true ||
        (item.disposition?.kind === "blocked" && item.disposition.reference === action.id)
      ) {
        const prerequisite = itemPrerequisiteState(report, item);
        unstoppedLinkedItems.push({
          key,
          resultId: report.id,
          itemId: item.id,
          kind: item.kind,
          text,
          reportTitle,
          status: describeUnstoppedLinkedStatus(action, item, prerequisite, locale),
          prerequisites:
            !item.disposition || item.disposition.kind === "deferred"
              ? stoppedPrerequisites(report, item)
              : [],
        });
      }
    }
  }

  const unavailableStoppedCount = Math.max(0, recordedKeys.size - matchedRecordedKeys.size);
  const totalStopped = stoppedItems.length + unavailableStoppedCount;

  if (totalStopped === 0) {
    return {
      summaryHeadline: listReceipt,
      decisionKind: "option",
      workStatus,
      followUpsSummary: `${fr ? "Aucun suivi arrêté par cette réponse." : "No follow-ups stopped by this answer."} ${answerOnlyDetail(action, fr)}`,
      stoppedItems: [],
      unavailableStoppedCount: 0,
      unstoppedLinkedItems,
      lookupState: "ready",
      statusNotice: null,
    };
  }

  const plural = (count: number) => (count === 1 ? "follow-up" : "follow-ups");
  const unknownPhaseCount = stoppedItems.length - withAnswerCount - laterOnlyCount;

  if (fr) {
    const details = [];
    if (withAnswerCount > 0) details.push(`Arrêts avec la réponse · ${withAnswerCount}`);
    if (laterOnlyCount > 0) details.push(`Arrêts ultérieurs · ${laterOnlyCount}`);
    if (unknownPhaseCount > 0) details.push(`Arrêts sans date précise · ${unknownPhaseCount}`);
    if (restartedCount > 0) details.push(`Reprises confirmées depuis · ${restartedCount}`);
    if (stoppedAgainCount > 0) details.push(`Nouveaux arrêts après reprise · ${stoppedAgainCount}`);
    if (unavailableStoppedCount > 0)
      details.push(`Suivis arrêtés devenus inaccessibles · ${unavailableStoppedCount}`);
    return {
      summaryHeadline: `Réponse enregistrée · ${totalStopped} ${totalStopped === 1 ? "arrêt enregistré" : "arrêts enregistrés"}`,
      decisionKind: "option",
      workStatus,
      followUpsSummary: details.join(". ") + ".",
      stoppedItems,
      unavailableStoppedCount,
      unstoppedLinkedItems,
      lookupState: "ready",
      statusNotice:
        unavailableStoppedCount > 0
          ? "Les rapports sources inaccessibles ne permettent pas de vérifier l’état actuel de ces suivis."
          : null,
    };
  }
  const summaryHeadline =
    unavailableStoppedCount > 0 || restartedCount > 0
      ? `Answer saved · ${totalStopped} ${totalStopped === 1 ? "stop" : "stops"} recorded`
      : withAnswerCount === 0 && unknownPhaseCount === 0 && laterOnlyCount > 0
        ? `Answer saved · ${totalStopped} ${plural(totalStopped)} stopped later`
        : `Answer saved · ${totalStopped} ${plural(totalStopped)} stopped`;

  let followUpsSummary: string;
  let statusNotice: string | null = null;

  if (stoppedItems.length === 0 && unavailableStoppedCount > 0) {
    followUpsSummary = `${unavailableStoppedCount} ${plural(unavailableStoppedCount)} recorded as stopped, but the source report is no longer accessible here.`;
    statusNotice =
      "Current status and item details are unavailable because the source report is no longer accessible in this Space.";
  } else {
    let base: string;
    if (unavailableStoppedCount > 0) {
      base = `${totalStopped} ${plural(totalStopped)} recorded as stopped`;
    } else {
      const parts: string[] = [];
      if (withAnswerCount > 0) {
        parts.push(`${withAnswerCount} ${plural(withAnswerCount)} stopped with this answer`);
      }
      if (unknownPhaseCount > 0) {
        parts.push(
          parts.length === 0
            ? `${unknownPhaseCount} ${plural(unknownPhaseCount)} stopped under this answer`
            : `${unknownPhaseCount} stopped under this answer`,
        );
      }
      if (laterOnlyCount > 0) {
        parts.push(
          parts.length === 0
            ? `${laterOnlyCount} ${plural(laterOnlyCount)} stopped later under this answer`
            : `${laterOnlyCount} stopped later`,
        );
      }
      base = parts.join("; ");
    }
    const laterNotes: string[] = [];
    if (restartedCount > 0) laterNotes.push(`${restartedCount} restarted later`);
    if (stoppedAgainCount > 0) laterNotes.push(`${stoppedAgainCount} restarted and stopped again`);
    const laterSuffix = laterNotes.length > 0 ? ` (${laterNotes.join(", ")})` : "";
    followUpsSummary = `${base}${laterSuffix}.`;
    if (unavailableStoppedCount > 0) {
      statusNotice = `${unavailableStoppedCount} other stopped ${unavailableStoppedCount === 1 ? "follow-up is" : "follow-ups are"} no longer accessible in this Space; current status is unavailable.`;
    }
  }

  return {
    summaryHeadline,
    decisionKind: "option",
    workStatus,
    followUpsSummary,
    stoppedItems,
    unavailableStoppedCount,
    unstoppedLinkedItems,
    lookupState: "ready",
    statusNotice,
  };
}
