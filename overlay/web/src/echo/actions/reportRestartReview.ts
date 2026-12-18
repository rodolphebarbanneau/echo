import type { Action, ActionLocale } from "@echo/contracts";
import type { ReportRestartReviewIntent } from "./actionOrigin";
import {
  canRestartItem,
  itemPrerequisiteState,
  reportItemKey,
  reportItemKeyById,
  type DecisionReport,
} from "./reportItems";

const MAX_BATCH_REPORTS = 256;
const MAX_BATCH_ITEMS_PER_REPORT = 256;

export interface ResolvedRestartReviewSelection {
  readonly restartable: ReadonlySet<string>;
  readonly preselected: ReadonlySet<string>;
  readonly matchedCount: number;
  readonly excludedCount: number;
  readonly otherStoppedCount: number;
  readonly truncated: boolean;
}

/** Resolve a conversational restart deep link against live, access-filtered
 * reports. Only currently restartable items are eligible; already-restarted,
 * completed, moved, or unauthorized items are excluded without leaking IDs. */
export function resolveRestartReviewSelection(
  action: Action,
  reports: readonly DecisionReport[],
  review: ReportRestartReviewIntent,
  canOperate: boolean,
): ResolvedRestartReviewSelection {
  const restartable = new Set<string>();
  const byRef = new Map<string, { readonly key: string; readonly reportId: string }>();
  for (const report of reports) {
    for (const item of report.items) {
      if (!canRestartItem(action, item)) continue;
      const key = reportItemKey(report, item);
      restartable.add(key);
      byRef.set(JSON.stringify([report.id, item.id]), { key, reportId: report.id });
    }
  }

  const matched = new Set<string>();
  const reportCounts = new Map<string, number>();
  let excludedCount = 0;
  let truncated = false;

  const tryAdd = (key: string, reportId: string) => {
    if (matched.has(key)) return;
    const count = reportCounts.get(reportId) ?? 0;
    if (!reportCounts.has(reportId) && reportCounts.size >= MAX_BATCH_REPORTS) {
      truncated = true;
      return;
    }
    if (count >= MAX_BATCH_ITEMS_PER_REPORT) {
      truncated = true;
      return;
    }
    reportCounts.set(reportId, count + 1);
    matched.add(key);
  };

  if (review.scope === "all") {
    for (const report of reports) {
      for (const item of report.items) {
        if (!canRestartItem(action, item)) continue;
        tryAdd(reportItemKey(report, item), report.id);
      }
    }
  } else {
    for (const target of review.items) {
      const hit = byRef.get(JSON.stringify([target.resultId, target.itemId]));
      if (!hit) {
        excludedCount++;
        continue;
      }
      tryAdd(hit.key, hit.reportId);
    }
    excludedCount += review.invalidCount;
  }

  const preselected = canOperate ? matched : new Set<string>();
  let otherStoppedCount = 0;
  for (const key of restartable) {
    if (!matched.has(key)) otherStoppedCount++;
  }
  return {
    restartable,
    preselected,
    matchedCount: matched.size,
    excludedCount,
    otherStoppedCount,
    truncated,
  };
}

export interface UncheckedStoppedPrerequisite {
  readonly key: string;
  readonly itemId: string;
  readonly text: string;
  readonly canRestartTogether: boolean;
}

export interface RestartItemDependencyInfo {
  readonly status: "ready" | "stopped" | "waiting" | "review";
  readonly uncheckedStoppedPrerequisites: readonly UncheckedStoppedPrerequisite[];
  readonly hasExternalStoppedPrerequisite: boolean;
  readonly hasWaiting: boolean;
  readonly hasReview: boolean;
}

/** Describe visible prerequisites for a stopped item using only the already
 * authorized items inside the same report. Never reveals inaccessible IDs. */
export function describeRestartItemDependencies(
  report: DecisionReport,
  item: DecisionReport["items"][number],
  checked: ReadonlySet<string>,
  restartable: ReadonlySet<string>,
): RestartItemDependencyInfo {
  const prereq = itemPrerequisiteState(report, item);
  const byId = new Map(report.items.map((entry) => [entry.id, entry]));
  const uncheckedStoppedPrerequisites: UncheckedStoppedPrerequisite[] = [];
  let hasExternalStoppedPrerequisite = false;

  for (const depId of prereq.stoppedIds) {
    const depKey = reportItemKeyById(report, depId);
    if (checked.has(depKey)) continue;
    const dep = byId.get(depId);
    if (dep) {
      const canRestartTogether = restartable.has(depKey);
      uncheckedStoppedPrerequisites.push({
        key: depKey,
        itemId: depId,
        text: dep.text,
        canRestartTogether,
      });
      if (!canRestartTogether) hasExternalStoppedPrerequisite = true;
    } else {
      hasExternalStoppedPrerequisite = true;
    }
  }

  return {
    status: prereq.status,
    uncheckedStoppedPrerequisites,
    hasExternalStoppedPrerequisite,
    hasWaiting: prereq.hasWaiting,
    hasReview: prereq.hasReview,
  };
}

export function reportRestartReviewCopy(locale: ActionLocale) {
  if (locale === "fr") {
    return {
      title: "Examiner la relance des éléments",
      description:
        "Rien n’a encore été relancé. Vérifiez la sélection actuelle, les dépendances et ce qui a déjà été fait avant de confirmer.",
      readOnlyNotice:
        "Vous avez besoin de l’autorisation d’opérer cet espace de travail pour relancer des éléments.",
      excludedNotice: (count: number) =>
        count === 1
          ? "1 élément demandé n’est plus à l’arrêt et a été exclu de cette sélection."
          : `${count} éléments demandés ne sont plus à l’arrêt et ont été exclus de cette sélection.`,
      noneRequestedAvailable:
        "Aucun des éléments demandés n’est encore à l’arrêt. Rien ne sera relancé.",
      otherStoppedHint: (count: number) =>
        count === 1
          ? "1 autre élément reste à l’arrêt sur cette décision et n’est pas sélectionné."
          : `${count} autres éléments restent à l’arrêt sur cette décision et ne sont pas sélectionnés.`,
      truncatedNotice:
        "La présélection a été limitée à la capacité d’un lot. Vérifiez les éléments restants après cette relance.",
      noStoppedRemain: "Aucun élément à l’arrêt ne reste à relancer pour cette décision.",
      loading: "Chargement des éléments du rapport…",
      loadError: "Impossible de vérifier les éléments liés pour le moment.",
      retry: "Réessayer",
      selectedCount: (count: number) =>
        count === 1 ? "1 sélectionné pour relance" : `${count} sélectionnés pour relance`,
      selectAllStopped: "Sélectionner tous les éléments à l’arrêt",
      clearSelection: "Effacer la sélection",
      restartPrefix: "Relancer · ",
      taskKind: "Tâche",
      blockerKind: "Blocage",
      restartCheckboxLabel: (label: string) => `Relancer ${label}`,
      blockedByStoppedNamed: (name: string) => `Bloqué par un prérequis à l’arrêt : ${name}`,
      includePrerequisite: "Inclure le prérequis",
      blockedByExternalStopped: "Bloqué par un prérequis à l’arrêt hors de cette décision.",
      waitingPrerequisite: "En attente d’un prérequis ouvert.",
      reviewPrerequisite: "En attente de vérification d’un prérequis.",
      waitingAnotherAction: "En attente d’une autre Action",
      outdatedAlert:
        "Certains éléments sélectionnés ont changé. Vérifiez la liste actuelle avant de relancer.",
      clearOutdated: "Effacer les sélections obsolètes",
      batchLimitAlert: "Sélectionnez jusqu’à 256 rapports avec 256 éléments chacun.",
      manageAllItems: "Tous les éléments",
      close: "Fermer",
    } as const;
  }
  return {
    title: "Review items to restart",
    description:
      "Nothing has restarted yet. Review the current selection, check any dependencies, and verify existing results before confirming.",
    readOnlyNotice: "You need permission to operate this workspace to restart items.",
    excludedNotice: (count: number) =>
      count === 1
        ? "1 requested item is no longer stopped and was excluded from this selection."
        : `${count} requested items are no longer stopped and were excluded from this selection.`,
    noneRequestedAvailable:
      "None of the requested items are still stopped. Nothing will be restarted.",
    otherStoppedHint: (count: number) =>
      count === 1
        ? "1 other item is still stopped on this decision and remains unchecked."
        : `${count} other items are still stopped on this decision and remain unchecked.`,
    truncatedNotice:
      "The prefilled selection was capped to one batch. Review any remaining items afterward.",
    noStoppedRemain: "No stopped items remain to restart on this decision.",
    loading: "Loading report items…",
    loadError: "Couldn't verify linked report items right now.",
    retry: "Retry",
    selectedCount: (count: number) => `${count} selected to restart`,
    selectAllStopped: "Select all stopped items",
    clearSelection: "Clear selection",
    restartPrefix: "Restart · ",
    taskKind: "Task",
    blockerKind: "Blocker",
    restartCheckboxLabel: (label: string) => `Restart ${label}`,
    blockedByStoppedNamed: (name: string) => `Blocked by stopped prerequisite: ${name}`,
    includePrerequisite: "Include prerequisite",
    blockedByExternalStopped: "Blocked by a stopped prerequisite outside this decision.",
    waitingPrerequisite: "Waiting on an open prerequisite.",
    reviewPrerequisite: "Waiting on prerequisite review.",
    waitingAnotherAction: "Waiting on another Action",
    outdatedAlert: "Some selected items changed. Review the current list before restarting.",
    clearOutdated: "Clear outdated checks",
    batchLimitAlert: "Select up to 256 reports with 256 items each.",
    manageAllItems: "All report items",
    close: "Close",
  } as const;
}
