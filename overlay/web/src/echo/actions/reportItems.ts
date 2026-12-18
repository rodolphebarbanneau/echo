import type { EchoClientState } from "@echo/client/sync";
import {
  acceptsStepAnswer,
  isReportDecision,
  reportDecisionContext,
  workerThreadTitle,
  type Action,
  type ActionId,
  type GoalCheckId,
  type OrchestratorWork,
  type ReportItemDecision,
  type ReportItemSelection,
  type WorkerResult,
} from "@echo/contracts";
import { actionThreadCurrentInSpace, currentOwner, itemProgress } from "../orchestrator/work";

type Item = WorkerResult["items"][number];

export type ReportCommit = {
  readonly reportVersion: string | undefined;
  readonly answerOnly: boolean;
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
    ...(commit.reportVersion ? { reportVersion: commit.reportVersion } : {}),
  };
}

export function reportStopNotice(action: Action, commit?: ReportCommit) {
  const count = recordedStopCount(action);
  if (!count) {
    if (!commit?.answerOnly) {
      const title = reportDecisionListReceipt(action);
      return title ? { title, type: "success" as const } : null;
    }
    return {
      title: "Answer saved · No follow-ups stopped",
      description: "Manage pending items in Actions → By you.",
      type: "success" as const,
    };
  }
  return {
    title: `Decision saved · ${count} ${count === 1 ? "item" : "items"} stopped`,
    description: "Stopped items can’t run until restarted. Manage them in Actions → By you.",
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
    for (const item of items) {
      if (item.prerequisiteState) {
        prerequisites.set(item.id, normalizePrerequisiteState(item.prerequisiteState));
      } else if (item.dependsOn?.length) {
        prerequisites.set(item.id, computeItemPrerequisiteState(state, report, byId, item));
      }
    }
    decisionReportPrerequisites.set(filtered, prerequisites);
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
  const { stoppedIds } = itemPrerequisiteState(report, item);
  return stoppedIds.some((id) => !checked.has(reportItemKeyById(report, id)));
}

export function prerequisiteStatusLabel(prerequisite: ItemPrerequisiteState): string | null {
  switch (prerequisite.status) {
    case "stopped":
      return "Blocked by a stopped prerequisite";
    case "waiting":
      return "Waiting on an open prerequisite";
    case "review":
      return "Waiting on prerequisite review";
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
export function labelDecisionReports(reports: readonly DecisionReport[]) {
  const names = new Set<string>();
  const repeatedNames = new Set<string>();
  const sources = reports.map((report) => {
    for (const item of report.items) {
      const name = labelKey(item.text);
      if (names.has(name)) repeatedNames.add(name);
      names.add(name);
    }
    const name = workerThreadTitle(report.title, report.threadId);
    const title = name && name !== report.id && name !== report.runId ? name : "Worker report";
    const date = new Date(report.completedAt);
    const time = Number.isFinite(date.getTime()) ? date.toLocaleString() : "Time unavailable";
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
    const heading = number ? `${title} · Report ${number}` : title;
    const source = repeatedTitles.has(report.id) ? `${heading} · ${time}` : heading;
    const numbers = duplicateOrdinals(
      report.items.map((item) => ({ id: item.id, label: labelKey(item.text) })),
    );
    const items = report.items.map((item) => {
      const ordinal = numbers.get(item.id);
      const text = ordinal ? `${item.text} · Item ${ordinal}` : item.text;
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

function formatItemNameList(names: readonly string[], maxListed = maxInlineNames): string {
  const cleaned = names.map((name) => name.trim()).filter(Boolean);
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
}: {
  readonly optionLabel: string;
  readonly reports: readonly DecisionReport[];
  readonly checked: ReadonlySet<string>;
  readonly action: Action;
  readonly loading: boolean;
  readonly readFailed: boolean;
  readonly outdated: boolean;
}): PendingDecisionPreview {
  const work = "Queue this decision for the coordinator. No automated operation is attached.";
  if (loading) {
    return {
      decision: optionLabel,
      work,
      followUps: "Checking linked follow-ups…",
    };
  }
  if (readFailed) {
    return {
      decision: optionLabel,
      work,
      followUps:
        "Current linked follow-ups couldn't be verified. Saving answer only leaves follow-ups eligible.",
    };
  }
  if (outdated) {
    return {
      decision: optionLabel,
      work,
      followUps:
        "Selected follow-ups changed. Clear outdated checks and review the current list before saving.",
    };
  }
  const stoppable = labelDecisionReports(reports).flatMap(({ report, items }) =>
    items
      .filter(({ item }) => canStopItem(action, item))
      .map(({ item, label }) => ({ key: reportItemKey(report, item), text: label })),
  );
  if (stoppable.length === 0) {
    return {
      decision: optionLabel,
      work,
      followUps: "No linked follow-ups to stop.",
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

  const followUps =
    selectedNames.length === 0
      ? `No follow-ups stopped. Leave ${formatItemNameList(remainingNames)} eligible.`
      : remainingNames.length === 0
        ? `If you confirm the stop, ${formatItemNameList(selectedNames)} cannot run until restarted.`
        : `If you confirm the stop, ${formatItemNameList(selectedNames)} cannot run until restarted. Leave ${formatItemNameList(remainingNames)} eligible.`;
  return {
    decision: optionLabel,
    work,
    followUps,
    ...(more.length ? { more } : {}),
  };
}

/** Compact saved receipt line for Actions → By you so written replies,
 * answer-only saves, and explicit stops are immediately distinguishable. */
export function reportDecisionListReceipt(action: Action): string | null {
  if (action.status !== "resolved" || !isOrdinaryReviewDecision(action)) return null;
  const count = recordedStopCount(action);
  if (count > 0) {
    return `Answer saved · ${count} ${count === 1 ? "stop" : "stops"} recorded`;
  }
  if (
    !action.resolution?.optionId &&
    (action.resolution?.note?.trim() || action.resolution?.sideChatNote?.trim())
  ) {
    return "Written reply saved · No follow-ups stopped";
  }
  return "Answer saved · No follow-ups stopped";
}

function initialStopLabelForPhase(
  phase: ReportItemDecision["phase"],
): StoppedFollowUpReceiptItem["initialStopLabel"] {
  if (phase === "initial") return "Stopped with this answer";
  if (phase === "later") return "Stopped later under this answer";
  return "Stopped under this answer";
}

export function formatReportItemDecisionLabel(
  action: Action,
  decision: ReportItemDecision,
  hasPriorStopForAction: boolean,
): string {
  if (decision.actionId !== action.id) {
    return decision.operation === "stop" ? "Stopped" : "Restarted";
  }
  if (decision.operation === "restart") return "Restarted later";
  if (hasPriorStopForAction) return "Stopped again later";
  return initialStopLabelForPhase(decision.phase);
}

export interface StoppedFollowUpReceiptItem {
  readonly key: string;
  readonly resultId: string;
  readonly itemId: string;
  readonly kind: "task" | "blocker";
  readonly text: string;
  readonly reportTitle: string;
  readonly initialStopLabel:
    | "Stopped with this answer"
    | "Stopped later under this answer"
    | "Stopped under this answer";
  readonly initialStopAt: string | null;
  readonly laterChanges: readonly {
    readonly key: string;
    readonly label: "Restarted later" | "Stopped again later";
    readonly at: string | null;
  }[];
  readonly currentStatus: string | null;
}

export interface PendingLinkedFollowUpItem {
  readonly key: string;
  readonly resultId: string;
  readonly itemId: string;
  readonly kind: "task" | "blocker";
  readonly text: string;
  readonly reportTitle: string;
  readonly status: string;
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
): string | null {
  if (item.disposition?.kind === "stopped") {
    return item.disposition.reference === action.id ? null : "Stopped by another decision";
  }
  if (!item.disposition) {
    const prereqStatus = prerequisiteStatusLabel(prerequisite);
    if (prereqStatus) return prereqStatus;
    return lastOperation === "restart" ? null : "Pending review";
  }
  if (item.disposition.kind === "deferred" && prerequisite.status === "stopped") {
    return "Blocked by a stopped prerequisite";
  }
  if (item.disposition.kind === "blocked" && item.disposition.reference !== action.id) {
    return "Waiting on another Action";
  }
  return itemProgress(item, null);
}

function describeUnstoppedLinkedStatus(
  action: Action,
  item: Item,
  prerequisite: ItemPrerequisiteState,
): string {
  if (item.disposition?.kind === "blocked" && item.disposition.reference !== action.id) {
    return "Waiting on another Action";
  }
  if (item.disposition?.kind === "stopped" && item.disposition.reference !== action.id) {
    return "Stopped by another decision";
  }
  const prereqStatus =
    !item.disposition ||
    item.disposition.kind === "deferred" ||
    (item.disposition.kind === "blocked" && item.disposition.reference === action.id)
      ? prerequisiteStatusLabel(prerequisite)
      : null;
  if (canStopItem(action, item)) {
    return prereqStatus ? `Eligible to stop · ${prereqStatus}` : "Still eligible";
  }
  return prereqStatus ?? itemProgress(item, null);
}

/** Build the persisted receipt for a resolved ordinary coordinator review.
 * Preserves confirmed stops alongside separate later restarts, respects access
 * changes, distinguishes read failures from zero stops, and works with older records. */
export function buildSavedDecisionReceipt({
  action,
  reports,
  lookup,
}: {
  readonly action: Action;
  readonly reports: readonly DecisionReport[];
  readonly lookup: "not_needed" | "loading" | "ready" | "error";
}): SavedDecisionReceipt | null {
  if (action.status !== "resolved" || !isOrdinaryReviewDecision(action)) return null;

  const workStatus =
    "Queued for the coordinator. No automated operation was attached. Coordinator execution is not confirmed here.";
  const isWrittenReply =
    !action.resolution?.optionId &&
    Boolean(action.resolution?.note?.trim() || action.resolution?.sideChatNote?.trim());

  if (isWrittenReply && !recordedStopCount(action)) {
    return {
      summaryHeadline: "Written reply saved · No follow-ups stopped",
      decisionKind: "written_reply",
      workStatus,
      followUpsSummary:
        "No follow-ups stopped by this answer. Written replies leave linked follow-ups eligible.",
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
      summaryHeadline: reportDecisionListReceipt(action)!,
      decisionKind: "option",
      workStatus: "Your answer was saved. No automated operation was attached.",
      followUpsSummary: "Current follow-up details are unavailable for this decision.",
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
          ? reportDecisionListReceipt(action)!
          : "Answer saved · Checking follow-up status…",
      decisionKind: "option",
      workStatus,
      followUpsSummary:
        recordedCount > 0 ? "Loading stopped follow-up details…" : "Checking linked follow-ups…",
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
          ? reportDecisionListReceipt(action)!
          : "Answer saved · Follow-up status unavailable",
      decisionKind: "option",
      workStatus,
      followUpsSummary:
        recordedCount > 0
          ? `${recordedCount} ${recordedCount === 1 ? "follow-up" : "follow-ups"} recorded as stopped. Item names and current status couldn't be loaded.`
          : "No stops are recorded on this answer, but current follow-up status couldn't be verified.",
      stoppedItems: [],
      unavailableStoppedCount: 0,
      unstoppedLinkedItems: [],
      lookupState: "error",
      statusNotice:
        recordedCount > 0
          ? "Couldn't load follow-up details or check whether anything changed later."
          : "Couldn't load linked follow-ups or verify current status.",
    };
  }

  const pairKey = (resultId: string, itemId: string) => JSON.stringify([resultId, itemId]);
  const recordedKeys = new Set(recordedRefs.map((ref) => pairKey(ref.resultId, ref.itemId)));
  const matchedRecordedKeys = new Set<string>();
  const stoppedItems: StoppedFollowUpReceiptItem[] = [];
  const unstoppedLinkedItems: PendingLinkedFollowUpItem[] = [];

  for (const { report, source: reportTitle, items } of labelDecisionReports(reports)) {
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
        const initialStopLabel = initialStopLabelForPhase(firstStop?.phase);
        const laterChanges: Array<StoppedFollowUpReceiptItem["laterChanges"][number]> = [];
        if (firstStopIdx !== -1) {
          for (let i = firstStopIdx + 1; i < decisions.length; i++) {
            const entry = decisions[i]!;
            laterChanges.push({
              key: JSON.stringify([entry.actionId, entry.operation, entry.at, i]),
              label: entry.operation === "restart" ? "Restarted later" : "Stopped again later",
              at: entry.at,
            });
          }
        }
        const lastOp = decisions.at(-1)?.operation ?? null;
        const prerequisite = itemPrerequisiteState(report, item);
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
          currentStatus: describeLaterItemStatus(action, item, lastOp, prerequisite),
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
          status: describeUnstoppedLinkedStatus(action, item, prerequisite),
        });
      }
    }
  }

  const unavailableStoppedCount = Math.max(0, recordedKeys.size - matchedRecordedKeys.size);
  const totalStopped = stoppedItems.length + unavailableStoppedCount;

  if (totalStopped === 0) {
    return {
      summaryHeadline: "Answer saved · No follow-ups stopped",
      decisionKind: "option",
      workStatus,
      followUpsSummary: "No follow-ups stopped by this answer.",
      stoppedItems: [],
      unavailableStoppedCount: 0,
      unstoppedLinkedItems,
      lookupState: "ready",
      statusNotice: null,
    };
  }

  const plural = (count: number) => (count === 1 ? "follow-up" : "follow-ups");
  const restartedCount = stoppedItems.filter(
    (item) => item.laterChanges.at(-1)?.label === "Restarted later",
  ).length;
  const stoppedAgainCount = stoppedItems.filter(
    (item) => item.laterChanges.at(-1)?.label === "Stopped again later",
  ).length;
  const withAnswerCount = stoppedItems.filter(
    (item) => item.initialStopLabel === "Stopped with this answer",
  ).length;
  const laterOnlyCount = stoppedItems.filter(
    (item) => item.initialStopLabel === "Stopped later under this answer",
  ).length;
  const unknownPhaseCount = stoppedItems.length - withAnswerCount - laterOnlyCount;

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
