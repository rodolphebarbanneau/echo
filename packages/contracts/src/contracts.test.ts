import {
  AuthSessionState,
  sessionGrantsScope,
  sessionHasLegacyPermissions,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import {
  DEFAULT_ROOT_BUDGETS,
  DEFAULT_SPACE_BUDGETS,
  ECHO_RPC_METHODS,
  ECHO_RPC_REQUIRED_SCOPES,
  EchoSnapshot,
  OrchestratorProfile,
  OrchestratorWork,
  ProjectAccess,
  ReportItemDecision,
  RootBudgets,
  SafeHttpUrl,
  SpaceBudgets,
  SpacePolicyPatch,
  WidgetManifest,
  capabilitiesRequireApproval,
  effectClassOf,
  isProjectFileLocation,
  isProtectedProjectRoot,
  matchesBranchRule,
  workerThreadTitle,
} from "./index.ts";

const decodeSafeHttpUrl = Schema.decodeUnknownSync(SafeHttpUrl);
const decodeWidgetManifest = Schema.decodeSync(WidgetManifest);
const decodeOrchestratorProfile = Schema.decodeUnknownSync(OrchestratorProfile);
const decodeEchoSnapshot = Schema.decodeUnknownSync(EchoSnapshot);
const decodeProjectAccess = Schema.decodeUnknownSync(ProjectAccess);
const decodeSpaceBudgets = Schema.decodeUnknownSync(SpaceBudgets);
const decodeRootBudgets = Schema.decodeUnknownSync(RootBudgets);
const decodeSpacePolicyPatch = Schema.decodeUnknownSync(SpacePolicyPatch);
const decodeOrchestratorWork = Schema.decodeUnknownSync(OrchestratorWork);
const decodeReportItemDecision = Schema.decodeUnknownSync(ReportItemDecision);

describe("@echo/contracts schemas & policy helpers", () => {
  it("recognizes intentional Echo device grants without widening permissions", () => {
    const native = {
      authenticated: true,
      auth: {
        policy: "loopback-browser",
        bootstrapMethods: [],
        sessionMethods: [],
        sessionCookieName: "session",
      },
      permissions: ["orchestration:read", "orchestration:operate"],
    } as const;
    const decode = Schema.decodeUnknownSync(AuthSessionState);
    const device = decode({ ...native, echoDeviceGrant: true });
    expect(sessionHasLegacyPermissions(decode(native))).toBe(true);
    expect(sessionHasLegacyPermissions(device)).toBe(false);
    expect(sessionHasLegacyPermissions({ ...device, permissions: ["terminal:operate"] })).toBe(
      true,
    );
    expect(sessionGrantsScope(device, "settings:write")).toBe(false);
    expect(sessionGrantsScope(device, "access:write")).toBe(false);
  });

  it("keeps readable worker names and rejects native ID placeholders", () => {
    const id = "thread:project:one:two";
    expect(workerThreadTitle("  Hub — PR #16\n  permissions ", id)).toBe(
      "Hub — PR #16 permissions",
    );
    expect(workerThreadTitle("Fix thread: C++ race", id)).toBe("Fix thread: C++ race");
    for (const title of [
      undefined,
      " ",
      id,
      "New thread",
      "Untitled thread",
      `Review round 1 for ${id}`,
      "dc1f08cf-186f-427c-8a99-73106cf7cbe4",
    ]) {
      expect(workerThreadTitle(title, id)).toBeNull();
    }
    expect(workerThreadTitle("opaque-worker", "opaque-worker")).toBeNull();
  });

  it("uses the same exact and prefix branch protections in settings and the gate", () => {
    expect(matchesBranchRule(["main"], "mainline")).toBe(false);
    expect(matchesBranchRule(["main", "release/*"], "release/v1")).toBe(true);
    expect(matchesBranchRule(["release/*"], "release-candidate")).toBe(false);
    expect(matchesBranchRule(["*"], "any/work-branch")).toBe(true);
  });

  it("maps every ECHO_RPC_METHOD to a required T3 scope", () => {
    for (const method of Object.values(ECHO_RPC_METHODS)) {
      expect(ECHO_RPC_REQUIRED_SCOPES[method]).toBeDefined();
    }
  });

  it("classifies all 6 effect kinds strictly into steer | publish | land", () => {
    expect(effectClassOf("launch_thread")).toBe("steer");
    expect(effectClassOf("send_message")).toBe("steer");
    expect(effectClassOf("settle_thread")).toBe("steer");
    expect(effectClassOf("answer_request")).toBe("steer");
    expect(effectClassOf("publish_branch")).toBe("publish");
    expect(effectClassOf("open_pr")).toBe("publish");
    expect(effectClassOf("merge_pr")).toBe("land");
  });

  it("rejects javascript: and data: URLs in SafeHttpUrl", () => {
    expect(decodeSafeHttpUrl("https://example.com/status")).toBe("https://example.com/status");
    expect(() => decodeSafeHttpUrl("javascript:alert(1)")).toThrow();
    expect(() => decodeSafeHttpUrl("data:text/html,<script>1</script>")).toThrow();
  });

  it("detects privileged capabilities requiring settings.write or terminal.operate", () => {
    expect(capabilitiesRequireApproval({ echoRead: true })).toEqual({
      needsSettingsWrite: false,
      needsTerminalOperate: false,
      bindsCodeDigest: false,
    });
    expect(
      capabilitiesRequireApproval({
        http: ["https://api.example.com" as SafeHttpUrl],
      }),
    ).toEqual({
      needsSettingsWrite: true,
      needsTerminalOperate: false,
      bindsCodeDigest: true,
    });

    const manifest = decodeWidgetManifest({
      schemaVersion: 1,
      id: "build-health",
      title: "Build Health",
      icon: "activity",
      sizes: ["s", "l"],
      defaultSize: "l",
      refreshSeconds: 60,
      capabilities: { echoRead: true },
    });
    expect(manifest.id).toBe("build-health");
  });

  it("decodes EchoSnapshot with underscore built-in widget slugs, custom hyphen slugs, and OrchestratorProfile effort", () => {
    expect(
      decodeOrchestratorProfile({
        provider: "claudeAgent",
        model: "claude-sonnet-4-6",
        effort: "high",
      }),
    ).toEqual({
      provider: "claudeAgent",
      model: "claude-sonnet-4-6",
      effort: "high",
    });

    const decoded = decodeEchoSnapshot({
      revision: 3,
      rootOrchestratorThreadId: null,
      spaces: [],
      members: [],
      policies: [
        {
          spaceId: "proj_1",
          handleSmallThings: true,
          reviewEnabled: true,
          reviewMaxRounds: 3,
          landingMode: "ask",
          landingBranches: [],
          protectedBranches: ["main"],
          threadRuntimeMode: "auto-accept-edits",
          workerModelSelection: { instanceId: "codex", model: "gpt-5.4-mini" },
          machines: [],
          orchestratorProfile: { provider: "codex", model: "gpt-5.4", effort: "medium" },
          budgets: {
            orchestratorRunsPerHour: 12,
            orchestratorRunsPerDay: 100,
            maxAutoFollowUpsWithoutProgress: 3,
            maxToolCallsPerRun: 25,
          },
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      rules: [],
      goals: [],
      checks: [],
      links: [],
      actions: [],
      effects: [],
      wakes: [],
      environments: [],
      devices: [],
      deviceGrants: [],
      threadAssignments: [],
      managedThreads: [],
      boards: [],
      boardWidgets: [],
      widgets: [
        {
          id: "wdg_builtin_usage_and_limits",
          kind: "builtin",
          slug: "usage_and_limits",
          origin: "local",
          status: "ok",
          manifest: null,
          manifestDigest: "m1",
          codeDigest: "c1",
          gitCommitSha: null,
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
        {
          id: "wdg_builtin_by_space",
          kind: "builtin",
          slug: "by_space",
          origin: "local",
          status: "ok",
          manifest: null,
          manifestDigest: "m2",
          codeDigest: "c2",
          gitCommitSha: null,
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
        {
          id: "wdg_custom_1",
          kind: "custom",
          slug: "deploy-health",
          origin: "local",
          status: "ok",
          manifest: null,
          manifestDigest: "m3",
          codeDigest: "c3",
          gitCommitSha: null,
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      widgetApprovals: [],
      widgetSnapshots: [],
      recentActivity: [],
    });
    expect(decoded.widgets.map((w) => w.slug)).toEqual([
      "usage_and_limits",
      "by_space",
      "deploy-health",
    ]);
    expect(decoded.policies[0]?.orchestratorProfile.effort).toBe("medium");
  });

  it("decodes ProjectAccess with optional default/explicit source and validates protected file paths", () => {
    const base = {
      projectCreatedAt: "2026-01-01T00:00:00.000Z",
      workspaceRoot: "/work/demo",
      approvedRoot: "/work/demo",
      revision: "access_1",
      policy: { wholeProject: true, locations: [] },
      user: { canManage: true, canReadFiles: true, canOperate: true },
      machine: { connected: true, canReadFiles: true, canInspect: true, fileReaderAvailable: true },
      orchestrator: { status: "available", reason: "Allowed" },
    };
    expect(decodeProjectAccess({ ...base, source: "default" }).source).toBe("default");
    expect(decodeProjectAccess({ ...base, source: "explicit" }).source).toBe("explicit");
    expect(decodeProjectAccess(base).source).toBeUndefined();
    expect(() => decodeProjectAccess({ ...base, source: "other" })).toThrow();
    expect(isProjectFileLocation("src/index.ts")).toBe(true);
    expect(isProjectFileLocation(".env.local")).toBe(false);
    expect(isProtectedProjectRoot("/work/.git/sub")).toBe(true);
    expect(isProtectedProjectRoot("/work/demo")).toBe(false);
  });

  it("defaults all configurable budgets to off and validates positive safe integers without low ceilings", () => {
    expect(DEFAULT_SPACE_BUDGETS).toEqual({
      orchestratorRunsPerHour: null,
      orchestratorRunsPerDay: null,
      maxAutoFollowUpsWithoutProgress: null,
      maxToolCallsPerRun: null,
    });
    expect(DEFAULT_ROOT_BUDGETS).toEqual({
      orchestratorRunsPerHour: null,
      orchestratorRunsPerDay: null,
      maxToolCallsPerRun: null,
    });
    expect(decodeSpaceBudgets(DEFAULT_SPACE_BUDGETS)).toEqual(DEFAULT_SPACE_BUDGETS);
    expect(decodeRootBudgets(DEFAULT_ROOT_BUDGETS)).toEqual(DEFAULT_ROOT_BUDGETS);
    expect(
      decodeSpaceBudgets({
        orchestratorRunsPerHour: Number.MAX_SAFE_INTEGER,
        orchestratorRunsPerDay: 10_000_000,
        maxAutoFollowUpsWithoutProgress: 500,
        maxToolCallsPerRun: 50_000,
        dailyTokenBudget: Number.MAX_SAFE_INTEGER,
      }),
    ).toEqual({
      orchestratorRunsPerHour: Number.MAX_SAFE_INTEGER,
      orchestratorRunsPerDay: 10_000_000,
      maxAutoFollowUpsWithoutProgress: 500,
      maxToolCallsPerRun: 50_000,
      dailyTokenBudget: Number.MAX_SAFE_INTEGER,
    });
    expect(decodeSpacePolicyPatch({ reviewMaxRounds: null })).toEqual({ reviewMaxRounds: null });
    expect(decodeSpacePolicyPatch({ reviewMaxRounds: 500 })).toEqual({ reviewMaxRounds: 500 });
    expect(decodeSpacePolicyPatch({ reviewMaxRounds: Number.MAX_SAFE_INTEGER })).toEqual({
      reviewMaxRounds: Number.MAX_SAFE_INTEGER,
    });
    for (const bad of [
      0,
      -1,
      1.5,
      Number.MAX_SAFE_INTEGER + 1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ]) {
      expect(() => decodeSpacePolicyPatch({ reviewMaxRounds: bad })).toThrow();
      expect(() =>
        decodeSpaceBudgets({ ...DEFAULT_SPACE_BUDGETS, orchestratorRunsPerDay: bad }),
      ).toThrow();
      expect(() =>
        decodeRootBudgets({ ...DEFAULT_ROOT_BUDGETS, maxToolCallsPerRun: bad }),
      ).toThrow();
    }
    expect(
      decodeOrchestratorWork({
        workers: [],
        results: [
          {
            id: "ev_wait_1",
            spaceId: "spc_1",
            environmentId: "env_1",
            threadId: "thr_1",
            runId: "run_1",
            title: "Parser",
            summary: "Needs encoding check.",
            completedAt: "2026-01-01T00:00:00.000Z",
            nativeStatus: "completed",
            coverage: "complete",
            analysis: "not_required",
            outstanding: 0,
            waiting: 0,
            handledAt: null,
            attempts: 0,
            outcome: "completed",
            truncated: false,
            checkIds: [],
            itemCount: 1,
            revision: 2,
            items: [
              {
                id: "item_1",
                kind: "task",
                text: "Choose a parser.",
                deferrals: 2,
                disposition: {
                  kind: "waiting",
                  reason: "Waiting on independent encoding investigation run.",
                  at: "2026-01-01T00:05:00.000Z",
                  reference: "eff_enc_1",
                  wait: {
                    environmentId: "env_1",
                    threadId: "thr_enc",
                    runId: "run_enc",
                    effectId: "eff_enc_1",
                  },
                },
              },
            ],
            verification: [],
            changes: [],
            evidence: [],
          },
        ],
        budget: {
          orchestratorRunsRemainingThisHour: null,
          orchestratorRunsRemainingToday: 5000,
          maxAutoFollowUpsWithoutProgress: null,
          maxToolCallsPerRun: null,
        },
        pendingOperations: 0,
        pendingReports: 1,
        pendingReviews: 0,
      }).results[0]?.items[0]?.disposition,
    ).toEqual({
      kind: "waiting",
      reason: "Waiting on independent encoding investigation run.",
      at: "2026-01-01T00:05:00.000Z",
      reference: "eff_enc_1",
      wait: {
        environmentId: "env_1",
        threadId: "thr_enc",
        runId: "run_enc",
        effectId: "eff_enc_1",
      },
    });
  });

  it("preserves the pending report boundary and distinguishes older hosts from the last page", () => {
    const base = {
      workers: [],
      results: [],
      budget: null,
      pendingOperations: 0,
      pendingReports: 0,
      pendingReviews: 0,
    };
    const nextPendingCursor = {
      spaceId: "space",
      actionId: "action",
      receivedAt: "2026-01-01T00:00:00.000Z",
      resultId: "report",
    };
    expect(decodeOrchestratorWork(base).nextPendingCursor).toBeUndefined();
    expect(
      decodeOrchestratorWork({ ...base, nextPendingCursor: null }).nextPendingCursor,
    ).toBeNull();
    expect(decodeOrchestratorWork({ ...base, nextPendingCursor }).nextPendingCursor).toEqual(
      nextPendingCursor,
    );
    expect(() =>
      decodeOrchestratorWork({
        ...base,
        nextPendingCursor: { ...nextPendingCursor, resultId: "" },
      }),
    ).toThrow();
  });

  it("decodes ReportItemDecision with optional initial or later phase for older records", () => {
    const base = {
      actionId: "act_1",
      optionId: "internal",
      label: "Keep internal",
      operation: "stop",
      at: "2026-12-16T10:05:00.000Z",
    };
    expect(decodeReportItemDecision(base)).toEqual(base);
    expect(decodeReportItemDecision({ ...base, phase: "initial" }).phase).toBe("initial");
    expect(decodeReportItemDecision({ ...base, phase: "later" }).phase).toBe("later");
    expect(decodeReportItemDecision({ ...base, operation: "restart", phase: "later" }).phase).toBe(
      "later",
    );
    expect(() => decodeReportItemDecision({ ...base, phase: "unknown" })).toThrow();
  });
});
