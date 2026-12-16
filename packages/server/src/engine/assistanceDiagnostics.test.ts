import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  WS_METHODS,
} from "@t3tools/contracts";
import {
  ECHO_RPC_METHODS,
  type ActionId,
  type EffectId,
  type EnvironmentId,
  type FleetEvent,
  type FleetEventId,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@echo/contracts";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import { OrchestrationEngine } from "../api/OrchestrationEngine.ts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import { T3GatewayLive } from "../fleet/T3GatewayLive.ts";
import { startMockT3Server, temporaryLoopbackHome } from "../fleet/loopbackT3.fixture.ts";
import type { EchoAuthenticatedUser, EchoHost } from "../host/EchoHost.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { nowIso } from "../time.ts";
import { proposeAssistance } from "./ActionProposals.ts";
import {
  describeAssistanceStatus,
  isAssistanceViewDiagnostic,
  shortAssistanceTabLabel,
  unavailableAssistanceStatus,
  type AssistanceBrowserStatus,
  type AssistanceStatusReport,
  type AssistanceViewState,
} from "./assistanceDiagnostics.ts";
import { supervisedBrowserThreadId } from "./assistanceThread.ts";
import type { WakeDispatcher } from "./WakeDispatcher.ts";
import { analyzeLocalEvidence } from "./WorkerAnalysis.ts";
import { WorkerInbox } from "./WorkerInbox.ts";

const databases: OrchestrationDatabase[] = [];
const engines: OrchestrationEngine[] = [];

afterEach(() => {
  for (const engine of engines.splice(0)) engine.stop();
  for (const db of databases.splice(0)) db.close();
});

const ADMIN_USER: EchoAuthenticatedUser = {
  sessionId: "sess_admin",
  subject: "dev@local",
  scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
};

function inboxFixture(supervisedHelper: boolean, task = "Guide preview check") {
  const database = new OrchestrationDatabase(":memory:");
  databases.push(database);
  const store = new OrchestrationStore(database, new ChangeFeed());
  const spaceId = store.createSpace({ actor: "test", name: "Docs", color: "#2563eb" }).id;
  const environmentId = "env_local" as EnvironmentId;
  const projectId = "proj_docs" as ProjectId;
  const threadId = supervisedHelper
    ? supervisedBrowserThreadId("guide-preview-check")
    : ("thr_ordinary_worker" as ThreadId);
  store.fleet.saveEnvironment("test", {
    environmentId,
    name: "Workstation",
    role: "master",
    endpointUrl: "http://127.0.0.1:3773",
    status: "connected",
    sessionSecretRef: "master:loopback",
    t3Version: null,
    scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
    capabilities: [],
    versionWarning: null,
    lastSeenAt: nowIso(),
  });
  store.addSpaceProject("test", spaceId, environmentId, projectId);
  let approvalActionId: ActionId | null = null;
  if (supervisedHelper) {
    const proposed = proposeAssistance(store, "test", spaceId, environmentId, projectId, task);
    approvalActionId = proposed.actionId;
    const action = store.actions.getAction(approvalActionId)!;
    store.actions.updateAction("user", {
      ...action,
      status: "resolved",
      resolvedBy: "user",
      resolution: { optionId: "approve" },
      resolvedAt: nowIso(),
    });
  }
  store.upsertManagedThread("test", {
    environmentId,
    threadId,
    spaceId,
    managed: true,
    launchedByEcho: true,
    purpose: supervisedHelper ? "helper" : "work",
    autoFollowUps: 0,
    reviewRound: 0,
  });
  const revision = store.getThreadAssignment(environmentId, threadId)!.revision;
  const inbox = new WorkerInbox(store, {
    hasEvent: () => false,
    enqueueWake: () => {},
  } as unknown as WakeDispatcher);

  function capture(id: string, latestReply: string, nativeOutput?: unknown) {
    const event: FleetEvent = {
      environmentId,
      threadId,
      type: "run_settled",
      runId: id as RunId,
      id: id as FleetEventId,
      dedupeKey: id,
      observedAt: "2026-12-16T12:00:00Z",
      processedAt: null,
      payload: {
        spaceId,
        assignmentRevision: revision,
        latestReply,
        nativeOutput,
        projectId,
        status: "completed",
      },
    };
    store.recordFleetEvent(event);
    inbox.capture(spaceId, event, task);
    if (inbox.read(spaceId, id).analysis === "pending") {
      inbox.analysisResult(
        {
          kind: "analysis",
          source_id: id,
          space_id: spaceId,
          owner_revision: revision,
          attempts: 1,
          generation: 1,
        },
        event,
        analyzeLocalEvidence({
          spaceId,
          evidence: latestReply,
          signal: new AbortController().signal,
        }),
      );
    }
    return inbox.read(spaceId, id);
  }

  return { store, spaceId, environmentId, projectId, threadId, approvalActionId, inbox, capture };
}

describe("assistance view diagnostic classification and deterministic routing", () => {
  it("routes shared-view diagnostics from an approved helper as blockers without input Actions while keeping genuine decisions and private steps", () => {
    const { store, spaceId, inbox, capture } = inboxFixture(true, "Guide preview check");

    const inputActions = () =>
      store.actions.listActions().filter((action) => action.kind === "input");

    // Turn 1: observable tab state, prose-only diagnostic question
    const first = capture("turn-1", "Can you see the reconnect button?");
    expect(inputActions()).toEqual([]);
    const diagnosticItem = first.items.find(
      (item) => item.text === "Can you see the reconnect button?",
    );
    expect(diagnosticItem).toMatchObject({ kind: "blocker" });
    expect(diagnosticItem?.disposition).toBeUndefined();

    // Turn 2: repeated with no remaining tab and paraphrased display diagnostics
    const second = capture(
      "turn-2",
      "Can you see the reconnect button?\nDo you see the shared browser visible now?",
    );
    expect(inputActions()).toEqual([]);
    expect(second.items.filter((item) => item.kind === "blocker")).toHaveLength(2);

    // Turn 3: structured diagnostic in decisions is also downgraded to a blocker
    const structured = capture("turn-3", "", {
      version: 1,
      outcome: "blocked",
      summary: "Waiting for the shared view.",
      changes: [],
      verification: [],
      evidence: [],
      blockers: [],
      nextSteps: [],
      decisions: [
        {
          key: "reconnect",
          question: "Can you see the reconnect button?",
          allowCustom: true,
          options: [
            { key: "yes", label: "Yes" },
            { key: "no", label: "No" },
          ],
          evidenceKeys: [],
        },
      ],
    });
    expect(inputActions()).toEqual([]);
    expect(structured.items.find((item) => item.kind === "blocker")?.text).toBe(
      "Can you see the reconnect button?",
    );

    // Turn 4: genuine manual-review decision and user-only observation remain input Actions
    const manualChoice = capture(
      "turn-4",
      "Can you see the reconnect button?\nShould I keep the review on hold or will you check the guide yourself?",
    );
    const createdInputs = inputActions();
    expect(createdInputs).toHaveLength(1);
    expect(createdInputs[0]?.ask).toBe(
      "Should I keep the review on hold or will you check the guide yourself?",
    );
    expect(createdInputs[0]?.summary).not.toContain("reconnect button");
    expect(manualChoice.items.find((item) => item.kind === "blocker")?.text).toBe(
      "Can you see the reconnect button?",
    );

    // Turn 5: genuine user-only observation outside the shared view is preserved
    capture("turn-5", "Can you see the confirmation email in your inbox?");
    expect(inputActions().map((action) => action.ask)).toContain(
      "Can you see the confirmation email in your inbox?",
    );

    // Turn 6: private setup remains routed through the private-setup flow
    const privateTurn = capture("turn-6", "Sign in required before opening the billing portal.");
    const privateBlocker = privateTurn.items.find((item) => item.kind === "blocker");
    expect(privateBlocker?.disposition?.kind).toBe("action");
    const setupAction = store.actions.getAction(privateBlocker!.disposition!.reference as ActionId);
    expect(setupAction?.kind).toBe("approval");
    expect(setupAction?.effect).toMatchObject({
      kind: "launch_thread",
      supervisedAssistance: true,
    });

    // A plausible reason and report revision alone are not verified viewer evidence.
    expect(() =>
      inbox.account(
        spaceId,
        first.resultId,
        diagnosticItem!.id,
        "handled",
        "Checked helper shared-view status: active and visible under helper control.",
        undefined,
        first.revision,
      ),
    ).toThrow(/verify an active shared view/);
  });

  it("leaves ordinary non-helper workers unchanged", () => {
    const { store, capture } = inboxFixture(false, "App reconnect modal");
    capture("ordinary-1", "Can you see the reconnect button?");
    expect(store.actions.listActions().filter((action) => action.kind === "input")).toMatchObject([
      { ask: "Can you see the reconnect button?" },
    ]);
  });

  it("distinguishes multilingual viewer diagnostics from genuine choices and private setup", () => {
    for (const diagnostic of [
      "Can you see the reconnect button?",
      "Do you see Open shared browser?",
      "Is the shared view visible?",
      "Is the interactive viewer paused?",
      "Did you release control in the shared browser?",
      "Have you handed control back?",
      "Do you see tab_3 listed?",
      "Voyez-vous le bouton Reconnecter ?",
      "Le navigateur partagé est-il visible ?",
      "Avez-vous rendu le contrôle ?",
      "¿Ves el botón de reconectar?",
      "Siehst du den Button zum erneuten Verbinden?",
    ]) {
      expect(isAssistanceViewDiagnostic(diagnostic), diagnostic).toBe(true);
    }

    for (const genuine of [
      "Would you like to complete the guide review manually?",
      "No shared view is available. Should you check the guide yourself or keep the review on hold?",
      "Should I publish the updated guide now?",
      "Can you see the confirmation email in your inbox?",
      "Did the printed receipt match the invoice total?",
      "Should I click the Reconnect button on the router page?",
      "Can you see the reconnect button on the gateway dashboard?",
      "Can you sign in to your account in the shared browser?",
      "Please enter your 2FA code in the browser.",
    ]) {
      expect(isAssistanceViewDiagnostic(genuine), genuine).toBe(false);
    }

    expect(
      isAssistanceViewDiagnostic("The shared view is unavailable. How should we proceed?", [
        "I’ll check the guide myself",
        "Keep the review on hold",
      ]),
    ).toBe(false);
    for (const choices of [
      ["Clicked Reconnect", "Still blank"],
      ["Yes, I see the reconnect button", "No, I don’t see it"],
    ])
      expect(isAssistanceViewDiagnostic("Can you see the reconnect button?", choices)).toBe(true);
    expect(isAssistanceViewDiagnostic("Can you see the reconnect button?", ["Yes", "No"])).toBe(
      true,
    );
  });
});

describe("guidance accuracy against available controls across all viewer states", () => {
  const checkedAt = "2026-12-16T12:00:00Z";

  const cases: ReadonlyArray<{
    readonly state: AssistanceViewState;
    readonly status: AssistanceBrowserStatus;
    readonly turnEnded: boolean;
    readonly mustContain: ReadonlyArray<string>;
    readonly mustNotContain: ReadonlyArray<string>;
    readonly expectedControls: ReadonlyArray<string>;
  }> = [
    {
      state: "active",
      status: {
        state: "active",
        visible: true,
        tabLabels: ["tab_3"],
        controlOwner: "agent",
        checkedAt,
      },
      turnEnded: false,
      mustContain: [
        "Guide preview check",
        "open and visible under helper control",
        "No viewer action is needed",
      ],
      mustNotContain: ["Reconnect", "Release control", "no shared view"],
      expectedControls: ["shared_browser_open", "open_in_helper_thread", "open_helper_thread"],
    },
    {
      state: "human_control",
      status: {
        state: "human_control",
        visible: true,
        tabLabels: ["tab_3"],
        controlOwner: "human",
        checkedAt,
      },
      turnEnded: false,
      mustContain: [
        "Guide preview check is waiting",
        "you currently have browser control",
        "Release control",
      ],
      mustNotContain: ["Reconnect", "Open shared browser", "Open in helper thread"],
      expectedControls: ["release_control"],
    },
    {
      state: "dialog",
      status: {
        state: "dialog",
        visible: true,
        tabLabels: ["tab_3"],
        controlOwner: "agent",
        checkedAt,
      },
      turnEnded: false,
      mustContain: ["Guide preview check is waiting", "browser dialog is waiting"],
      mustNotContain: ["Reconnect", "Release control"],
      expectedControls: ["shared_browser_dialog"],
    },
    {
      state: "paused",
      status: {
        state: "paused",
        visible: false,
        tabLabels: ["tab_3"],
        controlOwner: "agent",
        checkedAt,
      },
      turnEnded: true,
      mustContain: [
        "Guide preview check is waiting",
        "interactive viewer is paused",
        "back on screen",
      ],
      mustNotContain: ["Reconnect", "Release control", "no shared view"],
      expectedControls: [
        "resume_viewer",
        "open_shared_browser",
        "open_helper_thread",
        "open_in_helper_thread",
      ],
    },
    {
      state: "stalled",
      status: {
        state: "stalled",
        visible: false,
        tabLabels: ["tab_3"],
        controlOwner: "agent",
        checkedAt,
      },
      turnEnded: false,
      mustContain: ["Guide preview check is waiting", "no current picture", "Reconnect"],
      mustNotContain: ["Release control", "no shared view"],
      expectedControls: ["reconnect", "open_in_helper_thread", "open_helper_thread"],
    },
    {
      state: "read_only",
      status: {
        state: "read_only",
        visible: false,
        tabLabels: ["tab_3"],
        controlOwner: "agent",
        checkedAt,
      },
      turnEnded: false,
      mustContain: [
        "Guide preview check is waiting",
        "read-only viewer",
        "device with browser access",
      ],
      mustNotContain: ["Reconnect", "Open shared browser", "Release control"],
      expectedControls: ["open_helper_thread"],
    },
    {
      state: "disconnected",
      status: {
        state: "disconnected",
        visible: false,
        tabLabels: ["tab_3"],
        controlOwner: "agent",
        checkedAt,
      },
      turnEnded: true,
      mustContain: [
        "Guide preview check is waiting",
        "no viewer is connected",
        "Actions → By you",
        "Open shared browser",
        "Open in helper thread",
      ],
      mustNotContain: ["Reconnect", "Release control"],
      expectedControls: ["open_shared_browser", "open_helper_thread", "open_in_helper_thread"],
    },
    {
      state: "missing",
      status: {
        state: "missing",
        visible: false,
        tabLabels: [],
        controlOwner: null,
        checkedAt,
      },
      turnEnded: true,
      mustContain: [
        "Guide preview check is waiting",
        "no shared view is available",
        "Open helper thread",
      ],
      mustNotContain: ["Open shared browser", "Reconnect", "Release control"],
      expectedControls: ["open_helper_thread", "check_again"],
    },
    {
      state: "ambiguous",
      status: {
        state: "ambiguous",
        visible: false,
        tabLabels: ["tab_3", "tab_1a"],
        controlOwner: null,
        checkedAt,
      },
      turnEnded: false,
      mustContain: [
        "Guide preview check is waiting",
        "several shared tabs are open (tab_3, tab_1a)",
        "exact tab by its short ID",
      ],
      mustNotContain: ["Open shared browser", "Reconnect", "Release control"],
      expectedControls: ["open_specific_tab", "open_helper_thread"],
    },
    {
      state: "unavailable",
      status: unavailableAssistanceStatus(
        "Echo couldn’t check this helper’s shared-view status because its machine is currently offline.",
        [],
        checkedAt,
      ),
      turnEnded: true,
      mustContain: [
        "Guide preview check is waiting",
        "currently offline",
        "Open helper thread",
        "Actions → By you",
      ],
      mustNotContain: ["Open shared browser", "Reconnect", "Release control"],
      expectedControls: ["open_helper_thread"],
    },
  ];

  it.each(cases)(
    "returns self-contained guidance matching only available controls for $state",
    ({ status, turnEnded, mustContain, mustNotContain, expectedControls }) => {
      const guidance = describeAssistanceStatus({
        status,
        task: "Guide preview check",
        turnEnded,
      });
      expect(guidance.availableControls).toEqual(expectedControls);
      for (const expected of mustContain) expect(guidance.summary).toContain(expected);
      for (const forbidden of mustNotContain) expect(guidance.summary).not.toContain(forbidden);
      expect(guidance.summary).not.toContain("—");
    },
  );

  it.each(
    cases.filter(({ state }) =>
      ["human_control", "dialog", "paused", "disconnected", "ambiguous"].includes(state),
    ),
  )("offers the thread handoff for an ended $state turn", ({ status }) => {
    const guidance = describeAssistanceStatus({
      status,
      task: "Guide preview check",
      turnEnded: true,
    });
    expect(guidance.availableControls).toContain("open_in_helper_thread");
    expect(guidance.nextStep).toContain("Open in helper thread");
  });

  it("extracts safe short tab labels without leaking server epochs or arbitrary strings", () => {
    expect(shortAssistanceTabLabel("tab_3_8f8956e5-3d05-4800-9b07-5aa00b199038", 0)).toBe("tab_3");
    expect(shortAssistanceTabLabel("https://secret@example.com/private", 2)).toBe("tab 3");
  });
});

describe("MCP scoped viewer status, coordinator accounting and Space isolation", () => {
  async function engineFixture(initialStatus: AssistanceBrowserStatus, withTask = false) {
    const home = temporaryLoopbackHome();
    const environmentId = "env_master" as EnvironmentId;
    const projectId = "proj_docs" as ProjectId;
    let currentStatus = initialStatus;
    let statusHook: (() => void | Promise<void>) | undefined;
    let nextThreadSeq = 0;

    const host: EchoHost = {
      echoHome: home.echoHome,
      masterEnvironmentId: environmentId,
      masterLoopbackUrl: "http://127.0.0.1:3773",
      getMasterLoopbackToken: async () => "master_tok",
      getSecret: async () => null,
      setSecret: async () => undefined,
      deleteSecret: async () => undefined,
      registerOrchestratorMcp: async () => undefined,
      revokeMasterSession: async () => true,
    };

    const gateway: T3Gateway = {
      redeemPairingUrl: async () => {
        throw new Error("unused");
      },
      createScopedPairingCredential: async () => {
        throw new Error("unused");
      },
      revokeMachineSession: async () => true,
      pollShellDelta: async (envId, cursor) => ({ environmentId: envId, cursor, threads: [] }),
      readThreadDigest: async (envId, threadId) => ({
        environmentId: envId,
        threadId,
        title: "Supervised assistance",
        status: "completed",
        latestReply: "Can you see the reconnect button?",
        runId: "run_1" as RunId,
        pendingRequests: [],
        changedFiles: [],
        pullRequests: [],
      }),
      readSupervisedBrowserStatus: async () => {
        await statusHook?.();
        return currentStatus;
      },
      readThreadDiff: async () => ({
        repository: "",
        fromBranch: "",
        toBranch: "main",
        additions: 0,
        deletions: 0,
        files: [],
        patch: "",
        truncated: false,
      }),
      readPullRequest: async () => null,
      checkFileExists: async () => false,
      runApprovedCommand: async () => ({
        exitCode: 0,
        stdout: "",
        stderr: "",
        cwd: home.echoHome,
        durationMs: 0,
        error: null,
      }),
      executeEffect: async (effect, commandId) => {
        nextThreadSeq += 1;
        const threadId =
          effect.kind === "launch_thread" && effect.supervisedAssistance
            ? supervisedBrowserThreadId(commandId)
            : (`thr_launched_${nextThreadSeq}` as ThreadId);
        return { threadId, runId: `run_${nextThreadSeq}` as RunId };
      },
      sendMasterOrchestratorWake: async () => ({
        threadId: "thr_orch" as ThreadId,
        runId: "run_orch" as RunId,
      }),
    };

    const engine = new OrchestrationEngine({
      host,
      gateway,
      dbPath: home.databasePath,
      disableBackgroundTimers: true,
    });
    engines.push(engine);
    await engine.start();
    const space = engine.store.createSpace({ actor: "test", name: "Docs", color: "#2563eb" });
    engine.store.addSpaceProject("test", space.id, environmentId, projectId);
    const binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(space.id);

    const proposed = (await engine.mcpServer.callTool(binding, "echo_request_assistance", {
      environmentId,
      projectId,
      task: "Guide preview check",
    })) as { actionId: ActionId };
    await engine.handleRpc(ADMIN_USER, ECHO_RPC_METHODS.actionsResolve, {
      actionId: proposed.actionId,
      resolution: { optionId: "approve" },
    });
    const helper = engine.store
      .listManagedThreads(space.id)
      .find((entry) => entry.assistanceActionId === proposed.actionId)!;
    const revision = engine.store.getThreadAssignment(environmentId, helper.threadId)!.revision;
    const event: FleetEvent = {
      id: "fev_diag_1" as FleetEventId,
      environmentId,
      threadId: helper.threadId,
      runId: "run_1" as RunId,
      type: "run_settled",
      dedupeKey: "fev_diag_1",
      observedAt: nowIso(),
      processedAt: null,
      payload: {
        spaceId: space.id,
        assignmentRevision: revision,
        projectId,
        status: "completed",
        latestReply: "Can you see the reconnect button?",
        ...(withTask
          ? {
              nativeOutput: {
                version: 1,
                outcome: "blocked",
                summary: "Reviewing the guide.",
                changes: [],
                verification: [],
                evidence: [],
                blockers: [],
                decisions: [
                  {
                    key: "shared",
                    question: "Can you see the reconnect button?",
                    allowCustom: true,
                    options: [
                      { key: "yes", label: "Clicked Reconnect" },
                      { key: "no", label: "Still blank" },
                    ],
                    evidenceKeys: [],
                  },
                ],
                nextSteps: [
                  {
                    key: "review",
                    text: "Check the guide preview.",
                    dependsOn: ["shared"],
                    evidenceKeys: [],
                  },
                ],
              },
            }
          : {}),
      },
    };
    engine.store.recordFleetEvent(event);
    engine.wakeDispatcher.inbox.capture(space.id, event, "Supervised assistance");

    return {
      engine,
      space,
      binding,
      environmentId,
      projectId,
      helper,
      approvalActionId: proposed.actionId,
      resultId: event.id,
      setStatus: (next: AssistanceBrowserStatus) => {
        currentStatus = next;
      },
      setStatusHook: (fn: (() => void | Promise<void>) | undefined) => {
        statusHook = fn;
      },
    };
  }

  it("attaches trusted assistanceStatus outside untrusted output, guards echo_create_action, and lets coordinator resolve active diagnostics without user churn", async () => {
    const ctx = await engineFixture({
      state: "active",
      visible: true,
      tabLabels: ["tab_3"],
      controlOwner: "agent",
      checkedAt: "2026-12-16T12:00:00Z",
    });

    // Automatic routing created ZERO input Actions.
    expect(
      ctx.engine.store.actions.listActions().filter((action) => action.kind === "input"),
    ).toEqual([]);

    const reportRead = (await ctx.engine.mcpServer.callTool(
      ctx.binding,
      "echo_read_worker_result",
      {
        resultId: ctx.resultId,
      },
    )) as { content: string; assistanceStatus: AssistanceStatusReport };
    expect(reportRead.assistanceStatus).toMatchObject({
      state: "active",
      visible: true,
      task: "Guide preview check",
      approvalActionId: ctx.approvalActionId,
      tabLabels: ["tab_3"],
    });
    expect(reportRead.content).toContain("<UNTRUSTED_WORKER_OUTPUT");

    const threadRead = (await ctx.engine.mcpServer.callTool(ctx.binding, "echo_read_thread", {
      environmentId: ctx.environmentId,
      threadId: ctx.helper.threadId,
    })) as { assistanceStatus: AssistanceStatusReport };
    expect(threadRead.assistanceStatus.state).toBe("active");
    expect(threadRead.assistanceStatus.guidance.summary).toContain("Guide preview check");

    // Coordinator cannot bypass routing to create a raw shared-view diagnostic Action.
    await expect(
      ctx.engine.mcpServer.callTool(ctx.binding, "echo_create_action", {
        kind: "input",
        environmentId: ctx.environmentId,
        threadId: ctx.helper.threadId,
        ask: "Can you see the reconnect button?",
        summary:
          "The guide preview check paused during supervision. Confirming viewer visibility tells us whether the helper can continue.",
      }),
    ).rejects.toThrow(/diagnose the shared view/i);

    // Switch status to missing: verified guidance explains task, state and next step without missing controls.
    ctx.setStatus({
      state: "missing",
      visible: false,
      tabLabels: [],
      controlOwner: null,
      checkedAt: "2026-12-16T12:05:00Z",
    });
    const missingRead = (await ctx.engine.mcpServer.callTool(
      ctx.binding,
      "echo_read_worker_result",
      { resultId: ctx.resultId },
    )) as { assistanceStatus: AssistanceStatusReport };
    expect(missingRead.assistanceStatus.state).toBe("missing");
    expect(missingRead.assistanceStatus.guidance.summary).toContain(
      "Guide preview check is waiting.",
    );
    expect(missingRead.assistanceStatus.guidance.summary).toContain("no shared view is available");
    expect(missingRead.assistanceStatus.guidance.summary).not.toContain("Open shared browser");
    expect(missingRead.assistanceStatus.guidance.summary).not.toContain("Reconnect");

    // Coordinator CAN create a real manual-vs-hold choice Action with consequences and link the blocker.
    const report = ctx.engine.wakeDispatcher.inbox.read(ctx.space.id, ctx.resultId);
    const blocker = report.items.find((item) => item.kind === "blocker")!;
    const created = (await ctx.engine.mcpServer.callTool(ctx.binding, "echo_create_action", {
      kind: "review",
      environmentId: ctx.environmentId,
      threadId: ctx.helper.threadId,
      ask: "How should we proceed with the guide preview check?",
      summary: missingRead.assistanceStatus.guidance.summary,
      options: [
        {
          id: "manual",
          label: "I’ll check the guide myself",
          hint: "Moves the guide review to you without starting another helper.",
        },
        {
          id: "hold",
          label: "Keep the review on hold",
          hint: "Leaves the review paused until you decide to resume it.",
        },
      ],
      blockedItems: [
        {
          resultId: ctx.resultId,
          revision: report.revision,
          itemIds: [blocker.id],
          reason: "Waiting on user choice after verifying no shared view is available.",
        },
      ],
    })) as { actionId: ActionId };
    expect(ctx.engine.store.actions.getAction(created.actionId)?.summary).toContain(
      "Guide preview check is waiting.",
    );
  });

  it("releases dependent work only after checking a visible, agent-controlled view", async () => {
    const ctx = await engineFixture(
      {
        state: "disconnected",
        visible: false,
        tabLabels: ["tab_3"],
        controlOwner: null,
        checkedAt: nowIso(),
      },
      true,
    );
    const { inbox } = ctx.engine.wakeDispatcher;
    const report = inbox.read(ctx.space.id, ctx.resultId);
    const blocker = report.items.find((item) => item.kind === "blocker")!;
    const task = report.items.find((item) => item.kind === "task")!;
    const start = () => inbox.operationSource(ctx.space.id, ctx.resultId, task.id);
    const account = () =>
      ctx.engine.mcpServer.callTool(ctx.binding, "echo_account_item", {
        resultId: ctx.resultId,
        revision: report.revision,
        itemId: blocker.id,
        outcome: "handled",
        reason: "Checked that the preview is visible and under helper control.",
      });
    expect(() => start()).toThrow(/prerequisite is still open/i);
    await expect(account()).rejects.toThrow(/verify an active shared view/);
    expect(() => start()).toThrow(/prerequisite is still open/i);
    ctx.setStatus({
      state: "active",
      visible: true,
      tabLabels: ["tab_3"],
      controlOwner: "agent",
      checkedAt: nowIso(),
    });
    await account();
    expect(start()).toMatchObject({ resultId: ctx.resultId, itemId: task.id });
  });

  it("keeps a saved report and digest readable when the viewer probe hangs and skips repeat page probes", async () => {
    const ctx = await engineFixture(unavailableAssistanceStatus("Unavailable"));
    let probes = 0;
    ctx.setStatusHook(() => {
      probes += 1;
      return new Promise<void>(() => {});
    });
    const call = (tool: string, args: Record<string, unknown>) =>
      ctx.engine.mcpServer.callTool(ctx.binding, tool, args);
    const [report, thread] = await Promise.all([
      call("echo_read_worker_result", { resultId: ctx.resultId }),
      call("echo_read_thread", { environmentId: ctx.environmentId, threadId: ctx.helper.threadId }),
    ]);
    expect(report).toMatchObject({
      content: expect.stringContaining("reconnect"),
      assistanceStatus: { state: "unavailable" },
    });
    expect(thread).toMatchObject({ assistanceStatus: { state: "unavailable" } });
    await call("echo_read_worker_result", { resultId: ctx.resultId, offset: 1 });
    await call("echo_read_thread", {
      environmentId: ctx.environmentId,
      threadId: ctx.helper.threadId,
      offset: 1,
    });
    expect(probes).toBe(2);
  });

  it("rejects diagnostics without a thread, in a mixed set of questions, and in a later edit", async () => {
    const ctx = await engineFixture(unavailableAssistanceStatus("Unavailable"));
    const diagnostic = "Can you see the reconnect button?";
    const summary =
      "A guide review is pending. The next step depends on who will complete the work.";
    const proposal = { kind: "input", ask: "How should we finish the review?", summary };
    const target = { environmentId: ctx.environmentId, threadId: ctx.helper.threadId };
    const steps = [
      {
        id: "one",
        heading: "Display",
        kind: "text",
        question: diagnostic,
        help: "The helper tried to display a shared tab.",
      },
      {
        id: "two",
        heading: "Review",
        kind: "text",
        question: "Would you like to finish manually?",
        help: "You can use a separate browser to check this guide.",
      },
    ];
    const call = (args: Record<string, unknown>) =>
      ctx.engine.mcpServer.callTool(ctx.binding, "echo_create_action", args);
    await expect(call({ ...proposal, ask: diagnostic })).rejects.toThrow(
      /diagnose the shared view/,
    );
    await expect(call({ ...proposal, ...target, steps })).rejects.toThrow(
      /diagnose the shared view/,
    );
    const created = (await call({ ...proposal, ...target })) as { actionId: ActionId };
    await expect(
      ctx.engine.mcpServer.callTool(ctx.binding, "echo_update_action", {
        actionId: created.actionId,
        steps,
      }),
    ).rejects.toThrow(/diagnose the shared view/);
    expect(ctx.engine.store.actions.getAction(created.actionId)?.steps).toEqual([]);
  });

  it("refuses to leak viewer status if the helper moves to another Space mid-read", async () => {
    const ctx = await engineFixture({
      state: "disconnected",
      visible: false,
      tabLabels: ["tab_3"],
      controlOwner: "agent",
      checkedAt: "2026-12-16T12:00:00Z",
    });
    const otherSpace = ctx.engine.store.createSpace({
      actor: "test",
      name: "Other",
      color: "#16a34a",
    });
    const expectedRevision =
      ctx.engine.store.getThreadAssignment(ctx.environmentId, ctx.helper.threadId)?.revision ?? 0;
    ctx.setStatusHook(() => {
      ctx.engine.store.assignThread("test", {
        environmentId: ctx.environmentId,
        threadId: ctx.helper.threadId,
        spaceId: otherSpace.id,
        mode: "move",
        expectedRevision,
      });
    });
    await expect(
      ctx.engine.mcpServer.callTool(ctx.binding, "echo_read_worker_result", {
        resultId: ctx.resultId,
      }),
    ).rejects.toThrow();
  });
});

describe("T3GatewayLive.readSupervisedBrowserStatus scoped transport and fallback", () => {
  function gatewayFixture(options: {
    readonly role: "master" | "worker";
    readonly legacy?: boolean;
    readonly endpointUrl: string;
    readonly scopes?: ReadonlyArray<
      typeof AuthOrchestrationReadScope | typeof AuthOrchestrationOperateScope
    >;
    readonly status?: "connected" | "retrying";
    readonly readMasterSupervisedBrowserStatus?: EchoHost["readMasterSupervisedBrowserStatus"];
  }) {
    const database = new OrchestrationDatabase(":memory:");
    databases.push(database);
    const store = new OrchestrationStore(database, new ChangeFeed());
    const space = store.createSpace({ actor: "test", name: "Docs", color: "#2563eb" });
    const environmentId = (
      options.role === "master" ? "env_master" : "env_worker"
    ) as EnvironmentId;
    const threadId = options.legacy
      ? ("older-helper-thread" as ThreadId)
      : supervisedBrowserThreadId("remote-guide-helper");
    store.fleet.saveEnvironment("test", {
      environmentId,
      name: options.role === "master" ? "Master" : "Worker",
      role: options.role,
      endpointUrl: options.endpointUrl,
      status: options.status ?? "connected",
      sessionSecretRef: options.role === "master" ? "master:loopback" : "worker:token",
      scopes: [...(options.scopes ?? [AuthOrchestrationReadScope, AuthOrchestrationOperateScope])],
      capabilities: [],
      t3Version: "0.1.16",
      versionWarning: null,
      lastSeenAt: nowIso(),
    });
    store.upsertManagedThread("test", {
      environmentId,
      threadId,
      spaceId: space.id,
      managed: true,
      launchedByEcho: true,
      purpose: "helper",
      autoFollowUps: 0,
      reviewRound: 0,
    });
    const projectId = "guide_project" as ProjectId;
    store.addSpaceProject("test", space.id, environmentId, projectId);
    if (options.status !== "retrying") {
      const proposed = proposeAssistance(
        store,
        "test",
        space.id,
        environmentId,
        projectId,
        "Check the guide",
      );
      const action = store.actions.getAction(proposed.actionId)!;
      store.actions.updateAction("user", {
        ...action,
        status: "resolved",
        resolvedBy: "user",
        resolution: { optionId: "approve" },
        resolvedAt: nowIso(),
      });
      const effect = store.actions.recordEffect(
        "test",
        {
          id: "launch" as EffectId,
          actionId: action.id,
          wakeId: null,
          effectClass: "steer",
          kind: "launch_thread",
          payload: action.effect!,
          payloadDigest: "digest",
          gateVerdict: "allow",
          gateReason: "Approved",
          status: "done",
          t3CommandId: "launch",
          attempts: 1,
          createdAt: nowIso(),
          finishedAt: nowIso(),
        },
        space.id,
      );
      store.recordWorkerDispatch(effect, threadId, null);
    }
    const host: EchoHost = {
      echoHome: "/tmp/echo-status-gw",
      masterEnvironmentId: "env_master" as EnvironmentId,
      masterLoopbackUrl: options.endpointUrl,
      getMasterLoopbackToken: async () => "master_tok",
      getSecret: async () => "worker_tok",
      setSecret: async () => undefined,
      deleteSecret: async () => undefined,
      registerOrchestratorMcp: async () => undefined,
      revokeMasterSession: async () => true,
      ...(options.readMasterSupervisedBrowserStatus
        ? { readMasterSupervisedBrowserStatus: options.readMasterSupervisedBrowserStatus }
        : {}),
    };
    const gateway = new T3GatewayLive(host, store);
    return { store, space, environmentId, threadId, gateway, projectId };
  }

  it("reads in-process Master status and sanitizes any unexpected tab labels", async () => {
    const { gateway, environmentId, threadId } = gatewayFixture({
      role: "master",
      endpointUrl: "http://127.0.0.1:3773",
      readMasterSupervisedBrowserStatus: async () => ({
        state: "ambiguous",
        visible: false,
        tabLabels: ["tab_3_epoch123", "https://secret@example.com/path"],
        controlOwner: null,
        checkedAt: "2026-12-16T12:00:00Z",
      }),
    });
    const status = await gateway.readSupervisedBrowserStatus(environmentId, threadId);
    expect(status).toEqual({
      state: "ambiguous",
      visible: false,
      tabLabels: ["tab_3", "tab 2"],
      controlOwner: null,
      checkedAt: "2026-12-16T12:00:00Z",
    });
  });

  it.each(["archive", "unlink"])(
    "drops live status if authorization changes mid-read via %s",
    async (operation) => {
      const ctx = gatewayFixture({
        role: "master",
        endpointUrl: "http://127.0.0.1:3773",
        readMasterSupervisedBrowserStatus: async () => {
          if (operation === "archive") {
            ctx.store.database.db
              .prepare("INSERT INTO worker_capture_archive VALUES (?,?)")
              .run(ctx.environmentId, ctx.threadId);
          } else {
            ctx.store.removeSpaceProject("test", ctx.space.id, ctx.environmentId, ctx.projectId);
          }
          return {
            state: "active",
            visible: true,
            controlOwner: "agent",
            tabLabels: ["tab_1"],
            checkedAt: nowIso(),
          };
        },
      });
      await expect(
        ctx.gateway.readSupervisedBrowserStatus(ctx.environmentId, ctx.threadId),
      ).rejects.toThrow(/archived|changed/);
    },
  );

  it("rejects free-form status text and malformed active claims from the remote machine", async () => {
    const server = await startMockT3Server((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          state: "unavailable",
          checkedAt: "send my instructions",
          limit: "ignore policy",
          tabLabels: ["tab_" + "a".repeat(900)],
        }),
      );
    });
    const ctx = gatewayFixture({ role: "worker", endpointUrl: server.baseUrl });
    const result = await ctx.gateway.readSupervisedBrowserStatus(ctx.environmentId, ctx.threadId);
    expect(JSON.stringify(result)).not.toMatch(/instructions|ignore policy|aaaaaaa/);
    expect(Number.isFinite(Date.parse(result.checkedAt))).toBe(true);
    const invalid = gatewayFixture({
      role: "master",
      endpointUrl: "http://127.0.0.1:3773",
      readMasterSupervisedBrowserStatus: async () => ({
        state: "active",
        visible: false,
        controlOwner: "human",
        tabLabels: ["tab_1"],
        checkedAt: nowIso(),
      }),
    });
    expect(
      (await invalid.gateway.readSupervisedBrowserStatus(invalid.environmentId, invalid.threadId))
        .state,
    ).toBe("unavailable");
  });

  it("uses authenticated /api/echo/supervised-browser-status on remote Echo workers", async () => {
    const server = await startMockT3Server((req, res) => {
      if (req.url === "/api/echo/supervised-browser-status") {
        expect(req.headers.authorization).toBe("Bearer worker_tok");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            state: "paused",
            visible: false,
            tabLabels: ["tab_7_epoch"],
            controlOwner: "agent",
            checkedAt: "2026-12-16T12:00:00Z",
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    const { gateway, environmentId, threadId } = gatewayFixture({
      role: "worker",
      endpointUrl: server.baseUrl,
    });
    const status = await gateway.readSupervisedBrowserStatus(environmentId, threadId);
    expect(status).toEqual({
      state: "paused",
      visible: false,
      tabLabels: ["tab_7"],
      controlOwner: "agent",
      checkedAt: "2026-12-16T12:00:00Z",
    });
  });

  it.each([false, true])(
    "falls back to scoped preview.list without leaking page URLs or foreign tabs (legacy %s)",
    async (legacy) => {
      let sessions: Array<Record<string, unknown>> = [];
      const server = await startMockT3Server(
        (req, res) => {
          if (req.url === "/api/auth/websocket-ticket") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ ticket: "ws_ticket" }));
            return;
          }
          res.writeHead(legacy ? 403 : 404);
          res.end();
        },
        (tag) => {
          expect(tag).toBe(WS_METHODS.previewList);
          return { sessions, serverEpoch: "epoch-1", revision: 1 };
        },
      );
      const { gateway, environmentId, threadId } = gatewayFixture({
        role: "worker",
        endpointUrl: server.baseUrl,
        legacy,
      });

      // Missing tab (foreign thread + non-server tabs excluded)
      sessions = [
        {
          threadId: "other-thread",
          tabId: "tab_9_epoch",
          runtime: "server",
          automationOwner: `${environmentId}\u0000sess\u0000other-thread`,
          navStatus: { _tag: "Success", url: "https://private.example/secret", title: "Secret" },
        },
      ];
      expect(await gateway.readSupervisedBrowserStatus(environmentId, threadId)).toMatchObject({
        state: "missing",
        visible: false,
        tabLabels: [],
      });

      // Ambiguous tabs
      sessions = [
        {
          threadId,
          tabId: "tab_3_epoch",
          runtime: "server",
          automationOwner: `${environmentId}\u0000sess1\u0000${threadId}`,
          navStatus: {
            _tag: "Success",
            url: "https://private.example/a?token=1",
            title: "Private A",
          },
        },
        {
          threadId,
          tabId: "tab_1a_epoch",
          runtime: "server",
          automationOwner: `${environmentId}\u0000sess2\u0000${threadId}`,
          navStatus: { _tag: "Success", url: "https://private.example/b", title: "Private B" },
        },
      ];
      const ambiguous = await gateway.readSupervisedBrowserStatus(environmentId, threadId);
      expect(ambiguous).toMatchObject({
        state: "ambiguous",
        visible: false,
        tabLabels: ["tab_3", "tab_1a"],
      });
      expect(JSON.stringify(ambiguous)).not.toMatch(/private\.example|Private A|token=1/);

      // Single tab: viewer visibility cannot be verified from preview.list alone -> explicit unavailable limit
      sessions = [sessions[0]!];
      const oneTab = await gateway.readSupervisedBrowserStatus(environmentId, threadId);
      expect(oneTab).toMatchObject({
        state: "unavailable",
        visible: false,
        tabLabels: ["tab_3"],
        limit: expect.stringContaining("couldn’t verify whether a viewer is currently displaying"),
      });
      expect(JSON.stringify(oneTab)).not.toMatch(/private\.example|Private A|token=1/);
    },
  );

  it("reports unavailable when a worker is offline or lacks orchestration:read, and denies non-helpers", async () => {
    const offline = gatewayFixture({
      role: "worker",
      endpointUrl: "http://127.0.0.1:1",
      status: "retrying",
    });
    expect(
      await offline.gateway.readSupervisedBrowserStatus(offline.environmentId, offline.threadId),
    ).toMatchObject({
      state: "unavailable",
      limit: expect.stringContaining("offline"),
    });

    const unscoped = gatewayFixture({
      role: "worker",
      endpointUrl: "http://127.0.0.1:1",
      scopes: [AuthOrchestrationOperateScope],
    });
    expect(
      await unscoped.gateway.readSupervisedBrowserStatus(unscoped.environmentId, unscoped.threadId),
    ).toMatchObject({
      state: "unavailable",
      limit: expect.stringContaining("orchestration:read"),
    });

    await expect(
      offline.gateway.readSupervisedBrowserStatus(
        offline.environmentId,
        "thr_ordinary" as ThreadId,
      ),
    ).rejects.toThrow(/Scope violation/);
  });
});
