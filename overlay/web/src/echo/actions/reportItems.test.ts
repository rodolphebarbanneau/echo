import { describe, expect, it } from "vite-plus/test";
import { emptyEchoState } from "@echo/client/sync";
import { scopedThreadIdentityKey } from "@echo/contracts";
import type {
  Action,
  ActionId,
  EnvironmentId,
  GoalCheckId,
  GoalId,
  IsoDateTime,
  ProjectId,
  RunId,
  SpaceId,
  ThreadAssignment,
  ThreadId,
  WorkerResult,
} from "@echo/contracts";
import {
  buildPendingDecisionPreview,
  buildSavedDecisionReceipt,
  canLookupReportDecision,
  decisionReports,
  formatReportItemDecisionLabel,
  hasUncheckedStoppedPrerequisite,
  isOrdinaryReviewDecision,
  itemPrerequisiteState,
  labelDecisionReports,
  prerequisiteStatusLabel,
  recordedStopCount,
  recordedStopRefs,
  reportDecisionListReceipt,
  reportItemKey,
  reportStopNotice,
  selectedItems,
} from "./reportItems";

const SPACE_ID = "space_guide" as SpaceId;
const OTHER_SPACE_ID = "space_other" as SpaceId;
const ENV_ID = "env_local" as EnvironmentId;
const THREAD_ID = "thread_guide" as ThreadId;
const CREATED_AT = "2026-12-16T10:00:00.000Z" as IsoDateTime;
const RESOLVED_AT = "2026-12-16T10:05:00.000Z" as IsoDateTime;
const RESTARTED_AT = "2026-12-16T10:20:00.000Z" as IsoDateTime;
const RESTOPPED_AT = "2026-12-16T10:25:00.000Z" as IsoDateTime;

function makeReview(overrides: Partial<Action> = {}): Action {
  return {
    id: "act_guide" as ActionId,
    spaceId: SPACE_ID,
    checkId: null,
    environmentId: null,
    threadId: null,
    source: "orchestrator",
    sourceRef: null,
    dedupeKey: "guide_review",
    kind: "review",
    rank: 1,
    ask: "How should we handle the guide?",
    summary: "Reviewers can keep it internal or plan a public edition.",
    options: [
      { id: "internal", label: "Keep the guide internal" },
      { id: "public", label: "Plan a public edition" },
    ],
    steps: [],
    recommendation: null,
    evidence: [],
    effect: null,
    payloadDigest: null,
    status: "open",
    snoozedUntil: null,
    resolvedBy: null,
    resolution: null,
    undo: null,
    createdAt: CREATED_AT,
    resolvedAt: null,
    ...overrides,
  };
}

function makeReport(overrides: Partial<WorkerResult> = {}): WorkerResult {
  return {
    id: "res_guide",
    revision: 2,
    spaceId: SPACE_ID,
    environmentId: ENV_ID,
    threadId: THREAD_ID,
    runId: "run_guide" as RunId,
    title: "Guide follow-ups",
    completedAt: CREATED_AT,
    handledAt: null,
    attempts: 0,
    summary: "",
    outcome: "blocked",
    truncated: false,
    checkIds: [],
    changes: [],
    verification: [],
    evidence: [],
    items: [
      {
        id: "preview",
        kind: "task",
        text: "Prepare public preview",
        canStop: true,
        disposition: {
          kind: "blocked",
          reference: "act_guide",
          reason: "Waiting on publication choice.",
          at: CREATED_AT,
        },
      },
      {
        id: "links",
        kind: "task",
        text: "Check internal links",
        canStop: true,
        disposition: {
          kind: "blocked",
          reference: "act_guide",
          reason: "Waiting on publication choice.",
          at: CREATED_AT,
        },
      },
    ],
    ...overrides,
  };
}

describe("ordinary review pending preview and saved receipt (#44)", () => {
  it("identifies ordinary coordinator reviews and written replies while excluding attached operations", () => {
    const open = makeReview();
    expect(isOrdinaryReviewDecision(open)).toBe(true);
    expect(isOrdinaryReviewDecision({ ...open, kind: "input" })).toBe(true);
    expect(isOrdinaryReviewDecision({ ...open, options: [] })).toBe(true);
    expect(isOrdinaryReviewDecision({ ...open, options: [], threadId: THREAD_ID })).toBe(false);

    const written = makeReview({
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: { note: "Keep the guide internal for Q1." },
    });
    expect(isOrdinaryReviewDecision(written)).toBe(true);
    expect(isOrdinaryReviewDecision({ ...written, resolution: { note: "   " } })).toBe(false);
    expect(isOrdinaryReviewDecision({ ...written, deliveryId: "del_1" })).toBe(false);
    expect(isOrdinaryReviewDecision({ ...written, resolvedBy: "echo" })).toBe(false);
    expect(isOrdinaryReviewDecision({ ...open, kind: "approval" })).toBe(false);
    expect(isOrdinaryReviewDecision({ ...open, kind: "failed", source: "engine" })).toBe(false);
    expect(isOrdinaryReviewDecision({ ...open, dedupeKey: "goal_proposal:g1" })).toBe(false);
    expect(
      isOrdinaryReviewDecision({
        ...open,
        proposal: { kind: "preference", text: "Prefer internal drafts" },
      }),
    ).toBe(false);
    expect(
      isOrdinaryReviewDecision({
        ...open,
        options: [
          {
            id: "launch",
            label: "Launch",
            effect: {
              kind: "launch_thread",
              environmentId: ENV_ID,
              projectId: "proj_1" as ProjectId,
              purpose: "work",
              prompt: "Run",
            },
          },
        ],
      }),
    ).toBe(false);
  });

  it("deduplicates repeated stop selections for the same item across stop, restart, and re-stop", () => {
    const restopped = makeReview({
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: {
        optionId: "internal",
        stopItems: [
          { resultId: "res_guide", revision: 1, itemIds: ["preview"] },
          { resultId: "res_guide", revision: 3, itemIds: ["preview", "links"] },
        ],
      },
    });
    expect(recordedStopRefs(restopped)).toEqual([
      { resultId: "res_guide", itemId: "preview" },
      { resultId: "res_guide", itemId: "links" },
    ]);
    expect(recordedStopCount(restopped)).toBe(2);
    expect(reportStopNotice(restopped)?.title).toBe("Decision saved · 2 items stopped");
  });

  it("updates the three-line pending preview live as follow-up checks change without inferring from wording", () => {
    const state = emptyEchoState();
    const open = makeReview({
      options: [{ id: "publish_all", label: "Publish immediately and stop all tasks" }],
    });
    const reports = decisionReports(state, open, [makeReport()]);
    const previewKey = reportItemKey(reports[0]!, reports[0]!.items[0]!);
    const linksKey = reportItemKey(reports[0]!, reports[0]!.items[1]!);

    const none = buildPendingDecisionPreview({
      optionLabel: "Publish immediately and stop all tasks",
      reports,
      checked: new Set(),
      action: open,
      loading: false,
      readFailed: false,
      outdated: false,
    });
    expect(none.decision).toBe("Publish immediately and stop all tasks");
    expect(none.work).toBe(
      "Queue this decision for the coordinator. No automated operation is attached.",
    );
    expect(none.followUps).toBe(
      "No follow-ups stopped. Leave “Prepare public preview” and “Check internal links” eligible.",
    );

    const one = buildPendingDecisionPreview({
      optionLabel: "Keep the guide internal",
      reports,
      checked: new Set([previewKey]),
      action: open,
      loading: false,
      readFailed: false,
      outdated: false,
    });
    expect(one.followUps).toBe(
      "If you confirm the stop, “Prepare public preview” cannot run until restarted. Leave “Check internal links” eligible.",
    );

    const both = buildPendingDecisionPreview({
      optionLabel: "Keep the guide internal",
      reports,
      checked: new Set([previewKey, linksKey]),
      action: open,
      loading: false,
      readFailed: false,
      outdated: false,
    });
    expect(both.followUps).toBe(
      "If you confirm the stop, “Prepare public preview” and “Check internal links” cannot run until restarted.",
    );

    const failed = buildPendingDecisionPreview({
      optionLabel: "Keep the guide internal",
      reports: [],
      checked: new Set(),
      action: open,
      loading: false,
      readFailed: true,
      outdated: false,
    });
    expect(failed.followUps).toContain("couldn't be verified");
    expect(failed.followUps).not.toContain("No linked follow-ups to stop");

    const outdated = buildPendingDecisionPreview({
      optionLabel: "Keep the guide internal",
      reports,
      checked: new Set(),
      action: open,
      loading: false,
      readFailed: false,
      outdated: true,
    });
    expect(outdated.followUps).toContain("Clear outdated checks");
  });

  it("identifies each source before splitting same-named follow-ups by the user's selection", () => {
    const action = makeReview();
    const item = makeReport().items[1]!;
    const amber = makeReport({ id: "res_amber", title: "Amber guide", items: [item] });
    const indigo = makeReport({ id: "res_indigo", title: "Indigo guide", items: [item] });
    const reports = decisionReports(emptyEchoState(), action, [amber, indigo]);
    const preview = (index: number) =>
      buildPendingDecisionPreview({
        optionLabel: "Keep the guide internal",
        action,
        reports,
        checked: new Set([reportItemKey(reports[index]!, item)]),
        loading: false,
        readFailed: false,
        outdated: false,
      }).followUps;
    expect(preview(0)).toBe(
      "If you confirm the stop, “Check internal links (Amber guide)” cannot run until restarted. Leave “Check internal links (Indigo guide)” eligible.",
    );
    expect(preview(1)).toBe(
      "If you confirm the stop, “Check internal links (Indigo guide)” cannot run until restarted. Leave “Check internal links (Amber guide)” eligible.",
    );
  });

  it("uses completion times and stable ordinals only for ambiguous reports and items", () => {
    const action = makeReview();
    const item = makeReport().items[1]!;
    const other = { ...item, id: "another", text: "Check  internal LINKS" };
    const first = makeReport({ id: "res_a", items: [item, other] });
    const second = makeReport({ id: "res_b", items: [item] });
    const third = makeReport({ id: "res_c", completedAt: RESTARTED_AT, items: [item] });
    const label = (reports: WorkerResult[]) =>
      labelDecisionReports(decisionReports(emptyEchoState(), action, reports));
    const [a, b, c] = label([first, second, third]);
    expect(a!.source).toBe(
      `Guide follow-ups · Report 1 · ${new Date(CREATED_AT).toLocaleString()}`,
    );
    expect(b!.source).toBe(
      `Guide follow-ups · Report 2 · ${new Date(CREATED_AT).toLocaleString()}`,
    );
    expect(c!.source).toBe(`Guide follow-ups · ${new Date(RESTARTED_AT).toLocaleString()}`);
    expect(a!.items[0]!.label).toBe(`Check internal links · Item 2 (${a!.source})`);
    expect(a!.items[1]!.label).toBe(`Check  internal LINKS · Item 1 (${a!.source})`);
    const [reloadedB, reloadedA] = label([
      { ...second, revision: 6 },
      { ...first, revision: 5, items: [other, item] },
    ]);
    expect(reloadedA!.items[1]!.label).toBe(a!.items[0]!.label);
    expect(reloadedB!.items[0]!.label).toBe(b!.items[0]!.label);
  });

  it("never substitutes report, run or thread IDs for missing source names", () => {
    const action = makeReview();
    const report = makeReport();
    for (const title of [report.id, report.runId, report.threadId, "Untitled thread", ""]) {
      const reports = decisionReports(emptyEchoState(), action, [{ ...report, title }]);
      expect(labelDecisionReports(reports)[0]!.source).toBe("Worker report");
    }
  });

  it("rejects a partial selection if a checked item loses eligibility at the same report revision", () => {
    const action = makeReview({
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: { optionId: "internal" },
    });
    const [report] = decisionReports(emptyEchoState(), action, [makeReport()]);
    const checked = new Set(report!.items.map((item) => reportItemKey(report!, item)));
    expect(selectedItems(action, [report!], checked)).toEqual([
      { resultId: "res_guide", revision: 2, itemIds: ["preview", "links"] },
    ]);
    const changed = {
      ...report!,
      items: report!.items.map((item) =>
        item.id === "links" ? { ...item, canStop: false } : item,
      ),
    };
    expect(selectedItems(action, [changed], checked)).toBeNull();
  });

  it("distinguishes written reply, answer-only, one stop, and several stops in Actions → By you", () => {
    const written = makeReview({
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: { note: "Keep the guide internal" },
    });
    const answerOnly = makeReview({
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: { optionId: "internal" },
    });
    const oneStop = makeReview({
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: {
        optionId: "internal",
        stopItems: [{ resultId: "res_guide", revision: 1, itemIds: ["preview"] }],
      },
    });
    const twoStops = makeReview({
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: {
        optionId: "internal",
        stopItems: [{ resultId: "res_guide", revision: 1, itemIds: ["preview", "links"] }],
      },
    });

    expect(reportDecisionListReceipt(written)).toBe("Written reply saved · No follow-ups stopped");
    expect(reportDecisionListReceipt(answerOnly)).toBe("Answer saved · No follow-ups stopped");
    expect(reportDecisionListReceipt(oneStop)).toBe("Answer saved · 1 stop recorded");
    expect(reportDecisionListReceipt(twoStops)).toBe("Answer saved · 2 stops recorded");
    expect(reportDecisionListReceipt(makeReview())).toBeNull();
    expect(reportStopNotice(written)?.title).toBe(reportDecisionListReceipt(written));
    expect(reportStopNotice(answerOnly)?.title).toBe(reportDecisionListReceipt(answerOnly));
    const removed = { ...twoStops, spaceId: null, options: [] };
    expect(
      buildSavedDecisionReceipt({ action: removed, reports: [], lookup: "not_needed" }),
    ).toMatchObject({
      summaryHeadline: "Answer saved · 2 stops recorded",
      unavailableStoppedCount: 2,
      lookupState: "ready",
      stoppedItems: [],
    });
    expect(
      reportDecisionListReceipt({
        ...written,
        resolution: { sideChatNote: "Expand the glossary." },
      }),
    ).toBe("Written reply saved · No follow-ups stopped");
  });

  it("builds distinct confirmed receipts for written reply, empty selection, one stop, and several stops", () => {
    const state = emptyEchoState();

    const written = makeReview({
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: { note: "Stop everything and publish it now" },
    });
    const writtenReceipt = buildSavedDecisionReceipt({
      action: written,
      reports: [],
      lookup: "not_needed",
    })!;
    expect(writtenReceipt.summaryHeadline).toBe("Written reply saved · No follow-ups stopped");
    expect(writtenReceipt.workStatus).toContain("Queued for the coordinator");
    expect(writtenReceipt.workStatus).toContain("not confirmed");
    expect(writtenReceipt.followUpsSummary).toContain("No follow-ups stopped by this answer.");
    expect(writtenReceipt.stoppedItems).toEqual([]);

    const answerOnly = makeReview({
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: { optionId: "internal" },
    });
    const eligibleReport = makeReport({
      items: [
        {
          id: "preview",
          kind: "task",
          text: "Prepare public preview",
          canStop: true,
          linkedToDecision: true,
        },
        {
          id: "links",
          kind: "task",
          text: "Check internal links",
          canStop: true,
          linkedToDecision: true,
        },
      ],
    });
    const answerOnlyReceipt = buildSavedDecisionReceipt({
      action: answerOnly,
      reports: decisionReports(state, answerOnly, [eligibleReport]),
      lookup: "ready",
    })!;
    expect(answerOnlyReceipt.summaryHeadline).toBe("Answer saved · No follow-ups stopped");
    expect(answerOnlyReceipt.followUpsSummary).toBe(
      "No follow-ups stopped by this answer. Reminders are still possible.",
    );
    expect(answerOnlyReceipt.stoppedItems).toEqual([]);
    const french = { ...answerOnly, resolution: { optionId: "internal", locale: "fr" as const } };
    expect(reportStopNotice(french, { answerOnly: true, reportVersion: "current" })).toMatchObject({
      title: "Réponse enregistrée · Aucun suivi arrêté",
      description: expect.stringContaining("Les rappels restent possibles."),
    });
    expect(
      buildSavedDecisionReceipt({
        action: french,
        reports: decisionReports(state, french, [eligibleReport]),
        lookup: "ready",
      }),
    ).toMatchObject({
      summaryHeadline: "Réponse enregistrée · Aucun suivi arrêté",
      followUpsSummary: "Aucun suivi arrêté par cette réponse. Les rappels restent possibles.",
      unstoppedLinkedItems: [{ status: "Toujours en attente" }, { status: "Toujours en attente" }],
    });
    expect(answerOnlyReceipt.unstoppedLinkedItems.map((i) => i.text)).toEqual([
      "Prepare public preview",
      "Check internal links",
    ]);

    const oneStop = makeReview({
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: {
        optionId: "internal",
        stopItems: [{ resultId: "res_guide", revision: 1, itemIds: ["preview"] }],
      },
    });
    const oneStoppedReport = makeReport({
      items: [
        {
          id: "preview",
          kind: "task",
          text: "Prepare public preview",
          canStop: false,
          disposition: {
            kind: "stopped",
            reference: oneStop.id,
            reason: "Stopped",
            at: RESOLVED_AT,
          },
          userDecisions: [
            {
              actionId: oneStop.id,
              optionId: "internal",
              label: "Keep the guide internal",
              operation: "stop",
              phase: "initial",
              at: RESOLVED_AT,
            },
          ],
        },
        {
          id: "links",
          kind: "task",
          text: "Check internal links",
          canStop: true,
          linkedToDecision: true,
        },
      ],
    });
    const oneReceipt = buildSavedDecisionReceipt({
      action: oneStop,
      reports: decisionReports(state, oneStop, [oneStoppedReport]),
      lookup: "ready",
    })!;
    expect(oneReceipt.summaryHeadline).toBe("Answer saved · 1 follow-up stopped");
    expect(oneReceipt.followUpsSummary).toBe("1 follow-up stopped with this answer.");
    expect(oneReceipt.stoppedItems).toMatchObject([
      {
        text: "Prepare public preview",
        initialStopLabel: "Stopped with this answer",
        laterChanges: [],
        currentStatus: null,
      },
    ]);
    expect(oneReceipt.unstoppedLinkedItems).toMatchObject([
      { text: "Check internal links", status: "Still eligible" },
    ]);

    const twoStops = makeReview({
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: {
        optionId: "internal",
        stopItems: [{ resultId: "res_guide", revision: 1, itemIds: ["preview", "links"] }],
      },
    });
    const twoStoppedReport = makeReport({
      items: [
        oneStoppedReport.items[0]!,
        {
          id: "links",
          kind: "task",
          text: "Check internal links",
          canStop: false,
          disposition: {
            kind: "stopped",
            reference: twoStops.id,
            reason: "Stopped",
            at: RESOLVED_AT,
          },
          userDecisions: [
            {
              actionId: twoStops.id,
              optionId: "internal",
              label: "Keep the guide internal",
              operation: "stop",
              phase: "initial",
              at: RESOLVED_AT,
            },
          ],
        },
      ],
    });
    const twoReceipt = buildSavedDecisionReceipt({
      action: twoStops,
      reports: decisionReports(state, twoStops, [twoStoppedReport]),
      lookup: "ready",
    })!;
    expect(twoReceipt.summaryHeadline).toBe("Answer saved · 2 follow-ups stopped");
    expect(twoReceipt.stoppedItems.map((i) => i.text)).toEqual([
      "Prepare public preview",
      "Check internal links",
    ]);
  });

  it("retains Stopped with this answer and shows Restarted later and subsequent changes separately", () => {
    const state = emptyEchoState();
    const action = makeReview({
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: {
        optionId: "internal",
        stopItems: [{ resultId: "res_guide", revision: 1, itemIds: ["preview"] }],
      },
    });
    const restartedReport = makeReport({
      revision: 3,
      items: [
        {
          id: "preview",
          kind: "task",
          text: "Prepare public preview",
          canStop: true,
          userDecisions: [
            {
              actionId: "other_action" as ActionId,
              optionId: "other",
              label: "Earlier unrelated decision",
              operation: "stop",
              at: CREATED_AT,
            },
            {
              actionId: action.id,
              optionId: "internal",
              label: "Keep the guide internal",
              operation: "stop",
              phase: "initial",
              at: RESOLVED_AT,
            },
            {
              actionId: action.id,
              optionId: "internal",
              label: "Keep the guide internal",
              operation: "restart",
              phase: "later",
              at: RESTARTED_AT,
            },
          ],
        },
      ],
    });

    const receipt = buildSavedDecisionReceipt({
      action,
      reports: decisionReports(state, action, [restartedReport]),
      lookup: "ready",
    })!;
    expect(receipt.summaryHeadline).toBe("Answer saved · 1 stop recorded");
    expect(receipt.followUpsSummary).toBe(
      "1 follow-up stopped with this answer (1 restarted later).",
    );
    expect(receipt.stoppedItems).toMatchObject([
      {
        text: "Prepare public preview",
        initialStopLabel: "Stopped with this answer",
        laterChanges: [{ label: "Restarted later", at: RESTARTED_AT }],
        currentStatus: null,
      },
    ]);

    // If the restarted item was later delegated to a worker, keep original stop + restart + current status.
    const delegatedAfterRestart = makeReport({
      revision: 4,
      items: [
        {
          ...restartedReport.items[0]!,
          canStop: false,
          disposition: {
            kind: "delegated",
            reference: "eff_1",
            reason: "Assigned",
            at: RESTOPPED_AT,
          },
        },
      ],
    });
    const delegatedReceipt = buildSavedDecisionReceipt({
      action,
      reports: decisionReports(state, action, [delegatedAfterRestart]),
      lookup: "ready",
    })!;
    expect(delegatedReceipt.stoppedItems[0]).toMatchObject({
      initialStopLabel: "Stopped with this answer",
      laterChanges: [{ label: "Restarted later", at: RESTARTED_AT }],
      currentStatus: "Assigned to worker",
    });

    // Later stop after answer-only save is labeled distinctly from "Stopped with this answer".
    const laterStopDecision = {
      actionId: action.id,
      optionId: "internal",
      label: "Keep the guide internal",
      operation: "stop" as const,
      phase: "later" as const,
      at: RESTARTED_AT,
    };
    expect(formatReportItemDecisionLabel(action, laterStopDecision, false)).toBe(
      "Stopped later under this answer",
    );
    expect(formatReportItemDecisionLabel(action, laterStopDecision, true)).toBe(
      "Stopped again later",
    );
  });

  it("distinguishes read failure and loading from verified zero stops while keeping recorded counts", () => {
    const answerOnly = makeReview({
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: { optionId: "internal" },
    });
    const errorZero = buildSavedDecisionReceipt({
      action: answerOnly,
      reports: [],
      lookup: "error",
    })!;
    expect(errorZero.summaryHeadline).toBe("Answer saved · Follow-up status unavailable");
    expect(errorZero.followUpsSummary).not.toBe("No follow-ups stopped by this answer.");
    expect(errorZero.statusNotice).toContain("Couldn't load");

    const loadingZero = buildSavedDecisionReceipt({
      action: answerOnly,
      reports: [],
      lookup: "loading",
    })!;
    expect(loadingZero.summaryHeadline).toBe("Answer saved · Checking follow-up status…");

    const oneStop = makeReview({
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: {
        optionId: "internal",
        stopItems: [{ resultId: "res_guide", revision: 1, itemIds: ["preview"] }],
      },
    });
    const errorOne = buildSavedDecisionReceipt({
      action: oneStop,
      reports: [],
      lookup: "error",
    })!;
    expect(errorOne.summaryHeadline).toBe("Answer saved · 1 stop recorded");
    expect(errorOne.followUpsSummary).toContain("recorded as stopped");
    expect(errorOne.statusNotice).toContain("Couldn't load");
  });

  it("respects access changes when a stopped thread moves spaces and handles older records", () => {
    const oneStop = makeReview({
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: {
        optionId: "internal",
        stopItems: [{ resultId: "res_guide", revision: 1, itemIds: ["preview"] }],
      },
    });
    // Thread moved to another Space, so currentOwner rejects the report.
    const movedState = {
      ...emptyEchoState(),
      threadAssignments: new Map([
        [
          scopedThreadIdentityKey(ENV_ID, THREAD_ID),
          {
            environmentId: ENV_ID,
            threadId: THREAD_ID,
            spaceId: OTHER_SPACE_ID,
            revision: 9,
            source: "move" as const,
          },
        ],
      ]),
    };
    const movedReport = makeReport({
      title: "Confidential source",
      assignmentRevision: 1,
      items: [
        {
          id: "preview",
          kind: "task",
          text: "Confidential moved task",
          canStop: false,
          disposition: {
            kind: "stopped",
            reference: oneStop.id,
            reason: "Stopped",
            at: RESOLVED_AT,
          },
          userDecisions: [
            {
              actionId: oneStop.id,
              optionId: "internal",
              label: "Keep the guide internal",
              operation: "stop",
              phase: "initial",
              at: RESOLVED_AT,
            },
          ],
        },
      ],
    });
    const visible = decisionReports(movedState, oneStop, [movedReport]);
    expect(visible).toEqual([]);
    const movedReceipt = buildSavedDecisionReceipt({
      action: oneStop,
      reports: visible,
      lookup: "ready",
    })!;
    expect(movedReceipt.summaryHeadline).toBe("Answer saved · 1 stop recorded");
    expect(movedReceipt.stoppedItems).toEqual([]);
    expect(movedReceipt.unavailableStoppedCount).toBe(1);
    expect(movedReceipt.statusNotice).toContain("no longer accessible");
    expect(JSON.stringify(movedReceipt)).not.toContain("Confidential moved task");
    expect(JSON.stringify(movedReceipt)).not.toContain("Confidential source");

    // Older saved option decision with no stopItems and no history records.
    const older = makeReview({
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: { optionId: "internal" },
    });
    const olderReceipt = buildSavedDecisionReceipt({
      action: older,
      reports: [],
      lookup: "ready",
    })!;
    expect(olderReceipt.summaryHeadline).toBe("Answer saved · No follow-ups stopped");
    expect(olderReceipt.followUpsSummary).toBe(
      "No follow-ups stopped by this answer. Reminders are still possible.",
    );
    expect(olderReceipt.statusNotice).toBeNull();
  });

  it("attributes initial, later, and older unknown stops from persisted phase without timing heuristics", () => {
    const state = emptyEchoState();
    const action = makeReview({
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: {
        optionId: "internal",
        stopItems: [{ resultId: "res_guide", revision: 1, itemIds: ["preview"] }],
      },
    });
    const oneSecondLater = "2026-12-16T10:05:01.000Z" as IsoDateTime;
    const oneMinuteLater = "2026-12-16T10:06:00.000Z" as IsoDateTime;

    // Later stop within 1s of resolvedAt still reports "Stopped later under this answer".
    const immediateLaterDecision = {
      actionId: action.id,
      optionId: "internal",
      label: "Keep the guide internal",
      operation: "stop" as const,
      phase: "later" as const,
      at: oneSecondLater,
    };
    expect(formatReportItemDecisionLabel(action, immediateLaterDecision, false)).toBe(
      "Stopped later under this answer",
    );
    const laterOnlyReceipt = buildSavedDecisionReceipt({
      action,
      reports: decisionReports(state, action, [
        makeReport({
          items: [
            {
              id: "preview",
              kind: "task",
              text: "Prepare public preview",
              canStop: false,
              disposition: {
                kind: "stopped",
                reference: action.id,
                reason: "Stopped",
                at: oneSecondLater,
              },
              userDecisions: [immediateLaterDecision],
            },
          ],
        }),
      ]),
      lookup: "ready",
    })!;
    expect(laterOnlyReceipt.summaryHeadline).toBe("Answer saved · 1 follow-up stopped later");
    expect(laterOnlyReceipt.followUpsSummary).toBe("1 follow-up stopped later under this answer.");
    expect(laterOnlyReceipt.stoppedItems[0]?.initialStopLabel).toBe(
      "Stopped later under this answer",
    );

    // Initial stop persisted with a delayed timestamp still reports "Stopped with this answer".
    const slowCommitInitialDecision = {
      actionId: action.id,
      optionId: "internal",
      label: "Keep the guide internal",
      operation: "stop" as const,
      phase: "initial" as const,
      at: oneMinuteLater,
    };
    expect(formatReportItemDecisionLabel(action, slowCommitInitialDecision, false)).toBe(
      "Stopped with this answer",
    );
    const initialReceipt = buildSavedDecisionReceipt({
      action,
      reports: decisionReports(state, action, [
        makeReport({
          items: [
            {
              id: "preview",
              kind: "task",
              text: "Prepare public preview",
              canStop: false,
              disposition: {
                kind: "stopped",
                reference: action.id,
                reason: "Stopped",
                at: oneMinuteLater,
              },
              userDecisions: [slowCommitInitialDecision],
            },
          ],
        }),
      ]),
      lookup: "ready",
    })!;
    expect(initialReceipt.summaryHeadline).toBe("Answer saved · 1 follow-up stopped");
    expect(initialReceipt.followUpsSummary).toBe("1 follow-up stopped with this answer.");
    expect(initialReceipt.stoppedItems[0]?.initialStopLabel).toBe("Stopped with this answer");

    // Older records without persisted phase stay honest unknown regardless of timestamp delta.
    const legacySameTime = {
      actionId: action.id,
      optionId: "internal",
      label: "Keep the guide internal",
      operation: "stop" as const,
      at: RESOLVED_AT,
    };
    const legacyMuchLater = { ...legacySameTime, at: RESTARTED_AT };
    expect(formatReportItemDecisionLabel(action, legacySameTime, false)).toBe(
      "Stopped under this answer",
    );
    expect(formatReportItemDecisionLabel(action, legacyMuchLater, false)).toBe(
      "Stopped under this answer",
    );
    expect(formatReportItemDecisionLabel(action, legacyMuchLater, true)).toBe(
      "Stopped again later",
    );
    expect(
      formatReportItemDecisionLabel(
        action,
        { ...legacyMuchLater, operation: "restart" as const },
        true,
      ),
    ).toBe("Restarted later");

    const legacyReceipt = buildSavedDecisionReceipt({
      action,
      reports: decisionReports(state, action, [
        makeReport({
          items: [
            {
              id: "preview",
              kind: "task",
              text: "Prepare public preview",
              canStop: false,
              disposition: {
                kind: "stopped",
                reference: action.id,
                reason: "Stopped",
                at: RESOLVED_AT,
              },
              userDecisions: [legacySameTime],
            },
          ],
        }),
      ]),
      lookup: "ready",
    })!;
    expect(legacyReceipt.summaryHeadline).toBe("Answer saved · 1 follow-up stopped");
    expect(legacyReceipt.followUpsSummary).toBe("1 follow-up stopped under this answer.");
    expect(legacyReceipt.stoppedItems[0]?.initialStopLabel).toBe("Stopped under this answer");

    // Older stop combined with a post-upgrade later stop keeps each item's attribution accurate.
    const mixedAction = makeReview({
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: {
        optionId: "internal",
        stopItems: [{ resultId: "res_guide", revision: 1, itemIds: ["preview", "links"] }],
      },
    });
    const mixedReceipt = buildSavedDecisionReceipt({
      action: mixedAction,
      reports: decisionReports(state, mixedAction, [
        makeReport({
          items: [
            {
              id: "preview",
              kind: "task",
              text: "Prepare public preview",
              canStop: false,
              disposition: {
                kind: "stopped",
                reference: mixedAction.id,
                reason: "Stopped",
                at: RESOLVED_AT,
              },
              userDecisions: [legacySameTime],
            },
            {
              id: "links",
              kind: "task",
              text: "Check internal links",
              canStop: false,
              disposition: {
                kind: "stopped",
                reference: mixedAction.id,
                reason: "Stopped",
                at: oneSecondLater,
              },
              userDecisions: [immediateLaterDecision],
            },
          ],
        }),
      ]),
      lookup: "ready",
    })!;
    expect(mixedReceipt.summaryHeadline).toBe("Answer saved · 2 follow-ups stopped");
    expect(mixedReceipt.followUpsSummary).toBe(
      "1 follow-up stopped under this answer; 1 stopped later.",
    );
  });

  it("distinguishes currently restarted items from restarted-and-stopped-again items and keeps progressed unstopped links", () => {
    const state = emptyEchoState();
    const action = makeReview({
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: {
        optionId: "internal",
        stopItems: [{ resultId: "res_guide", revision: 1, itemIds: ["preview"] }],
      },
    });

    // Stopped -> restarted -> stopped again: should NOT report "(1 restarted later)".
    const restoppedReport = makeReport({
      revision: 4,
      items: [
        {
          id: "preview",
          kind: "task",
          text: "Prepare public preview",
          canStop: false,
          disposition: {
            kind: "stopped",
            reference: action.id,
            reason: "The user stopped this item.",
            at: RESTOPPED_AT,
          },
          userDecisions: [
            {
              actionId: action.id,
              optionId: "internal",
              label: "Keep the guide internal",
              operation: "stop",
              phase: "initial",
              at: RESOLVED_AT,
            },
            {
              actionId: action.id,
              optionId: "internal",
              label: "Keep the guide internal",
              operation: "restart",
              phase: "later",
              at: RESTARTED_AT,
            },
            {
              actionId: action.id,
              optionId: "internal",
              label: "Keep the guide internal",
              operation: "stop",
              phase: "later",
              at: RESTOPPED_AT,
            },
          ],
        },
      ],
    });
    const restoppedReceipt = buildSavedDecisionReceipt({
      action,
      reports: decisionReports(state, action, [restoppedReport]),
      lookup: "ready",
    })!;
    expect(restoppedReceipt.followUpsSummary).toBe(
      "1 follow-up stopped with this answer (1 restarted and stopped again).",
    );
    expect(restoppedReceipt.followUpsSummary).not.toContain("1 restarted later");
    expect(restoppedReceipt.stoppedItems[0]).toMatchObject({
      initialStopLabel: "Stopped with this answer",
      laterChanges: [
        { label: "Restarted later", at: RESTARTED_AT },
        { label: "Stopped again later", at: RESTOPPED_AT },
      ],
      currentStatus: null,
    });

    // One currently restarted + one restarted-and-stopped-again reports both counts cleanly.
    const twoAction = makeReview({
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: {
        optionId: "internal",
        stopItems: [{ resultId: "res_guide", revision: 1, itemIds: ["preview", "links"] }],
      },
    });
    const combinedReceipt = buildSavedDecisionReceipt({
      action: twoAction,
      reports: decisionReports(state, twoAction, [
        makeReport({
          revision: 5,
          items: [
            restoppedReport.items[0]!,
            {
              id: "links",
              kind: "task",
              text: "Check internal links",
              canStop: true,
              userDecisions: [
                {
                  actionId: twoAction.id,
                  optionId: "internal",
                  label: "Keep the guide internal",
                  operation: "stop",
                  phase: "initial",
                  at: RESOLVED_AT,
                },
                {
                  actionId: twoAction.id,
                  optionId: "internal",
                  label: "Keep the guide internal",
                  operation: "restart",
                  phase: "later",
                  at: RESTARTED_AT,
                },
              ],
            },
          ],
        }),
      ]),
      lookup: "ready",
    })!;
    expect(combinedReceipt.followUpsSummary).toBe(
      "2 follow-ups stopped with this answer (1 restarted later, 1 restarted and stopped again).",
    );

    // Unstopped linked items that progressed after answer-only save keep their current status.
    const answerOnly = makeReview({
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: { optionId: "internal" },
    });
    const progressedReceipt = buildSavedDecisionReceipt({
      action: answerOnly,
      reports: decisionReports(state, answerOnly, [
        makeReport({
          items: [
            {
              id: "preview",
              kind: "task",
              text: "Prepare public preview",
              canStop: false,
              linkedToDecision: true,
              disposition: {
                kind: "delegated",
                reference: "eff_1",
                reason: "Assigned to worker.",
                at: RESTARTED_AT,
              },
            },
            {
              id: "links",
              kind: "task",
              text: "Check internal links",
              canStop: false,
              linkedToDecision: true,
              disposition: {
                kind: "blocked",
                reference: "act_other",
                reason: "Blocked on another decision.",
                at: RESTARTED_AT,
              },
            },
            {
              id: "audit",
              kind: "blocker",
              text: "Confirm legal copy",
              canStop: false,
              linkedToDecision: true,
              disposition: {
                kind: "stopped",
                reference: "act_other",
                reason: "Stopped elsewhere.",
                at: RESTARTED_AT,
              },
            },
          ],
        }),
      ]),
      lookup: "ready",
    })!;
    expect(progressedReceipt.unstoppedLinkedItems).toMatchObject([
      { text: "Prepare public preview", status: "Assigned to worker" },
      { text: "Check internal links", status: "Waiting on another Action" },
      { text: "Confirm legal copy", status: "Stopped by another decision" },
    ]);
  });

  it("surfaces stopped and open prerequisites separately after partial restart, single stop, and split decisions (#70)", () => {
    const state = emptyEchoState();
    const first = makeReview({
      id: "act_first" as ActionId,
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: {
        optionId: "internal",
        stopItems: [{ resultId: "res_guide", revision: 1, itemIds: ["a", "b"] }],
      },
    });
    const second = makeReview({
      id: "act_second" as ActionId,
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: {
        optionId: "internal",
        stopItems: [{ resultId: "res_guide", revision: 2, itemIds: ["b"] }],
      },
    });

    const stopDecision = (actionId: ActionId) => ({
      actionId,
      optionId: "internal",
      label: "Keep the guide internal",
      operation: "stop" as const,
      phase: "initial" as const,
      at: RESOLVED_AT,
    });
    const restartDecision = (actionId: ActionId) => ({
      actionId,
      optionId: "internal",
      label: "Keep the guide internal",
      operation: "restart" as const,
      phase: "later" as const,
      at: RESTARTED_AT,
    });

    // 1. Same decision stopped A and B; user restarted ONLY B while A stays stopped.
    const partialRestartReport = makeReport({
      revision: 3,
      items: [
        {
          id: "a",
          kind: "task",
          text: "Prepare an export",
          canStop: false,
          disposition: { kind: "stopped", reference: first.id, reason: "Stopped", at: RESOLVED_AT },
          userDecisions: [stopDecision(first.id)],
        },
        {
          id: "b",
          kind: "task",
          text: "Check the export",
          dependsOn: ["a"],
          canStop: true,
          userDecisions: [stopDecision(first.id), restartDecision(first.id)],
        },
      ],
    });
    const partialReceipt = buildSavedDecisionReceipt({
      action: first,
      reports: decisionReports(state, first, [partialRestartReport]),
      lookup: "ready",
    })!;
    expect(partialReceipt.stoppedItems).toMatchObject([
      {
        itemId: "a",
        initialStopLabel: "Stopped with this answer",
        laterChanges: [],
        currentStatus: null,
      },
      {
        itemId: "b",
        initialStopLabel: "Stopped with this answer",
        laterChanges: [{ label: "Restarted later", at: RESTARTED_AT }],
        currentStatus: "Blocked by a stopped prerequisite",
      },
    ]);

    expect(partialReceipt.stoppedItems[1]?.prerequisites).toEqual([
      { actionId: first.id, itemId: "a", text: "Prepare an export" },
    ]);
    const frenchReceipt = buildSavedDecisionReceipt({
      action: first,
      reports: decisionReports(state, first, [partialRestartReport]),
      lookup: "ready",
      locale: "fr",
    });
    expect(frenchReceipt?.stoppedItems[1]).toMatchObject({
      blocked: true,
      currentStatus: "Exécution bloquée par un prérequis à l’arrêt",
      laterChanges: [{ label: "Reprise confirmée plus tard" }],
    });
    expect(frenchReceipt?.followUpsSummary).toContain("Reprises confirmées depuis · 1");

    // After A is also restarted, A is pending so B transitions to waiting on an open prerequisite.
    const bothRestartedReport = makeReport({
      revision: 4,
      items: [
        {
          id: "a",
          kind: "task",
          text: "Prepare an export",
          canStop: true,
          userDecisions: [stopDecision(first.id), restartDecision(first.id)],
        },
        partialRestartReport.items[1]!,
      ],
    });
    const afterARestart = buildSavedDecisionReceipt({
      action: first,
      reports: decisionReports(state, first, [bothRestartedReport]),
      lookup: "ready",
    })!;
    expect(afterARestart.stoppedItems).toMatchObject([
      { itemId: "a", currentStatus: null },
      {
        itemId: "b",
        laterChanges: [{ label: "Restarted later", at: RESTARTED_AT }],
        currentStatus: "Waiting on an open prerequisite",
      },
    ]);

    // 2. Only A stopped; linked B left unstopped with canStop=true distinguishes eligibility from readiness.
    const singleStopAction = makeReview({
      id: "act_single" as ActionId,
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: {
        optionId: "internal",
        stopItems: [{ resultId: "res_guide", revision: 1, itemIds: ["a"] }],
      },
    });
    const singleStopReport = makeReport({
      revision: 2,
      items: [
        {
          id: "a",
          kind: "task",
          text: "Prepare an export",
          canStop: false,
          disposition: {
            kind: "stopped",
            reference: singleStopAction.id,
            reason: "Stopped",
            at: RESOLVED_AT,
          },
          userDecisions: [stopDecision(singleStopAction.id)],
        },
        {
          id: "b",
          kind: "task",
          text: "Check the export",
          dependsOn: ["a"],
          canStop: true,
          linkedToDecision: true,
        },
      ],
    });
    const singleStopReceipt = buildSavedDecisionReceipt({
      action: singleStopAction,
      reports: decisionReports(state, singleStopAction, [singleStopReport]),
      lookup: "ready",
    })!;
    expect(singleStopReceipt.unstoppedLinkedItems).toMatchObject([
      { itemId: "b", status: "Eligible to stop · Blocked by a stopped prerequisite" },
    ]);

    // 3. Split decisions: decision 1 stopped A, decision 2 stopped B.
    // Filtering for decision 2 hides A from decision 2's list while preserving the stop warning and receipt state.
    const splitBeforeRestart = makeReport({
      revision: 3,
      items: [
        {
          id: "a",
          kind: "task",
          text: "Confidential prereq A",
          canStop: false,
          disposition: { kind: "stopped", reference: first.id, reason: "Stopped", at: RESOLVED_AT },
          userDecisions: [stopDecision(first.id)],
        },
        {
          id: "b",
          kind: "task",
          text: "Check the export",
          dependsOn: ["a"],
          canStop: false,
          disposition: {
            kind: "stopped",
            reference: second.id,
            reason: "Stopped",
            at: RESOLVED_AT,
          },
          userDecisions: [stopDecision(second.id)],
        },
      ],
    });
    const secondReports = decisionReports(state, second, [splitBeforeRestart]);
    expect(secondReports).toHaveLength(1);
    expect(secondReports[0]!.items.map((item) => item.id)).toEqual(["b"]);
    const bKey = reportItemKey(secondReports[0]!, secondReports[0]!.items[0]!);
    expect(
      hasUncheckedStoppedPrerequisite(
        secondReports[0]!,
        secondReports[0]!.items[0]!,
        new Set([bKey]),
      ),
    ).toBe(true);

    // Same-decision restart selecting BOTH A and B clears the unchecked-stop warning.
    const bothStoppedSame = makeReport({
      revision: 3,
      items: [
        splitBeforeRestart.items[0]!,
        {
          ...splitBeforeRestart.items[1]!,
          disposition: { kind: "stopped", reference: first.id, reason: "Stopped", at: RESOLVED_AT },
          userDecisions: [stopDecision(first.id)],
        },
      ],
    });
    const sameReports = decisionReports(state, first, [bothStoppedSame]);
    const sameAKey = reportItemKey(sameReports[0]!, sameReports[0]!.items[0]!);
    const sameBKey = reportItemKey(sameReports[0]!, sameReports[0]!.items[1]!);
    expect(
      hasUncheckedStoppedPrerequisite(
        sameReports[0]!,
        sameReports[0]!.items[1]!,
        new Set([sameBKey]),
      ),
    ).toBe(true);
    expect(
      hasUncheckedStoppedPrerequisite(
        sameReports[0]!,
        sameReports[0]!.items[1]!,
        new Set([sameAKey, sameBKey]),
      ),
    ).toBe(false);

    // After restarting B under decision 2 (A still stopped under decision 1), receipt shows blocked prerequisite without leaking A.
    const splitAfterRestartB = makeReport({
      revision: 4,
      items: [
        splitBeforeRestart.items[0]!,
        {
          id: "b",
          kind: "task",
          text: "Check the export",
          dependsOn: ["a"],
          canStop: true,
          userDecisions: [stopDecision(second.id), restartDecision(second.id)],
        },
      ],
    });
    const splitReceipt = buildSavedDecisionReceipt({
      action: second,
      reports: decisionReports(state, second, [splitAfterRestartB]),
      lookup: "ready",
    })!;
    expect(splitReceipt.stoppedItems).toMatchObject([
      {
        itemId: "b",
        laterChanges: [{ label: "Restarted later", at: RESTARTED_AT }],
        currentStatus: "Blocked by a stopped prerequisite",
      },
    ]);
    expect(JSON.stringify(splitReceipt)).not.toContain("Confidential prereq A");
  });

  it("evaluates genuine prerequisite semantics across decisions, checks, delegations, extraction dismissals, and chains (#70)", () => {
    const decisionAction = makeReview({
      id: "act_q" as ActionId,
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: { optionId: "internal" },
    });
    const openQuestion = makeReview({ id: "act_open_q" as ActionId, status: "open" });
    const checkId = "chk_1" as GoalCheckId;
    const goalId = "goal_1" as GoalId;
    const state = {
      ...emptyEchoState(),
      actions: new Map([
        [decisionAction.id, decisionAction],
        [openQuestion.id, openQuestion],
      ]),
      checks: new Map([
        [
          checkId,
          {
            id: checkId,
            goalId,
            text: "Tests pass",
            position: 0,
            status: "active" as const,
            decider: "human" as const,
            verifierKind: "none" as const,
            verifierConfig: { kind: "none" as const },
            verifierApprovalDigest: null,
            expectedProof: null,
            met: true,
            heldOpen: false,
            proofKind: "attestation" as const,
            proofText: "Verified",
            proofBy: "user",
            proofAt: RESOLVED_AT,
            lastVerifiedAt: RESOLVED_AT,
            lastCommandResult: null,
          },
        ],
      ]),
    };
    const owner = makeReview({
      id: "act_owner" as ActionId,
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: { optionId: "internal" },
    });
    const report = makeReport({
      items: [
        {
          id: "q_ready",
          kind: "decision",
          text: "Resolved choice",
          disposition: {
            kind: "action",
            reference: decisionAction.id,
            reason: "Answered",
            at: RESOLVED_AT,
          },
        },
        {
          id: "q_open",
          kind: "decision",
          text: "Open choice",
          disposition: {
            kind: "action",
            reference: openQuestion.id,
            reason: "Open",
            at: CREATED_AT,
          },
        },
        {
          id: "chk_ok",
          kind: "task",
          text: "Verify build",
          disposition: {
            kind: "verification",
            reference: checkId,
            reason: "Passed",
            at: RESOLVED_AT,
          },
        },
        {
          id: "ext_err",
          kind: "blocker",
          text: "False extraction",
          disposition: { kind: "extraction_error", reason: "Example only", at: RESOLVED_AT },
        },
        {
          id: "deleg",
          kind: "task",
          text: "Run export worker",
          disposition: {
            kind: "delegated",
            reference: "eff_1",
            reason: "Dispatched",
            at: RESOLVED_AT,
          },
        },
        {
          id: "root_stop",
          kind: "task",
          text: "Root stopped",
          disposition: {
            kind: "stopped",
            reference: "act_other",
            reason: "Stopped",
            at: RESOLVED_AT,
          },
        },
        { id: "mid_pending", kind: "task", text: "Middle pending", dependsOn: ["root_stop"] },
        {
          id: "t_ready",
          kind: "task",
          text: "Ready task",
          dependsOn: ["q_ready", "chk_ok"],
          canStop: true,
          linkedToDecision: true,
        },
        {
          id: "t_open",
          kind: "task",
          text: "Behind open q",
          dependsOn: ["q_open"],
          canStop: true,
          linkedToDecision: true,
        },
        {
          id: "t_deleg",
          kind: "task",
          text: "Behind delegated",
          dependsOn: ["deleg"],
          canStop: true,
          linkedToDecision: true,
        },
        {
          id: "t_ext",
          kind: "task",
          text: "Behind extraction err",
          dependsOn: ["ext_err"],
          canStop: true,
          linkedToDecision: true,
        },
        {
          id: "t_chain",
          kind: "task",
          text: "Transitive stopped",
          dependsOn: ["mid_pending"],
          canStop: true,
          linkedToDecision: true,
        },
        {
          id: "t_missing",
          kind: "task",
          text: "Missing dep",
          dependsOn: ["nope"],
          canStop: true,
          linkedToDecision: true,
        },
        {
          id: "cyc_a",
          kind: "task",
          text: "Cycle A",
          dependsOn: ["cyc_b"],
          canStop: true,
          linkedToDecision: true,
        },
        {
          id: "cyc_b",
          kind: "task",
          text: "Cycle B",
          dependsOn: ["cyc_a"],
          canStop: true,
          linkedToDecision: true,
        },
      ],
    });
    const [filtered] = decisionReports(state, owner, [report]);
    const stateOf = (id: string) =>
      itemPrerequisiteState(
        filtered!,
        filtered!.items.find((item) => item.id === id)!,
      );

    expect(stateOf("t_ready").status).toBe("ready");
    expect(stateOf("t_open").status).toBe("waiting");
    expect(stateOf("t_deleg").status).toBe("waiting");
    expect(stateOf("t_ext").status).toBe("review");
    expect(stateOf("t_chain")).toEqual({
      status: "stopped",
      stoppedIds: ["root_stop"],
      hasWaiting: true,
      hasReview: false,
    });
    expect(stateOf("t_missing").status).toBe("review");
    expect(stateOf("cyc_a").status).toBe("waiting");
  });

  it("hides decision reports and skips receipt lookup when the decision thread moved, predates a move-back, or its environment was removed", () => {
    const decisionThread = "thread_decision" as ThreadId;
    const resolvedDecision = makeReview({
      environmentId: ENV_ID,
      threadId: decisionThread,
      createdRevision: 2,
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: { optionId: "internal" },
    });
    const report = makeReport({
      assignmentRevision: 1,
      items: [
        {
          id: "preview",
          kind: "task",
          text: "Prepare public preview",
          canStop: true,
          linkedToDecision: true,
        },
      ],
    });
    const activeSpace = {
      id: SPACE_ID,
      name: "Guide",
      color: "#3b82f6",
      description: "",
      pinned: false,
      position: 0,
      icon: null,
      status: "active" as const,
      orchestratorThreadId: null,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    };
    const baseState = {
      ...emptyEchoState(),
      hydrated: true,
      spaces: new Map([[SPACE_ID, activeSpace]]),
      threadAssignments: new Map<string, ThreadAssignment>([
        [
          scopedThreadIdentityKey(ENV_ID, THREAD_ID),
          {
            environmentId: ENV_ID,
            threadId: THREAD_ID,
            spaceId: SPACE_ID,
            revision: 1,
            source: "bind",
          },
        ],
        [
          scopedThreadIdentityKey(ENV_ID, decisionThread),
          {
            environmentId: ENV_ID,
            threadId: decisionThread,
            spaceId: SPACE_ID,
            revision: 1,
            source: "bind",
          },
        ],
      ]),
    };

    expect(canLookupReportDecision(baseState, resolvedDecision)).toBe(true);
    expect(decisionReports(baseState, resolvedDecision, [report])).toHaveLength(1);

    // Move ONLY the decision thread to another Space while the report thread stays.
    const movedAwayState = {
      ...baseState,
      threadAssignments: new Map<string, ThreadAssignment>([
        ...baseState.threadAssignments,
        [
          scopedThreadIdentityKey(ENV_ID, decisionThread),
          {
            environmentId: ENV_ID,
            threadId: decisionThread,
            spaceId: OTHER_SPACE_ID,
            revision: 4,
            source: "move",
          },
        ],
      ]),
    };
    expect(canLookupReportDecision(movedAwayState, resolvedDecision)).toBe(false);
    expect(decisionReports(movedAwayState, resolvedDecision, [report])).toEqual([]);

    // Move the decision thread back; pre-move createdRevision < owner.revision stays hidden.
    const movedBackState = {
      ...baseState,
      threadAssignments: new Map<string, ThreadAssignment>([
        ...baseState.threadAssignments,
        [
          scopedThreadIdentityKey(ENV_ID, decisionThread),
          {
            environmentId: ENV_ID,
            threadId: decisionThread,
            spaceId: SPACE_ID,
            revision: 5,
            source: "move",
          },
        ],
      ]),
    };
    expect(canLookupReportDecision(movedBackState, resolvedDecision)).toBe(false);
    expect(decisionReports(movedBackState, resolvedDecision, [report])).toEqual([]);

    // Post-move decision on the returned thread IS allowed.
    const postMoveDecision = { ...resolvedDecision, createdRevision: 5 };
    expect(canLookupReportDecision(movedBackState, postMoveDecision)).toBe(true);
    expect(decisionReports(movedBackState, postMoveDecision, [report])).toHaveLength(1);

    // Removed environment hides decision reports and skips lookup.
    const removedEnvState = {
      ...baseState,
      environments: new Map([
        [
          ENV_ID,
          {
            environmentId: ENV_ID,
            name: "Removed",
            role: "worker" as const,
            endpointUrl: "http://127.0.0.1:3773",
            sessionSecretRef: "sec_removed",
            status: "removed" as const,
            scopes: [],
            t3Version: null,
            capabilities: [],
            versionWarning: null,
            lastSeenAt: null,
          },
        ],
      ]),
    };
    expect(canLookupReportDecision(removedEnvState, resolvedDecision)).toBe(false);
    expect(decisionReports(removedEnvState, resolvedDecision, [report])).toEqual([]);
  });

  it("maps server-derived prerequisiteState for stripped includePending prerequisites and retains independent hasWaiting/hasReview flags alongside stoppedIds", () => {
    const owner = makeReview({
      id: "act_owner" as ActionId,
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: { optionId: "internal" },
    });
    // Simulate includePending: true where server stripped `prepare`, `fmt`, and `deleg_done`,
    // and attached server-derived prerequisiteState on the returned items.
    const pendingReport = makeReport({
      items: [
        {
          id: "inspect",
          kind: "task",
          text: "Check the export",
          dependsOn: ["prepare"],
          canStop: true,
          prerequisiteState: {
            status: "stopped",
            stoppedIds: ["prepare"],
            hasWaiting: false,
            hasReview: false,
          },
        },
        {
          id: "after_fmt",
          kind: "task",
          text: "Run after format choice",
          dependsOn: ["fmt"],
          canStop: true,
          prerequisiteState: {
            status: "ready",
            stoppedIds: [],
            hasWaiting: false,
            hasReview: false,
          },
        },
        {
          id: "after_deleg",
          kind: "task",
          text: "Run after completed delegation",
          dependsOn: ["deleg_done"],
          canStop: true,
          prerequisiteState: {
            status: "ready",
            stoppedIds: [],
            hasWaiting: false,
            hasReview: false,
          },
        },
        {
          id: "both_stop_wait",
          kind: "task",
          text: "Depends on stopped and open",
          dependsOn: ["a_stopped", "c_open"],
          canStop: true,
          prerequisiteState: {
            status: "stopped",
            stoppedIds: ["a_stopped"],
            hasWaiting: true,
            hasReview: false,
          },
        },
        {
          id: "both_stop_review",
          kind: "task",
          text: "Depends on stopped and review",
          dependsOn: ["a_stopped", "ext_err"],
          canStop: true,
          prerequisiteState: {
            status: "stopped",
            stoppedIds: ["a_stopped"],
            hasWaiting: false,
            hasReview: true,
          },
        },
      ],
    });
    const [otherFiltered] = decisionReports(emptyEchoState(), owner, [pendingReport], true);
    const stateOf = (id: string) =>
      itemPrerequisiteState(
        otherFiltered!,
        otherFiltered!.items.find((item) => item.id === id)!,
      );

    expect(stateOf("inspect")).toEqual({
      status: "stopped",
      stoppedIds: ["prepare"],
      hasWaiting: false,
      hasReview: false,
    });
    expect(prerequisiteStatusLabel(stateOf("inspect"))).toBe("Blocked by a stopped prerequisite");
    expect(stateOf("after_fmt")).toEqual({
      status: "ready",
      stoppedIds: [],
      hasWaiting: false,
      hasReview: false,
    });
    expect(prerequisiteStatusLabel(stateOf("after_fmt"))).toBeNull();
    expect(stateOf("after_deleg").status).toBe("ready");
    expect(stateOf("both_stop_wait")).toEqual({
      status: "stopped",
      stoppedIds: ["a_stopped"],
      hasWaiting: true,
      hasReview: false,
    });
    expect(stateOf("both_stop_review")).toEqual({
      status: "stopped",
      stoppedIds: ["a_stopped"],
      hasWaiting: false,
      hasReview: true,
    });

    // Fallback path (without wire prerequisiteState) also scopes multi-step report-question answers
    // to stepId and preserves independent hasWaiting/hasReview flags when stoppedIds is non-empty.
    const multiStep = makeReview({
      id: "act_multi" as ActionId,
      source: "engine",
      dedupeKey: "report-question:multi",
      kind: "input",
      options: [],
      steps: [
        {
          id: "step_1",
          kind: "choice",
          heading: "Telemetry",
          question: "Include telemetry?",
          choices: [
            { label: "No", value: "No" },
            { label: "Yes", value: "Yes" },
          ],
        },
        {
          id: "step_2",
          kind: "choice",
          heading: "Format",
          question: "Which format?",
          choices: [
            { label: "CSV", value: "CSV" },
            { label: "JSON", value: "JSON" },
          ],
        },
      ],
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: RESOLVED_AT,
      resolution: { answers: { step_1: "No", step_2: "CSV" } },
    });
    const fallbackState = {
      ...emptyEchoState(),
      actions: new Map([[multiStep.id, multiStep]]),
    };
    const fallbackReport = makeReport({
      items: [
        {
          id: "step_2",
          kind: "decision",
          text: "Which format?",
          disposition: {
            kind: "action",
            reference: multiStep.id,
            stepId: "step_2",
            reason: "Routed",
            at: RESOLVED_AT,
          },
        },
        {
          id: "t_after_step2",
          kind: "task",
          text: "Export CSV",
          dependsOn: ["step_2"],
          canStop: true,
          linkedToDecision: true,
        },
        {
          id: "a_stopped",
          kind: "task",
          text: "Stopped prereq",
          canStop: false,
          disposition: { kind: "stopped", reference: owner.id, reason: "Stopped", at: RESOLVED_AT },
          userDecisions: [
            {
              actionId: owner.id,
              optionId: "internal",
              label: "Keep the guide internal",
              operation: "stop",
              phase: "initial",
              at: RESOLVED_AT,
            },
          ],
        },
        { id: "c_open", kind: "task", text: "Open prereq", canStop: true },
        {
          id: "b_both",
          kind: "task",
          text: "Depends on A and C",
          dependsOn: ["a_stopped", "c_open"],
          canStop: false,
          disposition: { kind: "stopped", reference: owner.id, reason: "Stopped", at: RESOLVED_AT },
          userDecisions: [
            {
              actionId: owner.id,
              optionId: "internal",
              label: "Keep the guide internal",
              operation: "stop",
              phase: "initial",
              at: RESOLVED_AT,
            },
          ],
        },
      ],
    });
    const [fallbackFiltered] = decisionReports(fallbackState, owner, [fallbackReport]);
    const tAfterStep2 = fallbackFiltered!.items.find((i) => i.id === "t_after_step2")!;
    const aStopped = fallbackFiltered!.items.find((i) => i.id === "a_stopped")!;
    const bBoth = fallbackFiltered!.items.find((i) => i.id === "b_both")!;
    expect(itemPrerequisiteState(fallbackFiltered!, tAfterStep2)).toEqual({
      status: "ready",
      stoppedIds: [],
      hasWaiting: false,
      hasReview: false,
    });
    const bBothState = itemPrerequisiteState(fallbackFiltered!, bBoth);
    expect(bBothState).toEqual({
      status: "stopped",
      stoppedIds: ["a_stopped"],
      hasWaiting: true,
      hasReview: false,
    });
    const checkedBoth = new Set([
      reportItemKey(fallbackFiltered!, aStopped),
      reportItemKey(fallbackFiltered!, bBoth),
    ]);
    expect(hasUncheckedStoppedPrerequisite(fallbackFiltered!, bBoth, checkedBoth)).toBe(false);
    expect(bBothState.hasWaiting).toBe(true);
  });
});
