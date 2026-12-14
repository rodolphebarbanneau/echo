import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { hasNativeRequest, scopedHistoryCount } from "../sidebar/nativeRows";
import { scopeThreadRef, scopedThreadKey } from "../t3";

const EMPTY_THREADS: readonly EnvironmentThreadShell[] = [];

export interface EchoSidebarThreadsConfig {
  readonly activeExpanded: boolean;
  readonly showWorking: boolean;
  readonly assignmentFiltered: boolean;
  readonly allThreads: readonly EnvironmentThreadShell[];
}

export function threadRowKey(thread: Pick<EnvironmentThreadShell, "environmentId" | "id">): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

export function isDisclosedSidebarThread(
  thread: EnvironmentThreadShell,
  routeThreadKey: string | null,
): boolean {
  return threadRowKey(thread) === routeThreadKey || hasNativeRequest(thread);
}

export function disclosedThreadsIn(
  threads: readonly EnvironmentThreadShell[],
  routeThreadKey: string | null,
): readonly EnvironmentThreadShell[] {
  const matched = threads.filter((thread) => isDisclosedSidebarThread(thread, routeThreadKey));
  return matched.length === 0 ? EMPTY_THREADS : matched;
}

export function resolveScopedHistory(
  unloadedCount: (threads: readonly EnvironmentThreadShell[]) => number,
  config: Pick<EchoSidebarThreadsConfig, "assignmentFiltered" | "allThreads">,
  visibleThreads: readonly EnvironmentThreadShell[],
) {
  return scopedHistoryCount(
    unloadedCount(config.assignmentFiltered ? config.allThreads : visibleThreads),
    config.assignmentFiltered,
  );
}

export function discloseSidebarShelves<
  TShelves extends {
    readonly settledCount: number;
    readonly hiddenSettledCount: number;
    readonly renderedSettledThreads: readonly EnvironmentThreadShell[];
    readonly visibleSnoozedThreads: readonly EnvironmentThreadShell[];
    readonly visibleWorkingThreads: readonly EnvironmentThreadShell[];
  },
>(
  shelves: TShelves,
  input: {
    readonly activeThreads: readonly EnvironmentThreadShell[];
    readonly workingThreads: readonly EnvironmentThreadShell[];
    readonly snoozedThreads: readonly EnvironmentThreadShell[];
    readonly settledThreads: readonly EnvironmentThreadShell[];
    readonly workingShelfExpanded: boolean;
    readonly snoozedShelfExpanded: boolean;
    readonly settledShelfExpanded: boolean;
    readonly activeExpanded: boolean;
    readonly routeRowThreadKey: string | null;
    readonly shelfRouteThreadKey: string | null;
  },
) {
  const mustShow = (thread: EnvironmentThreadShell) =>
    isDisclosedSidebarThread(thread, input.routeRowThreadKey);
  const parked = (thread: EnvironmentThreadShell) =>
    isDisclosedSidebarThread(thread, input.shelfRouteThreadKey);
  const visibleWorkingThreads = input.workingShelfExpanded
    ? shelves.visibleWorkingThreads
    : input.workingThreads.filter(mustShow);
  const visibleSnoozedThreads = input.snoozedShelfExpanded
    ? shelves.visibleSnoozedThreads
    : input.snoozedThreads.filter(parked);
  const renderedSettledThreads = input.settledShelfExpanded
    ? shelves.renderedSettledThreads
    : input.settledThreads.filter(parked);
  const visibleActiveThreads = input.activeExpanded
    ? input.activeThreads
    : input.activeThreads.filter(mustShow);

  return {
    settledCount: shelves.settledCount,
    hiddenSettledCount: shelves.hiddenSettledCount,
    visibleWorkingThreads,
    visibleSnoozedThreads,
    renderedSettledThreads,
    visibleActiveThreads,
    visibleActiveKeys: new Set(visibleActiveThreads.map(threadRowKey)),
    isDisclosedThread: mustShow,
  };
}

export function pruneHiddenSelection(
  visibleKeys: readonly string[],
  selectedThreadKeys: ReadonlySet<string>,
  removeFromSelection: (keys: readonly string[]) => void,
): void {
  if (selectedThreadKeys.size === 0) return;
  const visible = new Set(visibleKeys);
  const stale = [...selectedThreadKeys].filter((key) => !visible.has(key));
  if (stale.length > 0) removeFromSelection(stale);
}

export function selectionIncludesAll(
  threadKeys: readonly string[],
  selectedThreadKeys: ReadonlySet<string>,
): boolean {
  return !threadKeys.some((key) => !selectedThreadKeys.has(key));
}

export function resolveNavigationThread<T>(
  targetRowKey: string,
  threadByKey: ReadonlyMap<string, T>,
  isSearchingThreads: boolean,
  threadSearchResultKeys: readonly string[],
  threadSearchResults: readonly T[],
): T | undefined {
  if (!isSearchingThreads) return threadByKey.get(targetRowKey);
  const index = threadSearchResultKeys.indexOf(targetRowKey);
  return index === -1 ? undefined : threadSearchResults[index];
}
