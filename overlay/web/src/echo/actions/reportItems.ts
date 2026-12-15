import type { EchoClientState } from "@echo/client/sync";
import {
  isReportDecision,
  type Action,
  type ReportItemSelection,
  type WorkerResult,
} from "@echo/contracts";
import { currentOwner } from "../orchestrator/work";

type Item = WorkerResult["items"][number];

export function reportStopNotice(action: Action) {
  const count = action.resolution?.stopItems?.reduce(
    (total, entry) => total + entry.itemIds.length,
    0,
  );
  if (!count) return null;
  return {
    title: `Decision saved · ${count} ${count === 1 ? "item" : "items"} stopped`,
    description: "Open this decision in Action history to restart an item.",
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

/** A pending answer can only stop work explicitly blocked on that Action.
 * Other pending work is opt-in from history, even on the same worker run. */
export function decisionReports(
  state: EchoClientState,
  action: Action,
  reports: readonly WorkerResult[],
  includePending = false,
) {
  if (!isReportDecision(action) || action.status === "snoozed") return [];
  return reports.flatMap((report) => {
    if (
      report.spaceId !== action.spaceId ||
      report.revision === undefined ||
      !currentOwner(state, report)
    )
      return [];
    const items = report.items.filter((item) => {
      if (item.kind !== "task" && item.kind !== "blocker") return false;
      const linked =
        (item.disposition?.kind === "blocked" && item.disposition.reference === action.id) ||
        item.userDecisions?.some((decision) => decision.actionId === action.id);
      if (includePending)
        return !linked && action.status === "resolved" && canStopItem(action, item);
      return linked && (action.status === "resolved" || canStopItem(action, item));
    });
    return items.length ? [{ ...report, revision: report.revision, items }] : [];
  });
}

export type DecisionReport = ReturnType<typeof decisionReports>[number];

export function reportItemKey(report: DecisionReport, item: Item) {
  return JSON.stringify([report.id, report.revision, item.id]);
}

/** Never carry a check mark across report revisions or silently drop a stale selection. */
export function selectedItems(
  action: Action,
  reports: readonly DecisionReport[],
  checked: ReadonlySet<string>,
): ReportItemSelection[] | null {
  const selection: ReportItemSelection[] = [];
  let count = 0;
  for (const report of reports) {
    const itemIds = report.items
      .filter((item) => canStopItem(action, item) && checked.has(reportItemKey(report, item)))
      .map((item) => item.id);
    if (!itemIds.length) continue;
    if (itemIds.length > 256) return null;
    count += itemIds.length;
    selection.push({ resultId: report.id, revision: report.revision, itemIds });
  }
  if (count !== checked.size || selection.length > (action.status === "resolved" ? 1 : 80))
    return null;
  return selection;
}
