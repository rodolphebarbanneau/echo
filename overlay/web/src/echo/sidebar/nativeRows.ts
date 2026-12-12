import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  filterVisibleThreadListThreads,
  type VisibleThreadListThread,
} from "@t3tools/client-runtime/state/thread-list";
import type { SidebarListItem } from "../t3";

type NativeRequest = Pick<
  EnvironmentThreadShell,
  "hasPendingApprovals" | "hasPendingUserInput" | "pendingSubagentRequest"
>;

export function hasNativeRequest(thread: NativeRequest) {
  return (
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    thread.pendingSubagentRequest != null
  );
}

// Native delegation is computed across environments. A hidden parent must not
// swallow its worker when the user narrows the list to a Project or Space.
export function sidebarLineage<
  T extends VisibleThreadListThread & Pick<EnvironmentThreadShell, "delegatedFrom">,
>(
  threads: readonly T[],
  scopedProjectKeys: ReadonlySet<string> | null,
  delegated: ReadonlySet<string>,
) {
  const eligible = filterVisibleThreadListThreads(threads, { scopedProjectKeys });
  if (!delegated.size) return { eligible, delegated };
  const keyOf = (thread: T) =>
    threadKey({ environmentId: thread.environmentId, threadId: thread.id });
  const keys = new Set(eligible.map(keyOf));
  const nested = new Set<string>();
  for (const thread of eligible) {
    const parent = thread.delegatedFrom;
    if (parent && keys.has(threadKey(parent)) && delegated.has(keyOf(thread))) {
      nested.add(keyOf(thread));
    }
  }
  return { eligible, delegated: nested };
}

// Keep the full native outline for grouping and drag. This projection removes
// hidden rows and orphan headers only for the collapsed presentation.
export function activeRows(
  rows: readonly SidebarListItem[],
  visible: ReadonlySet<string>,
): SidebarListItem[] {
  const groups = new Set(
    rows.flatMap((row) =>
      row.kind === "thread" && row.group && visible.has(row.key) ? [row.group] : [],
    ),
  );
  return rows.filter((row) =>
    row.kind === "thread" ? visible.has(row.key) : row.kind !== "group" || groups.has(row.group),
  );
}

export function scopedHistoryCount(unloaded: number, restricted: boolean) {
  // T3 aggregates by Project, which may span Spaces. Keep a single continuation
  // until the native pages have been checked. Never count another Space's rows.
  return restricted && unloaded > 0
    ? { continuation: true, unloaded: 1 }
    : { continuation: false, unloaded };
}
