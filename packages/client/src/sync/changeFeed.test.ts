import { describe, expect, it } from "vite-plus/test";
import { EMPTY_WIDGET_CONFIG_DIGEST } from "@echo/contracts";
import type {
  Action,
  ActionId,
  BoardId,
  BoardSlug,
  BoardWidgetId,
  EchoDeltaEntity,
  Space,
  SpaceId,
  EchoSnapshot,
  EnvironmentId,
  GoalCheckId,
  GoalId,
  IsoDateTime,
  ThreadId,
  ThreadLinkId,
  WakeId,
  WidgetId,
  WidgetSlug,
} from "@echo/contracts";
import { applySyncEvent, emptyEchoState } from "./changeFeed.ts";
import { selectThreadAssignment, selectThreadSpaceId } from "../state/spaces.ts";

function emptySnapshot(revision: number): EchoSnapshot {
  return {
    revision,
    rootOrchestratorThreadId: null,
    spaces: [],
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
    threadAssignments: [],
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
  it("uses the worker's question in the inbox without rewriting private or custom titles", () => {
    const step = {
      id: "one",
      heading: "Question",
      question: "Which tab should stay open?",
      kind: "text",
    } as const;
    const action: Action = {
      id: "input" as ActionId,
      spaceId: null,
      checkId: null,
      environmentId: null,
      threadId: null,
      source: "t3_request",
      sourceRef: null,
      dedupeKey: "test",
      kind: "input",
      rank: 0,
      ask: "Question",
      summary: "",
      steps: [step],
      options: [],
      recommendation: null,
      evidence: [],
      effect: null,
      payloadDigest: null,
      status: "open",
      snoozedUntil: null,
      resolvedBy: null,
      resolution: null,
      undo: null,
      createdAt: "2026-03-04T10:00:00Z" as IsoDateTime,
      resolvedAt: null,
    };
    const state = applySyncEvent(emptyEchoState(), {
      type: "snapshot",
      snapshot: { ...emptySnapshot(1), actions: [action] },
    });
    expect(state.actions.get(action.id)?.ask).toBe(step.question);
    const updated = (value: Action) =>
      applySyncEvent(state, {
        type: "delta",
        revision: 2,
        changes: [{ kind: "action", value }],
      }).actions.get(action.id)?.ask;
    expect(updated(action)).toBe(step.question);
    expect(updated({ ...action, steps: [{ ...step, kind: "secret" }] })).toBe("Question");
    expect(updated({ ...action, ask: "Choose a browser" })).toBe("Choose a browser");
    const restricted: Action = {
      ...action,
      status: "resolved",
      steps: [
        { id: "native", kind: "native", heading: "Worker question", question: "Open thread" },
      ],
      resolution: { answers: { old: "601933" }, note: "601933" },
    };
    const initial = applySyncEvent(emptyEchoState(), {
      type: "snapshot",
      snapshot: { ...emptySnapshot(1), actions: [restricted] },
    });
    expect(initial.actions.get(action.id)?.resolution).toEqual({});
    const replacement = applySyncEvent(state, {
      type: "delta",
      revision: 2,
      changes: [{ kind: "action", value: restricted }],
    });
    expect(replacement.actions.get(action.id)?.resolution).toEqual({});
    expect(restricted.resolution?.answers?.old).toBe("601933");

    const multiStep: Action = {
      ...action,
      id: "multi" as ActionId,
      ask: "Question",
      steps: [
        {
          id: "s1",
          heading: "Question",
          question: "Include guide examples?",
          kind: "choice",
          choices: [{ label: "Yes" }, { label: "No" }],
        },
        {
          id: "s2",
          heading: "Frage 2",
          question: "Share a preview?",
          kind: "choice",
          choices: [{ label: "Yes" }, { label: "No" }],
        },
      ],
    };
    const multiSnapshot = applySyncEvent(emptyEchoState(), {
      type: "snapshot",
      snapshot: { ...emptySnapshot(1), actions: [multiStep] },
    });
    expect(multiSnapshot.actions.get(multiStep.id)?.ask).toBe("Include guide examples? + 1 more");
    expect(
      applySyncEvent(multiSnapshot, {
        type: "delta",
        revision: 2,
        changes: [{ kind: "action", value: { ...multiStep, ask: "Include guide examples?" } }],
      }).actions.get(multiStep.id)?.ask,
    ).toBe("Include guide examples? + 1 more");
    expect(
      applySyncEvent(multiSnapshot, {
        type: "delta",
        revision: 3,
        changes: [
          {
            kind: "action",
            value: {
              ...multiStep,
              steps: [
                { ...multiStep.steps[0]!, heading: "Target" },
                { ...multiStep.steps[1]!, heading: "Window" },
              ],
              ask: "Target",
            },
          },
        ],
      }).actions.get(multiStep.id)?.ask,
    ).toBe("Target + 1 more");
    expect(
      applySyncEvent(multiSnapshot, {
        type: "delta",
        revision: 4,
        changes: [
          {
            kind: "action",
            value: {
              ...multiStep,
              steps: [
                ...multiStep.steps,
                { id: "s3", heading: "Secret", question: "API key", kind: "secret" },
              ],
              ask: "Question",
            },
          },
        ],
      }).actions.get(multiStep.id)?.ask,
    ).toBe("Question");
  });
  it("keeps the active pause across snapshots and ignores a stale resume", () => {
    const paused = applySyncEvent(emptyEchoState(), {
      type: "snapshot",
      snapshot: { ...emptySnapshot(3), automationPause: "hold" },
    });
    expect(paused.automationPause).toBe("hold");
    const stopping = applySyncEvent(paused, {
      type: "delta",
      revision: 4,
      changes: [{ kind: "automation_pause", value: "stop" }],
    });
    const release = { kind: "automation_pause", value: null } as const;
    expect(
      applySyncEvent(stopping, { type: "delta", revision: 3, changes: [release] }).automationPause,
    ).toBe("stop");
    expect(
      applySyncEvent(stopping, { type: "delta", revision: 5, changes: [release] }).automationPause,
    ).toBeNull();
  });
  it("drops only the replaced widget's snapshots on code, manifest and approval deltas", () => {
    const widgetId = "release" as WidgetId;
    const now = "2026-09-11T12:00:00.000Z";
    const widget = {
      id: widgetId,
      kind: "custom",
      slug: "release" as WidgetSlug,
      origin: "local",
      status: "ok",
      manifest: null,
      manifestDigest: "m1",
      codeDigest: "c1",
      gitCommitSha: null,
      updatedAt: now,
    } as const;
    const approval = {
      widgetId,
      capabilitiesDigest: "cap",
      codeDigest: null,
      approvedBySessionId: "owner",
      approvedAt: now,
      revokedAt: null,
    };
    const snapshot = {
      widgetId,
      size: "s",
      configDigest: "default",
      tree: null,
      data: { private: true },
      error: null,
      refreshedAt: now,
      durationMs: 1,
    } as const;
    const other = { ...snapshot, widgetId: "other" as WidgetId };
    const state = applySyncEvent(emptyEchoState(), {
      type: "snapshot",
      snapshot: {
        ...emptySnapshot(1),
        widgets: [widget],
        widgetApprovals: [approval],
        widgetSnapshots: [snapshot, { ...snapshot, size: "l", configDigest: "custom" }, other],
      },
    });
    const update = (change: EchoDeltaEntity) =>
      applySyncEvent(state, { type: "delta", revision: 2, changes: [change] }).widgetSnapshots;
    expect(
      update({ kind: "widget", value: { ...widget, appearance: { title: "Shipping" } } }),
    ).toBe(state.widgetSnapshots);
    for (const change of [
      { kind: "widget", value: { ...widget, codeDigest: "c2" } },
      { kind: "widget", value: { ...widget, manifestDigest: "m2" } },
      { kind: "widget", value: { ...widget, origin: "imported" } },
      { kind: "widget_approval", value: approval },
      { kind: "widget_approval", value: { ...approval, revokedAt: now } },
    ] satisfies EchoDeltaEntity[]) {
      expect([...update(change).values()]).toEqual([other]);
    }
    expect(state.widgetSnapshots.size).toBe(3);
  });

  it("distinguishes unknown and explicitly unassigned conversations across machines and replay", () => {
    const first = {
      environmentId: "env:one" as EnvironmentId,
      threadId: "same" as ThreadId,
      source: "bind" as const,
      spaceId: null,
      revision: 1,
    };
    const second = {
      ...first,
      environmentId: "env" as EnvironmentId,
      threadId: "one:same" as ThreadId,
      spaceId: "space" as SpaceId,
    };
    let state = applySyncEvent(emptyEchoState(), {
      type: "snapshot",
      snapshot: { ...emptySnapshot(1), threadAssignments: [first, second] },
    });
    expect(selectThreadAssignment(state, "env:one", "same")).toEqual(first);
    expect(selectThreadSpaceId(state, "env", "one:same")).toBe("space");
    const moved = { ...first, source: "move" as const, spaceId: "other" as SpaceId, revision: 2 };
    state = applySyncEvent(state, {
      type: "delta",
      revision: 2,
      changes: [{ kind: "thread_assignments", values: [moved] }],
    });
    state = applySyncEvent(state, {
      type: "delta",
      revision: 3,
      changes: [
        { kind: "thread_assignments", values: [first] },
        {
          kind: "thread_assignments_deleted",
          environmentId: second.environmentId,
          threadIds: [second.threadId],
        },
      ],
    });
    expect(selectThreadAssignment(state, "env", "one:same")).toBeNull();
    expect(selectThreadSpaceId(state, "env:one", "same")).toBe("other");
  });

  it("hydrates from snapshot, applies monotonic deltas, ignores stale revisions, and deletes entities", () => {
    const space: Space = {
      id: "proj_1" as SpaceId,
      name: "Echo",
      color: "#6366f1",
      status: "active",
      description: "",
      pinned: false,
      position: 0,
      icon: null,
      updatedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
      orchestratorThreadId: null,
      createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
    };

    let state = emptyEchoState();
    expect(state.hydrated).toBe(false);
    state = applySyncEvent(state, { type: "snapshot", snapshot: emptySnapshot(1) });
    expect(state.status).toBe("connected");
    expect(state.hydrated).toBe(true);
    expect(state.revision).toBe(1);

    // Apply delta rev 2 adding space
    state = applySyncEvent(state, {
      type: "delta",
      revision: 2,
      changes: [{ kind: "space", value: space }],
    });
    expect(state.revision).toBe(2);
    expect(state.spaces.size).toBe(1);

    // Stale rev 2 ignored
    const afterStale = applySyncEvent(state, {
      type: "delta",
      revision: 2,
      changes: [{ kind: "space_deleted", id: space.id }],
    });
    expect(afterStale.spaces.size).toBe(1);

    // Rev 3 deletes space
    state = applySyncEvent(state, {
      type: "delta",
      revision: 3,
      changes: [{ kind: "space_deleted", id: space.id }],
    });
    expect(state.revision).toBe(3);
    expect(state.spaces.size).toBe(0);
  });

  it("handles goal_deleted, widget_deleted, board_deleted orphan pruning, and space_deleted cascade", () => {
    const spaceId = "proj_c" as SpaceId;
    const goalId = "goal_c" as GoalId;
    const checkId = "chk_c" as GoalCheckId;
    const actionId = "act_c" as ActionId;
    const linkId = "lnk_c" as ThreadLinkId;
    const boardId = "brd_c" as BoardId;
    const bwId = "bw_c" as BoardWidgetId;
    const widgetId = "wdg_c" as WidgetId;
    const now = "2026-01-01T00:00:00.000Z" as IsoDateTime;

    let state = applySyncEvent(emptyEchoState(), {
      type: "snapshot",
      snapshot: {
        ...emptySnapshot(5),
        spaces: [
          {
            id: spaceId,
            name: "Cascade",
            color: "#3b82f6",
            status: "active",
            description: "",
            pinned: false,
            position: 0,
            icon: null,
            updatedAt: now,
            orchestratorThreadId: null,
            createdAt: now,
          },
        ],
        goals: [
          {
            id: goalId,
            spaceId: spaceId,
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
            lastCommandResult: null,
          },
        ],
        actions: [
          {
            id: actionId,
            spaceId: spaceId,
            checkId,
            environmentId: null,
            threadId: null,
            source: "orchestrator",
            sourceRef: null,
            dedupeKey: "question",
            kind: "input",
            rank: 1,
            ask: "Proceed?",
            summary: "",
            options: [],
            steps: [],
            recommendation: null,
            evidence: [],
            effect: null,
            payloadDigest: null,
            status: "resolved",
            snoozedUntil: null,
            resolvedBy: "user",
            resolution: { note: "Yes" },
            undo: null,
            createdAt: now,
            resolvedAt: now,
          },
        ],
        managedThreads: [
          {
            environmentId: "env_master" as EnvironmentId,
            threadId: "thr_1" as ThreadId,
            spaceId: spaceId,
            launchedByEcho: true,
            managed: true,
            purpose: "work",
            autoFollowUps: 0,
            reviewRound: 0,
          },
        ],
        wakes: [
          {
            id: "wake_c" as WakeId,
            spaceId: spaceId,
            reason: "settled",
            eventIds: [],
            status: "settled",
            orchestratorThreadId: null,
            runId: null,
            toolCalls: 0,
            createdAt: now,
            settledAt: now,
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
          { id: boardId, spaceId: spaceId, slug: "ops" as BoardSlug, title: "Ops", position: 1 },
        ],
        boardWidgets: [
          {
            id: bwId,
            boardId,
            widgetId,
            size: "l",
            position: 0,
            hidden: false,
            config: {},
            configDigest: EMPTY_WIDGET_CONFIG_DIGEST,
          },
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

    const deleted = applySyncEvent(state, {
      type: "delta",
      revision: 6,
      changes: [{ kind: "space_deleted", id: spaceId }],
    });
    expect(deleted.actions.get(actionId)).toMatchObject({
      spaceId: null,
      checkId: null,
      resolution: { note: "Yes" },
    });
    expect(deleted.wakes.size).toBe(0);
    expect(deleted.managedThreads.get(JSON.stringify(["env_master", "thr_1"]))?.spaceId).toBeNull();
    expect(deleted.boardWidgets.size).toBe(0);
    const removed = applySyncEvent(deleted, {
      type: "delta",
      revision: 7,
      changes: [
        {
          kind: "managed_thread_deleted",
          environmentId: "env_master" as EnvironmentId,
          threadId: "thr_1" as ThreadId,
        },
      ],
    });
    expect(removed.managedThreads.size).toBe(0);
    expect(state.actions.get(actionId)?.checkId).toBe(checkId);

    // 1. goal_deleted prunes goal, its checks, and their links
    state = applySyncEvent(state, {
      type: "delta",
      revision: 6,
      changes: [{ kind: "goal_deleted", id: goalId }],
    });
    expect(state.goals.size).toBe(0);
    expect(state.checks.size).toBe(0);
    expect(state.links.size).toBe(0);
    expect(state.actions.get(actionId)).toMatchObject({ spaceId: spaceId, checkId: null });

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
          value: {
            id: bwId,
            boardId,
            widgetId,
            size: "s",
            position: 0,
            hidden: false,
            config: {},
            configDigest: EMPTY_WIDGET_CONFIG_DIGEST,
          },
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
