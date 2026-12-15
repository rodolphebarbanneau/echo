import { emptyEchoState } from "@echo/client/sync";
import type {
  Action,
  EffectRecord,
  EnvironmentId,
  OrchestratorWork,
  RunId,
  SpaceId,
  ThreadId,
} from "@echo/contracts";
import { expect, it, vi } from "vite-plus/test";
import {
  activityEntries,
  captureNotice,
  itemAction,
  itemProgress,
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
