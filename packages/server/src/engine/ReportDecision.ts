import {
  isReportDecision,
  type Action,
  type ReportItemPrerequisiteState,
  type ReportItemSelection,
  type SpaceId,
} from "@echo/contracts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import type { ReportItem } from "./WorkerReport.ts";

/** Verify that an Action's machine wasn't removed and any bound thread still
 * belongs to this Space without predating a move (including move away & back). */
export function isActionThreadCurrentInSpace(
  store: OrchestrationStore,
  action: Pick<Action, "id" | "environmentId" | "threadId">,
  spaceId: SpaceId,
): boolean {
  if (
    action.environmentId &&
    store.fleet.getEnvironment(action.environmentId)?.status === "removed"
  )
    return false;
  if (!action.threadId) return true;
  if (!action.environmentId) return false;
  const owner = store.getThreadAssignment(action.environmentId, action.threadId);
  return owner?.spaceId === spaceId && !store.actions.actionPredatesMove(action.id, owner);
}

/** Recheck the decision's scope independently of the worker owning each item. */
export function canManageReportDecision(store: OrchestrationStore, action: Action) {
  return (
    action.spaceId !== null &&
    store.getSpace(action.spaceId)?.status === "active" &&
    action.status === "resolved" &&
    isReportDecision(action) &&
    isActionThreadCurrentInSpace(store, action, action.spaceId)
  );
}

export function canRestartReportItem(action: Action, item: ReportItem) {
  const last = item.userDecisions?.at(-1);
  return (
    (item.kind === "task" || item.kind === "blocker") &&
    item.disposition?.kind === "stopped" &&
    item.disposition.reference === action.id &&
    last?.operation === "stop" &&
    last.actionId === action.id &&
    last.optionId === action.resolution?.optionId
  );
}

function recoveryPath(action: Pick<Action, "id">) {
  return `/echo/actions/${encodeURIComponent(action.id)}`;
}

const MAX_RESTART_LINK_ITEMS = 32;

export function encodeRestartLinkItem(resultId: string, itemId: string): string {
  return `${encodeURIComponent(resultId)}/${encodeURIComponent(itemId)}`;
}

/** Canonical review-only deep link to open a saved decision's restart review
 * with a current selection. Opening this link never restarts items on its own. */
export function reportRestartPath(
  action: Pick<Action, "id">,
  items?: readonly { readonly resultId: string; readonly itemId: string }[],
): string {
  const base = recoveryPath(action);
  const params = new URLSearchParams({ reportReview: "restart" });
  if (items?.length) {
    const seen = new Set<string>();
    for (const { resultId, itemId } of items) {
      if (!resultId || !itemId) continue;
      const token = encodeRestartLinkItem(resultId, itemId);
      if (seen.has(token)) continue;
      seen.add(token);
      params.append("item", token);
      if (seen.size >= MAX_RESTART_LINK_ITEMS) break;
    }
  }
  return `${base}?${params.toString()}`;
}

interface ReportDependencies {
  readonly byId: ReadonlyMap<string, ReportItem>;
  readonly prerequisites: (item: ReportItem) => ReportItemPrerequisiteState | undefined;
}

function collectStoppedItemPrerequisites(
  action: Action,
  report: ReportDependencies,
  item: ReportItem,
) {
  const state = report.prerequisites(item);
  if (!state || state.status === "ready") return null;
  const stoppedSameDecisionIds: string[] = [];
  const stoppedOtherIds: string[] = [];
  for (const depId of state.stoppedIds) {
    const dep = report.byId.get(depId);
    if (!dep) continue;
    if (canRestartReportItem(action, dep)) stoppedSameDecisionIds.push(depId);
    else stoppedOtherIds.push(depId);
  }
  return {
    ...(stoppedSameDecisionIds.length ? { stoppedSameDecisionIds } : {}),
    ...(stoppedOtherIds.length ? { stoppedOtherIds } : {}),
    ...(state.hasWaiting || state.hasReview ? { hasOpenPrerequisite: true } : {}),
  };
}

const guidance =
  "Only the user can restart selected items in Actions → By you → Report items and stop history " +
  "(or by opening the review-only reportRecovery.restartPath link). " +
  "Do not bypass the stop. Check for existing results before any external write.";

/** Call only with an item from a currently owned report. A stopped provider
 * request or a dismissed Action has no reversible report decision. */
export function checkReportStop(
  store: OrchestrationStore,
  spaceId: SpaceId,
  item: ReportItem,
  prerequisite: boolean,
) {
  const last = item.userDecisions?.at(-1);
  if (item.disposition?.kind !== "stopped" || last?.operation !== "stop") return;
  const action = store.actions.getAction(last.actionId);
  if (
    action?.spaceId !== spaceId ||
    !canManageReportDecision(store, action) ||
    !canRestartReportItem(action, item)
  )
    return;
  const subject = prerequisite ? "a prerequisite for this task" : "this report item";
  throw new Error(
    `The user stopped ${subject}. See the saved decision at ${recoveryPath(action)}. ${guidance}`,
  );
}

/** Stop selections are historical. Reconcile each distinct item with the
 * most recent decision and never publish inaccessible report coordinates. */
export function reportStopHistory(
  action: Action,
  readReport: (id: string) => ReportDependencies | undefined,
) {
  const byReport = new Map<string, Set<string>>();
  for (const { resultId, itemIds } of action.resolution?.stopItems ?? []) {
    const ids = byReport.get(resultId) ?? new Set<string>();
    for (const id of itemIds) ids.add(id);
    byReport.set(resultId, ids);
  }
  // Keep the tool preview bounded. Each ID must still be checked against
  // the current report before suggesting a restart.
  const stoppedItems: {
    resultId: string;
    itemId: string;
    restartPath: string;
    restartWithPrerequisitesPath?: string;
    prerequisites?: {
      stoppedSameDecisionIds?: string[];
      stoppedOtherIds?: string[];
      hasOpenPrerequisite?: boolean;
    };
  }[] = [];
  let stoppedCount = 0;
  let restartedCount = 0;
  let unavailableCount = 0;
  for (const [resultId, ids] of byReport) {
    const report = readReport(resultId);
    for (const id of ids) {
      const item = report?.byId.get(id);
      if (report && item && canRestartReportItem(action, item)) {
        stoppedCount++;
        if (stoppedItems.length < MAX_RESTART_LINK_ITEMS) {
          const prerequisites = collectStoppedItemPrerequisites(action, report, item);
          const sameDecisionDeps = prerequisites?.stoppedSameDecisionIds ?? [];
          stoppedItems.push({
            resultId,
            itemId: id,
            restartPath: reportRestartPath(action, [{ resultId, itemId: id }]),
            // Never trim the target off a link to a long dependency chain.
            ...(sameDecisionDeps.length && sameDecisionDeps.length < MAX_RESTART_LINK_ITEMS
              ? {
                  restartWithPrerequisitesPath: reportRestartPath(action, [
                    ...sameDecisionDeps.map((depId) => ({ resultId, itemId: depId })),
                    { resultId, itemId: id },
                  ]),
                }
              : {}),
            ...(prerequisites ? { prerequisites } : {}),
          });
        }
      } else if (
        item?.userDecisions?.findLast((decision) => decision.actionId === action.id)?.operation ===
        "restart"
      ) {
        restartedCount++;
      } else {
        ids.delete(id);
        unavailableCount++;
      }
    }
  }
  const stopItems: ReportItemSelection[] = [];
  for (const selection of action.resolution?.stopItems ?? []) {
    const visible = byReport.get(selection.resultId);
    const itemIds = selection.itemIds.filter((id) => visible?.has(id));
    if (itemIds.length) stopItems.push({ ...selection, itemIds });
  }
  const hasMoreStoppedItems = stoppedCount > stoppedItems.length;
  return {
    stopItems,
    reportRecovery: {
      stoppedCount,
      restartedCount,
      unavailableCount,
      ...(stoppedCount
        ? {
            path: recoveryPath(action),
            restartPath: hasMoreStoppedItems
              ? reportRestartPath(action)
              : reportRestartPath(action, stoppedItems),
            guidance,
            stoppedItems,
            hasMoreStoppedItems,
          }
        : {}),
    },
  };
}
