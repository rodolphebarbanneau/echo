import { describe, expect, it } from "vite-plus/test";
import { emptyEchoState } from "@echo/client/sync";
import type {
  Action,
  ActionId,
  EnvironmentId,
  GoalId,
  IsoDateTime,
  ProjectId,
  RunId,
  SpaceId,
  ThreadId,
  WorkerResult,
} from "@echo/contracts";
import {
  canRestartItem,
  decisionReports,
  reportCommitFields,
  reportItemKey,
  reportStopNotice,
  selectedItems,
} from "./reportItems";
import { itemAction, itemProgress } from "../orchestrator/work";
import { assistanceWorker, sharedTabs } from "./sharedBrowser";
import {
  acceptsActionReply,
  actionDecision,
  actionQuestions,
  keyboardDefault,
  optionDescription,
  optionOnHold,
  workerCorrection,
  canAskAboutAction,
  canAskAboutDecision,
  canUseActionSideChat,
  isAssistanceHistory,
  canSaveActionRule,
  deliverySource,
  describeActionEffect,
  canReopenAction,
  canBeginAction,
  actionKindBadgeVariant,
  actionChromeCopy,
  actionKindLabel,
  actionDetailSummary,
  actionSavedToast,
  actionSettingsLink,
  actionTitleLookup,
  actionKindPillClass,
  buildSnoozePresets,
  canSnoozeAction,
  decisionHistoryLabel,
  formatActionResolution,
  formatResolvedAnswers,
  formatSnoozedUntilLabel,
  getAdjacentActionId,
  getNextActionAfterRemoval,
  missingActionContextNote,
  optionDetailLines,
  resolveAttachedExchangeId,
  resolveRecommendedOptionId,
  truncateMarkdownSafely,
} from "./ActionView.logic";

function makeAction(id: string, overrides: Partial<Action> = {}): Action {
  return {
    id: id as ActionId,
    spaceId: null,
    checkId: null,
    environmentId: null,
    threadId: null,
    source: "orchestrator",
    sourceRef: null,
    dedupeKey: `dedupe:${id}`,
    kind: "approval",
    rank: 1,
    ask: `Ask for ${id}`,
    summary: "",
    options: [],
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
    createdAt: "2026-05-11T10:00:00.000Z" as IsoDateTime,
    resolvedAt: null,
    ...overrides,
  };
}

it("requires a listed choice on an operation approval, even with an attached note", () => {
  const approval = makeAction("operation", {
    dedupeKey: "effect:space:hash",
    effect: {
      kind: "launch_thread",
      purpose: "work",
      environmentId: "local" as EnvironmentId,
      projectId: "app" as ProjectId,
      prompt: "Build the app",
    },
    options: [
      { id: "approve", label: "Approve" },
      { id: "dismiss", label: "Not now" },
    ],
  });
  expect(acceptsActionReply(approval, { note: "Yes" })).toBe(false);
  expect(acceptsActionReply(approval, { optionId: "approve" })).toBe(true);
  expect(acceptsActionReply(approval, { optionId: "dismiss", note: "Wait" })).toBe(true);
  expect(acceptsActionReply({ ...approval, options: [] }, { optionId: "approve" })).toBe(false);
});

describe("supervised browser handoff", () => {
  const spaceId = "test" as SpaceId;
  const environmentId = "local" as EnvironmentId;
  const threadId = "helper" as ThreadId;
  const action = makeAction("approved", {
    spaceId,
    environmentId,
    status: "resolved",
    resolution: { optionId: "approve" },
    effect: {
      kind: "launch_thread",
      purpose: "helper",
      environmentId,
      projectId: "test" as ProjectId,
      supervisedAssistance: true,
      prompt: "Help",
    },
  });
  const helper = {
    threadId,
    spaceId,
    environmentId,
    managed: true,
    launchedByEcho: true,
    purpose: "helper",
    assistanceActionId: action.id,
    autoFollowUps: 0,
    reviewRound: 0,
  } as const;
  it("binds concurrent approvals and new worker questions to their exact helper", () => {
    const other = {
      ...helper,
      threadId: "other" as ThreadId,
      assistanceActionId: "earlier" as ActionId,
    };
    const workers = [other, helper];
    expect(assistanceWorker(action, workers)).toBe(helper);
    expect(
      assistanceWorker(makeAction("question", { spaceId, environmentId, threadId }), workers),
    ).toBe(helper);
    expect(assistanceWorker({ ...action, status: "expired" }, workers)).toBeNull();
    expect(assistanceWorker({ ...action, resolution: { optionId: "manual" } }, workers)).toBeNull();
    for (const change of [
      { managed: false },
      { spaceId: "other" as SpaceId },
      { environmentId: "remote" as EnvironmentId },
    ]) {
      expect(assistanceWorker(action, [{ ...helper, ...change }])).toBeNull();
    }
  });
  it("keeps the existing side chat for expired assistance available only as history", () => {
    const expired = { ...action, status: "expired" } as const;
    expect(canUseActionSideChat(expired)).toBe(true);
    expect(canAskAboutAction(expired)).toBe(false);
    expect(isAssistanceHistory(expired)).toBe(true);
    expect(isAssistanceHistory(action)).toBe(false);
    expect(isAssistanceHistory({ ...expired, effect: null })).toBe(false);
  });
  it("requires a fresh list and a revealed, agent-owned tab in this thread, even for identical blank pages", () => {
    const tab = {
      threadId,
      tabId: "right",
      runtime: "server",
      automationOwner: [environmentId, "mcp-session", threadId].join("\u0000"),
      navStatus: { _tag: "Idle" },
      canGoBack: false,
      canGoForward: false,
      updatedAt: "2026-01-01",
    } as const;
    const state = {
      listLoaded: true,
      serverEpoch: "connection",
      closingTabIds: new Set(["closing"]),
      suppressedTabIds: new Set(["closed"]),
      sessions: {
        manual: { ...tab, automationOwner: undefined, tabId: "manual" },
        sibling: { ...tab, threadId: "different", tabId: "sibling" },
        hidden: { ...tab, reveal: false, tabId: "hidden" },
        closing: { ...tab, tabId: "closing" },
        closed: { ...tab, tabId: "closed" },
        desktop: { ...tab, runtime: "desktop" as const, tabId: "desktop" },
        right: tab,
      },
    };
    expect(sharedTabs(state, helper, "connection")).toEqual([tab]);
    expect(sharedTabs({ ...state, listLoaded: false }, helper, "connection")).toEqual([]);
    expect(sharedTabs(state, helper, "previous")).toEqual([]);
    expect(sharedTabs({ ...state, serverEpoch: "fresh" }, helper, "fresh")).toEqual([tab]);
    for (const fields of [
      ["other", "mcp-session", threadId],
      [environmentId, "mcp-session", "other"],
      [environmentId, "", threadId],
      [environmentId, " ", threadId],
      [environmentId, "mcp-session", "extra", threadId],
      ["session"],
    ]) {
      const sessions = { right: { ...tab, automationOwner: fields.join("\u0000") } };
      expect(sharedTabs({ ...state, sessions }, helper, "connection")).toEqual([]);
    }
  });
});

describe("human decisions on worker reports", () => {
  const spaceId = "project" as SpaceId;
  const review = makeAction("review", {
    spaceId,
    kind: "review",
    options: [{ id: "choice", label: "Stop" }],
  });
  const resolved: Action = {
    ...review,
    status: "resolved",
    resolvedBy: "user",
    resolution: { optionId: "choice" },
  };
  const task = { id: "task", kind: "task", text: "Check staging", canStop: true } as const;
  const blocker = {
    id: "blocked",
    kind: "blocker",
    text: "Check staging",
    canStop: true,
    disposition: { kind: "blocked", reference: review.id, reason: "Waiting", at: review.createdAt },
  } as const;
  const report: WorkerResult = {
    id: "archived",
    revision: 1,
    spaceId,
    environmentId: "laptop" as EnvironmentId,
    threadId: "archived" as ThreadId,
    runId: "run" as RunId,
    title: "Check staging",
    completedAt: review.createdAt,
    handledAt: null,
    attempts: 0,
    summary: "",
    outcome: "blocked",
    truncated: false,
    checkIds: [],
    changes: [],
    verification: [],
    evidence: [],
    items: [blocker, task, { ...task, id: "sibling" }],
  };
  const state = emptyEchoState();

  it("checks the displayed decision even if the follow-up lookup failed", () => {
    expect(reportCommitFields(review)).toEqual({});
    expect(reportCommitFields(review, { reportVersion: undefined, answerOnly: true })).toEqual({
      expectedDecision: {
        ask: review.ask,
        summary: review.summary,
        options: review.options,
        recommendation: review.recommendation,
      },
    });
  });

  it("links outstanding approvals without letting them stop report items", () => {
    const item = { ...blocker, canStop: false };
    for (const status of ["open", "snoozed"] as const) {
      const approval = makeAction(review.id, { kind: "approval", status, spaceId });
      const scoped = { ...state, actions: new Map([[approval.id, approval]]) };
      expect(itemAction(scoped, report, item)).toBe(approval);
      expect(itemAction(scoped, { ...report, spaceId: "other" as SpaceId }, item)).toBeNull();
      expect(itemAction(scoped, { ...report, assignmentRevision: 7 }, item)).toBeNull();
      expect(decisionReports(scoped, approval, [report])).toEqual([]);
    }
  });

  it("keeps a resolved recovery closed while preserving ordinary dismissed notices", () => {
    for (const dedupeKey of ["worker-recovery:run", "route-recovery:run"]) {
      const recovery = makeAction("recovery", {
        kind: "failed",
        source: "engine",
        status: "resolved",
        dedupeKey,
      });
      expect(canReopenAction(recovery)).toBe(false);
      expect(canReopenAction({ ...recovery, status: "dismissed" })).toBe(
        dedupeKey === "worker-recovery:run",
      );
      expect(canReopenAction({ ...recovery, source: "orchestrator" })).toBe(true);
    }
  });

  it("only offers explicitly linked work when answering, regardless of labels or topic", () => {
    const reports = decisionReports(state, review, [
      report,
      { ...report, spaceId: "elsewhere" as SpaceId },
      { ...report, assignmentRevision: 7 },
      { ...report, items: [{ ...blocker, canStop: false }] },
      { ...report, items: [{ ...blocker, kind: "decision" }] },
    ]);
    expect(reports).toEqual([{ ...report, items: [blocker] }]);
    expect(selectedItems(review, reports, new Set())).toEqual([]);
    expect(decisionReports(state, review, [report], true)).toEqual([]);
    expect(decisionReports(state, { ...review, source: "t3_request" }, [report])).toEqual([]);
    expect(decisionReports(state, { ...review, kind: "approval" }, [report])).toEqual([]);
    expect(decisionReports(state, { ...resolved, resolvedBy: "echo" }, [report])).toEqual([]);
  });

  it("shows the confirmed stop count for both implicit and explicit answer-only decisions", () => {
    const title = "Answer saved · No follow-ups stopped";
    expect(reportStopNotice(resolved)?.title).toBe(title);
    expect(reportStopNotice(resolved, { reportVersion: "empty", answerOnly: false })?.title).toBe(
      title,
    );
    expect(reportStopNotice(resolved, { reportVersion: undefined, answerOnly: true })?.title).toBe(
      "Answer saved · No follow-ups stopped",
    );
    expect(
      reportStopNotice({
        ...resolved,
        resolution: {
          optionId: "choice",
          stopItems: [
            { resultId: "first", revision: 1, itemIds: ["a", "b"] },
            { resultId: "second", revision: 2, itemIds: ["c"] },
          ],
        },
      })?.title,
    ).toBe("Decision saved · 3 items stopped");
  });

  it("keeps the original pending items with their saved decision without granting new stop rights", () => {
    const saved = { ...task, linkedToDecision: true };
    const otherDecision = {
      ...blocker,
      disposition: { ...blocker.disposition, reference: "another" },
      linkedToDecision: true,
    };
    const sibling = { ...task, id: "sibling" };
    const current = { ...report, revision: 1, items: [saved, otherDecision, sibling] };
    const history = decisionReports(state, resolved, [current]);
    expect(history[0]?.items).toEqual([saved, otherDecision]);
    expect(decisionReports(state, resolved, [current], true)[0]?.items).toEqual([sibling]);
    expect(decisionReports(state, review, [current])).toEqual([]);
    expect(selectedItems(resolved, history, new Set([reportItemKey(current, saved)]))).toEqual([
      { resultId: "archived", revision: 1, itemIds: ["task"] },
    ]);
    expect(
      selectedItems(resolved, history, new Set([reportItemKey(current, otherDecision)])),
    ).toBeNull();
  });

  it("selects only the requested archived task and rejects stale or partial selections", () => {
    const linked = itemAction(
      { ...state, actions: new Map([[resolved.id, resolved]]) },
      report,
      blocker,
    );
    expect(linked).toBe(resolved);
    expect(itemProgress(blocker, linked)).toBe("Still pending");
    const reports = decisionReports(state, resolved, [report], true);
    expect(reports[0]?.items.map((item) => item.id)).toEqual(["task", "sibling"]);
    const checked = new Set([reportItemKey(reports[0]!, task)]);
    expect(selectedItems(resolved, reports, checked)).toEqual([
      { resultId: "archived", revision: 1, itemIds: ["task"] },
    ]);
    expect(selectedItems(resolved, [{ ...reports[0]!, revision: 2 }], checked)).toBeNull();
    expect(selectedItems(resolved, reports, new Set([...checked, "unknown"]))).toBeNull();
  });

  it("restarts only the last stop under its original decision, without reopening that decision", () => {
    const decision = {
      actionId: review.id,
      operation: "stop",
      at: review.createdAt,
      optionId: "choice",
      label: "Stop",
    } as const;
    const stopped = {
      ...task,
      canStop: false,
      disposition: { ...blocker.disposition, kind: "stopped" },
      userDecisions: [decision],
    };
    expect(canRestartItem(resolved, stopped)).toBe(true);
    expect(canRestartItem({ ...resolved, id: "other" as ActionId }, stopped)).toBe(false);
    expect(canRestartItem(resolved, { ...stopped, userDecisions: [] })).toBe(false);
    const restarted = {
      ...task,
      userDecisions: [decision, { ...decision, operation: "restart" as const }],
    };
    expect(canRestartItem(resolved, restarted)).toBe(false);
    expect(decisionReports(state, resolved, [{ ...report, items: [restarted] }])[0]?.items).toEqual(
      [restarted],
    );
    expect(
      canReopenAction({
        ...resolved,
        resolution: {
          optionId: "choice",
          stopItems: [{ resultId: report.id, revision: 1, itemIds: [task.id] }],
        },
      }),
    ).toBe(false);
  });
});

describe("ActionView.logic", () => {
  it("uses only authorized, engine-owned destinations for worker launch problems", () => {
    const all = { settings: true, projects: true, machines: true };
    for (const [sourceRef, expected] of [
      ["no_member", "space-projects"],
      ["not_member", "space-projects"],
      ["repository", "space-projects"],
      ["unverified", "space-projects"],
      ["offline", "connections"],
      ["access", "connections"],
      ["source_control", "connections"],
      ["limit", "space-budgets"],
      ["remote_rights", null],
    ] as const) {
      const notice = makeAction(sourceRef, {
        source: "engine",
        sourceRef,
        kind: "failed",
        spaceId: "team" as SpaceId,
        dedupeKey: `launch-guide:team:${sourceRef}:operation`,
        options: [{ id: "dismiss", label: "Close without retrying" }],
      });
      expect(actionSettingsLink(notice, all)?.hash ?? null).toBe(expected);
      expect(actionSettingsLink(notice)).toBeNull();
      for (const [grant, destination] of [
        ["projects", "space-projects"],
        ["machines", "connections"],
        ["settings", "space-budgets"],
      ] as const) {
        const only = { settings: false, projects: false, machines: false, [grant]: true };
        expect(actionSettingsLink(notice, only)?.hash ?? null).toBe(
          expected === destination ? expected : null,
        );
        expect(actionSettingsLink(notice, { ...all, [grant]: false })?.hash ?? null).toBe(
          expected === destination ? null : expected,
        );
      }
      expect(actionSettingsLink({ ...notice, source: "orchestrator" }, all)).toBeNull();
      expect(actionSettingsLink({ ...notice, spaceId: "elsewhere" as SpaceId }, all)).toBeNull();
      expect(acceptsActionReply(notice, { optionId: "approve" })).toBe(false);
      expect(acceptsActionReply(notice, { optionId: "dismiss" })).toBe(true);
    }
  });

  it("keeps checkout choices explicit, non-executable and one-time", () => {
    const picker = makeAction("request", {
      source: "engine",
      kind: "input",
      spaceId: "team" as SpaceId,
      sourceRef: "operation",
      dedupeKey: "launch-picker:operation",
      options: [
        { id: "opaque", label: "Project", hint: "github.com/test/repo · /two" },
        { id: "cancel", label: "Cancel" },
      ],
    });
    expect(actionDecision(picker)).toBe("project");
    expect(
      formatActionResolution({ ...picker, status: "resolved", resolution: { optionId: "opaque" } })
        .headline,
    ).toBe("Project · github.com/test/repo · /two");
    expect(canAskAboutAction(picker)).toBe(false);
    expect(keyboardDefault(picker)).toBeNull();
    expect(acceptsActionReply(picker, { note: "Choose the first" })).toBe(false);
    expect(acceptsActionReply(picker, { optionId: "opaque" })).toBe(true);
    expect(optionOnHold(picker, picker.options[0]!, "paused")).toBe(true);
    expect(optionOnHold(picker, picker.options[1]!, "paused")).toBe(false);
    expect(canReopenAction({ ...picker, status: "resolved" })).toBe(false);
    expect(canReopenAction({ ...picker, status: "dismissed" })).toBe(false);
  });

  it("links engine notices to the right settings without trusting thread text", () => {
    const sourceRef = "budget_daily:root:2026-01-01";
    expect(actionSettingsLink(makeAction("root", { source: "engine", sourceRef }))?.hash).toBe(
      "root-budgets",
    );
    expect(actionSettingsLink(makeAction("other", { sourceRef }))).toBeNull();
    const space = makeAction("team", {
      source: "engine",
      spaceId: "team" as NonNullable<Action["spaceId"]>,
    });
    expect(actionSettingsLink({ ...space, sourceRef })).toBeNull();
    expect(actionSettingsLink({ ...space, sourceRef: "budget_daily:team:2026-01-01" })?.hash).toBe(
      "space-budgets",
    );
    expect(actionSettingsLink({ ...space, sourceRef: "review-model" })?.hash).toBe(
      "space-review-model",
    );
    expect(actionSettingsLink({ ...space, sourceRef: "worker-model" })?.hash).toBe(
      "space-worker-model",
    );
    for (const sourceRef of ["budget_daily:team:2026-01-01", "review-model", "worker-model"]) {
      expect(
        actionSettingsLink(
          { ...space, sourceRef },
          { settings: false, projects: true, machines: true },
        ),
      ).toBeNull();
    }
  });

  it("keeps the original question alongside each saved response in grouped worker history", () => {
    const action = makeAction("group", {
      kind: "input",
      status: "resolved",
      steps: [
        { id: "item_abc", kind: "text", heading: "Question 1", question: "Quel sujet ?" },
        { id: "item_xyz", kind: "text", heading: "Question 2", question: "Quelle date ?" },
      ],
      resolution: { answers: { item_xyz: "Lundi", item_abc: "Planning" } },
    });
    expect(formatResolvedAnswers(action)).toEqual([
      { id: "item_abc", heading: "Quel sujet ?", answer: "Planning" },
      { id: "item_xyz", heading: "Quelle date ?", answer: "Lundi" },
    ]);
  });

  it("shows a verified worker excerpt once while preserving details that add context", () => {
    const request = makeAction("question", {
      kind: "input",
      ask: "Quel sujet faut-il traiter en premier ?",
      summary: "Préparation · Les objectifs sont prêts.\n\nIl manque la date.",
      evidence: [
        {
          kind: "excerpt",
          title: "Préparation",
          markdown: "Les objectifs sont prêts. Il manque la date.",
          provenance: { source: "t3_thread", readAt: "2026-05-11T10:00:00.000Z" as IsoDateTime },
        },
      ],
    });
    expect(actionDetailSummary(request)).toBe("");
    expect(actionDetailSummary({ ...request, summary: request.ask })).toBe("");
    const context = request.summary + " La réunion a lieu lundi.";
    expect(actionDetailSummary({ ...request, summary: context })).toBe(context);
    expect(actionDetailSummary({ ...request, evidence: [] })).toBe(request.summary);
  });

  it("omits serialized step lines and repeated approval titles or commands on persisted Actions", () => {
    const steps = [
      {
        id: "target",
        kind: "choice" as const,
        heading: "Target",
        question: "Which environment?",
        choices: [{ label: "Staging" }, { label: "Production" }],
      },
      {
        id: "region",
        kind: "text" as const,
        heading: "Region",
        question: "Which region?",
      },
    ];
    const persistedInput = makeAction("persisted-input", {
      source: "t3_request",
      kind: "input",
      ask: "Target",
      summary: "[Target] Which environment?\n[Region] Which region?",
      steps,
    });
    expect(actionDetailSummary(persistedInput)).toBe("");
    expect(
      actionDetailSummary({
        ...persistedInput,
        summary: "Window closes at 18:00.\n\n[Target] Which environment?\n[Region] Which region?",
      }),
    ).toBe("Window closes at 18:00.");
    expect(
      actionDetailSummary({
        ...persistedInput,
        steps: [steps[0]!],
        summary: "Which environment?",
      }),
    ).toBe("");

    const longCommand =
      "pnpm --filter @echo/server exec vitest run src/engine/WorkerDecisions.test.ts src/engine/WorkerReport.test.ts --reporter=verbose --bail=1 --pool=threads";
    const persistedApproval = makeAction("persisted-approval", {
      source: "t3_request",
      kind: "approval",
      ask: longCommand.slice(0, 140),
      summary: `${longCommand}\n\nVerify engine regressions.`,
      evidence: [
        {
          kind: "command",
          where: "Worker",
          command: longCommand,
          provenance: { source: "t3_command", readAt: "2026-05-11T10:00:00.000Z" as IsoDateTime },
        },
      ],
    });
    expect(actionDetailSummary(persistedApproval)).toBe("Verify engine regressions.");
    expect(actionDetailSummary({ ...persistedApproval, summary: longCommand })).toBe("");
    expect(
      actionDetailSummary({
        ...persistedApproval,
        ask: "Run tests",
        summary: `Run tests\n\n${longCommand}`,
      }),
    ).toBe("");

    const multiParagraphCommand = 'echo "step 1"\n\necho "step 2"';
    expect(
      actionDetailSummary({
        ...persistedApproval,
        ask: "Run multi-step script",
        summary: `${multiParagraphCommand}\n\nCheck both stages.`,
        evidence: [
          {
            kind: "command",
            where: "Worker",
            command: multiParagraphCommand,
            provenance: {
              source: "t3_command",
              readAt: "2026-05-11T10:00:00.000Z" as IsoDateTime,
            },
          },
        ],
      }),
    ).toBe("Check both stages.");

    const longPrompt =
      "Allow the worker to update the staging deployment manifest in eu-west-1 and rotate the webhook signing key before restarting the background queues?";
    expect(
      actionDetailSummary({
        ...persistedApproval,
        ask: longPrompt.slice(0, 140),
        summary: `${longPrompt}\n\nNeeded before cutover.`,
        evidence: [
          {
            kind: "command",
            where: "Worker",
            command: "kubectl apply -f staging.yaml",
            provenance: {
              source: "t3_command",
              readAt: "2026-05-11T10:00:00.000Z" as IsoDateTime,
            },
          },
        ],
      }),
    ).toBe(`${longPrompt}\n\nNeeded before cutover.`);
  });

  it("distinguishes questions from permissions and does not offer automation for external requests", () => {
    const spaceId = "space" as NonNullable<Action["spaceId"]>;
    const question = makeAction("question", { spaceId, kind: "input" });
    expect(canAskAboutAction(question)).toBe(true);
    expect(canSaveActionRule(question)).toBe(false);
    expect(actionQuestions(question)).toEqual(["What information do you need from me, and why?"]);
    expect(actionQuestions({ ...question, status: "resolved" })).toEqual([]);
    expect(canSaveActionRule(makeAction("repeatable", { spaceId }))).toBe(true);
    expect(canSaveActionRule(makeAction("worker", { spaceId, source: "t3_request" }))).toBe(false);
    expect(canAskAboutAction(makeAction("failure", { spaceId, kind: "failed" }))).toBe(false);
  });

  it("routes an unconfirmed delivery back to the original Action without sending another note", () => {
    const original = makeAction("original", { status: "resolved" });
    const notice = makeAction("failed", {
      source: "engine",
      kind: "failed",
      dedupeKey: "delivery:123",
      sourceRef: original.id,
      options: [
        { id: "inspect_delivery", label: "Check outcome" },
        { id: "dismiss", label: "Close" },
      ],
    });
    expect(deliverySource(notice, new Map([[original.id, original]]))).toBe(original);
    expect(deliverySource(notice, new Map())).toBeNull();
    expect(actionQuestions(notice)).toEqual([]);
    expect(canSaveActionRule(notice)).toBe(false);
    expect(acceptsActionReply(notice, { note: "yes" })).toBe(false);
    expect(acceptsActionReply(notice, { optionId: "inspect_delivery" })).toBe(true);
    expect(acceptsActionReply(notice, { optionId: "dismiss" })).toBe(true);
  });

  it("only exposes consent scopes the provider actually offered", () => {
    const permission = makeAction("request", {
      source: "t3_request",
      options: ["approve", "acceptForSession", "cancel"].map((id) => ({ id, label: id })),
    });
    expect(acceptsActionReply(permission, { optionId: "acceptForSession" })).toBe(true);
    expect(acceptsActionReply(permission, { optionId: "cancel" })).toBe(true);
    expect(acceptsActionReply(permission, { optionId: "acceptAlways" })).toBe(false);
    expect(acceptsActionReply(permission, { optionId: "reject" })).toBe(false);
    expect(actionDecision({ ...permission, options: [{ id: "other", label: "Other" }] })).toBe(
      "native",
    );
  });

  it("only accepts explicit confirmation options for private setup", () => {
    for (const [dedupeKey, kind, alternate] of [
      ["handoff:a", "input", "blocked"],
      ["report-question:b", "review", "dismiss"],
    ] as const) {
      const action = makeAction("setup", {
        source: "engine",
        dedupeKey,
        kind,
        options: [
          { id: "ready", label: "Done" },
          { id: alternate, label: "Stop" },
          { id: "approve", label: "Unexpected" },
        ],
      });
      expect(actionDecision(action)).toBe("manual");
      expect(canAskAboutDecision(actionDecision(action))).toBe(false);
      expect(resolveRecommendedOptionId(action)).toBeNull();
      expect(acceptsActionReply(action, { optionId: "ready" })).toBe(true);
      expect(acceptsActionReply(action, { optionId: alternate })).toBe(true);
      expect(acceptsActionReply(action, { optionId: "approve" })).toBe(false);
      expect(acceptsActionReply(action, { optionId: "ready", note: "text" })).toBe(false);
      expect(acceptsActionReply(action, { answers: {} })).toBe(false);
      expect(acceptsActionReply({ ...action, options: [] }, { optionId: "ready" })).toBe(false);
      expect(actionDecision({ ...action, source: "orchestrator" })).toBeNull();
    }
    const ordinary = makeAction("question", {
      source: "engine",
      dedupeKey: "report-question:c",
      kind: "input",
    });
    expect(canAskAboutDecision(actionDecision(ordinary))).toBe(true);
    expect(acceptsActionReply(ordinary, { note: "text" })).toBe(true);
  });

  describe("buildSnoozePresets", () => {
    it("keeps ordinary snooze shortcuts available while supervised consent is time-limited", () => {
      const launch = {
        kind: "launch_thread",
        environmentId: "laptop" as EnvironmentId,
        projectId: "work" as ProjectId,
        purpose: "helper",
        prompt: "Check setup",
      } as const;
      for (const status of ["open", "snoozed"] as const) {
        const approval = makeAction("launch", { status, effect: launch });
        expect(canSnoozeAction(approval)).toBe(true);
        expect(canSnoozeAction({ ...approval, effect: null })).toBe(true);
        expect(
          canSnoozeAction({ ...approval, effect: { ...launch, supervisedAssistance: true } }),
        ).toBe(false);
      }
      expect(canSnoozeAction(makeAction("expired", { status: "expired" }))).toBe(false);
      expect(canSnoozeAction(null)).toBe(false);
    });

    it("includes 30m, 2h, this evening, tomorrow morning, and next week before 18:00", () => {
      // Monday, May 11, 2026 at 10:15 local time
      const morning = new Date(2026, 4, 11, 10, 15, 0, 0);
      const presets = buildSnoozePresets(morning);
      const ids = presets.map((p) => p.id);

      expect(ids).toEqual(["30m", "2h", "this_evening", "tomorrow_morning", "next_week"]);

      const in30 = new Date(presets.find((p) => p.id === "30m")!.snoozedUntil);
      expect(in30.getTime() - morning.getTime()).toBe(30 * 60 * 1000);

      const in2h = new Date(presets.find((p) => p.id === "2h")!.snoozedUntil);
      expect(in2h.getTime() - morning.getTime()).toBe(2 * 60 * 60 * 1000);

      const evening = new Date(presets.find((p) => p.id === "this_evening")!.snoozedUntil);
      expect(evening.getHours()).toBe(18);
      expect(evening.getMinutes()).toBe(0);
      expect(evening.getDate()).toBe(11);

      const tomorrow = new Date(presets.find((p) => p.id === "tomorrow_morning")!.snoozedUntil);
      expect(tomorrow.getDate()).toBe(12);
      expect(tomorrow.getHours()).toBe(9);

      // Even on a Monday, "Next week" targets the following Monday at 09:00
      const nextWeek = new Date(presets.find((p) => p.id === "next_week")!.snoozedUntil);
      expect(nextWeek.getDay()).toBe(1);
      expect(nextWeek.getDate()).toBe(18);
      expect(nextWeek.getHours()).toBe(9);
    });

    it("omits 'This evening' at or after 18:00", () => {
      const evening = new Date(2026, 4, 11, 19, 30, 0, 0);
      const presets = buildSnoozePresets(evening);
      expect(presets.map((p) => p.id)).toEqual(["30m", "2h", "tomorrow_morning", "next_week"]);
    });

    it("adds 'Before it is due' when a future dueAt is provided", () => {
      const now = new Date(2026, 4, 11, 10, 0, 0, 0);
      const due = new Date(2026, 4, 12, 17, 0, 0, 0);
      const presets = buildSnoozePresets(now, { dueAt: due.toISOString() as IsoDateTime });

      const beforeDue = presets.find((p) => p.id === "before_due");
      expect(beforeDue).toBeDefined();
      expect(beforeDue!.label).toBe("Before it is due");
      expect(beforeDue!.toastLabel).toBe("before it is due");

      const targetMs = Date.parse(beforeDue!.snoozedUntil);
      expect(targetMs).toBeGreaterThan(now.getTime());
      expect(targetMs).toBeLessThan(due.getTime());
      expect(due.getTime() - targetMs).toBe(2 * 60 * 60 * 1000);
    });

    it("clamps 'Before it is due' between now and dueAt when due in under 2 hours", () => {
      const now = new Date(2026, 4, 11, 15, 30, 0, 0);
      const due = new Date(2026, 4, 11, 16, 30, 0, 0);
      const presets = buildSnoozePresets(now, { dueAt: due.toISOString() as IsoDateTime });

      const beforeDue = presets.find((p) => p.id === "before_due");
      expect(beforeDue).toBeDefined();
      const targetMs = Date.parse(beforeDue!.snoozedUntil);
      expect(targetMs).toBeGreaterThan(now.getTime());
      expect(targetMs).toBeLessThan(due.getTime());
    });

    it("omits 'Before it is due' when dueAt is null or already in the past", () => {
      const now = new Date(2026, 4, 11, 10, 0, 0, 0);
      const past = new Date(2026, 4, 10, 17, 0, 0, 0);

      expect(buildSnoozePresets(now, { dueAt: null }).some((p) => p.id === "before_due")).toBe(
        false,
      );
      expect(
        buildSnoozePresets(now, { dueAt: past.toISOString() as IsoDateTime }).some(
          (p) => p.id === "before_due",
        ),
      ).toBe(false);
    });

    it("never schedules a before-due reminder at the deadline, even in the final minute", () => {
      const now = new Date(2026, 4, 11, 10);
      const due = new Date(now.getTime() + 30_000);
      const beforeDue = buildSnoozePresets(now, { dueAt: due.toISOString() as IsoDateTime }).find(
        (preset) => preset.id === "before_due",
      );
      expect(Date.parse(beforeDue!.snoozedUntil)).toBe(now.getTime() + 15_000);
    });
  });

  describe("formatSnoozedUntilLabel", () => {
    it("keeps app controls and wake times in the app language across a language switch", () => {
      const now = new Date(2026, 4, 11, 10);
      const preset = buildSnoozePresets(now, { locale: "en" }).find(
        (option) => option.id === "tomorrow_morning",
      )!;
      const en = actionChromeCopy("en");
      const fr = actionChromeCopy("fr");
      const action = makeAction("approval", { ask: "Check my release?", status: "snoozed" });
      expect(fr.badge(action)).toBe("Reportée");
      expect(fr.wakeNow).toBe("Réactiver maintenant");
      expect(fr.snoozeToast(preset, false, now)).toEqual({
        title: "Action reportée",
        description: "Retour demain à 09:00.",
      });
      expect(en.returns(preset.snoozedUntil, now)).toBe("Returns tomorrow at 09:00");
      expect(fr.returns("9999-12-31T23:59:59.000Z" as IsoDateTime, now)).toBe(
        "Reportée indéfiniment",
      );
      expect(fr.timing({ ...action, status: "open" }, "2d")).toBe("En attente depuis 2 j");
      expect(fr.timing({ ...action, status: "resolved", resolvedBy: "echo" }, "now")).toBe(
        "Traitée à l’instant",
      );
    });

    it("formats same-day, tomorrow, and later dates cleanly", () => {
      const now = new Date(2026, 4, 11, 10, 0, 0, 0);
      const sameDay = new Date(2026, 4, 11, 14, 5, 0, 0);
      const tomorrow = new Date(2026, 4, 12, 9, 0, 0, 0);
      const nextWeek = new Date(2026, 4, 18, 9, 30, 0, 0);

      expect(formatSnoozedUntilLabel(sameDay.toISOString() as IsoDateTime, now)).toBe(
        "today at 14:05",
      );
      expect(formatSnoozedUntilLabel(tomorrow.toISOString() as IsoDateTime, now)).toBe(
        "tomorrow at 09:00",
      );
      expect(formatSnoozedUntilLabel(nextWeek.toISOString() as IsoDateTime, now)).toContain(
        "09:30",
      );
      expect(formatSnoozedUntilLabel(null, now)).toBe("");
      expect(formatSnoozedUntilLabel("not-a-date" as IsoDateTime, now)).toBe("");
    });
  });

  describe("pager adjacency & next action after removal", () => {
    const actions = [makeAction("a1"), makeAction("a2"), makeAction("a3")];

    it("moves forward and backward with wraparound in getAdjacentActionId", () => {
      expect(getAdjacentActionId([], "a1", 1)).toBeNull();
      expect(getAdjacentActionId(actions, null, 1)).toBe("a1");
      expect(getAdjacentActionId(actions, "unknown", 1)).toBe("a1");
      expect(getAdjacentActionId(actions, "a1", 1)).toBe("a2");
      expect(getAdjacentActionId(actions, "a3", 1)).toBe("a1");
      expect(getAdjacentActionId(actions, "a1", -1)).toBe("a3");
      expect(getAdjacentActionId(actions, "a2", -1)).toBe("a1");
    });

    it("selects the next item or falls back cleanly in getNextActionAfterRemoval", () => {
      expect(getNextActionAfterRemoval(actions, "a1" as ActionId)).toBe("a2");
      expect(getNextActionAfterRemoval(actions, "a2" as ActionId)).toBe("a3");
      expect(getNextActionAfterRemoval(actions, "a3" as ActionId)).toBe("a2");
      expect(getNextActionAfterRemoval([makeAction("only")], "only" as ActionId)).toBeNull();
      expect(getNextActionAfterRemoval(actions, "missing" as ActionId)).toBe("a1");
    });
  });

  it("describes the actual target and operation without echoing private worker content", () => {
    const target = {
      environmentId: "env:office" as EnvironmentId,
      projectId: "project" as ProjectId,
      threadId: "worker" as ThreadId,
    };
    expect(
      describeActionEffect({ ...target, kind: "publish_branch", branch: "deploy", force: true }),
    ).toBe("Force-push deploy.");
    expect(
      describeActionEffect({
        ...target,
        kind: "merge_pr",
        targetBranch: "stable",
        method: "rebase",
        pullRequestNumber: 14,
        expectedHeadSha: "0123456789abcdef",
      }),
    ).toContain("#14 into stable using rebase at 0123456789ab");
    expect(
      describeActionEffect({
        ...target,
        kind: "answer_request",
        source: "t3_request",
        requestId: "request",
        text: "private worker reply",
      }),
    ).not.toContain("private worker reply");
  });

  it("blocks duplicate submissions and stale option clicks but allows a retry after a failed write", () => {
    const pending = makeAction("request");
    expect(canBeginAction(pending, pending, false)).toBe(true);
    expect(canBeginAction(pending, pending, true)).toBe(false);
    expect(canBeginAction({ ...pending, rank: 0 }, pending, false)).toBe(true);
    expect(canBeginAction({ ...pending, options: [...pending.options] }, pending, false)).toBe(
      true,
    );
    expect(canBeginAction({ ...pending, summary: "Changed context" }, pending, false)).toBe(false);
    expect(canBeginAction({ ...pending, reviewRevision: 1 }, pending, false)).toBe(false);
    expect(
      canBeginAction({ ...pending, options: [{ id: "other", label: "Changed" }] }, pending, false),
    ).toBe(false);
    expect(canBeginAction(makeAction("different"), pending, false)).toBe(false);
    expect(canBeginAction({ ...pending, payloadDigest: "changed" }, pending, false)).toBe(false);
    for (const status of ["resolved", "expired", "snoozed", "dismissed"] as const) {
      expect(canBeginAction({ ...pending, status }, pending, false)).toBe(false);
    }
    expect(canBeginAction(undefined, pending, false)).toBe(false);
  });

  describe("explicit decisions", () => {
    it("hides Undo and Reopen when the server has committed the answer", () => {
      const saved = makeAction("saved", { status: "resolved", resolution: { note: "Proceed" } });
      expect(canReopenAction(saved)).toBe(true);
      expect(canReopenAction({ ...saved, deliveryId: "effect" })).toBe(false);
      expect(canReopenAction({ ...saved, status: "dismissed", deliveryId: "effect" })).toBe(false);
      const wake = makeAction("wake", {
        status: "resolved",
        source: "engine",
        dedupeKey: "wake_delivery:root:attempt",
      });
      expect(canReopenAction(wake)).toBe(false);
      expect(canReopenAction({ ...wake, status: "dismissed" })).toBe(true);
      const goal = makeAction("goal", {
        status: "resolved",
        sourceRef: "goal_proposal:goal",
        dedupeKey: "goal_proposal:goal",
        resolution: { optionId: "accept_goal" },
      });
      expect(canReopenAction(goal)).toBe(false);
      expect(canReopenAction({ ...goal, resolution: { optionId: "dismiss_goal" } })).toBe(false);
      expect(
        canReopenAction({
          ...goal,
          source: "engine",
          checkId: "check" as NonNullable<Action["checkId"]>,
          sourceRef: "verifier:check",
          resolution: { optionId: "mark_met" },
        }),
      ).toBe(false);
      expect(canReopenAction({ ...goal, resolution: { optionId: "decline_goal" } })).toBe(true);
      expect(canReopenAction({ ...goal, source: "t3_request", kind: "input" })).toBe(true);
      expect(canReopenAction({ ...goal, sourceRef: "independent" })).toBe(true);
    });

    it("disables all clarification for a mixed Orchestrator wizard with a private step", () => {
      const action = makeAction("mixed", {
        kind: "input",
        steps: [
          { id: "region", kind: "text", heading: "Region", question: "Where?" },
          { id: "code", kind: "secret", heading: "Sign in", question: "Use the worker" },
        ],
      });
      expect(canAskAboutAction(action)).toBe(false);
      expect(canUseActionSideChat(action)).toBe(false);
      expect(actionQuestions(action)).toEqual([]);
      expect(canAskAboutAction({ ...action, steps: action.steps.slice(0, 1) })).toBe(true);
    });

    const suggested = {
      options: [
        { id: "approve", label: "Approve", recommended: true },
        { id: "decline", label: "Decline" },
      ],
      recommendation: { optionId: "approve", rationale: "Suggested" },
    };

    it("never treats a suggestion or a freeform note as a policy or Goal decision", () => {
      for (const proposal of [
        { kind: "goal", operation: "delete", goalId: "goal" as GoalId, expectedDigest: "snapshot" },
        { kind: "ask_before_merging" },
        { kind: "ask_before_steering" },
        { kind: "protect_branch", branch: "main" },
        { kind: "preference", text: "Prefer short summaries" },
      ] as const) {
        const action = makeAction("decision", { ...suggested, proposal });
        expect(actionDecision(action)).toBe("proposal");
        expect(canReopenAction({ ...action, status: "dismissed" })).toBe(false);
        expect(resolveRecommendedOptionId(action)).toBeNull();
        expect(acceptsActionReply(action, { note: "yes" })).toBe(false);
        expect(acceptsActionReply(action, {})).toBe(false);
        expect(acceptsActionReply(action, { optionId: "approve" })).toBe(true);
        expect(acceptsActionReply(action, { optionId: "decline" })).toBe(true);
        expect(acceptsActionReply(action, { optionId: "manual" })).toBe(false);
      }
    });

    it("allows explicit handoff choices only when offered by the supervised Action", () => {
      const action = makeAction("supervised", {
        ...suggested,
        effect: {
          kind: "launch_thread",
          supervisedAssistance: true,
          purpose: "helper",
          environmentId: "office" as EnvironmentId,
          projectId: "test" as ProjectId,
          prompt: "Help",
        },
      });
      expect(actionDecision(action)).toBe("assistance");
      expect(resolveRecommendedOptionId(action)).toBeNull();
      expect(acceptsActionReply(action, { answers: { choice: "approve" } })).toBe(false);
      expect(acceptsActionReply(action, { optionId: "manual" })).toBe(false);
      const handoff = {
        ...action,
        options: [...action.options, { id: "manual", label: "I’ll do it" }],
      };
      expect(acceptsActionReply(handoff, { optionId: "manual" })).toBe(true);
      expect(acceptsActionReply(handoff, { optionId: "approve", note: "yes" })).toBe(false);
    });

    it("requires a deliberate choice on native permissions, even for an old suggestion", () => {
      for (const source of ["t3_request", "t3_workflow"] as const) {
        const action = makeAction("permission", {
          ...suggested,
          source,
          options: [...suggested.options, { id: "reject", label: "Reject" }],
        });
        expect(actionDecision(action)).toBe("permission");
        expect(resolveRecommendedOptionId(action)).toBeNull();
        expect(acceptsActionReply(action, { note: "yes" })).toBe(false);
        expect(acceptsActionReply(action, { optionId: "approve", answers: {} })).toBe(false);
        expect(acceptsActionReply(action, { optionId: "decline" })).toBe(false);
        expect(acceptsActionReply(action, { optionId: "approve" })).toBe(true);
        expect(acceptsActionReply(action, { optionId: "reject" })).toBe(true);
        expect(canReopenAction({ ...action, status: "dismissed" })).toBe(true);
        expect(canReopenAction({ ...action, status: "resolved" })).toBe(false);
        expect(actionDecision({ ...action, kind: "input" })).toBeNull();
      }
    });

    it("keeps structured native forms in the worker thread", () => {
      const action = makeAction("form", {
        source: "t3_workflow",
        steps: [{ id: "form", kind: "native", heading: "Choose", question: "Open thread" }],
      });
      expect(actionDecision(action)).toBe("native");
      expect(acceptsActionReply(action, { answers: { form: "yes" } })).toBe(false);
      expect(acceptsActionReply(action, { note: "yes" })).toBe(false);
    });

    it("does not let Echo answer native private prompts, even with an empty answer", () => {
      const action = makeAction("native", {
        source: "t3_request",
        steps: [{ id: "native", kind: "secret", heading: "Private", question: "Open thread" }],
      });
      expect(actionDecision(action)).toBe("private");
      expect(canReopenAction({ ...action, status: "dismissed" })).toBe(true);
      expect(canReopenAction({ ...action, status: "resolved" })).toBe(false);
      expect(acceptsActionReply(action, { answers: {} })).toBe(false);
      expect(acceptsActionReply(action, { note: "done" })).toBe(false);
      expect(acceptsActionReply(action, { optionId: "approve" })).toBe(false);
    });
  });

  it("only lets bare Enter send a recommended input without operations", () => {
    const action = makeAction("decision", {
      options: [{ id: "go", label: "Publish", hint: "Contacts subscribers." }],
      recommendation: { optionId: "go", rationale: "The release is ready." },
    });
    expect(optionDescription(action, action.options[0]!)).toEqual([
      "Contacts subscribers.",
      "The release is ready.",
    ]);
    expect(optionDetailLines(action, action.options[0]!)).toEqual([
      { kind: "consequence", text: "Contacts subscribers." },
      { kind: "recommendation", text: "The release is ready." },
    ]);
    expect(
      optionDescription(action, { ...action.options[0]!, hint: " The release   is ready." }),
    ).toEqual(["The release   is ready."]);
    expect(
      optionDetailLines(action, { ...action.options[0]!, hint: " The release   is ready." }),
    ).toEqual([{ kind: "consequence", text: "The release   is ready." }]);
    const withEffect = {
      id: "send",
      label: "Continue worker",
      effect: {
        kind: "send_message" as const,
        environmentId: "env" as EnvironmentId,
        threadId: "thread" as ThreadId,
        message: "secret internal prompt",
      },
    };
    expect(optionDetailLines(action, withEffect, "en")).toEqual([
      { kind: "consequence", text: "Send a message to the worker." },
    ]);
    expect(optionDetailLines(action, withEffect, "fr")).toEqual([
      { kind: "consequence", text: "Envoyer un message au worker." },
    ]);
    expect(optionDescription(action, withEffect, "en").join(" ")).not.toContain(
      "secret internal prompt",
    );
    expect(keyboardDefault(action)).toBeNull();
    const input = { ...action, kind: "input" as const };
    expect(keyboardDefault(input)).toBe("go");
    expect(keyboardDefault({ ...input, source: "engine", sourceRef: "verifier:check" })).toBeNull();
    expect(
      keyboardDefault({
        ...input,
        sourceRef: "goal_proposal:goal",
        dedupeKey: "goal_proposal:goal",
      }),
    ).toBeNull();
    expect(keyboardDefault({ ...input, recommendation: null })).toBeNull();
    expect(
      keyboardDefault({
        ...input,
        options: [
          {
            ...action.options[0]!,
            effect: {
              kind: "send_message",
              message: "test",
              environmentId: "env" as EnvironmentId,
              threadId: "thread" as ThreadId,
            },
          },
        ],
      }),
    ).toBeNull();
  });

  it("keeps only explicit matching worker denials available while paused", () => {
    const options = (["approve", "reject", "cancel"] as const).map((decision) => ({
      id: decision,
      label: decision,
      effect: {
        kind: "answer_request" as const,
        decision,
        source: "t3_request" as const,
        requestId: "req",
        environmentId: "env" as EnvironmentId,
        threadId: "thread" as ThreadId,
      },
    }));
    const action = makeAction("permission", { source: "t3_request", options });
    expect(options.map((opt) => optionOnHold(action, opt, "running"))).toEqual([
      false,
      false,
      false,
    ]);
    expect(options.map((opt) => optionOnHold(action, opt, "paused"))).toEqual([true, false, false]);
    expect(options.map((opt) => optionOnHold(action, opt, "stopping"))).toEqual([true, true, true]);
    expect(optionOnHold(action, { ...options[0]!, id: "reject" }, "paused")).toBe(true);
    expect(optionOnHold({ ...action, source: "orchestrator" }, options[1]!, "paused")).toBe(true);
  });

  it("requires a real, unsent correction and a reopenable Echo decision", () => {
    const action = makeAction("undo", {
      status: "resolved",
      resolvedBy: "echo",
      threadId: "t" as ThreadId,
      environmentId: "e" as EnvironmentId,
      undo: { description: "Can reopen", instruction: " Cancel the appointment. " },
    });
    expect(workerCorrection(action)).toBe("Cancel the appointment.");
    expect(workerCorrection({ ...action, threadId: null })).toBeNull();
    expect(workerCorrection({ ...action, deliveryId: "effect" })).toBeNull();
    expect(workerCorrection({ ...action, resolvedBy: "user" })).toBeNull();
    expect(workerCorrection({ ...action, undo: { description: "Can reopen" } })).toBeNull();
    expect(
      workerCorrection({ ...action, undo: { ...action.undo!, undoneAt: action.createdAt } }),
    ).toBeNull();
  });

  describe("resolveRecommendedOptionId", () => {
    it("prefers explicit recommendation.optionId when present in options", () => {
      const action = makeAction("a1", {
        options: [
          { id: "opt_1", label: "First", recommended: true },
          { id: "opt_2", label: "Second" },
        ],
        recommendation: { optionId: "opt_2", rationale: "Safer choice" },
      });
      expect(resolveRecommendedOptionId(action)).toBe("opt_2");
    });

    it("falls back to option.recommended when recommendation.optionId is missing or stale", () => {
      const action = makeAction("a1", {
        options: [
          { id: "opt_1", label: "First" },
          { id: "opt_2", label: "Second", recommended: true },
        ],
        recommendation: { optionId: "nonexistent", rationale: "Fallback" },
      });
      expect(resolveRecommendedOptionId(action)).toBe("opt_2");
    });

    it("returns null when no recommendation exists", () => {
      const action = makeAction("a1", {
        options: [{ id: "opt_1", label: "Only" }],
      });
      expect(resolveRecommendedOptionId(action)).toBeNull();
    });
  });

  describe("action kind labels, badge variants, and pill classes", () => {
    it("returns consistent labels, variants, and semantic token pill classes for every kind", () => {
      expect(actionKindLabel(makeAction("a1", { kind: "approval" }))).toBe("Approval");
      expect(actionKindLabel(makeAction("a2", { kind: "input" }))).toBe("Needs input");
      expect(actionKindLabel(makeAction("a3", { kind: "review" }))).toBe("Review");
      expect(actionKindLabel(makeAction("a4", { kind: "failed" }))).toBe("Failed");

      expect(actionKindBadgeVariant("approval")).toBe("warning");
      expect(actionKindBadgeVariant("input")).toBe("info");
      expect(actionKindBadgeVariant("review")).toBe("success");
      expect(actionKindBadgeVariant("failed")).toBe("error");

      expect(actionKindPillClass("approval")).toContain("text-warning-foreground");
      expect(actionKindPillClass("input")).toContain("text-info-foreground");
      expect(actionKindPillClass("review")).toContain("text-success-foreground");
      expect(actionKindPillClass("failed")).toContain("text-error-foreground");

      expect(actionKindLabel(makeAction("a1", { kind: "approval" }), "fr")).toBe("Approbation");
      expect(actionKindLabel(makeAction("a2", { kind: "input" }), "fr")).toBe("Réponse requise");
      expect(actionKindLabel(makeAction("a3", { kind: "review" }), "fr")).toBe("Examen");
      expect(actionKindLabel(makeAction("a4", { kind: "failed" }), "fr")).toBe("Échec");
      expect(
        decisionHistoryLabel(makeAction("a5", { status: "resolved", resolvedBy: "user" }), "fr"),
      ).toBe("Par vous");
      expect(
        decisionHistoryLabel(makeAction("a6", { status: "resolved", resolvedBy: "echo" }), "fr"),
      ).toBe("Par Echo");
      const now = new Date(2026, 4, 11, 10, 15, 0, 0);
      const frPresets = buildSnoozePresets(now, { locale: "fr" });
      expect(frPresets.find((p) => p.id === "30m")?.label).toBe("Dans 30 minutes");
      expect(frPresets.find((p) => p.id === "tomorrow_morning")?.label).toBe("Demain matin");
      expect(
        formatSnoozedUntilLabel(
          new Date(2026, 4, 11, 14, 5, 0, 0).toISOString() as IsoDateTime,
          now,
          "fr",
        ),
      ).toBe("aujourd’hui à 14:05");
    });
  });

  describe("Action details", () => {
    it("does not attribute external resolutions to the user", () => {
      const action = makeAction("external", {
        kind: "input",
        status: "resolved",
        resolvedBy: "external",
      });
      expect(actionKindLabel(action)).toBe("Input");
      expect(decisionHistoryLabel(action)).toBe("Resolved");
      expect(decisionHistoryLabel({ ...action, resolvedBy: "user" })).toBe("By you");
      expect(decisionHistoryLabel({ ...action, resolvedBy: "echo" })).toBe("By Echo");
    });

    it("shows a sent follow-up once, without implying it still needs input", () => {
      const message = "Update the release notes.";
      const action = makeAction("followup", {
        kind: "input",
        status: "resolved",
        resolvedBy: "echo",
        effect: {
          kind: "send_message",
          environmentId: "env" as EnvironmentId,
          threadId: "thread:project:one:two" as ThreadId,
          message,
        },
        summary: message,
        resolution: { note: message, rationale: "The public API changed." },
      });
      expect(actionKindLabel(action)).toBe("Follow-up");
      const excerpt = { ...action, summary: "Update the rele" };
      expect(actionDetailSummary(excerpt)).toBe(message);
      expect(actionDetailSummary({ ...excerpt, summary: "Review findings" })).toBe(
        "Review findings",
      );
      const gate = "\n\nPolicy gate: Ask first";
      expect(actionDetailSummary({ ...excerpt, summary: excerpt.summary + gate })).toBe(
        message + gate,
      );
      expect(formatActionResolution(action)).toEqual({
        headline: "Follow-up sent",
        rationale: "The public API changed.",
        answers: [],
      });
      const reopened = { ...action, status: "open" as const };
      expect(actionKindLabel(reopened)).toBe("Needs input");
      expect(formatActionResolution(reopened).headline).toBeNull();
    });

    it("keeps distinct notes and never shows an option ID when the choice is missing", () => {
      const action = makeAction("choice", {
        status: "resolved",
        resolvedBy: "user",
        resolution: { optionId: "removed", note: "Wait for QA." },
      });
      expect(formatActionResolution(action).headline).toBe("Wait for QA.");
      expect(
        formatActionResolution({ ...action, resolution: { optionId: "removed" } }).headline,
      ).toBe("Answered");
      expect(
        formatActionResolution({
          ...action,
          options: [{ id: "removed", label: "Wait" }],
        }).headline,
      ).toBe("Wait");
    });
  });

  it("keeps the selected exchange attached when two side-chat answers are identical", () => {
    const history = [
      { id: "one", answer: "Same" },
      { id: "two", answer: "Same" },
    ];
    expect(resolveAttachedExchangeId(history, "two", "Same")).toBe("two");
    expect(resolveAttachedExchangeId(history, "temporary", "Same")).toBe("one");
    expect(resolveAttachedExchangeId(history, "two", null)).toBeNull();
  });

  describe("formatResolvedAnswers", () => {
    it("uses a subject from the right environment and keeps the saved one after unload", () => {
      const action = makeAction("day", {
        environmentId: "personal" as EnvironmentId,
        threadId: "thread" as ThreadId,
        source: "t3_request",
        kind: "input",
        ask: "Guide · Which day?",
        steps: [{ id: "day", kind: "text", heading: "Question", question: "Which day?" }],
      });
      const first = { id: "thread", environmentId: "personal", title: "Guide review" };
      const second = { id: "thread", environmentId: "machine", title: "Glossary" };
      expect(actionTitleLookup([first, second])(action)).toBe("Guide review · Which day?");
      expect(actionTitleLookup([second])(action)).toBe("Guide · Which day?");
    });
    it("formats multi-step answers in step order with friendly confirm labels", () => {
      const action = makeAction("a_multi", {
        steps: [
          {
            id: "s_branch",
            kind: "value",
            heading: "Target branch",
            question: "Which branch?",
          },
          {
            id: "s_deploy",
            kind: "confirm",
            heading: "Deploy staging",
            question: "Deploy after merge?",
          },
          {
            id: "s_canary",
            kind: "confirm",
            heading: "Run canary",
            question: "Run canary?",
          },
        ],
        resolution: {
          answers: {
            s_canary: "no",
            s_branch: "release/v2",
            s_deploy: "yes",
            extra_key: "custom",
          },
        },
      });

      expect(formatResolvedAnswers(action)).toEqual([
        { id: "s_branch", heading: "Target branch", answer: "release/v2" },
        { id: "s_deploy", heading: "Deploy staging", answer: "Confirmed" },
        { id: "s_canary", heading: "Run canary", answer: "Declined" },
      ]);
    });

    it("returns an empty array when resolution.answers is absent", () => {
      expect(formatResolvedAnswers(makeAction("a_none"))).toEqual([]);
    });

    it("does not display legacy answers for secret steps, including in the extra-answer list", () => {
      const action = makeAction("a_secret", {
        steps: [{ id: "key", kind: "secret", heading: "Key", question: "Enter in thread" }],
        resolution: { answers: { key: "hidden", note: "done" } },
      });
      expect(formatResolvedAnswers(action)).toEqual([]);
      expect(
        formatResolvedAnswers({
          ...action,
          steps: [
            { id: "native", kind: "native", heading: "Worker question", question: "Open thread" },
          ],
        }),
      ).toEqual([]);
    });
  });

  describe("missing context fallback and save receipts", () => {
    it("renders a calm missing-context note only when an ordinary question has no context or evidence", () => {
      const bare = makeAction("legacy", {
        kind: "input",
        ask: "Which day?",
        summary: "",
        options: [
          { id: "mon", label: "Monday" },
          { id: "thu", label: "Thursday" },
        ],
      });
      expect(missingActionContextNote(bare, { canOpenThread: true, canAsk: true })).toContain(
        "Open the linked thread or use Ask first",
      );
      expect(missingActionContextNote(bare, { canOpenThread: true, canAsk: false })).toContain(
        "Open the linked thread before answering",
      );
      expect(missingActionContextNote(bare, { canOpenThread: false, canAsk: true })).toContain(
        "Use Ask first",
      );
      expect(missingActionContextNote(bare, { canOpenThread: false, canAsk: false })).toBe(
        "No extra context was included with this question.",
      );
      // Repeated summary stripped by actionSummaryContext also falls back cleanly.
      expect(
        missingActionContextNote(
          { ...bare, summary: "Which day?" },
          { canOpenThread: false, canAsk: true },
        ),
      ).toContain("No extra context was included");
      // Resolved pre-existing records get truthful historical wording.
      expect(
        missingActionContextNote(
          { ...bare, status: "resolved", resolvedBy: "user" },
          { canOpenThread: false, canAsk: false },
        ),
      ).toBe("No extra context was recorded with this decision.");

      // Never show fallback when context, evidence, step help, worker context, or system panels exist.
      expect(
        missingActionContextNote(
          { ...bare, summary: "Draft approved; team needs a target date." },
          { canOpenThread: true, canAsk: true },
        ),
      ).toBeNull();
      expect(
        missingActionContextNote(
          {
            ...bare,
            evidence: [
              {
                kind: "note",
                tone: "info",
                title: "Status",
                body: "Review complete.",
                provenance: { source: "orchestrator", readAt: bare.createdAt },
              },
            ],
          },
          { canOpenThread: true, canAsk: true },
        ),
      ).toBeNull();
      expect(
        missingActionContextNote(
          {
            ...bare,
            steps: [
              {
                id: "s1",
                kind: "choice",
                heading: "Date",
                question: "Which day?",
                help: "Team needs a date for the release plan.",
              },
            ],
          },
          { canOpenThread: true, canAsk: true },
        ),
      ).toBeNull();
      expect(
        missingActionContextNote(
          {
            ...bare,
            steps: [
              {
                id: "s1",
                kind: "choice",
                heading: "Date",
                question: "Which day?",
                workerContext: true,
              },
            ],
          },
          { canOpenThread: true, canAsk: true },
        ),
      ).toBeNull();
      // Native permission approvals stay faithful without extra fallback copy.
      expect(
        missingActionContextNote(
          makeAction("perm", {
            source: "t3_request",
            kind: "approval",
            summary: "",
            options: [{ id: "approve", label: "Approve" }],
          }),
          { canOpenThread: true, canAsk: false },
        ),
      ).toBeNull();
    });

    it("shows Answer saved without claiming unconfirmed delivery or publication", () => {
      const savedInput = makeAction("guide", {
        kind: "input",
        ask: "When should the team publish the guide?",
        status: "resolved",
        resolvedBy: "user",
      });
      expect(actionSavedToast(savedInput, savedInput.ask, null)).toEqual({
        title: "Answer saved",
        description: savedInput.ask,
        type: "success",
      });
      expect(
        actionSavedToast({ ...savedInput, deliveryId: "del_1" }, savedInput.ask, null),
      ).toEqual({
        title: "Answer saved",
        description: "Echo is tracking delivery to the worker.",
      });
      expect(actionSavedToast({ ...savedInput, kind: "approval" }, savedInput.ask, null)).toEqual({
        title: "Decision recorded",
        description: savedInput.ask,
        type: "success",
      });
      const reportNotice = {
        title: "Answer saved · No follow-ups stopped",
        description: "Manage pending items in Actions → By you.",
        type: "success" as const,
      };
      expect(actionSavedToast(savedInput, savedInput.ask, reportNotice)).toBe(reportNotice);
    });
  });

  describe("truncateMarkdownSafely", () => {
    it("returns short markdown unchanged", () => {
      const text = "Short **excerpt** with `code`.";
      expect(truncateMarkdownSafely(text, 200)).toEqual({ text, truncated: false });
    });

    it("closes an unclosed fenced code block when truncating inside it", () => {
      const md = [
        "Intro paragraph",
        "```ts",
        "const alpha = 1;",
        "const beta = 2;",
        "const gamma = 3;",
        "```",
        "Outro paragraph",
      ].join("\n");

      const result = truncateMarkdownSafely(md, 48);
      expect(result.truncated).toBe(true);
      const fences = result.text.match(/```/g) ?? [];
      expect(fences.length % 2).toBe(0);
    });

    it("drops a dangling opening fence that falls right at the cutoff", () => {
      const md = "Summary line\n```ts\nconst veryLongLine = 'hello world';\n```";
      const result = truncateMarkdownSafely(md, 20);
      expect(result.truncated).toBe(true);
      expect(result.text).not.toContain("```");
    });
  });

  it("formats multi-step saved answers by question label instead of repeated Question headings", () => {
    const resolved = makeAction("guide-saved", {
      source: "t3_request",
      kind: "input",
      status: "resolved",
      resolvedBy: "user",
      steps: [
        {
          id: "examples",
          kind: "choice",
          heading: "Question",
          question: "Include guide examples?",
          choices: [
            { label: "Yes", value: "opt_yes" },
            { label: "No", value: "opt_no" },
          ],
        },
        {
          id: "preview",
          kind: "choice",
          heading: "Question",
          question: "Share a preview?",
          choices: [
            { label: "Yes", value: "prev_yes" },
            { label: "No", value: "prev_no" },
          ],
        },
        {
          id: "token",
          kind: "secret",
          heading: "Question",
          question: "Enter secret token",
        },
      ],
      resolution: {
        answers: {
          examples: "opt_yes",
          preview: "prev_no",
          token: "hidden-secret",
        },
      },
    });

    expect(formatResolvedAnswers(resolved)).toEqual([
      { id: "examples", heading: "Include guide examples?", answer: "Yes" },
      { id: "preview", heading: "Share a preview?", answer: "No" },
    ]);
  });
});
