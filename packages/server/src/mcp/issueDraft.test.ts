// oxlint-disable effecttsgo/node-builtin-import -- Each test owns an isolated temporary workspace.
import * as Fs from "node:fs";
import { epochMillis, isoAt } from "../time.ts";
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
  type IssueReview,
  issueDeliveryLinks,
  type ClientMutationId,
  type EnvironmentId,
  type IsoDateTime,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@echo/contracts";
import type { GitHubIssues, RemoteIssue, IssueSnapshot } from "../engine/GitHubIssues.ts";
import { recordConversationText } from "../engine/conversationLocale.ts";
import { OrchestrationEngine } from "../api/OrchestrationEngine.ts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import type { EchoAuthenticatedUser, EchoHost, EchoProviderSession } from "../host/EchoHost.ts";
import { resolveIssueDraftAction } from "./issueDraftAction.ts";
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

function createIssueDraftHarness(
  verifyPublicGitHubIssue?: PublicGitHubIssueVerifier,
  githubIssues?: GitHubIssues,
  database?: string,
) {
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
    ...(githubIssues ? { githubIssues } : {}),
    ...(verifyPublicGitHubIssue ? { verifyPublicGitHubIssue } : {}),
    dbPath: database ?? ":memory:",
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
  options?: {
    readonly clarification?: boolean;
    readonly readUserLocale?: EchoProviderSession["readUserLocale"];
  },
) {
  const workspace = await engine.orchestratorThreads.ensureOrchestratorWorkspace(spaceId as never);
  const lease = engine.orchestratorThreads.issueProviderSession(workspace, {
    threadId: `thr_${spaceId ?? "root"}_${options?.clarification ? "chat" : "main"}` as ThreadId,
    providerInstanceId: "test",
    providerSessionId: "session",
    clarification: options?.clarification ?? false,
    ...(options?.readUserLocale && { readUserLocale: options.readUserLocale }),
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
    recordConversationText(
      engine.store,
      space.id,
      "Veuillez préparer ce signalement pour moi dans la conversation.",
    );
    const binding = await issueBinding(engine, space.id);

    const prepared = (await engine.mcpServer.callTool(binding, "echo_prepare_issue", {
      repository: "github.com/rodolphebarbanneau/echo",
      title: "Signalement Alpha 20",
      body: "Impossible de vérifier le dépôt lors d’un verrou Git.",
      idempotencyKey: "fr-issue-1",
    })) as { actionId: ActionId };

    // The conversation determines the decision language, independently of the public copy.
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

    // Anonymous verification establishes existence only. Retain the manual evidence on replay.
    const retryAfterPublish = (await engine.mcpServer.callTool(binding, "echo_prepare_issue", {
      repository: "github.com/rodolphebarbanneau/echo",
      title: "Signalement Alpha 20",
      body: "Impossible de vérifier le dépôt lors d’un verrou Git.",
      idempotencyKey: "brand-new-key",
    })) as { outcome: string; publishedIssueUrl: string; verification: string };
    expect(retryAfterPublish).toMatchObject({
      outcome: "already_recorded",
      posted: null,
      evidence: "user_confirmation",
    });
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

async function deliveryFixture(database?: string) {
  const remote: RemoteIssue[] = [];
  const posts: string[] = [];
  const faults = new Map<string, string>();
  const snapshot: IssueSnapshot = {
    account: "alice",
    destination: "10",
    issues: remote,
    problem: null,
  };
  const git: GitHubIssues = {
    async inspect() {
      return { ...snapshot, issues: [...remote] };
    },
    async post(repo, binding, text, current) {
      if (!current()) return { kind: "rejected", reason: "changed" };
      posts.push(text.title);
      const fault = faults.get(text.title);
      if (fault === "denied") return { kind: "rejected", reason: "permission" };
      const url = repo.issuesUrl + "/" + (remote.length + 1);
      remote.push({ url, title: text.title, body: text.body, author: "alice" });
      if (fault === "timeout") throw new Error("accepted with lost reply");
      return { kind: "accepted", reference: url };
    },
    async read(_, url) {
      const value = remote.find((i) => i.url === url);
      return value && faults.get(value.title) !== "timeout" ? value : null;
    },
  };
  const resolver: PublicGitHubIssueVerifier = async (_repo, link) => ({
    status: "unverified",
    url: link.url,
    checkedAt: isoAt(epochMillis()),
    reason: "rate_limited",
  });
  const { engine, executed } = createIssueDraftHarness(resolver, git, database);
  await engine.start();
  const space = engine.store.createSpace({ actor: "test", name: "QA", color: "#123" });
  const binding = await issueBinding(engine, space.id);
  const text = (n: number) => ({
    title: "Problem " + n,
    body: "The project cannot open when the worker is disconnected. Case " + n,
  });
  const prepare = async (n: number, count = 1) => {
    const reply = (await engine.mcpServer.callTool(binding, "echo_prepare_issue", {
      repository: "github.com/example/sample",
      ...text(n),
      additionalDrafts: Array.from({ length: count - 1 }, (_, i) => text(n + 1 + i)),
    })) as { actionId: ActionId };
    return reply.actionId;
  };
  const review = (actionId: ActionId, related = false) =>
    engine.handleRpc(OPERATOR, ECHO_RPC_METHODS.actionsIssueReview, {
      actionId,
      related,
    }) as Promise<IssueReview>;
  let mutation = 0;
  const submit = (id: ActionId, review: IssueReview, related = false) =>
    engine.handleRpc(OPERATOR, ECHO_RPC_METHODS.actionsIssueSubmit, {
      mutationId: "test" + ++mutation,
      actionId: id,
      related,
      locale: "fr",
      selection: review.items.map(({ actionId, index, approval, match }) => ({
        actionId,
        index,
        approval,
        operation: match ? "match" : "publish",
        ...(match ? { url: match } : {}),
      })),
    }) as Promise<IssueReview>;
  return {
    remote,
    posts,
    engine,
    space,
    executed,
    review,
    submit,
    prepare,
    text,
    faults,
    snapshot,
    git,
    binding,
  };
}

describe("approved publication and reconciliation", () => {
  it("preserves an accepted reference through manual confirmation and rechecks it after lookup", async () => {
    const h = await deliveryFixture();
    const id = await h.prepare(1);
    const other = await h.prepare(2);
    const original = "https://github.com/example/sample/issues/1";
    const wrong = "https://github.com/example/sample/issues/2";
    h.git.read = async () => null;
    // Independent reviews can publish while the manual URL is being checked.
    const manual = (url: string, mutationId: string) =>
      h.engine.handleRpc(OPERATOR, ECHO_RPC_METHODS.actionsResolve, {
        actionId: id,
        mutationId,
        resolution: { optionId: ISSUE_DRAFT_OPTION_CONFIRM, note: url, locale: "en" },
      });
    await expect(
      resolveIssueDraftAction(
        {
          store: h.engine.store,
          wakeDispatcher: h.engine.wakeDispatcher,
          metrics: h.engine.metrics,
          async verifyPublicGitHubIssue() {
            await h.submit(id, await h.review(id));
            return { status: "unverified", reason: "timeout", checkedAt: isoAt(epochMillis()) };
          },
        },
        {
          action: h.engine.store.actions.getAction(other)!,
          actor: "user:test",
          method: ECHO_RPC_METHODS.actionsResolve,
          payload: {},
          resolution: { optionId: ISSUE_DRAFT_OPTION_CONFIRM, note: original, locale: "en" },
          saveRuleText: "",
        },
      ),
    ).rejects.toThrow(/pending GitHub submission/);
    expect(h.engine.store.actions.getAction(other)?.status).toBe("open");
    await expect(manual(wrong, "wrong-url")).rejects.toThrow(/pending GitHub submission/);
    expect(h.engine.store.actions.getAction(id)?.status).toBe("open");
    await manual(original, "same-url");
    const issueProgress = {
      manual: [{ index: 0, url: original }],
      verified: [],
      remaining: [],
      uncertain: [{ index: 0, attempts: 1, url: original }],
    };
    expect(
      await h.engine.mcpServer.callTool(h.binding, "echo_read_action", { actionId: id }),
    ).toMatchObject({ action: { status: "resolved", issueProgress } });
    const replay = await h.engine.mcpServer.callTool(h.binding, "echo_prepare_issue", {
      repository: "github.com/example/sample",
      ...h.text(1),
      idempotencyKey: "after-manual",
    });
    expect(replay).toMatchObject({
      outcome: "already_recorded",
      posted: null,
      reason: expect.stringContaining("uncertain"),
      issueProgress,
    });
    expect(h.posts).toEqual(["Problem 1"]);
  });
  it("retains a timed-out attempt separately from a manual link in a batch", async () => {
    const h = await deliveryFixture();
    const id = await h.prepare(1, 2);
    h.faults.set("Problem 1", "timeout");
    const review = await h.review(id);
    await h.submit(id, { ...review, items: review.items.slice(0, 1) });
    const url = "https://github.com/example/sample/issues/1";
    await h.engine.handleRpc(OPERATOR, ECHO_RPC_METHODS.actionsResolve, {
      actionId: id,
      mutationId: "manual-timeout",
      resolution: { optionId: ISSUE_DRAFT_OPTION_CONFIRM, note: url, answers: { index: "0" } },
    });
    const replay = await h.engine.mcpServer.callTool(h.binding, "echo_prepare_issue", {
      repository: "github.com/example/sample",
      ...h.text(1),
      additionalDrafts: [h.text(2)],
    });
    expect(replay).toMatchObject({
      outcome: "partially_recorded",
      posted: null,
      issueProgress: {
        manual: [{ index: 0, url }],
        verified: [],
        remaining: [{ index: 1, status: "review" }],
        uncertain: [{ index: 0, attempts: 1, url: null }],
      },
    });
  });
  it("commits the completion wake with the receipt and reconciles a failed commit without a second post", async () => {
    const h = await deliveryFixture();
    const id = await h.prepare(1);
    const db = h.engine.store.database.db;
    db.exec(`CREATE TEMP TRIGGER fail_completion BEFORE INSERT ON pending_wake
      BEGIN SELECT RAISE(ABORT, 'wake interrupted'); END`);
    await expect(h.submit(id, await h.review(id))).rejects.toThrow(/wake interrupted/);
    db.exec("DROP TRIGGER fail_completion");
    expect(h.engine.store.actions.getAction(id)?.status).toBe("open");
    expect((await h.review(id)).items[0]).toMatchObject({
      status: "unknown",
      url: "https://github.com/example/sample/issues/1",
    });
    await h.submit(id, await h.review(id));
    expect(h.posts).toEqual(["Problem 1"]);
    expect(h.engine.store.actions.getAction(id)?.status).toBe("resolved");
    expect(h.engine.store.pendingWakes().filter((w) => w.reason.includes(id))).toHaveLength(1);
  });
  it("binds prior confirmed language, a lost reply and the other independent failures across a real restart", async () => {
    const directory = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-publication-"));
    const database = Path.join(directory, "state.db");
    const h = await deliveryFixture(database);
    recordConversationText(
      h.engine.store,
      h.space.id,
      "Peux-tu préparer les tickets nécessaires et vérifier le dépôt ?",
    );
    const id = await h.prepare(1, 7);
    h.faults.set("Problem 6", "timeout");
    h.faults.set("Problem 7", "denied");
    const readProgress = () =>
      h.engine.mcpServer.callTool(h.binding, "echo_read_action", { actionId: id });
    expect(await readProgress()).toMatchObject({
      action: { issueProgress: { total: 7, reviewGroups: [[0, 1, 2, 3, 4, 5, 6]] } },
    });
    const pending = await h.submit(id, await h.review(id));
    expect(await readProgress()).toMatchObject({
      action: {
        issueProgress: {
          remaining: [
            { index: 5, status: "unknown", attempts: 1 },
            { index: 6, status: "failed", attempts: 1 },
          ],
        },
      },
    });
    expect(pending.items.slice(5).map((i) => i.status)).toEqual(["unknown", "failed"]);
    h.engine.stop();
    h.faults.clear();
    const restarted = createIssueDraftHarness(undefined, h.git, database).engine;
    try {
      await restarted.start();
      const binding = await issueBinding(restarted, h.space.id);
      const extra = (await restarted.mcpServer.callTool(binding, "echo_prepare_issue", {
        repository: "github.com/example/sample",
        ...h.text(9),
      })) as { actionId: ActionId };
      expect(restarted.store.actions.getAction(extra.actionId)?.conversationLocale).toBe("fr");
      expect(
        await restarted.handleRpc(READER_ONLY, ECHO_RPC_METHODS.actionsIssueAttempts, {
          actionId: id,
        }),
      ).toEqual([{ index: 5, url: null }]);
      const fresh = (await restarted.handleRpc(OPERATOR, ECHO_RPC_METHODS.actionsIssueReview, {
        actionId: id,
      })) as IssueReview;
      const result = (await restarted.handleRpc(OPERATOR, ECHO_RPC_METHODS.actionsIssueSubmit, {
        actionId: id,
        mutationId: "after-restart",
        selection: fresh.items.slice(5).map((r) => ({
          actionId: id,
          index: r.index,
          approval: r.approval,
          operation: r.match ? "match" : "publish",
        })),
      })) as IssueReview;
      expect(result.items.every((i) => i.status === "verified")).toBe(true);
      expect(h.posts.filter((p) => p === "Problem 6")).toHaveLength(1);
      expect(h.posts.filter((p) => p === "Problem 7")).toHaveLength(2);
      expect(restarted.store.actions.getAction(id)?.resolution?.locale).toBe("fr");
      expect(restarted.store.actions.getAction(extra.actionId)?.status).toBe("open");
    } finally {
      restarted.stop();
      Fs.rmSync(directory, { recursive: true, force: true });
    }
  });
  it("deduplicates intersecting bundles and blocks unresolved writes even when a new key and incomplete list hide a post", async () => {
    const h = await deliveryFixture();
    const x = await h.prepare(1);
    const xy = await h.prepare(1, 2);
    h.faults.set("Problem 1", "timeout");
    const first = await h.submit(x, await h.review(x, true), true);
    expect(h.posts).toEqual(["Problem 1", "Problem 2"]);
    expect(first.items.map((i) => i.status)).toEqual(["unknown", "blocked", "verified"]);
    h.remote.length = 0;
    h.snapshot.problem = "incomplete";
    expect((await h.review(xy)).items[0]?.detail).toBe("overlap");
    await h.submit(xy, await h.review(xy));
    expect(h.posts).toHaveLength(2);
  });
  it("distinguishes a manually recorded URL and verifies only the other step", async () => {
    const h = await deliveryFixture();
    const id = await h.prepare(1, 2);
    await h.engine.handleRpc(OPERATOR, ECHO_RPC_METHODS.actionsResolve, {
      actionId: id,
      mutationId: "manual",
      resolution: {
        optionId: ISSUE_DRAFT_OPTION_CONFIRM,
        note: "https://github.com/example/sample/issues/123",
        answers: { index: "0" },
        locale: "fr",
      },
    });
    const result = await h.submit(id, await h.review(id));
    expect(result.items.map((i) => i.status)).toEqual(["recorded", "verified"]);
    expect(h.posts).toEqual(["Problem 2"]);
    expect(h.engine.store.actions.getAction(id)?.resolution?.rationale).toContain("manuellement");
    const fresh = await h.engine.mcpServer.callTool(h.binding, "echo_prepare_issue", {
      repository: "github.com/example/sample",
      ...h.text(2),
      idempotencyKey: "different",
    });
    expect(fresh).toMatchObject({
      actionId: id,
      posted: null,
      verified: [{ index: 1 }],
      manual: [{ index: 0 }],
    });
  });
  it("rejects ambiguous identical results and permits a retry only on a fresh failure receipt", async () => {
    const h = await deliveryFixture();
    const id = await h.prepare(1, 2);
    for (const n of [1, 2])
      h.remote.push({
        ...h.text(1),
        author: "alice",
        url: "https://github.com/example/sample/issues/" + n,
      });
    h.faults.set("Problem 2", "denied");
    const first = await h.review(id);
    const failed = await h.submit(id, first);
    expect(failed.items[0]?.detail).toBe("duplicate");
    expect(failed.items[1]?.status).toBe("failed");
    h.faults.clear();
    await h.submit(id, first);
    expect(h.posts).toEqual(["Problem 2"]);
    const done = await h.submit(id, failed);
    expect(done.items[1]?.status).toBe("verified");
    expect(h.posts).toEqual(["Problem 2", "Problem 2"]);
  });

  it("binds a batch to one account and one review, rejects changed account and preserves unselected items", async () => {
    const h = await deliveryFixture();
    const id = await h.prepare(1, 7);
    expect(h.engine.store.actions.listActions({ spaceId: h.space.id })).toHaveLength(1);
    const review = await h.review(id);
    expect(review.items).toHaveLength(7);
    expect(h.posts).toHaveLength(0);
    h.snapshot.account = "other";
    expect((await h.submit(id, review)).items.every((i) => i.status === "changed")).toBe(true);
    expect(h.posts).toHaveLength(0);
    h.snapshot.account = "alice";
    await h.submit(id, { ...review, items: review.items.slice(1, 3) });
    expect(h.posts).toEqual(["Problem 2", "Problem 3"]);
    expect(h.engine.store.actions.getAction(id)?.status).toBe("open");
    expect(issueDeliveryLinks(h.engine.store.actions.getAction(id)!)).toHaveLength(2);
    expect(h.executed).toEqual([]);
    await expect(
      h.engine.handleRpc(READER_ONLY, ECHO_RPC_METHODS.actionsIssueReview, {
        actionId: id,
        related: false,
      }),
    ).rejects.toThrow();
  });
  it("never resends an accepted issue and retries only a rejected issue after readback", async () => {
    const h = await deliveryFixture();
    const id = await h.prepare(1, 7);
    h.faults.set("Problem 6", "timeout");
    h.faults.set("Problem 7", "denied");
    const result = await h.submit(id, await h.review(id));
    expect(result.items.map((i) => i.status)).toEqual([
      ...Array(5).fill("verified"),
      "unknown",
      "failed",
    ]);
    h.faults.clear();
    const fresh = await h.review(id);
    const final = await h.submit(id, { ...fresh, items: fresh.items.slice(5) });
    expect(final.items.every((i) => i.status === "verified")).toBe(true);
    expect(h.posts.filter((s) => s === "Problem 6")).toHaveLength(1);
    expect(h.posts.filter((s) => s === "Problem 7")).toHaveLength(2);
    expect(h.engine.store.actions.getAction(id)?.status).toBe("resolved");
  });
  it("matches external work across old pending and snoozed reviews only for the same account and content", async () => {
    const h = await deliveryFixture();
    const a = await h.prepare(1);
    const b = await h.prepare(2);
    const c = await h.prepare(3);
    await h.engine.handleRpc(OPERATOR, ECHO_RPC_METHODS.actionsSnooze, {
      mutationId: "later",
      actionId: b,
      snoozedUntil: isoAt(epochMillis() + 3600000),
    });
    for (const n of [1, 2, 3])
      h.remote.push({
        ...h.text(n),
        url: "https://github.com/example/sample/issues/" + n,
        author: n === 3 ? "bob" : "alice",
      });
    const review = await h.review(a, true);
    const items = review.items.filter((i) => i.match);
    expect(items).toHaveLength(2);
    await h.submit(a, { ...review, items }, true);
    const wakes = h.engine.store.pendingWakes().filter((w) => w.reason.includes(a));
    expect(wakes).toHaveLength(1);
    expect(wakes[0]?.reason).toContain(b);
    expect(wakes[0]?.reason).not.toContain(c);
    for (const id of [a, b])
      expect(h.engine.store.actions.getAction(id)).toMatchObject({
        resolvedBy: "external",
        status: "resolved",
        snoozedUntil: null,
      });
    expect(h.engine.store.actions.getAction(c)?.status).toBe("open");
    expect(h.posts).toEqual([]);
  });
  it("prefers the native user turn to an earlier starter and pins the manual URL receipt", async () => {
    const h = await deliveryFixture();
    recordConversationText(
      h.engine.store,
      h.space.id,
      "Please review the project and report the issue.",
    );
    const turns: RunId[] = [];
    const binding = await issueBinding(h.engine, h.space.id, {
      readUserLocale: async (runId) => {
        turns.push(runId);
        return "fr";
      },
    });
    const { actionId } = (await h.engine.mcpServer.callTool(binding, "echo_prepare_issue", {
      repository: "github.com/example/sample",
      ...h.text(1),
    })) as { actionId: ActionId };
    expect(turns).toEqual(["run_active"]);
    const action = h.engine.store.actions.getAction(actionId)!;
    expect(action.conversationLocale).toBe("fr");
    expect(action.ask).toContain("Vérifier le brouillon");
    expect(action.options[1]?.label).toBe("Ne pas publier");
    expect(readIssueDraft(action)).toMatchObject(h.text(1));
    const url = "https://github.com/example/sample/issues/42";
    const saved = (await h.engine.handleRpc(OPERATOR, ECHO_RPC_METHODS.actionsResolve, {
      actionId,
      mutationId: "native-confirmation",
      resolution: { optionId: ISSUE_DRAFT_OPTION_CONFIRM, note: url, locale: "en" },
    })) as Action;
    expect(saved.resolution?.locale).toBe("fr");
    expect(saved.resolution?.rationale).toContain("Lien confirmé par l’utilisateur");
    expect(readIssuePublicationReceipt(saved)).toMatchObject({ url, verification: "unverified" });
  });

  it("never infers conversation language from issue text, and keeps French in an English public report", async () => {
    const h = await deliveryFixture();
    const first = await h.prepare(1);
    expect(h.engine.store.actions.getAction(first)?.conversationLocale).toBeUndefined();
    recordConversationText(
      h.engine.store,
      h.space.id,
      "Peux-tu vérifier les dernières versions du projet et préparer le signalement ?",
    );
    const id = await h.prepare(2);
    const action = h.engine.store.actions.getAction(id)!;
    expect(action.conversationLocale).toBe("fr");
    expect(readIssueDraft(action)?.body).toBe(h.text(2).body);
    await h.engine.handleRpc(OPERATOR, ECHO_RPC_METHODS.actionsResolve, {
      actionId: id,
      mutationId: "cancel",
      resolution: { optionId: "dismiss", locale: "en" },
    });
    expect(h.engine.store.actions.getAction(id)?.resolution?.locale).toBe("fr");
  });
});
