import { describe, expect, it } from "vite-plus/test";
import type {
  Action,
  ActionId,
  EnvironmentId,
  IsoDateTime,
  ReportItemPrerequisiteState,
  SpaceId,
} from "@echo/contracts";
import { encodeRestartLinkItem, reportRestartPath, reportStopHistory } from "./ReportDecision.ts";
import type { ReportItem } from "./WorkerReport.ts";

const ACTION_ID = "act_stop_history" as ActionId;
const SPACE_ID = "space_docs" as SpaceId;
const ENV_ID = "env_local" as EnvironmentId;
const AT = "2026-12-18T12:00:00.000Z" as IsoDateTime;

function makeSavedDecision(
  stopItems: NonNullable<NonNullable<Action["resolution"]>["stopItems"]>,
): Action {
  return {
    id: ACTION_ID,
    rank: 1,
    status: "resolved",
    spaceId: SPACE_ID,
    environmentId: ENV_ID,
    threadId: null,
    checkId: null,
    createdAt: AT,
    source: "orchestrator",
    sourceRef: null,
    dedupeKey: "review:stop-history",
    ask: "How should we proceed with publication?",
    kind: "review",
    summary: "Stopped selected follow-ups.",
    options: [{ id: "pause", label: "Pause publication", hint: "Keep drafts internal." }],
    steps: [],
    recommendation: null,
    evidence: [],
    effect: null,
    payloadDigest: null,
    snoozedUntil: null,
    resolvedAt: AT,
    resolvedBy: "user",
    resolution: { optionId: "pause", stopItems },
    undo: null,
  };
}

function stoppedItem(id: string, extra: Partial<ReportItem> = {}): ReportItem {
  return {
    id,
    kind: "task",
    text: `Task ${id}`,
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
    ...extra,
  };
}

function report(
  items: readonly ReportItem[],
  states: Readonly<Record<string, ReportItemPrerequisiteState>> = {},
) {
  return {
    byId: new Map(items.map((item) => [item.id, item])),
    prerequisites: (item: ReportItem) => states[item.id],
  };
}

describe("ReportDecision restart deep links", () => {
  it("builds lossless, deduplicated, bounded review-only restart deep links", () => {
    const action = makeSavedDecision([]);
    expect(reportRestartPath(action)).toBe(`/echo/actions/${ACTION_ID}?reportReview=restart`);

    const encoded = encodeRestartLinkItem("res:a/b", "item:1/2");
    expect(encoded).toBe("res%3Aa%2Fb/item%3A1%2F2");

    const link = reportRestartPath(action, [
      { resultId: "res:a/b", itemId: "item:1/2" },
      { resultId: "res:a/b", itemId: "item:1/2" },
      { resultId: "", itemId: "ignored" },
    ]);
    const url = new URL(link, "https://echo.invalid");
    expect(url.pathname).toBe(`/echo/actions/${ACTION_ID}`);
    expect(url.searchParams.get("reportReview")).toBe("restart");
    expect(url.searchParams.getAll("item")).toEqual([encoded]);

    const many = Array.from({ length: 40 }, (_, i) => ({ resultId: "r1", itemId: `i${i}` }));
    const capped = new URL(reportRestartPath(action, many), "https://echo.invalid");
    expect(capped.searchParams.getAll("item")).toHaveLength(32);
  });

  it("excludes restarted, completed, and inaccessible items and exposes prerequisite links", () => {
    const action = makeSavedDecision([
      { resultId: "r1", revision: 1, itemIds: ["a", "b", "restarted", "done"] },
      { resultId: "r_moved", revision: 1, itemIds: ["secret"] },
    ]);
    const reports = new Map<string, readonly ReportItem[]>([
      [
        "r1",
        [
          stoppedItem("a"),
          stoppedItem("b", { dependsOn: ["a", "other_stopped", "open_dep"] }),
          {
            id: "other_stopped",
            kind: "task",
            text: "Stopped under another decision",
            disposition: {
              kind: "stopped",
              reference: "act_other" as ActionId,
              reason: "Stopped elsewhere",
              at: AT,
            },
          },
          { id: "open_dep", kind: "task", text: "Open prerequisite" },
          {
            id: "restarted",
            kind: "task",
            text: "Already restarted",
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
            text: "Completed externally",
            disposition: { kind: "verification", reference: "chk_1", reason: "Verified", at: AT },
          },
        ],
      ],
    ]);

    const { stopItems, reportRecovery } = reportStopHistory(action, (id) => {
      const items = reports.get(id);
      if (!items) return undefined;
      return report(items, {
        b: {
          status: "stopped",
          stoppedIds: ["a", "other_stopped"],
          hasWaiting: true,
          hasReview: false,
        },
      });
    });
    expect(stopItems).toEqual([{ resultId: "r1", revision: 1, itemIds: ["a", "b", "restarted"] }]);
    expect(reportRecovery).toMatchObject({
      stoppedCount: 2,
      restartedCount: 1,
      unavailableCount: 2,
      path: `/echo/actions/${ACTION_ID}`,
      restartPath: reportRestartPath(action, [
        { resultId: "r1", itemId: "a" },
        { resultId: "r1", itemId: "b" },
      ]),
      hasMoreStoppedItems: false,
    });
    expect(reportRecovery.stoppedItems).toEqual([
      {
        resultId: "r1",
        itemId: "a",
        restartPath: reportRestartPath(action, [{ resultId: "r1", itemId: "a" }]),
      },
      {
        resultId: "r1",
        itemId: "b",
        restartPath: reportRestartPath(action, [{ resultId: "r1", itemId: "b" }]),
        restartWithPrerequisitesPath: reportRestartPath(action, [
          { resultId: "r1", itemId: "a" },
          { resultId: "r1", itemId: "b" },
        ]),
        prerequisites: {
          stoppedSameDecisionIds: ["a"],
          stoppedOtherIds: ["other_stopped"],
          hasOpenPrerequisite: true,
        },
      },
    ]);
    // Never leaks moved report coordinates or already-restarted/completed items in restartPath.
    expect(reportRecovery.restartPath).not.toContain("r_moved");
    expect(reportRecovery.restartPath).not.toContain("restarted");
    expect(reportRecovery.restartPath).not.toContain("done");
  });

  it("uses decision-level restartPath when more than 32 items remain stopped and omits links when none remain", () => {
    const ids = Array.from({ length: 35 }, (_, i) => `t${i}`);
    const action = makeSavedDecision([{ resultId: "r1", revision: 1, itemIds: ids }]);
    const many = reportStopHistory(action, () => report(ids.map((id) => stoppedItem(id))));
    expect(many.reportRecovery.hasMoreStoppedItems).toBe(true);
    expect(many.reportRecovery.stoppedItems).toHaveLength(32);
    expect(many.reportRecovery.restartPath).toBe(`/echo/actions/${ACTION_ID}?reportReview=restart`);

    const none = reportStopHistory(action, () => undefined);
    expect(none.reportRecovery).toEqual({
      stoppedCount: 0,
      restartedCount: 0,
      unavailableCount: 35,
    });
    expect(none.reportRecovery).not.toHaveProperty("path");
    expect(none.reportRecovery).not.toHaveProperty("restartPath");
    expect(none.reportRecovery).not.toHaveProperty("stoppedItems");
  });

  it("never drops the requested item in favor of a long chain of stopped prerequisites", () => {
    const deps = Array.from({ length: 32 }, (_, i) => `dep${i}`);
    const ids = ["target", ...deps];
    const action = makeSavedDecision([{ resultId: "r1", revision: 1, itemIds: ids }]);
    const { reportRecovery } = reportStopHistory(action, () =>
      report(
        ids.map((id) => stoppedItem(id)),
        { target: { status: "stopped", stoppedIds: deps, hasWaiting: false, hasReview: false } },
      ),
    );
    const target = reportRecovery.stoppedItems?.[0];
    expect(target?.restartPath).toBe(
      reportRestartPath(action, [{ resultId: "r1", itemId: "target" }]),
    );
    expect(target?.prerequisites?.stoppedSameDecisionIds).toEqual(deps);
    expect(target).not.toHaveProperty("restartWithPrerequisitesPath");
  });
});
