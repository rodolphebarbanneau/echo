import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  discloseSidebarShelves,
  disclosedThreadsIn,
  pruneHiddenSelection,
  resolveNavigationThread,
  selectionIncludesAll,
  threadRowKey,
} from "./sidebarThreads";

function makeThread(
  id: string,
  overrides: Partial<
    Pick<EnvironmentThreadShell, "hasPendingApprovals" | "hasPendingUserInput">
  > = {},
): EnvironmentThreadShell {
  return {
    id: ThreadId.make(id),
    environmentId: EnvironmentId.make("local"),
    projectId: ProjectId.make("proj-1"),
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    ...overrides,
  } as EnvironmentThreadShell;
}

describe("sidebarThreads", () => {
  it("keeps the active route thread and pending native requests visible when shelves are closed", () => {
    const activeRoute = makeThread("t-0");
    const quiet = makeThread("t-1");
    const pending = makeThread("t-2", { hasPendingApprovals: true });
    const routeKey = threadRowKey(activeRoute);

    const disclosed = discloseSidebarShelves(
      {
        settledCount: 1,
        hiddenSettledCount: 0,
        renderedSettledThreads: [],
        visibleSnoozedThreads: [],
        visibleWorkingThreads: [],
      },
      {
        activeThreads: [activeRoute, quiet, pending],
        workingThreads: [quiet, pending],
        snoozedThreads: [quiet],
        settledThreads: [pending],
        workingShelfExpanded: false,
        snoozedShelfExpanded: false,
        settledShelfExpanded: false,
        activeExpanded: false,
        routeRowThreadKey: routeKey,
        shelfRouteThreadKey: null,
      },
    );

    expect(disclosed.visibleActiveThreads.map((t) => t.id)).toEqual(["t-0", "t-2"]);
    expect(disclosed.visibleWorkingThreads.map((t) => t.id)).toEqual(["t-2"]);
    expect(disclosed.visibleSnoozedThreads).toEqual([]);
    expect(disclosed.renderedSettledThreads.map((t) => t.id)).toEqual(["t-2"]);
    expect([...disclosed.visibleActiveKeys]).toEqual([routeKey, threadRowKey(pending)]);
    expect(disclosedThreadsIn([quiet, pending], null).map((t) => t.id)).toEqual(["t-2"]);
  });

  it("prunes selected thread keys that are no longer visible and resolves search rows", () => {
    const remove = vi.fn();
    pruneHiddenSelection(["a", "b"], new Set(["a", "c"]), remove);
    expect(remove).toHaveBeenCalledExactlyOnceWith(["c"]);

    expect(selectionIncludesAll(["a", "b"], new Set(["a", "b", "c"]))).toBe(true);
    expect(selectionIncludesAll(["a", "c"], new Set(["a", "b"]))).toBe(false);

    const map = new Map([["a", { id: "a" }]]);
    expect(resolveNavigationThread("b", map, true, ["a", "b"], [{ id: "a" }, { id: "b" }])).toEqual(
      {
        id: "b",
      },
    );
    expect(resolveNavigationThread("a", map, false, [], [])).toEqual({ id: "a" });
  });
});
