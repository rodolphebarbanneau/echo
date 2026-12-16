import { managedThreadKey } from "@echo/client/sync";
import { describe, expect, it } from "vite-plus/test";
import type {
  ActivityEntry,
  ActivityId,
  SpaceId,
  EnvironmentId,
  Goal,
  GoalCheck,
  GoalCheckId,
  GoalId,
  IsoDateTime,
  ProjectId,
  WakeId,
  WakeRecord,
} from "@echo/contracts";
import {
  activityBadgeVariant,
  activityLabel,
  buildThreadStatusMap,
  buildVerifierConfigDraft,
  deriveGoalLoopRuns,
  describeGoalLoop,
  findSpaceGoal,
  formatActivityBreakdown,
  formatLoopScheduleLabel,
  formatVerifierSummary,
  goalDeadline,
  humanizeGoalWakeReason,
  latestVerifiedTimestamp,
  validateCronExpression,
} from "./GoalView.logic";

const ENV_ID = "env_1" as EnvironmentId;
const PROJECT_ID = "t3proj_1" as ProjectId;
const SPACE_ID = "proj_1" as SpaceId;

function makeGoal(overrides: Partial<Goal> = {}): Goal {
  return {
    id: "goal_1" as GoalId,
    spaceId: SPACE_ID,
    title: "Ship checkout v1",
    dueAt: null,
    closeMode: "all_checks",
    status: "active",
    loopEnabled: true,
    loopSchedule: "0 * * * *",
    createdAt: "2026-05-01T09:00:00.000Z" as IsoDateTime,
    achievedAt: null,
    ...overrides,
  };
}

function makeCheck(id: string, overrides: Partial<GoalCheck> = {}): GoalCheck {
  return {
    id: id as GoalCheckId,
    goalId: "goal_1" as GoalId,
    text: `Check ${id}`,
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
    ...overrides,
  };
}

describe("GoalView.logic", () => {
  it("only credits a new verification when this probe actually passed", () => {
    const goal = makeGoal();
    const check = makeCheck("examples", { met: true, proofKind: "attestation" });
    const probe = (detail: ActivityEntry["detail"]) =>
      deriveGoalLoopRuns({
        goal,
        checks: [check],
        wakes: [],
        recentActivity: [
          {
            id: "verification" as ActivityId,
            at: goal.createdAt,
            actor: "system:check_verifier",
            verb: "check.updated",
            subjectType: "check",
            subjectId: check.id,
            detail: {
              caller: "verifier",
              met: true,
              previousMet: true,
              proofKind: "attestation",
              ...detail,
            },
          },
        ],
      })[0]!;
    const failed = probe({ verificationOutcome: "failed", verificationFailed: true });
    expect(failed).toMatchObject({
      event: "Verification failed",
      tone: "warning",
      result: "Failed",
    });
    expect(failed.impact).toContain("attestation");
    expect(probe({ verificationOutcome: "inconclusive", proofKind: "verifier" })).toMatchObject({
      tone: "warning",
      result: "No verdict",
    });
    expect(probe({ verified: true })).toMatchObject({ tone: "neutral", result: "Outcome unknown" });
    expect(probe({ verificationOutcome: "passed", previousMet: false, met: false })).toMatchObject({
      tone: "info",
      result: "Awaiting review",
    });
    expect(probe({ verificationOutcome: "passed" })).toMatchObject({
      tone: "success",
      event: "Verification confirmed",
    });
  });

  it("keeps check removal history without offering a dead jump, then restores the jump after Undo", () => {
    const goal = makeGoal();
    const check = makeCheck("examples");
    const events = (status: GoalCheck["status"], verb: string) =>
      deriveGoalLoopRuns({
        goal,
        spaceGoals: new Map([[goal.id, goal]]).values(),
        checks: [{ ...check, status }],
        wakes: [],
        recentActivity: [
          {
            id: "change" as ActivityId,
            at: goal.createdAt,
            actor: "user:reviewer",
            verb,
            subjectType: "check",
            subjectId: check.id,
            detail: { goalId: goal.id },
          },
        ],
      });
    const [removed] = events("removed", "check.removed");
    expect(removed).toMatchObject({ event: "Check removed", checkText: check.text });
    expect(removed?.checkId).toBeUndefined();
    expect(events("active", "check.restored")[0]).toMatchObject({
      event: "Check restored",
      checkId: check.id,
    });
  });

  it("only opens a bookmarked goal inside its own Space", () => {
    const goal = makeGoal();
    const goals = new Map([[goal.id, goal]]);
    expect(findSpaceGoal(goals, SPACE_ID, goal.id)).toBe(goal);
    expect(findSpaceGoal(goals, "other" as SpaceId, goal.id)).toBeNull();
    expect(findSpaceGoal(goals, SPACE_ID, "missing" as GoalId)).toBeNull();
  });

  describe("validateCronExpression", () => {
    it("accepts valid 5-field cron expressions and provides human summaries", () => {
      expect(validateCronExpression("0 * * * *")).toEqual({
        ok: true,
        normalized: "0 * * * *",
        summary: "Every hour",
      });
      expect(validateCronExpression("*/15 * * * *")).toEqual({
        ok: true,
        normalized: "*/15 * * * *",
        summary: "Every 15 minutes",
      });
      expect(validateCronExpression("0 */4 * * *")).toEqual({
        ok: true,
        normalized: "0 */4 * * *",
        summary: "Every 4 hours",
      });
      expect(validateCronExpression("0 9 * * 1-5")).toEqual({
        ok: true,
        normalized: "0 9 * * 1-5",
        summary: "Weekdays 09:00",
      });
      expect(validateCronExpression("30 8 * * *")).toEqual({
        ok: true,
        normalized: "30 8 * * *",
        summary: "Daily at 08:30",
      });
      expect(validateCronExpression("0 10 * * 1")).toEqual({
        ok: true,
        normalized: "0 10 * * 1",
        summary: "Every Monday at 10:00",
      });
      expect(validateCronExpression("  15   */2  1-15  1,6  0,7 ")).toEqual({
        ok: true,
        normalized: "15 */2 1-15 1,6 0,7",
        summary: "Cron: 15 */2 1-15 1,6 0,7",
      });
    });

    it("rejects empty strings, wrong field counts, out-of-range values, and bad ranges/steps", () => {
      expect(validateCronExpression("").ok).toBe(false);
      expect(validateCronExpression("0 * * *").ok).toBe(false);
      expect(validateCronExpression("0 * * * * *").ok).toBe(false);
      expect(validateCronExpression("60 * * * *").ok).toBe(false);
      expect(validateCronExpression("* 24 * * *").ok).toBe(false);
      expect(validateCronExpression("* * 0 * *").ok).toBe(false);
      expect(validateCronExpression("* * * 13 *").ok).toBe(false);
      expect(validateCronExpression("* * * * 8").ok).toBe(false);
      expect(validateCronExpression("*/0 * * * *").ok).toBe(false);
      expect(validateCronExpression("10-5 * * * *").ok).toBe(false);
      expect(validateCronExpression("abc * * * *").ok).toBe(false);
    });
  });

  it("only calls an enabled loop active while the goal can run", () => {
    const schedule = { loopSchedule: "0 * * * *", loopEnabled: true };
    const active = describeGoalLoop({ ...schedule, status: "active" });
    expect(active.active).toBe(true);
    expect(active.description).toContain("Every hour");
    expect(describeGoalLoop({ ...schedule, status: "paused" })).toMatchObject({
      active: false,
      title: "Loop is paused",
    });
    expect(describeGoalLoop({ ...schedule, status: "achieved" }).active).toBe(false);
    expect(describeGoalLoop({ ...schedule, status: "active", loopEnabled: false })).toMatchObject({
      active: false,
      title: "Loop is off",
    });
  });

  describe("formatLoopScheduleLabel", () => {
    it("formats null, presets, and custom cron expressions cleanly", () => {
      expect(formatLoopScheduleLabel(null)).toBe("On events only");
      expect(formatLoopScheduleLabel("   ")).toBe("On events only");
      expect(formatLoopScheduleLabel("0 * * * *")).toBe("Every hour");
      expect(formatLoopScheduleLabel("0 */4 * * *")).toBe("Every 4 hours");
      expect(formatLoopScheduleLabel("*/30 * * * *")).toBe("Every 30 minutes");
      expect(formatLoopScheduleLabel("0 8 * * *")).toBe("Daily at 08:00");
    });
  });

  describe("activity labels, badge variants, thread status map, and breakdowns", () => {
    it("maps check activities to concise human labels and semantic badge variants", () => {
      expect(activityLabel("met")).toBe("Met");
      expect(activityLabel("working")).toBe("Work under way");
      expect(activityLabel("waiting_you")).toBe("Waits on you");
      expect(activityLabel("finished_unproven")).toBe("A linked run ended");
      expect(activityLabel("stopped")).toBe("Stopped");
      expect(activityLabel("open")).toBe("Not yet");

      expect(activityBadgeVariant("met")).toBe("success");
      expect(activityBadgeVariant("working")).toBe("info");
      expect(activityBadgeVariant("waiting_you")).toBe("warning");
      expect(activityBadgeVariant("stopped")).toBe("error");
      expect(activityBadgeVariant("open")).toBe("secondary");
    });

    it("derives thread statuses from shell runtime and pending flags", () => {
      const map = buildThreadStatusMap([
        { environmentId: "e1", id: "t_wait", hasPendingApprovals: true },
        { environmentId: "e1", id: "t_work", runtime: { status: "running" } },
        { environmentId: "e1", id: "t_fail", latestRun: { status: "failed" } },
        {
          environmentId: "e1",
          id: "t_done",
          latestRun: { status: "completed", completedAt: "2026-05-11T10:00:00.000Z" },
        },
        { environmentId: "e1", id: "t_idle" },
        { environmentId: "a:b", id: "c", runtime: { status: "running" } },
        { environmentId: "a", id: "b:c" },
      ]);

      expect(map.get(managedThreadKey("e1", "t_wait"))).toBe("waiting");
      expect(map.get(managedThreadKey("e1", "t_work"))).toBe("working");
      expect(map.get(managedThreadKey("e1", "t_fail"))).toBe("failed");
      expect(map.get(managedThreadKey("e1", "t_done"))).toBe("done");
      expect(map.get(managedThreadKey("e1", "t_idle"))).toBe("idle");
      expect(map.get(managedThreadKey("a:b", "c"))).toBe("working");
      expect(map.get(managedThreadKey("a", "b:c"))).toBe("idle");
    });

    it("formats activity breakdowns for empty, all-met, and mixed check states", () => {
      expect(formatActivityBreakdown([])).toEqual({ label: "No checks yet", allMet: false });
      expect(formatActivityBreakdown(["met", "met"])).toEqual({
        label: "All checks met",
        allMet: true,
      });
      expect(formatActivityBreakdown(["met", "waiting_you", "working", "open"])).toEqual({
        label: "1 waiting on you · 1 under way · 1 not yet",
        allMet: false,
      });
    });
  });

  describe("verifier summaries and config drafts", () => {
    it("formats human-readable summaries for every verifier kind", () => {
      expect(formatVerifierSummary({ kind: "none" })).toBeNull();
      expect(
        formatVerifierSummary({
          kind: "pr_merged",
          environmentId: ENV_ID,
          projectId: PROJECT_ID,
          pullRequestNumber: 42,
          repository: "acme/echo",
        }),
      ).toBe("PR #42 merged (acme/echo)");
      expect(
        formatVerifierSummary({
          kind: "ci_green",
          environmentId: ENV_ID,
          projectId: PROJECT_ID,
          branch: "main",
        }),
      ).toBe("CI green · main");
      expect(
        formatVerifierSummary({
          kind: "file_exists",
          environmentId: ENV_ID,
          projectId: PROJECT_ID,
          relativePath: "docs/release.md",
        }),
      ).toBe("File: docs/release.md");
      expect(
        formatVerifierSummary({
          kind: "command",
          mode: "shell",
          environmentId: ENV_ID,
          projectId: PROJECT_ID,
          command: "pnpm test",
          timeoutMs: 30_000,
        }),
      ).toBe("Shell · pnpm test");
    });

    it("validates and constructs verifier config drafts with timeout clamping", () => {
      const base = {
        environmentId: ENV_ID,
        projectId: PROJECT_ID,
        pullRequestNumber: "",
        branch: "",
        repository: "",
        relativePath: "",
        commandMode: "shell" as const,
        executable: "",
        args: [],
        command: "",
        timeoutMs: 30_000,
      };

      expect(buildVerifierConfigDraft({ ...base, kind: "none", environmentId: null })).toEqual({
        ok: true,
        config: { kind: "none" },
      });

      expect(buildVerifierConfigDraft({ ...base, kind: "pr_merged", environmentId: null }).ok).toBe(
        false,
      );
      expect(
        buildVerifierConfigDraft({ ...base, kind: "pr_merged", pullRequestNumber: "0" }).ok,
      ).toBe(false);
      expect(
        buildVerifierConfigDraft({ ...base, kind: "pr_merged", pullRequestNumber: "144" }),
      ).toEqual({
        ok: true,
        config: {
          kind: "pr_merged",
          environmentId: ENV_ID,
          projectId: PROJECT_ID,
          pullRequestNumber: 144,
        },
      });

      for (const kind of ["pr_merged", "ci_green"] as const) {
        for (const pullRequestNumber of ["42abc", "3.5", "1e2", "9007199254740993"]) {
          expect(buildVerifierConfigDraft({ ...base, kind, pullRequestNumber }).ok).toBe(false);
        }
        expect(
          buildVerifierConfigDraft({ ...base, kind, pullRequestNumber: " 42 " }),
        ).toMatchObject({
          ok: true,
          config: { pullRequestNumber: 42 },
        });
      }
      expect(
        buildVerifierConfigDraft({ ...base, kind: "ci_green", pullRequestNumber: "" }).ok,
      ).toBe(true);
      expect(buildVerifierConfigDraft({ ...base, kind: "file_exists" }).ok).toBe(false);
      const direct = { ...base, kind: "command", commandMode: "exec", command: "ignored" } as const;
      expect(buildVerifierConfigDraft(direct).ok).toBe(false);
      const args = ["-e", 'console.log("hi")', "", " padded ", "&&"];
      expect(
        buildVerifierConfigDraft({
          ...direct,
          executable: "node",
          args: args.map((value, id) => ({ id, value })),
        }),
      ).toEqual({
        ok: true,
        config: {
          kind: "command",
          mode: "exec",
          executable: "node",
          args,
          environmentId: ENV_ID,
          projectId: PROJECT_ID,
          timeoutMs: 30_000,
        },
      });
      expect(
        buildVerifierConfigDraft({
          ...base,
          kind: "command",
          command: "pnpm test",
          timeoutMs: 999_999,
        }),
      ).toEqual({
        ok: true,
        config: {
          kind: "command",
          mode: "shell",
          environmentId: ENV_ID,
          projectId: PROJECT_ID,
          command: "pnpm test",
          timeoutMs: 300_000,
        },
      });
    });
  });

  describe("date conversions, latest verified timestamp, and loop run derivation", () => {
    it("keeps the selected local day at 17:00 across seasonal clock changes", () => {
      for (const [month, day] of [
        [2, 8],
        [2, 29],
        [9, 25],
        [10, 1],
        [11, 31],
      ] as const) {
        const selected = new Date(2026, month, day, 0, 0, 0);
        expect(goalDeadline(selected, null)).toBe(new Date(2026, month, day, 17).toISOString());
        expect(selected.getHours()).toBe(0);
      }
    });

    it("preserves an existing deadline when its local calendar day is reselected", () => {
      const current = new Date(2026, 11, 31, 23, 45).toISOString() as IsoDateTime;
      expect(goalDeadline(new Date(2026, 11, 31), current)).toBe(current);
      expect(goalDeadline(new Date(2027, 0, 1), current)).toBe(
        new Date(2027, 0, 1, 17).toISOString(),
      );
    });

    it("finds the latest verification timestamp across checks", () => {
      expect(latestVerifiedTimestamp([])).toBeNull();
      const checks = [
        makeCheck("c1", { lastVerifiedAt: "2026-05-11T09:00:00.000Z" as IsoDateTime }),
        makeCheck("c2", { lastVerifiedAt: "2026-05-11T12:30:00.000Z" as IsoDateTime }),
        makeCheck("c3", { lastVerifiedAt: null }),
      ];
      expect(latestVerifiedTimestamp(checks)).toBe("2026-05-11T12:30:00.000Z");
    });

    it("derives newest-first goal loop runs from matching wakes and activity", () => {
      const goal = makeGoal();
      const checks = [makeCheck("chk_1", { text: "CI green on main" })];
      const wakes: ReadonlyArray<WakeRecord> = [
        {
          id: "w1" as WakeId,
          spaceId: SPACE_ID,
          reason: 'goal_loop_schedule: goal "Ship checkout v1" has 1 unmet check(s)',
          eventIds: [],
          status: "settled",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 2,
          createdAt: "2026-05-11T10:00:00.000Z" as IsoDateTime,
          settledAt: "2026-05-11T10:01:00.000Z" as IsoDateTime,
        },
        {
          id: "w_other" as WakeId,
          spaceId: "proj_other" as SpaceId,
          reason: "goal_loop_schedule: unrelated space",
          eventIds: [],
          status: "settled",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 1,
          createdAt: "2026-05-11T11:00:00.000Z" as IsoDateTime,
          settledAt: "2026-05-11T11:01:00.000Z" as IsoDateTime,
        },
      ];
      const recentActivity: ReadonlyArray<ActivityEntry> = [
        {
          id: "a1" as ActivityId,
          at: "2026-05-11T10:05:00.000Z" as IsoDateTime,
          actor: "user:1",
          verb: "check.met",
          subjectType: "check",
          subjectId: "chk_1",
          detail: {},
        },
        {
          id: "a2" as ActivityId,
          at: "2026-05-11T09:00:00.000Z" as IsoDateTime,
          actor: "user:1",
          verb: "goal.created",
          subjectType: "goal",
          subjectId: goal.id,
          detail: {},
        },
      ];

      const runs = deriveGoalLoopRuns({ goal, checks, wakes, recentActivity });
      expect(runs.map((r) => r.id)).toEqual(["act:a1", "wake:w1", "act:a2"]);
      expect(runs[0]!.text).toBe('Check met: "CI green on main"');
      expect(runs[0]!.tone).toBe("success");
      expect(runs[0]!.result).toBe("Met");
      expect(runs[1]!.text).toBe("Scheduled loop run · 1 unmet check");
      expect(runs[1]!.tone).toBe("neutral");
      expect(runs[1]!.result).toBe("Outcome unknown");
      expect(runs[2]!.text).toBe("Goal created");
      expect(runs[2]!.category).toBe("goal_edit");
    });

    it("humanizes raw wake reasons and never dumps raw goal_loop prefixes", () => {
      expect(humanizeGoalWakeReason("goal_loop:manual_trigger:goal_1")).toBe("Manual loop run");
      expect(
        humanizeGoalWakeReason('goal_loop_manual: run requested for goal "Ship checkout v1"'),
      ).toBe("Manual loop run");
      expect(humanizeGoalWakeReason("goal_updated:goal_1")).toBe("Re-evaluated after goal update");
      expect(
        humanizeGoalWakeReason(
          'goal_updated:goal_1: goal "Ship checkout v1" has 2 unmet check(s) with no active worker',
        ),
      ).toBe("Re-evaluated after goal update · 2 unmet checks");
      expect(humanizeGoalWakeReason("check_changed:chk_1")).toBe("Re-evaluated after check update");
      expect(
        humanizeGoalWakeReason("New Goal [goal_1]. Inspect its checks.\ncheck_created:chk_1"),
      ).toBe("New Goal ready to plan");
      expect(humanizeGoalWakeReason("check_created:chk_1")).toBe("Re-evaluated after check update");
      expect(humanizeGoalWakeReason("Action [act_1] was answered.")).toBe("You answered an Action");
      expect(humanizeGoalWakeReason("follow_through:goal_1")).toBe(
        "Checking the next step for your Goal",
      );
      expect(
        humanizeGoalWakeReason('goal_loop_schedule: goal "Ship checkout v1" has 1 unmet check(s)'),
      ).toBe("Scheduled loop run · 1 unmet check");
    });

    it("isolates loop timeline strictly to this goal and its checks within the same space", () => {
      const goal = makeGoal({ id: "goal_1" as GoalId, title: "Ship checkout v1" });
      const checks = [makeCheck("chk_1", { text: "CI green on main" })];
      const wakes: ReadonlyArray<WakeRecord> = [
        {
          id: "w_manual_this" as WakeId,
          spaceId: SPACE_ID,
          reason: "goal_loop:manual_trigger:goal_1",
          eventIds: [],
          status: "settled",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 1,
          createdAt: "2026-05-11T10:00:00.000Z" as IsoDateTime,
          settledAt: "2026-05-11T10:01:00.000Z" as IsoDateTime,
        },
        {
          id: "w_check_this" as WakeId,
          spaceId: SPACE_ID,
          reason: "check_changed:chk_1",
          eventIds: [],
          status: "settled",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 1,
          createdAt: "2026-05-11T10:02:00.000Z" as IsoDateTime,
          settledAt: "2026-05-11T10:03:00.000Z" as IsoDateTime,
        },
        {
          id: "w_sibling_by_id" as WakeId,
          spaceId: SPACE_ID,
          reason: "goal_loop:manual_trigger:goal_10",
          eventIds: [],
          status: "settled",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 1,
          createdAt: "2026-05-11T10:04:00.000Z" as IsoDateTime,
          settledAt: "2026-05-11T10:05:00.000Z" as IsoDateTime,
        },
        {
          id: "w_sibling_by_title" as WakeId,
          spaceId: SPACE_ID,
          reason: 'goal_loop_schedule: goal "Migrate auth" has 3 unmet check(s)',
          eventIds: [],
          status: "settled",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 1,
          createdAt: "2026-05-11T10:06:00.000Z" as IsoDateTime,
          settledAt: "2026-05-11T10:07:00.000Z" as IsoDateTime,
        },
        {
          id: "w_sibling_cross_trigger" as WakeId,
          spaceId: SPACE_ID,
          reason: 'goal_updated:goal_1: goal "Migrate auth" has 2 unmet check(s)',
          eventIds: [],
          status: "settled",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 1,
          createdAt: "2026-05-11T10:08:00.000Z" as IsoDateTime,
          settledAt: "2026-05-11T10:09:00.000Z" as IsoDateTime,
        },
        {
          id: "w_generic_loop" as WakeId,
          spaceId: SPACE_ID,
          reason: "goal_loop: background check",
          eventIds: [],
          status: "settled",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 1,
          createdAt: "2026-05-11T10:10:00.000Z" as IsoDateTime,
          settledAt: "2026-05-11T10:11:00.000Z" as IsoDateTime,
        },
      ];

      const runs = deriveGoalLoopRuns({ goal, checks, wakes, recentActivity: [] });
      expect(runs.map((r) => r.id)).toEqual(["wake:w_check_this", "wake:w_manual_this"]);
      expect(runs.map((r) => r.text)).toEqual([
        "Re-evaluated after check update",
        "Manual loop run",
      ]);
    });

    it("keeps manual loop runs on the intended Goal with duplicate titles and after rename (#30)", () => {
      const glossaryGoal = makeGoal({
        id: "goal_glossary" as GoalId,
        title: "Review the guide",
      });
      const examplesGoal = makeGoal({
        id: "goal_examples" as GoalId,
        title: "Review the guide",
      });
      const glossaryChecks = [
        makeCheck("chk_glossary", { goalId: glossaryGoal.id, text: "Glossary" }),
      ];
      const examplesChecks = [
        makeCheck("chk_examples", { goalId: examplesGoal.id, text: "Examples" }),
      ];

      // Test both alpha-16 server format (explicit target + quoted title) and canonical format.
      for (const reason of [
        'goal_loop_manual: Goal [goal_glossary] run requested for goal "Review the guide"',
        'goal_loop_manual: Goal [goal_glossary] "Review the guide"',
      ]) {
        const wakes: ReadonlyArray<WakeRecord> = [
          {
            id: "w_manual" as WakeId,
            spaceId: SPACE_ID,
            reason,
            eventIds: [],
            status: "settled",
            orchestratorThreadId: null,
            runId: null,
            toolCalls: 1,
            createdAt: "2026-05-11T10:00:00.000Z" as IsoDateTime,
            settledAt: "2026-05-11T10:01:00.000Z" as IsoDateTime,
          },
        ];

        const beforeGlossary = deriveGoalLoopRuns({
          goal: glossaryGoal,
          checks: glossaryChecks,
          wakes,
          recentActivity: [],
          spaceGoals: [glossaryGoal, examplesGoal],
        });
        const beforeExamples = deriveGoalLoopRuns({
          goal: examplesGoal,
          checks: examplesChecks,
          wakes,
          recentActivity: [],
          spaceGoals: [glossaryGoal, examplesGoal],
        });
        expect(beforeGlossary).toHaveLength(1);
        expect(beforeGlossary[0]!.attribution).toBe("attributed");
        expect(beforeGlossary[0]!.text).toBe("Manual loop run");
        expect(beforeExamples).toHaveLength(0);

        const renamedGlossary = { ...glossaryGoal, title: "Review the glossary" };
        const afterGlossary = deriveGoalLoopRuns({
          goal: renamedGlossary,
          checks: glossaryChecks,
          wakes,
          recentActivity: [],
          spaceGoals: [renamedGlossary, examplesGoal],
        });
        const afterExamples = deriveGoalLoopRuns({
          goal: examplesGoal,
          checks: examplesChecks,
          wakes,
          recentActivity: [],
          spaceGoals: [renamedGlossary, examplesGoal],
        });
        expect(afterGlossary).toHaveLength(1);
        expect(afterGlossary[0]!.attribution).toBe("attributed");
        expect(afterExamples).toHaveLength(0);
      }
    });

    it("prevents quotes, long titles, case changes, title prefixes, and bracket injection from redirecting targeted runs (#30)", () => {
      const targetGoal = makeGoal({
        id: "goal_target" as GoalId,
        title: `Review "the" guide ${"x".repeat(200)}`,
      });
      const prefixSibling = makeGoal({
        id: "goal_prefix" as GoalId,
        title: "Review the guide",
      });
      const renamedTarget = { ...targetGoal, title: "REVIEW THE GUIDE V2" };

      const wakes: ReadonlyArray<WakeRecord> = [
        {
          id: "w_quotes" as WakeId,
          spaceId: SPACE_ID,
          reason:
            'goal_loop_manual: Goal [goal_target] run requested for goal "Review "the" guide Goal [goal_prefix]"',
          eventIds: [],
          status: "settled",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 1,
          createdAt: "2026-05-11T10:00:00.000Z" as IsoDateTime,
          settledAt: "2026-05-11T10:01:00.000Z" as IsoDateTime,
        },
        {
          id: "w_legacy_prefix" as WakeId,
          spaceId: SPACE_ID,
          reason: 'goal_loop_manual: run requested for goal "Review the guide"',
          eventIds: [],
          status: "settled",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 1,
          createdAt: "2026-05-11T10:02:00.000Z" as IsoDateTime,
          settledAt: "2026-05-11T10:03:00.000Z" as IsoDateTime,
        },
      ];

      const targetRuns = deriveGoalLoopRuns({
        goal: renamedTarget,
        checks: [],
        wakes,
        recentActivity: [],
        spaceGoals: [renamedTarget, prefixSibling],
      });
      const prefixRuns = deriveGoalLoopRuns({
        goal: prefixSibling,
        checks: [],
        wakes,
        recentActivity: [],
        spaceGoals: [renamedTarget, prefixSibling],
      });

      expect(targetRuns.map((r) => r.id)).toEqual(["wake:w_quotes"]);
      expect(prefixRuns.map((r) => r.id)).toEqual(["wake:w_legacy_prefix"]);
    });

    it("distinguishes trigger metadata from targeted Goals, counts batched Goals once, and labels ambiguous legacy records unattributed (#30)", () => {
      const glossaryGoal = makeGoal({
        id: "goal_glossary" as GoalId,
        title: "Review the guide",
      });
      const examplesGoal = makeGoal({
        id: "goal_examples" as GoalId,
        title: "Review the guide",
      });
      const thirdGoal = makeGoal({
        id: "goal_other" as GoalId,
        title: "Other work",
      });
      const glossaryChecks = [
        makeCheck("chk_glossary", { goalId: glossaryGoal.id, text: "Glossary" }),
      ];
      const examplesChecks = [
        makeCheck("chk_examples", { goalId: examplesGoal.id, text: "Examples" }),
      ];
      const allGoals = [glossaryGoal, examplesGoal, thirdGoal];

      const wakes: ReadonlyArray<WakeRecord> = [
        // Batched schedule targets both glossary and examples (each counted once with its own idle count).
        {
          id: "w_batch" as WakeId,
          spaceId: SPACE_ID,
          reason:
            'goal_loop_schedule: Goal [goal_glossary] "Review the guide" (1 idle), Goal [goal_examples] "Review the guide" (3 idle)',
          eventIds: [],
          status: "settled",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 1,
          createdAt: "2026-05-11T10:00:00.000Z" as IsoDateTime,
          settledAt: "2026-05-11T10:01:00.000Z" as IsoDateTime,
        },
        // Trigger mentions glossaryGoal and chk_glossary, but targets ONLY examplesGoal.
        {
          id: "w_cross_goal_trigger" as WakeId,
          spaceId: SPACE_ID,
          reason: 'goal_updated:goal_glossary: Goal [goal_examples] "Review the guide" (2 idle)',
          eventIds: [],
          status: "settled",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 1,
          createdAt: "2026-05-11T10:02:00.000Z" as IsoDateTime,
          settledAt: "2026-05-11T10:03:00.000Z" as IsoDateTime,
        },
        {
          id: "w_cross_check_trigger" as WakeId,
          spaceId: SPACE_ID,
          reason: 'check_changed:chk_glossary: Goal [goal_examples] "Review the guide" (1 idle)',
          eventIds: [],
          status: "settled",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 1,
          createdAt: "2026-05-11T10:04:00.000Z" as IsoDateTime,
          settledAt: "2026-05-11T10:05:00.000Z" as IsoDateTime,
        },
        // Coalesced wake mentioning glossaryGoal twice must count it once.
        {
          id: "w_coalesced_same" as WakeId,
          spaceId: SPACE_ID,
          reason:
            'goal_loop_manual: Goal [goal_glossary] "Review the guide"; goal_loop_schedule: Goal [goal_glossary] "Review the guide" (1 idle)',
          eventIds: [],
          status: "settled",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 1,
          createdAt: "2026-05-11T10:06:00.000Z" as IsoDateTime,
          settledAt: "2026-05-11T10:07:00.000Z" as IsoDateTime,
        },
        // Ambiguous legacy title-only wake with no Goal ID when two Goals share the title.
        {
          id: "w_ambiguous_legacy" as WakeId,
          spaceId: SPACE_ID,
          reason: 'goal_loop_manual: run requested for goal "Review the guide"',
          eventIds: [],
          status: "settled",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 1,
          createdAt: "2026-05-11T10:08:00.000Z" as IsoDateTime,
          settledAt: "2026-05-11T10:09:00.000Z" as IsoDateTime,
        },
        // Root and other-Space wakes must be excluded even if they contain the Goal ID.
        {
          id: "w_other_space" as WakeId,
          spaceId: "proj_other" as SpaceId,
          reason: 'goal_loop_manual: Goal [goal_glossary] "Review the guide"',
          eventIds: [],
          status: "settled",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 1,
          createdAt: "2026-05-11T10:10:00.000Z" as IsoDateTime,
          settledAt: "2026-05-11T10:11:00.000Z" as IsoDateTime,
        },
        {
          id: "w_root" as WakeId,
          spaceId: null,
          reason: 'goal_loop_manual: Goal [goal_glossary] "Review the guide"',
          eventIds: [],
          status: "settled",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 1,
          createdAt: "2026-05-11T10:12:00.000Z" as IsoDateTime,
          settledAt: "2026-05-11T10:13:00.000Z" as IsoDateTime,
        },
      ];

      const glossaryRuns = deriveGoalLoopRuns({
        goal: glossaryGoal,
        checks: glossaryChecks,
        wakes,
        recentActivity: [],
        spaceGoals: allGoals,
      });
      const examplesRuns = deriveGoalLoopRuns({
        goal: examplesGoal,
        checks: examplesChecks,
        wakes,
        recentActivity: [],
        spaceGoals: allGoals,
      });
      const thirdRuns = deriveGoalLoopRuns({
        goal: thirdGoal,
        checks: [],
        wakes,
        recentActivity: [],
        spaceGoals: allGoals,
      });

      expect(glossaryRuns.map((r) => r.id)).toEqual([
        "wake:w_ambiguous_legacy",
        "wake:w_coalesced_same",
        "wake:w_batch",
      ]);
      expect(glossaryRuns[0]!.attribution).toBe("unattributed");
      expect(glossaryRuns[0]!.result).toBe("Unattributed");
      expect(glossaryRuns[0]!.tone).toBe("neutral");
      expect(glossaryRuns[0]!.text).not.toContain("goal_glossary");
      expect(glossaryRuns[2]!.impact).toContain("1 unmet check");

      expect(examplesRuns.map((r) => r.id)).toEqual([
        "wake:w_ambiguous_legacy",
        "wake:w_cross_check_trigger",
        "wake:w_cross_goal_trigger",
        "wake:w_batch",
      ]);
      expect(examplesRuns[1]!.checkId).toBeUndefined();
      expect(examplesRuns[3]!.impact).toContain("3 unmet checks");

      expect(thirdRuns).toHaveLength(0);
    });

    it("groups check retries with mixed outcomes, omits machine instructions, and reserves green for confirmed success (#27)", () => {
      const goal = makeGoal({ id: "goal_guide" as GoalId, title: "Review the guide" });
      const examplesCheck = makeCheck("chk_examples", {
        goalId: goal.id,
        text: "Examples",
      });
      const wakes: ReadonlyArray<WakeRecord> = [
        // Batch 1: repeated machine instructions + settled run (unknown outcome).
        {
          id: "w_batch_1" as WakeId,
          spaceId: SPACE_ID,
          reason:
            'Account for remaining items in the worker report.; Account for remaining items in the worker report.; check_changed:chk_examples: Goal [goal_guide] "Review the guide" (1 idle)',
          eventIds: [],
          status: "settled",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 1,
          createdAt: "2026-05-11T10:00:00.000Z" as IsoDateTime,
          settledAt: "2026-05-11T10:01:00.000Z" as IsoDateTime,
        },
        // Batch 2: blocked worker review result.
        {
          id: "w_batch_2" as WakeId,
          spaceId: SPACE_ID,
          reason:
            'Worker review needs attention after two attempts. Inspect the result and retry only the missing step.; check_changed:chk_examples: Goal [goal_guide] "Review the guide" (1 idle)',
          eventIds: [],
          status: "settled",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 2,
          createdAt: "2026-05-11T10:02:00.000Z" as IsoDateTime,
          settledAt: "2026-05-11T10:03:00.000Z" as IsoDateTime,
        },
        // Batch 3: failed delivery with credential-like token that must stay redacted in Details only.
        {
          id: "w_failed_delivery" as WakeId,
          spaceId: SPACE_ID,
          reason:
            'check_changed:chk_examples: Goal [goal_guide] "Review the guide" (1 idle) [DELIVERY UNCONFIRMED: Bearer secret_token_12345678]',
          eventIds: [],
          status: "failed",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 0,
          createdAt: "2026-05-11T10:04:00.000Z" as IsoDateTime,
          settledAt: "2026-05-11T10:05:00.000Z" as IsoDateTime,
        },
      ];
      const recentActivity: ReadonlyArray<ActivityEntry> = [
        {
          id: "a_goal_edit" as ActivityId,
          at: "2026-05-11T09:50:00.000Z" as IsoDateTime,
          actor: "user:1",
          verb: "goal.updated",
          subjectType: "goal",
          subjectId: goal.id,
          detail: {
            previousTitle: "Draft guide",
            title: "Review the guide",
            changedFields: ["title"],
          },
        },
        {
          id: "a_check_edit" as ActivityId,
          at: "2026-05-11T10:06:00.000Z" as IsoDateTime,
          actor: "user:1",
          verb: "check.updated",
          subjectType: "check",
          subjectId: examplesCheck.id,
          detail: {
            caller: "user",
            met: false,
            previousMet: false,
            changedFields: ["text"],
          },
        },
        {
          id: "a_check_met" as ActivityId,
          at: "2026-05-11T10:10:00.000Z" as IsoDateTime,
          actor: "user:1",
          verb: "check.updated",
          subjectType: "check",
          subjectId: examplesCheck.id,
          detail: {
            caller: "user",
            met: true,
            previousMet: false,
            proofKind: "attestation",
            goalStatusBefore: "active",
            goalStatusAfter: "achieved",
            changedFields: ["met"],
          },
        },
      ];

      const runs = deriveGoalLoopRuns({
        goal,
        checks: [examplesCheck],
        wakes,
        recentActivity,
      });

      // 4 entries: confirmed check met, check edit, 1 grouped 3-update retry block, and Goal rename.
      expect(runs).toHaveLength(4);

      // 1. Confirmed check completion gets green success cue and Goal achieved impact.
      expect(runs[0]!.tone).toBe("success");
      expect(runs[0]!.result).toBe("Met");
      expect(runs[0]!.impact).toBe("Goal achieved");
      expect(runs[0]!.checkId).toBe(examplesCheck.id);

      // 2. Check edit stays distinct and neutral.
      expect(runs[1]!.tone).toBe("neutral");
      expect(runs[1]!.category).toBe("check_event");
      expect(runs[1]!.text).toBe('Updated check: "Examples"');

      // 3. Three consecutive loop updates for Examples are grouped with mixed outcomes.
      const grouped = runs[2]!;
      expect(grouped.count).toBe(3);
      expect(grouped.mixedOutcomes).toBe(true);
      expect(grouped.text).toBe("Examples · 3 updates");
      expect(grouped.result).toBe("Mixed outcomes");
      expect(grouped.tone).toBe("error");
      expect(grouped.checkId).toBe(examplesCheck.id);
      expect(grouped.impact).toContain("1 delivery failed");
      expect(grouped.impact).toContain("1 review blocked");
      expect(grouped.impact).toContain("1 outcome unknown");

      // Default visible copy omits machine instructions, raw keys, and credentials.
      const visibleCopy = [
        grouped.text,
        grouped.event,
        grouped.result,
        grouped.impact,
        grouped.nextStep,
      ].join(" ");
      expect(visibleCopy).not.toContain("Account for remaining items");
      expect(visibleCopy).not.toContain("Inspect the result");
      expect(visibleCopy).not.toContain("chk_examples");
      expect(visibleCopy).not.toContain("goal_guide");
      expect(visibleCopy).not.toContain("secret_token_12345678");

      // Chronology preserves newest-first order, distinct results, timestamps, and redacted diagnostics.
      expect(grouped.items.map((i) => i.id)).toEqual([
        "wake:w_failed_delivery",
        "wake:w_batch_2",
        "wake:w_batch_1",
      ]);
      expect(grouped.items.map((i) => i.result)).toEqual([
        "Delivery failed",
        "Review blocked",
        "Outcome unknown",
      ]);
      expect(grouped.items[0]!.diagnostic).toContain("Bearer [REDACTED]");
      expect(grouped.items[0]!.diagnostic).not.toContain("secret_token_12345678");

      // 4. Goal rename stays distinct from loop runs.
      expect(runs[3]!.category).toBe("goal_edit");
      expect(runs[3]!.text).toBe("Goal renamed");
      expect(runs[3]!.tone).toBe("neutral");
    });

    it("maps all wake statuses, persisted transitions, and unknown reasons without leaking internals (#27)", () => {
      const goal = makeGoal({ id: "goal_states" as GoalId, title: "Review the guide" });
      const check = makeCheck("chk_states", { goalId: goal.id, text: "Glossary" });
      const wakes: ReadonlyArray<WakeRecord> = [
        {
          id: "w_queued" as WakeId,
          spaceId: SPACE_ID,
          reason: 'goal_loop_manual: Goal [goal_states] "Review the guide"',
          eventIds: [],
          status: "queued",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 0,
          createdAt: "2026-05-11T10:06:00.000Z" as IsoDateTime,
          settledAt: null,
        },
        {
          id: "w_delivered" as WakeId,
          spaceId: SPACE_ID,
          reason: 'goal_loop_schedule: Goal [goal_states] "Review the guide" (1 idle)',
          eventIds: [],
          status: "delivered",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 0,
          createdAt: "2026-05-11T10:05:00.000Z" as IsoDateTime,
          settledAt: null,
        },
        {
          id: "w_skipped_budget" as WakeId,
          spaceId: SPACE_ID,
          reason:
            'goal_loop_resume: Goal [goal_states] "Review the guide" (1 idle) [SKIPPED: daily wake cap]',
          eventIds: [],
          status: "skipped",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 0,
          createdAt: "2026-05-11T10:04:00.000Z" as IsoDateTime,
          settledAt: "2026-05-11T10:04:00.000Z" as IsoDateTime,
        },
        {
          id: "w_cancelled" as WakeId,
          spaceId: SPACE_ID,
          reason:
            "follow_through: Goal [goal_states] still needs a next step. Do not stop at a plan.",
          eventIds: [],
          status: "cancelled",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 0,
          createdAt: "2026-05-11T10:03:00.000Z" as IsoDateTime,
          settledAt: "2026-05-11T10:03:30.000Z" as IsoDateTime,
        },
        {
          id: "w_unknown" as WakeId,
          spaceId: SPACE_ID,
          reason: "internal_hook: Goal [goal_states] Read echo_read_thread for thr_99887766",
          eventIds: [],
          status: "settled",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 1,
          createdAt: "2026-05-11T10:02:00.000Z" as IsoDateTime,
          settledAt: "2026-05-11T10:02:30.000Z" as IsoDateTime,
        },
      ];
      const recentActivity: ReadonlyArray<ActivityEntry> = [
        {
          id: "a_unavailable" as ActivityId,
          at: "2026-05-11T10:01:00.000Z" as IsoDateTime,
          actor: "system:check_verifier",
          verb: "check.verification_unavailable",
          subjectType: "check",
          subjectId: check.id,
          detail: { verifierKind: "ci_green", met: false, reason: "GitHub API timeout" },
        },
        {
          id: "a_edited_already_met" as ActivityId,
          at: "2026-05-11T10:00:30.000Z" as IsoDateTime,
          actor: "user:1",
          verb: "check.updated",
          subjectType: "check",
          subjectId: check.id,
          detail: { caller: "user", met: true, previousMet: true, changedFields: ["text"] },
        },
        {
          id: "a_resumed_achieved" as ActivityId,
          at: "2026-05-11T10:00:15.000Z" as IsoDateTime,
          actor: "user:1",
          verb: "goal.updated",
          subjectType: "goal",
          subjectId: goal.id,
          detail: { previousStatus: "paused", status: "achieved", changedFields: ["status"] },
        },
        {
          id: "a_unknown_verb" as ActivityId,
          at: "2026-05-11T10:00:00.000Z" as IsoDateTime,
          actor: "system:test",
          verb: "goal.internal_rebalance",
          subjectType: "goal",
          subjectId: goal.id,
          detail: { reason: "raw_internal_key_123456 do not display" },
        },
      ];

      const runs = deriveGoalLoopRuns({
        goal,
        checks: [check],
        wakes,
        recentActivity,
        limit: 12,
      });

      const byId = new Map(runs.map((r) => [r.id, r]));
      expect(byId.get("wake:w_queued")).toMatchObject({ tone: "info", result: "Queued" });
      expect(byId.get("wake:w_delivered")).toMatchObject({ tone: "info", result: "Delivered" });
      expect(byId.get("wake:w_skipped_budget")).toMatchObject({
        tone: "warning",
        result: "Skipped · Limit reached",
      });
      expect(byId.get("wake:w_cancelled")).toMatchObject({
        tone: "neutral",
        result: "Cancelled",
      });
      expect(byId.get("wake:w_unknown")).toMatchObject({
        tone: "neutral",
        result: "Outcome unknown",
        text: "Loop review",
      });
      expect(byId.get("wake:w_unknown")!.text).not.toContain("echo_read_thread");
      expect(byId.get("wake:w_unknown")!.text).not.toContain("thr_99887766");

      expect(byId.get("act:a_unavailable")).toMatchObject({
        tone: "warning",
        result: "Blocked",
      });
      // Editing an already-met check must stay neutral, not look like a new completion.
      expect(byId.get("act:a_edited_already_met")).toMatchObject({
        tone: "neutral",
        result: "Updated",
      });
      // Real transition from paused -> achieved gets green success.
      expect(byId.get("act:a_resumed_achieved")).toMatchObject({
        tone: "success",
        result: "Achieved",
        text: "Goal resumed and achieved",
      });
      // Unknown activity verb uses neutral summary without leaking raw detail.reason.
      expect(byId.get("act:a_unknown_verb")).toMatchObject({
        tone: "neutral",
        text: "Goal activity recorded",
      });
      expect(byId.get("act:a_unknown_verb")!.text).not.toContain("raw_internal_key_123456");

      // humanizeGoalWakeReason also neutralizes unknown & repeated machine instructions.
      expect(
        humanizeGoalWakeReason(
          "Account for remaining items in the worker report.; Account for remaining items in the worker report.",
        ),
      ).toBe("Worker update review");
      expect(
        humanizeGoalWakeReason("custom_hook: thr_99887766 Read echo_read_action and retry"),
      ).toBe("Loop review");
    });
  });
});
