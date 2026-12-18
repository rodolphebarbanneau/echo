import {
  isReportDecision,
  type Action,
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

function recoveryPath(action: Action) {
  return `/echo/actions/${encodeURIComponent(action.id)}`;
}

const guidance =
  "Only the user can restart selected items in Actions → By you → Report items and stop history. " +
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
  readItems: (id: string) => readonly ReportItem[] | undefined,
) {
  const byReport = new Map<string, Set<string>>();
  for (const { resultId, itemIds } of action.resolution?.stopItems ?? []) {
    const ids = byReport.get(resultId) ?? new Set<string>();
    for (const id of itemIds) ids.add(id);
    byReport.set(resultId, ids);
  }
  // Keep the tool preview bounded. Each ID must still be checked against
  // the current report before suggesting a restart.
  const stoppedItems: { resultId: string; itemId: string }[] = [];
  let stoppedCount = 0;
  let restartedCount = 0;
  let unavailableCount = 0;
  for (const [resultId, ids] of byReport) {
    const items = new Map(readItems(resultId)?.map((item) => [item.id, item]));
    for (const id of ids) {
      const item = items.get(id);
      if (item && canRestartReportItem(action, item)) {
        stoppedCount++;
        if (stoppedItems.length < 32) stoppedItems.push({ resultId, itemId: id });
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
  return {
    stopItems,
    reportRecovery: {
      stoppedCount,
      restartedCount,
      unavailableCount,
      ...(stoppedCount
        ? {
            path: recoveryPath(action),
            guidance,
            stoppedItems,
            hasMoreStoppedItems: stoppedCount > stoppedItems.length,
          }
        : {}),
    },
  };
}
