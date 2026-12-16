// oxlint-disable effecttsgo/node-builtin-import -- The integration fixture creates and removes isolated, on-disk state synchronously.
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  AuthTerminalOperateScope,
} from "@t3tools/contracts";
import {
  ECHO_MCP_TOOL_NAMES,
  ECHO_RPC_METHODS,
  MAX_ACTION_EVIDENCE_BYTES,
  type Action,
  type Space,
  type EnvironmentId,
  type Goal,
  type GoalCheck,
  type ProjectId,
  type RunId,
  type ThreadId,
  type WidgetSlug,
} from "@echo/contracts";
import { OrchestrationEngine } from "./api/OrchestrationEngine.ts";
import type { T3Gateway } from "./fleet/T3Gateway.ts";
import type { EchoAuthenticatedUser, EchoHost } from "./host/EchoHost.ts";

const FULL_USER: EchoAuthenticatedUser = {
  sessionId: "sess_test",
  subject: "dev@local",
  scopes: [
    AuthOrchestrationReadScope,
    AuthOrchestrationOperateScope,
    AuthSettingsWriteScope,
    AuthTerminalOperateScope,
    AuthAccessWriteScope,
  ],
};

function createTestHarness() {
  const tmpDir = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-invariants-"));
  const secrets = new Map<string, string>();
  const executedCommands: Array<{ commandId: string; kind: string; preCommittedCount: number }> =
    [];
  let prMerged = true;

  const host: EchoHost = {
    echoHome: tmpDir,
    masterEnvironmentId: "env_master" as EnvironmentId,
    masterLoopbackUrl: "http://127.0.0.1:3773",
    getMasterLoopbackToken: async () => "master_tok",
    getSecret: async (k) => secrets.get(k) ?? null,
    setSecret: async (k, v) => {
      secrets.set(k, v);
    },
    deleteSecret: async (k) => {
      secrets.delete(k);
    },
    registerOrchestratorMcp: async () => undefined,
    revokeMasterSession: async () => true,
  };

  let engineRef: OrchestrationEngine | null = null;

  const gateway: T3Gateway = {
    redeemPairingUrl: async () => ({
      environmentId: "env_worker_1" as EnvironmentId,
      endpointUrl: "http://10.0.0.2:3773",
      name: "Worker 1",
      sessionToken: "worker_tok",
      scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      t3Version: "0.1.14",
      capabilities: ["threads"],
    }),
    createScopedPairingCredential: async () => ({
      pairingUrl: "http://10.0.0.2:3773/pair#tok",
      sessionId: "wsess_1",
    }),
    revokeMachineSession: async () => true,
    pollShellDelta: async (envId, cursor) => ({ environmentId: envId, cursor, threads: [] }),
    readThreadDigest: async (envId, threadId) => ({
      environmentId: envId,
      threadId,
      title: "Worker thread",
      status: "completed",
      latestReply: "All done",
      pendingRequests: [],
      changedFiles: [],
      pullRequests: [],
    }),
    readThreadDiff: async () => ({
      repository: "org/repo",
      fromBranch: "feat/a",
      toBranch: "main",
      additions: 10,
      deletions: 2,
      files: [{ path: "src/a.ts", additions: 10, deletions: 2 }],
      patch: "a".repeat(300_000), // intentionally over 256 KB to test truncation
      truncated: false,
    }),
    readPullRequest: async () => ({
      number: 7,
      repository: "org/repo",
      title: "Fix bug",
      state: prMerged ? "merged" : "open",
      headSha: "deadbeef1234",
      baseBranch: "main",
      url: "https://github.com/org/repo/pull/7",
      checks: [{ name: "ci", status: "ok", detail: "passed" }],
      allChecksGreen: true,
    }),
    checkFileExists: async () => true,
    runApprovedCommand: async () => ({
      exitCode: 0,
      stdout: "ok",
      stderr: "",
      cwd: "/test",
      durationMs: 1,
      error: null,
    }),
    executeEffect: async (effect, t3CommandId) => {
      const preCommittedCount = engineRef
        ? engineRef.store.actions.listExecutingEffects().length
        : 0;
      executedCommands.push({ commandId: t3CommandId, kind: effect.kind, preCommittedCount });
      return { threadId: "thr_launched" as ThreadId };
    },
    sendMasterOrchestratorWake: async () => ({
      threadId: "thr_orch" as ThreadId,
      runId: "run_1" as RunId,
    }),
  };

  const engine = new OrchestrationEngine({ host, gateway, disableBackgroundTimers: true });
  engineRef = engine;

  return {
    engine,
    tmpDir,
    executedCommands,
    setPrMerged: (v: boolean) => {
      prMerged = v;
    },
  };
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

describe("Orchestration permissions and proof integrity", () => {
  it("Orchestrator has no MCP tool to mark check.met or edit policy; system caller rejected", async () => {
    const h = createTestHarness();
    cleanups.push(() => {
      h.engine.stop();
      Fs.rmSync(h.tmpDir, { recursive: true, force: true });
    });
    await h.engine.start();

    expect(ECHO_MCP_TOOL_NAMES).not.toContain("echo_mark_check_met");
    expect(ECHO_MCP_TOOL_NAMES).not.toContain("echo_update_policy");

    const proj = (await h.engine.handleRpc(FULL_USER, ECHO_RPC_METHODS.spacesCreate, {
      mutationId: "m1",
      name: "Alpha",
      color: "#6366f1",
    })) as Space;
    const goal = (await h.engine.handleRpc(FULL_USER, ECHO_RPC_METHODS.goalsCreate, {
      mutationId: "m2",
      spaceId: proj.id,
      title: "Ship",
    })) as Goal;
    const check = (await h.engine.handleRpc(FULL_USER, ECHO_RPC_METHODS.checksCreate, {
      mutationId: "m3",
      goalId: goal.id,
      text: "PR merged",
      decider: "human",
      verifierConfig: { kind: "none" },
    })) as GoalCheck;

    expect(() =>
      h.engine.store.goals.updateCheck("orchestrator:test", "system", check.id, { met: true }),
    ).toThrow(/Only CheckVerifier or a user session/);
  });

  it("Check with decider='echo' and verifierKind='none' is structurally impossible", async () => {
    const h = createTestHarness();
    cleanups.push(() => {
      h.engine.stop();
      Fs.rmSync(h.tmpDir, { recursive: true, force: true });
    });
    await h.engine.start();

    const proj = h.engine.store.createSpace({ actor: "test", name: "Beta", color: "#000" });
    const goal = h.engine.store.goals.createGoal({ actor: "test", spaceId: proj.id, title: "G" });

    expect(() =>
      h.engine.store.goals.createCheck({
        actor: "test",
        goalId: goal.id,
        text: "Bad check",
        decider: "echo",
        verifierConfig: { kind: "none" },
      }),
    ).toThrow(/Echo-decided check requires a verifier/);
  });

  it("Marking a check 'Not met after all' sets heldOpen=true and blocks CheckVerifier auto-met", async () => {
    const h = createTestHarness();
    cleanups.push(() => {
      h.engine.stop();
      Fs.rmSync(h.tmpDir, { recursive: true, force: true });
    });
    await h.engine.start();

    const proj = h.engine.store.createSpace({ actor: "test", name: "Gamma", color: "#000" });
    const goal = h.engine.store.goals.createGoal({ actor: "test", spaceId: proj.id, title: "G" });
    const check = h.engine.store.goals.createCheck({
      actor: "test",
      goalId: goal.id,
      text: "PR #7 merged",
      decider: "echo",
      verifierConfig: {
        kind: "pr_merged",
        environmentId: "env_master" as EnvironmentId,
        projectId: "t3p_1" as ProjectId,
        pullRequestNumber: 7,
      },
    });

    await h.engine.checkVerifier.verifyCheck(check.id);
    expect(h.engine.store.goals.getCheck(check.id)?.met).toBe(true);

    // User says "Not met after all"
    await h.engine.handleRpc(FULL_USER, ECHO_RPC_METHODS.checksMarkUnmet, {
      mutationId: "m_unmet",
      checkId: check.id,
    });
    const afterUnmet = h.engine.store.goals.getCheck(check.id)!;
    expect(afterUnmet.met).toBe(false);
    expect(afterUnmet.heldOpen).toBe(true);

    // Re-running verifier must NOT flip met back to true while heldOpen=true
    const res = await h.engine.checkVerifier.verifyCheck(check.id);
    expect(res.skippedReason).toBe("held_open");
    expect(h.engine.store.goals.getCheck(check.id)?.met).toBe(false);

    // Clearing hold allows verifier to re-mark met
    await h.engine.handleRpc(FULL_USER, ECHO_RPC_METHODS.checksClearHold, {
      mutationId: "m_clear",
      checkId: check.id,
    });
    expect(h.engine.store.goals.getCheck(check.id)?.heldOpen).toBe(false);
    expect(h.engine.store.goals.getCheck(check.id)?.met).toBe(true);
  });

  it("Effect committed BEFORE execution and user approval verifies payloadDigest", async () => {
    const h = createTestHarness();
    cleanups.push(() => {
      h.engine.stop();
      Fs.rmSync(h.tmpDir, { recursive: true, force: true });
    });
    await h.engine.start();

    const proj = h.engine.store.createSpace({ actor: "test", name: "Delta", color: "#000" });
    h.engine.store.addSpaceProject(
      "test",
      proj.id,
      "env_master" as EnvironmentId,
      "t3p_1" as ProjectId,
    );
    const res = await h.engine.executor.proposeAutomatedEffect({
      actor: "orchestrator:delta",
      spaceId: proj.id,
      wakeId: null,
      payload: {
        kind: "launch_thread",
        environmentId: "env_master" as EnvironmentId,
        projectId: "t3p_1" as ProjectId,
        prompt: "Do work",
        purpose: "work",
      },
      askTitle: "Launch",
      summary: "Launch thread",
    });

    expect(res.outcome).toBe("executed");
    // EFFECT row was already committed as `executing` BEFORE gateway.executeEffect ran!
    expect(h.executedCommands[0]?.preCommittedCount).toBe(1);

    // Tampered payload fails digest check
    const action: Action = h.engine.store.actions.upsertAction("test", {
      spaceId: proj.id,
      checkId: null,
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_1" as ThreadId,
      source: "orchestrator",
      sourceRef: null,
      dedupeKey: "publish_digest_mismatch",
      kind: "approval",
      rank: 10,
      ask: "Push main?",
      summary: "Push",
      options: [],
      steps: [],
      recommendation: null,
      evidence: [],
      effect: {
        kind: "publish_branch",
        environmentId: "env_master" as EnvironmentId,
        projectId: "t3p_1" as ProjectId,
        threadId: "thr_1" as ThreadId,
        branch: "main",
        force: false,
      },
      status: "open",
      snoozedUntil: null,
      resolvedBy: null,
      resolution: null,
      undo: null,
      resolvedAt: null,
    });

    await expect(
      h.engine.executor.executeUserApprovedEffect({
        actor: "user:1",
        action,
        payload: {
          kind: "publish_branch",
          environmentId: "env_master" as EnvironmentId,
          projectId: "t3p_1" as ProjectId,
          threadId: "thr_1" as ThreadId,
          branch: "main",
          force: true, // mutated!
        },
      }),
    ).rejects.toThrow(/Approved effect payload digest/);
  });

  it("3-scope MCP isolation (Root, Space, Widget Builder); no disk credentials and locked permission settings written across all workspaces", async () => {
    const h = createTestHarness();
    cleanups.push(() => {
      h.engine.stop();
      Fs.rmSync(h.tmpDir, { recursive: true, force: true });
    });
    await h.engine.start();

    const p1 = (await h.engine.handleRpc(FULL_USER, ECHO_RPC_METHODS.spacesCreate, {
      mutationId: "p1",
      name: "Space 1",
      color: "#111",
    })) as Space;
    const p2 = (await h.engine.handleRpc(FULL_USER, ECHO_RPC_METHODS.spacesCreate, {
      mutationId: "p2",
      name: "Space 2",
      color: "#222",
    })) as Space;

    const g2 = h.engine.store.goals.createGoal({ actor: "test", spaceId: p2.id, title: "P2 Goal" });
    const rootBinding = await h.engine.orchestratorThreads.ensureOrchestratorWorkspace(null);
    const p1Binding = await h.engine.orchestratorThreads.ensureOrchestratorWorkspace(p1.id);
    const widgetBinding = await h.engine.orchestratorThreads.ensureWidgetBuilderWorkspace(
      "i7-root-widget" as WidgetSlug,
      { title: "Root Widget", targetBoardLabel: "Root · Board" },
    );

    // Widget builder workspace lives under <echo-home>/widget-builders/<slug>, separate from orchestrators/
    expect(widgetBinding.scope).toBe("widget");
    expect(widgetBinding.widgetSlug).toBe("i7-root-widget");
    expect(widgetBinding.workspacePath).toBe(
      Path.join(h.tmpDir, "widget-builders", "i7-root-widget"),
    );

    // Root, Space, AND Widget Builder workspaces have no .mcp.json and have locked .claude/settings.local.json
    const expectedDeniedTools = [
      "Bash(*)",
      "Edit(*)",
      "Write(*)",
      "MultiEdit(*)",
      "NotebookEdit(*)",
      "WebFetch(*)",
      "WebSearch(*)",
      "Read(*)",
      "Glob(*)",
      "Grep(*)",
      "LS(*)",
      "Agent(*)",
      "Task(*)",
    ];
    for (const binding of [rootBinding, p1Binding, widgetBinding]) {
      expect(Fs.existsSync(Path.join(binding.workspacePath, ".mcp.json"))).toBe(false);
      const claudeSettings = JSON.parse(
        Fs.readFileSync(Path.join(binding.workspacePath, ".claude", "settings.local.json"), "utf8"),
      );
      expect(claudeSettings.enableAllProjectMcpServers).toBe(false);
      expect(claudeSettings.permissions.disableBypassPermissionsMode).toBe("disable");
      expect(claudeSettings.permissions.disableAutoMode).toBe("disable");
      expect(claudeSettings.permissions.allow).toEqual(["mcp__echo__*"]);
      for (const denied of expectedDeniedTools) {
        expect(claudeSettings.permissions.deny).toContain(denied);
      }
    }

    // Orchestrator briefs direct widget requests to echo_build_widget (no inline SDK editing)
    for (const binding of [rootBinding, p1Binding]) {
      const brief = Fs.readFileSync(Path.join(binding.workspacePath, "CLAUDE.md"), "utf8");
      expect(brief).toContain("echo_build_widget");
      expect(brief).not.toContain("echo_upsert_widget");
    }

    // Widget Builder brief has full SDK guide locked to its slug + completed-only guidance
    const widgetBrief = Fs.readFileSync(
      Path.join(widgetBinding.workspacePath, "CLAUDE.md"),
      "utf8",
    );
    expect(widgetBrief).toContain("i7-root-widget");
    expect(widgetBrief).toContain("echo_read_widget");
    expect(widgetBrief).toContain("echo_upsert_widget");
    expect(widgetBrief).toContain("echo_check_widget");
    expect(widgetBrief).toContain("ui.audio");
    expect(widgetBrief).toContain("completed: true");

    // Space 1 orchestrator cannot propose check on Space 2's goal or edit widgets inline
    await expect(
      h.engine.mcpServer.callTool(p1Binding, "echo_propose_check", {
        goalId: g2.id,
        text: "Cross-space check",
        decider: "human",
      }),
    ).rejects.toThrow(/Scope violation/);
    await expect(
      h.engine.mcpServer.callTool(p1Binding, "echo_read_widget", { slug: "i7-root-widget" }),
    ).rejects.toThrow(/Scope violation/);

    // Root orchestrator cannot call space-mutating tools OR inline widget edit tools
    for (const forbidden of [
      ["echo_create_action", { kind: "input", ask: "Illegal", summary: "Illegal" }],
      [
        "echo_launch_thread",
        { environmentId: "env_master", projectId: "t3p_1", prompt: "Illegal", purpose: "work" },
      ],
      [
        "echo_merge_pr",
        {
          environmentId: "env_master",
          projectId: "t3p_1",
          pullRequestNumber: 1,
          targetBranch: "main",
          expectedHeadSha: "sha",
          method: "squash",
        },
      ],
      ["echo_read_widget", { slug: "i7-root-widget" }],
      ["echo_check_widget", { slug: "i7-root-widget" }],
    ] as const) {
      await expect(
        h.engine.mcpServer.callTool(rootBinding, forbidden[0], forbidden[1]),
      ).rejects.toThrow(/Scope violation/);
    }

    // Root orchestrator CAN call echo_route and echo_build_widget
    const routed = (await h.engine.mcpServer.callTool(rootBinding, "echo_route", {
      targetSpaceId: p1.id,
      message: "Check P1 status",
    })) as { routed: boolean; routeId: string };
    expect(routed.routed).toBe(true);
    expect(h.engine.wakeDispatcher.getActiveWake(p1.id)?.reason).toBe(
      "Routed from Root: " + routed.routeId,
    );
    expect(h.engine.wakeDispatcher.inbox.readRoute(p1.id, routed.routeId).message).toBe(
      "Check P1 status",
    );
    expect(() => h.engine.wakeDispatcher.inbox.readRoute(p2.id, routed.routeId)).toThrow(
      /Unknown route/,
    );

    const buildStarted = (await h.engine.mcpServer.callTool(rootBinding, "echo_build_widget", {
      prompt: "Create a simple root widget",
      slug: "i7-root-widget",
      placeOnRootBoard: true,
    })) as { slug: string; status: string; settingsPath: string };
    expect(buildStarted.slug).toBe("i7-root-widget");
    expect(buildStarted.status).toBe("building");
    expect(buildStarted.settingsPath).toBe("/settings/widgets/i7-root-widget");

    // Widget Builder token CAN upsert its own widget, and CANNOT access another slug or call orchestrator tools
    const savedWidget = (await h.engine.mcpServer.callTool(widgetBinding, "echo_upsert_widget", {
      slug: "i7-root-widget",
      commitMessage: "Create root widget",
      files: {
        "widget.json": JSON.stringify({
          schemaVersion: 1,
          id: "i7-root-widget",
          title: "Root Widget",
          icon: "radio",
          sizes: ["l"],
          defaultSize: "l",
          refreshSeconds: 60,
          capabilities: {},
        }),
        "index.ts": `import { defineWidget, ui } from "@echo/widget-sdk"; export default defineWidget({ async read() { return {}; }, render() { return ui.empty("ok"); } });`,
      },
    })) as { slug: string; status: string; completed: boolean };
    expect(savedWidget.slug).toBe("i7-root-widget");
    expect(savedWidget.status).toBe("ok");
    expect(savedWidget.completed).toBe(true);

    await expect(
      h.engine.mcpServer.callTool(widgetBinding, "echo_read_widget", { slug: "other-widget" }),
    ).rejects.toThrow(/Scope violation/);
    await expect(
      h.engine.mcpServer.callTool(widgetBinding, "echo_route", {
        targetSpaceId: p1.id,
        message: "Nope",
      }),
    ).rejects.toThrow(/Scope violation/);

    // Non-loopback MCP HTTP request rejected with 403
    const nonLoopback = await h.engine.mcpServer.handleRequest({
      bearerToken: p1Binding.token,
      isLoopback: false,
      body: { method: "tools/list", id: 1 },
    });
    expect(nonLoopback.status).toBe(403);
  });

  it("EvidenceResolver caps raw diffs at 256 KB, tags model blocks 'orchestrator'; dismissed link never re-suggested", async () => {
    const h = createTestHarness();
    cleanups.push(() => {
      h.engine.stop();
      Fs.rmSync(h.tmpDir, { recursive: true, force: true });
    });
    await h.engine.start();

    const blocks = await h.engine.evidence.resolve([
      {
        kind: "note",
        tone: "info",
        title: "Model note",
        body: "Looks good",
      },
      {
        kind: "thread_diff",
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_1" as ThreadId,
      },
    ]);

    expect(blocks[0]?.provenance.source).toBe("orchestrator");
    const totalBytes = Buffer.byteLength(JSON.stringify(blocks), "utf8");
    expect(totalBytes).toBeLessThanOrEqual(MAX_ACTION_EVIDENCE_BYTES);

    // dismissed ThreadLink suggestion is never re-suggested
    const proj = h.engine.store.createSpace({
      actor: "test",
      name: "Dismissed links",
      color: "#000",
    });
    const goal = h.engine.store.goals.createGoal({ actor: "test", spaceId: proj.id, title: "G" });
    const check = h.engine.store.goals.createCheck({
      actor: "test",
      goalId: goal.id,
      text: "C",
      decider: "human",
      verifierConfig: { kind: "none" },
    });

    const suggested = h.engine.store.goals.upsertThreadLink({
      actor: "orch",
      checkId: check.id,
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_9" as ThreadId,
      role: "works_for",
      status: "suggested",
      createdBy: "echo",
    });
    expect(suggested).not.toBeNull();

    await h.engine.handleRpc(FULL_USER, ECHO_RPC_METHODS.linksDismissSuggestion, {
      mutationId: "m_dismiss",
      linkId: suggested!.id,
      role: suggested!.role,
    });

    const reSuggested = h.engine.store.goals.upsertThreadLink({
      actor: "orch",
      checkId: check.id,
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_9" as ThreadId,
      role: "works_for",
      status: "suggested",
      createdBy: "echo",
    });
    expect(reSuggested).toBeNull();
  });
});
