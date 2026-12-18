import type { EchoHost } from "@echo/server";
import { orchestratorUserPrompt } from "@echo/contracts";
import {
  MessageId,
  ProjectId,
  type EnvironmentId,
  type ModelSelection,
  type OrchestrationV2ServerCommand,
  type ProviderInstanceId,
  type ThreadId,
} from "@t3tools/contracts";
import {
  formatComposerContextReference,
  projectComposerContextForProvider,
  toComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";
import type { ProjectionStoreV2Shape } from "../orchestration-v2/ProjectionStore.ts";
import { clarificationProviderMessage } from "./clarification.ts";
import {
  ExecutionRoles,
  checkEchoCommand,
  claudeEchoOptions,
  prepareEchoSession,
  releaseEchoSession,
  restrictedBrief,
  restrictedCodexConfig,
} from "./executionRoles.ts";

function authorityFixture(clarificationContext?: (threadId: ThreadId) => string | null) {
  const thread = {
    projectId: "echo_internal_demo",
    id: "thr_echo_master" as ThreadId,
    modelSelection: { instanceId: "provider" as ProviderInstanceId, model: "selected" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    lineage: {},
  };
  const instance = thread.modelSelection.instanceId;
  let active = true;
  let owner = "session";
  let principal = "account";
  const messages: object[] = [];
  const store = {
    findThread: (id: ThreadId) =>
      Effect.succeed({
        ...thread,
        id,
        ...(id === "side" || id.startsWith("thr_clarification_")
          ? { lineage: { sideChat: true, parentThreadId: thread.id } }
          : {}),
      }),
    getThreadRecords: (appThreadId: ThreadId) =>
      Effect.succeed({
        thread: { ...thread, id: appThreadId },
        messages,
        providerThreads: [
          {
            id: "provider-thread",
            appThreadId,
            providerInstanceId: instance,
            providerSessionId: appThreadId === "side" ? "side-session" : owner,
          },
        ],
        runs: [
          {
            id: "run",
            status: active ? "running" : "completed",
            providerThreadId: "provider-thread",
            providerInstanceId: instance,
            modelSelection: { instanceId: instance, model: "selected" },
          },
        ],
      }),
  } as unknown as ProjectionStoreV2Shape;
  let projectRoot = "/private";
  const roles = new ExecutionRoles(
    store,
    "master" as EnvironmentId,
    Effect.runPromise,
    async (id, path) => id === thread.projectId && path === projectRoot,
    async (selection) => {
      if (selection.instanceId !== instance || selection.model !== "selected")
        throw new Error("Unapproved account or model.");
      return principal;
    },
    async () => {
      throw new Error("Helper changed.");
    },
  );
  const claims: Array<Parameters<Parameters<EchoHost["registerOrchestratorMcp"]>[0]["issue"]>[0]> =
    [];
  const revoked: string[] = [];
  roles.register(thread.projectId, {
    existingThreadId: thread.id,
    workspacePath: "/private",
    scope: "space",
    mcpUrl: "http://127.0.0.1/api/echo/mcp",
    brief: () => "Coordinate this Space.",
    ...(clarificationContext ? { clarificationContext } : {}),
    issue: (session) => {
      claims.push(session);
      return {
        token: `token-${claims.length}`,
        revoke: () => revoked.push(session.providerSessionId),
      };
    },
  });
  const open = (id: string, driver = "codex") =>
    Effect.runPromise(prepareEchoSession(store, thread.id, instance, id, driver));
  return {
    roles,
    store,
    thread,
    open,
    claims,
    messages,
    revoked,
    changeAccount: () => {
      principal = "other-account";
    },
    moveProject: () => {
      projectRoot = "/other";
    },
    switchProvider: () => {
      owner = "replacement";
    },
    finish: () => {
      active = false;
    },
  };
}

describe("Echo provider authority", () => {
  it("uses only the active user turn for issue review language", async () => {
    const { claims, messages, open, thread } = authorityFixture();
    await open("session");
    const session = claims[0]!;
    const runId = (await session.activeRun())!;
    const message = {
      threadId: thread.id,
      runId,
      role: "user",
      createdBy: "user",
      text: "Please review the project and prepare an issue for the team.",
    };
    messages.push(
      { ...message, runId: "older" },
      { ...message, threadId: "other" },
      { ...message, role: "assistant" },
      { ...message, createdBy: "agent" },
      { ...message, scheduledTaskId: "scheduled" },
      { ...message, notification: { summary: "Check the report" } },
      { ...message, text: "# Wake Update\n" + message.text },
    );
    expect(await session.readUserLocale!(runId)).toBeNull();
    messages.push({
      ...message,
      text: orchestratorUserPrompt(
        "Peux-tu vérifier les dernières versions du projet et préparer le signalement ?",
        message.text,
      ),
    });
    expect(await session.readUserLocale!(runId)).toBe("fr");
    messages.push(message);
    expect(await session.readUserLocale!(runId)).toBe("en");
    await open("replacement");
    expect(await session.readUserLocale!(runId)).toBeNull();
  });

  it.each(["web", "mobile"] as const)(
    "adds the linked Action to the first %s question only for its current parent",
    (creationSource) => {
      const id = "thr_clarification_thr_echo_master_action" as ThreadId;
      const { thread, roles, store } = authorityFixture((linked) =>
        linked === id ? "Approve deployment?\nWait · Keep staging active" : null,
      );
      const side = {
        id,
        projectId: ProjectId.make(thread.projectId),
        lineage: { parentThreadId: thread.id, sideChat: true },
      };
      const mention = {
        version: 1,
        contextId: toComposerContextId("report"),
        kind: "mention",
        path: "report.md",
        label: "Report",
      } as const;
      const message = {
        id: MessageId.make("native"),
        threadId: id,
        role: "user",
        createdBy: "user",
        creationSource,
        text: `Quelle option ? ${formatComposerContextReference(mention)}`,
        context: { version: 1, records: [mention] },
        attachments: [],
        nodeId: null,
        runId: null,
        streaming: false,
        createdAt: DateTime.makeUnsafe(0),
        updatedAt: DateTime.makeUnsafe(0),
      } as const;
      const request = clarificationProviderMessage(store, side, message);
      const prompt = projectComposerContextForProvider({
        text: request.text,
        records: request.context?.records ?? [],
      });
      expect(prompt).toContain("Quelle option ?");
      expect(prompt).toContain("Wait · Keep staging active");
      expect(prompt).toContain("path: report.md");
      expect(message.text).not.toContain("Approve deployment?");
      expect(message.context.records).toEqual([mention]);

      const command = { ...message, text: "/compact" };
      expect(clarificationProviderMessage(store, side, command)).toBe(command);
      const unlinked = { ...side, id: (id + "-other") as ThreadId };
      const other = { ...message, threadId: unlinked.id };
      expect(clarificationProviderMessage(store, unlinked, other)).toBe(other);
      roles.activate(thread.projectId, "rotated" as ThreadId);
      expect(clarificationProviderMessage(store, side, message)).toBe(message);
    },
  );

  it("permits one host-authorized switch on a side chat only while its parent is current", async () => {
    const { roles, store, thread } = authorityFixture();
    const change = {
      type: "provider.switch",
      commandId: "trusted",
      threadId: "side",
      modelSelection: thread.modelSelection,
    } as OrchestrationV2ServerCommand;
    const dispatch = () => Effect.runPromise(checkEchoCommand(store, change));
    await expect(dispatch()).rejects.toThrow();
    roles.modelChanges.add(change);
    await expect(dispatch()).resolves.toBeUndefined();
    await expect(dispatch()).rejects.toThrow();
    roles.modelChanges.add(change);
    roles.activate(thread.projectId, "rotated" as ThreadId);
    await expect(dispatch()).rejects.toThrow();
  });

  it("rechecks the Action link before native sends without restricting ordinary side chats", async () => {
    const id = "thr_clarification_thr_echo_master_action" as ThreadId;
    let available = true;
    const { roles, store, thread } = authorityFixture((linked) =>
      available && linked === id ? "Approve deployment?" : null,
    );
    const send = (threadId: ThreadId) =>
      Effect.runPromise(
        checkEchoCommand(store, {
          commandId: "native",
          type: "message.dispatch",
          threadId,
          modelSelection: thread.modelSelection,
        } as OrchestrationV2ServerCommand),
      );
    await expect(send(id)).resolves.toBeUndefined();
    available = false;
    await expect(send(id)).rejects.toThrow(/read-only/);
    await expect(send("side" as ThreadId)).resolves.toBeUndefined();
    available = true;
    roles.activate(thread.projectId, "rotated" as ThreadId);
    await expect(send(id)).rejects.toThrow(/read-only/);
  });

  it("checks raw native mutations and leaves ordinary workers with their own permissions", async () => {
    const { roles, store, thread } = authorityFixture();
    const dispatch = (part: object) =>
      Effect.runPromise(
        checkEchoCommand(store, {
          commandId: "raw",
          threadId: thread.id,
          ...part,
        } as OrchestrationV2ServerCommand),
      );
    const sendWith = (options: ModelSelection["options"]) =>
      dispatch({ type: "message.dispatch", modelSelection: { ...thread.modelSelection, options } });
    await expect(sendWith([{ id: "fastMode", value: false }])).resolves.toBeUndefined();
    await expect(sendWith([{ id: "fastMode", value: true }])).rejects.toThrow();
    await expect(
      sendWith([
        { id: "fastMode", value: false },
        { id: "fastMode", value: true },
      ]),
    ).rejects.toThrow();
    await expect(sendWith([{ id: "effort", value: "high" }])).rejects.toThrow();
    for (const change of [
      {
        type: "thread.model-selection.set",
        modelSelection: { instanceId: "other", model: "selected" },
      },
      { type: "thread.model-selection.set", modelSelection: thread.modelSelection },
      { type: "provider.switch", modelSelection: { instanceId: "provider", model: "wrong" } },
      { type: "thread.runtime-mode.set", runtimeMode: "full-access" },
      { type: "thread.interaction-mode.set", interactionMode: "plan" },
      { type: "thread.workspace.move", projectId: "outside" },
      { type: "thread.metadata.update", continuation: { messageId: "message", text: "send" } },
      { type: "thread.metadata.update", branch: "other" },
      { type: "thread.tool-overrides.set" },
      { type: "message.dispatch", modelSelection: { instanceId: "other", model: "selected" } },
      { type: "runtime-request.respond", decision: "accept" },
      { type: "runtime-request.respond", answers: { question: "yes" } },
      { type: "delegated_task.request", parentThreadId: thread.id },
      { type: "checkpoint.rollback" },
    ])
      await expect(dispatch(change)).rejects.toThrow();
    const approved: OrchestrationV2ServerCommand = {
      type: "thread.model-selection.set",
      commandId: "trusted",
      threadId: thread.id,
      modelSelection: thread.modelSelection,
    } as OrchestrationV2ServerCommand;
    roles.modelChanges.add(approved);
    await expect(dispatch(approved)).rejects.toThrow();
    await expect(Effect.runPromise(checkEchoCommand(store, approved))).resolves.toBeUndefined();
    await expect(Effect.runPromise(checkEchoCommand(store, approved))).rejects.toThrow();
    await expect(
      dispatch({ type: "runtime-request.respond", decision: "decline" }),
    ).resolves.toBeUndefined();
    await expect(
      dispatch({ type: "message.dispatch", modelSelection: thread.modelSelection }),
    ).resolves.toBeUndefined();
    thread.projectId = "normal_project";
    await expect(
      dispatch({ type: "thread.runtime-mode.set", runtimeMode: "full-access" }),
    ).resolves.toBeUndefined();
    await expect(
      dispatch({ type: "thread.project.adopt-folder", projectId: "echo_internal_demo" }),
    ).rejects.toThrow();
    thread.projectId = "echo_helper_space";
    await expect(dispatch({ type: "message.dispatch" })).rejects.toThrow(/Helper changed/);
  });

  it("does not renew the same native attachment after sign-in changes", async () => {
    const { open, changeAccount, revoked, claims } = authorityFixture();
    await open("session");
    changeAccount();
    await expect(open("session")).rejects.toThrow(/account changed/);
    expect(revoked).toEqual(["session"]);
    expect(claims).toHaveLength(1);
  });

  it("revokes credentials after account and model changes on either supported adapter", async () => {
    for (const driver of ["codex", "claudeAgent"]) {
      const { open, claims, thread, changeAccount, revoked } = authorityFixture();
      const first = (await open("session", driver))!;
      expect(await claims[0]!.activeRun()).toBe("run");
      changeAccount();
      expect(await claims[0]!.activeRun()).toBeNull();
      expect(revoked).toEqual(["session"]);
      expect(() => restrictedBrief(first.config)).toThrow(/expired/);
      await open("second", driver);
      thread.modelSelection.model = "changed";
      expect(await claims[1]!.activeRun()).toBeNull();
      await expect(open("third", driver)).rejects.toThrow(/Unapproved/);
    }
  });

  it("pins Claude to Echo tools and role instructions on both fresh and resumed sessions", async () => {
    const { open } = authorityFixture();
    const { config } = (await open("session", "claudeAgent"))!;
    for (const identity of [{ sessionId: "session" }, { resume: "session" }]) {
      const standard = {
        ...identity,
        model: "selected",
        tools: ["Bash"],
        allowedTools: ["Bash"],
        mcpServers: { other: { command: "untrusted" } },
        permissionMode: "default" as const,
        settings: {
          fastMode: false,
          alwaysThinkingEnabled: true,
          ultracode: false,
          hooks: {},
          env: { EXAMPLE: "ignored" },
        },
        systemPrompt: "Write code",
        settingSources: ["project" as const],
      };
      const options = claudeEchoOptions(standard, config);
      expect(options.settings).toEqual({
        fastMode: false,
        alwaysThinkingEnabled: true,
        ultracode: false,
      });
      expect(options).toMatchObject({
        ...identity,
        tools: [],
        allowedTools: ["mcp__echo__*"],
        settingSources: [],
        permissionMode: "dontAsk",
        strictMcpConfig: true,
        systemPrompt: "Coordinate this Space.",
      });
      expect(Object.keys(options.mcpServers ?? {})).toEqual(["echo"]);
      expect(claudeEchoOptions(standard, undefined)).toBe(standard);
    }
  });
  it("retires the native process attachment before restoring a previously archived scope", async () => {
    const { roles, thread, open, claims, revoked } = authorityFixture();
    const first = (await open("session"))!;
    const { registration } = roles.projects.get(thread.projectId)!;
    expect(roles.register(thread.projectId, registration)).toEqual([
      { threadId: thread.id, providerSessionId: "session" },
    ]);
    expect(revoked).toEqual(["session"]);
    expect(await claims[0]!.activeRun()).toBeNull();
    const restored = (await open("session"))!;
    expect(restored.issued).toBe(true);
    expect(restored.config.authorizationHeader).not.toBe(first.config.authorizationHeader);
    expect(await claims[1]!.activeRun()).toBe("run");
  });
  it("revokes existing turns and refuses new credentials when the Project moves", async () => {
    const { open, claims, revoked, moveProject } = authorityFixture();
    await open("session");
    expect(await claims[0]!.activeRun()).toBe("run");
    moveProject();
    expect(await claims[0]!.activeRun()).toBeNull();
    expect(revoked).toEqual(["session"]);
    await expect(open("replacement")).rejects.toThrow(/inactive/);
    expect(claims).toHaveLength(1);
  });
  it("only grants the current supervised thread a credential and revokes replacements", async () => {
    const { store, open, claims, revoked, thread, switchProvider, finish } = authorityFixture();
    await expect(open("bad", "other")).rejects.toThrow(/cannot isolate/);
    thread.runtimeMode = "full-access";
    await expect(open("bad")).rejects.toThrow(/supervised/);
    thread.runtimeMode = "approval-required";
    await expect(
      Effect.runPromise(
        prepareEchoSession(
          store,
          "other" as ThreadId,
          thread.modelSelection.instanceId,
          "bad",
          "claudeAgent",
        ),
      ),
    ).rejects.toThrow(/inactive/);
    expect(claims).toHaveLength(0);
    const first = (await open("session"))!;
    expect(first.issued).toBe(true);
    expect(restrictedBrief(first.config)).toBe("Coordinate this Space.");
    expect(await open("session")).toEqual({ config: first.config, issued: false });
    expect(await claims[0]!.activeRun()).toBe("run");
    const replacement = (await open("replacement"))!;
    expect(replacement.config.authorizationHeader).not.toBe(first.config.authorizationHeader);
    expect(await claims[0]!.activeRun()).toBeNull();
    expect(revoked).toEqual(["session"]);
    releaseEchoSession(store, thread.id, first.config.providerSessionId);
    expect(await claims[1]!.activeRun()).toBeNull();
    switchProvider();
    expect(await claims[1]!.activeRun()).toBe("run");
    finish();
    expect(await claims[1]!.activeRun()).toBeNull();
    releaseEchoSession(store, thread.id, replacement.config.providerSessionId);
    expect(revoked).toEqual(["session", "replacement"]);
  });

  it("provides an independent read-only brief to side chats, leaving workers unchanged", async () => {
    const { roles, store, open, claims, thread, revoked } = authorityFixture();
    const parent = (await open("parent"))!;
    thread.lineage = { sideChat: true, parentThreadId: thread.id };
    const child = (await Effect.runPromise(
      prepareEchoSession(
        store,
        "side" as ThreadId,
        thread.modelSelection.instanceId,
        "side-session",
        "claudeAgent",
      ),
    ))!;
    expect(claims[1]?.clarification).toBe(true);
    expect(restrictedBrief(child.config)).toMatch(/read-only/);
    expect(restrictedBrief(child.config)).not.toContain("Coordinate this Space");
    expect(child.config.authorizationHeader).not.toBe(parent.config.authorizationHeader);
    expect(child.config.browserToolsAvailable).toBe(false);
    expect(child.config.capabilities?.size).toBe(0);
    expect(await claims[1]!.activeRun()).toBe("run");
    expect(roles.activate(thread.projectId, "rotated" as ThreadId)).toEqual([
      { threadId: thread.id, providerSessionId: "parent" },
      { threadId: "side", providerSessionId: "side-session" },
    ]);
    expect(revoked).toEqual(["parent", "side-session"]);
    expect(await claims[1]!.activeRun()).toBeNull();
    await expect(
      Effect.runPromise(
        prepareEchoSession(
          store,
          "side" as ThreadId,
          thread.modelSelection.instanceId,
          "resumed",
          "claudeAgent",
        ),
      ),
    ).rejects.toThrow(/inactive/);
    thread.projectId = "normal_project";
    expect(await open("worker", "other")).toBeUndefined();
    expect(await claims[0]!.activeRun()).toBeNull();
  });

  it("fails closed when Codex tool discovery is incomplete and suppresses other MCP servers", () => {
    const session = {
      endpoint: "http://127.0.0.1/api/echo/mcp",
      authorizationHeader: "Bearer token",
    };
    expect(() => restrictedCodexConfig(session, "brief", undefined)).toThrow(/isolation/);
    expect(() => restrictedCodexConfig(session, "brief", { all: ["bad.key"] })).toThrow(
      /isolation/,
    );
    expect(restrictedCodexConfig(session, "brief", { all: ["local", "t3"] })).toMatchObject({
      "mcp_servers.t3.enabled": false,
      "mcp_servers.local.enabled": false,
      "mcp_servers.echo": {
        url: session.endpoint,
        http_headers: { Authorization: session.authorizationHeader },
      },
      "features.shell_tool": false,
      "features.multi_agent": false,
      "features.apps": false,
      sandbox_mode: "read-only",
      developer_instructions: "brief",
    });
  });
});
