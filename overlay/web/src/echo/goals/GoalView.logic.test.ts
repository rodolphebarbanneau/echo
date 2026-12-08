import { describe, expect, it } from "vite-plus/test";
import type {
  ActivityEntry,
  ActivityId,
  EchoProjectId,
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
  dateInputValueToIso,
  deriveGoalLoopRuns,
  formatActivityBreakdown,
  formatLoopScheduleLabel,
  formatVerifierSummary,
  humanizeGoalWakeReason,
  isoToDateInputValue,
  latestVerifiedTimestamp,
  validateCronExpression,
} from "./GoalView.logic";

const ENV_ID = "env_1" as EnvironmentId;
const PROJ_ID = "t3proj_1" as ProjectId;
const ECHO_PROJ_ID = "proj_1" as EchoProjectId;

function makeGoal(overrides: Partial<Goal> = {}): Goal {
  return {
    id: "goal_1" as GoalId,
    echoProjectId: ECHO_PROJ_ID,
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
    ...overrides,
  };
}

describe("GoalView.logic", () => {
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
      expect(activityLabel("finished_unproven")).toBe("Finished, unproven");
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
      ]);

      expect(map.get("e1:t_wait")).toBe("waiting");
      expect(map.get("e1:t_work")).toBe("working");
      expect(map.get("e1:t_fail")).toBe("failed");
      expect(map.get("e1:t_done")).toBe("done");
      expect(map.get("e1:t_idle")).toBe("idle");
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
          projectId: PROJ_ID,
          pullRequestNumber: 42,
          repository: "acme/echo",
        }),
      ).toBe("PR #42 merged (acme/echo)");
      expect(
        formatVerifierSummary({
          kind: "ci_green",
          environmentId: ENV_ID,
          projectId: PROJ_ID,
          branch: "main",
        }),
      ).toBe("CI green · main");
      expect(
        formatVerifierSummary({
          kind: "file_exists",
          environmentId: ENV_ID,
          projectId: PROJ_ID,
          relativePath: "docs/release.md",
        }),
      ).toBe("File: docs/release.md");
      expect(
        formatVerifierSummary({
          kind: "command",
          environmentId: ENV_ID,
          projectId: PROJ_ID,
          command: "pnpm test",
          timeoutMs: 30_000,
        }),
      ).toBe("Cmd: pnpm test");
    });

    it("validates and constructs verifier config drafts with timeout clamping", () => {
      const base = {
        environmentId: ENV_ID,
        projectId: PROJ_ID,
        pullRequestNumber: "",
        branch: "",
        repository: "",
        relativePath: "",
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
      expect(buildVerifierConfigDraft({ ...base, kind: "pr_merged", pullRequestNumber: "0" }).ok).toBe(
        false,
      );
      expect(
        buildVerifierConfigDraft({ ...base, kind: "pr_merged", pullRequestNumber: "144" }),
      ).toEqual({
        ok: true,
        config: {
          kind: "pr_merged",
          environmentId: ENV_ID,
          projectId: PROJ_ID,
          pullRequestNumber: 144,
        },
      });

      expect(buildVerifierConfigDraft({ ...base, kind: "file_exists" }).ok).toBe(false);
      expect(
        buildVerifierConfigDraft({ ...base, kind: "command", command: "pnpm test", timeoutMs: 999_999 }),
      ).toEqual({
        ok: true,
        config: {
          kind: "command",
          environmentId: ENV_ID,
          projectId: PROJ_ID,
          command: "pnpm test",
          timeoutMs: 300_000,
        },
      });
    });
  });

  describe("date conversions, latest verified timestamp, and loop run derivation", () => {
    it("round-trips date input values to ISO strings and handles invalid inputs", () => {
      const iso = dateInputValueToIso("2026-06-15");
      expect(iso).not.toBeNull();
      expect(isoToDateInputValue(iso)).toBe("2026-06-15");
      expect(dateInputValueToIso("")).toBeNull();
      expect(isoToDateInputValue(null)).toBe("");
      expect(isoToDateInputValue("invalid")).toBe("");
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
          echoProjectId: ECHO_PROJ_ID,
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
          echoProjectId: "proj_other" as EchoProjectId,
          reason: "goal_loop_schedule: unrelated project",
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
      expect(runs[1]!.text).toBe("Scheduled loop run · 1 unmet check");
      expect(runs[1]!.tone).toBe("success");
      expect(runs[2]!.text).toBe("Goal created");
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
        humanizeGoalWakeReason('goal_loop_schedule: goal "Ship checkout v1" has 1 unmet check(s)'),
      ).toBe("Scheduled loop run · 1 unmet check");
    });

    it("isolates loop timeline strictly to this goal and its checks within the same project", () => {
      const goal = makeGoal({ id: "goal_1" as GoalId, title: "Ship checkout v1" });
      const checks = [makeCheck("chk_1", { text: "CI green on main" })];
      const wakes: ReadonlyArray<WakeRecord> = [
        {
          id: "w_manual_this" as WakeId,
          echoProjectId: ECHO_PROJ_ID,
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
          echoProjectId: ECHO_PROJ_ID,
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
          echoProjectId: ECHO_PROJ_ID,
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
          echoProjectId: ECHO_PROJ_ID,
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
          echoProjectId: ECHO_PROJ_ID,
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
          echoProjectId: ECHO_PROJ_ID,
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
  });
});
