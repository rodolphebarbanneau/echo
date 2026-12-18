import type { RecentInspectionFailure } from "@echo/contracts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { epochMillis, nowIso } from "../time.ts";

// Each host owns an isolated store. Keep only the latest anonymous observation
// in this process, without adding a sync event, history entry or identifying key.
const observations = new WeakMap<OrchestrationStore, RecentInspectionFailure>();

export function recordInspectionFailure(
  store: OrchestrationStore,
  operation: RecentInspectionFailure["operation"],
  diagnostic: RecentInspectionFailure["diagnostic"],
  durationMs: number,
) {
  observations.set(store, {
    operation,
    diagnostic,
    checkedAt: nowIso(),
    durationMs: Math.max(0, Math.round(durationMs)),
  });
}

export function recentInspectionFailure(store: OrchestrationStore) {
  const last = observations.get(store);
  return last && epochMillis() - Date.parse(last.checkedAt) <= 24 * 60 * 60 * 1_000 ? last : null;
}
