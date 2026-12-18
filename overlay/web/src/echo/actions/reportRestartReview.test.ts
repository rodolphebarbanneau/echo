import { describe, expect, it } from "vite-plus/test";
import { emptyEchoState, type EchoClientState } from "@echo/client/sync";
import {
  scopedThreadIdentityKey,
  type Action,
  type ActionId,
  type EnvironmentId,
  type IsoDateTime,
  type RunId,
  type Space,
  type SpaceId,
  type ThreadId,
  type WorkerResult,
} from "@echo/contracts";
import { decisionReports, reportItemKeyById } from "./reportItems";
import {
  describeRestartItemDependencies,
  reportRestartReviewCopy,
  resolveRestartReviewSelection,
} from "./reportRestartReview";

const SPACE_ID = "space_docs" as SpaceId;
const ENV_ID = "env_local" as EnvironmentId;
const THREAD_ID = "thr_docs" as ThreadId;
const ACTION_ID = "act_saved" as ActionId;
const AT = "2026-12-18T12:00:00.000Z" as IsoDateTime;

const savedAction: Action = {
  id: ACTION_ID,
  rank: 1,
  status: "resolved",
  spaceId: SPACE_ID,
  environmentId: ENV_ID,
  threadId: THREAD_ID,
  checkId: null,
  createdAt: AT,
  source: "orchestrator",
  sourceRef: null,
  dedupeKey: "review:docs",
  ask: "How should we proceed?",
  kind: "review",
  summary: "Paused follow-ups.",
  options: [{ id: "pause", label: "Pause publication", hint: "Keep internal." }],
  steps: [],
  recommendation: null,
  evidence: [],
  effect: null,
  payloadDigest: null,
  snoozedUntil: null,
  resolvedAt: AT,
  resolvedBy: "user",
  resolution: {
    optionId: "pause",
    stopItems: [{ resultId: "r1", revision: 2, itemIds: ["a", "b", "restarted", "done"] }],
  },
  undo: null,
};

const activeSpace: Space = {
  id: SPACE_ID,
  name: "Docs",
  color: "#2563eb",
  description: "",
  pinned: false,
  position: 0,
  icon: null,
  createdAt: AT,
  updatedAt: AT,
  status: "active",
  orchestratorThreadId: null,
};

const state: EchoClientState = {
  ...emptyEchoState(),
  spaces: new Map([[SPACE_ID, activeSpace]]),
  actions: new Map([[ACTION_ID, savedAction]]),
  threadAssignments: new Map([
    [
      scopedThreadIdentityKey(ENV_ID, THREAD_ID),
      {
        environmentId: ENV_ID,
        threadId: THREAD_ID,
        spaceId: SPACE_ID,
        source: "bind",
        revision: 1,
      },
    ],
  ]),
};

function makeReport(): WorkerResult {
  return {
    id: "r1",
    spaceId: SPACE_ID,
    environmentId: ENV_ID,
    threadId: THREAD_ID,
    runId: "run_1" as RunId,
    title: "Release notes worker",
    summary: "Prepared release draft.",
    completedAt: AT,
    handledAt: null,
    attempts: 1,
    outcome: "completed",
    assignmentRevision: 1,
    revision: 4,
    truncated: false,
    checkIds: [],
    changes: [],
    verification: [],
    evidence: [],
    items: [
      {
        id: "a",
        kind: "task",
        text: "Prepare release notes",
        canStop: false,
        disposition: { kind: "stopped", reference: ACTION_ID, reason: "Stopped", at: AT },
        userDecisions: [
          {
            actionId: ACTION_ID,
            optionId: "pause",
            label: "Pause publication",
            operation: "stop",
            at: AT,
          },
        ],
      },
      {
        id: "b",
        kind: "task",
        text: "Publish changelog",
        canStop: false,
        dependsOn: ["a", "external_stopped"],
        prerequisiteState: {
          status: "stopped",
          stoppedIds: ["a", "external_stopped"],
          hasWaiting: true,
          hasReview: false,
        },
        disposition: { kind: "stopped", reference: ACTION_ID, reason: "Stopped", at: AT },
        userDecisions: [
          {
            actionId: ACTION_ID,
            optionId: "pause",
            label: "Pause publication",
            operation: "stop",
            at: AT,
          },
        ],
      },
      {
        id: "restarted",
        kind: "task",
        text: "Verify links",
        canStop: true,
        userDecisions: [
          {
            actionId: ACTION_ID,
            optionId: "pause",
            label: "Pause publication",
            operation: "stop",
            at: AT,
          },
          {
            actionId: ACTION_ID,
            optionId: "pause",
            label: "Pause publication",
            operation: "restart",
            at: AT,
          },
        ],
      },
      {
        id: "done",
        kind: "task",
        text: "Build archive",
        canStop: false,
        disposition: { kind: "verification", reference: "chk_1", reason: "Verified", at: AT },
        userDecisions: [
          {
            actionId: ACTION_ID,
            optionId: "pause",
            label: "Pause publication",
            operation: "stop",
            at: AT,
          },
        ],
      },
    ],
  };
}

describe("resolveRestartReviewSelection and dependency inspection", () => {
  it("preselects only currently stopped items, excludes restarted/completed/moved ones, and respects canOperate", () => {
    const reports = decisionReports(state, savedAction, [makeReport()], false);
    expect(reports).toHaveLength(1);
    const report = reports[0]!;
    const keyA = reportItemKeyById(report, "a");
    const keyB = reportItemKeyById(report, "b");

    const targeted = resolveRestartReviewSelection(
      savedAction,
      reports,
      {
        kind: "restart",
        scope: "items",
        items: [
          { resultId: "r1", itemId: "b" },
          { resultId: "r1", itemId: "restarted" },
          { resultId: "r1", itemId: "done" },
          { resultId: "moved_report", itemId: "secret" },
        ],
        invalidCount: 1,
      },
      true,
    );
    expect([...targeted.restartable]).toEqual([keyA, keyB]);
    expect([...targeted.preselected]).toEqual([keyB]);
    expect(targeted.matchedCount).toBe(1);
    expect(targeted.excludedCount).toBe(4);
    expect(targeted.otherStoppedCount).toBe(1);

    const readOnly = resolveRestartReviewSelection(
      savedAction,
      reports,
      { kind: "restart", scope: "all", items: [], invalidCount: 0 },
      false,
    );
    expect(readOnly.preselected.size).toBe(0);
    expect(readOnly.matchedCount).toBe(2);

    const all = resolveRestartReviewSelection(
      savedAction,
      reports,
      { kind: "restart", scope: "all", items: [], invalidCount: 0 },
      true,
    );
    expect([...all.preselected]).toEqual([keyA, keyB]);
    expect(all.excludedCount).toBe(0);
    expect(all.otherStoppedCount).toBe(0);
  });

  it("surfaces same-decision and external stopped prerequisites without leaking inaccessible IDs", () => {
    const reports = decisionReports(state, savedAction, [makeReport()], false);
    const report = reports[0]!;
    const itemB = report.items.find((item) => item.id === "b")!;
    const keyA = reportItemKeyById(report, "a");
    const keyB = reportItemKeyById(report, "b");
    const restartable = new Set([keyA, keyB]);

    const depsBefore = describeRestartItemDependencies(report, itemB, new Set([keyB]), restartable);
    expect(depsBefore.uncheckedStoppedPrerequisites).toEqual([
      { key: keyA, itemId: "a", text: "Prepare release notes", canRestartTogether: true },
    ]);
    expect(depsBefore.hasExternalStoppedPrerequisite).toBe(true);
    expect(depsBefore.hasWaiting).toBe(true);

    const depsAfter = describeRestartItemDependencies(
      report,
      itemB,
      new Set([keyA, keyB]),
      restartable,
    );
    expect(depsAfter.uncheckedStoppedPrerequisites).toEqual([]);
    expect(depsAfter.hasExternalStoppedPrerequisite).toBe(true);
  });

  it("provides localized EN and FR review copy", () => {
    expect(reportRestartReviewCopy("en").title).toBe("Review items to restart");
    expect(reportRestartReviewCopy("fr").title).toBe("Examiner la relance des éléments");
    expect(reportRestartReviewCopy("fr").excludedNotice(2)).toContain("exclus");
    expect(reportRestartReviewCopy("en").excludedNotice(1)).toContain("excluded");
  });
});
