import { threadKey } from "@t3tools/client-runtime/state/entities";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import type { SidebarListItem } from "../t3";
import { activeRows, hasNativeRequest, scopedHistoryCount, sidebarLineage } from "./nativeRows";

function thread(machine: string, id: string, projectId: string) {
  const localId = ThreadId.make(id);
  return {
    environmentId: EnvironmentId.make(machine),
    id: localId,
    projectId,
    lineage: { rootThreadId: localId, parentThreadId: null, relationshipToParent: null },
    archivedAt: null,
    delegatedFrom: null,
  };
}

const parent = thread("local", "one", "project");
const remote = thread("remote", "one", "project");
const worker = {
  ...thread("remote", "worker", "project"),
  delegatedFrom: { environmentId: parent.environmentId, threadId: parent.id, title: "Parent" },
};
const child = {
  ...thread("remote", "child", "project"),
  delegatedFrom: { environmentId: worker.environmentId, threadId: worker.id, title: "Worker" },
};
const workerKey = threadKey(child.delegatedFrom);
const childKey = threadKey({ environmentId: child.environmentId, threadId: child.id });
const delegated = new Set([workerKey, childKey]);

describe("native rows", () => {
  it("nests only under listed parents and keeps remote workers searchable", () => {
    const all = [parent, remote, worker, child];
    expect(sidebarLineage(all, null, delegated)).toEqual({ eligible: all, delegated });
    const scoped = sidebarLineage(all, new Set(["remote:project"]), delegated);
    expect(scoped.eligible).toEqual([remote, worker, child]);
    expect(scoped.delegated).toEqual(new Set([childKey]));
    expect(sidebarLineage([remote, worker], null, delegated).delegated.size).toBe(0);
    expect(sidebarLineage([worker, child], null, delegated).delegated).toEqual(new Set([childKey]));
    expect(sidebarLineage([child], null, delegated).delegated.size).toBe(0);
  });

  it("keeps all 25 delegated workers reachable if a Project filter hides their parent", () => {
    const workers = Array.from({ length: 25 }, (_, i) => ({
      ...thread("remote", "worker-" + i, "workers"),
      delegatedFrom: worker.delegatedFrom,
    }));
    const keys = new Set(
      workers.map(({ environmentId, id }) => threadKey({ environmentId, threadId: id })),
    );
    const full = sidebarLineage([parent, ...workers], null, keys);
    expect(full.delegated).toEqual(keys);
    const filtered = sidebarLineage(full.eligible, new Set(["remote:workers"]), keys);
    expect(filtered.eligible).toEqual(workers);
    expect(filtered.delegated.size).toBe(0);
  });

  it("keeps the minimum ancestry of a routed row or pending request", () => {
    const rows: SidebarListItem[] = [
      { kind: "group", section: "active", group: "other", key: "g1" },
      { kind: "thread", section: "active", group: "other", key: "a" },
      { kind: "group", section: "active", group: "kept", key: "g2" },
      { kind: "thread", section: "active", group: "kept", key: "b" },
      { kind: "thread", section: "active", group: "kept", key: "route" },
      { kind: "thread", section: "active", key: "request" },
    ];
    expect(activeRows(rows, new Set(["route", "request"]))).toEqual([rows[2], rows[4], rows[5]]);
    expect(activeRows(rows, new Set())).toEqual([]);
    expect(rows).toHaveLength(6);
  });

  it("preserves native approval, input and delegated request signals", () => {
    const idle = { hasPendingApprovals: false, hasPendingUserInput: false };
    expect(hasNativeRequest(idle)).toBe(false);
    expect(hasNativeRequest({ ...idle, hasPendingApprovals: true })).toBe(true);
    expect(hasNativeRequest({ ...idle, hasPendingUserInput: true })).toBe(true);
    expect(hasNativeRequest({ ...idle, pendingSubagentRequest: "approval" })).toBe(true);
  });

  it("does not claim unloaded Project-wide totals belong to a Space", () => {
    expect(scopedHistoryCount(65, false)).toEqual({ continuation: false, unloaded: 65 });
    expect(scopedHistoryCount(65, true)).toEqual({ continuation: true, unloaded: 1 });
    expect(scopedHistoryCount(0, true)).toEqual({ continuation: false, unloaded: 0 });
  });
});
