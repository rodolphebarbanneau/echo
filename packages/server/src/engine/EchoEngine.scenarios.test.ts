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
  ECHO_RPC_METHODS,
  type EchoProject,
  type EnvironmentId,
  type Goal,
  type GoalCheck,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@echo/contracts";
import { EchoEngine } from "../api/EchoEngine.ts";
import type { GatewayThreadShell, T3Gateway } from "../fleet/T3Gateway.ts";
import type { EchoAuthenticatedUser, EchoHost } from "../host/EchoHost.ts";

const ADMIN_USER: EchoAuthenticatedUser = {
  sessionId: "sess_admin",
  subject: "owner",
  scopes: [
    AuthOrchestrationReadScope,
    AuthOrchestrationOperateScope,
    AuthSettingsWriteScope,
    AuthTerminalOperateScope,
    AuthAccessWriteScope,
  ],
};

const READONLY_USER: EchoAuthenticatedUser = {
  sessionId: "sess_ro",
  subject: "viewer",
  scopes: [AuthOrchestrationReadScope],
};

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

function createScenarioHarness() {
  const tmpDir = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-scenarios-"));
  let shells: Array<GatewayThreadShell> = [];
  let reviewReplies: Array<string> = ["REVIEW_FINDINGS: missing null check", "REVIEW_CLEAN"];
  let launchedSeq = 0;
  let prState: "open" | "merged" = "open";
  let revokedSessions: Array<string> = [];
  const secrets = new Map<string, string>();

  const host: EchoHost = {
    echoHome: tmpDir,
    masterEnvironmentId: "env_master" as EnvironmentId,
    masterLoopbackUrl: "http://127.0.0.1:3773",
    getMasterLoopbackToken: async () => "tok",
    getSecret: async (k) => secrets.get(k) ?? null,
    setSecret: async (k, v) => {
      secrets.set(k, v);
    },
    deleteSecret: async (k) => {
      secrets.delete(k);
    },
    registerOrchestratorMcp: async () => undefined,
    revokeMasterSession: async (sid) => {
      revokedSessions.push(`master:${sid}`);
      return true;
    },
  };

  const gateway: T3Gateway = {
    redeemPairingUrl: async () => ({
      environmentId: "env_worker_a" as EnvironmentId,
      endpointUrl: "http://10.0.0.5:3773",
      name: "GPU Worker",
      sessionToken: "secret_worker_tok",
      scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      t3Version: "0.1.14",
      capabilities: ["threads"],
    }),
    createScopedPairingCredential: async () => ({
      pairingUrl: "http://10.0.0.5:3773/pair#narrow",
      sessionId: "worker_sess_99",
    }),
    revokeWorkerSession: async (envId, sid) => {
      revokedSessions.push(`${envId}:${sid}`);
      return true;
    },
    pollShellDelta: async (envId, cursor) => ({
      environmentId: envId,
      cursor: cursor + 1,
      threads: shells.filter((s) => s.environmentId === envId),
    }),
    readThreadDigest: async (envId, threadId) => ({
      environmentId: envId,
      threadId,
      title: "Review thread",
      status: "completed",
      latestReply: reviewReplies.shift() ?? "REVIEW_CLEAN",
      pendingRequests: [],
      changedFiles: [],
      pullRequests: [],
    }),
    readThreadDiff: async () => ({
      repository: "org/app",
      fromBranch: "feat/checkout",
      toBranch: "main",
      additions: 24,
      deletions: 4,
      files: [{ path: "src/checkout.ts", additions: 24, deletions: 4 }],
      patch: "+export function checkout() {}",
      truncated: false,
    }),
    readPullRequest: async () => ({
      number: 101,
      repository: "org/app",
      title: "Checkout",
      state: prState,
      headSha: "1234567890",
      baseBranch: "main",
      url: "https://github.com/org/app/pull/101",
      checks: [{ name: "tests", status: "ok", detail: "12 passed" }],
      allChecksGreen: true,
    }),
    checkFileExists: async () => true,
    runApprovedCommand: async () => ({ exitCode: 0, stdout: "PASS", stderr: "" }),
    executeEffect: async (eff) => {
      if (eff.kind === "launch_thread") {
        launchedSeq += 1;
        return { threadId: `thr_auto_${launchedSeq}` as ThreadId };
      }
      return {};
    },
    askSideChat: async () => ({ answer: "It only touches checkout.ts", sideChatThreadId: null }),
    sendMasterOrchestratorWake: async () => ({
      threadId: "thr_orch_1" as ThreadId,
      runId: "run_orch_1" as RunId,
    }),
  };

  const engine = new EchoEngine({
    host,
    gateway,
    disableBackgroundTimers: true,
    wakeCoalesceMs: 10,
    wakeMaxCoalesceMs: 20,
  });

  cleanups.push(() => {
    engine.stop();
    Fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  return {
    engine,
    secrets,
    revokedSessions,
    setShells: (next: Array<GatewayThreadShell>) => {
      shells = next;
    },
    setPrState: (next: "open" | "merged") => {
      prState = next;
    },
  };
}

describe("EchoEngine End-to-End Scenarios", () => {
  it("FleetMirror creates immediate Action on needs_input and auto-closes as external on input_resolved", async () => {
    const h = createScenarioHarness();
    await h.engine.start();

    h.setShells([
      {
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_w1" as ThreadId,
        projectId: "t3p_1" as ProjectId,
        title: "DB migration",
        status: "waiting",
        latestRunId: "run_1" as RunId,
        branch: "feat/mig",
        pendingRequests: [
          {
            requestId: "req_42",
            source: "t3_request",
            kind: "approval",
            title: "Run prisma migrate?",
            detail: "Applies schema changes",
            command: "npx prisma migrate deploy",
          },
        ],
        updatedAt: new Date().toISOString(),
      },
    ]);

    await h.engine.mirror.pollEnvironment("env_master" as EnvironmentId);
    const open = h.engine.store.listActions({ status: "open" });
    expect(open).toHaveLength(1);
    expect(open[0]?.kind).toBe("approval");
    expect(open[0]?.evidence[0]?.kind).toBe("command");

    // User answers directly in T3 Code -> pendingRequests clears
    h.setShells([
      {
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_w1" as ThreadId,
        projectId: "t3p_1" as ProjectId,
        title: "DB migration",
        status: "working",
        latestRunId: "run_1" as RunId,
        branch: "feat/mig",
        pendingRequests: [],
        updatedAt: new Date().toISOString(),
      },
    ]);
    await h.engine.mirror.pollEnvironment("env_master" as EnvironmentId);
    const updated = h.engine.store.getAction(open[0]!.id);
    expect(updated?.status).toBe("resolved");
    expect(updated?.resolvedBy).toBe("external");
  });

  it("ReviewLoop runs 2 review rounds (findings -> fix -> clean) and opens a Review Action with diff", async () => {
    const h = createScenarioHarness();
    await h.engine.start();

    const proj = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.projectsCreate, {
      mutationId: "p_rev",
      name: "Checkout",
      color: "#10b981",
    })) as EchoProject;

    h.engine.store.upsertManagedThread("test", {
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_work" as ThreadId,
      echoProjectId: proj.id,
      launchedByEcho: true,
      managed: true,
      purpose: "work",
      autoFollowUps: 0,
      reviewRound: 0,
    });

    // Work settles -> launches review round 1
    const r1 = await h.engine.reviewLoop.onThreadSettled({
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_work" as ThreadId,
      projectId: "t3p_1" as ProjectId,
      status: "completed",
    });
    expect(r1.state).toBe("launched_review");
    expect(r1.round).toBe(1);

    // Review round 1 returns findings -> sends findings back to work thread
    const r1Done = await h.engine.reviewLoop.onThreadSettled({
      environmentId: "env_master" as EnvironmentId,
      threadId: r1.reviewThreadId!,
      projectId: "t3p_1" as ProjectId,
      status: "completed",
    });
    expect(r1Done.state).toBe("sent_findings");

    // Work thread settles again -> launches review round 2
    const r2 = await h.engine.reviewLoop.onThreadSettled({
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_work" as ThreadId,
      projectId: "t3p_1" as ProjectId,
      status: "completed",
    });
    expect(r2.state).toBe("launched_review");
    expect(r2.round).toBe(2);

    // Review round 2 returns REVIEW_CLEAN -> opens Review Action with live diff!
    const r2Done = await h.engine.reviewLoop.onThreadSettled({
      environmentId: "env_master" as EnvironmentId,
      threadId: r2.reviewThreadId!,
      projectId: "t3p_1" as ProjectId,
      status: "completed",
    });
    expect(r2Done.state).toBe("ready_for_human");
    expect(r2Done.action?.kind).toBe("review");
    expect(r2Done.action?.evidence[0]?.kind).toBe("change");
  });

  it("Goal auto-achieves when verifier turns true and automatically reopens if verifier reverts", async () => {
    const h = createScenarioHarness();
    await h.engine.start();

    const proj = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.projectsCreate, {
      mutationId: "p_goal",
      name: "Billing",
      color: "#6366f1",
    })) as EchoProject;
    const goal = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.goalsCreate, {
      mutationId: "g1",
      echoProjectId: proj.id,
      title: "Land PR #101",
    })) as Goal;
    const check = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.checksCreate, {
      mutationId: "c1",
      goalId: goal.id,
      text: "PR #101 merged",
      decider: "echo",
      verifierConfig: {
        kind: "pr_merged",
        environmentId: "env_master" as EnvironmentId,
        projectId: "t3p_1" as ProjectId,
        pullRequestNumber: 101,
      },
    })) as GoalCheck;

    await h.engine.checkVerifier.verifyCheck(check.id);
    expect(h.engine.store.getGoal(goal.id)?.status).toBe("active");

    h.setPrState("merged");
    await h.engine.checkVerifier.verifyCheck(check.id);
    expect(h.engine.store.getCheck(check.id)?.met).toBe(true);
    expect(h.engine.store.getGoal(goal.id)?.status).toBe("achieved");

    // Verifier reverts (e.g. PR reopened) -> Goal automatically reopens!
    h.setPrState("open");
    await h.engine.checkVerifier.verifyCheck(check.id);
    expect(h.engine.store.getCheck(check.id)?.met).toBe(false);
    expect(h.engine.store.getGoal(goal.id)?.status).toBe("active");
  });

  it("RPC enforces T3 scopes, mutation idempotency, and Fleet enrolment + revocation", async () => {
    const h = createScenarioHarness();
    await h.engine.start();

    // Missing scope rejected with insufficient_scope
    await expect(
      h.engine.handleRpc(READONLY_USER, ECHO_RPC_METHODS.projectsCreate, {
        mutationId: "m_ro",
        name: "No",
        color: "#000",
      }),
    ).rejects.toThrow(/requires scope/);

    // Mutation idempotency returns exact same project on retry
    const first = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.projectsCreate, {
      mutationId: "idem_1",
      name: "Idempotent",
      color: "#0ea5e9",
    })) as EchoProject;
    const retry = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.projectsCreate, {
      mutationId: "idem_1",
      name: "Idempotent",
      color: "#0ea5e9",
    })) as EchoProject;
    expect(retry.id).toBe(first.id);
    expect(h.engine.store.listProjects()).toHaveLength(1);

    // Worker enrolment stores secret in EchoHost secret store, NOT in SQLite
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.fleetAddWorker, {
      mutationId: "w_add",
      pairingUrl: "http://10.0.0.5:3773/pair#abc",
    });
    expect(h.secrets.get("echo.worker.token.env_worker_a")).toBe("secret_worker_tok");

    // Device enrolment & single-step revocation across Master + worker
    const enrolled = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.fleetEnrolDevice, {
      mutationId: "dev_1",
      label: "Laptop",
    })) as { readonly device: { readonly id: string }; readonly credentials: ReadonlyArray<unknown> };
    expect(enrolled.credentials).toHaveLength(1);

    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.fleetRevokeDevice, {
      mutationId: "dev_rev",
      deviceId: enrolled.device.id,
    });
    expect(h.revokedSessions).toContain("master:sess_admin");
    expect(h.revokedSessions).toContain("env_worker_a:worker_sess_99");
  });
});
