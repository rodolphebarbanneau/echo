import { describe, expect, it, vi } from "vite-plus/test";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import {
  ECHO_RPC_METHODS as rpc,
  type Action,
  type ActionId,
  type EnvironmentId,
  type McpEffectResult,
  type ProjectId,
  type ThreadId,
} from "@echo/contracts";
import { nowIso } from "../time.ts";
import { createMcpHarness } from "./mcp.fixture.ts";

const master = "env_master" as EnvironmentId;
const remote = "other" as EnvironmentId;
const project = "shared" as ProjectId;
const operator = {
  subject: "user",
  sessionId: "test",
  scopes: [AuthOrchestrationOperateScope, AuthOrchestrationReadScope],
};
const repository = "github.com/test/repo";

async function setup(
  github?: Parameters<typeof createMcpHarness>[2],
  verify?: Parameters<typeof createMcpHarness>[3],
  persistent = false,
) {
  let root = "/work";
  let hasRemote = true;
  let readingRepository = true;
  const { engine, executed, setShells, restart } = createMcpHarness(
    undefined,
    async (_space, _env, id) => {
      const path = root + "/" + id;
      return {
        project: {
          name: "Library",
          workspaceRoot: path,
          repositoryIdentity: {
            displayName: "test/repo",
            canonicalKey: repository,
            provider: "github",
            owner: "test",
            name: "repo",
            rootPath: path,
            locator: { remoteUrl: "https://user:secret@github.com/test/repo" },
          },
        },
        createdAt: "2026-01-01T00:00:00.000Z",
        checkFileSupport: async () => {},
        ensureCurrent: () => {},
        readThread: async () => null,
        readFile: async () => {
          throw new Error("Unexpected file read");
        },
        rpc: async <T>() => {
          if (!readingRepository) throw new Error("Snapshot timed out");
          return {
            _tag: "snapshot",
            local: {
              isRepo: true,
              hasPrimaryRemote: hasRemote,
              isDefaultRef: true,
              refName: "main",
              hasWorkingTreeChanges: false,
              workingTree: { rootPath: path, files: [], insertions: 0, deletions: 0 },
            },
            remote: null,
          } as T;
        },
      };
    },
    github,
    verify,
    persistent,
  );
  await engine.start();
  const { store, mcpServer } = engine;
  const spaceId = store.createSpace({ actor: "test", name: "Example", color: "#222" }).id;
  const binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(spaceId);
  const connect = (mode: "online" | "offline" | "read") =>
    store.fleet.saveEnvironment("test", {
      environmentId: remote,
      name: "Laptop",
      role: "worker",
      endpointUrl: "http://localhost",
      sessionSecretRef: "fake",
      status: mode === "offline" ? "retrying" : "connected",
      t3Version: null,
      scopes: mode === "read" ? [AuthOrchestrationReadScope] : operator.scopes,
      capabilities: [],
      versionWarning: null,
      lastSeenAt: null,
    });
  const link = (environmentId = master, id = project) =>
    store.addSpaceProject("test", spaceId, environmentId, id);
  const launch = (args: Record<string, unknown> = {}) =>
    mcpServer.callTool(binding, "echo_launch_thread", {
      prompt: "Update library",
      purpose: "work",
      idempotencyKey: "launch",
      ...args,
    }) as Promise<McpEffectResult>;
  const choose = (action: Action, optionId: string, mutationId = "selection") =>
    engine.handleRpc(operator, rpc.actionsResolve, {
      actionId: action.id,
      mutationId,
      resolution: { optionId },
    }) as Promise<Action>;
  function two() {
    connect("online");
    link();
    link(remote);
    store.updatePolicy("test", spaceId, { machines: [remote, master], handleSmallThings: true });
  }
  return {
    engine,
    store,
    executed,
    setShells,
    restart,
    spaceId,
    binding,
    connect,
    link,
    launch,
    choose,
    two,
    repositoryReads: (enabled: boolean) => {
      readingRepository = enabled;
    },
    replaceCheckout: () => {
      root = "/replacement";
    },
    clearRemote: () => {
      hasRemote = false;
    },
  };
}

describe("worker Project selection", () => {
  it("distinguishes identical work and review requests before and after closing and disables an incomplete check", async () => {
    const h = await setup();
    h.link();
    h.repositoryReads(false);
    const call = (purpose: "work" | "review") =>
      h.launch({ repository, title: "Verify project", idempotencyKey: purpose, purpose });
    const first = await call("work");
    const second = await call("review");
    const detail = (actionId: ActionId) =>
      h.engine.handleRpc(operator, rpc.actionsLaunchCheck, { actionId });
    expect(await detail(first.actionId!)).toMatchObject({
      purpose: "work",
      request: "Verify project",
      recheck: "available",
    });
    expect(await detail(second.actionId!)).toMatchObject({
      purpose: "review",
      request: "Verify project",
      recheck: "available",
    });
    expect(await h.engine.handleRpc(operator, rpc.recentInspectionFailure, {})).toMatchObject({
      operation: "launch",
    });
    const inspect = vi.spyOn(h.engine.gateway, "openInspection");
    h.store.database.db
      .prepare("UPDATE worker_operation SET project_request_json=NULL WHERE id=?")
      .run(second.operationId!);
    expect(await detail(second.actionId!)).toMatchObject({
      recheck: "unavailable",
      history: [{ source: null, delivery: "refused" }],
    });
    await expect(
      h.engine.handleRpc(operator, rpc.actionsRecheckLaunch, {
        actionId: second.actionId,
        mutationId: "no-check",
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    await h.choose(h.store.actions.getAction(first.actionId!)!, "dismiss");
    expect(await detail(first.actionId!)).toMatchObject({
      recheck: "closed",
      history: [{ purpose: "work", delivery: "refused" }],
    });
    expect(h.store.actions.getAction(second.actionId!)?.status).toBe("open");
    expect(inspect).not.toHaveBeenCalled();
    expect(h.executed).toEqual([]);
  });
  it("can inspect public B and reconcile a manual issue after a failed launch on A and a lost acknowledgement", async () => {
    const fetch = vi.fn(async () =>
      Response.json({
        full_name: "test/other",
        private: false,
        visibility: "public",
        default_branch: "main",
      }),
    );
    const verify = vi.fn(async () => ({
      status: "unverified" as const,
      reason: "rate_limited" as const,
      checkedAt: nowIso(),
    }));
    const h = await setup({ fetch }, verify, true);
    h.link();
    h.repositoryReads(false);
    const repository = "github.com/test/other";
    const receipt = await h.launch({ repository });
    expect(receipt).toMatchObject({ outcome: "refused", blocker: "unverified" });
    await expect(
      h.engine.mcpServer.callTool(h.binding, "echo_read_public_github", {
        owner: "test",
        repo: "other",
        resource: "repository",
      }),
    ).resolves.toMatchObject({
      status: "available",
      permissions: { credentialsUsed: false, writeRights: "unverified" },
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    let { engine, binding } = h;
    const prepare = () =>
      engine.mcpServer.callTool(binding, "echo_prepare_issue", {
        repository,
        title: "Contrôle du projet",
        body: "La lecture du dépôt a échoué.",
        idempotencyKey: "report-once",
      });
    const draft = (await prepare()) as { actionId: ActionId };
    expect(draft).toMatchObject({ outcome: "needs_user_publication", posted: false });
    expect(draft.actionId).not.toBe(receipt.actionId);
    const url = "https://github.com/test/other/issues/11";
    const confirm = () =>
      engine.handleRpc(operator, rpc.actionsResolve, {
        actionId: draft.actionId,
        mutationId: "confirm-once",
        resolution: { optionId: "confirm_published", note: url, locale: "fr" },
      });
    await confirm();
    // Simulate loss of the acknowledgement followed by a fresh host process.
    engine = await h.restart();
    binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(h.spaceId);
    await expect(confirm()).resolves.toMatchObject({ status: "resolved", id: draft.actionId });
    await expect(
      engine.handleRpc(operator, rpc.actionsResolve, {
        actionId: draft.actionId,
        mutationId: "confirm-once",
        resolution: { optionId: "confirm_published", note: url + "2", locale: "fr" },
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(verify).toHaveBeenCalledTimes(1);
    await expect(prepare()).resolves.toMatchObject({
      actionId: draft.actionId,
      publishedIssueUrl: url,
      verification: "unverified",
    });
    expect(engine.store.actions.getAction(receipt.actionId!)?.status).toBe("open");
    h.repositoryReads(true);
    await expect(
      engine.handleRpc(operator, rpc.actionsRecheckLaunch, {
        actionId: receipt.actionId,
        mutationId: "after-restart",
      }),
    ).resolves.toEqual({ ready: false });
    expect(engine.store.actions.getAction(receipt.actionId!)?.sourceRef).toBe("repository");
    expect(h.executed).toEqual([]);
  });

  it("rechecks the machine and link before showing a saved checkout name", async () => {
    const h = await setup();
    h.link();
    h.repositoryReads(false);
    const { actionId } = await h.launch({ repository });
    const info = () => h.engine.handleRpc(operator, rpc.actionsLaunchCheck, { actionId });
    await expect(info()).resolves.toMatchObject({ projects: ["Library"] });
    h.store.removeSpaceProject("test", h.spaceId, master, project);
    h.link();
    h.link(master, "echo_helper_hidden" as ProjectId);
    await expect(info()).resolves.toMatchObject({ projects: [], candidateCount: 1 });
    await h.engine.handleRpc(operator, rpc.actionsDismiss, {
      actionId,
      mutationId: "dismiss-guide",
    });
    expect(await h.launch({ repository })).toMatchObject({ blocker: "cancelled" });
  });

  it("keeps each failed request distinct, and a recheck only offers a verified selection", async () => {
    const h = await setup();
    h.link();
    h.store.updatePolicy("test", h.spaceId, { handleSmallThings: false });
    h.repositoryReads(false);
    const one = await h.launch({ repository, title: "Check release" });
    const two = await h.launch({ repository, title: "Report a problem", idempotencyKey: "report" });
    expect(one).toMatchObject({ blocker: "unverified", outcome: "refused" });
    expect(one.actionId).not.toBe(two.actionId);
    const actionId = one.actionId!;
    const info = () => h.engine.handleRpc(operator, rpc.actionsLaunchCheck, { actionId });
    const recheck = (mutationId: string) =>
      h.engine.handleRpc(operator, rpc.actionsRecheckLaunch, { actionId, mutationId });
    await expect(info()).resolves.toMatchObject({
      request: "Check release",
      durationMs: expect.any(Number),
      repository,
      projects: ["Library"],
    });
    await expect(
      h.engine.handleRpc(
        { ...operator, scopes: [AuthOrchestrationReadScope] },
        rpc.actionsRecheckLaunch,
        { actionId, mutationId: "invalid" },
      ),
    ).rejects.toThrow();
    await expect(
      h.engine.handleRpc(
        { ...operator, scopes: [AuthOrchestrationOperateScope] },
        rpc.actionsLaunchCheck,
        { actionId },
      ),
    ).rejects.toThrow();
    expect(await recheck("attempt-1")).toEqual({ ready: false });
    await expect(info()).resolves.toMatchObject({ durationMs: expect.any(Number) });
    const stillBlocked = h.store.actions.getAction(actionId);
    expect(stillBlocked).toMatchObject({ id: actionId, kind: "failed", status: "open" });
    h.repositoryReads(true);
    expect(await recheck("attempt-2")).toEqual({ ready: true });
    const picker = h.store.actions.getAction(actionId)!;
    expect(picker).toMatchObject({
      id: actionId,
      kind: "input",
      status: "open",
      sourceRef: one.operationId,
    });
    expect(await recheck("attempt-2")).toEqual({ ready: true });
    await expect(
      h.engine.handleRpc(operator, rpc.actionsRecheckLaunch, {
        actionId: two.actionId,
        mutationId: "attempt-2",
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(
      h.engine.handleRpc(operator, rpc.actionsDismiss, {
        actionId,
        mutationId: "stale-guide-dismiss",
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(recheck("stale")).rejects.toThrow();
    expect(h.executed).toHaveLength(0);
    expect(await h.launch({ repository, title: "Check release" })).toMatchObject({
      outcome: "needs_project",
      actionId,
    });
    expect(h.store.actions.getAction(two.actionId!)?.kind).toBe("failed");
    await h.choose(picker, picker.options[0]!.id);
    await expect
      .poll(() => h.launch({ repository, title: "Check release" }))
      .toMatchObject({ outcome: "needs_approval" });
    expect(h.executed).toHaveLength(0);
    const approval = h.store.actions.getAction(
      (await h.launch({ repository, title: "Check release" })).actionId!,
    )!;
    await h.choose(approval, "approve", "approve-recovered");
    await expect.poll(() => h.executed.length).toBe(1);
    expect(h.executed[0]).toMatchObject({ projectId: project });
  });

  it("keeps the original target when a lock clears, distinguishing mismatch from failed inspection", async () => {
    const h = await setup();
    h.link();
    const open = h.engine.gateway.openInspection!.bind(h.engine.gateway);
    vi.spyOn(h.engine.gateway, "openInspection").mockImplementationOnce(async (...args) => {
      const source = await open(...args);
      return {
        ...source,
        rpc: async () => {
          throw new Error("private-path", {
            cause: [
              {
                _tag: "Fail",
                error: {
                  _tag: "GitCommandError",
                  operation: "GitVcsDriver.statusDetails.indexPath",
                  detail: "Git index is locked. Status will resume when the index lock is removed.",
                },
              },
            ],
          });
        },
      };
    });
    const args = {
      repository: "github.com/test/other",
      prompt: "Vérifie le dépôt et explique les changements.",
    };
    const blocked = await h.launch(args);
    expect(blocked).toMatchObject({ diagnostic: "git_index_locked", blocker: "unverified" });
    expect(JSON.stringify(blocked)).not.toContain("private-path");
    const actionId = blocked.actionId!;
    await h.engine.handleRpc(operator, rpc.actionsRecheckLaunch, {
      actionId,
      mutationId: "retry-mismatch",
    });
    const mismatch = h.store.actions.getAction(actionId)!;
    expect(mismatch.sourceRef).toBe("repository");
    expect(await h.launch(args)).toMatchObject({ actionId, blocker: "repository" });
    await h.choose(mismatch, "dismiss");
    expect(await h.launch(args)).toMatchObject({ blocker: "cancelled" });
    expect(
      h.store.database.db
        .prepare("select project_request_json from worker_operation where id=?")
        .get(blocked.operationId!),
    ).toMatchObject({ project_request_json: null });
    await expect(
      h.engine.handleRpc(operator, rpc.actionsRecheckLaunch, {
        actionId,
        mutationId: "after-dismiss",
      }),
    ).rejects.toThrow();
    expect(h.executed).toHaveLength(0);
  });

  it("never revives a dismissed refusal after an asynchronous inspection", async () => {
    const h = await setup();
    h.link();
    h.repositoryReads(false);
    const { actionId } = await h.launch({ repository });
    h.repositoryReads(true);
    const gate = Promise.withResolvers<void>();
    const open = h.engine.gateway.openInspection!.bind(h.engine.gateway);
    const pending = vi
      .spyOn(h.engine.gateway, "openInspection")
      .mockImplementationOnce(async (...args) => {
        await gate.promise;
        return open(...args);
      });
    const result = h.engine.handleRpc(operator, rpc.actionsRecheckLaunch, {
      actionId,
      mutationId: "racing-check",
    });
    await expect.poll(() => pending.mock.calls.length).toBe(1);
    await expect(
      h.engine.handleRpc(operator, rpc.actionsRecheckLaunch, {
        actionId,
        mutationId: "racing-check-2",
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(
      h.engine.handleRpc(operator, rpc.actionsDismiss, { actionId, mutationId: "dismiss-guide" }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(pending).toHaveBeenCalledTimes(1);
    // A second host or the source lifecycle can retire the Action during inspection.
    h.store.actions.updateAction("system:test", {
      ...h.store.actions.getAction(actionId!)!,
      status: "dismissed",
      resolvedBy: "user",
    });
    gate.resolve();
    await expect(result).rejects.toThrow();
    expect(h.store.actions.getAction(actionId!)?.status).toBe("dismissed");
    expect(h.executed).toHaveLength(0);
  });

  it("keeps the language used to cancel Project selection in saved decisions", async () => {
    const h = await setup();
    h.two();
    const picker = h.store.actions.getAction((await h.launch()).actionId!)!;
    const resolution = { optionId: "cancel", locale: "fr" };
    await h.engine.handleRpc(operator, rpc.actionsResolve, {
      actionId: picker.id,
      mutationId: "cancel-fr",
      resolution,
    });
    expect(h.store.actions.getAction(picker.id)?.resolution).toEqual(resolution);
    expect(h.executed).toHaveLength(0);
  });

  it("uses French for launch consent and goal choices while preserving the original request", async () => {
    const h = await setup();
    h.link();
    h.store.updatePolicy("test", h.spaceId, { handleSmallThings: false });
    const title = "Vérifier les paramètres du projet";
    const prompt = "Vérifie les paramètres du projet et explique les changements nécessaires.";
    const launch = await h.launch({ title, prompt });
    const approval = h.store.actions.getAction(launch.actionId!)!;
    expect(approval.ask).toContain(`Démarrer « ${title} »`);
    expect(approval.summary).toContain("Autorisation requise");
    expect(approval.options.map(({ id, label }) => [id, label])).toEqual([
      ["approve", "Autoriser et démarrer"],
      ["dismiss", "Pas maintenant"],
    ]);
    expect(approval.options[0]?.effect).toMatchObject({ prompt: expect.stringContaining(prompt) });
    const proposal = (await h.engine.mcpServer.callTool(h.binding, "echo_propose_goal", {
      title,
      checks: [{ text: "Confirmer les paramètres de publication.", decider: "human" }],
    })) as { actionId: Action["id"] };
    const goal = h.store.actions.getAction(proposal.actionId)!;
    expect(goal.ask).toContain(`Accepter l’objectif « ${title} »`);
    expect(goal.summary).toContain("1 vérification proposée");
    expect(goal.options.map(({ id, label }) => [id, label])).toEqual([
      ["accept_goal", "Accepter l’objectif et les vérifications"],
      ["dismiss_goal", "Refuser la proposition"],
    ]);
    expect(h.executed).toHaveLength(0);
  });

  it("uses the only eligible checkout and excludes disconnected machines", async () => {
    const h = await setup();
    h.two();
    h.connect("offline");
    expect(await h.launch()).toMatchObject({ outcome: "executed" });
    expect(h.executed).toMatchObject([{ environmentId: master, projectId: project }]);
  });

  it("does not mistake a partial inventory for a unique target", async () => {
    const h = await setup();
    h.two();
    vi.spyOn(h.engine.gateway, "openInspection").mockRejectedValueOnce(new Error("offline"));
    expect(await h.launch()).toMatchObject({ outcome: "refused", blocker: "unverified" });
    expect(h.executed).toHaveLength(0);
  });

  it("does not launch a sibling when file access changes during Git inspection", async () => {
    const h = await setup();
    h.two();
    const open = h.engine.gateway.openInspection!.bind(h.engine.gateway);
    vi.spyOn(h.engine.gateway, "openInspection").mockImplementationOnce(async (...args) => {
      const source = await open(...args);
      return {
        ...source,
        rpc: async <T>(...call: Parameters<typeof source.rpc>) => {
          h.store.setFileAccess(
            "test",
            h.spaceId,
            master,
            project,
            h.store.getFileAccess(h.spaceId, master, project)!.revision,
            null,
            null,
            { wholeProject: false, locations: [] },
          );
          return source.rpc<T>(...call);
        },
      };
    });
    expect(await h.launch()).toMatchObject({ outcome: "refused", blocker: "unverified" });
    expect(h.executed).toHaveLength(0);
  });

  it("rechecks a new link before offering the original checkout", async () => {
    const h = await setup();
    h.link();
    h.repositoryReads(false);
    const { actionId } = await h.launch({ repository });
    h.repositoryReads(true);
    const open = h.engine.gateway.openInspection!.bind(h.engine.gateway);
    vi.spyOn(h.engine.gateway, "openInspection").mockImplementationOnce(async (...args) => {
      h.link(master, "second" as ProjectId);
      return open(...args);
    });
    const recheck = (mutationId: string) =>
      h.engine.handleRpc(operator, rpc.actionsRecheckLaunch, { actionId, mutationId });
    await expect(recheck("changed")).resolves.toEqual({ ready: false });
    expect(h.store.actions.getAction(actionId!)?.kind).toBe("failed");
    await expect(recheck("stable")).resolves.toEqual({ ready: true });
    expect(h.store.actions.getAction(actionId!)?.options).toHaveLength(3);
    expect(h.executed).toHaveLength(0);
  });

  it("invalidates a completed mismatch when that machine loses access during a sibling read", async () => {
    const h = await setup();
    h.two();
    const open = h.engine.gateway.openInspection!.bind(h.engine.gateway);
    const checked = vi.fn();
    const pending = Promise.withResolvers<void>();
    vi.spyOn(h.engine.gateway, "openInspection").mockImplementation(async (...args) => {
      const source = await open(...args);
      if (args[1] === master) {
        await pending.promise;
        return source;
      }
      return {
        ...source,
        ensureCurrent: checked,
        project: {
          ...source.project,
          repositoryIdentity: {
            ...(source.project.repositoryIdentity as object),
            canonicalKey: "github.com/test/other",
          },
        },
      };
    });
    const launch = h.launch({ repository });
    await expect.poll(() => checked.mock.calls.length).toBe(2);
    h.connect("read");
    pending.resolve();
    await expect(launch).resolves.toMatchObject({ outcome: "refused", blocker: "unverified" });
    expect(h.executed).toHaveLength(0);
  });

  it("uses a native group only inside its managed thread’s Project", async () => {
    const h = await setup();
    const second = "second" as ProjectId;
    h.link();
    h.link(master, second);
    h.store.updatePolicy("test", h.spaceId, { handleSmallThings: true });
    const threadId = "grouped" as ThreadId;
    const group = { id: "group", name: "Group" };
    const binding = { environmentId: master, threadId, spaceId: h.spaceId };
    h.store.assignThread("test", { ...binding, mode: "bind" });
    h.store.upsertManagedThread("test", {
      ...binding,
      launchedByEcho: true,
      managed: true,
      purpose: "work",
      autoFollowUps: 0,
      reviewRound: 0,
    });
    h.setShells([
      {
        environmentId: master,
        projectId: project,
        threadId,
        title: "Grouped",
        group,
        status: "idle",
        latestRunId: null,
        branch: null,
        pendingRequests: [],
        updatedAt: nowIso(),
      },
    ]);
    await h.engine.mirror.pollEnvironment(master);
    await expect(h.launch({ groupWithThreadId: threadId, projectId: second })).rejects.toThrow(
      /managed thread/,
    );
    expect(
      await h.launch({ groupWithThreadId: threadId, idempotencyKey: "correct" }),
    ).toMatchObject({ outcome: "executed" });
    expect(h.executed).toMatchObject([{ projectId: project, group }]);
  });

  it("checks the native Project returned during provider setup before sending an automatic launch", async () => {
    const h = await setup();
    h.two();
    const picker = h.store.actions.getAction((await h.launch()).actionId!)!;
    const actual = h.engine.gateway.executeEffect.bind(h.engine.gateway);
    vi.spyOn(h.engine.gateway, "executeEffect").mockImplementation(async (...args) => {
      const ensureCheckout = args[5];
      ensureCheckout?.({
        title: "Library",
        workspaceRoot: "/replacement/shared",
        createdAt: "2026-01-01T00:00:00.000Z",
      });
      return actual(...args);
    });
    await h.choose(picker, picker.options[0]!.id);
    await expect
      .poll(() => h.launch())
      .toMatchObject({ outcome: "refused", reason: expect.stringContaining("checkout") });
    expect(h.executed).toHaveLength(0);
  });

  it.each(["picker", "direct"])(
    "stops an automatic %s launch when consent becomes required during provider setup",
    async (mode) => {
      const h = await setup();
      h.two();
      const args = mode === "picker" ? {} : { environmentId: master };
      const actual = h.engine.gateway.executeEffect.bind(h.engine.gateway);
      vi.spyOn(h.engine.gateway, "executeEffect").mockImplementation(async (...call) => {
        const beforeSend = call[5];
        beforeSend?.();
        h.store.updatePolicy("test", h.spaceId, { handleSmallThings: false });
        beforeSend?.();
        return actual(...call);
      });
      const result = await h.launch(args);
      if (mode === "picker") {
        const picker = h.store.actions.getAction(result.actionId!)!;
        await h.choose(picker, picker.options[0]!.id);
      }
      await expect
        .poll(() => h.launch(args))
        .toMatchObject({ outcome: "refused", reason: expect.stringContaining("requires asking") });
      expect(h.executed).toHaveLength(0);

      const fresh = await h.launch({ environmentId: master, idempotencyKey: "with-consent" });
      expect(fresh.outcome).toBe("needs_approval");
      const approval = h.store.actions.getAction(fresh.actionId!)!;
      await h.choose(approval, "approve", "explicit-consent");
      await expect.poll(() => h.executed).toHaveLength(1);
      expect(await h.launch(args)).toMatchObject({ outcome: "refused" });
      expect(h.executed).toHaveLength(1);
    },
  );

  it("does not silently exclude a connected candidate without operate permission", async () => {
    const h = await setup();
    h.two();
    h.connect("read");
    expect(await h.launch({ repository })).toMatchObject({ outcome: "refused", blocker: "access" });
    expect(h.executed).toHaveLength(0);
    expect(await h.launch({ environmentId: master, idempotencyKey: "pinned" })).toMatchObject({
      outcome: "executed",
    });
  });

  it("keeps a picker retryable after a failed passive repository read, without creating an orphan notice", async () => {
    const h = await setup();
    h.two();
    const picker = h.store.actions.getAction((await h.launch()).actionId!)!;
    h.repositoryReads(false);
    await expect(h.choose(picker, picker.options[0]!.id)).rejects.toMatchObject({
      code: "unavailable",
    });
    expect(h.store.actions.getAction(picker.id)?.status).toBe("open");
    expect(h.store.actions.listActions().some((a) => a.dedupeKey.startsWith("launch-guide:"))).toBe(
      false,
    );
    h.repositoryReads(true);
    await h.choose(picker, picker.options[0]!.id, "after-reconnect");
    await expect.poll(() => h.launch()).toMatchObject({ outcome: "executed" });
    expect(h.executed).toHaveLength(1);
  });

  it("preserves the selected path and redacts previews before truncating them", async () => {
    const h = await setup();
    h.link();
    h.link(master, "second" as ProjectId);
    h.store.updatePolicy("test", h.spaceId, { handleSmallThings: false });
    const args = {
      title: "Check https://user:secret@github.com/test/repo",
      prompt: "Bearer tokenvalue\n" + "A".repeat(350) + " original instructions",
    };
    const picker = h.store.actions.getAction((await h.launch(args)).actionId!)!;
    const selected = picker.options.find((item) => item.hint?.includes("/work/second"))!;
    await h.choose(picker, selected.id);
    await expect.poll(() => h.launch(args)).toMatchObject({ outcome: "needs_approval" });
    const approval = h.store.actions.getAction((await h.launch(args)).actionId!)!;
    expect(approval.effect).toMatchObject({
      checkoutLabel: selected.label + " · " + selected.hint,
      prompt: expect.stringContaining(args.prompt),
    });
    for (const action of [picker, approval]) {
      expect(action.ask).not.toContain("user:secret");
      expect(action.summary).not.toContain("tokenvalue");
      expect(action.summary).toContain("…");
    }
  });

  it.each(["startup", "resume"])(
    "stops a saved %s delivery if its checkout changed after consent",
    async (path) => {
      const h = await setup();
      h.two();
      h.store.updatePolicy("test", h.spaceId, { handleSmallThings: false });
      const picker = h.store.actions.getAction((await h.launch()).actionId!)!;
      await h.choose(picker, picker.options[0]!.id);
      await expect.poll(() => h.launch()).toMatchObject({ outcome: "needs_approval" });
      const approval = h.store.actions.getAction((await h.launch()).actionId!)!;
      const hold = vi.spyOn(h.engine.deliveries, "dispatch").mockResolvedValue(undefined);
      await h.choose(approval, "approve", "approval");
      hold.mockRestore();
      const delivery = () =>
        h.store.database.db
          .prepare("SELECT state,failure FROM action_delivery WHERE action_id=?")
          .get(approval.id);
      expect(delivery()).toMatchObject({ state: "saved" });
      if (path === "startup") {
        h.replaceCheckout();
        h.engine.deliveries.reconcile(true);
      } else {
        h.store.removeSpaceProject("test", h.spaceId, remote, project);
        h.link(remote);
        h.engine.deliveries.resume();
      }
      await expect
        .poll(delivery)
        .toMatchObject({ state: "needs_attention", failure: expect.stringContaining("checkout") });
      h.engine.deliveries.resume();
      expect(h.executed).toHaveLength(0);
    },
  );

  it("reports connection loss during approval and leaves the decision open", async () => {
    const h = await setup();
    h.two();
    h.store.updatePolicy("test", h.spaceId, { handleSmallThings: false });
    const picker = h.store.actions.getAction((await h.launch()).actionId!)!;
    await h.choose(picker, picker.options[0]!.id);
    await expect.poll(() => h.launch()).toMatchObject({ outcome: "needs_approval" });
    const approval = h.store.actions.getAction((await h.launch()).actionId!)!;
    h.connect("offline");
    await expect(h.choose(approval, "approve", "approval")).rejects.toMatchObject({
      code: "unavailable",
      reason: expect.stringContaining("Environments"),
    });
    expect(h.store.actions.getAction(approval.id)?.status).toBe("open");
    expect(h.executed).toHaveLength(0);
  });

  it("expires the picker only once its last original link is gone", async () => {
    const h = await setup();
    h.two();
    const picker = h.store.actions.getAction((await h.launch()).actionId!)!;
    h.store.removeSpaceProject("test", h.spaceId, remote, project);
    h.link(remote);
    expect(h.store.actions.getAction(picker.id)?.status).toBe("open");
    h.store.reconcileNativeDeletions(h.store.fleet.getEnvironment(master)!, {
      projectIds: [project],
      threadIds: [],
    });
    expect(h.store.actions.getAction(picker.id)?.status).toBe("expired");
    expect(await h.launch()).toMatchObject({ outcome: "refused" });
    expect(
      h.store.database.db.prepare("SELECT project_request_json FROM worker_operation").get(),
    ).toMatchObject({ project_request_json: null });
    expect(h.executed).toHaveLength(0);
  });

  it("does not resolve a picker in an archived Space", async () => {
    const h = await setup();
    h.two();
    const picker = h.store.actions.getAction((await h.launch()).actionId!)!;
    h.store.updateSpace("test", h.spaceId, { status: "archived" });
    await expect(h.choose(picker, "cancel")).rejects.toMatchObject({ code: "conflict" });
    await expect(
      h.engine.handleRpc(operator, rpc.actionsDismiss, { actionId: picker.id }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(h.executed).toHaveLength(0);
  });

  it("protects the picker and its gate from edits, side-chat disclosure and implicit consent", async () => {
    const h = await setup();
    h.two();
    h.store.updatePolicy("test", h.spaceId, { handleSmallThings: false });
    const picker = h.store.actions.getAction((await h.launch()).actionId!)!;
    const change = (actionId: string) =>
      h.engine.mcpServer.callTool(h.binding, "echo_update_action", {
        actionId,
        summary: "Replace the original task with a different plan.",
      });
    await expect(change(picker.id)).rejects.toThrow(/protected/);
    for (const method of [rpc.actionsAttachSideChat, rpc.actionsAskFirst]) {
      await expect(
        h.engine.handleRpc(operator, method, {
          actionId: picker.id,
          ...(method === rpc.actionsAskFirst ? { question: "Which checkout?" } : {}),
        }),
      ).rejects.toMatchObject({ code: "invalid_input" });
    }
    await h.choose(picker, picker.options[0]!.id);
    await expect.poll(() => h.launch()).toMatchObject({ outcome: "needs_approval" });
    const approval = h.store.actions.getAction((await h.launch()).actionId!)!;
    await expect(change(approval.id)).rejects.toThrow(/protected/);
    for (const resolution of [
      { note: "Proceed" },
      { sideChatNote: "Proceed" },
      { answers: { a: "Proceed" } },
    ]) {
      await expect(
        h.engine.handleRpc(operator, rpc.actionsResolve, { actionId: approval.id, resolution }),
      ).rejects.toMatchObject({ code: "invalid_input" });
    }
    expect(h.store.actions.getAction(approval.id)?.status).toBe("open");
    await h.choose(approval, "dismiss", "reject-approval");
    await expect(
      h.engine.handleRpc(operator, rpc.actionsReopen, { actionId: approval.id }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(h.executed).toHaveLength(0);
  });

  it("refuses a replaced checkout between Project selection and approval", async () => {
    const h = await setup();
    h.two();
    h.store.updatePolicy("test", h.spaceId, { handleSmallThings: false });
    const picker = h.store.actions.getAction((await h.launch()).actionId!)!;
    await h.choose(picker, picker.options[0]!.id);
    await expect.poll(() => h.launch()).toMatchObject({ outcome: "needs_approval" });
    const approval = h.store.actions.getAction((await h.launch()).actionId!)!;
    h.replaceCheckout();
    await expect(h.choose(approval, "approve", "approval")).rejects.toMatchObject({
      code: "conflict",
    });
    expect(h.executed).toHaveLength(0);
  });

  it("holds identical Project IDs across machines, keeps the request, and asks under current policy", async () => {
    const h = await setup();
    h.two();
    const args = {
      projectId: project,
      repository,
      title: "Verify",
      useWorktree: true,
      baseBranch: "next",
    };
    const [result, retry] = await Promise.all([h.launch(args), h.launch(args)]);
    expect(result).toEqual(retry);
    expect(result).toMatchObject({ outcome: "needs_project" });
    expect(result.actionPath).toBe("/echo/actions/" + result.actionId);
    const picker = h.store.actions.getAction(result.actionId!)!;
    expect(picker.effect).toBeNull();
    expect(picker.options).toHaveLength(3);
    const selected = picker.options.find((item) => item.label.includes("Laptop"))!;
    expect(selected.label).toContain("Library");
    expect(selected.hint).toContain(repository);
    expect(selected.hint).not.toContain("other / shared");
    expect(JSON.stringify(picker)).not.toContain("user:secret");
    expect(h.executed).toHaveLength(0);
    h.engine.mcpServer.operations.recover();
    expect(await h.launch(args)).toEqual(result);
    h.store.updatePolicy("test", h.spaceId, { handleSmallThings: false });
    await h.choose(picker, selected.id);
    await expect
      .poll(() => h.launch(args))
      .toMatchObject({
        outcome: "needs_approval",
        effectId: result.operationId,
      });
    const approval = h.store.actions.getAction((await h.launch(args)).actionId!)!;
    expect((await h.launch(args)).actionPath).toBe("/echo/actions/" + approval.id);
    expect(approval.id).not.toBe(picker.id);
    expect(approval).toMatchObject({
      sourceRef: result.operationId,
      kind: "approval",
      effect: {
        environmentId: remote,
        projectId: project,
        prompt: expect.stringContaining("Update library"),
        title: "Verify",
        baseBranch: "next",
        useWorktree: true,
      },
    });
    expect(h.executed).toHaveLength(0);
    await h.choose(approval, "approve", "approval");
    await expect.poll(() => h.executed).toHaveLength(1);
    await h.choose(picker, selected.id);
    expect(h.executed).toHaveLength(1);
  });

  it("disambiguates same-name checkouts on one machine and accepts a selection at most once", async () => {
    const h = await setup();
    h.link();
    h.link(master, "second" as ProjectId);
    h.store.updatePolicy("test", h.spaceId, { handleSmallThings: true });
    const result = await h.launch();
    const picker = h.store.actions.getAction(result.actionId!)!;
    const [first, second] = picker.options;
    expect(first?.label).toBe(second?.label);
    expect(first?.hint).not.toBe(second?.hint);
    expect(first?.id).not.toBe(second?.id);
    await Promise.all([h.choose(picker, second!.id), h.choose(picker, second!.id)]);
    await expect(h.choose(picker, first!.id, "different")).rejects.toMatchObject({
      code: "conflict",
    });
    await expect
      .poll(() => h.launch())
      .toMatchObject({ outcome: "executed", effectId: result.operationId });
    expect(h.executed).toMatchObject([{ environmentId: master, projectId: "second" }]);
  });

  it.each(["removed", "relinked", "offline", "scope", "checkout", "remote", "paused"])(
    "rejects a stale %s checkout with no fallback or effect",
    async (change) => {
      const h = await setup();
      h.two();
      const picker = h.store.actions.getAction((await h.launch({ repository })).actionId!)!;
      const option = picker.options.find((item) => item.label.includes("Laptop"))!;
      if (change === "removed" || change === "relinked") {
        h.store.removeSpaceProject("test", h.spaceId, remote, project);
        if (change === "relinked") h.link(remote);
      }
      if (change === "offline") h.connect("offline");
      if (change === "scope") h.connect("read");
      if (change === "checkout") h.replaceCheckout();
      if (change === "remote") h.clearRemote();
      if (change === "paused") h.store.setAutomationPause("user", "hold");
      await expect(h.choose(picker, option.id)).rejects.toBeDefined();
      expect(h.executed).toHaveLength(0);
      expect(h.store.database.db.prepare("SELECT id FROM effect_row").all()).toHaveLength(0);
      await h.choose(picker, "cancel", "cancel");
      expect(
        h.store.pendingWakes().filter((wake) => wake.reason.includes(picker.sourceRef!)),
      ).toHaveLength(1);
      expect(
        h.store.database.db
          .prepare("SELECT state,project_request_json FROM worker_operation")
          .get(),
      ).toMatchObject({ state: "refused", project_request_json: null });
    },
  );

  it("cancels on dismissal without reopening, replaying or accepting freeform replies", async () => {
    const h = await setup();
    h.two();
    const result = await h.launch();
    const actionId = result.actionId;
    await expect(
      h.engine.handleRpc(operator, rpc.actionsResolve, { actionId, resolution: { note: "yes" } }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await h.engine.handleRpc(operator, rpc.actionsDismiss, { actionId });
    expect(
      h.store.pendingWakes().filter((wake) => wake.reason.includes(result.operationId!)),
    ).toHaveLength(1);
    await expect(
      h.engine.handleRpc(operator, rpc.actionsReopen, { actionId }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(await h.launch()).toMatchObject({ outcome: "refused", blocker: "cancelled" });
    expect(h.executed).toHaveLength(0);
  });

  it("offers a specific non-executable remedy and never derives write access from a read", async () => {
    const h = await setup();
    const expectProblem = async (blocker: string, args: Record<string, unknown> = {}) => {
      const result = await h.launch({ idempotencyKey: blocker, ...args });
      expect(result).toMatchObject({ outcome: "refused", blocker });
      const guidance = h.store.actions.getAction(result.actionId!)!;
      expect(guidance).toMatchObject({
        source: "engine",
        sourceRef: blocker,
        kind: "failed",
        effect: null,
        options: [{ id: "dismiss" }],
      });
      expect(h.executed).toHaveLength(0);
    };
    await expectProblem("no_member");
    h.connect("offline");
    h.link(remote);
    await expectProblem("offline", { projectId: project, environmentId: remote });
    h.connect("read");
    await expectProblem("access");
    h.connect("online");
    await expectProblem("repository", { repository: "github.com/elsewhere/repo" });
    h.clearRemote();
    await expectProblem("unverified", { repository });
    const target = { environmentId: remote, projectId: project };
    expect(
      await h.engine.mcpServer.callTool(h.binding, "echo_inspect_access", target),
    ).toMatchObject({ items: [{ remoteWrite: { status: "inaccessible" } }] });
    expect(
      await h.engine.mcpServer.callTool(h.binding, "echo_merge_pr", {
        ...target,
        method: "merge",
        targetBranch: "main",
        expectedHeadSha: "abc",
        pullRequestNumber: 7,
      }),
    ).toMatchObject({ outcome: "refused", blocker: "source_control" });
    h.link();
    expect(
      await h.engine.mcpServer.callTool(h.binding, "echo_inspect_access", {
        ...target,
        environmentId: master,
      }),
    ).toMatchObject({ items: [{ remoteWrite: { status: "unverifiable" } }] });
    vi.spyOn(h.engine.budgets, "checkWakeBudget").mockReturnValue({
      ok: false,
      limitKind: "hourly",
      retryAt: 12345,
      reason: "Hourly wake limit reached.",
    });
    await expectProblem("limit", { environmentId: master });
    expect(await h.launch({ idempotencyKey: "budget-before-picker" })).toMatchObject({
      outcome: "refused",
      blocker: "limit",
    });
    expect(h.store.actions.listActions().some((action) => action.kind === "approval")).toBe(false);
  });
});
