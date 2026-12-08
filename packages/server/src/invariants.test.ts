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
  type EchoProject,
  type EnvironmentId,
  type Goal,
  type GoalCheck,
  type ProjectId,
  type RunId,
  type ThreadId,
  type WidgetSlug,
} from "@echo/contracts";
import { EchoEngine } from "./api/EchoEngine.ts";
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
  const executedCommands: Array<{ commandId: string; kind: string; preCommittedCount: number }> = [];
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
    registerOrchestratorMcp: async (input) => {
      Fs.mkdirSync(input.workspacePath, { recursive: true });
      Fs.writeFileSync(
        Path.join(input.workspacePath, ".mcp.json"),
        JSON.stringify({ url: input.mcpUrl, token: input.bearerToken }),
        "utf8",
      );
    },
    revokeMasterSession: async () => true,
  };

  let engineRef: EchoEngine | null = null;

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
    revokeWorkerSession: async () => true,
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
      patch: "a".repeat(300_000), // intentionally over 256 KB to test truncation (I11)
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
    runApprovedCommand: async () => ({ exitCode: 0, stdout: "ok", stderr: "" }),
    executeEffect: async (effect, t3CommandId) => {
      const preCommittedCount = engineRef ? engineRef.store.listExecutingEffects().length : 0;
      executedCommands.push({ commandId: t3CommandId, kind: effect.kind, preCommittedCount });
      return { threadId: "thr_launched" as ThreadId };
    },
    askSideChat: async () => ({ answer: "Side answer", sideChatThreadId: null }),
    sendMasterOrchestratorWake: async () => ({
      threadId: "thr_orch" as ThreadId,
      runId: "run_1" as RunId,
    }),
  };

  const engine = new EchoEngine({ host, gateway, disableBackgroundTimers: true });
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

describe("Echo Structural Invariants (I1–I13)", () => {
  it("I1: Orchestrator has no MCP tool to mark check.met or edit policy; system caller rejected", async () => {
    const h = createTestHarness();
    cleanups.push(() => {
      h.engine.stop();
      Fs.rmSync(h.tmpDir, { recursive: true, force: true });
    });
    await h.engine.start();

    expect(ECHO_MCP_TOOL_NAMES).not.toContain("echo_mark_check_met");
    expect(ECHO_MCP_TOOL_NAMES).not.toContain("echo_update_policy");

    const proj = (await h.engine.handleRpc(FULL_USER, ECHO_RPC_METHODS.projectsCreate, {
      mutationId: "m1",
      name: "Alpha",
      color: "#6366f1",
    })) as EchoProject;
    const goal = (await h.engine.handleRpc(FULL_USER, ECHO_RPC_METHODS.goalsCreate, {
      mutationId: "m2",
      echoProjectId: proj.id,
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
      h.engine.store.updateCheck("orchestrator:test", "system", check.id, { met: true }),
    ).toThrow(/Invariant I1/);
  });

  it("I2: Check with decider='echo' and verifierKind='none' is structurally impossible", async () => {
    const h = createTestHarness();
    cleanups.push(() => {
      h.engine.stop();
      Fs.rmSync(h.tmpDir, { recursive: true, force: true });
    });
    await h.engine.start();

    const proj = h.engine.store.createProject({ actor: "test", name: "Beta", color: "#000" });
    const goal = h.engine.store.createGoal({ actor: "test", echoProjectId: proj.id, title: "G" });

    expect(() =>
      h.engine.store.createCheck({
        actor: "test",
        goalId: goal.id,
        text: "Bad check",
        decider: "echo",
        verifierConfig: { kind: "none" },
      }),
    ).toThrow(/Invariant I2/);
  });

  it("I3: Marking a check 'Not met after all' sets heldOpen=true and blocks CheckVerifier auto-met", async () => {
    const h = createTestHarness();
    cleanups.push(() => {
      h.engine.stop();
      Fs.rmSync(h.tmpDir, { recursive: true, force: true });
    });
    await h.engine.start();

    const proj = h.engine.store.createProject({ actor: "test", name: "Gamma", color: "#000" });
    const goal = h.engine.store.createGoal({ actor: "test", echoProjectId: proj.id, title: "G" });
    const check = h.engine.store.createCheck({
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
    expect(h.engine.store.getCheck(check.id)?.met).toBe(true);

    // User says "Not met after all"
    await h.engine.handleRpc(FULL_USER, ECHO_RPC_METHODS.checksMarkUnmet, {
      mutationId: "m_unmet",
      checkId: check.id,
    });
    const afterUnmet = h.engine.store.getCheck(check.id)!;
    expect(afterUnmet.met).toBe(false);
    expect(afterUnmet.heldOpen).toBe(true);

    // Re-running verifier must NOT flip met back to true while heldOpen=true
    const res = await h.engine.checkVerifier.verifyCheck(check.id);
    expect(res.skippedReason).toBe("held_open");
    expect(h.engine.store.getCheck(check.id)?.met).toBe(false);

    // Clearing hold allows verifier to re-mark met
    await h.engine.handleRpc(FULL_USER, ECHO_RPC_METHODS.checksClearHold, {
      mutationId: "m_clear",
      checkId: check.id,
    });
    expect(h.engine.store.getCheck(check.id)?.heldOpen).toBe(false);
    expect(h.engine.store.getCheck(check.id)?.met).toBe(true);
  });

  it("I4 & I5: Effect committed BEFORE execution and user approval verifies payloadDigest", async () => {
    const h = createTestHarness();
    cleanups.push(() => {
      h.engine.stop();
      Fs.rmSync(h.tmpDir, { recursive: true, force: true });
    });
    await h.engine.start();

    const proj = h.engine.store.createProject({ actor: "test", name: "Delta", color: "#000" });
    const res = await h.engine.executor.proposeAutomatedEffect({
      actor: "orchestrator:delta",
      echoProjectId: proj.id,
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
    // I4: EFFECT row was already committed as `executing` BEFORE gateway.executeEffect ran!
    expect(h.executedCommands[0]?.preCommittedCount).toBe(1);

    // I5: Tampered payload fails digest check
    const action: Action = h.engine.store.upsertAction("test", {
      echoProjectId: proj.id,
      checkId: null,
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_1" as ThreadId,
      source: "orchestrator",
      sourceRef: null,
      dedupeKey: "test_i5",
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
    ).rejects.toThrow(/Invariant I5/);
  });

  it("I7 & I10: 3-scope MCP isolation (Home, Project, Widget Builder); .mcp.json & locked permission settings written across all workspaces", async () => {
    const h = createTestHarness();
    cleanups.push(() => {
      h.engine.stop();
      Fs.rmSync(h.tmpDir, { recursive: true, force: true });
    });
    await h.engine.start();

    const p1 = (await h.engine.handleRpc(FULL_USER, ECHO_RPC_METHODS.projectsCreate, {
      mutationId: "p1",
      name: "Project 1",
      color: "#111",
    })) as EchoProject;
    const p2 = (await h.engine.handleRpc(FULL_USER, ECHO_RPC_METHODS.projectsCreate, {
      mutationId: "p2",
      name: "Project 2",
      color: "#222",
    })) as EchoProject;

    const g2 = h.engine.store.createGoal({ actor: "test", echoProjectId: p2.id, title: "P2 Goal" });
    const homeBinding = await h.engine.orchestratorThreads.ensureOrchestratorWorkspace(null);
    const p1Binding = await h.engine.orchestratorThreads.ensureOrchestratorWorkspace(p1.id);
    const widgetBinding = await h.engine.orchestratorThreads.ensureWidgetBuilderWorkspace(
      "i7-home-widget" as WidgetSlug,
      { title: "Home Widget", targetBoardLabel: "Home · Board" },
    );

    // Widget builder workspace lives under <echo-home>/widget-builders/<slug>, separate from orchestrators/
    expect(widgetBinding.scope).toBe("widget");
    expect(widgetBinding.widgetSlug).toBe("i7-home-widget");
    expect(widgetBinding.workspacePath).toBe(
      Path.join(h.tmpDir, "widget-builders", "i7-home-widget"),
    );

    // I10: Home, Project, AND Widget Builder workspaces all have .mcp.json and locked .claude/settings.local.json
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
    for (const binding of [homeBinding, p1Binding, widgetBinding]) {
      expect(Fs.existsSync(Path.join(binding.workspacePath, ".mcp.json"))).toBe(true);
      const claudeSettings = JSON.parse(
        Fs.readFileSync(Path.join(binding.workspacePath, ".claude", "settings.local.json"), "utf8"),
      );
      expect(claudeSettings.enableAllProjectMcpServers).toBe(true);
      expect(claudeSettings.permissions.disableBypassPermissionsMode).toBe("disable");
      expect(claudeSettings.permissions.disableAutoMode).toBe("disable");
      expect(claudeSettings.permissions.allow).toEqual(["mcp__echo__*"]);
      for (const denied of expectedDeniedTools) {
        expect(claudeSettings.permissions.deny).toContain(denied);
      }
    }

    // Orchestrator briefs direct widget requests to echo_build_widget (no inline SDK editing)
    for (const binding of [homeBinding, p1Binding]) {
      const brief = Fs.readFileSync(Path.join(binding.workspacePath, "CLAUDE.md"), "utf8");
      expect(brief).toContain("echo_build_widget");
      expect(brief).not.toContain("echo_upsert_widget");
    }

    // Widget Builder brief has full SDK guide locked to its slug + completed-only guidance
    const widgetBrief = Fs.readFileSync(Path.join(widgetBinding.workspacePath, "CLAUDE.md"), "utf8");
    expect(widgetBrief).toContain("i7-home-widget");
    expect(widgetBrief).toContain("echo_read_widget");
    expect(widgetBrief).toContain("echo_upsert_widget");
    expect(widgetBrief).toContain("echo_check_widget");
    expect(widgetBrief).toContain("ui.audio");
    expect(widgetBrief).toContain("completed: true");

    // I7: Project 1 orchestrator cannot propose check on Project 2's goal or edit widgets inline
    await expect(
      h.engine.mcpServer.callTool(p1Binding, "echo_propose_check", {
        goalId: g2.id,
        text: "Cross-project check",
        decider: "human",
      }),
    ).rejects.toThrow(/Invariant I7/);
    await expect(
      h.engine.mcpServer.callTool(p1Binding, "echo_read_widget", { slug: "i7-home-widget" }),
    ).rejects.toThrow(/Invariant I7/);

    // I7: Home orchestrator cannot call project-mutating tools OR inline widget edit tools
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
      ["echo_read_widget", { slug: "i7-home-widget" }],
      ["echo_check_widget", { slug: "i7-home-widget" }],
    ] as const) {
      await expect(
        h.engine.mcpServer.callTool(homeBinding, forbidden[0], forbidden[1]),
      ).rejects.toThrow(/Invariant I7/);
    }

    // Home orchestrator CAN call echo_route and echo_build_widget
    const routed = (await h.engine.mcpServer.callTool(homeBinding, "echo_route", {
      targetProjectId: p1.id,
      message: "Check P1 status",
    })) as { routed: boolean };
    expect(routed.routed).toBe(true);

    const buildStarted = (await h.engine.mcpServer.callTool(homeBinding, "echo_build_widget", {
      prompt: "Create a simple home widget",
      slug: "i7-home-widget",
      placeOnHomeBoard: true,
    })) as { slug: string; status: string; settingsPath: string };
    expect(buildStarted.slug).toBe("i7-home-widget");
    expect(buildStarted.status).toBe("building");
    expect(buildStarted.settingsPath).toBe("/settings/widgets/i7-home-widget");

    // Widget Builder token CAN upsert its own widget, and CANNOT access another slug or call orchestrator tools
    const savedWidget = (await h.engine.mcpServer.callTool(widgetBinding, "echo_upsert_widget", {
      slug: "i7-home-widget",
      commitMessage: "Create home widget",
      files: {
        "widget.json": JSON.stringify({
          schemaVersion: 1,
          id: "i7-home-widget",
          title: "Home Widget",
          icon: "radio",
          sizes: ["l"],
          defaultSize: "l",
          refreshSeconds: 60,
          capabilities: {},
        }),
        "index.ts": `import { defineWidget, ui } from "@echo/widget-sdk"; export default defineWidget({ async read() { return {}; }, render() { return ui.empty("ok"); } });`,
      },
    })) as { slug: string; status: string; completed: boolean };
    expect(savedWidget.slug).toBe("i7-home-widget");
    expect(savedWidget.status).toBe("ok");
    expect(savedWidget.completed).toBe(true);

    await expect(
      h.engine.mcpServer.callTool(widgetBinding, "echo_read_widget", { slug: "other-widget" }),
    ).rejects.toThrow(/Invariant I7/);
    await expect(
      h.engine.mcpServer.callTool(widgetBinding, "echo_route", {
        targetProjectId: p1.id,
        message: "Nope",
      }),
    ).rejects.toThrow(/Invariant I7/);

    // Non-loopback MCP HTTP request rejected with 403
    const nonLoopback = await h.engine.mcpServer.handleRequest({
      bearerToken: p1Binding.token,
      isLoopback: false,
      body: { method: "tools/list", id: 1 },
    });
    expect(nonLoopback.status).toBe(403);
  });

  it("I11 & I13: EvidenceResolver caps raw diffs at 256 KB, tags model blocks 'orchestrator'; dismissed link never re-suggested", async () => {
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

    // I13: dismissed ThreadLink suggestion is never re-suggested
    const proj = h.engine.store.createProject({ actor: "test", name: "I13", color: "#000" });
    const goal = h.engine.store.createGoal({ actor: "test", echoProjectId: proj.id, title: "G" });
    const check = h.engine.store.createCheck({
      actor: "test",
      goalId: goal.id,
      text: "C",
      decider: "human",
      verifierConfig: { kind: "none" },
    });

    const suggested = h.engine.store.upsertThreadLink({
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
    });

    const reSuggested = h.engine.store.upsertThreadLink({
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
