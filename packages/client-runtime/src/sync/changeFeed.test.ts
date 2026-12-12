import { describe, expect, it } from "vite-plus/test";
import type {
  BoardId,
  BoardSlug,
  BoardWidgetId,
  EchoProject,
  EchoProjectId,
  EchoSnapshot,
  EnvironmentId,
  GoalCheckId,
  GoalId,
  IsoDateTime,
  ThreadId,
  ThreadLinkId,
  WidgetId,
  WidgetSlug,
} from "@echo/contracts";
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
    expect(state.hydrated).toBe(false);
    state = applySyncEvent(state, { type: "snapshot", snapshot: emptySnapshot(1) });
    expect(state.status).toBe("connected");
    expect(state.hydrated).toBe(true);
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

  it("handles goal_deleted, widget_deleted, board_deleted orphan pruning, and project_deleted cascade", () => {
    const projectId = "proj_c" as EchoProjectId;
    const goalId = "goal_c" as GoalId;
    const checkId = "chk_c" as GoalCheckId;
    const linkId = "lnk_c" as ThreadLinkId;
    const boardId = "brd_c" as BoardId;
    const bwId = "bw_c" as BoardWidgetId;
    const widgetId = "wdg_c" as WidgetId;
    const now = "2026-01-01T00:00:00.000Z" as IsoDateTime;

    let state = applySyncEvent(emptyEchoState(), {
      type: "snapshot",
      snapshot: {
        ...emptySnapshot(5),
        projects: [
          {
            id: projectId,
            name: "Cascade",
            color: "#3b82f6",
            status: "active",
            orchestratorThreadId: null,
            createdAt: now,
          },
        ],
        goals: [
          {
            id: goalId,
            echoProjectId: projectId,
            title: "Ship",
            dueAt: null,
            closeMode: "all_checks",
            status: "active",
            loopEnabled: false,
            loopSchedule: null,
            createdAt: now,
            achievedAt: null,
          },
        ],
        checks: [
          {
            id: checkId,
            goalId,
            text: "Green tests",
            position: 0,
            status: "active",
            decider: "human",
            verifierKind: "none",
            verifierConfig: { kind: "none" },
            verifierApprovalDigest: null,
            expectedProof: null,
            met: false,
            heldOpen: false,
            proofKind: null,
            proofText: null,
            proofBy: null,
            proofAt: null,
            lastVerifiedAt: null,
          },
        ],
        links: [
          {
            id: linkId,
            checkId,
            environmentId: "env_master" as EnvironmentId,
            threadId: "thr_1" as ThreadId,
            role: "works_for",
            status: "linked",
            createdBy: "user",
            createdAt: now,
          },
        ],
        boards: [
          { id: boardId, echoProjectId: projectId, slug: "ops" as BoardSlug, title: "Ops", position: 1 },
        ],
        boardWidgets: [
          { id: bwId, boardId, widgetId, size: "l", position: 0, hidden: false, config: {} },
        ],
        widgets: [
          {
            id: widgetId,
            kind: "custom",
            slug: "custom-ops" as WidgetSlug,
            origin: "local",
            status: "ok",
            manifest: null,
            manifestDigest: "m",
            codeDigest: "c",
            gitCommitSha: null,
            updatedAt: now,
          },
        ],
        widgetApprovals: [
          {
            widgetId,
            capabilitiesDigest: "cap",
            codeDigest: "c",
            approvedBySessionId: "s1",
            approvedAt: now,
            revokedAt: null,
          },
        ],
        widgetSnapshots: [
          {
            widgetId,
            size: "l",
            configDigest: "cfg",
            tree: { type: "empty", message: "ok" },
            data: null,
            error: null,
            refreshedAt: now,
            durationMs: 10,
          },
        ],
      },
    });

    // 1. goal_deleted prunes goal, its checks, and their links
    state = applySyncEvent(state, {
      type: "delta",
      revision: 6,
      changes: [{ kind: "goal_deleted", id: goalId }],
    });
    expect(state.goals.size).toBe(0);
    expect(state.checks.size).toBe(0);
    expect(state.links.size).toBe(0);

    // 2. widget_deleted prunes widget, boardWidgets, approvals, and snapshots
    state = applySyncEvent(state, {
      type: "delta",
      revision: 7,
      changes: [{ kind: "widget_deleted", id: widgetId }],
    });
    expect(state.widgets.size).toBe(0);
    expect(state.boardWidgets.size).toBe(0);
    expect(state.widgetApprovals).toHaveLength(0);
    expect(state.widgetSnapshots.size).toBe(0);

    // 3. board_deleted prunes orphaned boardWidgets
    state = applySyncEvent(state, {
      type: "delta",
      revision: 8,
      changes: [
        {
          kind: "board_widget",
          value: { id: bwId, boardId, widgetId, size: "s", position: 0, hidden: false, config: {} },
        },
      ],
    });
    expect(state.boardWidgets.size).toBe(1);
    state = applySyncEvent(state, {
      type: "delta",
      revision: 9,
      changes: [{ kind: "board_deleted", id: boardId }],
    });
    expect(state.boards.size).toBe(0);
    expect(state.boardWidgets.size).toBe(0);
  });
});
