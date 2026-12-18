import { describe, expect, it, vi } from "vite-plus/test";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSourceControlWriteScope,
} from "@t3tools/contracts";
import {
  detectActionConversationLocale,
  type EnvironmentId,
  type McpEffectResult,
  type ProjectId,
  type ThreadId,
} from "@echo/contracts";
import { recordConversationText } from "../engine/conversationLocale.ts";
import type { GatewayPullRequestState } from "../fleet/T3Gateway.ts";
import { createMcpHarness } from "./mcp.fixture.ts";

const target = {
  environmentId: "worker" as EnvironmentId,
  projectId: "repo" as ProjectId,
  threadId: "work" as ThreadId,
};
const pullRequest: GatewayPullRequestState = {
  number: 7,
  repository: "team/repo",
  title: "Work",
  state: "open",
  headSha: "abc123",
  baseBranch: "staging",
  url: "https://example.test/team/repo/pull/7",
  checks: [{ name: "CI", status: "ok", detail: "Passed" }],
  allChecksGreen: true,
};
const limited = {
  ok: false,
  limitKind: "daily",
  retryAt: 12345,
  reason: "Daily wake limit reached.",
} as const;

async function setup() {
  const { engine, executed } = createMcpHarness();
  await engine.start();
  const { store, mcpServer } = engine;
  const spaceId = store.createSpace({ actor: "test", name: "Team", color: "#222" }).id;
  const binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(spaceId);
  const { environmentId, projectId, threadId } = target;
  const machine = store.fleet.saveEnvironment("test", {
    environmentId,
    name: "Worker",
    role: "worker",
    endpointUrl: "http://localhost",
    sessionSecretRef: "fake",
    status: "connected",
    t3Version: null,
    scopes: [
      AuthOrchestrationReadScope,
      AuthOrchestrationOperateScope,
      AuthSourceControlWriteScope,
    ],
    capabilities: [],
    versionWarning: null,
    lastSeenAt: null,
  });
  store.addSpaceProject("test", spaceId, environmentId, projectId);
  store.updatePolicy("test", spaceId, { landingMode: "merge", landingBranches: ["staging"] });
  const manage = (managed: boolean) =>
    store.upsertManagedThread("test", {
      spaceId,
      environmentId,
      threadId,
      launchedByEcho: true,
      managed,
      purpose: "work",
      autoFollowUps: 0,
      reviewRound: 0,
    });
  manage(true);
  const call = (tool: string, args: Record<string, unknown>) =>
    mcpServer.callTool(binding, tool, {
      ...target,
      ...args,
      idempotencyKey: tool,
    }) as Promise<McpEffectResult>;
  const branch = "feat/work";
  const publish = (force = false) => call("echo_publish_branch", { branch, force });
  const open = () =>
    call("echo_open_pr", { branch, baseBranch: "staging", title: "Work", body: "" });
  const merge = () =>
    call("echo_merge_pr", {
      pullRequestNumber: pullRequest.number,
      expectedHeadSha: pullRequest.headSha,
      targetBranch: pullRequest.baseBranch,
      method: "merge",
    });
  return { engine, store, spaceId, binding, executed, machine, manage, publish, open, merge };
}

it("uses the live French conversation for approval while keeping the worker message intact", async () => {
  const { engine, store, spaceId, binding, executed } = await setup();
  store.updatePolicy("test", spaceId, { handleSmallThings: false });
  recordConversationText(store, spaceId, "Privilégier les résumés courts.");
  const message = "Please update the description of PR #16.";
  const receipt = (await engine.mcpServer.callTool(binding, "echo_send_message", {
    environmentId: target.environmentId,
    threadId: target.threadId,
    idempotencyKey: "follow-up",
    message,
  })) as McpEffectResult;
  expect(receipt.outcome).toBe("needs_approval");
  const approval = store.actions.getAction(receipt.actionId!)!;
  expect(approval.ask).toBe("Envoyer un suivi au worker\u00a0?");
  expect(detectActionConversationLocale(approval)).toBe("fr");
  expect(approval.summary).toContain(message + "\n\nAutorisation requise.");
  expect(approval.options.map(({ id, label }) => [id, label])).toEqual([
    ["approve", "Autoriser et envoyer"],
    ["dismiss", "Pas maintenant"],
  ]);
  expect(approval.effect).toMatchObject({
    kind: "send_message",
    message: expect.stringContaining(message),
  });
  expect(executed).toHaveLength(0);
});

describe("branch and pull request guidance", () => {
  it("keeps legitimate approvals and points to their actual Actions", async () => {
    const h = await setup();
    vi.spyOn(h.engine.gateway, "readPullRequest").mockResolvedValue(pullRequest);
    for (const receipt of [await h.publish(true), await h.merge()]) {
      expect(receipt.outcome).toBe("needs_approval");
      expect(receipt.blocker).toBeUndefined();
      expect(h.store.actions.getAction(receipt.actionId!)).toMatchObject({
        source: "orchestrator",
        sourceRef: receipt.effectId,
        status: "open",
      });
    }
    expect(h.executed).toHaveLength(0);
  });

  it("distinguishes an unmanaged worker from a hard limit on every write", async () => {
    const h = await setup();
    h.manage(false);
    const denied = await h.open();
    expect(denied).toMatchObject({
      outcome: "refused",
      reason: expect.stringMatching(/unmanaged/),
    });
    expect(denied.actionId).toBeUndefined();
    expect(denied.blocker).toBeUndefined();
    const other = await setup();
    vi.spyOn(other.engine.budgets, "checkWakeBudget").mockReturnValue(limited);
    for (const call of [other.publish, other.open, other.merge]) {
      const receipt = await call();
      expect(receipt).toMatchObject({
        outcome: "refused",
        blocker: "limit",
        reason: expect.stringContaining(limited.reason),
      });
      expect(other.store.actions.getAction(receipt.actionId!)).toMatchObject({
        sourceRef: "limit",
      });
    }
    expect(other.executed).toHaveLength(0);
  });

  it("keeps a budget refusal discovered on the last gate check", async () => {
    const h = await setup();
    vi.spyOn(h.engine.budgets, "checkWakeBudget")
      .mockReturnValueOnce({ ok: true })
      .mockReturnValueOnce(limited);
    expect(await h.publish()).toMatchObject({ outcome: "refused", blocker: "limit" });
    expect(h.executed).toHaveLength(0);
  });

  it.each([
    [{ headSha: "def456" }, /expectedHeadSha/],
    [{ baseBranch: "other" }, /target branch changed/],
    [{ state: "closed" }, /open pull request/],
    [{ allChecksGreen: false }, /green CI/],
  ] as const)("keeps the actual merge precondition failure for %j", async (change, reason) => {
    const h = await setup();
    // Only the engine supplies review proof. The MCP request cannot assert it.
    const propose = h.engine.executor.proposeAutomatedEffect.bind(h.engine.executor);
    vi.spyOn(h.engine.executor, "proposeAutomatedEffect").mockImplementation((input) =>
      propose({ ...input, reviewClean: true }),
    );
    vi.spyOn(h.engine.gateway, "readPullRequest")
      .mockResolvedValueOnce(pullRequest)
      .mockResolvedValueOnce({ ...pullRequest, ...change });
    const result = await h.merge();
    expect(result).toMatchObject({ outcome: "refused", reason: expect.stringMatching(reason) });
    expect(result.actionId).toBeUndefined();
    expect(result.blocker).toBeUndefined();
    expect(h.executed).toHaveLength(0);
  });

  it.each([
    ["offline", { status: "retrying" }],
    ["access", { scopes: [AuthOrchestrationReadScope] }],
    ["source_control", { scopes: [AuthOrchestrationOperateScope] }],
  ] as const)("rechecks the machine after dispatch fails with %s", async (blocker, change) => {
    const h = await setup();
    vi.spyOn(h.engine.gateway, "executeEffect").mockImplementationOnce(async () => {
      h.store.fleet.saveEnvironment("test", { ...h.machine, ...change });
      throw new Error("Worker connection changed.");
    });
    const receipt = await h.publish();
    expect(receipt).toMatchObject({
      outcome: "refused",
      blocker,
      reason: expect.stringContaining("Worker connection changed."),
    });
    expect(h.store.actions.getAction(receipt.actionId!)).toMatchObject({ sourceRef: blocker });
  });

  it.each([
    [
      { _tag: "EnvironmentAuthorizationError", requiredScope: AuthSourceControlWriteScope },
      "source_control",
    ],
    [{ _tag: "GitCommandError", reason: "push_rejected_by_remote" }, "remote_rights"],
    [{ _tag: "SourceControlProviderError", reason: "forbidden" }, "remote_rights"],
    [{ _tag: "GitCommandError", reason: "push_rejected_non_fast_forward" }, undefined],
    [{ _tag: "GitManagerError", reason: "head-moved" }, undefined],
    [undefined, undefined],
  ] as const)(
    "uses typed write failures and preserves redacted details for %j",
    async (error, blocker) => {
      const h = await setup();
      const calls = vi.spyOn(h.engine.gateway, "executeEffect").mockRejectedValueOnce(
        new Error("Write failed at https://user:private@example.test/team/repo Bearer private", {
          cause: [{ _tag: "Fail", error }],
        }),
      );
      const receipt = await h.open();
      expect(receipt.outcome).toBe("refused");
      expect(receipt.reason).toContain("Write failed");
      expect(receipt.reason).toContain("[redacted]");
      expect(receipt.reason).not.toContain("private");
      expect(receipt.blocker).toBe(blocker);
      if (blocker)
        expect(h.store.actions.getAction(receipt.actionId!)).toMatchObject({ sourceRef: blocker });
      else expect(receipt.actionId).toBeUndefined();
      expect(await h.open()).toEqual(receipt);
      expect(calls).toHaveBeenCalledTimes(1);
    },
  );
});
