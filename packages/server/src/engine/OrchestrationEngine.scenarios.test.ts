// oxlint-disable effecttsgo/node-builtin-import -- The integration fixture creates and removes isolated, on-disk state synchronously.
import { AutomationPausedError } from "../AutomationDispatches.ts";
import { nowIso } from "../time.ts";
import { buildWakeNotification } from "./WakePacket.ts";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  AuthAccessWriteScope,
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  AuthTerminalOperateScope,
} from "@t3tools/contracts";
import {
  ECHO_RPC_METHODS,
  reportDecisionContext,
  type RecoveryPage,
  type ActionId,
  type OrchestratorWork,
  type Space,
  type EnvironmentId,
  type FleetEnvironment,
  type Goal,
  type GoalCheck,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@echo/contracts";
import { OrchestrationEngine } from "../api/OrchestrationEngine.ts";
import { T3GatewayLive } from "../fleet/T3GatewayLive.ts";
import type {
  GatewayThreadShell,
  OrchestratorWakeNotification,
  T3Gateway,
} from "../fleet/T3Gateway.ts";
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

function createScenarioHarness(options?: {
  readonly dbPath?: string;
  readonly analyzeWorkerReport?: EchoHost["analyzeWorkerReport"];
}) {
  const tmpDir = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-scenarios-"));
  let shells: Array<GatewayThreadShell> = [];
  let reviewReplies: Array<string> = ["REVIEW_FINDINGS: missing null check", "REVIEW_CLEAN"];
  let launchedSeq = 0;
  let prState: "open" | "merged" = "open";
  let failNextEffect = false;
  let failReadPrForNumbers = new Set<number>();
  const revokedSessions: Array<string> = [];
  const executedEffects: Array<{ kind: string; payload: unknown; commandId: string }> = [];
  const orchestratorWakeCalls: Array<{
    orchestratorThreadId: ThreadId | null;
    prompt: string;
    title?: string;
    notification?: OrchestratorWakeNotification;
  }> = [];
  const secrets = new Map<string, string>();
  let masterPairSeq = 0;
  let masterOrchSeq = 0;

  const host: EchoHost = {
    ...(options?.analyzeWorkerReport ? { analyzeWorkerReport: options.analyzeWorkerReport } : {}),
    echoHome: tmpDir,
    masterEnvironmentId: "env_master" as EnvironmentId,
    masterLoopbackUrl: "http://127.0.0.1:3773",
    masterVersion: "0.1.14",
    getMasterLoopbackToken: async () => "tok",
    getSecret: async (k) => secrets.get(k) ?? null,
    setSecret: async (k, v) => {
      secrets.set(k, v);
    },
    deleteSecret: async (k) => {
      secrets.delete(k);
    },
    registerOrchestratorMcp: async () => undefined,
    issueMasterPairingCredential: async () => {
      masterPairSeq += 1;
      return {
        pairingUrl: `http://127.0.0.1:3773/pair?token=master_pair_${masterPairSeq}`,
        sessionId: `master_dev_sess_${masterPairSeq}`,
      };
    },
    revokeMasterSession: async (sid) => {
      revokedSessions.push(`master:${sid}`);
      return true;
    },
    ensureMasterOrchestratorThread: async (input) => {
      if (input.existingThreadId) {
        return { threadId: input.existingThreadId, projectId: "t3p_orch" as ProjectId };
      }
      masterOrchSeq += 1;
      return {
        threadId: `thr_master_orch_${masterOrchSeq}` as ThreadId,
        projectId: "t3p_orch" as ProjectId,
      };
    },
  };

  const gateway: T3Gateway = {
    redeemPairingUrl: async (_url, _expectedId, additional = []) => ({
      environmentId: "env_worker_a" as EnvironmentId,
      endpointUrl: "http://10.0.0.5:3773",
      name: "GPU Worker",
      sessionToken: "secret_worker_tok",
      scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope, ...additional],
      t3Version: "0.1.14",
      capabilities: ["threads"],
    }),
    createScopedPairingCredential: async () => ({
      pairingUrl: "http://10.0.0.5:3773/pair#narrow",
      sessionId: "worker_sess_99",
    }),
    revokeMachineSession: async (envId, sid) => {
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
    readPullRequest: async (_envId, _projId, prNumber) => {
      if (failReadPrForNumbers.has(prNumber)) {
        throw new Error(`Worker unreachable for PR #${prNumber}`);
      }
      return {
        number: prNumber,
        repository: "org/app",
        title: `PR #${prNumber}`,
        state: prState,
        headSha: "1234567890",
        baseBranch: "main",
        url: `https://github.com/org/app/pull/${prNumber}`,
        checks: [{ name: "tests", status: "ok", detail: "12 passed" }],
        allChecksGreen: true,
      };
    },
    checkFileExists: async () => true,
    runApprovedCommand: async () => ({
      exitCode: 0,
      stdout: "PASS",
      stderr: "",
      cwd: "/test",
      durationMs: 1,
      error: null,
    }),
    executeEffect: async (eff, commandId) => {
      executedEffects.push({ kind: eff.kind, payload: eff, commandId });
      if (failNextEffect) {
        failNextEffect = false;
        throw new Error("T3 worker connection refused");
      }
      if (eff.kind === "launch_thread") {
        launchedSeq += 1;
        return { threadId: `thr_auto_${launchedSeq}` as ThreadId };
      }
      return {};
    },
    sendMasterOrchestratorWake: async (input) => {
      orchestratorWakeCalls.push({
        orchestratorThreadId: input.orchestratorThreadId,
        prompt: input.prompt,
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.notification === undefined ? {} : { notification: input.notification }),
      });
      return {
        threadId: (input.orchestratorThreadId ?? "thr_orch_1") as ThreadId,
        runId: "run_orch_1" as RunId,
      };
    },
  };

  const engine = new OrchestrationEngine({
    host,
    gateway,
    ...(options?.dbPath ? { dbPath: options.dbPath } : {}),
    disableBackgroundTimers: true,
    wakeCoalesceMs: 10,
    wakeMaxCoalesceMs: 20,
  });

  cleanups.push(() => {
    try {
      engine.stop();
    } catch {
      // ignore if test already closed DB
    }
    Fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  return {
    engine,
    tmpDir,
    secrets,
    revokedSessions,
    executedEffects,
    orchestratorWakeCalls,
    setShells: (next: Array<GatewayThreadShell>) => {
      shells = next;
    },
    setPrState: (next: "open" | "merged") => {
      prState = next;
    },
    setReviewReplies: (replies: Array<string>) => {
      reviewReplies = [...replies];
    },
    setFailNextEffect: (v: boolean) => {
      failNextEffect = v;
    },
    setFailReadPrForNumbers: (nums: ReadonlyArray<number>) => {
      failReadPrForNumbers = new Set(nums);
    },
  };
}

async function scenarioWorker(
  text: string,
  dbPath?: string,
  analyzeWorkerReport?: EchoHost["analyzeWorkerReport"],
  setup?: (h: ReturnType<typeof createScenarioHarness>, space: Space) => void,
) {
  const h = createScenarioHarness({
    ...(dbPath ? { dbPath } : {}),
    ...(analyzeWorkerReport ? { analyzeWorkerReport } : {}),
  });
  await h.engine.start();
  const { store, mirror, wakeDispatcher } = h.engine;
  const space = store.createSpace({ actor: "test", name: "Team", color: "#222222" });
  const environmentId = "env_master" as EnvironmentId,
    threadId = "auth-worker" as ThreadId,
    projectId = "p1" as ProjectId;
  store.addSpaceProject("test", space.id, environmentId, projectId);
  store.updatePolicy("test", space.id, { reviewEnabled: false });
  store.upsertManagedThread("test", {
    environmentId,
    threadId,
    spaceId: space.id,
    managed: true,
    launchedByEcho: true,
    purpose: "work",
    autoFollowUps: 0,
    reviewRound: 0,
  });
  const shell: GatewayThreadShell = {
    environmentId,
    threadId,
    projectId,
    title: "Sign-in changes",
    status: "completed",
    latestRunId: "auth-run" as RunId,
    latestReply: text,
    branch: null,
    pendingRequests: [],
    updatedAt: nowIso(),
  };
  setup?.(h, space);
  h.setShells([shell]);
  await mirror.pollEnvironment(environmentId);
  const inbox = wakeDispatcher.inbox;
  const id = inbox.recent(space.id)[0]!.resultId;
  return {
    h,
    space,
    inbox,
    id,
    shell,
    db: store.database.db,
    report: () => inbox.read(space.id, id),
  };
}

async function settleDuringAnalysis({
  h,
  space,
  inbox,
  id,
  report,
}: Awaited<ReturnType<typeof scenarioWorker>>) {
  const dispatcher = h.engine.wakeDispatcher;
  expect((await dispatcher.flushScope(space.id))?.eventIds).toContain(id);
  dispatcher.markWakeSettled(space.id);
  expect(dispatcher.hasEvent(id)).toBe(false);
  expect(report().attempts).toBe(0);
  // Simulate another delivery receipt already in flight from before the
  // analysis pause. Recovery itself should never enqueue that second wake.
  dispatcher.enqueueWake({
    spaceId: space.id,
    events: [],
    reason: "Follow up on the worker report",
  });
  const next = await dispatcher.flushScope(space.id);
  expect(next?.status).toBe("delivered");
  inbox.delivered({ ...next!, eventIds: [id] }, [], new Map([[id, report().revision]]));
  dispatcher.markWakeSettled(space.id);
  inbox.recover();
  expect(report().attempts).toBe(0);
  expect(report().handledAt).toBeNull();
  expect(report().items.find((item) => item.id === "review")?.disposition).toBeUndefined();
  expect(
    h.engine.store.actions
      .listActions({ status: "open" })
      .some((a) => a.dedupeKey.startsWith("worker-recovery:")),
  ).toBe(false);
}

describe("Worker delivery boundaries", () => {
  it("rechecks management before a local send even if consent was restored", async () => {
    const { h, space, shell } = await scenarioWorker("Implemented the first change.");
    const { store, host } = h.engine;
    const { environmentId, threadId } = shell;
    const worker = store.getManagedThread(environmentId, threadId)!;
    const ready = Promise.withResolvers<void>();
    const sent: string[] = [];
    const gateway = new T3GatewayLive(
      {
        ...host,
        executeMasterEffect: async (_effect, commandId, _model, ensureRunning) => {
          await ready.promise;
          ensureRunning?.();
          sent.push(commandId);
          return { threadId };
        },
      },
      store,
    );
    const send = (id: string) =>
      gateway.executeEffect(
        { kind: "send_message", environmentId, threadId, message: "Proceed" },
        id,
        undefined,
        space.id,
      );
    const pending = send("original");
    store.upsertManagedThread("test", { ...worker, managed: false });
    store.upsertManagedThread("test", worker);
    ready.resolve();
    await expect(pending).rejects.toThrow(/assignment changed/u);
    await send("fresh");
    expect(sent).toEqual(["fresh"]);
  });

  it("counts parallel automatic follow-ups against the cap and releases failed sends", async () => {
    const { h, space, shell } = await scenarioWorker("Implemented the first change.");
    const { store, executor } = h.engine;
    const { environmentId, threadId } = shell;
    store.updatePolicy("test", space.id, {
      handleSmallThings: true,
      budgets: { ...store.getPolicy(space.id)!.budgets, maxAutoFollowUpsWithoutProgress: 1 },
    });
    const send = (message: string) =>
      executor.proposeAutomatedEffect({
        actor: "test",
        spaceId: space.id,
        wakeId: null,
        payload: { kind: "send_message", environmentId, threadId, message },
        askTitle: "Follow up",
        summary: message,
      });
    h.setFailNextEffect(true);
    const failed = await Promise.all([send("First"), send("Concurrent")]);
    expect(failed[1]).toMatchObject({ outcome: "refused", reason: expect.stringContaining("1/1") });
    expect(h.executedEffects).toHaveLength(1);
    expect(store.getManagedThread(environmentId, threadId)?.autoFollowUps).toBe(0);

    const accepted = await Promise.all([send("Retry"), send("Concurrent retry")]);
    expect(accepted.map((result) => result.outcome)).toEqual(["executed", "refused"]);
    expect(h.executedEffects).toHaveLength(2);
    expect(store.getManagedThread(environmentId, threadId)?.autoFollowUps).toBe(1);
    await expect(send("Over budget")).resolves.toMatchObject({ outcome: "refused" });
  });

  it("preserves review and dependent steps across two settlements during slow analysis", async () => {
    const pending = Promise.withResolvers<unknown>();
    const text = "Deploy after the decision.";
    const scenario = await scenarioWorker(text, undefined, () => pending.promise);
    const { db, space, inbox, id, report, h } = scenario;
    const state = () =>
      db.prepare("SELECT state FROM worker_job WHERE kind='analysis'").get()?.state;
    await expect.poll(state).toBe("running");
    const task = report().items.find((item) => item.kind === "task")!;
    expect(() => inbox.operationSource(space.id, id, task.id)).toThrow(/analysis/);
    await settleDuringAnalysis(scenario);
    expect(state()).toBe("running");
    pending.resolve({ complete: true, candidates: [{ quote: text, kind: "task" }] });
    await expect.poll(state).toBe("finished");
    expect(report().analysis).toBe("complete");
    inbox.recover();
    expect(h.engine.wakeDispatcher.hasEvent(id)).toBe(true);
    expect(inbox.wakeSummary(space.id, id)?.outstanding).toEqual([task.id, "review"]);
  });
  it("keeps the displayed Goal and route notifications free of internal syntax", () => {
    const { engine } = createScenarioHarness();
    const label = (reason: string) =>
      buildWakeNotification({ spaceId: null, reason, mirror: engine.mirror, events: [] }).summary;
    expect(label('goal_updated:goal_123456: Goal [goal_123456] "Fix the parser" (1 idle)')).toBe(
      'Goal progress check for "Fix the parser"',
    );
    expect(label("Routed from Root: route_123456")).toBe("Routed request from Root");
    expect(label("Space report: route_123456")).toBe("A Space returned an update");
  });
  it("discovers mixed decisions, isolates private setup, and preserves independent work through restart", async () => {
    const folder = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-decision-"));
    cleanups.push(() => Fs.rmSync(folder, { recursive: true, force: true }));
    const dbPath = Path.join(folder, "state.db");
    const { h, report, inbox, space, id, db } = await scenarioWorker(
      "Authentication works. Add integration tests. Investigate intermittent CI failures. We still need a decision between 7 and 30 days for sessions. Production access is missing. Deploy after these are resolved.",
      dbPath,
    );
    await expect.poll(() => report().analysis).toBe("complete");
    const items = report().items;
    const tasks = items.filter((i) => i.kind === "task");
    expect(tasks.map((i) => i.text)).toEqual([
      "Add integration tests.",
      "Investigate intermittent CI failures.",
      "Deploy after these are resolved.",
    ]);
    expect(() => inbox.operationSource(space.id, id, tasks[2]!.id)).toThrow(/prerequisite/);
    expect(inbox.operationSource(space.id, id, tasks[0]!.id).resultId).toBe(id);
    const actions = h.engine.store.actions.listActions({ status: "open" });
    expect(actions).toHaveLength(2);
    const question = actions.find((a) => a.ask.includes("30 days"))!;
    expect(question.effect).toBeNull();
    expect(actions.find((a) => a.id !== question.id)?.ask).toMatch(
      /private setup|open a supervised browser on/iu,
    );
    expect(() =>
      inbox.account(space.id, id, tasks[0]!.id, "action", "unrelated", question.id),
    ).toThrow();
    expect(() =>
      inbox.account(space.id, id, tasks[0]!.id, "handled", "Everything looks good now."),
    ).toThrow();
    const payload = {
      actionId: question.id,
      mutationId: "duration",
      resolution: { note: "7 days" },
    };
    await Promise.all(
      [1, 2].map(() => h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, payload)),
    );
    await expect
      .poll(() => db.prepare("SELECT state FROM action_delivery").get()?.state)
      .toBe("waiting");
    expect(h.executedEffects).toHaveLength(1);
    expect(h.executedEffects[0]?.payload).toMatchObject({
      kind: "send_message",
      message: expect.stringContaining("7 days"),
    });
    h.engine.stop();
    const after = createScenarioHarness({ dbPath });
    await after.engine.start();
    await after.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, payload);
    await expect(
      after.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
        ...payload,
        resolution: { note: "30 days" },
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(after.executedEffects).toHaveLength(0);
    expect(after.engine.store.actions.listActions({ status: "open" })).toHaveLength(1);
  });
  it("delivers document decisions by report key once, preserving independent answers and authorized context", async () => {
    const report = {
      version: 1,
      outcome: "partial",
      summary: "Choose the document formats.",
      changes: [],
      verification: [],
      nextSteps: [],
      blockers: [],
      evidence: [
        { key: "index", description: "The glossary needs an index." },
        { key: "examples", description: "The guide includes examples." },
      ],
      decisions: ["guide", "glossary"].map((key, i) => ({
        key,
        question: "Which format?",
        allowCustom: false,
        options: (i ? ["PDF", "HTML"] : ["HTML", "PDF"]).map((label) => ({ key: label, label })),
        evidenceKeys: [i ? "index" : "examples"],
      })),
    };
    const { h, shell } = await scenarioWorker(
      "```echo-report\n" + JSON.stringify(report) + "\n```",
    );
    const { store } = h.engine;
    const action = store.actions.listActions({ status: "open" })[0]!;
    const context = () =>
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsWorkerContext, {
        actionId: action.id,
      });
    const [guide, glossary] = action.steps;
    const facts = [
      { stepId: guide!.id, facts: ["The guide includes examples."] },
      { stepId: glossary!.id, facts: ["The glossary needs an index."] },
    ];
    await expect(context()).resolves.toMatchObject(facts);
    const resolve = (answers: Record<string, string>) =>
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
        actionId: action.id,
        mutationId: "save-document-decisions",
        resolution: { answers },
      });
    await expect(resolve({ [guide!.id]: "HTML" })).rejects.toMatchObject({ code: "invalid_input" });
    expect(h.executedEffects).toHaveLength(0);
    const answers = { [glossary!.id]: "PDF", [guide!.id]: "HTML" };
    await resolve(answers);
    await resolve(answers);
    await expect.poll(() => h.executedEffects.length).toBe(1);
    expect(h.executedEffects[0]?.payload).toMatchObject({
      kind: "send_message",
      message: expect.stringContaining(
        "[guide] Which format? HTML\n- [glossary] Which format? PDF",
      ),
    });
    await expect(context()).resolves.toMatchObject(facts);
    store.fleet.saveEnvironment("test", {
      ...store.fleet.getEnvironment(shell.environmentId)!,
      status: "retrying",
    });
    await expect(context()).resolves.toEqual([]);
  });

  function questionReport(grouped: boolean) {
    const report = {
      version: 1,
      outcome: "partial",
      summary: "Planning the release.",
      changes: [],
      verification: [],
      evidence: [],
      blockers: [],
      nextSteps: [],
      decisions: [
        {
          key: "region",
          question: "Which region?",
          allowCustom: false,
          options: [
            { key: "east", label: "East" },
            { key: "west", label: "West" },
          ],
          evidenceKeys: [],
        },
        { key: "day", question: "Which day?", allowCustom: true, options: [], evidenceKeys: [] },
      ].slice(0, grouped ? 2 : 1),
    };
    return "```echo-report\n" + JSON.stringify(report) + "\n```";
  }

  it("sends a mixed form with an extra note once after an offline retry", async () => {
    const { h, db, shell, inbox } = await scenarioWorker(questionReport(true));
    const { store } = h.engine;
    const question = store.actions.listActions({ status: "open" })[0]!;
    expect(question.steps).toMatchObject([
      { kind: "choice", allowCustomAnswer: false },
      { kind: "text" },
    ]);
    const [region, day] = question.steps;
    const resolve = (choice: string) =>
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
        actionId: question.id,
        mutationId: "release-" + choice,
        resolution: {
          answers: { [region!.id]: choice, [day!.id]: "Monday" },
          note: "Use the morning window.",
        },
      });
    const machine = store.fleet.getEnvironment(shell.environmentId)!;
    store.fleet.saveEnvironment("test", { ...machine, status: "retrying" });
    const read = vi.spyOn(inbox, "read");
    await expect(resolve("North")).rejects.toMatchObject({ code: "invalid_input" });
    await expect(resolve("West")).rejects.toThrow(/offline.*Nothing was sent.*try again/u);
    expect(store.actions.getAction(question.id)?.status).toBe("open");
    expect(db.prepare("SELECT count(*) n FROM action_delivery").get()?.n).toBe(0);
    expect(h.executedEffects).toHaveLength(0);
    store.fleet.saveEnvironment("test", machine);
    await resolve("West");
    await resolve("West");
    expect(read).not.toHaveBeenCalled();
    await expect.poll(() => h.executedEffects.length).toBe(1);
    expect(h.executedEffects[0]?.payload).toMatchObject({
      kind: "send_message",
      message: expect.stringContaining("Which region? West\n- Which day? Monday"),
    });
    expect(h.executedEffects[0]?.payload).toMatchObject({
      message: expect.stringContaining("Additional note: Use the morning window."),
    });
  });

  it("does not reopen an accepted answer after its delivery retires", async () => {
    const { h, db } = await scenarioWorker(questionReport(false));
    const action = h.engine.store.actions.listActions({ status: "open" })[0]!;
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      actionId: action.id,
      resolution: { answers: { [action.steps[0]!.id]: "West" } },
    });
    await expect.poll(() => h.executedEffects.length).toBe(1);
    expect(
      db.prepare("UPDATE action_delivery SET state='retired' WHERE action_id=?").run(action.id)
        .changes,
    ).toBe(1);
    await expect(
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsReopen, { actionId: action.id }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(h.engine.store.actions.getAction(action.id)?.status).toBe("resolved");
    expect(h.executedEffects).toHaveLength(1);
  });

  it("checks current access before reopening dismissed worker questions", async () => {
    const { h, shell } = await scenarioWorker(questionReport(false));
    const { store } = h.engine;
    const action = store.actions.listActions({ status: "open" })[0]!;
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsDismiss, { actionId: action.id });
    const machine = store.fleet.getEnvironment(shell.environmentId)!;
    store.fleet.saveEnvironment("test", { ...machine, status: "retrying" });
    const reopen = () =>
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsReopen, { actionId: action.id });
    await expect(reopen()).rejects.toMatchObject({ code: "unavailable" });
    expect(store.actions.getAction(action.id)?.status).toBe("dismissed");
    store.fleet.saveEnvironment("test", machine);
    await expect(reopen()).resolves.toMatchObject({ status: "open" });
  });

  it("requires a listed option on older closed report questions without steps", async () => {
    const { h } = await scenarioWorker(questionReport(false));
    const { actions } = h.engine.store;
    const question = actions.listActions({ status: "open" })[0]!;
    actions.updateAction("test", {
      ...question,
      steps: [],
      options: [
        { id: "choice-0", label: "East" },
        { id: "choice-1", label: "West" },
      ],
    });
    const resolve = (resolution: Record<string, unknown>) =>
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
        actionId: question.id,
        resolution,
      });
    await expect(resolve({ note: "North" })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(resolve({ answers: { region: "North" } })).rejects.toMatchObject({
      code: "invalid_input",
    });
    expect(actions.getAction(question.id)?.status).toBe("open");
    expect(h.executedEffects).toHaveLength(0);
    await resolve({ optionId: "choice-0" });
    await expect.poll(() => h.executedEffects.length).toBe(1);
  });

  it.each(["saved", "sending"] as const)(
    "reopens a database cut at %s without repeating an uncertain send",
    async (cut) => {
      const folder = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-cut-"));
      cleanups.push(() => Fs.rmSync(folder, { recursive: true, force: true }));
      const dbPath = Path.join(folder, "state.db");
      const { h, db, shell } = await scenarioWorker("Which region should we use?", dbPath);
      const question = h.engine.store.actions.listActions({ status: "open" })[0]!;
      const payload = {
        actionId: question.id,
        mutationId: "region",
        resolution: { note: "EU west" },
      };
      const dispatch = vi.spyOn(h.engine.deliveries, "dispatch").mockResolvedValue(undefined);
      await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, payload);
      expect(dispatch).toHaveBeenCalledOnce();
      dispatch.mockRestore();
      expect(db.prepare("SELECT state FROM action_delivery").get()?.state).toBe("saved");
      if (cut === "sending")
        db.exec(
          "UPDATE action_delivery SET state='sending'; UPDATE effect_row SET status='executing' WHERE id IN (SELECT id FROM action_delivery)",
        );
      h.engine.stop();
      const after = createScenarioHarness({ dbPath });
      after.setShells([shell]);
      await after.engine.start();
      const state = () =>
        after.engine.store.database.db.prepare("SELECT state FROM action_delivery").get()?.state;
      await expect.poll(state).toBe(cut === "saved" ? "waiting" : "needs_attention");
      await after.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, payload);
      after.engine.deliveries.reconcile();
      expect(after.executedEffects).toHaveLength(cut === "saved" ? 1 : 0);
      expect(after.engine.store.actions.getAction(question.id)?.resolution?.note).toBe("EU west");
      expect(
        after.engine.store.actions
          .listActions({ status: "open" })
          .filter((a) => a.dedupeKey.startsWith("delivery:")),
      ).toHaveLength(cut === "saved" ? 0 : 1);
    },
  );

  it.each(["retry", "dismiss"])(
    "rejects a stale recovery %s even beyond the preview and records only the reviewed set",
    async (optionId) => {
      const report = (title: string) =>
        "```echo-report\n" +
        JSON.stringify({
          version: 1,
          outcome: "partial",
          summary: "Prepared " + title,
          changes: [],
          verification: [],
          evidence: [],
          decisions: [],
          blockers: [],
          nextSteps: [{ key: "check", text: "Review " + title, dependsOn: [], evidenceKeys: [] }],
        }) +
        "\n```";
      const { h, db, shell, space, inbox } = await scenarioWorker(report("the API changes"));
      const { store, mirror, wakeDispatcher } = h.engine;
      const stall = async () => {
        await wakeDispatcher.flushScope(space.id);
        db.exec("UPDATE worker_result SET attempts=1 WHERE handled_at IS NULL");
        wakeDispatcher.markWakeSettled(space.id);
        inbox.recover();
      };
      await stall();
      const actionId = store.actions
        .listActions({ status: "open" })
        .find((a) => a.dedupeKey.startsWith("worker-recovery:"))!.id;
      const read = async (offset = 0) =>
        (await h.engine.handleRpc(READONLY_USER, ECHO_RPC_METHODS.actionsRecovery, {
          actionId,
          offset,
        })) as RecoveryPage;
      const answer = (recoveryVersion?: string) =>
        h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
          actionId,
          resolution: { optionId },
          recoveryVersion,
          mutationId: "save-" + String(recoveryVersion),
        });
      const first = await read();
      expect(first.reportCount).toBe(1);
      await expect(answer()).rejects.toMatchObject({ code: "conflict" });
      const others = Array.from({ length: 5 }, (_, i) => ({
        ...shell,
        threadId: ("worker-" + i) as ThreadId,
        latestRunId: ("run-" + i) as RunId,
        title: "Section " + i,
        latestReply: report("section " + i),
      }));
      for (const other of others)
        store.upsertManagedThread("test", {
          environmentId: other.environmentId,
          threadId: other.threadId,
          spaceId: space.id,
          managed: true,
          launchedByEcho: true,
          purpose: "work",
          autoFollowUps: 0,
          reviewRound: 0,
        });
      h.setShells([shell, ...others]);
      await mirror.pollEnvironment(shell.environmentId);
      await stall();
      const grown = await read();
      expect(grown).toMatchObject({ reportCount: 6, next: 5 });
      expect(grown.reports).toHaveLength(5);
      const end = await read(5);
      expect(end.version).toBe(grown.version);
      expect(end.reports).toHaveLength(1);
      await expect(answer(first.version)).rejects.toMatchObject({ code: "conflict" });
      const thread = end.reports[0]!.threadId;
      db.prepare(
        "UPDATE worker_result SET items_json=json_set(items_json, '$[0].text', 'Check the replacement chapter.') WHERE thread_id=?",
      ).run(thread);
      const changed = await read();
      expect(changed.version).not.toBe(grown.version);
      expect(changed.reportCount).toBe(grown.reportCount);
      await expect(answer(grown.version)).rejects.toMatchObject({ code: "conflict" });
      expect(store.actions.getAction(actionId)?.status).toBe("open");
      expect(inbox.pendingCount(space.id)).toBe(0);
      expect(db.prepare("SELECT 1 FROM worker_recovery_receipt").get()).toBeUndefined();
      db.exec("UPDATE worker_result SET revision=revision+1");
      expect((await read()).version).toBe(changed.version);
      const lastReports = (await read(5)).reports;
      const saved = await answer(changed.version);
      expect(await answer(changed.version)).toEqual(saved);
      expect((await read(5)).reports).toEqual(lastReports);
      expect(await read()).toMatchObject({
        version: changed.version,
        reportCount: 6,
        status: "resolved",
      });
      expect(inbox.pendingCount(space.id)).toBe(optionId === "retry" ? 6 : 0);
      expect(h.executedEffects).toEqual([]);
    },
  );

  it("keeps an unanswered recovery and its scope through Space archive and restore", async () => {
    const { h, space, inbox, db } = await scenarioWorker("Review the API changes.");
    await h.engine.wakeDispatcher.flushScope(space.id);
    db.exec("UPDATE worker_result SET attempts=2; UPDATE wake SET status='settled'");
    inbox.recover();
    const notice = h.engine.store.actions
      .listActions({ status: "open" })
      .find((a) => a.dedupeKey.startsWith("worker-recovery:"))!;
    const before = inbox.recoveryPage(notice);
    expect(before.reportCount).toBe(1);
    for (const status of ["archived", "active"]) {
      await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.spacesUpdate, {
        spaceId: space.id,
        status,
      });
      inbox.recover();
      expect(h.engine.store.actions.getAction(notice.id)?.status).toBe("open");
      if (status === "archived") expect(inbox.recoveryPage(notice).reports).toHaveLength(0);
    }
    expect(inbox.recoveryPage(notice)).toEqual(before);
    expect(h.executedEffects).toEqual([]);
  });

  it("keeps a single recovery decision for a stalled batch and releases only current reports", async () => {
    const { h, db, shell, space, inbox } = await scenarioWorker("Review the API changes.");
    const second = {
      ...shell,
      threadId: "other-worker" as ThreadId,
      latestRunId: "other-run" as RunId,
    };
    h.engine.store.upsertManagedThread("test", {
      environmentId: shell.environmentId,
      threadId: second.threadId,
      spaceId: space.id,
      managed: true,
      launchedByEcho: true,
      purpose: "work",
      autoFollowUps: 0,
      reviewRound: 0,
    });
    h.setShells([shell, second]);
    await h.engine.mirror.pollEnvironment(shell.environmentId);
    const dispatcher = h.engine.wakeDispatcher;
    const wake = await dispatcher.flushScope(space.id);
    expect(wake?.eventIds.length).toBe(2);
    db.exec("UPDATE worker_result SET attempts=2;UPDATE wake SET status='settled'");
    inbox.recover();
    inbox.recover();
    const blocked = h.engine.store.actions
      .listActions({ status: "open" })
      .filter((a) => a.dedupeKey.startsWith("worker-recovery:"));
    expect(blocked).toHaveLength(1);
    expect(blocked[0]!.threadId).toBeNull();
    const notice = blocked[0]!;
    await expect(
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsDismiss, { actionId: notice.id }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(h.engine.store.actions.getAction(notice.id)?.status).toBe("open");
    // Older clients could dismiss the notice without retiring or releasing these reports.
    h.engine.store.actions.updateAction(
      "legacy",
      { ...notice, status: "dismissed", resolvedAt: nowIso(), resolvedBy: "user" },
      "action.dismissed",
    );
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsReopen, { actionId: notice.id });
    expect(inbox.recoveryPage(h.engine.store.actions.getAction(notice.id)!).reportCount).toBe(2);
    const obsolete = h.engine.store.actions.upsertAction("legacy", {
      ...notice,
      id: "obsolete-worker-notice" as ActionId,
      dedupeKey: "worker-recovery:no-remaining-reports",
      status: "dismissed",
      resolvedBy: "user",
      resolvedAt: nowIso(),
    });
    await expect(
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsReopen, { actionId: obsolete.id }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(h.engine.store.actions.getAction(obsolete.id)?.status).toBe("dismissed");
    await expect(
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
        actionId: blocked[0]!.id,
        resolution: { note: "Stop" },
      }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      actionId: blocked[0]!.id,
      recoveryVersion: inbox.recoveryPage(blocked[0]!).version,
      resolution: { optionId: "retry" },
    });
    await expect(
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsReopen, {
        actionId: blocked[0]!.id,
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(inbox.pendingCount(space.id)).toBe(2);
    expect(h.executedEffects).toHaveLength(0);
  });

  it("rolls back both the answer and command if the durable reservation fails", async () => {
    const { h, db } = await scenarioWorker("Should we keep both formats?");
    const action = h.engine.store.actions.listActions({ status: "open" })[0]!;
    db.exec(
      "CREATE TRIGGER reject_delivery BEFORE INSERT ON action_delivery BEGIN SELECT RAISE(ABORT,'cut before dispatch'); END",
    );
    await expect(
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
        actionId: action.id,
        resolution: { note: "Yes" },
      }),
    ).rejects.toThrow("cut before dispatch");
    expect(h.engine.store.actions.getAction(action.id)?.status).toBe("open");
    expect(h.executedEffects).toHaveLength(0);
    expect(db.prepare("SELECT count(*) n FROM effect_row").get()?.n).toBe(0);
  });
  it("keeps an invalid external analysis reviewable and retries just once", async () => {
    let attempts = 0;
    const { h, db, report } = await scenarioWorker(
      "We are exploring alternatives.",
      undefined,
      async () => {
        attempts++;
        return { candidates: [{ quote: "Should we deploy?", kind: "decision" }], complete: true };
      },
    );
    await expect
      .poll(() => db.prepare("SELECT error FROM worker_job WHERE kind='analysis'").get()?.error)
      .toBe("retry_pending");
    db.exec("UPDATE worker_job SET due_at='2001-01-01' WHERE kind='analysis'");
    h.engine.workerJobs.pump();
    await expect.poll(() => report().analysis).toBe("unavailable");
    h.engine.workerJobs.pump();
    expect(attempts).toBe(2);
    expect(report().handledAt).toBeNull();
    expect(h.engine.store.actions.listActions({ status: "open" })).toHaveLength(0);
  });
  it("paginates exact-run evidence by encoded size with revision-bound cursors", async () => {
    const { h, inbox, space, id, report } = await scenarioWorker(
      "Résumé 🏁".repeat(1675) + "\nShould we test desktop?",
    );
    await expect.poll(() => report().analysis).toBe("incomplete");
    expect(report().items.some((i) => i.text === "Should we test desktop?")).toBe(true);
    const binding = await h.engine.orchestratorThreads.ensureOrchestratorWorkspace(space.id);
    const read = (cursor?: string) =>
      h.engine.mcpServer.callTool(binding, "echo_read_worker_result", {
        resultId: id,
        sections: ["source"],
        cursor,
      }) as Promise<{ nextCursor: string | null; content: string }>;
    const first = await read();
    expect(first.nextCursor).toBeTruthy();
    expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThan(20000);
    const next = await read(first.nextCursor!);
    expect(next.content).not.toContain("�");
    inbox.account(space.id, id, "review", "deferred", "Wait for the evidence.");
    await expect(read(first.nextCursor!)).rejects.toThrow(/changed/);
  });
});

describe("OrchestrationEngine End-to-End Scenarios", () => {
  it("returns a durable receipt for a slow operation and sends the eventual outcome once", async () => {
    const h = createScenarioHarness();
    await h.engine.start();
    const { mcpServer, store, orchestratorThreads } = h.engine;
    const space = store.createSpace({ actor: "test", name: "Dispatch", color: "#333333" });
    const binding = await orchestratorThreads.ensureOrchestratorWorkspace(space.id);
    const slow = Promise.withResolvers<unknown>();
    let starts = 0;
    const run = () =>
      mcpServer.operations.run(space.id, "echo_send_message", "send-once", null, async () => {
        starts++;
        return slow.promise;
      });
    const receipt = (await run()) as { outcome: string; operationId: string };
    expect(receipt.outcome).toBe("queued");
    expect(await run()).toEqual(receipt);
    slow.resolve({ outcome: "executed", effectId: receipt.operationId });
    await expect
      .poll(async () =>
        mcpServer.callTool(binding, "echo_read_operation", { operationId: receipt.operationId }),
      )
      .toMatchObject({ state: "executed" });
    expect(await run()).toMatchObject({ outcome: "executed" });
    expect(starts).toBe(1);
  });

  async function acceptedDelegation() {
    const { h, space, inbox, id, report, shell, db } =
      await scenarioWorker("Run integration tests.");
    await expect.poll(() => report().analysis).toBe("complete");
    const { store, mirror } = h.engine;
    const { environmentId, threadId } = shell;
    const owner = store.getThreadAssignment(environmentId, threadId)!;
    const task = report().items.find((item) => item.kind === "task")!;
    const receipt = "accepted-run" as RunId;
    // Fixture an already accepted follow-up. Neither inspection nor late
    // observation may ever reissue the command.
    db.prepare(
      "INSERT INTO worker_operation(id,space_id,tool,created_at,effect_id,state,finished_at,result_id,item_id,owner_revision) VALUES('accepted',?,'echo_send_message','2001-01-01','accepted','executed','2001-01-01',?,?,?)",
    ).run(space.id, id, task.id, owner.revision);
    db.prepare(
      "INSERT INTO worker_command_receipt(effect_id,environment_id,thread_id,run_id,accepted_at,assignment_revision) VALUES ('accepted',?,?,?,'2001-01-01',?)",
    ).run(environmentId, threadId, receipt, owner.revision);
    db.prepare("UPDATE worker_result SET items_json=?,handled_at=? WHERE id=?").run(
      JSON.stringify([
        {
          ...task,
          disposition: {
            kind: "delegated",
            reference: "accepted",
            at: nowIso(),
            reason: "Started the integration tests",
          },
        },
      ]),
      nowIso(),
      id,
    );
    return { h, store, mirror, space, inbox, id, report, shell, db, receipt, environmentId };
  }

  it("inspects an overdue delegated run once and retires the warning only on its exact late result", async () => {
    const { h, store, mirror, inbox, id, report, shell, db, receipt, environmentId } =
      await acceptedDelegation();
    const current = vi.spyOn(mirror, "getThreadShell");
    const archived = vi.spyOn(mirror, "isArchived");
    current.mockReturnValue({ ...shell, status: "working", activeRunId: receipt });
    inbox.recover();
    expect(report().handledAt).toBeTruthy();
    current.mockReturnValue(shell);
    archived.mockReturnValue(true);
    inbox.recover();
    expect(report().handledAt).toBeTruthy();
    archived.mockReturnValue(false);
    const machine = store.fleet.getEnvironment(environmentId)!;
    store.fleet.saveEnvironment("test", { ...machine, status: "retrying", lastSeenAt: nowIso() });
    inbox.recover();
    expect(
      db.prepare("SELECT handled_at FROM worker_result WHERE id=?").get(id)?.handled_at,
    ).toBeTruthy();
    store.fleet.saveEnvironment("test", {
      ...machine,
      lastSeenAt: "2001-01-01" as typeof machine.lastSeenAt,
    });
    inbox.recover();
    expect(report().handledAt).toBeTruthy();
    store.fleet.saveEnvironment("test", { ...machine, lastSeenAt: nowIso() });
    inbox.recover();
    inbox.recover();
    expect(report().items).toHaveLength(2);
    expect(report().items[1]?.text).toContain("without repeating");
    expect(report().handledAt).toBeNull();
    current.mockRestore();
    archived.mockRestore();
    for (const run of ["different-run" as RunId, receipt]) {
      h.setShells([{ ...shell, latestRunId: run, latestReply: "All tests passed." }]);
      await mirror.pollEnvironment(environmentId);
      inbox.recover();
      expect(report().items).toHaveLength(run === receipt ? 1 : 2);
    }
    expect(report().handledAt).toBeTruthy();
    expect(report().items[0]?.disposition?.kind).toBe("delegated");
    expect(h.executedEffects).toHaveLength(0);
  });

  it.each(["open", "snoozed", "resolved", "expired", "ordinary"] as const)(
    "withdraws a late receipt warning only from a live worker recovery (%s)",
    async (state) => {
      const { h, store, mirror, space, inbox, id, report, shell, db, receipt, environmentId } =
        await acceptedDelegation();
      const machine = store.fleet.getEnvironment(environmentId)!;
      store.fleet.saveEnvironment("test", { ...machine, lastSeenAt: nowIso() });
      inbox.recover();
      expect(report().items[1]?.id).toBe("receipt_review_accepted");
      if (state === "open") {
        db.prepare(
          "UPDATE worker_result SET items_json=json_insert(items_json,'$[#]',json(?)) WHERE id=?",
        ).run(JSON.stringify({ id: "other", kind: "task", text: "Check the appendix." }), id);
      }
      const dispatcher = h.engine.wakeDispatcher;
      await dispatcher.flushScope(space.id);
      db.prepare("UPDATE worker_result SET attempts=1 WHERE id=?").run(id);
      dispatcher.markWakeSettled(space.id);
      inbox.recover();
      const notice = store.actions
        .listActions({ status: "open" })
        .find((a) => a.dedupeKey.startsWith("worker-recovery:"))!;
      const before = inbox.recoveryPage(notice);
      expect(before.itemCount).toBe(state === "open" ? 2 : 1);
      const answer = (recoveryVersion: string, optionId: string) =>
        h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
          actionId: notice.id,
          resolution: { optionId },
          recoveryVersion,
        });
      if (state === "resolved") await answer(before.version, "dismiss");
      if (state === "expired" || state === "snoozed")
        store.actions.updateAction("test", { ...notice, status: state });
      if (state === "ordinary")
        db.prepare("UPDATE action SET dedupe_key='ordinary-review' WHERE id=?").run(notice.id);

      const original = store.actions.getAction(notice.id)!;
      h.setShells([{ ...shell, latestRunId: receipt, latestReply: "All tests passed." }]);
      await mirror.pollEnvironment(environmentId);
      inbox.recover();
      const current = store.actions.getAction(notice.id)!;
      if (state === "open" || state === "snoozed") {
        expect(report().items.some((item) => item.id === "receipt_review_accepted")).toBe(false);
        await expect(answer(before.version, "retry")).rejects.toMatchObject({ code: "conflict" });
        if (state === "open") {
          const remaining = inbox.recoveryPage(current);
          expect(remaining.version).not.toBe(before.version);
          expect(remaining.itemCount).toBe(1);
          expect(remaining.reports[0]?.items).toEqual(["Check the appendix."]);
          await answer(remaining.version, "retry");
          expect(report().items.find((item) => item.id === "other")?.disposition).toBeUndefined();
        } else {
          expect(current.status).toBe("expired");
        }
      } else {
        expect(current).toEqual(original);
        expect(report().items[1]?.disposition).toMatchObject({
          kind: "action",
          reference: notice.id,
        });
      }
      expect(report().items[0]?.disposition?.kind).toBe("delegated");
      expect(h.executedEffects).toHaveLength(0);
    },
  );

  it.each(["approve", "dismiss"] as const)(
    "rechecks a waiting task only after its own decision (%s)",
    async (choice) => {
      const { h, space, inbox, id, report } = await scenarioWorker(
        "Should we release the preview? Deploy after the decision.",
      );
      await expect.poll(() => report().analysis).toBe("complete");
      const task = report().items.find((i) => i.kind === "task")!;
      const decision = h.engine.store.actions.listActions({ status: "open" })[0]!;
      expect(task.dependsOn).toContain(report().items.find((i) => i.kind === "decision")?.id);
      expect(() => inbox.operationSource(space.id, id, task.id)).toThrow(/prerequisite/);
      inbox.account(
        space.id,
        id,
        "review",
        "handled",
        "The only remaining task is waiting for the release decision.",
      );
      const dispatcher = h.engine.wakeDispatcher;
      await dispatcher.flushScope(space.id);
      dispatcher.markWakeSettled(space.id);
      inbox.recover();
      expect(dispatcher.hasEvent(id)).toBe(false);
      expect(report().handledAt).toBeNull();
      h.engine.store.actions.updateAction("test", {
        ...decision,
        status: "resolved",
        resolvedBy: "user",
        resolvedAt: nowIso(),
        resolution: { optionId: choice },
      });
      inbox.recover();
      inbox.recover();
      expect(dispatcher.hasEvent(id)).toBe(choice === "approve");
      if (choice === "approve")
        expect(inbox.operationSource(space.id, id, task.id).resultId).toBe(id);
      else {
        expect(report().items.find((i) => i.id === task.id)?.disposition?.kind).toBe("stopped");
        expect(report().handledAt).toBeTruthy();
      }
      expect(h.executedEffects).toHaveLength(0);
    },
  );

  it("preserves source corrections across retries and rejects stale or cross-Space changes", async () => {
    const source = "The changelog still needs proofreading.";
    const { h, space, inbox, id, report } = await scenarioWorker(source);
    await expect.poll(() => report().analysis).toBe("complete");
    const review = report().items.find((item) => item.kind === "review" && item.id !== "review");
    const binding = await h.engine.orchestratorThreads.ensureOrchestratorWorkspace(space.id);
    const args = {
      outcome: "correct",
      itemId: "review",
      resultId: id,
      revision: report().revision,
      reason: "Proofreading is a pending follow-up in the source.",
      idempotencyKey: "include-proofreading",
      candidates: [{ kind: "task", start: 0, end: source.length }],
      replaceIds: review ? [review.id] : [],
    };
    const corrected = await h.engine.mcpServer.callTool(binding, "echo_account_item", args);
    await expect(h.engine.mcpServer.callTool(binding, "echo_account_item", args)).resolves.toEqual(
      corrected,
    );
    expect(report().items.filter((item) => item.kind === "task")).toHaveLength(1);
    expect(report().corrections).toHaveLength(1);
    expect(() => inbox.correct(space.id, id, args.revision, args.reason, args.candidates)).toThrow(
      /current/,
    );
    const other = h.engine.store.createSpace({ actor: "test", name: "Other", color: "#222222" });
    expect(() =>
      inbox.correct(other.id, id, report().revision, args.reason, args.candidates),
    ).toThrow(/current/);
    expect(h.executedEffects).toHaveLength(0);
  });

  it("keeps a routed outcome pending until Root explicitly acknowledges it", async () => {
    const h = createScenarioHarness();
    await h.engine.start();
    const { store, wakeDispatcher } = h.engine;
    const space = store.createSpace({ actor: "test", name: "Reports", color: "#333333" });
    const inbox = wakeDispatcher.inbox;
    const id = inbox.route(space.id, "Assess the outstanding work");
    inbox.respond(space.id, id, "The tests passed");
    const result = () =>
      store.database.db.prepare("SELECT returned_at FROM root_route WHERE id=?").get(id)
        ?.returned_at;
    expect((await wakeDispatcher.flushScope(null))?.status).toBe("delivered");
    expect(result()).toBeNull();
    wakeDispatcher.markWakeSettled(null, "failed");
    await expect.poll(() => wakeDispatcher.getActiveWake(null)?.status).toBe("delivered");
    expect(result()).toBeNull();
    wakeDispatcher.markWakeSettled(null, "settled");
    expect(result()).toBeNull();
    inbox.acknowledge(id, "Checks passed. No follow-up is required.");
    expect(result()).toBeTruthy();
  });

  async function stalledRoute() {
    const h = createScenarioHarness();
    await h.engine.start();
    const { store, wakeDispatcher } = h.engine;
    const space = store.createSpace({ actor: "test", name: "Reports", color: "#333333" });
    const inbox = wakeDispatcher.inbox;
    const id = inbox.route(space.id, "Assess the outstanding work");
    inbox.respond(space.id, id, "The tests passed");
    const first = await wakeDispatcher.flushScope(null);
    for (let cycle = 0; cycle < 2; cycle++) {
      await expect.poll(() => wakeDispatcher.getActiveWake(null)?.status).toBe("delivered");
      wakeDispatcher.markWakeSettled(null);
    }
    const notice = store.actions
      .listActions({ status: "open" })
      .find((a) => a.dedupeKey.startsWith("route-recovery:"))!;
    return {
      h,
      id,
      store,
      wakeDispatcher,
      inbox,
      notice,
      actionId: notice.id,
      firstWake: first!.id,
    };
  }

  it("preserves a user stop on a resolved route recovery", async () => {
    const { h, store, wakeDispatcher, inbox, actionId } = await stalledRoute();
    await expect(
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsDismiss, { actionId }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(store.actions.getAction(actionId)?.status).toBe("open");
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      actionId,
      resolution: { optionId: "dismiss" },
    });
    await expect(
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsReopen, { actionId }),
    ).rejects.toMatchObject({ code: "conflict" });
    inbox.recover();
    expect(store.actions.getAction(actionId)?.status).toBe("resolved");
    expect(await wakeDispatcher.flushScope(null)).toBeNull();
  });

  it("keeps a dismissed route closed when Root acknowledged it independently", async () => {
    const { h, id, inbox, actionId, store } = await stalledRoute();
    const reason = "The tests passed. No follow-up is required.";
    const saved = inbox.acknowledge(id, reason);
    expect(inbox.acknowledge(id, reason)).toEqual(saved);
    expect(store.actions.getAction(actionId)?.status).toBe("dismissed");
    await expect(
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsReopen, { actionId }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(inbox.readRoute(null, id)).toMatchObject({
      state: "acknowledged",
      acknowledgment: reason,
    });
  });

  it.each(["retry", "dismiss"])(
    "rejects a stale %s choice after a different route return or an acknowledgment",
    async (optionId) => {
      const { h, id, inbox, actionId, firstWake, store } = await stalledRoute();
      const db = store.database.db;
      const answer = () =>
        h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
          actionId,
          resolution: { optionId },
        });
      const receipt = () =>
        db
          .prepare("SELECT return_attempts,return_wake_id,returned_at FROM root_route WHERE id=?")
          .get(id);
      expect(receipt()?.return_wake_id).not.toBe(firstWake);
      db.prepare("UPDATE root_route SET return_wake_id=? WHERE id=?").run(firstWake, id);
      const replacement = receipt();
      await expect(answer()).rejects.toMatchObject({ code: "conflict" });
      expect(receipt()).toEqual(replacement);
      expect(store.actions.getAction(actionId)?.status).toBe("open");
      // The independent acknowledgment targets the new generation, leaving the old notice stale.
      inbox.acknowledge(id, "The new response was handled by Root.");
      const acknowledged = receipt();
      await expect(answer()).rejects.toMatchObject({ code: "conflict" });
      expect(receipt()).toEqual(acknowledged);
      expect(store.actions.getAction(actionId)?.status).toBe("open");
    },
  );

  it("retries the reviewed return once and leaves opaque provider keys alone", async () => {
    const { h, id, store, actionId, notice, inbox } = await stalledRoute();
    const unrelated = store.actions.upsertAction("test", {
      ...notice,
      id: "ordinary-provider-notice" as ActionId,
      dedupeKey: "route-recovery:provider-reference",
      source: "orchestrator",
    });
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsDismiss, {
      actionId: unrelated.id,
    });
    expect(inbox.readRoute(null, id).state).toBe("needs_attention");
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      actionId,
      resolution: { optionId: "retry" },
    });
    expect(inbox.readRoute(null, id).state).toBe("returned");
    await expect(
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsReopen, { actionId }),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("accounts for simultaneous runs independently and keeps the remaining work through a restart", async () => {
    const dbPath = Path.join(Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-inbox-")), "state.db");
    cleanups.push(() => Fs.rmSync(Path.dirname(dbPath), { recursive: true, force: true }));
    const h = createScenarioHarness({ dbPath });
    await h.engine.start();
    const { store, wakeDispatcher, mirror } = h.engine;
    const space = store.createSpace({ actor: "test", name: "Team", color: "#333333" });
    const environmentId = "env_master" as EnvironmentId;
    const projectId = "p" as ProjectId;
    store.addSpaceProject("test", space.id, environmentId, projectId);
    store.updatePolicy("test", space.id, { reviewEnabled: false });
    const shells: GatewayThreadShell[] = Array.from({ length: 12 }, (_, i) => {
      const threadId = ("thread-" + i) as ThreadId;
      store.upsertManagedThread("test", {
        environmentId,
        threadId,
        spaceId: space.id,
        managed: true,
        launchedByEcho: true,
        purpose: "work",
        autoFollowUps: 0,
        reviewRound: 0,
      });
      return {
        environmentId,
        threadId,
        projectId,
        title: "Task " + i,
        status: "completed",
        latestRunId: ("run-" + i) as RunId,
        latestReply:
          i === 0
            ? "Done, should we use JSON or CSV?"
            : i === 1
              ? 'Ready.\n```echo-report\n{"summary":"Tested","nextSteps":["Verify mobile","Check tablet"],"changes":["CSS"],"verification":["Unit tests"]}\n```'
              : "Finished the planned step.",
        branch: null,
        pendingRequests: [],
        updatedAt: nowIso(),
      };
    });
    h.setShells(shells);
    await mirror.pollEnvironment(environmentId);
    await mirror.pollEnvironment(environmentId);
    const reports = wakeDispatcher.inbox.recent(space.id);
    expect(reports).toHaveLength(12);
    expect(
      store.actions.listActions({ status: "open" }).filter((a) => a.ask.includes("JSON or CSV")),
    ).toHaveLength(1);
    const first = await wakeDispatcher.flushScope(space.id);
    expect(first?.eventIds).toHaveLength(10);
    for (const id of first!.eventIds) expect(h.orchestratorWakeCalls[0]?.prompt).toContain(id);
    const second = reports.find((r) => r.runId === "run-1")!.resultId!;
    const [mobile, tablet] = wakeDispatcher.inbox.read(space.id, second).items.map((i) => i.id);
    expect(() =>
      wakeDispatcher.inbox.account(space.id, second, mobile!, "action", "question"),
    ).toThrow(/Reference/);
    expect(() =>
      wakeDispatcher.inbox.account(
        space.id,
        second,
        mobile!,
        "delegated",
        "implementation",
        "invented",
      ),
    ).toThrow(/effect ID returned for this exact resultId/);
    expect(() =>
      wakeDispatcher.inbox.account(space.id, second, mobile!, "handled", "Mobile already covered"),
    ).toThrow(/Link/);
    wakeDispatcher.inbox.account(
      space.id,
      second,
      mobile!,
      "deferred",
      "Awaiting mobile simulator",
    );
    const spaceBinding = await h.engine.orchestratorThreads.ensureOrchestratorWorkspace(space.id);
    const page = await h.engine.mcpServer.callTool(spaceBinding, "echo_read_worker_result", {
      resultId: second,
      sections: ["verification"],
    });
    expect(JSON.stringify(page)).toContain("Unit tests");
    expect(JSON.stringify(page)).not.toContain("Check tablet");
    const work = await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorWork, {
      spaceId: space.id,
    });
    expect(work).toMatchObject({ pendingOperations: 0, pendingReports: 12 });
    expect(JSON.stringify(work)).not.toContain("Check tablet");
    const detail = await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorWork, {
      spaceId: space.id,
      resultId: second,
    });
    expect(detail).toMatchObject({
      results: [{ id: second, itemCount: 2, verification: ["Unit tests"] }],
    });
    const elsewhere = store.createSpace({ actor: "test", name: "Other", color: "#222222" });
    expect(wakeDispatcher.inbox.activity(elsewhere.id, second)).toEqual([]);
    h.engine.stop();
    const after = createScenarioHarness({ dbPath });
    after.setShells(shells);
    await after.engine.start();
    const inbox = after.engine.wakeDispatcher.inbox;
    expect(inbox.recent(space.id)).toHaveLength(12);
    expect(inbox.summary(space.id, second)?.outstanding).toEqual([tablet, "review"]);
    expect(
      after.engine.store.actions
        .listActions({ status: "open" })
        .filter((a) => a.ask.includes("JSON or CSV")),
    ).toHaveLength(1);
  });

  it("escalates an ignored report once and resumes only its unanswered items on explicit retry", async () => {
    const h = createScenarioHarness();
    await h.engine.start();
    const { store, wakeDispatcher, mirror } = h.engine;
    const space = store.createSpace({ actor: "test", name: "Scope", color: "#333333" });
    const environmentId = "env_master" as EnvironmentId;
    const threadId = "worker" as ThreadId;
    const projectId = "p" as ProjectId;
    store.addSpaceProject("test", space.id, environmentId, projectId);
    store.updatePolicy("test", space.id, { reviewEnabled: false });
    store.upsertManagedThread("test", {
      environmentId,
      threadId,
      spaceId: space.id,
      managed: true,
      launchedByEcho: true,
      purpose: "work",
      autoFollowUps: 0,
      reviewRound: 0,
    });
    h.setShells([
      {
        environmentId,
        threadId,
        projectId,
        title: "Testing",
        status: "completed",
        latestRunId: "run" as RunId,
        latestReply: "Next steps:\n- Test mobile\n- Review the release",
        branch: null,
        pendingRequests: [],
        updatedAt: nowIso(),
      },
    ]);
    await mirror.pollEnvironment(environmentId);
    const wake = await wakeDispatcher.flushScope(space.id);
    const id = wake!.eventIds[0]!;
    const [test, review] = wakeDispatcher.inbox.read(space.id, id).items;
    wakeDispatcher.inbox.account(space.id, id, test!.id, "deferred", "Awaiting mobile simulator");
    wakeDispatcher.markWakeSettled(space.id);
    await expect.poll(() => wakeDispatcher.getActiveWake(space.id)?.status).toBe("delivered");
    wakeDispatcher.markWakeSettled(space.id);
    wakeDispatcher.inbox.recover();
    const recovery = store.actions
      .listActions({ status: "open" })
      .filter((a) => a.dedupeKey.startsWith("worker-recovery:"));
    expect(recovery).toHaveLength(1);
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      actionId: recovery[0]!.id,
      recoveryVersion: wakeDispatcher.inbox.recoveryPage(recovery[0]!).version,
      mutationId: "resume",
      resolution: { optionId: "retry" },
    });
    expect(wakeDispatcher.inbox.summary(space.id, id)?.outstanding).toEqual([review!.id, "review"]);
    expect(h.executedEffects).toHaveLength(0);
  });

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
        updatedAt: nowIso(),
      },
    ]);

    await h.engine.mirror.pollEnvironment("env_master" as EnvironmentId);
    const open = h.engine.store.actions.listActions({ status: "open" });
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
        updatedAt: nowIso(),
      },
    ]);
    await h.engine.mirror.pollEnvironment("env_master" as EnvironmentId);
    const updated = h.engine.store.actions.getAction(open[0]!.id);
    expect(updated?.status).toBe("resolved");
    expect(updated?.resolvedBy).toBe("external");
  });

  it("ReviewLoop runs 2 review rounds (findings -> fix -> clean) and opens a Review Action with diff", async () => {
    const h = createScenarioHarness();
    await h.engine.start();

    const proj = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.spacesCreate, {
      mutationId: "p_rev",
      name: "Checkout",
      color: "#10b981",
    })) as Space;

    h.engine.store.addSpaceProject(
      "test",
      proj.id,
      "env_master" as EnvironmentId,
      "t3p_1" as ProjectId,
    );
    h.engine.store.upsertManagedThread("test", {
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_work" as ThreadId,
      spaceId: proj.id,
      launchedByEcho: true,
      managed: true,
      purpose: "work",
      autoFollowUps: 0,
      reviewRound: 0,
    });

    h.engine.store.updatePolicy("test", proj.id, { threadRuntimeMode: "auto-accept-edits" });
    // Work settles -> launches review round 1
    const r1 = await h.engine.reviewLoop.onThreadSettled({
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_work" as ThreadId,
      threadTitle: "Database schema",
      projectId: "t3p_1" as ProjectId,
      status: "completed",
    });
    expect(r1.state).toBe("launched_review");
    expect(h.executedEffects.at(-1)?.payload).toMatchObject({
      title: "Review round 1 for “Database schema”",
      runtimeMode: "auto-accept-edits",
    });
    expect(r1.round).toBe(1);

    // Review round 1 returns findings -> sends findings back to work thread
    const r1Done = await h.engine.reviewLoop.onThreadSettled({
      environmentId: "env_master" as EnvironmentId,
      threadId: r1.reviewThreadId!,
      projectId: "t3p_1" as ProjectId,
      status: "completed",
    });
    expect(r1Done.state).toBe("sent_findings");
    expect(h.engine.store.getSnapshot().actions).toContainEqual(
      expect.objectContaining({ ask: "Sent round 1 review findings to the worker" }),
    );

    h.engine.store.updatePolicy("test", proj.id, { threadRuntimeMode: "approval-required" });
    // Work thread settles again -> launches review round 2
    const r2 = await h.engine.reviewLoop.onThreadSettled({
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_work" as ThreadId,
      projectId: "t3p_1" as ProjectId,
      status: "completed",
    });
    expect(r2.state).toBe("launched_review");
    expect(h.executedEffects.at(-1)?.payload).toMatchObject({ runtimeMode: "approval-required" });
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

    const proj = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.spacesCreate, {
      mutationId: "p_goal",
      name: "Billing",
      color: "#6366f1",
    })) as Space;
    const goal = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.goalsCreate, {
      mutationId: "g1",
      spaceId: proj.id,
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
    expect(h.engine.store.goals.getGoal(goal.id)?.status).toBe("active");

    h.setPrState("merged");
    await h.engine.checkVerifier.verifyCheck(check.id);
    expect(h.engine.store.goals.getCheck(check.id)?.met).toBe(true);
    expect(h.engine.store.goals.getGoal(goal.id)?.status).toBe("achieved");

    // Verifier reverts (e.g. PR reopened) -> Goal automatically reopens!
    h.setPrState("open");
    await h.engine.checkVerifier.verifyCheck(check.id);
    expect(h.engine.store.goals.getCheck(check.id)?.met).toBe(false);
    expect(h.engine.store.goals.getGoal(goal.id)?.status).toBe("active");
  });

  it("binds workspace metadata and a single writer to the native host identity", async () => {
    const h = createScenarioHarness();
    const { engine } = h;
    await engine.start();
    const dbPath = Path.join(h.tmpDir, "echo.sqlite");
    const workspace = { mutationId: "rename", name: "Team", icon: "🚀" };
    await expect(
      engine.handleRpc(READONLY_USER, ECHO_RPC_METHODS.workspaceUpdate, workspace),
    ).rejects.toThrow(/requires scope/);
    await expect(
      engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.workspaceUpdate, workspace),
    ).resolves.toEqual({ name: "Team", icon: "🚀" });
    expect(engine.store.getSnapshot().workspace).toEqual({ name: "Team", icon: "🚀" });
    expect(() => new OrchestrationEngine({ host: engine.host, dbPath })).toThrow(
      /lock this Echo workspace/,
    );
    engine.stop();
    expect(
      () =>
        new OrchestrationEngine({
          host: { ...engine.host, masterEnvironmentId: "wrong_host" as EnvironmentId },
          dbPath,
        }),
    ).toThrow(/different host/);
    const next = createScenarioHarness({ dbPath });
    await next.engine.start();
    await expect(
      next.engine.handleRpc(READONLY_USER, ECHO_RPC_METHODS.hello, {}),
    ).resolves.toMatchObject({
      workspaceName: "Team",
      workspaceIcon: "🚀",
      permissions: READONLY_USER.scopes,
      canAddMachine: false,
    });
  });

  it("requires a fresh, explicit, caller-bounded grant to change machine permissions", async () => {
    const { engine } = createScenarioHarness();
    await engine.start();
    const id = "env_worker_a" as EnvironmentId;
    const baseline = [AuthOrchestrationReadScope, AuthOrchestrationOperateScope];
    const additions = [AuthFilesystemReadScope, AuthSourceControlWriteScope];
    const admin = { ...ADMIN_USER, scopes: [...ADMIN_USER.scopes, ...additions] };
    const machine = {
      expectedEnvironmentId: id,
      pairingUrl: "https://worker.test/pair#token=redact-me",
    };
    const pair = (user: EchoAuthenticatedUser, input: Record<string, unknown> = {}) =>
      engine.handleRpc(user, ECHO_RPC_METHODS.fleetAddMachine, {
        ...machine,
        ...input,
      }) as Promise<FleetEnvironment>;
    await expect(engine.handleRpc(admin, ECHO_RPC_METHODS.hello, {})).resolves.toMatchObject({
      machineGrantOptions: additions,
    });
    await expect(engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.hello, {})).resolves.toMatchObject({
      machineGrantOptions: [],
    });
    for (const additionalScopes of [
      [AuthTerminalOperateScope],
      [AuthAccessWriteScope],
      null,
      [...additions, ...additions],
    ]) {
      await expect(pair(admin, { additionalScopes })).rejects.toMatchObject({
        code: "invalid_input",
      });
    }
    await expect(pair(ADMIN_USER, { additionalScopes: additions })).rejects.toMatchObject({
      code: "forbidden",
    });
    expect(engine.store.fleet.getEnvironment(id)).toBeNull();
    const worker = await pair(admin, { name: "Release workstation" });
    expect(worker.scopes).toEqual(baseline);
    await expect(pair(admin, { additionalScopes: additions })).rejects.toMatchObject({
      code: "conflict",
    });
    const elevated = await pair(admin, {
      expectedSessionSecretRef: worker.sessionSecretRef,
      additionalScopes: additions,
    });
    expect(elevated.scopes).toEqual([...baseline, ...additions]);
    expect(elevated.name).toBe("Release workstation");
    expect(elevated.sessionSecretRef).not.toBe(worker.sessionSecretRef);
    await expect(pair(admin)).rejects.toMatchObject({ code: "conflict" });
    await expect(
      pair(admin, {
        expectedSessionSecretRef: worker.sessionSecretRef,
        additionalScopes: [],
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(engine.store.fleet.getEnvironment(id)?.scopes).toEqual(elevated.scopes);
    await expect(
      pair(admin, {
        expectedSessionSecretRef: elevated.sessionSecretRef,
        additionalScopes: [AuthFilesystemReadScope],
      }),
    ).resolves.toMatchObject({ scopes: [...baseline, AuthFilesystemReadScope] });
  });

  it("only lets an explicitly authorized device add one newly identified execution machine", async () => {
    const { engine } = createScenarioHarness();
    await engine.start();
    const invitation = (await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.fleetEnrolDevice, {
      label: "Office laptop",
      mutationId: "invite-laptop",
      allowExecution: true,
    })) as { device: { id: string } };
    const user: EchoAuthenticatedUser = {
      sessionId: "paired",
      subject: `echo-device:${invitation.device.id}`,
      scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
    };
    const machine = {
      pairingUrl: "https://worker.test/pair#token=redact-me",
      expectedEnvironmentId: "env_worker_a",
    };
    await expect(engine.handleRpc(user, ECHO_RPC_METHODS.hello, {})).resolves.toMatchObject({
      canAddMachine: true,
      machineGrantOptions: [],
    });
    await expect(
      engine.handleRpc(user, ECHO_RPC_METHODS.fleetAddMachine, {
        ...machine,
        additionalScopes: [AuthFilesystemReadScope],
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      engine.handleRpc(user, ECHO_RPC_METHODS.fleetEnrolDevice, { label: "Other" }),
    ).rejects.toThrow(/requires scope/);
    for (const host of ["127.0.0.1", "localhost.", "[::1]", "[::ffff:127.0.0.1]"]) {
      const local = { ...machine, pairingUrl: `http://${host}/pair#token=redact-me` };
      await expect(
        engine.handleRpc(
          { ...user, directLoopback: true },
          ECHO_RPC_METHODS.fleetAddMachine,
          local,
        ),
      ).rejects.toThrow(/local workspace administrator/);
      await expect(
        engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.fleetAddMachine, local),
      ).rejects.toThrow(/local workspace administrator/);
    }
    await expect(
      engine.handleRpc(user, ECHO_RPC_METHODS.fleetAddMachine, {
        ...machine,
        expectedEnvironmentId: "unexpected",
      }),
    ).rejects.toThrow(/identity mismatch/);
    await expect(
      engine.handleRpc(user, ECHO_RPC_METHODS.fleetAddMachine, machine),
    ).resolves.toMatchObject({ environmentId: "env_worker_a" });
    await expect(engine.handleRpc(user, ECHO_RPC_METHODS.hello, {})).resolves.toMatchObject({
      canAddMachine: false,
    });
    await expect(engine.handleRpc(user, ECHO_RPC_METHODS.fleetAddMachine, machine)).rejects.toThrow(
      /requires scope/,
    );
    const events = engine.store.getSnapshot().recentActivity;
    expect(events.some((e) => e.verb === "workspace.request_failed")).toBe(true);
    expect(JSON.stringify(events)).not.toContain("redact-me");
    await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.fleetRevokeDevice, {
      deviceId: invitation.device.id,
    });
    await expect(engine.handleRpc(user, ECHO_RPC_METHODS.hello, {})).rejects.toThrow(/revoked/);
  });

  it("RPC enforces T3 scopes, mutation idempotency, and Fleet enrolment + revocation", async () => {
    const h = createScenarioHarness();
    await h.engine.start();

    // Missing scope rejected with insufficient_scope
    await expect(
      h.engine.handleRpc(READONLY_USER, ECHO_RPC_METHODS.spacesCreate, {
        mutationId: "m_ro",
        name: "No",
        color: "#000",
      }),
    ).rejects.toThrow(/requires scope/);

    // Mutation idempotency returns exact same space on retry
    const first = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.spacesCreate, {
      mutationId: "idem_1",
      name: "Idempotent",
      color: "#0ea5e9",
    })) as Space;
    const retry = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.spacesCreate, {
      mutationId: "idem_1",
      name: "Idempotent",
      color: "#0ea5e9",
    })) as Space;
    expect(retry.id).toBe(first.id);
    expect(h.engine.store.listSpaces()).toHaveLength(1);

    // Worker enrolment stores secret in EchoHost secret store, NOT in SQLite
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.fleetAddMachine, {
      mutationId: "w_add",
      pairingUrl: "http://10.0.0.5:3773/pair#abc",
    });
    expect(h.secrets.get("echo.worker.token.env_worker_a")).toBe("secret_worker_tok");

    // Adding a device grants no direct worker access.
    const enrolled = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.fleetEnrolDevice, {
      mutationId: "dev_1",
      label: "Laptop",
    })) as {
      readonly device: { readonly id: string; readonly masterSessionId: string };
      readonly credentials: ReadonlyArray<unknown>;
    };
    expect(enrolled.credentials).toHaveLength(1);
    expect(enrolled.device.masterSessionId).not.toBe(ADMIN_USER.sessionId);

    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.fleetRevokeDevice, {
      mutationId: "dev_rev",
      deviceId: enrolled.device.id,
    });
    expect(h.revokedSessions).toContain(`master:${enrolled.device.masterSessionId}`);
    expect(h.revokedSessions).not.toContain("master:sess_admin");
    expect(h.revokedSessions).not.toContain("env_worker_a:worker_sess_99");
  });

  it("preserves a saved answer when a pause interrupts validation before native dispatch", async () => {
    const { h, db } = await scenarioWorker("Which region should we use?");
    const { store, gateway } = h.engine;
    const action = store.actions
      .listActions({ status: "open" })
      .find((a) => a.ask.includes("region"))!;
    const original = gateway.executeEffect.bind(gateway);
    Object.assign(gateway, {
      executeEffect: async () => {
        store.setAutomationPause("user", "interrupt");
        throw new AutomationPausedError({ message: "Automation is paused." });
      },
    });
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      mutationId: "reply",
      actionId: action.id,
      resolution: { note: "EU west" },
    });
    const state = () => db.prepare("SELECT state FROM action_delivery").get()?.state;
    await expect.poll(() => store.automationPause).toBe("interrupt");
    await expect.poll(state).toBe("saved");
    expect(
      store.actions
        .listActions({ status: "open" })
        .filter((a) => a.dedupeKey.startsWith("delivery:")),
    ).toEqual([]);
    Object.assign(gateway, { executeEffect: original });
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorControlAutomation, {
      mutationId: "resume",
      operation: "resume",
      pauseId: "interrupt",
    });
    await expect.poll(state).toBe("waiting");
    expect(h.executedEffects).toHaveLength(1);
  });

  it("allows explicit review of a partial report without asserting proof", async () => {
    const { space, db, id, report, inbox } = await scenarioWorker("Implemented.");
    await expect.poll(() => report().analysis).not.toBe("pending");
    db.prepare(
      "UPDATE worker_result SET report_json=json_set(report_json,'$.coverage','truncated','$.truncated',json('true')) WHERE id=?",
    ).run(id);
    const reason = "Read the complete source and confirmed there are no other requests.";
    expect(() => inbox.account(space.id, id, "review", "handled", reason)).toThrow(
      /latest revision/,
    );
    inbox.account(space.id, id, "review", "handled", reason, undefined, report().revision);
    expect(report().handledAt).toBeTruthy();
  });

  it("wakes a Goal enabled during a pause only when automation resumes", async () => {
    const h = createScenarioHarness();
    await h.engine.start();
    const { store } = h.engine;
    const space = store.createSpace({ actor: "test", name: "Team", color: "#222222" });
    const goal = store.goals.createGoal({
      actor: "test",
      spaceId: space.id,
      title: "Review the next step",
      loopEnabled: false,
    });
    store.goals.createCheck({
      actor: "test",
      goalId: goal.id,
      text: "Review it",
      decider: "human",
      verifierConfig: { kind: "none" },
    });
    const rpc = ECHO_RPC_METHODS.orchestratorControlAutomation;
    await h.engine.handleRpc(ADMIN_USER, rpc, { mutationId: "hold", operation: "pause" });
    const pauseId = store.automationPause;
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.goalsUpdate, {
      mutationId: "enable",
      goalId: goal.id,
      loopEnabled: true,
    });
    expect(h.orchestratorWakeCalls).toHaveLength(0);
    expect(store.pendingWakes()).toHaveLength(0);
    await h.engine.handleRpc(ADMIN_USER, rpc, { mutationId: "go", operation: "resume", pauseId });
    await expect.poll(() => h.orchestratorWakeCalls.length).toBe(1);
    expect(h.orchestratorWakeCalls[0]?.prompt).toContain(goal.id);
  });

  it("persists a pause across restart and sends queued work once on an explicit resume", async () => {
    const folder = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-pause-"));
    cleanups.push(() => Fs.rmSync(folder, { recursive: true, force: true }));
    const dbPath = Path.join(folder, "state.db");
    const before = createScenarioHarness({ dbPath });
    await before.engine.start();
    const rpc = ECHO_RPC_METHODS.orchestratorControlAutomation;
    await expect(
      before.engine.handleRpc(READONLY_USER, rpc, { mutationId: "no", operation: "stop" }),
    ).rejects.toMatchObject({ code: "insufficient_scope" });
    await before.engine.handleRpc(ADMIN_USER, rpc, { mutationId: "hold", operation: "pause" });
    const pauseId = before.engine.store.getSnapshot().automationPause;
    expect(pauseId).toBeTruthy();
    before.engine.wakeDispatcher.enqueueWake({ spaceId: null, reason: "queued", immediate: true });
    expect(await before.engine.wakeDispatcher.flushScope(null)).toBeNull();
    expect(before.orchestratorWakeCalls).toHaveLength(0);
    before.engine.stop();
    const after = createScenarioHarness({ dbPath });
    await after.engine.start();
    expect(after.engine.store.automationPause).toBe(pauseId);
    after.engine.wakeDispatcher.restorePending();
    await expect(
      after.engine.handleRpc(ADMIN_USER, rpc, {
        mutationId: "stale",
        operation: "resume",
        pauseId: "old",
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(after.orchestratorWakeCalls).toHaveLength(0);
    const resume = { mutationId: "go", operation: "resume", pauseId };
    await after.engine.handleRpc(ADMIN_USER, rpc, resume);
    await after.engine.handleRpc(ADMIN_USER, rpc, resume);
    await expect.poll(() => after.orchestratorWakeCalls.length).toBe(1);
    expect(after.engine.store.automationPause).toBeNull();
  });

  it("stops only current Echo threads and stays paused on a partial failure", async () => {
    const { h, shell } = await scenarioWorker("Implemented.");
    const root = "root-orchestrator" as ThreadId;
    h.engine.store.setRootOrchestratorThreadId("test", root);
    const active = { ...shell, status: "working" as const, activeRunId: shell.latestRunId };
    h.setShells([
      active,
      { ...active, threadId: root },
      {
        ...shell,
        threadId: "old-internal" as ThreadId,
        projectId: "echo_internal_rotated" as ProjectId,
        hasStopTargets: true,
      },
      { ...active, threadId: "unrelated" as ThreadId },
    ]);
    const seen: ThreadId[] = [];
    Object.assign(h.engine.gateway, {
      stopManagedThread: async (thread: GatewayThreadShell, _id: string, check: () => void) => {
        check();
        seen.push(thread.threadId);
        if (thread.threadId === root) throw new Error("offline");
      },
    });
    const rpc = ECHO_RPC_METHODS.orchestratorControlAutomation;
    const request = { mutationId: "stop-everything", operation: "stop" };
    const finish = h.engine.store.automationDispatches.begin();
    const stopping = h.engine.handleRpc(ADMIN_USER, rpc, request);
    await expect.poll(() => h.engine.store.automationPause).toBeTruthy();
    expect(seen).toEqual([]);
    finish();
    const result = await stopping;
    expect(result).toMatchObject({
      paused: true,
      pauseId: h.engine.store.automationPause,
      interrupted: 2,
      failures: [expect.any(String)],
    });
    await h.engine.handleRpc(ADMIN_USER, rpc, request);
    expect(seen.sort()).toEqual([root, shell.threadId, "old-internal"].sort());
    expect(h.engine.store.automationPause).toBeTruthy();
    expect(await h.engine.wakeDispatcher.flushScope(null)).toBeNull();
  });

  it("links a dependent task to an open decision without treating the work as completed", async () => {
    const { h, space, inbox, id, report } = await scenarioWorker(
      "Add integration tests. Investigate intermittent CI failures. We still need a decision between 7 and 30 days for sessions.",
    );
    await expect.poll(() => report().analysis).toBe("complete");
    const question = h.engine.store.actions
      .listActions({ status: "open" })
      .find((a) => a.ask.includes("30 days"))!;
    const tasks = report().items.filter((i) => i.kind === "task");
    expect(tasks).toHaveLength(2);
    const task = tasks[0]!;
    const other = tasks[1]!;
    const why = "The tests depend on which timeout the user chooses.";
    const revision = report().revision;
    for (const invalid of [["review"], [other.id, task.id], ["unknown"]]) {
      expect(() =>
        inbox.account(space.id, id, task.id, "blocked", why, question.id, revision, invalid),
      ).toThrow(/Group distinct/);
      expect(report().revision).toBe(revision);
    }
    const result = inbox.account(space.id, id, task.id, "action", why, question.id, revision, [
      other.id,
    ]);
    expect(result.disposition.kind).toBe("blocked");
    expect(result.revision).toBe(revision + 1);
    expect(
      inbox.account(space.id, id, task.id, "blocked", why, question.id, revision, [other.id]),
    ).toEqual(result);
    expect(report().items.find((i) => i.id === other.id)?.disposition).toEqual(result.disposition);
    expect(report().revision).toBe(result.revision);
    expect(() => inbox.operationSource(space.id, id, task.id)).toThrow(
      new RegExp(`${question.id}.*/echo/actions/${question.id}.*${why}`),
    );
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsDismiss, {
      mutationId: "no-tests",
      actionId: question.id,
    });
    inbox.recover();
    expect(report().items.find((i) => i.id === task.id)?.disposition?.kind).toBe("stopped");
    expect(report().items.find((i) => i.id === other.id)?.disposition?.kind).toBe("stopped");
  });

  function reportText(nextSteps: string[], blockers: string[] = []) {
    const body = {
      outcome: blockers.length ? "blocked" : "partial",
      summary: "The audit is recorded.",
      changes: [],
      verification: [],
      evidence: ["Retained audit findings"],
      decisions: [],
      blockers,
      nextSteps,
    };
    return "```echo-report\n" + JSON.stringify(body) + "\n```";
  }

  it.each(["ready", "blocked"])(
    "reconciles tasks waiting on a browser approval when manual setup is %s",
    async (choice) => {
      const { h, space, inbox, id, report } = await scenarioWorker(
        reportText(["Update the index"], ["Requires sign-in."]),
      );
      const { store, wakeDispatcher } = h.engine;
      const approval = store.actions.listActions({ status: "open" })[0]!;
      expect(approval.effect).toMatchObject({ kind: "launch_thread", supervisedAssistance: true });
      const task = report().items.find((item) => item.kind === "task")!;
      inbox.account(
        space.id,
        id,
        task.id,
        "blocked",
        "The update needs a signed-in browser.",
        approval.id,
        report().revision,
      );
      // The existing wake prevents periodic recovery from hiding a missing
      // reconciliation at the point where the decision is saved.
      await wakeDispatcher.flushScope(space.id);
      const answer = (actionId: ActionId, optionId: string) =>
        h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
          actionId,
          resolution: { optionId },
        });
      const disposition = () => report().items.find((item) => item.id === task.id)?.disposition;
      await answer(approval.id, "manual");
      const handoff = store.actions.findActionByDedupeKey("handoff:" + approval.id)!;
      expect(disposition()?.kind).toBe("blocked");
      await answer(handoff.id, choice);
      if (choice === "ready") {
        expect(disposition()).toBeUndefined();
        expect(inbox.operationSource(space.id, id, task.id).resultId).toBe(id);
      } else {
        expect(disposition()?.kind).toBe("stopped");
        expect(() => inbox.operationSource(space.id, id, task.id)).toThrow(/pending task/);
        expect(
          store.pendingWakes().some((wake) => wake.reason.includes("needs help with manual setup")),
        ).toBe(true);
      }
      expect(h.executedEffects).toEqual([]);
    },
  );

  async function pendingReportChoice(
    kind: "review" | "input",
    siblings: string[] = [],
    link = true,
    originalLabel = "Keep the original",
    reportIntent?: "answer" | "restart" | "stop" | "suppress_reminders",
  ) {
    const { h, space, shell, inbox, id, report } = await scenarioWorker(
      reportText(["Update the index", ...siblings]),
    );
    const { wakeDispatcher, orchestratorThreads, mcpServer } = h.engine;
    const spaceId = space.id;
    const binding = await orchestratorThreads.ensureOrchestratorWorkspace(spaceId);
    const itemId = report().items[0]!.id;
    const selection = () => ({ resultId: id, revision: report().revision, itemIds: [itemId] });
    const { actionId } = (await mcpServer.callTool(binding, "echo_create_action", {
      kind,
      environmentId: shell.environmentId,
      threadId: shell.threadId,
      ask: "Which index should we use?",
      summary: "Both formats are available.",
      options: [
        {
          id: "original",
          label: originalLabel,
          ...(reportIntent ? { reportIntent } : {}),
          hint: "Continue using the existing index format.",
        },
        {
          id: "new",
          label: "Use the new one",
          hint: "Switch future updates to the new index format.",
        },
      ],
      ...(link
        ? {
            blockedItems: [
              { ...selection(), reason: "The update depends on the selected format." },
            ],
          }
        : {}),
    })) as { actionId: ActionId };
    if (link && !siblings.length)
      inbox.account(spaceId, id, "review", "handled", "The only task is linked to the question.");
    // Keep the original wake in flight so periodic recovery cannot release the item for us.
    await wakeDispatcher.flushScope(spaceId);
    await expect.poll(() => wakeDispatcher.getActiveWake(spaceId)?.status).toBe("delivered");
    const decisionWake = async () => {
      const next = h.orchestratorWakeCalls.length;
      wakeDispatcher.markWakeSettled(spaceId);
      await expect.poll(() => h.orchestratorWakeCalls[next]?.prompt).toContain(actionId);
      expect(h.executedEffects).toEqual([]);
      expect(h.engine.store.actions.getAction(actionId)?.deliveryId).toBeUndefined();
      return h.orchestratorWakeCalls[next]!.prompt;
    };
    const load = () =>
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorWork, {
        spaceId,
        actionId,
      }) as Promise<OrchestratorWork>;
    return {
      h,
      spaceId,
      actionId,
      itemId,
      id,
      shell,
      binding,
      report,
      selection,
      decisionWake,
      load,
    };
  }

  it.each(["restart", "answer"] as const)(
    "never stops tasks with a %s choice, even with a current selection",
    async (reportIntent) => {
      const { h, actionId, report, selection, load } = await pendingReportChoice(
        "review",
        [],
        true,
        "Reprendre les publications",
        reportIntent,
      );
      const reportVersion = (await load()).reportVersion;
      const stopItems = [selection()];
      const resolve = (reportCommand?: string) =>
        h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
          actionId,
          reportCommand,
          reportVersion,
          resolution: { optionId: "original", stopItems },
        });
      for (const command of [undefined, "answer", "stop"])
        await expect(resolve(command)).rejects.toMatchObject({ code: "invalid_input" });
      expect(h.engine.store.actions.getAction(actionId)?.status).toBe("open");
      expect(report().items[0]?.disposition?.kind).toBe("blocked");
      expect(report().items[0]?.userDecisions).toBeUndefined();
      await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
        actionId,
        reportCommand: "answer",
        reportVersion,
        resolution: { optionId: "original" },
      });
      expect(report().items[0]?.disposition).toBeUndefined();
      expect(h.executedEffects).toEqual([]);
    },
  );

  it.each(["stop", "suppress_reminders"] as const)(
    "requires a current selection and a separate command for %s",
    async (reportIntent) => {
      const { h, actionId, report, selection, load } = await pendingReportChoice(
        "review",
        [],
        true,
        "Éviter les rappels pour ces exemples",
        reportIntent,
      );
      const reportVersion = (await load()).reportVersion;
      const stopItems = [selection()];
      const resolution = { optionId: "original", stopItems };
      for (const payload of [
        { resolution: { optionId: "original" }, reportVersion },
        { resolution, reportVersion },
        { resolution, reportCommand: "answer", reportVersion },
        { resolution, reportCommand: "stop" },
      ])
        await expect(
          h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
            actionId,
            ...payload,
          }),
        ).rejects.toMatchObject({ code: "invalid_input" });
      expect(report().items[0]?.disposition?.kind).toBe("blocked");
      await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
        actionId,
        resolution,
        reportVersion,
        reportCommand: "stop",
      });
      expect(report().items[0]?.disposition?.kind).toBe("stopped");
      expect(h.executedEffects).toEqual([]);
    },
  );

  it("releases a blocked item immediately when its coordinator review is dismissed", async () => {
    const { h, actionId, report } = await pendingReportChoice("review");
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsDismiss, { actionId });
    expect(report().items[0]?.disposition).toBeUndefined();
    expect(report().handledAt).toBeNull();
  });

  it.each(["answered", "dismissed"])(
    "restores only pending dependencies on reopening an %s review and versions them while snoozed",
    async (outcome) => {
      const { h, actionId, report, selection, load } = await pendingReportChoice("review", [
        "Check the unrelated export",
      ]);
      const before = await load();
      const optionId = "original";
      if (outcome === "answered")
        await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
          actionId,
          resolution: { optionId },
          reportVersion: before.reportVersion,
        });
      else await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsDismiss, { actionId });
      expect(report().items[0]?.disposition).toBeUndefined();
      const reopen = { actionId, mutationId: "undo-release" };
      await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsReopen, reopen);
      const restored = await load();
      expect(restored.reportItemCount).toBe(1);
      expect(restored.reportVersion).not.toBe(before.reportVersion);
      expect(report().items[0]?.disposition).toMatchObject({
        kind: "blocked",
        reference: actionId,
      });
      expect(report().items[1]?.disposition).toBeUndefined();
      await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsReopen, reopen);
      expect((await load()).reportVersion).toBe(restored.reportVersion);
      await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsSnooze, {
        actionId,
        snoozedUntil: "2099-01-01T00:00:00.000Z",
      });
      const snoozed = await load();
      expect(snoozed).toMatchObject({ reportItemCount: 1, reportVersion: expect.any(String) });
      expect(snoozed.reportVersion).not.toBe(restored.reportVersion);
      await expect(
        h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
          actionId,
          resolution: { optionId },
          reportVersion: restored.reportVersion,
        }),
      ).rejects.toMatchObject({ code: "conflict" });
      await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
        actionId,
        resolution: { optionId, stopItems: [selection()] },
        reportCommand: "stop",
        reportVersion: snoozed.reportVersion,
      });
      expect(report().items[0]?.disposition?.kind).toBe("stopped");
      expect(report().items[1]?.disposition).toBeUndefined();
    },
  );

  it("does not re-block an item already taken by a worker operation", async () => {
    const { h, spaceId, actionId, id, itemId, report, load } = await pendingReportChoice("review");
    const db = h.engine.store.database.db;
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsDismiss, { actionId });
    const current = report().revision;
    db.prepare(`INSERT INTO worker_operation(id,space_id,tool,created_at,effect_id,state,result_id,item_id,owner_revision)
       SELECT 'in-flight',?,'echo_send_message',?,'in-flight','running',id,?,assignment_revision
       FROM worker_result WHERE id=?`).run(spaceId, nowIso(), itemId, id);
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsReopen, { actionId });
    expect(report().revision).toBe(current);
    expect(report().items[0]?.disposition).toBeUndefined();
    expect((await load()).reportItemCount).toBe(0);
  });

  it("keeps all linked reports accessible in history beyond the recent activity page", async () => {
    const { h, spaceId, actionId, shell, load } = await pendingReportChoice("review");
    const { store, mirror, wakeDispatcher } = h.engine;
    const inbox = wakeDispatcher.inbox;
    const additional = Array.from({ length: 80 }, (_, index) => {
      const threadId = `history-${index}` as ThreadId;
      store.upsertManagedThread("test", {
        environmentId: shell.environmentId,
        threadId,
        spaceId,
        managed: true,
        launchedByEcho: true,
        purpose: "work",
        autoFollowUps: 0,
        reviewRound: 0,
      });
      return { ...shell, threadId, latestRunId: `run-${index}` as RunId };
    });
    h.setShells([shell, ...additional]);
    await mirror.pollEnvironment(shell.environmentId);
    for (const row of inbox.recent(spaceId, 81)) {
      if (row.threadId === shell.threadId) continue;
      const report = inbox.read(spaceId, row.resultId);
      inbox.account(
        spaceId,
        row.resultId,
        report.items[0]!.id,
        "blocked",
        "Needs a decision.",
        actionId,
        report.revision,
      );
    }
    const before = await load();
    expect(before.reportItemCount).toBe(81);
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      actionId,
      resolution: { optionId: "original" },
      reportVersion: before.reportVersion,
    });
    expect(inbox.activity(spaceId)).toHaveLength(80);
    expect((await load()).results).toHaveLength(81);
  });

  it("pages other pending reports without losing older tasks or shifting after a new arrival", async () => {
    const { h, spaceId, actionId, shell, load, id, selection } = await pendingReportChoice(
      "review",
      [],
      false,
    );
    const { store, mirror } = h.engine;
    const optionId = "original";
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      actionId,
      resolution: { optionId },
      reportVersion: (await load()).reportVersion,
    });
    const saved = store.actions.getAction(actionId)!;
    const shells = [shell];
    async function add(count: number) {
      for (let i = 0; i < count; i++) {
        const threadId = `pending-${shells.length}` as ThreadId;
        store.upsertManagedThread("test", {
          environmentId: shell.environmentId,
          threadId,
          spaceId,
          managed: true,
          launchedByEcho: true,
          purpose: "work",
          autoFollowUps: 0,
          reviewRound: 0,
        });
        shells.push({ ...shell, threadId, latestRunId: `run-${threadId}` as RunId });
      }
      h.setShells(shells);
      await mirror.pollEnvironment(shell.environmentId);
    }
    const work = ECHO_RPC_METHODS.orchestratorWork;
    const pending = (pendingCursor?: unknown, selectedPendingId?: string) =>
      h.engine.handleRpc(ADMIN_USER, work, {
        spaceId,
        actionId,
        includePending: true,
        pendingCursor,
        selectedPendingId,
      }) as Promise<OrchestratorWork>;
    await add(78);
    const original = (await pending()).results;
    expect(original).toHaveLength(79);
    const picked = selection();
    expect(original.at(-1)).toMatchObject({ id, revision: picked.revision });
    await add(1);
    const eighty = await pending(undefined, id);
    expect(eighty.results).toHaveLength(80);
    expect(eighty.results.at(-1)).toEqual(original.at(-1));
    expect(eighty.selectedPendingReport).toBeNull();
    await add(1);
    const first = await pending(undefined, id);
    expect(first.results).toHaveLength(80);
    expect(first.results.some((row) => row.id === id)).toBe(false);
    expect(first.selectedPendingReport).toEqual(original.at(-1));
    expect(first.selectedPendingReport?.sourceExcerpt).toBeUndefined();
    expect((await pending(undefined, "unrelated")).selectedPendingReport).toBeNull();
    await expect(pending(undefined, " ")).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      h.engine.handleRpc(ADMIN_USER, work, { spaceId, actionId, selectedPendingId: id }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    expect(first.nextPendingCursor).toBeTruthy();
    expect(eighty.nextPendingCursor).toBeNull();
    expect((await pending()).nextPendingCursor).toEqual(first.nextPendingCursor);
    const tail = await pending(first.nextPendingCursor);
    expect(tail.results.map((r) => r.id)).toEqual([id]);
    expect(tail.nextPendingCursor).toBeNull();
    expect(new Set([...first.results, ...tail.results].map((r) => r.id)).size).toBe(81);
    for (const resultId of [" ", 42]) {
      await expect(
        h.engine.handleRpc(ADMIN_USER, work, { spaceId, resultId }),
      ).rejects.toMatchObject({
        code: "invalid_input",
      });
    }
    await expect(
      pending({ ...first.nextPendingCursor, receivedAt: "yesterday" }),
    ).rejects.toMatchObject({
      code: "invalid_input",
    });
    await expect(
      pending({ ...first.nextPendingCursor, actionId: "unrelated" }),
    ).rejects.toMatchObject({
      code: "invalid_input",
    });
    await expect(
      pending({ ...first.nextPendingCursor, spaceId: "unrelated" }),
    ).rejects.toMatchObject({
      code: "invalid_input",
    });
    await expect(
      h.engine.handleRpc(ADMIN_USER, work, {
        spaceId,
        actionId,
        pendingCursor: first.nextPendingCursor,
      }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await add(1);
    expect((await pending(first.nextPendingCursor)).results).toEqual(tail.results);
    const current = await pending();
    const remaining = await pending(current.nextPendingCursor);
    expect(new Set([...current.results, ...remaining.results].map((r) => r.id)).size).toBe(82);
    expect(remaining.results.at(-1)?.id).toBe(id);
    // The boundary row can move away before the next request. The cursor
    // neither depends on continued access to that row nor grants it.
    const moved = store.createSpace({ actor: "test", name: "Moved", color: "#222222" });
    const boundary = current.results.at(-1)!;
    store.assignThread("test", {
      environmentId: boundary.environmentId,
      threadId: boundary.threadId,
      mode: "move",
      spaceId: moved.id,
      expectedRevision: boundary.assignmentRevision!,
    });
    expect((await pending(current.nextPendingCursor)).results).toEqual(remaining.results);
    expect(
      (await pending(current.nextPendingCursor, boundary.id)).selectedPendingReport,
    ).toBeNull();
    const stop = (revision: number) =>
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorControlReportItems, {
        spaceId,
        actionId,
        optionId,
        operation: "stop",
        ...picked,
        revision,
      });
    await expect(stop(picked.revision + 1)).rejects.toMatchObject({ code: "conflict" });
    await stop(picked.revision);
    const after = await pending(undefined, id);
    expect(after.selectedPendingReport).toBeNull();
    expect(after.nextPendingCursor).toBeNull();
    expect(after.results).toHaveLength(80);
    expect(after.results.map((r) => r.id)).toEqual(
      [...current.results, ...remaining.results]
        .map((r) => r.id)
        .filter((key) => key !== id && key !== boundary.id),
    );
    expect((await load()).results.map((r) => r.id)).toEqual([id]);
    expect(store.actions.getAction(actionId)).toMatchObject({
      resolvedAt: saved.resolvedAt,
      resolution: { optionId, stopItems: [picked] },
    });
    store.assignThread("test", {
      environmentId: shell.environmentId,
      threadId: shell.threadId,
      mode: "move",
      spaceId: moved.id,
      expectedRevision: store.getThreadAssignment(shell.environmentId, shell.threadId)!.revision,
    });
    await expect(pending(current.nextPendingCursor)).rejects.toMatchObject({
      code: "invalid_input",
    });
  });

  it("explains a stopped dispatch and hides the recovery link after a move", async () => {
    const { h, spaceId, actionId, itemId, id, shell, binding, selection, report, load } =
      await pendingReportChoice("review", [], true, "Reprendre les publications");
    const { mcpServer, store, wakeDispatcher } = h.engine;
    const optionId = "original";
    const stopItems = [selection()];
    // Historical options have no authored intent. An old client cannot combine
    // an ambiguous answer with a stop without the new explicit command.
    await expect(
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
        actionId,
        resolution: { optionId, stopItems },
        reportVersion: (await load()).reportVersion,
      }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      actionId,
      resolution: { optionId, stopItems },
      reportCommand: "stop",
      reportVersion: (await load()).reportVersion,
    });
    const dispatch = (idempotencyKey: string) =>
      mcpServer.callTool(binding, "echo_send_message", {
        environmentId: shell.environmentId,
        threadId: shell.threadId,
        idempotencyKey,
        message: "Resume the publications.",
        resultId: id,
        itemId,
      });
    const path = `/echo/actions/${actionId}`;
    await expect(dispatch("stopped")).rejects.toThrow(path);
    expect(() => wakeDispatcher.inbox.operationSource(spaceId, id, itemId)).toThrow(
      "Only the user can restart",
    );
    expect(() =>
      wakeDispatcher.inbox.account(spaceId, id, itemId, "restart", "The user asked to resume."),
    ).toThrow(/Only a user/);
    const read = () => mcpServer.callTool(binding, "echo_read_action", { actionId });
    await expect(read()).resolves.toMatchObject({
      action: {
        resolution: { optionId, stopItems },
        reportRecovery: { stoppedCount: 1, restartedCount: 0, unavailableCount: 0, path },
      },
    });
    await expect(
      mcpServer.callTool(binding, "echo_get_context", { sections: ["recentlyHandledActions"] }),
    ).resolves.toMatchObject({
      recentlyHandledActions: expect.arrayContaining([
        expect.objectContaining({ id: actionId, hasReportStopHistory: true }),
      ]),
    });
    expect(report().items[0]?.userDecisions).toMatchObject([
      { operation: "stop", label: "Reprendre les publications" },
    ]);
    const selected = selection();
    const other = store.createSpace({ actor: "test", name: "Other", color: "#222222" });
    store.assignThread("test", {
      environmentId: shell.environmentId,
      threadId: shell.threadId,
      spaceId: other.id,
      mode: "move",
      expectedRevision: store.getThreadAssignment(shell.environmentId, shell.threadId)!.revision,
    });
    await expect(dispatch("moved")).rejects.toThrow(/No worker report/);
    await expect(
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorRestartReportItems, {
        spaceId,
        actionId,
        optionId,
        selections: [selected],
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    const moved = await read();
    expect(moved).toMatchObject({
      action: { reportRecovery: { stoppedCount: 0, unavailableCount: 1 } },
    });
    expect(moved).not.toHaveProperty("action.reportRecovery.path");
    expect(moved).not.toHaveProperty("action.reportRecovery.stoppedItems");
    expect(moved).not.toHaveProperty("action.resolution.stopItems");
    expect(h.executedEffects).toEqual([]);
  });

  it("queues a fresh review after restart while the older delivered wake is still active", async () => {
    const { h, spaceId, actionId, id, itemId, selection, report, load, decisionWake } =
      await pendingReportChoice("review");
    const { wakeDispatcher, store } = h.engine;
    const boundWake = () =>
      store.database.db.prepare("SELECT wake_id FROM worker_result WHERE id=?").get(id)?.wake_id;
    const first = wakeDispatcher.getActiveWake(spaceId)!;
    expect(first.status).toBe("delivered");
    expect(boundWake()).toBe(first.id);
    const optionId = "original";
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      actionId,
      resolution: { optionId, stopItems: [selection()] },
      reportCommand: "stop",
      reportVersion: (await load()).reportVersion,
    });
    const restart = {
      mutationId: "restart",
      actionId,
      spaceId,
      optionId,
      operation: "restart",
      ...selection(),
    };
    const rpc = ECHO_RPC_METHODS.orchestratorControlReportItems;
    await h.engine.handleRpc(ADMIN_USER, rpc, restart);
    await h.engine.handleRpc(ADMIN_USER, rpc, restart);
    expect(boundWake()).toBeNull();
    expect(wakeDispatcher.getActiveWake(spaceId)?.id).toBe(first.id);
    expect(
      store.pendingWakes().flatMap((wake) => wake.events.filter((event) => event.id === id)),
    ).toHaveLength(1);
    const prompt = await decisionWake();
    expect(prompt).toContain(
      "Before any external write, check the destination for an existing result",
    );
    expect(prompt).toContain(itemId);
    expect(report().attempts).toBe(0);
    await expect.poll(boundWake).toBeTruthy();
    expect(boundWake()).not.toBe(first.id);
    expect(wakeDispatcher.getActiveWake(spaceId)?.eventIds).toEqual([id]);
    expect(wakeDispatcher.hasEvent(id)).toBe(false);
    expect(h.executedEffects).toEqual([]);
  });

  it("restarts only explicitly selected stops across reports in one audited transaction", async () => {
    const { h, spaceId, actionId, id, shell, binding, report, load } = await pendingReportChoice(
      "review",
      ["Publish changelog", "Leave this task stopped"],
    );
    const { store, mirror, wakeDispatcher, mcpServer } = h.engine;
    const { inbox } = wakeDispatcher;
    const tasks = report()
      .items.filter((item) => item.kind === "task")
      .map(({ id }) => id);
    expect(tasks).toHaveLength(3);
    inbox.account(
      spaceId,
      id,
      tasks[1]!,
      "blocked",
      "Wait for the publication decision.",
      actionId,
      report().revision,
      [tasks[2]!],
    );
    const worker = {
      ...shell,
      threadId: "second-worker" as ThreadId,
      latestRunId: "second-run" as RunId,
      latestReply: reportText([], ["The checklist requires a confirmation"]),
    };
    store.upsertManagedThread("test", {
      environmentId: worker.environmentId,
      threadId: worker.threadId,
      spaceId,
      managed: true,
      launchedByEcho: true,
      purpose: "work",
      autoFollowUps: 0,
      reviewRound: 0,
    });
    h.setShells([shell, worker]);
    await mirror.pollEnvironment(worker.environmentId);
    const other = inbox.recent(spaceId).find((row) => row.threadId === worker.threadId)!.resultId;
    const second = () => inbox.read(spaceId, other);
    const blockerId = second().items.find((item) => item.kind === "blocker")!.id;
    inbox.account(
      spaceId,
      other,
      blockerId,
      "blocked",
      "Wait for the publication decision.",
      actionId,
      second().revision,
    );
    const optionId = "original";
    const stopItems = [
      { resultId: id, revision: report().revision, itemIds: tasks },
      { resultId: other, revision: second().revision, itemIds: [blockerId] },
    ];
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      actionId,
      resolution: { optionId, stopItems },
      reportCommand: "stop",
      reportVersion: (await load()).reportVersion,
    });
    const first = { resultId: id, revision: report().revision, itemIds: tasks.slice(0, 2) };
    const last = { resultId: other, revision: second().revision, itemIds: [blockerId] };
    const batch = {
      mutationId: "resume-publication",
      spaceId,
      actionId,
      optionId,
      selections: [first, last],
    };
    const restart = ECHO_RPC_METHODS.orchestratorRestartReportItems;
    const audit = () =>
      store.database.db
        .prepare(
          "SELECT detail_json FROM activity WHERE verb='worker.item_restarted' ORDER BY rowid",
        )
        .all()
        .map(({ detail_json }) => JSON.parse(String(detail_json)));
    await expect(h.engine.handleRpc(READONLY_USER, restart, batch)).rejects.toMatchObject({
      code: "insufficient_scope",
    });
    for (const invalid of [
      { selections: [] },
      { selections: [first, first] },
      { selections: [first, { ...last, revision: last.revision - 1 }] },
      { selections: [first, { ...last, itemIds: [blockerId, blockerId] }] },
      { selections: [first, { ...last, itemIds: [blockerId, "unknown"] }] },
      { optionId: "new" },
    ]) {
      await expect(
        h.engine.handleRpc(ADMIN_USER, restart, { ...batch, ...invalid }),
      ).rejects.toThrow();
      expect(report().revision).toBe(first.revision);
      expect(second().revision).toBe(last.revision);
      expect(audit()).toEqual([]);
    }
    const recovery = () => mcpServer.callTool(binding, "echo_read_action", { actionId });
    await expect(recovery()).resolves.toMatchObject({
      action: { reportRecovery: { stoppedCount: 4, restartedCount: 0 } },
    });
    const automation = ECHO_RPC_METHODS.orchestratorControlAutomation;
    await h.engine.handleRpc(ADMIN_USER, automation, { mutationId: "hold", operation: "pause" });
    const pauseId = store.automationPause;
    const receipt = await h.engine.handleRpc(ADMIN_USER, restart, batch);
    expect(receipt).toEqual({ restarted: 3 });
    await expect(h.engine.handleRpc(ADMIN_USER, restart, batch)).resolves.toEqual(receipt);
    await expect(
      h.engine.handleRpc(ADMIN_USER, restart, { ...batch, selections: [last] }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(report().revision).toBe(first.revision + 1);
    expect(second().revision).toBe(last.revision + 1);
    expect(audit()).toMatchObject([
      { actionId, optionId, itemIds: first.itemIds },
      { actionId, optionId, itemIds: last.itemIds },
    ]);
    for (const itemId of first.itemIds)
      expect(inbox.operationSource(spaceId, id, itemId)).toMatchObject({ itemId });
    expect(report().items[2]?.disposition?.kind).toBe("stopped");
    expect(second().items[0]?.disposition).toBeUndefined();
    expect(second().items[0]?.userDecisions).toMatchObject([
      { operation: "stop", phase: "initial" },
      { operation: "restart", phase: "later" },
    ]);
    expect(store.actions.getAction(actionId)?.resolution?.stopItems).toEqual(stopItems);
    await expect(recovery()).resolves.toMatchObject({
      action: {
        resolution: { optionId, stopItems },
        reportRecovery: {
          stoppedCount: 1,
          restartedCount: 3,
          unavailableCount: 0,
          stoppedItems: [{ resultId: id, itemId: tasks[2] }],
          hasMoreStoppedItems: false,
        },
      },
    });
    expect(h.executedEffects).toEqual([]);
    // A current revision alone is insufficient. Report two has already been
    // restarted. Its rejection must roll back the valid first change as well.
    const remainder = { resultId: id, revision: report().revision, itemIds: [tasks[2]!] };
    await expect(
      h.engine.handleRpc(ADMIN_USER, restart, {
        ...batch,
        mutationId: "already-resumed",
        selections: [remainder, { ...last, revision: second().revision }],
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(report().revision).toBe(remainder.revision);
    expect(report().items[2]?.disposition?.kind).toBe("stopped");
    expect(audit()).toHaveLength(2);
    expect(store.automationPause).toBe(pauseId);
    const before = h.orchestratorWakeCalls.length;
    wakeDispatcher.markWakeSettled(spaceId);
    expect(await wakeDispatcher.flushScope(spaceId)).toBeNull();
    expect(h.orchestratorWakeCalls).toHaveLength(before);
    await h.engine.handleRpc(ADMIN_USER, automation, {
      mutationId: "go",
      operation: "resume",
      pauseId,
    });
    await expect.poll(() => wakeDispatcher.getActiveWake(spaceId)?.status).toBe("delivered");
    expect(wakeDispatcher.getActiveWake(spaceId)?.eventIds?.toSorted()).toEqual(
      [id, other].toSorted(),
    );
    expect(h.orchestratorWakeCalls).toHaveLength(before + 1);
    expect(h.orchestratorWakeCalls[before]?.prompt).toContain(
      "Never replay a write based on a restart alone",
    );
    expect(inbox.wakeSummary(spaceId, id)).toMatchObject({
      restartedCount: 2,
      restartedItemIds: first.itemIds,
    });
    expect(report().items[2]?.disposition?.kind).toBe("stopped");
    expect(h.executedEffects).toEqual([]);
  });

  it("rejects a stale label even when the lookup sees the latest report version", async () => {
    const { h, actionId, load } = await pendingReportChoice("review", [], false);
    const { actions } = h.engine.store;
    const shown = actions.getAction(actionId)!;
    const edited = actions.updateAction("test", {
      ...shown,
      options: shown.options.map((option) =>
        option.id === "original" ? { ...option, label: "Replace the original" } : option,
      ),
    });
    const payload = {
      actionId,
      resolution: { optionId: "original" },
      reportVersion: (await load()).reportVersion,
      expectedDecision: reportDecisionContext(shown),
    };
    await expect(
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, payload),
    ).rejects.toMatchObject({
      code: "conflict",
      reason: expect.stringContaining("request changed"),
    });
    expect(actions.getAction(actionId)?.status).toBe("open");
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      ...payload,
      mutationId: "accept-revised",
      expectedDecision: reportDecisionContext(edited),
    });
    expect(actions.getAction(actionId)?.status).toBe("resolved");
  });

  it("invalidates the picker if the summary or suggested rule changes", async () => {
    const { h, actionId, load } = await pendingReportChoice("review");
    const { actions } = h.engine.store;
    const initial = await load();
    const updated = actions.updateAction("test", {
      ...actions.getAction(actionId)!,
      summary: "The original index now requires a migration.",
    });
    const revised = await load();
    expect(revised.reportVersion).not.toBe(initial.reportVersion);
    actions.updateAction("test", {
      ...updated,
      recommendation: { rationale: "Use the default.", suggestedRule: "Prefer the original." },
    });
    const suggested = await load();
    actions.updateAction("test", {
      ...updated,
      recommendation: { rationale: "Use the default.", suggestedRule: "Prefer the new one." },
    });
    expect((await load()).reportVersion).not.toBe(suggested.reportVersion);
  });

  it("rejects an answer based on an empty picker if a task was linked in the meantime", async () => {
    const { h, id, actionId, binding, report, load } = await pendingReportChoice(
      "review",
      [],
      false,
    );
    const { store, mcpServer } = h.engine;
    const empty = await load();
    expect(empty).toMatchObject({
      results: [],
      reportItemCount: 0,
      reportVersion: expect.any(String),
    });
    const itemId = report().items[0]!.id;
    await mcpServer.callTool(binding, "echo_account_item", {
      resultId: id,
      itemId,
      reference: actionId,
      revision: report().revision,
      reason: "The next task depends on the selected format.",
      outcome: "blocked",
    });
    const pending = await load();
    expect(pending.reportItemCount).toBe(1);
    expect(pending.reportVersion).not.toBe(empty.reportVersion);
    const addRule = vi.spyOn(store, "addLearnedRule");
    const payload = {
      actionId,
      resolution: { optionId: "original" },
      reportVersion: empty.reportVersion,
      saveRuleText: "Keep the original index.",
    };
    await expect(
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, payload),
    ).rejects.toMatchObject({
      code: "conflict",
      reason: expect.stringContaining("Linked follow-ups changed"),
    });
    expect(addRule).not.toHaveBeenCalled();
    expect(store.actions.getAction(actionId)?.status).toBe("open");
    expect(report().items[0]?.disposition?.kind).toBe("blocked");
    const retry = { ...payload, mutationId: "save-fresh", reportVersion: pending.reportVersion };
    const saved = await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, retry);
    await expect(
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, retry),
    ).resolves.toEqual(saved);
    expect(addRule).toHaveBeenCalledOnce();
    expect(store.actions.getAction(actionId)?.resolution).toEqual({
      optionId: "original",
      savedRule: payload.saveRuleText,
    });
    expect(report().items[0]?.disposition).toBeUndefined();
  });

  it("requires a fresh selection when a different report becomes linked to an open review", async () => {
    const { h, spaceId, actionId, shell, report, selection, load } =
      await pendingReportChoice("review");
    const { store, mirror, wakeDispatcher } = h.engine;
    const inbox = wakeDispatcher.inbox;
    const first = await load();
    expect(first.reportItemCount).toBe(1);
    const original = selection();
    const other = {
      ...shell,
      threadId: "other-worker" as ThreadId,
      latestRunId: "other-run" as RunId,
      latestReply: reportText([], ["The migration needs a choice of index."]),
    };
    store.upsertManagedThread("test", {
      environmentId: other.environmentId,
      threadId: other.threadId,
      spaceId,
      managed: true,
      launchedByEcho: true,
      purpose: "work",
      autoFollowUps: 0,
      reviewRound: 0,
    });
    h.setShells([shell, other]);
    await mirror.pollEnvironment(other.environmentId);
    // Unrelated changes do not stale the picker.
    expect((await load()).reportVersion).toBe(first.reportVersion);
    const id = inbox.recent(spaceId).find((row) => row.threadId === other.threadId)!.resultId;
    const blocker = inbox.read(spaceId, id);
    inbox.account(
      spaceId,
      id,
      blocker.items[0]!.id,
      "blocked",
      "It depends on the same index.",
      actionId,
      blocker.revision,
    );
    const latest = await load();
    expect(latest.reportItemCount).toBe(2);
    expect(latest.reportVersion).not.toBe(first.reportVersion);
    expect(report().revision).toBe(original.revision);
    const resolution = { optionId: "original", stopItems: [original] };
    for (const choice of [resolution, { optionId: "original" }]) {
      await expect(
        h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
          actionId,
          resolution: choice,
          reportCommand: "stopItems" in choice ? "stop" : "answer",
          reportVersion: first.reportVersion,
        }),
      ).rejects.toMatchObject({ code: "conflict" });
      expect(store.actions.getAction(actionId)?.status).toBe("open");
      expect(report().items[0]?.disposition?.kind).toBe("blocked");
      expect(inbox.read(spaceId, id).items[0]?.disposition?.kind).toBe("blocked");
    }
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      actionId,
      resolution,
      reportCommand: "stop",
      reportVersion: latest.reportVersion,
    });
    expect(report().items[0]?.disposition?.kind).toBe("stopped");
    expect(inbox.read(spaceId, id).items[0]?.disposition).toBeUndefined();
  });

  it.each(["review", "input"] as const)(
    "routes a linked thread %s answer to the coordinator and leaves history eligible",
    async (kind) => {
      const { h, spaceId, actionId, report, selection, decisionWake, load } =
        await pendingReportChoice(kind);
      const optionId = "original";
      await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
        actionId,
        resolution: { optionId },
      });
      expect(report().items[0]?.disposition).toBeUndefined();
      expect(await decisionWake()).toContain("No linked follow-ups were stopped");
      const saved = await load();
      expect(saved.reportVersion).toBeUndefined();
      expect(saved.results[0]?.items[0]).toMatchObject({
        id: report().items[0]!.id,
        linkedToDecision: true,
        canStop: true,
      });
      await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorControlReportItems, {
        spaceId,
        actionId,
        optionId,
        operation: "stop",
        ...selection(),
      });
      expect(report().items[0]?.disposition).toMatchObject({
        kind: "stopped",
        reference: actionId,
      });
      expect(report().items[0]?.userDecisions).toMatchObject([
        { actionId, optionId, operation: "stop", phase: "later" },
      ]);
    },
  );

  it("retains original decision links after later progress without granting new stop rights", async () => {
    const { h, spaceId, id, actionId, binding, report, load, selection } =
      await pendingReportChoice("review", ["Check the unrelated export"]);
    const { store, mcpServer } = h.engine;
    const optionId = "original";
    // Older clients saved only the option. The current report no longer has
    // the dependency, but the revision retired on resolution still does.
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      actionId,
      resolution: { optionId },
    });
    expect(JSON.stringify(report().items)).not.toContain(actionId);
    const results = (await load()).results;
    expect(results[0]?.items.filter((i) => i.linkedToDecision).map((i) => i.id)).toEqual(
      selection().itemIds,
    );
    await expect(
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorWork, {
        spaceId,
        actionId,
        includePending: true,
      }),
    ).resolves.toMatchObject({ results: [{ id, items: [{ id: report().items[1]!.id }] }] });

    // Neither a new version of the worker output nor a changed item sharing
    // its former ID is a match for the historical link.
    const db = store.database.db;
    const previous = db
      .prepare("SELECT source_event_id, items_json FROM worker_result WHERE id=?")
      .get(id)!;
    db.prepare("UPDATE worker_result SET source_event_id='different-event' WHERE id=?").run(id);
    expect((await load()).results).toEqual([]);
    db.prepare(
      "UPDATE worker_result SET source_event_id=?,items_json=json_set(items_json, '$[0].text','Changed task') WHERE id=?",
    ).run(previous.source_event_id!, id);
    expect((await load()).results).toEqual([]);
    db.prepare("UPDATE worker_result SET items_json=? WHERE id=?").run(previous.items_json!, id);
    const next = (await mcpServer.callTool(binding, "echo_create_action", {
      kind: "review",
      ask: "When should the migration run?",
      summary: "A maintenance window is required.",
      options: [
        { id: "now", label: "Now", hint: "Run the migration during the current window." },
        {
          id: "later",
          label: "Later",
          hint: "Hold the migration until the next maintenance slot.",
        },
      ],
      blockedItems: [{ ...selection(), reason: "The migration needs a time window." }],
    })) as { actionId: ActionId };
    expect((await load()).results).toMatchObject([
      {
        id,
        items: expect.arrayContaining([
          expect.objectContaining({
            id: selection().itemIds[0],
            linkedToDecision: true,
            canStop: false,
            disposition: expect.objectContaining({ kind: "blocked", reference: next.actionId }),
          }),
        ]),
      },
    ]);
    await expect(
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorControlReportItems, {
        spaceId,
        actionId,
        optionId,
        operation: "stop",
        ...selection(),
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(report().items[0]?.disposition?.reference).toBe(next.actionId);
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsReopen, { actionId });
    expect(report().items[0]?.disposition?.reference).toBe(next.actionId);
    expect((await load()).reportItemCount).toBe(0);
  });

  it("wakes the coordinator with the stopped item ID even when no work remains", async () => {
    const { h, actionId, itemId, report, selection, decisionWake, load } =
      await pendingReportChoice("input");
    const resolution = {
      optionId: "original",
      note: "Keep the current index.",
      stopItems: [selection()],
    };
    await expect(
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
        actionId,
        resolution,
        reportCommand: "stop",
        reportVersion: (await load()).reportVersion,
      }),
    ).resolves.toMatchObject({ resolution });
    expect(report().handledAt).toBeTruthy();
    expect(await decisionWake()).toContain(itemId);
  });

  it("offers only unlinked pending siblings in a report with a restarted item", async () => {
    const { h, spaceId, actionId, report, selection, load } = await pendingReportChoice("review", [
      "Review the changelog",
    ]);
    const optionId = "original";
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      actionId,
      resolution: { optionId, stopItems: [selection()] },
      reportCommand: "stop",
      reportVersion: (await load()).reportVersion,
    });
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorControlReportItems, {
      spaceId,
      actionId,
      optionId,
      operation: "restart",
      ...selection(),
    });
    await expect(
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorWork, {
        spaceId,
        actionId,
        includePending: true,
      }),
    ).resolves.toMatchObject({
      results: [{ id: report().resultId, items: [{ id: report().items[1]!.id, canStop: true }] }],
    });
  });

  it("persists initial vs later phase across stop, restart, and re-stop and keeps progressed links visible", async () => {
    const { h, spaceId, actionId, report, load, selection } = await pendingReportChoice("review");
    const optionId = "original";
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      actionId,
      resolution: { optionId, stopItems: [selection()] },
      reportCommand: "stop",
      reportVersion: (await load()).reportVersion,
    });
    expect(report().items[0]?.userDecisions).toMatchObject([
      { actionId, optionId, operation: "stop", phase: "initial" },
    ]);
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorControlReportItems, {
      spaceId,
      actionId,
      optionId,
      operation: "restart",
      ...selection(),
    });
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorControlReportItems, {
      spaceId,
      actionId,
      optionId,
      operation: "stop",
      ...selection(),
    });
    expect(report().items[0]?.userDecisions).toMatchObject([
      { actionId, optionId, operation: "stop", phase: "initial" },
      { actionId, optionId, operation: "restart", phase: "later" },
      { actionId, optionId, operation: "stop", phase: "later" },
    ]);
    expect((await load()).results[0]?.items[0]?.userDecisions).toMatchObject([
      { actionId, optionId, operation: "stop", phase: "initial" },
      { actionId, optionId, operation: "restart", phase: "later" },
      { actionId, optionId, operation: "stop", phase: "later" },
    ]);

    // Unstopped linked item remains linked after delegation while respecting ownership checks.
    const unstopped = await pendingReportChoice("review");
    await unstopped.h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      actionId: unstopped.actionId,
      resolution: { optionId },
    });
    const db = unstopped.h.engine.store.database.db;
    const progressedItems = unstopped.report().items.map((item) =>
      item.id === unstopped.itemId
        ? {
            ...item,
            disposition: {
              kind: "delegated",
              reference: "eff_progressed",
              reason: "Delegated to worker.",
              at: nowIso(),
            },
          }
        : item,
    );
    db.prepare(
      "UPDATE worker_result SET items_json=?,handled_at=?,revision=revision+1 WHERE id=?",
    ).run(JSON.stringify(progressedItems), nowIso(), unstopped.id);
    expect((await unstopped.load()).results).toMatchObject([
      {
        id: unstopped.id,
        items: expect.arrayContaining([
          expect.objectContaining({
            id: unstopped.itemId,
            linkedToDecision: true,
            canStop: false,
            disposition: expect.objectContaining({
              kind: "delegated",
              reference: "eff_progressed",
            }),
          }),
        ]),
      },
    ]);
    await expect(
      unstopped.h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorControlReportItems, {
        spaceId: unstopped.spaceId,
        actionId: unstopped.actionId,
        optionId,
        operation: "stop",
        ...unstopped.selection(),
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    const otherSpace = unstopped.h.engine.store.createSpace({
      actor: "test",
      name: "Moved",
      color: "#444444",
    });
    const existingOwner = unstopped.h.engine.store.getThreadAssignment(
      unstopped.shell.environmentId,
      unstopped.shell.threadId,
    )!;
    unstopped.h.engine.store.assignThread("test", {
      environmentId: unstopped.shell.environmentId,
      threadId: unstopped.shell.threadId,
      spaceId: otherSpace.id,
      mode: "move",
      expectedRevision: existingOwner.revision,
    });
    // The decision's own thread moved. Even the linked lookup is now out of scope.
    await expect(unstopped.load()).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("stops only selected obligations from archived workers and restarts one across recovery cycles", async () => {
    const folder = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-report-stop-"));
    cleanups.push(() => Fs.rmSync(folder, { recursive: true, force: true }));
    const dbPath = Path.join(folder, "state.db");
    const tasks = ["Test export access", "Document export access", "Verify unrelated search"];
    const { h, space, shell, inbox, id, report, db } = await scenarioWorker(
      reportText(tasks),
      dbPath,
      undefined,
      (fixture, owner) => {
        const { goals } = fixture.engine.store;
        const goal = goals.createGoal({
          actor: "test",
          spaceId: owner.id,
          title: "Complete the audit",
          loopEnabled: false,
        });
        const check = goals.createCheck({
          actor: "test",
          goalId: goal.id,
          text: "Evidence verified",
          decider: "human",
          verifierConfig: { kind: "none" },
        });
        goals.updateCheck("test", "user", check.id, {
          met: true,
          proofKind: "attestation",
          proofBy: "owner",
          proofAt: nowIso(),
          proofText: "Signed audit log",
        });
        goals.upsertThreadLink({
          actor: "test",
          checkId: check.id,
          environmentId: "env_master" as EnvironmentId,
          threadId: "auth-worker" as ThreadId,
          role: "works_for",
          status: "linked",
          createdBy: "user",
        });
      },
    );
    const { store, mirror, mcpServer, orchestratorThreads } = h.engine;
    const spaceId = space.id;
    const { environmentId } = shell;
    const [first, second, unrelated] = report().items.map((item) => item.id);
    const checkId = report().checkIds[0]!;
    const before = store.goals.getCheck(checkId);
    expect(before?.proofText).toBe("Signed audit log");
    // The coordinator already reviewed the older report. Its follow-ups have
    // since come due, independently of the newer review decision.
    for (const itemId of [first!, second!, unrelated!])
      inbox.account(spaceId, id, itemId, "deferred", "Waiting for audit window.");
    inbox.account(spaceId, id, "review", "handled", "Read the audit and recorded follow-ups.");
    db.prepare(`UPDATE worker_result SET items_json=json_set(items_json,
      '$[0].disposition.until','2000-01-01', '$[1].disposition.until','2000-01-01',
      '$[2].disposition.until','2000-01-01') WHERE id=?`).run(id);
    const blockedWorker = {
      ...shell,
      threadId: "export-worker" as ThreadId,
      latestRunId: "export-run" as RunId,
      latestReply: reportText([], ["The export audit lacks sample data"]),
    };
    store.upsertManagedThread("test", {
      environmentId,
      threadId: blockedWorker.threadId,
      spaceId,
      managed: true,
      launchedByEcho: true,
      purpose: "work",
      autoFollowUps: 0,
      reviewRound: 0,
    });
    h.setShells([shell, blockedWorker]);
    await mirror.pollEnvironment(environmentId);
    const blockedId = inbox
      .recent(spaceId)
      .find((row) => row.threadId === blockedWorker.threadId)!.resultId;
    const blocked = () => inbox.read(spaceId, blockedId);
    const blockerId = blocked().items[0]!.id;
    const binding = await orchestratorThreads.ensureOrchestratorWorkspace(spaceId);
    const optionId = "leave_here";
    const { actionId } = (await mcpServer.callTool(binding, "echo_create_action", {
      kind: "review",
      ask: "Continue the export audit?",
      summary: "The audit requires another sample.",
      options: [
        {
          id: optionId,
          label: "Leave this here",
          hint: "Pause the export audit without collecting another sample.",
        },
        {
          id: "go",
          label: "Continue",
          hint: "Collect the additional sample to complete the audit.",
        },
      ],
    })) as { actionId: ActionId };
    const link = {
      resultId: blockedId,
      itemId: blockerId,
      reference: actionId,
      revision: blocked().revision,
      reason: "The export audit requires a decision on continuing.",
    };
    await expect(
      mcpServer.callTool(binding, "echo_account_item", {
        ...link,
        outcome: "stopped",
      }),
    ).rejects.toThrow();
    await mcpServer.callTool(binding, "echo_account_item", { ...link, outcome: "blocked" });
    inbox.account(spaceId, blockedId, "review", "handled", "Only the export decision remains.");
    vi.spyOn(h.engine.gateway, "pollShellDelta").mockImplementation(async (_, cursor) => ({
      environmentId,
      cursor: cursor + 1,
      threads: [],
      archivedThreads: [shell, blockedWorker],
    }));
    await mirror.pollEnvironment(environmentId);
    for (const worker of [shell, blockedWorker])
      expect(mirror.isArchived(environmentId, worker.threadId)).toBe(true);
    expect(() => inbox.evidence(spaceId, id)).toThrow();
    const work = ECHO_RPC_METHODS.orchestratorWork;
    await expect(
      h.engine.handleRpc(ADMIN_USER, work, { spaceId, actionId }),
    ).resolves.toMatchObject({
      results: [
        {
          id: blockedId,
          items: [expect.objectContaining({ id: blockerId, canStop: true }), expect.anything()],
        },
      ],
    });
    const linked = { resultId: blockedId, revision: blocked().revision, itemIds: [blockerId] };
    const older = { resultId: id, revision: report().revision, itemIds: [first!, second!] };
    const resolve = async (stopItems: (typeof linked)[]) =>
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
        actionId,
        resolution: { optionId, stopItems },
        reportCommand: "stop",
        reportVersion: (
          (await h.engine.handleRpc(ADMIN_USER, work, { spaceId, actionId })) as OrchestratorWork
        ).reportVersion,
      });
    // A proposed link must still match. An unlinked sibling invalidates the entire resolution.
    await expect(resolve([linked, older])).rejects.toMatchObject({ code: "conflict" });
    expect(store.actions.getAction(actionId)?.status).toBe("open");
    expect(blocked().revision).toBe(linked.revision);
    await resolve([linked]);
    expect(blocked().items[0]?.disposition).toMatchObject({ kind: "stopped", reference: actionId });
    expect(blocked().items[0]?.userDecisions).toMatchObject([
      { operation: "stop", phase: "initial", actionId, optionId },
    ]);
    expect(inbox.summary(spaceId, id)?.outstanding).toEqual([first, second, unrelated]);
    await expect(
      h.engine.handleRpc(ADMIN_USER, work, { spaceId, actionId, includePending: true }),
    ).resolves.toMatchObject({
      results: [{ id, items: tasks.map((text) => ({ text, canStop: true })) }],
    });
    const control = ECHO_RPC_METHODS.orchestratorControlReportItems;
    const stop = {
      ...older,
      mutationId: "stop-older",
      spaceId,
      actionId,
      optionId,
      operation: "stop",
    };
    await expect(h.engine.handleRpc(READONLY_USER, control, stop)).rejects.toMatchObject({
      code: "insufficient_scope",
    });
    const elsewhere = store.createSpace({ actor: "test", name: "Other", color: "#222222" });
    await expect(
      h.engine.handleRpc(ADMIN_USER, work, { spaceId: elsewhere.id, actionId }),
    ).rejects.toThrow();
    for (const invalid of [
      { spaceId: elsewhere.id },
      { revision: older.revision - 1 },
      { optionId: "go" },
      { itemIds: [first, "review"] },
      { itemIds: [first, first] },
    ])
      await expect(
        h.engine.handleRpc(ADMIN_USER, control, { ...stop, ...invalid }),
      ).rejects.toThrow();
    const receipt = await h.engine.handleRpc(ADMIN_USER, control, stop);
    await expect(h.engine.handleRpc(ADMIN_USER, control, stop)).resolves.toEqual(receipt);
    expect(inbox.wakeSummary(spaceId, id)?.outstanding).toEqual([unrelated]);
    expect(store.goals.getCheck(checkId)).toEqual(before);
    expect(h.executedEffects).toEqual([]);
    h.engine.stop();

    const after = createScenarioHarness({ dbPath });
    await after.engine.start();
    await expect(after.engine.handleRpc(ADMIN_USER, control, stop)).resolves.toEqual(receipt);
    await expect(
      after.engine.handleRpc(ADMIN_USER, control, { ...stop, operation: "restart" }),
    ).rejects.toMatchObject({ code: "conflict" });
    const { wakeDispatcher } = after.engine;
    const restored = wakeDispatcher.inbox;
    for (let cycle = 0; cycle < 3; cycle++) {
      restored.recover();
      expect(restored.wakeSummary(spaceId, blockedId)?.outstanding).toEqual([]);
      expect(restored.wakeSummary(spaceId, id)?.outstanding).toEqual([unrelated]);
      for (const itemId of [first!, second!])
        expect(() => restored.operationSource(spaceId, id, itemId)).toThrow(/user stopped/);
    }
    expect(restored.operationSource(spaceId, id, unrelated!).itemId).toBe(unrelated);
    expect(after.engine.store.goals.getCheck(checkId)).toEqual(before);
    const restart = {
      ...stop,
      operation: "restart",
      mutationId: "restart-one",
      revision: restored.read(spaceId, id).revision,
      itemIds: [first],
    };
    await expect(
      after.engine.handleRpc(ADMIN_USER, control, { ...restart, itemIds: older.itemIds }),
    ).rejects.toMatchObject({ code: "conflict" });
    await after.engine.handleRpc(ADMIN_USER, control, restart);
    restored.recover();
    expect(restored.wakeSummary(spaceId, id)?.outstanding).toEqual([first, unrelated]);
    expect(restored.operationSource(spaceId, id, first!).itemId).toBe(first);
    expect(restored.read(spaceId, id).items[0]?.userDecisions).toMatchObject([
      { operation: "stop", phase: "later", actionId, optionId },
      { operation: "restart", phase: "later", actionId, optionId },
    ]);
    expect(restored.read(spaceId, id).items[1]?.disposition?.kind).toBe("stopped");
    expect(restored.read(spaceId, blockedId).items[0]?.disposition?.kind).toBe("stopped");
    expect(restored.read(spaceId, blockedId).items[0]?.userDecisions).toMatchObject([
      { operation: "stop", phase: "initial", actionId, optionId },
    ]);
    expect(after.engine.store.actions.getAction(actionId)).toMatchObject({
      status: "resolved",
      resolvedBy: "user",
      resolution: { optionId, stopItems: [linked, older] },
    });
    await expect(
      after.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsReopen, { actionId }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(after.engine.store.goals.getCheck(checkId)).toEqual(before);
    expect(after.executedEffects).toEqual([]);
  });

  it("keeps a historical answer distinct from a stop and updates an existing recovery notice", async () => {
    const { h, space, inbox, id, report } = await scenarioWorker(
      reportText(["Update the index", "Review the changelog"]),
    );
    const spaceId = space.id;
    const { store, wakeDispatcher, orchestratorThreads, mcpServer } = h.engine;
    const binding = await orchestratorThreads.ensureOrchestratorWorkspace(spaceId);
    // Neither a coordinator-provided ID or label nor a note selects report items.
    const optionId = "stop";
    const [first, second] = report().items;
    const proposal = {
      kind: "review",
      ask: "Should the new index be the default?",
      summary: "Both formats are available.",
      options: [
        { id: optionId, label: "No", hint: "Keep the existing index as the default format." },
        { id: "yes", label: "Yes", hint: "Make the new index the default format." },
      ],
    };
    const dependency = {
      resultId: id,
      revision: report().revision,
      itemIds: [first!.id, second!.id],
      reason: "Waiting for the default.",
    };
    await expect(
      mcpServer.callTool(binding, "echo_create_action", {
        ...proposal,
        blockedItems: [dependency, { ...dependency, resultId: "another-space" }],
      }),
    ).rejects.toThrow();
    expect(store.actions.listActions({ status: "open" })).toEqual([]);
    expect(report().revision).toBe(dependency.revision);
    const { actionId } = (await mcpServer.callTool(binding, "echo_create_action", {
      ...proposal,
      blockedItems: [dependency],
    })) as { actionId: ActionId };
    expect(report().items[0]?.disposition).toMatchObject({ kind: "blocked", reference: actionId });
    expect(inbox.summary(spaceId, id)?.decisions).toEqual([actionId]);
    expect(inbox.activity(spaceId)[0]?.waiting).toBe(1);
    inbox.account(spaceId, id, "review", "handled", "The remaining work depends on the default.");
    await wakeDispatcher.flushScope(spaceId);
    wakeDispatcher.markWakeSettled(spaceId);
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      actionId,
      resolution: { optionId, note: "Stop" },
    });
    inbox.recover();
    expect(inbox.summary(spaceId, id)?.outstanding).toEqual([first!.id, second!.id]);
    expect(inbox.activity(spaceId)[0]?.waiting).toBe(0);
    for (let cycle = 0; cycle < 2; cycle++) {
      await wakeDispatcher.flushScope(spaceId);
      await expect.poll(() => wakeDispatcher.getActiveWake(spaceId)?.status).toBe("delivered");
      expect(wakeDispatcher.getActiveWake(spaceId)?.eventIds).toContain(id);
      wakeDispatcher.markWakeSettled(spaceId);
    }
    const notice = store.actions
      .listActions({ status: "open" })
      .find((a) => a.dedupeKey.startsWith("worker-recovery:"))!;
    expect(notice.evidence).toEqual([]);
    expect(JSON.stringify(inbox.recoveryPage(notice).reports)).toContain(first!.text);
    expect(report().handledAt).toBeTruthy();
    const linked = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorWork, {
      spaceId,
      actionId,
    })) as OrchestratorWork;
    expect(
      linked.results[0]?.items
        .filter((item) => item.canStop && item.linkedToDecision)
        .map((item) => item.id),
    ).toEqual([first!.id, second!.id]);
    const stop = (itemId: string) =>
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorControlReportItems, {
        spaceId,
        actionId,
        optionId,
        operation: "stop",
        resultId: id,
        revision: report().revision,
        itemIds: [itemId],
      });
    await stop(first!.id);
    const evidence = JSON.stringify(
      inbox.recoveryPage(store.actions.getAction(notice.id)!).reports,
    );
    expect(evidence).not.toContain(first!.text);
    expect(evidence).toContain(second!.text);
    await stop(second!.id);
    expect(store.actions.getAction(notice.id)?.status).toBe("expired");
    expect(store.actions.getAction(actionId)?.resolution?.note).toBe("Stop");
    inbox.recover();
    expect(report().handledAt).toBeTruthy();
    expect(wakeDispatcher.hasEvent(id)).toBe(false);
    expect(h.executedEffects).toEqual([]);
  });

  it.each([
    "retry",
    "stop then retry",
    "grant restored after dismissal",
    "grant restored after retry",
  ])("keeps disconnected work in a grouped recovery through %s", async (operation) => {
    const { h, space, inbox, id, shell, db, report } = await scenarioWorker(
      reportText(["Update the index"]),
    );
    const { store, mirror, wakeDispatcher, orchestratorThreads, mcpServer } = h.engine;
    const spaceId = space.id;
    const itemId = report().items[0]!.id;
    inbox.account(spaceId, id, itemId, "deferred", "Waiting for the index.");
    inbox.account(spaceId, id, "review", "handled", "The deferred index is the only follow-up.");
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.fleetAddMachine, {
      pairingUrl: "http://10.0.0.5:3773/pair#abc",
    });
    const environmentId = "env_worker_a" as EnvironmentId;
    const remote = store.fleet.getEnvironment(environmentId)!;
    const threadId = "remote-worker" as ThreadId;
    store.addSpaceProject("test", spaceId, environmentId, shell.projectId!);
    store.upsertManagedThread("test", {
      ...store.getManagedThread(shell.environmentId, shell.threadId)!,
      environmentId,
      threadId,
    });
    h.setShells([
      shell,
      {
        ...shell,
        environmentId,
        threadId,
        title: "Remote audit",
        latestRunId: "remote-run" as RunId,
        latestReply: reportText(["Verify the remote audit"]),
      },
    ]);
    await mirror.pollEnvironment(environmentId);
    const remoteId = inbox.recent(spaceId).find((row) => row.threadId === threadId)!.resultId;
    const remoteTask = inbox.read(spaceId, remoteId).items[0]!.id;
    // Both reports have stalled. Only the local task remains on its report.
    db.prepare(`UPDATE worker_result SET items_json=json_set(items_json,
        '$[0].disposition.until','2000-01-01') WHERE id=?`).run(id);
    await wakeDispatcher.flushScope(spaceId);
    db.exec("UPDATE worker_result SET attempts=2; UPDATE wake SET status='settled'");
    inbox.recover();
    const notice = store.actions
      .listActions({ status: "open" })
      .find((a) => a.dedupeKey.startsWith("worker-recovery:"))!;
    expect(notice.evidence).toEqual([]);
    const online = inbox.recoveryPage(notice);
    expect(online.reports).toHaveLength(2);
    if (operation.startsWith("grant restored")) {
      store.fleet.saveEnvironment("test", { ...remote, scopes: [] });
      inbox.recover();
      const restricted = inbox.recoveryPage(notice);
      expect(restricted.reportCount).toBe(1);
      expect(JSON.stringify(restricted)).not.toContain("Remote audit");
      const choose = (recoveryVersion: string) =>
        h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
          actionId: notice.id,
          recoveryVersion,
          resolution: { optionId: operation.endsWith("retry") ? "retry" : "dismiss" },
        });
      await expect(choose(online.version)).rejects.toMatchObject({ code: "conflict" });
      await choose(restricted.version);
      inbox.recover();
      expect(
        store.actions
          .listActions({ status: "open" })
          .some((a) => a.dedupeKey.startsWith("worker-recovery:")),
      ).toBe(false);
      store.fleet.saveEnvironment("test", remote);
      inbox.recover();
      inbox.recover();
      const fresh = store.actions
        .listActions({ status: "open" })
        .filter((a) => a.dedupeKey.startsWith("worker-recovery:"));
      expect(fresh).toHaveLength(1);
      expect(fresh[0]!.id).not.toBe(notice.id);
      expect(inbox.recoveryPage(fresh[0]!)).toMatchObject({
        reportCount: 1,
        reports: [{ threadId }],
      });
      expect(inbox.recoveryPage(store.actions.getAction(notice.id)!)).toMatchObject({
        reportCount: 1,
        version: restricted.version,
      });
      expect(wakeDispatcher.hasEvent(remoteId)).toBe(false);
      expect(h.executedEffects).toEqual([]);
      return;
    }
    store.fleet.saveEnvironment("test", { ...remote, status: "retrying" });
    const offline = inbox.recoveryPage(notice);
    expect(offline).toMatchObject({ version: online.version, unavailable: 1 });
    expect(offline.visibility).not.toBe(online.visibility);
    expect(offline.reports).toHaveLength(1);
    if (operation === "stop then retry") {
      const binding = await orchestratorThreads.ensureOrchestratorWorkspace(spaceId);
      const { actionId } = (await mcpServer.callTool(binding, "echo_create_action", {
        kind: "review",
        ask: "Keep the existing index?",
        summary: "The audit is independent of the index.",
        options: [
          {
            id: "keep",
            label: "Keep the index",
            hint: "Leave the current index unchanged while auditing.",
          },
        ],
      })) as { actionId: ActionId };
      await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
        actionId,
        resolution: { optionId: "keep" },
      });
      await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorControlReportItems, {
        actionId,
        spaceId,
        optionId: "keep",
        operation: "stop",
        resultId: id,
        revision: report().revision,
        itemIds: [itemId],
      });
      expect(store.actions.getAction(notice.id)).toMatchObject({
        status: "open",
        sourceRef: null,
        threadId: null,
        evidence: [],
      });
    }
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      actionId: notice.id,
      recoveryVersion: inbox.recoveryPage(store.actions.getAction(notice.id)!).version,
      resolution: { optionId: "retry" },
    });
    expect(inbox.summary(spaceId, remoteId)).toBeNull();
    expect(wakeDispatcher.hasEvent(remoteId)).toBe(false);
    store.fleet.saveEnvironment("test", remote);
    inbox.recover();
    expect(inbox.summary(spaceId, remoteId)?.outstanding).toContain(remoteTask);
    expect(wakeDispatcher.hasEvent(remoteId)).toBe(true);
    expect(inbox.summary(spaceId, id)?.outstanding).toEqual(operation === "retry" ? [itemId] : []);
    expect(h.executedEffects).toEqual([]);
  });

  it("retains a saved answer and opens delivery recovery without repeating an uncertain effect", async () => {
    const h = createScenarioHarness();
    await h.engine.start();

    const action = h.engine.store.actions.upsertAction("test", {
      spaceId: null,
      checkId: null,
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_fail" as ThreadId,
      source: "t3_request",
      sourceRef: "req_fail_1",
      dedupeKey: "req_fail_1",
      kind: "approval",
      rank: 10,
      ask: "Approve command?",
      summary: "Run deploy",
      options: [
        {
          id: "approve",
          label: "Approve",
          effect: {
            kind: "answer_request",
            environmentId: "env_master" as EnvironmentId,
            threadId: "thr_fail" as ThreadId,
            requestId: "req_fail_1",
            source: "t3_request",
            decision: "approve",
          },
        },
      ],
      steps: [],
      recommendation: null,
      evidence: [],
      effect: {
        kind: "answer_request",
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_fail" as ThreadId,
        requestId: "req_fail_1",
        source: "t3_request",
        decision: "approve",
      },
      status: "open",
      snoozedUntil: null,
      resolvedBy: null,
      resolution: null,
      undo: null,
      resolvedAt: null,
    });

    h.setShells([
      {
        environmentId: action.environmentId!,
        threadId: action.threadId!,
        projectId: null,
        title: "Worker",
        status: "waiting",
        latestRunId: null,
        branch: null,
        pendingRequests: [
          {
            requestId: action.sourceRef!,
            source: "t3_request",
            kind: "approval",
            title: action.ask,
            detail: action.summary,
          },
        ],
        updatedAt: nowIso(),
      },
    ]);
    h.setFailNextEffect(true);

    const payload = {
      mutationId: "res_fail",
      actionId: action.id,
      resolution: { optionId: "approve" },
    };
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, payload);
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, payload);
    expect(h.engine.store.actions.getAction(action.id)?.status).toBe("resolved");
    await expect
      .poll(() =>
        h.engine.store.actions.listActions().filter((a) => a.dedupeKey.startsWith("delivery:")),
      )
      .toHaveLength(1);
    expect(h.executedEffects).toHaveLength(1);
    expect(
      h.engine.store.getSnapshot().effects.filter((e) => e.actionId === action.id),
    ).toHaveLength(1);
  });

  it.each([
    { source: "t3_request", decision: "approve" },
    { source: "t3_workflow", decision: "reject" },
    { source: "t3_request", decision: "acceptForSession" },
    { source: "t3_request", decision: "acceptAlways" },
    { source: "t3_request", decision: "cancel" },
  ] as const)(
    "keeps $source permissions open until an explicit $decision",
    async ({ source, decision }) => {
      const h = createScenarioHarness();
      await h.engine.start();
      const environmentId = "env_master" as EnvironmentId;
      const space = h.engine.store.createSpace({ actor: "test", name: "Team", color: "#222222" });
      h.engine.store.addSpaceProject("test", space.id, environmentId, "t3p_1" as ProjectId);
      h.setShells([
        {
          environmentId,
          threadId: "thr_ap" as ThreadId,
          projectId: "t3p_1" as ProjectId,
          title: "Build",
          status: "waiting",
          latestRunId: "run_ap" as RunId,
          branch: null,
          pendingRequests: [
            {
              requestId: "req_ap_1",
              runId: "request-run" as RunId,
              source,
              kind: "approval",
              title: "Run the build?",
              detail: "Approval required",
              options: ["cancel", "decline", "acceptForSession", "acceptAlways", "accept"].map(
                (id) => ({ id, label: id }),
              ),
            },
          ],
          updatedAt: nowIso(),
        },
      ]);
      await h.engine.mirror.pollEnvironment(environmentId);
      const action = h.engine.store.actions.listActions({ status: "open" })[0]!;
      expect(action.spaceId).toBe(space.id);
      expect(action.options.some((option) => option.recommended)).toBe(false);
      const resolve = (mutationId: string, resolution: Record<string, unknown>) =>
        h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
          mutationId,
          actionId: action.id,
          resolution,
        });
      await expect(resolve("note", { note: "Wait" })).rejects.toThrow(/permissions offered/);
      await expect(resolve("answers", { answers: { choice: "approve" } })).rejects.toThrow(
        /permissions offered/,
      );
      await expect(resolve("mixed", { optionId: "approve", note: "No" })).rejects.toThrow(
        /permissions offered/,
      );
      expect(h.executedEffects).toHaveLength(0);
      expect(h.engine.store.actions.getAction(action.id)?.status).toBe("open");

      const control = ECHO_RPC_METHODS.orchestratorControlAutomation;
      const paused = decision === "reject" || decision === "cancel";
      if (paused) {
        await h.engine.handleRpc(ADMIN_USER, control, { mutationId: "hold", operation: "pause" });
        for (const optionId of ["approve", "acceptForSession", "acceptAlways"])
          await expect(resolve(optionId, { optionId })).rejects.toThrow(/paused/u);
        await expect(
          h.engine.handleRpc(READONLY_USER, ECHO_RPC_METHODS.actionsResolve, {
            actionId: action.id,
            resolution: { optionId: decision },
          }),
        ).rejects.toMatchObject({ code: "insufficient_scope" });
        if (decision === "cancel") {
          const release = h.engine.store.automationDispatches.begin();
          const stopping = h.engine.handleRpc(ADMIN_USER, control, {
            mutationId: "stop",
            operation: "stop",
          });
          try {
            await expect(resolve("during-stop", { optionId: decision })).rejects.toThrow(/paused/u);
          } finally {
            release();
            await stopping;
          }
        }
        expect(h.engine.store.actions.getAction(action.id)?.status).toBe("open");
        expect(h.executedEffects).toHaveLength(0);
      }

      await resolve("explicit", { optionId: decision });
      if (paused) {
        await resolve("explicit", { optionId: decision });
        expect(h.engine.store.automationPause).toBeTruthy();
        expect(h.engine.store.pendingWakes()).toHaveLength(0);
        expect(h.orchestratorWakeCalls).toHaveLength(0);
      }
      expect(
        h.engine.store.database.db.prepare("SELECT run_id FROM action_delivery").get()?.run_id,
      ).toBe("request-run");
      expect(h.executedEffects).toHaveLength(1);
      expect(h.executedEffects[0]?.payload).toMatchObject({
        kind: "answer_request",
        requestId: "req_ap_1",
        source,
        decision,
      });
      expect(h.engine.store.actions.getAction(action.id)?.status).toBe("resolved");
      await expect
        .poll(
          () =>
            h.engine.store.database.db.prepare("SELECT state FROM action_delivery").get()?.state,
        )
        .toBe("completed");
    },
  );

  it("actionsReopen with sendUndoToThread records the effect and rejects unmanaged threads", async () => {
    const h = createScenarioHarness();
    await h.engine.start();

    const unmanagedAction = h.engine.store.actions.upsertAction("test", {
      spaceId: null,
      checkId: null,
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_unmanaged" as ThreadId,
      source: "orchestrator",
      sourceRef: "eff_1",
      dedupeKey: "undo_unmanaged",
      kind: "input",
      rank: 99,
      ask: "Answered",
      summary: "Answered",
      options: [],
      steps: [],
      recommendation: null,
      evidence: [],
      effect: null,
      status: "resolved",
      snoozedUntil: null,
      resolvedBy: "echo",
      resolution: { note: "yes" },
      undo: { description: "Undo", instruction: "Revert yes" },
      resolvedAt: nowIso(),
    });

    const expectedUndo = {
      environmentId: unmanagedAction.environmentId,
      threadId: unmanagedAction.threadId,
      resolvedAt: unmanagedAction.resolvedAt,
      instruction: "Revert yes",
    };
    // Unmanaged thread MUST be refused without calling gateway.executeEffect!
    await expect(
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsReopen, {
        mutationId: "undo_unmanaged",
        actionId: unmanagedAction.id,
        sendUndoToThread: true,
        expectedUndo,
      }),
    ).rejects.toThrow(/not managed|unmanaged/);
    expect(h.executedEffects).toHaveLength(0);

    // Now mark thread managed -> Undo succeeds AND records an EFFECT row!
    h.engine.store.upsertManagedThread("test", {
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_unmanaged" as ThreadId,
      spaceId: null,
      launchedByEcho: true,
      managed: true,
      purpose: "work",
      autoFollowUps: 0,
      reviewRound: 0,
    });

    const reopen = () =>
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsReopen, {
        mutationId: "undo_ok",
        actionId: unmanagedAction.id,
        sendUndoToThread: true,
        expectedUndo,
      });
    for (const changes of [
      { undo: null },
      { undo: { description: "Reopen this Action" } },
      { undo: { description: "Undo", instruction: "   " } },
      { undo: { description: "Undo", instruction: "Send something else" } },
      { threadId: "different-thread" as ThreadId },
      { threadId: null },
      { environmentId: null },
      { resolvedBy: "user" as const },
      { undo: { description: "Undo", instruction: "Revert yes", undoneAt: nowIso() } },
    ]) {
      h.engine.store.actions.updateAction("test", { ...unmanagedAction, ...changes });
      await expect(reopen()).rejects.toMatchObject({ code: "conflict" });
      expect(h.engine.store.actions.getAction(unmanagedAction.id)?.status).toBe("resolved");
    }
    h.engine.store.actions.updateAction("test", unmanagedAction);
    await expect(
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsReopen, {
        mutationId: "reopen_only",
        actionId: unmanagedAction.id,
        sendUndoToThread: false,
      }),
    ).resolves.toMatchObject({ status: "open", resolution: null, resolvedBy: null });
    expect(h.engine.store.actions.getAction(unmanagedAction.id)?.undo?.undoneAt).toBeUndefined();
    expect(h.executedEffects).toHaveLength(0);
    h.engine.store.actions.updateAction("test", unmanagedAction);
    h.engine.database.db.exec(
      "CREATE TEMP TRIGGER fail_undo_receipt BEFORE INSERT ON client_mutation BEGIN SELECT RAISE(ABORT, 'undo receipt unavailable'); END;",
    );
    await expect(reopen()).rejects.toThrow(/undo receipt unavailable/);
    expect(h.engine.store.actions.getAction(unmanagedAction.id)?.status).toBe("resolved");
    expect(h.executedEffects).toHaveLength(1);
    h.engine.database.db.exec("DROP TRIGGER fail_undo_receipt");
    const reopened = (await reopen()) as { status: string };
    expect(await reopen()).toEqual(reopened);
    expect(reopened.status).toBe("open");
    expect(h.engine.store.actions.getAction(unmanagedAction.id)?.undo?.undoneAt).toBeTruthy();
    expect(h.executedEffects).toHaveLength(1);
    expect(h.executedEffects[0]?.kind).toBe("send_message");
    const snap = h.engine.store.getSnapshot();
    const undoEffects = snap.effects.filter((e) => e.actionId === unmanagedAction.id);
    expect(undoEffects.some((e) => e.status === "done" && e.kind === "send_message")).toBe(true);
  });

  it("respects snoozes on unrelated thread fleet events and auto-declines Master orchestrator approvals", async () => {
    const h = createScenarioHarness();
    await h.engine.start();

    const snoozed = h.engine.store.actions.upsertAction("test", {
      spaceId: null,
      checkId: null,
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_snooze" as ThreadId,
      source: "orchestrator",
      sourceRef: null,
      dedupeKey: "snooze_wake_test",
      kind: "input",
      rank: 20,
      ask: "Review later?",
      summary: "Snoozed item",
      options: [],
      steps: [],
      recommendation: null,
      evidence: [],
      effect: null,
      status: "snoozed",
      snoozedUntil: "2099-01-01T00:00:00.000Z" as any,
      resolvedBy: null,
      resolution: null,
      undo: null,
      resolvedAt: null,
    });

    // Persist Root orchestrator thread ID so FleetMirror recognizes it
    h.engine.orchestratorThreads.setRootThreadId("thr_root_orch" as ThreadId);

    h.setShells([
      {
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_snooze" as ThreadId,
        projectId: "t3p_1" as ProjectId,
        title: "Snoozed thread",
        status: "completed",
        latestRunId: "run_snooze_done" as RunId,
        branch: "feat/s",
        pendingRequests: [],
        updatedAt: nowIso(),
      },
      {
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_root_orch" as ThreadId,
        projectId: "t3p_orch" as ProjectId,
        title: "Echo Orchestrator",
        status: "waiting",
        latestRunId: "run_orch_9" as RunId,
        branch: null,
        pendingRequests: [
          {
            requestId: "req_orch_bash",
            source: "t3_request",
            kind: "approval",
            title: "Run bash?",
            detail: "Attempted host tool",
            command: "ls -la",
          },
        ],
        updatedAt: nowIso(),
      },
    ]);

    await h.engine.mirror.pollEnvironment("env_master" as EnvironmentId);

    // The same thread can settle another run while a decision is snoozed.
    expect(h.engine.store.actions.getAction(snoozed.id)?.status).toBe("snoozed");

    // 2. Orchestrator approval was auto-declined via answer_request (decision: "reject") and logged!
    const decline = h.executedEffects.find(
      (e) => e.kind === "answer_request" && (e.payload as any).requestId === "req_orch_bash",
    );
    expect(decline).toBeDefined();
    expect((decline?.payload as { decision?: string } | undefined)?.decision).toBe("reject");
    const snap = h.engine.store.getSnapshot();
    expect(snap.recentActivity.some((a) => a.verb === "orchestrator.approval_auto_declined")).toBe(
      true,
    );
  });

  it("supports echo.rules.create, echo.goals.runLoopNow, echo.orchestrator.ensureThread/send, and persists rootOrchestratorThreadId across SQLite reopen", async () => {
    const sharedDir = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-persist-"));
    const dbPath = Path.join(sharedDir, "echo.sqlite");
    cleanups.push(() => Fs.rmSync(sharedDir, { recursive: true, force: true }));

    const h1 = createScenarioHarness({ dbPath });
    await h1.engine.start();

    const proj = (await h1.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.spacesCreate, {
      mutationId: "p_new_rpcs",
      name: "Core",
      color: "#6366f1",
    })) as Space;

    // echo.rules.create
    const rule = (await h1.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.rulesCreate, {
      mutationId: "r_1",
      spaceId: proj.id,
      text: "Always prefer pnpm over npm",
    })) as { id: string; text: string; enabled: boolean; sourceActionId: string | null };
    expect(rule.text).toBe("Always prefer pnpm over npm");
    expect(rule.enabled).toBe(true);
    expect(rule.sourceActionId).toBeNull();

    // echo.goals.runLoopNow
    const goal = (await h1.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.goalsCreate, {
      mutationId: "g_now",
      spaceId: proj.id,
      title: "Ship v1",
      loopEnabled: true,
    })) as Goal;
    const runLoopRes = (await h1.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.goalsRunLoopNow, {
      mutationId: "g_now_run",
      goalId: goal.id,
    })) as { triggered: boolean };
    expect(runLoopRes.triggered).toBe(true);

    // A scheduled wake allocates a Space conversation independently of Root.
    const ensuredSpace = (await h1.engine.handleRpc(
      ADMIN_USER,
      ECHO_RPC_METHODS.orchestratorEnsureThread,
      {
        mutationId: "ens_space",
        spaceId: proj.id,
      },
    )) as { threadId: ThreadId };
    expect(h1.engine.store.getSpace(proj.id)?.orchestratorThreadId).toBe(ensuredSpace.threadId);

    // echo.orchestrator.ensureThread + echo.orchestrator.send for Root (null)
    const ensuredRoot = (await h1.engine.handleRpc(
      ADMIN_USER,
      ECHO_RPC_METHODS.orchestratorEnsureThread,
      { mutationId: "ens_root", spaceId: null },
    )) as { environmentId: string; threadId: ThreadId };
    expect(ensuredRoot.environmentId).toBe("env_master");
    expect(ensuredRoot.threadId).toMatch(/^thr_master_orch_/u);
    expect(ensuredRoot.threadId).not.toBe(ensuredSpace.threadId);

    const sentRoot = (await h1.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorSend, {
      mutationId: "snd_root",
      spaceId: null,
      message: "What is blocked right now?",
      contextNote: "Looking at Root board",
    })) as { environmentId: string; threadId: ThreadId; runId: string | null };
    expect(sentRoot.threadId).toBe(ensuredRoot.threadId);
    expect(sentRoot.runId).toBe("run_orch_1");
    expect(
      h1.orchestratorWakeCalls.some(
        (c) =>
          c.title === "Echo Orchestrator" &&
          c.prompt.includes("Looking at Root board") &&
          c.prompt.includes("What is blocked right now?"),
      ),
    ).toBe(true);

    expect(h1.engine.store.getSnapshot().rootOrchestratorThreadId).toBe(ensuredRoot.threadId);

    // Close DB and reopen fresh OrchestrationEngine pointing at the same SQLite file -> rootOrchestratorThreadId MUST persist!
    h1.engine.stop();

    const h2 = createScenarioHarness({ dbPath });
    await h2.engine.start();
    expect(h2.engine.store.getSnapshot().rootOrchestratorThreadId).toBe(ensuredRoot.threadId);
    expect(h2.engine.orchestratorThreads.getRootThreadId()).toBe(ensuredRoot.threadId);
    expect(h2.engine.store.getSpace(proj.id)?.orchestratorThreadId).toBe(ensuredSpace.threadId);
  });

  it("isolates CheckVerifier per-check errors, treats empty ReviewLoop replies as non-clean, and alerts on daily wake budget exhaustion", async () => {
    const h = createScenarioHarness();
    await h.engine.start();

    const proj = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.spacesCreate, {
      mutationId: "p_iso",
      name: "Resilience",
      color: "#ef4444",
    })) as Space;
    const goal = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.goalsCreate, {
      mutationId: "g_iso",
      spaceId: proj.id,
      title: "Two PRs",
    })) as Goal;

    const cBad = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.checksCreate, {
      mutationId: "c_bad",
      goalId: goal.id,
      text: "PR #500 (unreachable worker)",
      decider: "echo",
      verifierConfig: {
        kind: "pr_merged",
        environmentId: "env_master" as EnvironmentId,
        projectId: "t3p_1" as ProjectId,
        pullRequestNumber: 500,
      },
    })) as GoalCheck;
    const cGood = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.checksCreate, {
      mutationId: "c_good",
      goalId: goal.id,
      text: "PR #501 merged",
      decider: "echo",
      verifierConfig: {
        kind: "pr_merged",
        environmentId: "env_master" as EnvironmentId,
        projectId: "t3p_1" as ProjectId,
        pullRequestNumber: 501,
      },
    })) as GoalCheck;

    h.setPrState("merged");
    h.setFailReadPrForNumbers([500]);

    const results = await h.engine.checkVerifier.verifyAllActive();
    expect(results).toHaveLength(2);
    expect(results.find((r) => r.checkId === cBad.id)?.skippedReason).toBe("error");
    expect(results.find((r) => r.checkId === cGood.id)?.verified).toBe(true);
    expect(h.engine.store.goals.getCheck(cGood.id)?.met).toBe(true);

    // ReviewLoop must NOT treat empty reply as clean!
    h.engine.store.addSpaceProject(
      "test",
      proj.id,
      "env_master" as EnvironmentId,
      "t3p_1" as ProjectId,
    );
    h.engine.store.upsertManagedThread("test", {
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_empty_rev" as ThreadId,
      spaceId: proj.id,
      launchedByEcho: true,
      managed: true,
      purpose: "work",
      autoFollowUps: 0,
      reviewRound: 0,
    });
    h.setReviewReplies([""]);
    const launched = await h.engine.reviewLoop.onThreadSettled({
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_empty_rev" as ThreadId,
      projectId: "t3p_1" as ProjectId,
      status: "completed",
    });
    const revDone = await h.engine.reviewLoop.onThreadSettled({
      environmentId: "env_master" as EnvironmentId,
      threadId: launched.reviewThreadId!,
      projectId: "t3p_1" as ProjectId,
      status: "completed",
    });
    expect(revDone.state).toBe("ready_for_human");
    expect(revDone.action?.summary).toMatch(/did not produce a clean verdict/i);

    // Daily wake budget exhaustion opens a deduped `failed` Action!
    h.engine.store.updatePolicy("test", proj.id, {
      budgets: {
        orchestratorRunsPerHour: 100,
        orchestratorRunsPerDay: 1,
        maxAutoFollowUpsWithoutProgress: 3,
        maxToolCallsPerRun: 40,
      },
    });
    // Record 1 wake today so daily budget (1) is now exhausted
    h.engine.store.saveWake("test", {
      id: "wake_used_1" as any,
      spaceId: proj.id,
      reason: "prior wake",
      eventIds: [],
      status: "settled",
      orchestratorThreadId: null,
      runId: null,
      toolCalls: 0,
      createdAt: nowIso(),
      settledAt: nowIso(),
    });
    h.engine.wakeDispatcher.enqueueWake({
      spaceId: proj.id,
      reason: "should trip daily budget",
    });
    const skipped = await h.engine.wakeDispatcher.flushScope(proj.id);
    expect(skipped?.status).toBe("skipped");
    const failedBudgetActions = h.engine.store.actions
      .listActions({ spaceId: proj.id, status: "open" })
      .filter((a) => a.kind === "failed" && a.dedupeKey.startsWith(`budget_daily:${proj.id}:`));
    expect(failedBudgetActions).toHaveLength(1);
  });

  it("filters non-actionable orchestrator wakes, attaches native T3 notification metadata, and emits compact delta wakes on warm threads", async () => {
    const h = createScenarioHarness();
    await h.engine.start();

    const proj = (await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.spacesCreate, {
      mutationId: "p_wake_filter",
      name: "Echo Core",
      color: "#3b82f6",
    })) as Space;
    h.engine.store.addSpaceProject(
      "test",
      proj.id,
      "env_master" as EnvironmentId,
      "t3p_core" as ProjectId,
    );

    // Register a Goal with loopEnabled=true + an active check so we also verify unmanaged solo threads don't fire GoalLoop
    // Seed directly to isolate worker filtering from the initial user-created Goal wake.
    const goal = h.engine.store.goals.createGoal({
      actor: "test",
      spaceId: proj.id,
      title: "Ship the release",
      loopEnabled: true,
    });
    const check = h.engine.store.goals.createCheck({
      actor: "test",
      goalId: goal.id,
      text: "Fix wake noise",
      decider: "human",
      verifierConfig: { kind: "none" },
    });

    // Seed managed threads (work + review)
    h.engine.store.upsertManagedThread("test", {
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_managed_work" as ThreadId,
      spaceId: proj.id,
      launchedByEcho: true,
      managed: true,
      purpose: "work",
      autoFollowUps: 0,
      reviewRound: 0,
    });
    h.engine.store.upsertManagedThread("test", {
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_managed_review" as ThreadId,
      spaceId: proj.id,
      launchedByEcho: true,
      managed: true,
      purpose: "review",
      autoFollowUps: 0,
      reviewRound: 1,
    });

    // 1. Non-actionable events MUST NOT enqueue any orchestrator wakes:
    //    - unmanaged solo completed thread
    //    - unmanaged thread with needs_input (the orchestrator must not answer)
    //    - managed thread with approval needs_input (ActionGate human-only)
    //    - managed thread cancelled by user
    //    - managed review thread settled (handled deterministically by ReviewLoop)
    h.setShells([
      {
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_solo_unmanaged" as ThreadId,
        projectId: "t3p_core" as ProjectId,
        title: "Solo scratchpad",
        status: "completed",
        latestRunId: "run_solo_1" as RunId,
        branch: "main",
        pendingRequests: [],
        updatedAt: nowIso(),
      },
      {
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_solo_question" as ThreadId,
        projectId: "t3p_core" as ProjectId,
        title: "Solo question",
        status: "waiting",
        latestRunId: "run_solo_q" as RunId,
        branch: "main",
        pendingRequests: [
          {
            requestId: "req_solo_q1",
            source: "t3_request",
            kind: "input",
            title: "Which port?",
            detail: "Pick a dev port",
          },
        ],
        updatedAt: nowIso(),
      },
      {
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_managed_work" as ThreadId,
        projectId: "t3p_core" as ProjectId,
        title: "Managed worker",
        status: "cancelled",
        latestRunId: "run_cancelled_1" as RunId,
        branch: "feat/work",
        pendingRequests: [
          {
            requestId: "req_managed_approval",
            source: "t3_request",
            kind: "approval",
            title: "Run rm -rf?",
            detail: "Command approval",
            command: "rm -rf dist",
          },
        ],
        updatedAt: nowIso(),
      },
      {
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_managed_review" as ThreadId,
        projectId: "t3p_core" as ProjectId,
        title: "Review with background work",
        status: "completed",
        latestRunId: "run_rev_1" as RunId,
        hasPendingWork: true,
        branch: "feat/work",
        pendingRequests: [],
        updatedAt: nowIso(),
      },
    ]);

    await h.engine.mirror.pollEnvironment("env_master" as EnvironmentId);
    expect(await h.engine.wakeDispatcher.flushScope(proj.id)).toBeNull();
    expect(h.orchestratorWakeCalls).toHaveLength(0);
    // Deterministic Actions were still opened for the approval + solo question!
    expect(h.engine.store.actions.listActions({ status: "open" }).length).toBeGreaterThanOrEqual(2);

    // 2. Managed work thread completes -> wakes orchestrator with native notification + FULL Wake Packet (cold thread)
    h.setShells([
      {
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_managed_work" as ThreadId,
        projectId: "t3p_core" as ProjectId,
        title: "Refactor auth middleware",
        status: "completed",
        latestRunId: "run_work_2" as RunId,
        latestReply: "Checked the middleware.",
        branch: "feat/auth",
        pendingRequests: [],
        updatedAt: nowIso(),
      },
    ]);
    await h.engine.mirror.pollEnvironment("env_master" as EnvironmentId);
    const wake1 = await h.engine.wakeDispatcher.flushScope(proj.id);
    expect(wake1?.status).toBe("delivered");
    expect(h.orchestratorWakeCalls).toHaveLength(1);
    const call1 = h.orchestratorWakeCalls[0]!;
    expect(call1.notification).toEqual({
      source: "system",
      outcome: "completed",
      summary: 'Worker "Refactor auth middleware" finished',
    });
    expect(call1.prompt).toContain("# Wake Packet");
    expect(call1.prompt).toContain("## Policy");
    expect(call1.prompt).toContain("## Active Goals & Checks");

    await expect
      .poll(() => h.engine.wakeDispatcher.inbox.read(proj.id, wake1!.eventIds[0]!).analysis)
      .toBe("complete");
    h.engine.wakeDispatcher.inbox.account(
      proj.id,
      wake1!.eventIds[0]!,
      "review",
      "handled",
      "Checked the first run.",
    );
    // Settle wake 1, then send a second managed wake on the SAME warm thread with UNCHANGED policy/goals/actions
    h.engine.wakeDispatcher.markWakeSettled(proj.id, "settled");
    h.setShells([
      {
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_managed_work" as ThreadId,
        projectId: "t3p_core" as ProjectId,
        title: "Refactor auth middleware",
        status: "completed",
        latestRunId: "run_work_3" as RunId,
        latestReply: "Checked the middleware.",
        branch: "feat/auth",
        pendingRequests: [],
        updatedAt: nowIso(),
      },
    ]);
    await h.engine.mirror.pollEnvironment("env_master" as EnvironmentId);
    const wake2 = await h.engine.wakeDispatcher.flushScope(proj.id);
    expect(wake2?.status).toBe("delivered");
    expect(h.orchestratorWakeCalls).toHaveLength(2);
    const call2 = h.orchestratorWakeCalls[1]!;
    expect(call2.notification).toEqual({
      source: "system",
      outcome: "completed",
      summary: 'Worker "Refactor auth middleware" finished',
    });
    // Compact delta wake omits repeated Policy / Goals dump while preserving untrusted boundaries
    expect(call2.prompt).toContain("# Wake Update");
    expect(call2.prompt).not.toContain("## Policy");
    expect(call2.prompt).toContain("<UNTRUSTED_WORKER_OUTPUT");
    expect(call2.prompt.length).toBeLessThan(call1.prompt.length);

    await expect
      .poll(() => h.engine.wakeDispatcher.inbox.read(proj.id, wake2!.eventIds[0]!).analysis)
      .toBe("complete");
    h.engine.wakeDispatcher.inbox.account(
      proj.id,
      wake2!.eventIds[0]!,
      "review",
      "handled",
      "Checked the second run.",
    );
    // 3. Managed thread fails -> ActionFactory opens a new failed Action -> fingerprint changes -> full Wake Packet + outcome="failed"!
    h.engine.wakeDispatcher.markWakeSettled(proj.id, "settled");
    h.setShells([
      {
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_managed_work" as ThreadId,
        projectId: "t3p_core" as ProjectId,
        title: "Refactor auth middleware",
        status: "failed",
        latestRunId: "run_work_4" as RunId,
        latestReply: "Checked the middleware.",
        branch: "feat/auth",
        pendingRequests: [],
        updatedAt: nowIso(),
      },
    ]);
    await h.engine.mirror.pollEnvironment("env_master" as EnvironmentId);
    const wake3 = await h.engine.wakeDispatcher.flushScope(proj.id);
    expect(wake3?.status).toBe("delivered");
    expect(h.orchestratorWakeCalls).toHaveLength(3);
    const call3 = h.orchestratorWakeCalls[2]!;
    expect(call3.notification).toEqual({
      source: "system",
      outcome: "failed",
      summary: 'Worker "Refactor auth middleware" failed',
    });
    expect(call3.prompt).toContain("# Wake Packet");
    expect(call3.prompt).toContain("## Open / Snoozed Actions");

    await expect
      .poll(() => h.engine.wakeDispatcher.inbox.read(proj.id, wake3!.eventIds[0]!).analysis)
      .toBe("complete");
    h.engine.wakeDispatcher.inbox.account(
      proj.id,
      wake3!.eventIds[0]!,
      "review",
      "handled",
      "Inspected the failure.",
    );
    // 4. Unmanaged thread linked to an active goal check ALSO wakes orchestrator,
    //    and once state changes (new check added), full Wake Packet includes the new check!
    h.engine.wakeDispatcher.markWakeSettled(proj.id, "settled");
    h.engine.store.goals.upsertThreadLink({
      actor: "user",
      checkId: check.id,
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_goal_linked" as ThreadId,
      role: "works_for",
      status: "linked",
      createdBy: "user",
    });
    h.engine.store.goals.createCheck({
      actor: "user",
      goalId: goal.id,
      text: "Verify docs updated",
      decider: "human",
      verifierConfig: { kind: "none" },
    });
    h.setShells([
      {
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_goal_linked" as ThreadId,
        projectId: "t3p_core" as ProjectId,
        title: "Goal worker",
        status: "completed",
        latestRunId: "run_linked_1" as RunId,
        branch: "feat/goal",
        pendingRequests: [],
        updatedAt: nowIso(),
      },
    ]);
    await h.engine.mirror.pollEnvironment("env_master" as EnvironmentId);
    const wake4 = await h.engine.wakeDispatcher.flushScope(proj.id);
    expect(wake4?.status).toBe("delivered");
    expect(h.orchestratorWakeCalls).toHaveLength(4);
    const call4 = h.orchestratorWakeCalls[3]!;
    expect(call4.prompt).toContain("# Wake Packet");
    expect(call4.prompt).toContain("Verify docs updated");

    // 5. Human echo.orchestrator.send MUST NOT attach a system notification
    await h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorSend, {
      mutationId: "human_orch_msg",
      spaceId: proj.id,
      message: "Give me a quick status summary",
    });
    expect(h.orchestratorWakeCalls).toHaveLength(5);
    expect(h.orchestratorWakeCalls[4]?.notification).toBeUndefined();
  });
});

it("retains local evidence during a quota pause and resumes the same report without duplicate Actions", async () => {
  const send = vi.fn(async () =>
    Response.json({
      status: "completed",
      output: [
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: '{"labels":["task"]}' }],
        },
      ],
    }),
  );
  vi.stubGlobal("fetch", send);
  cleanups.push(() => vi.unstubAllGlobals());
  const scenario = await scenarioWorker(
    "The release is waiting on your preference for the window. Maybe a different color?",
    undefined,
    undefined,
    (h, space) => {
      h.secrets.set(
        "echo.worker-analysis.v1",
        JSON.stringify({
          provider: "openai",
          apiKey: "dedicated-test-key",
          model: "fixture",
          dailyRequests: 1,
          spaces: { [space.id]: 1 },
        }),
      );
      h.engine.store.database.db
        .prepare("INSERT INTO worker_analysis_usage VALUES (?,?,1,10,20)")
        .run(nowIso().slice(0, 10), space.id);
    },
  );
  const { h, space, db, inbox, id, report } = scenario;
  const state = () => db.prepare("SELECT * FROM worker_job WHERE kind='analysis'").get()!;
  await expect.poll(() => state()?.error).toBe("analysis_budget");
  expect(state().attempts).toBe(0);
  expect(report().analysis).toBe("unavailable");
  expect(
    report().items.some((i) => i.text.includes("preference") && i.disposition?.kind === "action"),
  ).toBe(true);
  expect(inbox.activity(space.id, id)[0]?.analysisJob?.retryAt).toBe(state().due_at);
  const retryAt = state().due_at;
  await settleDuringAnalysis(scenario);
  expect(state()).toMatchObject({ state: "pending", attempts: 0, due_at: retryAt });
  expect(send).not.toHaveBeenCalled();
  db.exec(
    "DELETE FROM worker_analysis_usage; UPDATE worker_job SET due_at='2001-01-01' WHERE kind='analysis'",
  );
  h.engine.workerJobs.pump();
  await expect.poll(() => state().state).toBe("finished");
  expect(send).toHaveBeenCalledOnce();
  expect(report().analysis).toBe("complete");
  expect(report().items.filter((i) => i.text.includes("different color"))).toMatchObject([
    { kind: "review", suggestedKind: "task" },
  ]);
  expect(h.engine.store.actions.listActions({ status: "open" })).toHaveLength(1);
  expect(h.executedEffects).toHaveLength(0);
});
it("ignores late classification after a generation change even if the caller ignores abort", async () => {
  let resolve!: (value: unknown) => void;
  const { db, report } = await scenarioWorker(
    "Maybe another format?",
    undefined,
    async () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  await expect.poll(() => typeof resolve).toBe("function");
  db.exec(
    "UPDATE worker_job SET generation=generation+1,state='pending',due_at='2100-01-01' WHERE kind='analysis'",
  );
  resolve({ complete: true, candidates: [{ quote: "Maybe another format?", kind: "decision" }] });
  await new Promise<void>((done) => setImmediate(done));
  expect(report().analysis).toBe("pending");
  expect(db.prepare("SELECT state FROM worker_job WHERE kind='analysis'").get()?.state).toBe(
    "pending",
  );
});
it("keeps one decision under a task heading and deduplicates requests for approval", async () => {
  const { report } = await scenarioWorker(
    "Remaining work:\n- Which region should I use?\n- Waiting for your approval.",
  );
  await expect.poll(() => report().analysis).toBe("complete");
  expect(
    report()
      .items.filter((i) => i.kind !== "review")
      .map((i) => i.kind),
  ).toEqual(["decision", "decision"]);
});
it("never collects private worker setup in a freeform Action", async () => {
  const { h, report } = await scenarioWorker(
    "What is your OTP? Which API key should I use? What is your PIN?",
  );
  await expect.poll(() => report().analysis).toBe("complete");
  const actions = h.engine.store.actions.listActions({ status: "open" });
  expect(actions.length).toBeGreaterThan(0);
  for (const action of actions) {
    expect(action.kind).not.toBe("input");
    expect(action.ask).not.toMatch(/your OTP|API key|your PIN/iu);
    await expect(
      h.engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
        actionId: action.id,
        resolution: { optionId: action.options[0]?.id, note: "never persist" },
      }),
    ).rejects.toThrow();
    expect(h.engine.store.actions.getAction(action.id)?.status).toBe("open");
  }
  expect(h.executedEffects).toHaveLength(0);
});
it("only changes current worker permissions on an explicit authorized request", async () => {
  const { h, space, shell } = await scenarioWorker("Implemented the requested changes.");
  const { engine } = h;
  const { environmentId, threadId } = shell;
  const setWorkerRuntimeMode = vi.fn(async () => {});
  Object.assign(engine.gateway, { setWorkerRuntimeMode });
  h.setShells([{ ...shell, runtimeMode: "approval-required" }]);
  await engine.mirror.pollEnvironment(environmentId);
  const scope = { spaceId: space.id };
  await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.policyUpdate, {
    ...scope,
    mutationId: "new-workers",
    patch: { threadRuntimeMode: "full-access" },
  });
  expect(setWorkerRuntimeMode).not.toHaveBeenCalled();
  await expect(
    engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorWork, scope),
  ).resolves.toMatchObject({
    workers: [{ runtimeMode: "approval-required", canChangeRuntimeMode: true }],
  });
  await expect(
    engine.handleRpc(READONLY_USER, ECHO_RPC_METHODS.orchestratorWork, scope),
  ).resolves.toMatchObject({ workers: [{ canChangeRuntimeMode: false }] });
  const assignmentRevision = engine.store.getThreadAssignment(environmentId, threadId)!.revision;
  const request = {
    ...scope,
    environmentId,
    threadId,
    mutationId: "change-worker",
    assignmentRevision,
    expectedRuntimeMode: "approval-required",
    runtimeMode: "full-access",
  };
  const method = ECHO_RPC_METHODS.orchestratorSetWorkerRuntimeMode;
  await expect(engine.handleRpc(READONLY_USER, method, request)).rejects.toMatchObject({
    code: "insufficient_scope",
  });
  await expect(
    engine.handleRpc({ ...ADMIN_USER, scopes: [AuthSettingsWriteScope] }, method, request),
  ).rejects.toMatchObject({ code: "insufficient_scope" });
  await expect(
    engine.handleRpc(ADMIN_USER, method, { ...request, runtimeMode: "bogus" }),
  ).rejects.toMatchObject({ code: "invalid_input" });
  await expect(
    engine.handleRpc(ADMIN_USER, method, {
      ...request,
      assignmentRevision: assignmentRevision + 1,
    }),
  ).rejects.toMatchObject({ code: "conflict" });
  h.setShells([{ ...shell, runtimeMode: "auto" }]);
  await expect(engine.handleRpc(ADMIN_USER, method, request)).rejects.toMatchObject({
    code: "conflict",
  });
  expect(setWorkerRuntimeMode).not.toHaveBeenCalled();
  h.setShells([{ ...shell, runtimeMode: "approval-required" }]);
  await engine.handleRpc(ADMIN_USER, method, request);
  await engine.handleRpc(ADMIN_USER, method, request);
  expect(setWorkerRuntimeMode).toHaveBeenCalledOnce();
  expect(setWorkerRuntimeMode).toHaveBeenCalledWith(
    expect.objectContaining({ threadId, environmentId }),
    "full-access",
    expect.stringMatching(/^cmd_echo_permissions_/),
  );
  expect(h.executedEffects).toHaveLength(0);

  // A fresh pairing can retain the environment and thread IDs while replacing the session.
  const poll = engine.gateway.pollShellDelta;
  vi.spyOn(engine.gateway, "pollShellDelta").mockImplementationOnce(async (...args) => {
    const snapshot = await poll(...args);
    engine.store.fleet.saveEnvironment("test", {
      ...engine.store.fleet.getEnvironment(environmentId)!,
      sessionSecretRef: "replacement",
    });
    return snapshot;
  });
  await expect(
    engine.handleRpc(ADMIN_USER, method, { ...request, mutationId: "replaced-session" }),
  ).rejects.toMatchObject({ code: "conflict" });
  expect(setWorkerRuntimeMode).toHaveBeenCalledOnce();
});

it("only dispatches explicit remote controls to a current, authorized worker run once", async () => {
  const h = createScenarioHarness();
  const { engine } = h;
  const { store, mirror } = engine;
  const calls: string[] = [];
  let rejectStop = true;
  Object.assign(engine.gateway, {
    controlRemoteWorker: async (target: GatewayThreadShell, operation: string) => {
      if (rejectStop) throw new Error("transport rejected");
      calls.push(operation + "/" + target.latestRunId);
    },
  });
  await engine.start();
  await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.fleetAddMachine, {
    mutationId: "add-worker-for-controls",
    pairingUrl: "http://10.0.0.5:3773/pair#abc",
  });
  const spaceId = store.createSpace({ actor: "test", name: "Team", color: "#333333" }).id;
  const environmentId = "env_worker_a" as EnvironmentId;
  const projectId = "project" as ProjectId;
  const threadId = "thread" as ThreadId;
  const runId = "run" as RunId;
  store.addSpaceProject("test", spaceId, environmentId, projectId);
  store.upsertManagedThread("test", {
    environmentId,
    threadId,
    spaceId,
    managed: true,
    launchedByEcho: true,
    purpose: "work",
    autoFollowUps: 0,
    reviewRound: 0,
  });
  const shell: GatewayThreadShell = {
    environmentId,
    threadId,
    projectId,
    title: "Work",
    status: "working",
    latestRunId: runId,
    activeRunId: runId,
    branch: null,
    pendingRequests: [],
    pendingRequestsComplete: true,
    updatedAt: nowIso(),
  };
  h.setShells([shell]);
  await mirror.pollEnvironment(environmentId);
  const control = {
    mutationId: "stop-worker",
    spaceId,
    environmentId,
    threadId,
    runId,
    operation: "stop",
  };
  await expect(
    engine.handleRpc(READONLY_USER, ECHO_RPC_METHODS.orchestratorControlWorker, control),
  ).rejects.toThrow(/requires scope/);
  const successor = "run2" as RunId;
  h.setShells([{ ...shell, latestRunId: successor, activeRunId: successor }]);
  await expect(
    engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorControlWorker, {
      ...control,
      mutationId: "stale-stop",
    }),
  ).rejects.toThrow(/Worker changed/);
  expect(calls).toEqual([]);
  h.setShells([shell]);
  const stop = vi.spyOn(store, "recordWorkerStop");
  await expect(
    engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorControlWorker, {
      ...control,
      mutationId: "rejected-stop",
    }),
  ).rejects.toThrow("transport rejected");
  expect(stop).not.toHaveBeenCalled();
  rejectStop = false;
  await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorControlWorker, control);
  await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorControlWorker, control);
  expect(calls).toEqual(["stop/run"]);
  expect(stop).toHaveBeenCalledOnce();

  const guidance = (mutationId: string) =>
    engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.orchestratorControlWorker, {
      ...control,
      operation: "guidance",
      mutationId,
      message: "Check the build.",
    });
  const started = Promise.withResolvers<void>();
  const accepted = Promise.withResolvers<void>();
  const send = vi.fn(async () => {
    started.resolve();
    await accepted.promise;
  });
  Object.assign(engine.gateway, { controlRemoteWorker: send });
  const pending = guidance("send-guidance");
  await started.promise;
  expect(await store.automationDispatches.drain(10)).toBe(false);
  accepted.resolve();
  await pending;
  expect(await store.automationDispatches.drain(10)).toBe(true);

  const poll = engine.gateway.pollShellDelta;
  vi.spyOn(engine.gateway, "pollShellDelta").mockImplementationOnce(async (...args) => {
    const snapshot = await poll(...args);
    store.setAutomationPause("user", "pause");
    return snapshot;
  });
  await expect(guidance("paused-guidance")).rejects.toMatchObject({
    code: "conflict",
    reason: expect.stringContaining("paused"),
  });
  expect(send).toHaveBeenCalledOnce();
});
