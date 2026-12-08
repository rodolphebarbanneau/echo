import { describe, expect, it } from "vite-plus/test";
import type { EchoProject, EchoProjectId, EchoSnapshot, IsoDateTime } from "@echo/contracts";
import { applySyncEvent, emptyEchoState } from "./changeFeed.ts";

function emptySnapshot(revision: number): EchoSnapshot {
  return {
    revision,
    projects: [],
    members: [],
    policies: [],
    rules: [],
    goals: [],
    checks: [],
    links: [],
    actions: [],
    effects: [],
    wakes: [],
    environments: [],
    devices: [],
    deviceGrants: [],
    managedThreads: [],
    boards: [],
    boardWidgets: [],
    widgets: [],
    widgetApprovals: [],
    widgetSnapshots: [],
    recentActivity: [],
  };
}

describe("Echo client-runtime changeFeed", () => {
  it("hydrates from snapshot, applies monotonic deltas, ignores stale revisions, and deletes entities", () => {
    const project: EchoProject = {
      id: "proj_1" as EchoProjectId,
      name: "Echo",
      color: "#6366f1",
      status: "active",
      orchestratorThreadId: null,
      createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
    };

    let state = emptyEchoState();
    state = applySyncEvent(state, { type: "snapshot", snapshot: emptySnapshot(1) });
    expect(state.status).toBe("connected");
    expect(state.revision).toBe(1);

    // Apply delta rev 2 adding project
    state = applySyncEvent(state, {
      type: "delta",
      revision: 2,
      changes: [{ kind: "project", value: project }],
    });
    expect(state.revision).toBe(2);
    expect(state.projects.size).toBe(1);

    // Stale rev 2 ignored
    const afterStale = applySyncEvent(state, {
      type: "delta",
      revision: 2,
      changes: [{ kind: "project_deleted", id: project.id }],
    });
    expect(afterStale.projects.size).toBe(1);

    // Rev 3 deletes project
    state = applySyncEvent(state, {
      type: "delta",
      revision: 3,
      changes: [{ kind: "project_deleted", id: project.id }],
    });
    expect(state.revision).toBe(3);
    expect(state.projects.size).toBe(0);
  });
});
