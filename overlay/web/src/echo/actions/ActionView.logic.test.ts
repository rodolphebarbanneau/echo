import { describe, expect, it } from "vite-plus/test";
import type {
  Action,
  ActionId,
  EnvironmentId,
  GoalId,
  IsoDateTime,
  ProjectId,
  ThreadId,
} from "@echo/contracts";
import {
  acceptsActionReply,
  actionDecision,
  canAskAboutDecision,
  describeActionEffect,
  canReopenAction,
  canBeginAction,
  actionKindBadgeVariant,
  actionKindLabel,
  actionDetailSummary,
  actionKindPillClass,
  buildSnoozePresets,
  decisionHistoryLabel,
  formatActionResolution,
  formatResolvedAnswers,
  formatSnoozedUntilLabel,
  getAdjacentActionId,
  getNextActionAfterRemoval,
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

describe("ActionView.logic", () => {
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
    expect(canBeginAction(makeAction("different"), pending, false)).toBe(false);
    expect(canBeginAction({ ...pending, payloadDigest: "changed" }, pending, false)).toBe(false);
    for (const status of ["resolved", "expired", "snoozed", "dismissed"] as const) {
      expect(canBeginAction({ ...pending, status }, pending, false)).toBe(false);
    }
    expect(canBeginAction(undefined, pending, false)).toBe(false);
  });

  describe("explicit decisions", () => {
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
        { id: "extra_key", heading: "extra_key", answer: "custom" },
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
      expect(formatResolvedAnswers(action)).toEqual([
        { id: "note", heading: "note", answer: "done" },
      ]);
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
});
