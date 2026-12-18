import { emptyEchoState } from "@echo/client/sync";
import type {
  Action,
  EffectRecord,
  EnvironmentId,
  FleetEnvironment,
  OrchestratorWork,
  RunId,
  SpaceId,
  ThreadAssignment,
  ThreadId,
} from "@echo/contracts";
import { expect, it, vi } from "vite-plus/test";
import {
  actionThreadCurrentInSpace,
  actionThreadInSpace,
  activityEntries,
  captureNotice,
  itemAction,
  itemProgress,
  reportHistoryAction,
  reportNotice,
  reportOutcome,
  reportProgress,
  workerRows,
  workerKey,
} from "./work";
import { registerWorkerNavigation, routeWorkerChild } from "./workerNavigation";
import {
  permissionChanges,
  permissionKey,
  withSavedMode,
  workerModeRestrictions,
} from "./workerPermissions";

const spaceId = "alpha" as SpaceId;
const otherSpace = "bravo" as SpaceId;
const threadId = "thread" as ThreadId;
const environmentId = "one" as EnvironmentId;
const otherMachine = "two" as EnvironmentId;
const ref = { threadId, environmentId };
const startedAt = "2026-01-02T00:00:00Z";
const completedAt = "2026-01-03T00:00:00Z";
const worker = {
  ...ref,
  spaceId,
  title: "Build",
  status: "completed",
  latestRunId: "run" as RunId,
  startedAt,
  updatedAt: completedAt,
  projectId: null,
  managed: true,
  launchedByEcho: true,
  hasPendingWork: false,
  settled: true,
  runningSubagentCount: 0,
  remoteControls: [],
} as const;
const result = {
  ...ref,
  spaceId,
  id: "latest",
  runId: worker.latestRunId,
  title: "Build",
  summary: "Done",
  completedAt,
  handledAt: null,
  attempts: 1,
  outcome: "completed",
  truncated: false,
  checkIds: [],
  items: [],
  changes: [],
  verification: [],
  evidence: [],
};
const work: OrchestratorWork = {
  workers: [worker, { ...worker, environmentId: otherMachine, status: "working" }],
  results: [{ ...result, id: "previous", spaceId: otherSpace, summary: "Moved" }, result],
  budget: null,
  pendingOperations: 0,
  pendingReports: 0,
  pendingReviews: 0,
};

it("applies permission changes only to the current eligible workers and their exact assignments", () => {
  const first = {
    ...worker,
    settled: false,
    canChangeRuntimeMode: true,
    assignmentRevision: 0,
    runtimeMode: "approval-required" as const,
  };
  const second = { ...first, environmentId: otherMachine };
  const changes = permissionChanges(
    [
      first,
      second,
      { ...first, settled: true },
      { ...first, managed: false },
      { ...first, runtimeMode: "auto" },
      { ...first, canChangeRuntimeMode: false },
      { ...first, status: "offline" },
      { ...worker, settled: false },
    ],
    "auto",
  );
  expect(changes.map(({ payload }) => payload)).toEqual(
    [environmentId, otherMachine].map((machine) => ({
      spaceId,
      threadId,
      environmentId: machine,
      assignmentRevision: 0,
      expectedRuntimeMode: "approval-required",
      runtimeMode: "auto",
    })),
  );
  expect(permissionKey(first)).not.toBe(permissionKey(second));
  expect(permissionKey(first)).not.toBe(permissionKey({ ...first, assignmentRevision: 1 }));
  const saved = new Map([
    [permissionKey(first), { updatedAt: first.updatedAt, runtimeMode: "auto" as const }],
  ]);
  expect(withSavedMode({ ...first }, saved).runtimeMode).toBe("auto");
  expect(withSavedMode(second, saved).runtimeMode).toBe("approval-required");
  expect(withSavedMode({ ...first, assignmentRevision: 1 }, saved).runtimeMode).toBe(
    "approval-required",
  );
  const refreshed = {
    ...first,
    updatedAt: "2026-01-03T00:01:00Z",
    runtimeMode: "full-access" as const,
  };
  expect(withSavedMode(refreshed, saved).runtimeMode).toBe("full-access");
  const canApply = (target: { environmentId: EnvironmentId }) =>
    target.environmentId === otherMachine;
  expect(
    permissionChanges([first, second], "auto", canApply).map((change) => change.worker),
  ).toEqual([second]);
});

it("reports partial support across machines and blocks unavailable modes on a single worker", () => {
  const unrestricted = { name: "Desktop", machineDenial: undefined, supported: undefined };
  const restricted = { ...unrestricted, name: "Laptop", machineDenial: "Supervised only" };
  const fallback = { ...unrestricted, name: "Remote", supported: ["approval-required"] as const };
  expect(
    workerModeRestrictions("auto", [restricted, unrestricted, fallback], "Provider fallback"),
  ).toEqual({
    disabled: false,
    warning: "Laptop · Supervised only\nRemote · Provider fallback",
  });
  expect(workerModeRestrictions("auto", [restricted, fallback], "Provider fallback").disabled).toBe(
    true,
  );
  expect(workerModeRestrictions("auto", [fallback], "Provider fallback")).toEqual({
    disabled: true,
    warning: "Provider fallback",
  });
  expect(workerModeRestrictions("approval-required", [fallback], "Provider fallback")).toEqual({
    disabled: false,
    warning: "",
  });
});

it("keeps decisions, pending work and reports scoped to both the machine and current space", () => {
  const action = {
    ...ref,
    id: "ask",
    ask: "Choose",
    spaceId,
    status: "open",
    createdAt: startedAt,
  } as Action;
  const moved = { ...action, id: "old" as Action["id"], spaceId: otherSpace };
  const state = {
    ...emptyEchoState(),
    actions: new Map([
      [action.id, action],
      [moved.id, moved],
    ]),
  };
  const rows = workerRows(state, work, spaceId);
  expect(rows[0]).toMatchObject({ group: "Waiting on you", pending: [action], result });
  expect(rows[1]).toMatchObject({ group: "Working", pending: [], result: null });
  expect(workerRows(state, work, otherSpace)).toEqual([]);
  expect(activityEntries(state, work, spaceId).map((entry) => entry.event)).toEqual([
    "Reported",
    "Started work",
    "Started work",
    "Created action",
  ]);
});

it("only routes native side panel requests for the visible worker and releases it on close", () => {
  const first = vi.fn();
  const second = vi.fn();
  const release = registerWorkerNavigation(ref, first);
  const cleanup = registerWorkerNavigation(ref, second);
  release();
  const child = { environmentId, threadId: "child" as ThreadId };
  try {
    expect(routeWorkerChild({ ...ref, environmentId: otherMachine }, child)).toBe(false);
    expect(routeWorkerChild(ref, ref)).toBe(false);
    expect(routeWorkerChild(ref, child)).toBe(true);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledExactlyOnceWith(child);
  } finally {
    cleanup();
  }
  expect(routeWorkerChild(ref, child)).toBe(false);
});

it("keeps live execution status distinct from pending decisions, review and disconnection", () => {
  const state = emptyEchoState();
  const activity = (
    current: (typeof work.workers)[number],
    report: (typeof work.results)[number],
  ) => workerRows(state, { ...work, workers: [current], results: [report] }, spaceId)[0]!;
  expect(activity(worker, { ...result, waiting: 2 })).toMatchObject({
    status: "Waiting on you",
    group: "Waiting on you",
  });
  expect(activity(worker, { ...result, analysis: "pending" })).toMatchObject({
    status: "Reviewing result",
    group: "Working",
  });
  expect(activity({ ...worker, status: "waiting" }, result).status).toBe("Waiting on another task");
  expect(activity({ ...worker, status: "offline", hasPendingWork: true }, result).status).toBe(
    "Disconnected",
  );
  expect(activity(worker, { ...result, outstanding: 2 }).status).toBe("Finished");
  expect(reportProgress({ ...result, outstanding: 2 })).toBe("2 items pending");
  expect(
    activity(
      { ...worker, latestRunId: "new" as RunId, status: "working" },
      { ...result, waiting: 2 },
    ).status,
  ).toBe("Working");
});

it("hides stale reports and navigation immediately after a move away and back", () => {
  const assignment = { ...ref, spaceId, revision: 8, source: "move" as const };
  const state = { ...emptyEchoState(), threadAssignments: new Map([[workerKey(ref), assignment]]) };
  const stale = {
    ...work,
    workers: [{ ...worker, assignmentRevision: 3 }],
    results: [{ ...result, assignmentRevision: 3 }],
  };
  expect(workerRows(state, stale, null)).toHaveLength(0);
  expect(activityEntries(state, stale, null)).toHaveLength(0);
  const fresh = { ...stale, workers: [{ ...worker, assignmentRevision: 8 }] };
  expect(workerRows(state, fresh, null)).toMatchObject([{ result: null }]);
});

it("shows one read-only history warning to the current assignment only", () => {
  const owner = { ...ref, spaceId, revision: 8, source: "move" as const };
  const state = { ...emptyEchoState(), threadAssignments: new Map([[workerKey(ref), owner]]) };
  const row = {
    ...worker,
    assignmentRevision: 8,
    captureHealth: { gaps: 2, quarantined: true, since: startedAt },
  };
  const snapshot = { ...work, workers: [row], results: [] };
  expect(captureNotice(row)).toMatch(/connected.*original Space owner/);
  expect(workerRows(state, snapshot, spaceId)[0]?.status).toBe("Needs review");
  expect(
    activityEntries(state, snapshot, spaceId).filter((e) => e.kind === "capture"),
  ).toHaveLength(1);
  expect(activityEntries(state, snapshot, otherSpace)).toHaveLength(0);
  expect(
    activityEntries(state, { ...snapshot, workers: [{ ...row, assignmentRevision: 7 }] }, null),
  ).toHaveLength(0);
});

it("only links authorized decisions and distinguishes delivery from verified proof", () => {
  const action = {
    ...ref,
    id: "ask",
    ask: "Choose",
    spaceId,
    status: "resolved",
    sourceRef: result.id,
  } as Action;
  const state = { ...emptyEchoState(), actions: new Map([[action.id, action]]) };
  const item = {
    kind: "decision" as const,
    id: "question",
    text: "Choose",
    disposition: {
      kind: "action",
      reason: "Decision required",
      reference: action.id,
      at: completedAt,
    },
  };
  expect(itemAction(state, result, item)).toBe(action);
  expect(itemAction(state, { ...result, spaceId: otherSpace }, item)).toBeNull();
  expect(itemProgress({ ...item, delivery: "saved" }, action)).toBe("Answer saved");
  expect(itemProgress({ ...item, delivery: "waiting" }, action)).toBe("Waiting for worker");
  expect(itemProgress({ ...item, delivery: "needs_attention" }, action)).toBe(
    "Follow-up needs attention",
  );
  expect(reportOutcome({ ...result, nativeStatus: "failed" })).toBe("Failed");
  expect(reportOutcome({ ...result, nativeStatus: "interrupted" })).toBe("Interrupted");
  expect(reportOutcome({ ...result, outcome: "cancelled", nativeStatus: "interrupted" })).toBe(
    "Interrupted",
  );
  expect(reportNotice({ ...result, coverage: "truncated" })).toMatch(/only part/);
  expect(reportNotice({ ...result, coverage: "missing" })).toMatch(/check this run again/);
  expect(reportNotice({ ...result, analysis: "unavailable" })).toMatch(/missing/);
});

it("links each accepted or failed follow-up to the decision without exposing raw message content", () => {
  const action = {
    ...ref,
    id: "ask",
    ask: "Choose",
    spaceId,
    createdAt: startedAt,
    status: "resolved",
    resolvedAt: completedAt,
    resolvedBy: "user",
  } as Action;
  const receipt = {
    id: "operation",
    actionId: action.id,
    kind: "send_message",
    status: "done",
    finishedAt: "2026-01-03T00:01:00Z",
    t3CommandId: "native",
    payload: { message: "private!" },
  } as EffectRecord;
  const state = {
    ...emptyEchoState(),
    actions: new Map([[action.id, action]]),
    effects: new Map([
      [receipt.id, receipt],
      ["duplicate" as EffectRecord["id"], receipt],
    ]),
  };
  const timeline = activityEntries(state, work, spaceId);
  expect(timeline.filter((e) => e.event === "Follow-up sent")).toHaveLength(1);
  expect(timeline[0]).toMatchObject({ kind: "action", action });
  expect(JSON.stringify(timeline)).not.toContain("private!");
  expect(activityEntries(state, work, otherSpace).some((e) => e.kind === "action")).toBe(false);
});

it("links authorized cross-thread and Space-level blocking decisions and rechecks thread ownership on move (#66)", () => {
  const decisionThread = { environmentId, threadId: "decision" as ThreadId };
  const otherMachineThread = {
    environmentId: otherMachine,
    threadId: "remote-decision" as ThreadId,
  };
  const taskItem = {
    kind: "task" as const,
    id: "export",
    text: "Prepare an export",
    canStop: true,
    disposition: {
      kind: "blocked",
      reason: "The export format is undecided.",
      reference: "act_blocked",
      at: completedAt,
    },
  };
  const makeBlockedAction = (overrides: Partial<Action> = {}) =>
    ({
      id: "act_blocked",
      ask: "Which export format should we use?",
      spaceId,
      environmentId,
      threadId: decisionThread.threadId,
      source: "orchestrator",
      sourceRef: null,
      dedupeKey: "fmt",
      kind: "review",
      status: "open",
      options: [{ id: "csv", label: "CSV" }],
      steps: [],
      createdAt: startedAt,
      ...overrides,
    }) as Action;

  const activeSpace = {
    id: spaceId,
    name: "Alpha",
    color: "#3b82f6",
    description: "",
    pinned: false,
    position: 0,
    icon: null,
    status: "active" as const,
    orchestratorThreadId: null,
    createdAt: startedAt,
    updatedAt: startedAt,
  };
  const baseState = {
    ...emptyEchoState(),
    hydrated: true,
    spaces: new Map([[spaceId, activeSpace]]),
    threadAssignments: new Map<string, ThreadAssignment>([
      [workerKey(ref), { ...ref, spaceId, revision: 1, source: "bind" }],
      [workerKey(decisionThread), { ...decisionThread, spaceId, revision: 1, source: "bind" }],
      [
        workerKey(otherMachineThread),
        { ...otherMachineThread, spaceId, revision: 1, source: "bind" },
      ],
    ]),
  };
  const ownedResult = { ...result, assignmentRevision: 1 };

  // Open and snoozed cross-thread decisions in the same Space are visible.
  for (const status of ["open", "snoozed"] as const) {
    const cross = makeBlockedAction({ status });
    const crossState = { ...baseState, actions: new Map([[cross.id, cross]]) };
    expect(itemAction(crossState, ownedResult, taskItem, spaceId)).toBe(cross);
    expect(reportHistoryAction(crossState, ownedResult, cross.id)).toBe(cross);
    expect(itemProgress(taskItem, cross)).toBe(status === "open" ? "Waiting on you" : "Snoozed");

    // Cross-machine thread in the same Space is also visible.
    const remote = makeBlockedAction({ ...otherMachineThread, status });
    const remoteState = { ...baseState, actions: new Map([[remote.id, remote]]) };
    expect(itemAction(remoteState, ownedResult, taskItem, spaceId)).toBe(remote);

    // Space-level decision (no thread) is visible even with canStop=false (stop permissions stay separate).
    const spaceLevel = makeBlockedAction({ environmentId: null, threadId: null, status });
    const spaceState = { ...baseState, actions: new Map([[spaceLevel.id, spaceLevel]]) };
    expect(itemAction(spaceState, ownedResult, { ...taskItem, canStop: false }, spaceId)).toBe(
      spaceLevel,
    );
  }

  // Moving ONLY the decision thread to another Space hides the link immediately.
  const cross = makeBlockedAction();
  const movedDecisionState = {
    ...baseState,
    actions: new Map([[cross.id, cross]]),
    threadAssignments: new Map<string, ThreadAssignment>([
      ...baseState.threadAssignments,
      [
        workerKey(decisionThread),
        { ...decisionThread, spaceId: otherSpace, revision: 2, source: "move" },
      ],
    ]),
  };
  expect(itemAction(movedDecisionState, ownedResult, taskItem, spaceId)).toBeNull();
  expect(reportHistoryAction(movedDecisionState, ownedResult, cross.id)).toBeNull();
  expect(itemProgress(taskItem, null)).toBe("Blocked");

  // Unassigned decision thread, expired, archived Space, cross-Space scope, and removed machine stay hidden.
  const unassignedDecision = {
    ...baseState,
    actions: new Map([[cross.id, cross]]),
    threadAssignments: new Map([
      [workerKey(ref), { ...ref, spaceId, revision: 1, source: "bind" as const }],
    ]),
  };
  expect(itemAction(unassignedDecision, ownedResult, taskItem, spaceId)).toBeNull();

  const expired = makeBlockedAction({ status: "expired" });
  expect(
    itemAction({ ...baseState, actions: new Map([[expired.id, expired]]) }, ownedResult, taskItem),
  ).toBeNull();

  const archivedSpaceState = {
    ...baseState,
    actions: new Map([[cross.id, cross]]),
    spaces: new Map([[spaceId, { ...activeSpace, status: "archived" as const }]]),
  };
  expect(itemAction(archivedSpaceState, ownedResult, taskItem, spaceId)).toBeNull();

  expect(
    itemAction(
      { ...baseState, actions: new Map([[cross.id, cross]]) },
      ownedResult,
      taskItem,
      otherSpace,
    ),
  ).toBeNull();

  const removedEnvState = {
    ...baseState,
    actions: new Map([[cross.id, cross]]),
    environments: new Map<EnvironmentId, FleetEnvironment>([
      [
        environmentId,
        {
          environmentId,
          name: "Removed",
          role: "worker",
          endpointUrl: "http://127.0.0.1:3773",
          sessionSecretRef: "sec_removed",
          status: "removed",
          scopes: [],
          t3Version: null,
          capabilities: [],
          versionWarning: null,
          lastSeenAt: null,
        },
      ],
    ]),
  };
  expect(itemAction(removedEnvState, ownedResult, taskItem, spaceId)).toBeNull();
  expect(reportHistoryAction(removedEnvState, ownedResult, cross.id)).toBeNull();
  expect(
    reportHistoryAction(
      { ...baseState, actions: new Map([[expired.id, expired]]) },
      ownedResult,
      expired.id,
    ),
  ).toBeNull();

  // Moving the decision thread away and back (predating move revision) keeps links hidden,
  // including for same-thread links and actions without createdRevision.
  const preMoveCross = makeBlockedAction({ createdRevision: 2 });
  const moveBackCrossState = {
    ...baseState,
    actions: new Map([[preMoveCross.id, preMoveCross]]),
    threadAssignments: new Map<string, ThreadAssignment>([
      ...baseState.threadAssignments,
      [workerKey(decisionThread), { ...decisionThread, spaceId, revision: 5, source: "move" }],
    ]),
  };
  expect(actionThreadCurrentInSpace(moveBackCrossState, spaceId, preMoveCross)).toBe(false);
  expect(actionThreadInSpace(moveBackCrossState, ownedResult, preMoveCross)).toBe(false);
  expect(itemAction(moveBackCrossState, ownedResult, taskItem, spaceId)).toBeNull();
  expect(reportHistoryAction(moveBackCrossState, ownedResult, preMoveCross.id)).toBeNull();
  // Missing createdRevision also fails closed when owner.source === "move".
  expect(actionThreadCurrentInSpace(moveBackCrossState, spaceId, makeBlockedAction())).toBe(false);

  // Same-thread pre-move action must NOT bypass move revision check even when report is post-move.
  const sameThreadPreMove = makeBlockedAction({ threadId, createdRevision: 2 });
  const postMoveReport = { ...result, assignmentRevision: 5 };
  const moveBackSameState = {
    ...baseState,
    actions: new Map([[sameThreadPreMove.id, sameThreadPreMove]]),
    threadAssignments: new Map<string, ThreadAssignment>([
      [workerKey(ref), { ...ref, spaceId, revision: 5, source: "move" }],
    ]),
  };
  expect(actionThreadInSpace(moveBackSameState, postMoveReport, sameThreadPreMove)).toBe(false);
  expect(itemAction(moveBackSameState, postMoveReport, taskItem, spaceId)).toBeNull();

  // A new action created AFTER the move-back (createdRevision >= owner.revision) IS visible.
  const postMoveCross = makeBlockedAction({ createdRevision: 5 });
  expect(actionThreadCurrentInSpace(moveBackCrossState, spaceId, postMoveCross)).toBe(true);
  expect(
    itemAction(
      { ...moveBackCrossState, actions: new Map([[postMoveCross.id, postMoveCross]]) },
      ownedResult,
      taskItem,
      spaceId,
    ),
  ).toBe(postMoveCross);
});
