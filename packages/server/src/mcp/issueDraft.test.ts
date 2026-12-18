// oxlint-disable effecttsgo/node-builtin-import -- Each test owns an isolated temporary workspace.
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { describe, expect, it, onTestFinished } from "vite-plus/test";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "@t3tools/contracts";
import {
  ECHO_RPC_METHODS,
  ISSUE_DRAFT_BODY_MAX_CHARS,
  ISSUE_DRAFT_OPTION_CONFIRM,
  ISSUE_DRAFT_OPTION_DISMISS,
  ISSUE_DRAFT_TITLE_MAX_CHARS,
  isIssueDraftAction,
  parsePublicGitHubIssueUrl,
  parsePublicGitHubRepository,
  readIssueDraft,
  readIssuePublicationReceipt,
  type Action,
  type ActionId,
  type ClientMutationId,
  type EnvironmentId,
  type IsoDateTime,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@echo/contracts";
import { OrchestrationEngine } from "../api/OrchestrationEngine.ts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import type { EchoAuthenticatedUser, EchoHost } from "../host/EchoHost.ts";
import {
  verifyPublicGitHubIssue,
  type PublicGitHubIssueFetcher,
  type PublicGitHubIssueVerifier,
} from "./publicGitHubIssueVerify.ts";

const OPERATOR: EchoAuthenticatedUser = {
  subject: "usr_operator",
  sessionId: "sess_operator",
  scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope, AuthSettingsWriteScope],
};

const READER_ONLY: EchoAuthenticatedUser = {
  subject: "usr_reader",
  sessionId: "sess_reader",
  scopes: [AuthOrchestrationReadScope],
};

function createIssueDraftHarness(verifyPublicGitHubIssue?: PublicGitHubIssueVerifier) {
  const tmpDir = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-issue-draft-test-"));
  const executed: unknown[] = [];

  const host: EchoHost = {
    echoHome: tmpDir,
    masterEnvironmentId: "env_master" as EnvironmentId,
    masterLoopbackUrl: "http://127.0.0.1:3773",
    getMasterLoopbackToken: async () => "tok",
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
    createScopedPairingCredential: async () => ({ pairingUrl: "", sessionId: "" }),
    revokeMachineSession: async () => true,
    pollShellDelta: async (envId, cursor) => ({
      environmentId: envId,
      cursor: cursor + 1,
      threads: [],
    }),
    readThreadDigest: async (environmentId, threadId) => ({
      environmentId,
      threadId,
      title: "Unused",
      status: "idle",
      latestReply: "",
      pendingRequests: [],
      changedFiles: [],
      pullRequests: [],
    }),
    readThreadDiff: async () => ({
      repository: "org/repo",
      fromBranch: "main",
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
      cwd: "/test",
      durationMs: 1,
      error: null,
    }),
    executeEffect: async (effect) => {
      executed.push(effect);
      return { threadId: "thr_never" as ThreadId };
    },
    sendMasterOrchestratorWake: async (input) => ({
      threadId: input.orchestratorThreadId ?? ("thr_orch" as ThreadId),
      runId: "run_wake" as RunId,
    }),
    // Even if git inspection fails completely on project A, issue preparation must still succeed.
    openInspection: async () => {
      throw new Error("git index.lock busy");
    },
  };

  const engine = new OrchestrationEngine({
    host,
    gateway,
    ...(verifyPublicGitHubIssue ? { verifyPublicGitHubIssue } : {}),
    dbPath: ":memory:",
    disableBackgroundTimers: true,
  });

  onTestFinished(() => {
    engine.stop();
    Fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  return { engine, executed };
}

async function issueBinding(
  engine: OrchestrationEngine,
  spaceId: string | null,
  options?: { readonly clarification?: boolean },
) {
  const workspace = await engine.orchestratorThreads.ensureOrchestratorWorkspace(spaceId as never);
  const lease = engine.orchestratorThreads.issueProviderSession(workspace, {
    threadId: `thr_${spaceId ?? "root"}_${options?.clarification ? "chat" : "main"}` as ThreadId,
    providerInstanceId: "test",
    providerSessionId: "session",
    clarification: options?.clarification ?? false,
    activeRun: async () => "run_active" as RunId,
  });
  return engine.orchestratorThreads.resolveMcpToken(lease.token)!;
}

describe("verifyPublicGitHubIssue (mocked anonymous GET)", () => {
  const repo = parsePublicGitHubRepository("github.com/rodolphebarbanneau/echo")!;
  const link = parsePublicGitHubIssueUrl(
    "https://github.com/rodolphebarbanneau/echo/issues/42",
    repo,
  )!;

  it("verifies a matching public issue anonymously with no authorization header", async () => {
    let seenUrl = "";
    let seenHeaders: Readonly<Record<string, string>> = {};
    const fetcher: PublicGitHubIssueFetcher = async (url, headers) => {
      seenUrl = url.toString();
      seenHeaders = headers;
      return {
        status: 200,
        text: JSON.stringify({
          number: 42,
          state: "open",
          title: "Git lock error",
          html_url: "https://github.com/rodolphebarbanneau/echo/issues/42",
        }),
      };
    };

    const result = await verifyPublicGitHubIssue(repo, link, { fetcher });
    expect(seenUrl).toBe("https://api.github.com/repos/rodolphebarbanneau/echo/issues/42");
    expect(seenHeaders.authorization).toBeUndefined();
    expect(seenHeaders.cookie).toBeUndefined();
    expect(result).toMatchObject({
      status: "verified",
      url: "https://github.com/rodolphebarbanneau/echo/issues/42",
      number: 42,
      state: "open",
      title: "Git lock error",
    });
  });

  it("rejects pull requests, 404s, and transferred/mismatched targets without guessing", async () => {
    const prResult = await verifyPublicGitHubIssue(repo, link, {
      fetcher: async () => ({
        status: 200,
        text: JSON.stringify({
          number: 42,
          state: "open",
          html_url: "https://github.com/rodolphebarbanneau/echo/pull/42",
          pull_request: { url: "https://api.github.com/repos/rodolphebarbanneau/echo/pulls/42" },
        }),
      }),
    });
    expect(prResult).toEqual({ status: "invalid", reason: "pull_request" });

    const notFound = await verifyPublicGitHubIssue(repo, link, {
      fetcher: async () => ({ status: 404, text: '{"message":"Not Found"}' }),
    });
    expect(notFound).toEqual({ status: "invalid", reason: "not_found" });

    const mismatch = await verifyPublicGitHubIssue(repo, link, {
      fetcher: async () => ({
        status: 200,
        text: JSON.stringify({
          number: 42,
          state: "open",
          html_url: "https://github.com/other/repo/issues/42",
        }),
      }),
    });
    expect(mismatch).toEqual({ status: "invalid", reason: "mismatch" });
  });

  it("reports explicit unverified reasons on rate limits, network errors, timeouts, and bad JSON", async () => {
    const rateLimited = await verifyPublicGitHubIssue(repo, link, {
      fetcher: async () => ({ status: 429, text: "{}" }),
    });
    expect(rateLimited).toMatchObject({ status: "unverified", reason: "rate_limited" });

    const upstream = await verifyPublicGitHubIssue(repo, link, {
      fetcher: async () => ({ status: 503, text: "unavailable" }),
    });
    expect(upstream).toMatchObject({ status: "unverified", reason: "upstream_error" });

    const badJson = await verifyPublicGitHubIssue(repo, link, {
      fetcher: async () => ({ status: 200, text: "not-json" }),
    });
    expect(badJson).toMatchObject({ status: "unverified", reason: "unexpected_response" });

    const networkErr = await verifyPublicGitHubIssue(repo, link, {
      fetcher: async () => {
        throw new Error("ENOTFOUND");
      },
    });
    expect(networkErr).toMatchObject({ status: "unverified", reason: "network_unavailable" });

    const timedOut = await verifyPublicGitHubIssue(repo, link, {
      timeoutMs: 15,
      fetcher: async (_url, _headers, signal) =>
        await new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    });
    expect(timedOut).toMatchObject({ status: "unverified", reason: "timeout" });
  });
});

describe("echo_prepare_issue MCP tool and publication confirmation flow", () => {
  it("prepares a redacted public issue draft for repo B without any linked project or worker", async () => {
    const { engine, executed } = createIssueDraftHarness();
    await engine.start();
    const space = engine.store.createSpace({ actor: "test", name: "Empty Space", color: "#123" });
    const binding = await issueBinding(engine, space.id);

    const prepared = (await engine.mcpServer.callTool(binding, "echo_prepare_issue", {
      repository: "github.com/rodolphebarbanneau/echo",
      title: "  Git lock in C:\\Users\\alice\\repo breaks inventory  ",
      body: "Token ghp_abcdefghijklmnopqrstuvwxyz123456 on http://127.0.0.1:4123/api failed.",
      possibleDuplicates: [
        {
          url: "https://github.com/rodolphebarbanneau/echo/issues/12",
          title: "Windows git status failure in /Users/alice/work",
        },
        {
          url: "https://github.com/rodolphebarbanneau/echo/issues/12",
          title: "Duplicate entry should dedupe",
        },
      ],
    })) as {
      outcome: string;
      posted: boolean;
      actionId: ActionId;
      repository: string;
      issuesUrl: string;
      newIssueUrl: string;
      redacted: boolean;
      possibleDuplicates: Array<{ url: string; number: number; title?: string }>;
    };

    expect(prepared.outcome).toBe("needs_user_publication");
    expect(prepared.posted).toBe(false);
    expect(prepared.repository).toBe("github.com/rodolphebarbanneau/echo");
    expect(prepared.issuesUrl).toBe("https://github.com/rodolphebarbanneau/echo/issues");
    expect(prepared.newIssueUrl).toBe("https://github.com/rodolphebarbanneau/echo/issues/new");
    expect(prepared.newIssueUrl).not.toContain("?");
    expect(prepared.issuesUrl).not.toContain("?");
    expect(prepared.redacted).toBe(true);
    expect(prepared.possibleDuplicates).toHaveLength(1);
    expect(prepared.possibleDuplicates[0]?.title).not.toContain("alice");
    expect(executed).toHaveLength(0);

    const action = engine.store.actions.getAction(prepared.actionId)!;
    expect(isIssueDraftAction(action)).toBe(true);
    expect(action.effect).toBeNull();
    expect(action.environmentId).toBeNull();
    expect(action.threadId).toBeNull();
    const draft = readIssueDraft(action)!;
    expect(draft.title).toContain("[redacted-path]");
    expect(draft.title).not.toContain("alice");
    expect(draft.body).toContain("[redacted]");
    expect(draft.body).toContain("[redacted-url]");
    expect(draft.body).not.toContain("ghp_");
    expect(draft.body).not.toContain("127.0.0.1");
  });

  it("works for repo B even when space only links repo A and Git inspection fails", async () => {
    const { engine } = createIssueDraftHarness();
    await engine.start();
    const space = engine.store.createSpace({ actor: "test", name: "Project A", color: "#234" });
    engine.store.addSpaceProject(
      "test",
      space.id,
      "env_master" as EnvironmentId,
      "proj_a" as ProjectId,
    );
    const binding = await issueBinding(engine, space.id);

    const prepared = (await engine.mcpServer.callTool(binding, "echo_prepare_issue", {
      repository: "github.com/rodolphebarbanneau/echo",
      title: "Public issue on B while only A is linked",
      body: "Independent of project A and its broken git state.",
    })) as { outcome: string; actionId: ActionId };

    expect(prepared.outcome).toBe("needs_user_publication");
    expect(engine.store.actions.getAction(prepared.actionId)?.sourceRef).toBe(
      "github.com/rodolphebarbanneau/echo",
    );
  });

  it("guards tool scope, validates strict repository/duplicate inputs, and protects saved drafts", async () => {
    const { engine } = createIssueDraftHarness();
    await engine.start();
    const space = engine.store.createSpace({ actor: "test", name: "Guarded", color: "#345" });
    const spaceBinding = await issueBinding(engine, space.id);
    const rootBinding = await issueBinding(engine, null);
    const chatBinding = await issueBinding(engine, space.id, { clarification: true });

    await expect(
      engine.mcpServer.callTool(rootBinding, "echo_prepare_issue", {
        repository: "github.com/rodolphebarbanneau/echo",
        title: "Root denied",
        body: "Should fail",
      }),
    ).rejects.toThrow(/Scope violation/);

    await expect(
      engine.mcpServer.callTool(chatBinding, "echo_prepare_issue", {
        repository: "github.com/rodolphebarbanneau/echo",
        title: "Chat denied",
        body: "Should fail",
      }),
    ).rejects.toThrow(/explain work only/);

    await expect(
      engine.mcpServer.callTool(spaceBinding, "echo_prepare_issue", {
        repository: "https://github.com/rodolphebarbanneau/echo",
        title: "Scheme rejected",
        body: "Body",
      }),
    ).rejects.toThrow(/strict canonical public GitHub repository/);

    await expect(
      engine.mcpServer.callTool(spaceBinding, "echo_prepare_issue", {
        repository: "github.com/rodolphebarbanneau/echo",
        title: "x".repeat(ISSUE_DRAFT_TITLE_MAX_CHARS + 1),
        body: "Body",
      }),
    ).rejects.toThrow(/at most 200/);

    await expect(
      engine.mcpServer.callTool(spaceBinding, "echo_prepare_issue", {
        repository: "github.com/rodolphebarbanneau/echo",
        title: "Valid title",
        body: "x".repeat(ISSUE_DRAFT_BODY_MAX_CHARS + 1),
      }),
    ).rejects.toThrow(/at most 8000/);

    await expect(
      engine.mcpServer.callTool(spaceBinding, "echo_prepare_issue", {
        repository: "github.com/rodolphebarbanneau/echo",
        title: "Wrong duplicate repo",
        body: "Body",
        possibleDuplicates: [{ url: "https://github.com/someone/else/issues/5" }],
      }),
    ).rejects.toThrow(/must be a public issue URL/);

    const first = (await engine.mcpServer.callTool(spaceBinding, "echo_prepare_issue", {
      repository: "github.com/rodolphebarbanneau/echo",
      title: "Saved draft",
      body: "Original body",
      idempotencyKey: "draft-key-1",
    })) as { outcome: string; actionId: ActionId };
    expect(first.outcome).toBe("needs_user_publication");

    // In-session replay returns the same Action without creating a duplicate.
    const replay = (await engine.mcpServer.callTool(spaceBinding, "echo_prepare_issue", {
      repository: "github.com/rodolphebarbanneau/echo",
      title: "Saved draft",
      body: "Original body",
      idempotencyKey: "draft-key-1",
    })) as { outcome: string; actionId: ActionId };
    expect(replay.actionId).toBe(first.actionId);
    expect(engine.store.actions.listActions({ spaceId: space.id })).toHaveLength(1);

    // Cross-session replay hits the persistent draft guard and reports already_prepared.
    const freshBinding = await issueBinding(engine, space.id);
    const crossSessionReplay = (await engine.mcpServer.callTool(
      freshBinding,
      "echo_prepare_issue",
      {
        repository: "github.com/rodolphebarbanneau/echo",
        title: "Saved draft",
        body: "Original body",
        idempotencyKey: "draft-key-1",
      },
    )) as { outcome: string; actionId: ActionId };
    expect(crossSessionReplay.outcome).toBe("already_prepared");
    expect(crossSessionReplay.actionId).toBe(first.actionId);

    // Reusing key with different content across sessions must NOT overwrite the saved draft.
    await expect(
      engine.mcpServer.callTool(freshBinding, "echo_prepare_issue", {
        repository: "github.com/rodolphebarbanneau/echo",
        title: "Changed title",
        body: "Changed body",
        idempotencyKey: "draft-key-1",
      }),
    ).rejects.toThrow(/different request|Saved drafts cannot be overwritten/);

    // Duplicate content without key also returns existing open draft.
    const sameContent = (await engine.mcpServer.callTool(freshBinding, "echo_prepare_issue", {
      repository: "github.com/rodolphebarbanneau/echo",
      title: "Saved draft",
      body: "Original body",
    })) as { outcome: string; actionId: ActionId };
    expect(sameContent.outcome).toBe("already_prepared");
    expect(sameContent.actionId).toBe(first.actionId);

    // Protected against echo_update_action.
    await expect(
      engine.mcpServer.callTool(freshBinding, "echo_update_action", {
        actionId: first.actionId,
        summary: "Try overwrite",
      }),
    ).rejects.toThrow(/protected Action cannot be edited/);

    // Protected against side-chat clarification.
    await expect(
      engine.handleRpc(OPERATOR, ECHO_RPC_METHODS.actionsAskFirst, {
        mutationId: "mut_ask_1" as ClientMutationId,
        actionId: first.actionId,
        question: "Explain",
      }),
    ).rejects.toThrow(/cannot be sent to a side chat/);
  });

  it("confirms a published public issue URL, verifies anonymously, guards scopes, and blocks duplicates/reopen", async () => {
    const verifier: PublicGitHubIssueVerifier = async (_target, link) => {
      if (link.number === 404) return { status: "invalid", reason: "not_found" };
      if (link.number === 99) return { status: "invalid", reason: "pull_request" };
      if (link.number === 429) {
        return {
          status: "unverified",
          reason: "rate_limited",
          checkedAt: "2026-12-18T12:05:00.000Z" as IsoDateTime,
        };
      }
      return {
        status: "verified",
        url: link.url,
        number: link.number,
        state: "open",
        title: "Confirmed issue",
        verifiedAt: "2026-12-18T12:05:00.000Z" as IsoDateTime,
      };
    };

    const { engine } = createIssueDraftHarness(verifier);
    await engine.start();
    const space = engine.store.createSpace({ actor: "test", name: "Confirm Flow", color: "#456" });
    const binding = await issueBinding(engine, space.id);

    const prepared = (await engine.mcpServer.callTool(binding, "echo_prepare_issue", {
      repository: "github.com/rodolphebarbanneau/echo",
      title: "Signalement Alpha 20",
      body: "Impossible de vérifier le dépôt lors d’un verrou Git.",
      idempotencyKey: "fr-issue-1",
    })) as { actionId: ActionId };

    // French localization applied automatically from draft copy.
    const openAction = engine.store.actions.getAction(prepared.actionId)!;
    expect(openAction.ask).toContain("Vérifier le brouillon");

    // Read-only user cannot resolve/confirm.
    await expect(
      engine.handleRpc(READER_ONLY, ECHO_RPC_METHODS.actionsResolve, {
        mutationId: "mut_ro" as ClientMutationId,
        actionId: prepared.actionId,
        resolution: {
          optionId: ISSUE_DRAFT_OPTION_CONFIRM,
          note: "https://github.com/rodolphebarbanneau/echo/issues/101",
          locale: "fr",
        },
      }),
    ).rejects.toThrow(/orchestration:operate|scope|Missing/i);

    // Wrong repo URL rejected.
    await expect(
      engine.handleRpc(OPERATOR, ECHO_RPC_METHODS.actionsResolve, {
        mutationId: "mut_bad_repo" as ClientMutationId,
        actionId: prepared.actionId,
        resolution: {
          optionId: ISSUE_DRAFT_OPTION_CONFIRM,
          note: "https://github.com/other/repo/issues/101",
          locale: "fr",
        },
      }),
    ).rejects.toThrow(/URL publique de ticket GitHub valide/);

    // 404 rejected without closing Action.
    await expect(
      engine.handleRpc(OPERATOR, ECHO_RPC_METHODS.actionsResolve, {
        mutationId: "mut_404" as ClientMutationId,
        actionId: prepared.actionId,
        resolution: {
          optionId: ISSUE_DRAFT_OPTION_CONFIRM,
          note: "https://github.com/rodolphebarbanneau/echo/issues/404",
          locale: "fr",
        },
      }),
    ).rejects.toThrow(/n’a pas trouvé/);
    expect(engine.store.actions.getAction(prepared.actionId)?.status).toBe("open");

    // PR URL returned by GitHub rejected.
    await expect(
      engine.handleRpc(OPERATOR, ECHO_RPC_METHODS.actionsResolve, {
        mutationId: "mut_pr" as ClientMutationId,
        actionId: prepared.actionId,
        resolution: {
          optionId: ISSUE_DRAFT_OPTION_CONFIRM,
          note: "https://github.com/rodolphebarbanneau/echo/issues/99",
          locale: "en",
        },
      }),
    ).rejects.toThrow(/pull request/);

    // Valid issue URL verified anonymously!
    const confirmed = (await engine.handleRpc(OPERATOR, ECHO_RPC_METHODS.actionsResolve, {
      mutationId: "mut_ok" as ClientMutationId,
      actionId: prepared.actionId,
      resolution: {
        optionId: ISSUE_DRAFT_OPTION_CONFIRM,
        note: "https://github.com/rodolphebarbanneau/echo/issues/101",
        locale: "fr",
      },
    })) as Action;

    expect(confirmed.status).toBe("resolved");
    expect(confirmed.resolution?.note).toBe(
      "https://github.com/rodolphebarbanneau/echo/issues/101",
    );
    expect(confirmed.resolution?.rationale).toContain("Vérifié par lecture GitHub anonyme");
    expect(readIssuePublicationReceipt(confirmed)).toMatchObject({
      status: "confirmed",
      url: "https://github.com/rodolphebarbanneau/echo/issues/101",
      issueNumber: 101,
      verification: "verified",
      state: "open",
    });

    // echo_read_action exposes structured issuePublication receipt to the orchestrator.
    const readBack = (await engine.mcpServer.callTool(binding, "echo_read_action", {
      actionId: prepared.actionId,
    })) as { action: { issuePublication?: { verification: string; url: string } } };
    expect(readBack.action.issuePublication).toMatchObject({
      verification: "verified",
      url: "https://github.com/rodolphebarbanneau/echo/issues/101",
    });

    // Re-calling echo_prepare_issue for the same draft reports already_published (no duplicate!).
    const retryAfterPublish = (await engine.mcpServer.callTool(binding, "echo_prepare_issue", {
      repository: "github.com/rodolphebarbanneau/echo",
      title: "Signalement Alpha 20",
      body: "Impossible de vérifier le dépôt lors d’un verrou Git.",
      idempotencyKey: "brand-new-key",
    })) as { outcome: string; publishedIssueUrl: string; verification: string };
    expect(retryAfterPublish.outcome).toBe("already_published");
    expect(retryAfterPublish.publishedIssueUrl).toBe(
      "https://github.com/rodolphebarbanneau/echo/issues/101",
    );
    expect(retryAfterPublish.verification).toBe("verified");

    // Reopening a confirmed issue draft is blocked.
    await expect(
      engine.handleRpc(OPERATOR, ECHO_RPC_METHODS.actionsReopen, {
        mutationId: "mut_reopen" as ClientMutationId,
        actionId: prepared.actionId,
      }),
    ).rejects.toThrow(/issue draft decision is closed/);

    // Rate-limited verification still records user confirmation explicitly as unverified (no guessing).
    const secondDraft = (await engine.mcpServer.callTool(binding, "echo_prepare_issue", {
      repository: "github.com/rodolphebarbanneau/echo",
      title: "Second issue draft",
      body: "Testing rate-limited anonymous verification.",
    })) as { actionId: ActionId };
    const unverifiedConfirm = (await engine.handleRpc(OPERATOR, ECHO_RPC_METHODS.actionsResolve, {
      mutationId: "mut_429" as ClientMutationId,
      actionId: secondDraft.actionId,
      resolution: {
        optionId: ISSUE_DRAFT_OPTION_CONFIRM,
        note: "https://github.com/rodolphebarbanneau/echo/issues/429",
        locale: "en",
      },
    })) as Action;
    expect(readIssuePublicationReceipt(unverifiedConfirm)).toMatchObject({
      status: "confirmed",
      url: "https://github.com/rodolphebarbanneau/echo/issues/429",
      verification: "unverified",
      reason: "rate_limited",
    });

    // Dismissing a draft closes it cleanly and blocks overwrite on same key.
    const thirdDraft = (await engine.mcpServer.callTool(binding, "echo_prepare_issue", {
      repository: "github.com/rodolphebarbanneau/echo",
      title: "Third draft to cancel",
      body: "User decides not to post.",
      idempotencyKey: "cancel-key",
    })) as { actionId: ActionId };
    const cancelled = (await engine.handleRpc(OPERATOR, ECHO_RPC_METHODS.actionsResolve, {
      mutationId: "mut_dismiss" as ClientMutationId,
      actionId: thirdDraft.actionId,
      resolution: { optionId: ISSUE_DRAFT_OPTION_DISMISS, locale: "en" },
    })) as Action;
    expect(readIssuePublicationReceipt(cancelled)).toEqual({
      repository: "github.com/rodolphebarbanneau/echo",
      status: "dismissed",
    });
    const freshBindingAfterDismiss = await issueBinding(engine, space.id);
    const closedReplay = (await engine.mcpServer.callTool(
      freshBindingAfterDismiss,
      "echo_prepare_issue",
      {
        repository: "github.com/rodolphebarbanneau/echo",
        title: "Third draft to cancel",
        body: "User decides not to post.",
        idempotencyKey: "cancel-key",
      },
    )) as { outcome: string };
    expect(closedReplay.outcome).toBe("already_closed");
  });
});
