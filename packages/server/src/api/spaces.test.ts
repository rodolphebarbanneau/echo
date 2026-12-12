// oxlint-disable effecttsgo/node-builtin-import -- The integration fixture creates and removes isolated, on-disk state synchronously.
import { nowIso } from "../time.ts";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { crc32, deflateSync } from "node:zlib";
import {
  ECHO_RPC_METHODS as rpc,
  type Board,
  type EffectPayload,
  type EnvironmentId,
  type ProjectId,
  type RunId,
  type Space,
  type ThreadId,
} from "@echo/contracts";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  type ModelSelection,
} from "@t3tools/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";
import type { GatewayThreadShell } from "../fleet/T3Gateway.ts";
import { WorkerModelConfigurationError } from "../fleet/workerModel.ts";
import type { EchoAuthenticatedUser, EchoHost } from "../host/EchoHost.ts";
import { OrchestrationEngine } from "./OrchestrationEngine.ts";
import { normalizeSpaceImage } from "./spaceImage.ts";

const user: EchoAuthenticatedUser = {
  sessionId: "test",
  subject: "user",
  scopes: [AuthOrchestrationOperateScope, AuthOrchestrationReadScope],
};
const environmentId = "master" as EnvironmentId;
const projectId = "native" as ProjectId;
const threadId = "worker" as ThreadId;
const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

async function fixture(options: { readonly requireWorkerModel?: boolean } = {}) {
  const echoHome = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-spaces-"));
  cleanups.push(() => Fs.rmSync(echoHome, { recursive: true, force: true }));
  const launches: EffectPayload[] = [];
  const launchModels: Array<ModelSelection | null | undefined> = [];
  const shells: GatewayThreadShell[] = [];
  const created: ThreadId[] = [];
  const host: EchoHost = {
    echoHome,
    masterEnvironmentId: environmentId,
    masterLoopbackUrl: "http://127.0.0.1:3773",
    getMasterLoopbackToken: async () => "test",
    getSecret: async () => null,
    setSecret: async () => undefined,
    deleteSecret: async () => undefined,
    registerOrchestratorMcp: async () => undefined,
    isInternalProject: async (id) => id === "old-internal",
    revokeMasterSession: async () => true,
    pollMasterShellDelta: async () => ({ environmentId, cursor: 1, threads: shells }),
    ensureMasterOrchestratorThread: async ({ existingThreadId }) => {
      const id = existingThreadId ?? (`orch_${created.length}` as ThreadId);
      if (!existingThreadId) created.push(id);
      return { threadId: id, projectId: "old-internal" as ProjectId };
    },
    sendMasterOrchestratorMessage: async (input) => {
      if (!input.threadId) throw new Error("Initial conversation was not allocated.");
      return { threadId: input.threadId, runId: null };
    },
    executeMasterEffect: async (effect, _commandId, workerModel) => {
      if (options.requireWorkerModel && !workerModel) {
        throw new WorkerModelConfigurationError({ message: "Choose an available model." });
      }
      launches.push(effect);
      launchModels.push(workerModel);
      return { threadId: `launched_${launches.length}` as ThreadId };
    },
  };
  const engine = new OrchestrationEngine({ host, disableBackgroundTimers: true });
  cleanups.push(() => engine.stop());
  await engine.start();
  const create = (name: string) =>
    engine.handleRpc(user, rpc.spacesCreate, {
      name,
      color: "#123456",
      description: "Corporate",
    }) as Promise<Space>;
  return { engine, create, host, launches, launchModels, shells, created };
}

function pngBase64(width = 1, pixelCount = 1) {
  const chunk = (type: string, data: Buffer) => {
    const bytes = Buffer.alloc(data.length + 12);
    bytes.writeUInt32BE(data.length);
    bytes.write(type, 4, "ascii");
    data.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("tEXt", Buffer.from("metadata")),
    chunk("IDAT", deflateSync(Buffer.alloc(1 + pixelCount * 4))),
    chunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}

describe("Spaces", () => {
  it("opens one configuration Action per Project and clears it when a worker launches", async () => {
    const { engine, create } = await fixture({ requireWorkerModel: true });
    const { id: spaceId } = await create("Unconfigured models");
    await engine.handleRpc(user, rpc.spacesAddMember, { spaceId, environmentId, projectId });
    const token = await engine.orchestratorThreads.ensureOrchestratorWorkspace(spaceId);
    const launch = () =>
      engine.mcpServer.callTool(token, "echo_launch_thread", {
        environmentId,
        projectId,
        prompt: "Check tests",
        purpose: "review",
      });
    await expect(launch()).resolves.toMatchObject({
      outcome: "refused",
      actionId: expect.any(String),
    });
    await launch();
    const blockers = engine.store
      .getSnapshot()
      .actions.filter((action) => action.sourceRef === "worker-model");
    expect(blockers).toMatchObject([
      {
        status: "open",
        spaceId,
        effect: null,
        summary: expect.stringContaining("Choose an available model."),
      },
    ]);
    await engine.handleRpc(
      { ...user, scopes: [...user.scopes, AuthSettingsWriteScope] },
      rpc.policyUpdate,
      {
        spaceId,
        patch: { workerModelSelection: { instanceId: "codex", model: "configured" } },
      },
    );
    await expect(launch()).resolves.toMatchObject({ outcome: "executed" });
    expect(engine.store.getAction(blockers[0]!.id)?.status).toBe("resolved");
  });

  it("applies the saved worker choice and gates a one-off model change", async () => {
    const { engine, create, launchModels, launches } = await fixture();
    const admin = { ...user, scopes: [...user.scopes, AuthSettingsWriteScope] };
    const { id: spaceId } = await create("Worker models");
    await engine.handleRpc(user, rpc.spacesAddMember, { spaceId, environmentId, projectId });
    const token = await engine.orchestratorThreads.ensureOrchestratorWorkspace(spaceId);
    const choice = {
      instanceId: "codex",
      model: "cheap",
      options: [{ id: "effort", value: "low" }],
    };
    await engine.handleRpc(admin, rpc.policyUpdate, {
      spaceId,
      patch: { workerModelSelection: choice },
    });
    expect(engine.store.getPolicy(spaceId)?.workerModelSelection).toEqual(choice);
    const args = { environmentId, projectId, prompt: "Check tests", purpose: "review" };
    await engine.mcpServer.callTool(token, "echo_launch_thread", args);
    expect(launchModels).toEqual([choice]);
    await expect(
      engine.mcpServer.callTool(token, "echo_launch_thread", { ...args, model: "other" }),
    ).rejects.toThrow(/both/);
    await expect(
      engine.mcpServer.callTool(token, "echo_launch_thread", {
        ...args,
        provider: "codex",
        model: "other",
      }),
    ).resolves.toMatchObject({ outcome: "needs_approval" });
    expect(engine.store.getSnapshot().actions).toContainEqual(
      expect.objectContaining({
        summary: expect.stringContaining("codex / other"),
      }),
    );
    expect(launchModels).toEqual([choice]);
    const requested = engine.store
      .getSnapshot()
      .actions.find((action) => action.effect?.kind === "launch_thread")!;
    await engine.handleRpc(user, rpc.actionsResolve, {
      actionId: requested.id,
      resolution: { optionId: "approve" },
    });
    expect(launches.at(-1)).toMatchObject({ provider: "codex", model: "other" });
    expect(engine.store.getPolicy(spaceId)?.workerModelSelection).toEqual(choice);
    await engine.mcpServer.callTool(token, "echo_launch_thread", {
      ...args,
      provider: "codex",
      model: "third",
    });
    const stale = engine.store
      .getSnapshot()
      .actions.find(
        (action) => action.effect?.kind === "launch_thread" && action.effect.model === "third",
      )!;
    await engine.handleRpc(user, rpc.spacesRemoveMember, { spaceId, environmentId, projectId });
    await expect(
      engine.handleRpc(user, rpc.actionsResolve, {
        actionId: stale.id,
        resolution: { optionId: "approve" },
      }),
    ).rejects.toThrow(/no longer linked/);
    expect(launches).toHaveLength(2);
    await engine.handleRpc(admin, rpc.policyUpdate, {
      spaceId,
      patch: { workerModelSelection: null },
    });
    expect(engine.store.getPolicy(spaceId)?.workerModelSelection).toBeNull();
  });
  it("checks the live run before archiving and revokes launch authority on reassignment", async () => {
    const { engine, create, shells, launches } = await fixture();
    const { id: spaceId } = await create("Launch owner");
    const { id: otherSpace } = await create("New owner");
    const expectedLatestRunId = "completed-run" as RunId;
    const completed: GatewayThreadShell = {
      environmentId,
      threadId,
      projectId,
      title: "Complete",
      status: "completed",
      latestRunId: expectedLatestRunId,
      pendingRequests: [],
      branch: null,
      updatedAt: nowIso(),
    };
    engine.store.upsertManagedThread("test", {
      environmentId,
      threadId,
      spaceId,
      launchedByEcho: true,
      managed: true,
      purpose: "work",
      autoFollowUps: 0,
      reviewRound: 0,
    });
    const payload = {
      kind: "settle_thread",
      environmentId,
      threadId,
      expectedLatestRunId,
    } as const;
    const propose = () =>
      engine.executor.proposeAutomatedEffect({
        actor: "test",
        spaceId,
        wakeId: null,
        payload,
        askTitle: "Archive worker?",
        summary: "Review complete.",
      });
    const invalid: GatewayThreadShell[] = [
      { ...completed, latestRunId: "newer" as RunId },
      { ...completed, status: "working" },
      { ...completed, settled: true },
      { ...completed, hasPendingWork: true },
      {
        ...completed,
        pendingRequests: [
          {
            requestId: "input",
            source: "t3_request",
            kind: "input",
            title: "Wait",
            detail: "Details",
          },
        ],
      },
    ];
    for (const shell of invalid) {
      shells[0] = shell;
      await expect(propose()).resolves.toMatchObject({ outcome: "refused" });
    }
    expect(launches).toEqual([]);
    shells[0] = completed;
    await expect(propose()).resolves.toMatchObject({ outcome: "executed" });
    expect(launches).toEqual([payload]);
    await engine.handleRpc(
      { ...user, scopes: [...user.scopes, AuthSettingsWriteScope] },
      rpc.policyUpdate,
      {
        spaceId,
        patch: { handleSmallThings: false },
      },
    );
    const pending = await propose();
    expect(pending.outcome).toBe("needs_approval");
    for (const nextSpaceId of [otherSpace, spaceId]) {
      engine.store.addSpaceProject("test", nextSpaceId, environmentId, projectId);
      await engine.handleRpc(user, rpc.spacesAssignThread, {
        spaceId: nextSpaceId,
        environmentId,
        threadId,
        projectId,
        mode: "move",
        expectedRevision: engine.store.getThreadAssignment(environmentId, threadId)!.revision,
      });
      expect(engine.store.getManagedThread(environmentId, threadId)).toBeNull();
      await engine.handleRpc(user, rpc.spacesSetThreadManaged, {
        spaceId: nextSpaceId,
        environmentId,
        threadId,
        managed: true,
      });
      expect(engine.store.getManagedThread(environmentId, threadId)?.launchedByEcho).toBe(false);
    }
    await expect(
      engine.executor.executeUserApprovedEffect({
        actor: "test",
        action: pending.action!,
        payload,
      }),
    ).resolves.toMatchObject({ effect: { status: "failed" } });
    expect(launches).toEqual([payload]);
  });

  it("swaps two visible Spaces without shifting hidden siblings or crossing pin groups", async () => {
    const { engine, create } = await fixture();
    const first = await create("First");
    const hidden = await create("Hidden");
    const last = await create("Last");
    const change = { spaceId: first.id, swapWith: last.id };
    const request = { ...change, mutationId: "sidebar-swap" };
    await engine.handleRpc(user, rpc.spacesUpdate, request);
    await engine.handleRpc(user, rpc.spacesUpdate, request);
    expect(engine.store.listSpaces().map((s) => s.id)).toEqual([last.id, hidden.id, first.id]);
    await expect(
      engine.handleRpc(user, rpc.spacesUpdate, { ...change, name: "Renamed" }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await engine.handleRpc(user, rpc.spacesUpdate, { spaceId: first.id, pinned: true });
    await expect(engine.handleRpc(user, rpc.spacesUpdate, change)).rejects.toMatchObject({
      code: "invalid_input",
    });
  });

  it("expires Space decisions on deletion while preserving native requests", async () => {
    const { engine, create, shells } = await fixture();
    const { id: spaceId } = await create("Retiring");
    await engine.handleRpc(user, rpc.spacesAddMember, { spaceId, environmentId, projectId });
    const token = await engine.orchestratorThreads.ensureOrchestratorWorkspace(spaceId);
    await engine.mcpServer.callTool(token, "echo_propose_rule", {
      kind: "ask_before_steering",
      text: "Ask before starting work",
    });
    shells.push({
      environmentId,
      projectId,
      threadId,
      title: "Worker",
      status: "waiting",
      latestRunId: "run" as RunId,
      pendingRequests: [{
        requestId: "question",
        source: "t3_request",
        kind: "input",
        title: "Choose a format",
        detail: "CSV or JSON?",
      }],
      branch: null,
      updatedAt: nowIso(),
    });
    await engine.mirror.pollEnvironment(environmentId);
    const actions = engine.store.listActions({ spaceId, status: "open" });
    expect(actions).toHaveLength(2);
    const proposal = actions.find((a) => a.source === "engine")!;
    const native = actions.find((a) => a.source === "t3_request")!;
    await engine.handleRpc(user, rpc.actionsSnooze, {
      actionId: proposal.id,
      snoozedUntil: "2099-01-01T00:00:00.000Z",
    });
    await engine.handleRpc(user, rpc.spacesDelete, { spaceId });
    expect(engine.store.getAction(proposal.id)).toMatchObject({
      spaceId: null,
      status: "expired",
      snoozedUntil: null,
    });
    expect(engine.store.getAction(native.id)).toMatchObject({ spaceId: null, status: "open" });
  });

  it("supports empty Spaces, native icon modes, explicit ordering, pinning and ordered boards", async () => {
    const { engine, create } = await fixture();
    const first = await create("First");
    const second = await create("Second");
    expect(first).toMatchObject({
      description: "Corporate",
      pinned: false,
      icon: null,
      position: 0,
    });
    expect(engine.store.getSnapshot().members).toEqual([]);
    await engine.handleRpc(user, rpc.spacesUpdate, {
      spaceId: second.id,
      position: 0,
      pinned: true,
    });
    expect(engine.store.listSpaces()).toMatchObject([
      { id: second.id, pinned: true, position: 0 },
      { id: first.id, position: 1 },
    ]);
    for (const icon of [
      { kind: "lucide", name: "banknote", color: "blue" },
      { kind: "emoji", emoji: "🌊" },
      { kind: "monogram", text: "CA", color: "violet" },
      null,
    ]) {
      await engine.handleRpc(user, rpc.spacesUpdate, { spaceId: first.id, icon });
      expect(engine.store.getSpace(first.id)?.icon).toEqual(icon);
    }
    const current = engine.store.getSnapshot().boards.find((b) => b.spaceId === first.id)!;
    const board = (await engine.handleRpc(user, rpc.boardsCreate, {
      spaceId: first.id,
      title: "Focus",
      slug: "focus",
    })) as Board;
    const reorder = (boardIds: string[]) =>
      engine.handleRpc(user, rpc.boardsReorder, { spaceId: first.id, boardIds });
    await expect(reorder([board.id, "board_root_default"])).rejects.toMatchObject({
      code: "conflict",
    });
    await expect(reorder([board.id, board.id])).rejects.toMatchObject({ code: "conflict" });
    expect(engine.store.getBoard(board.id)?.position).toBe(1);
    await expect(reorder([board.id, current.id])).resolves.toMatchObject([
      { id: board.id, position: 0 },
      { id: current.id, position: 1 },
    ]);
  });

  it("keeps image bytes out of snapshots and logs, scopes reads, persists and removes them", async () => {
    const { engine, create, host } = await fixture();
    const space = await create("Image");
    const other = await create("Other");
    const png = pngBase64();
    const reader = { ...user, scopes: [AuthOrchestrationReadScope] };
    const upload = { spaceId: space.id, pngBase64: png, mutationId: "upload" };
    await expect(engine.handleRpc(reader, rpc.spacesSetImage, upload)).rejects.toMatchObject({
      code: "insufficient_scope",
    });
    await engine.handleRpc(user, rpc.spacesSetImage, upload);
    const state = engine.store.getSnapshot();
    expect(JSON.stringify(state)).not.toContain("pngBase64");
    expect(JSON.stringify(state)).not.toContain(png);
    const icon = engine.store.getSpace(space.id)?.icon;
    if (icon?.kind !== "image") throw new Error("Missing image identity.");
    const query = { spaceId: space.id, digest: icon.digest };
    await expect(
      engine.handleRpc(reader, rpc.spacesGetImage, { ...query, spaceId: other.id }),
    ).resolves.toBeNull();
    await expect(
      engine.handleRpc({ ...reader, scopes: [] }, rpc.spacesGetImage, query),
    ).rejects.toMatchObject({ code: "insufficient_scope" });
    await expect(
      engine.handleRpc(user, rpc.spacesUpdate, { spaceId: other.id, icon }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    engine.stop();
    const restarted = new OrchestrationEngine({ host, disableBackgroundTimers: true });
    cleanups.push(() => restarted.stop());
    const restored = (await restarted.handleRpc(reader, rpc.spacesGetImage, query)) as {
      pngBase64: string;
    };
    expect(Buffer.from(restored.pngBase64, "base64").includes("metadata")).toBe(false);
    expect(normalizeSpaceImage(restored.pngBase64).digest).toBe(icon.digest);
    await restarted.handleRpc(user, rpc.spacesUpdate, { spaceId: space.id, icon: null });
    await expect(restarted.handleRpc(reader, rpc.spacesGetImage, query)).resolves.toBeNull();
  });

  it("rejects oversized dimensions, excess pixels, corrupt images and executable content", () => {
    for (const bytes of [
      pngBase64(257, 257),
      pngBase64(1, 20_000),
      pngBase64().slice(0, -8),
      Buffer.from("<svg><script/></svg>").toString("base64"),
      "AAAA".repeat(110_000),
    ]) {
      expect(() => normalizeSpaceImage(bytes)).toThrow(/PNG image/);
    }
  });

  it("opens a single persistent conversation per scope without dispatching a turn", async () => {
    const { engine, create, launches, created } = await fixture();
    const space = await create("Persistent");
    const open = (mutationId: string) =>
      engine.handleRpc(user, rpc.orchestratorEnsureThread, { spaceId: space.id, mutationId });
    const [a, b] = await Promise.all([open("first"), open("second")]);
    expect(a).toEqual(b);
    expect(created).toHaveLength(1);
    const root = await engine.handleRpc(user, rpc.orchestratorEnsureThread, { spaceId: null });
    expect(root).not.toEqual(a);
    expect(created).toHaveLength(2);
    await expect(
      engine.handleRpc(user, rpc.orchestratorSend, { projectId: "native", message: "No scope" }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    const binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(space.id);
    await engine.handleRpc(user, rpc.spacesUpdate, { spaceId: space.id, status: "archived" });
    expect(engine.orchestratorThreads.resolveMcpToken(binding.token)).toBeNull();
    await expect(open("archived")).rejects.toMatchObject({ code: "conflict" });
    await engine.handleRpc(user, rpc.spacesUpdate, { spaceId: space.id, status: "active" });
    await expect(open("restored")).resolves.toEqual(a);
    expect(created).toHaveLength(2);
    expect(launches).toEqual([]);
  });

  it("shares the first conversation with a simultaneous wake and ends only the wake on archive", async () => {
    const { engine, create, created } = await fixture();
    const space = await create("Concurrent");
    const spaceId = space.id;
    engine.wakeDispatcher.enqueueWake({ spaceId, reason: "first" });
    const [wake, opened] = await Promise.all([
      engine.wakeDispatcher.flushScope(spaceId),
      engine.handleRpc(user, rpc.orchestratorEnsureThread, { spaceId }),
    ]);
    expect(created).toHaveLength(1);
    expect(wake).toMatchObject({ status: "delivered", orchestratorThreadId: created[0] });
    expect(opened).toMatchObject({ threadId: created[0] });
    await engine.handleRpc(user, rpc.spacesUpdate, { spaceId, status: "archived" });
    expect(engine.wakeDispatcher.getActiveWake(spaceId)).toBeNull();
    expect(engine.store.getWake(wake!.id)?.status).toBe("failed");
    expect(engine.store.getSpace(spaceId)?.orchestratorThreadId).toBe(created[0]);
  });

  it("binds a promoted draft once, including explicit null, and rejects stale or unsafe moves", async () => {
    const { engine, create, shells } = await fixture();
    const first = await create("First");
    const second = await create("Second");
    const worker: GatewayThreadShell = {
      environmentId,
      threadId,
      projectId,
      title: "Native",
      status: "idle",
      latestRunId: null,
      pendingRequests: [],
      branch: null,
      updatedAt: nowIso(),
    };
    const draft = { environmentId, threadId, projectId, mode: "bind", spaceId: null };
    const assign = (patch: Record<string, unknown> = {}) =>
      engine.handleRpc(user, rpc.spacesAssignThread, { ...draft, ...patch });
    const assignment = () => engine.store.getThreadAssignment(environmentId, threadId);
    await expect(
      engine.handleRpc(
        { ...user, scopes: [AuthOrchestrationReadScope] },
        rpc.spacesAssignThread,
        draft,
      ),
    ).rejects.toMatchObject({ code: "insufficient_scope" });
    await expect(assign()).rejects.toMatchObject({ code: "unavailable" });
    expect(assignment()).toBeNull();
    engine.store.addSpaceProject("test", first.id, environmentId, projectId);
    shells.push(worker);
    await engine.mirror.pollEnvironment(environmentId);
    expect(assignment()).toMatchObject({ source: "discovery", spaceId: first.id });
    await expect(assign({ projectId: "another" })).rejects.toMatchObject({ code: "conflict" });
    await expect(assign({ spaceId: second.id })).rejects.toMatchObject({ code: "conflict" });
    await expect(assign()).resolves.toMatchObject({ source: "bind", spaceId: null });
    const bound = assignment()!;
    await expect(assign()).resolves.toEqual(bound);
    engine.store.addSpaceProject("test", second.id, environmentId, projectId);
    const move = { mode: "move", expectedRevision: bound.revision };
    await expect(assign({ ...move, spaceId: second.id })).resolves.toMatchObject({
      source: "move",
      spaceId: second.id,
    });
    await expect(assign({ ...move, spaceId: first.id })).rejects.toMatchObject({
      code: "conflict",
    });
    await expect(assign()).rejects.toMatchObject({ code: "conflict" });
    expect(engine.store.getManagedThread(environmentId, threadId)).toBeNull();
    await engine.handleRpc(user, rpc.spacesSetThreadManaged, {
      spaceId: second.id,
      environmentId,
      threadId,
      managed: true,
    });
    shells[0] = { ...worker, status: "working" };
    const next = { mode: "move", expectedRevision: assignment()!.revision };
    await expect(assign(next)).rejects.toThrow(/managed work/);
    shells[0] = worker;
    await engine.handleRpc(user, rpc.spacesUpdate, { spaceId: first.id, status: "archived" });
    await expect(assign({ ...next, spaceId: first.id })).rejects.toThrow(/Restore/);
    expect(assignment()?.spaceId).toBe(second.id);
    await expect(assign(next)).resolves.toMatchObject({ spaceId: null });
    expect(engine.store.getManagedThread(environmentId, threadId)).toBeNull();
    await engine.mirror.pollEnvironment(environmentId);
    expect(assignment()).toMatchObject({ source: "move", spaceId: null });
  });

  it("keeps decisions in their original Space and refuses old approvals even after moving back", async () => {
    const { engine, create, shells, launches } = await fixture();
    const { id: spaceId } = await create("Original");
    engine.store.addSpaceProject("test", spaceId, environmentId, projectId);
    shells.push({
      environmentId,
      threadId,
      projectId,
      title: "Native",
      status: "idle",
      latestRunId: null,
      pendingRequests: [],
      branch: null,
      updatedAt: nowIso(),
    });
    await engine.mirror.pollEnvironment(environmentId);
    const manage = () =>
      engine.handleRpc(user, rpc.spacesSetThreadManaged, {
        spaceId,
        environmentId,
        threadId,
        managed: true,
      });
    await manage();
    engine.store.updatePolicy("test", spaceId, { handleSmallThings: false });
    const payload = { kind: "send_message", environmentId, threadId, message: "Proceed" } as const;
    const propose = () =>
      engine.executor.proposeAutomatedEffect({
        actor: "test",
        spaceId,
        wakeId: null,
        payload,
        askTitle: "Proceed?",
        summary: "Check changes",
      });
    const action = (await propose()).action!;
    for (const destination of [null, spaceId]) {
      await engine.handleRpc(user, rpc.spacesAssignThread, {
        environmentId,
        threadId,
        projectId,
        spaceId: destination,
        mode: "move",
        expectedRevision: engine.store.getThreadAssignment(environmentId, threadId)!.revision,
      });
    }
    await manage();
    expect(engine.store.getAction(action.id)).toMatchObject({
      spaceId,
      effect: payload,
      status: "open",
    });
    await expect(
      engine.executor.executeUserApprovedEffect({ actor: "test", action, payload }),
    ).resolves.toMatchObject({
      effect: { status: "failed" },
      error: expect.stringContaining("fresh decision"),
    });
    expect(launches).toHaveLength(0);
    const fresh = (await propose()).action!;
    expect(fresh.id).not.toBe(action.id);
    await engine.executor.executeUserApprovedEffect({ actor: "test", action: fresh, payload });
    expect(launches).toEqual([payload]);
  });

  it("requires explicit association for shared Projects and never uses groups to grant authority", async () => {
    const { engine, create, launches, shells } = await fixture();
    const first = await create("First");
    const second = await create("Second");
    const group = { id: "native-group", name: "Changes" };
    shells.push({
      environmentId,
      projectId,
      threadId,
      title: "Worker",
      group,
      status: "idle",
      latestRunId: null,
      branch: null,
      pendingRequests: [],
      updatedAt: nowIso(),
    });
    await engine.mirror.pollEnvironment(environmentId);
    for (const reserved of ["echo_internal_root", "old-internal"]) {
      await expect(
        engine.handleRpc(user, rpc.spacesAddMember, {
          spaceId: first.id,
          environmentId,
          projectId: reserved,
        }),
      ).rejects.toMatchObject({ code: "forbidden" });
    }
    for (const spaceId of [first.id, second.id]) {
      await expect(
        engine.handleRpc(user, rpc.spacesAddMember, { spaceId, environmentId, projectId }),
      ).resolves.toMatchObject({ spaceId, project: { environmentId, projectId } });
    }
    expect(engine.store.resolveThreadSpace(environmentId, threadId)).toBeNull();
    const firstToken = await engine.orchestratorThreads.ensureOrchestratorWorkspace(first.id);
    const secondToken = await engine.orchestratorThreads.ensureOrchestratorWorkspace(second.id);
    await expect(
      engine.mcpServer.callTool(firstToken, "echo_read_thread", { environmentId, threadId }),
    ).rejects.toThrow(/Invariant I7/);
    await expect(
      engine.handleRpc(user, rpc.spacesSetThreadManaged, {
        spaceId: second.id,
        environmentId,
        threadId,
        managed: true,
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    await engine.handleRpc(user, rpc.spacesAssignThread, {
      spaceId: second.id,
      environmentId,
      threadId,
      projectId,
      mode: "move",
      expectedRevision: engine.store.getThreadAssignment(environmentId, threadId)!.revision,
    });
    expect(engine.store.getManagedThread(environmentId, threadId)).toBeNull();
    await engine.handleRpc(user, rpc.spacesSetThreadManaged, {
      spaceId: second.id,
      environmentId,
      threadId,
      managed: true,
    });
    expect(engine.store.resolveThreadSpace(environmentId, threadId)).toBe(second.id);
    const args = {
      environmentId,
      projectId,
      prompt: "Check tests",
      purpose: "helper",
      groupWithThreadId: threadId,
    };
    await expect(engine.mcpServer.callTool(firstToken, "echo_launch_thread", args)).rejects.toThrow(
      /managed thread/,
    );
    await engine.mcpServer.callTool(secondToken, "echo_launch_thread", args);
    expect(launches).toMatchObject([{ kind: "launch_thread", projectId, group }]);
    await engine.handleRpc(user, rpc.spacesRemoveMember, {
      spaceId: second.id,
      environmentId,
      projectId,
    });
    await expect(
      engine.mcpServer.callTool(secondToken, "echo_launch_thread", args),
    ).rejects.toThrow(/not a member/);
    expect(engine.store.resolveThreadSpace(environmentId, threadId)).toBe(second.id);
    expect(engine.store.hasSpaceProject(first.id, environmentId, projectId)).toBe(true);
    expect(engine.store.getManagedThread(environmentId, threadId)?.managed).toBe(true);
    expect(launches).toHaveLength(1);
    await engine.handleRpc(user, rpc.spacesDelete, { spaceId: second.id });
    expect(engine.store.getManagedThread(environmentId, threadId)).toMatchObject({
      managed: false,
      spaceId: null,
    });
  });
});
