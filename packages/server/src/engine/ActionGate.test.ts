import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_ORCHESTRATOR_PROFILE,
  DEFAULT_PROJECT_BUDGETS,
  DEFAULT_PROTECTED_BRANCHES,
  type EchoProjectId,
  type EffectPayload,
  type EnvironmentId,
  type IsoDateTime,
  type ManagedThread,
  type ProjectId,
  type ProjectPolicy,
  type ThreadId,
} from "@echo/contracts";
import { evaluateActionGate } from "./ActionGate.ts";

const ENV_ID = "env_1" as EnvironmentId;
const PROJ_ID = "proj_t3_1" as ProjectId;
const ECHO_PROJ_ID = "proj_echo_1" as EchoProjectId;
const THREAD_ID = "thr_1" as ThreadId;

function makePolicy(overrides: Partial<ProjectPolicy> = {}): ProjectPolicy {
  return {
    echoProjectId: ECHO_PROJ_ID,
    handleSmallThings: true,
    reviewEnabled: true,
    reviewMaxRounds: 3,
    landingMode: "ask",
    landingBranches: [],
    protectedBranches: [...DEFAULT_PROTECTED_BRANCHES],
    threadRuntimeMode: "auto",
    machines: [],
    orchestratorProfile: { ...DEFAULT_ORCHESTRATOR_PROFILE },
    budgets: { ...DEFAULT_PROJECT_BUDGETS },
    updatedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
    ...overrides,
  };
}

function makeManagedThread(managed: boolean): ManagedThread {
  return {
    environmentId: ENV_ID,
    threadId: THREAD_ID,
    echoProjectId: ECHO_PROJ_ID,
    launchedByEcho: managed,
    managed,
    purpose: "work",
    autoFollowUps: 0,
    reviewRound: 0,
  };
}

describe("ActionGate deterministic policy truth table", () => {
  it("launch_thread: allow when handleSmallThings=true and budgets remain", () => {
    const effect: EffectPayload = {
      kind: "launch_thread",
      environmentId: ENV_ID,
      projectId: PROJ_ID,
      prompt: "Implement feature",
      purpose: "work",
    };
    expect(
      evaluateActionGate(effect, makePolicy({ handleSmallThings: true }), {
        budgetsRemaining: true,
        managedThread: null,
      }).verdict,
    ).toBe("allow");

    expect(
      evaluateActionGate(effect, makePolicy({ handleSmallThings: false }), {
        budgetsRemaining: true,
        managedThread: null,
      }).verdict,
    ).toBe("ask");

    expect(
      evaluateActionGate(effect, makePolicy({ handleSmallThings: true }), {
        budgetsRemaining: false,
        budgetReason: "Hourly cap reached",
        managedThread: null,
      }).verdict,
    ).toBe("refuse");
  });

  it("send_message: enforces Invariant I8 (unmanaged thread is ALWAYS refused)", () => {
    const effect: EffectPayload = {
      kind: "send_message",
      environmentId: ENV_ID,
      threadId: THREAD_ID,
      message: "Continue",
    };

    expect(
      evaluateActionGate(effect, makePolicy(), {
        budgetsRemaining: true,
        managedThread: null,
      }).verdict,
    ).toBe("refuse");

    expect(
      evaluateActionGate(effect, makePolicy(), {
        budgetsRemaining: true,
        managedThread: makeManagedThread(false),
      }).verdict,
    ).toBe("refuse");

    expect(
      evaluateActionGate(effect, makePolicy({ handleSmallThings: false }), {
        budgetsRemaining: true,
        managedThread: makeManagedThread(true),
      }).verdict,
    ).toBe("ask");

    expect(
      evaluateActionGate(effect, makePolicy({ handleSmallThings: true }), {
        budgetsRemaining: true,
        managedThread: makeManagedThread(true),
      }).verdict,
    ).toBe("allow");
  });

  it("answer_request: permission approvals ALWAYS ask; routine input depends on handleSmallThings", () => {
    const approvalEffect: EffectPayload = {
      kind: "answer_request",
      environmentId: ENV_ID,
      threadId: THREAD_ID,
      requestId: "req_1",
      source: "t3_request",
      decision: "approve",
    };
    expect(
      evaluateActionGate(approvalEffect, makePolicy({ handleSmallThings: true }), {
        budgetsRemaining: true,
        managedThread: makeManagedThread(true),
      }).verdict,
    ).toBe("ask");

    const questionEffect: EffectPayload = {
      kind: "answer_request",
      environmentId: ENV_ID,
      threadId: THREAD_ID,
      requestId: "req_2",
      source: "t3_request",
      text: "Use PostgreSQL",
    };
    expect(
      evaluateActionGate(questionEffect, makePolicy({ handleSmallThings: true }), {
        budgetsRemaining: true,
        managedThread: makeManagedThread(true),
      }).verdict,
    ).toBe("allow");
    expect(
      evaluateActionGate(questionEffect, makePolicy({ handleSmallThings: false }), {
        budgetsRemaining: true,
        managedThread: makeManagedThread(true),
      }).verdict,
    ).toBe("ask");
  });

  it("publish_branch: non-protected normal push allowed; protected or force-push ALWAYS ask", () => {
    const normalPush: EffectPayload = {
      kind: "publish_branch",
      environmentId: ENV_ID,
      projectId: PROJ_ID,
      threadId: THREAD_ID,
      branch: "feat/echo-inbox",
      force: false,
    };
    expect(
      evaluateActionGate(normalPush, makePolicy(), {
        budgetsRemaining: true,
        managedThread: makeManagedThread(true),
      }).verdict,
    ).toBe("allow");

    const forcePush: EffectPayload = { ...normalPush, force: true };
    expect(
      evaluateActionGate(forcePush, makePolicy(), {
        budgetsRemaining: true,
        managedThread: makeManagedThread(true),
      }).verdict,
    ).toBe("ask");

    const protectedPush: EffectPayload = { ...normalPush, branch: "main" };
    expect(
      evaluateActionGate(protectedPush, makePolicy(), {
        budgetsRemaining: true,
        managedThread: makeManagedThread(true),
      }).verdict,
    ).toBe("ask");
  });

  it("open_pr: allowed under D7", () => {
    const effect: EffectPayload = {
      kind: "open_pr",
      environmentId: ENV_ID,
      projectId: PROJ_ID,
      threadId: THREAD_ID,
      branch: "feat/x",
      baseBranch: "main",
      title: "Add X",
      body: "Summary",
    };
    expect(
      evaluateActionGate(effect, makePolicy(), {
        budgetsRemaining: true,
        managedThread: makeManagedThread(true),
      }).verdict,
    ).toBe("allow");
  });

  it("merge_pr: requires landingMode='merge', listed branch, verified reviewClean, and verified ciGreen", () => {
    const effect: EffectPayload = {
      kind: "merge_pr",
      environmentId: ENV_ID,
      projectId: PROJ_ID,
      pullRequestNumber: 42,
      targetBranch: "staging",
      expectedHeadSha: "abc1234",
      method: "squash",
    };

    // Default landingMode='ask' -> ask
    expect(
      evaluateActionGate(effect, makePolicy({ landingMode: "ask", landingBranches: ["staging"] }), {
        budgetsRemaining: true,
        managedThread: null,
        reviewClean: true,
        ciGreen: true,
      }).verdict,
    ).toBe("ask");

    // Branch not listed -> ask
    expect(
      evaluateActionGate(effect, makePolicy({ landingMode: "merge", landingBranches: ["dev"] }), {
        budgetsRemaining: true,
        managedThread: null,
        reviewClean: true,
        ciGreen: true,
      }).verdict,
    ).toBe("ask");

    // Missing clean review -> ask
    expect(
      evaluateActionGate(effect, makePolicy({ landingMode: "merge", landingBranches: ["staging"] }), {
        budgetsRemaining: true,
        managedThread: null,
        reviewClean: false,
        ciGreen: true,
      }).verdict,
    ).toBe("ask");

    // Missing green CI -> ask
    expect(
      evaluateActionGate(effect, makePolicy({ landingMode: "merge", landingBranches: ["staging"] }), {
        budgetsRemaining: true,
        managedThread: null,
        reviewClean: true,
        ciGreen: false,
      }).verdict,
    ).toBe("ask");

    // All four satisfied -> allow
    expect(
      evaluateActionGate(effect, makePolicy({ landingMode: "merge", landingBranches: ["staging"] }), {
        budgetsRemaining: true,
        managedThread: null,
        reviewClean: true,
        ciGreen: true,
      }).verdict,
    ).toBe("allow");

    // Protected branch MUST NEVER auto-merge even when listed in landingBranches with green CI & clean review!
    const protectedMainMerge: EffectPayload = { ...effect, targetBranch: "main" };
    const mainDecision = evaluateActionGate(
      protectedMainMerge,
      makePolicy({
        landingMode: "merge",
        landingBranches: ["main", "staging"],
        protectedBranches: ["main", "master", "release/*"],
      }),
      {
        budgetsRemaining: true,
        managedThread: null,
        reviewClean: true,
        ciGreen: true,
      },
    );
    expect(mainDecision.verdict).toBe("ask");
    expect(mainDecision.reason).toMatch(/protected/i);

    // Glob pattern in protectedBranches (release/*) also blocks merge_pr!
    const protectedReleaseMerge: EffectPayload = { ...effect, targetBranch: "release/2026-04" };
    const releaseDecision = evaluateActionGate(
      protectedReleaseMerge,
      makePolicy({
        landingMode: "merge",
        landingBranches: ["release/2026-04"],
        protectedBranches: ["main", "release/*"],
      }),
      {
        budgetsRemaining: true,
        managedThread: null,
        reviewClean: true,
        ciGreen: true,
      },
    );
    expect(releaseDecision.verdict).toBe("ask");
    expect(releaseDecision.reason).toMatch(/protected/i);
  });
});
