import { describe, expect, it } from "vite-plus/test";
import type { EnvironmentId, RunId, ThreadId } from "@echo/contracts";
import {
  captureWorkerRuns,
  extractPendingRequestDetail,
  nativeThreadDigest,
  nativeThreadShell,
  resolveRequestResponse,
  workerRunSelection,
} from "./nativeProjection.ts";

const threadId = "work" as ThreadId;
const environmentId = "worker" as EnvironmentId;
const identity = { threadId, environmentId, projectId: null };
const query = { threadId, through: "c" as RunId, after: null };

describe("Native worker projection", () => {
  it("distinguishes unverified PR links from known states across repositories", () => {
    const projection = {
      thread: {
        id: threadId,
        pullRequests: [
          { number: 2, url: "https://example.org/a/2", snapshot: null },
          { number: 2, url: "https://example.org/b/2", snapshot: { state: "merged" } },
          { number: 3, snapshot: { state: "unrecognized" } },
          { number: 4, state: "open" },
          { number: 5, source: "stack-dismissed", snapshot: { state: "closed" } },
        ],
        linkedPullRequest: { number: 6, url: "https://example.org/a/6" },
        branchPullRequest: { number: 6, url: "https://example.org/a/6", state: "closed" },
      },
    };
    expect(nativeThreadDigest(environmentId, threadId, projection, 100).pullRequests).toMatchObject(
      [
        { number: 2, state: "unknown" },
        { number: 2, state: "merged" },
        { number: 3, state: "unknown" },
        { number: 4, state: "open" },
        { number: 6, state: "closed" },
      ],
    );
  });

  it("keeps a dismissed PR out of branch and legacy links without hiding other repositories", () => {
    const url = "https://forge.example/team/repo/pull/7";
    const link = { number: 7, host: "FORGE.EXAMPLE", repository: "Team/Repo", url };
    const fallback = { number: 7, repository: "team/repo", url };
    const thread = {
      id: threadId,
      pullRequests: [
        { ...link, source: "stack-dismissed", url: url + "#comment" },
        { ...link, repository: "team/other", url: "https://forge.example/team/other/pull/7" },
        { ...link, host: "other.example", url: "https://other.example/team/repo/pull/7" },
      ],
      linkedPullRequest: fallback,
      branchPullRequest: { ...fallback, url: url + "/files" },
    };
    expect(nativeThreadDigest(environmentId, threadId, { thread }, 100).pullRequests).toMatchObject(
      [
        { url: "https://forge.example/team/other/pull/7" },
        { url: "https://other.example/team/repo/pull/7" },
      ],
    );
  });

  it("keeps one verified snapshot for alternate PR URLs and preserves distinct ports", () => {
    const url = "https://forge.example:8443/team/repo/pull/7";
    const link = { number: 7, repository: "team/repo", url };
    const thread = {
      id: threadId,
      pullRequests: [
        {
          ...link,
          host: "forge.example",
          url: url + "#comment",
          snapshot: { state: "merged", title: "Landed" },
        },
      ],
      linkedPullRequest: link,
      branchPullRequest: { ...link, url: "https://forge.example/team/repo/pull/7" },
    };
    expect(nativeThreadDigest(environmentId, threadId, { thread }, 100).pullRequests).toMatchObject(
      [
        { state: "merged", title: "Landed" },
        { state: "unknown", url: "https://forge.example/team/repo/pull/7" },
      ],
    );
  });

  it("uses only the selected run and redacts before paging or persistence", () => {
    const projection = {
      thread: { id: threadId },
      runs: [
        { id: "c", ordinal: 3, status: "completed" },
        { id: "b", ordinal: 2, status: "failed" },
        { id: "a", ordinal: 1, status: "completed" },
      ],
      turnItems: [
        { type: "assistant_message", runId: "a", text: "hello" },
        { type: "assistant_message", runId: "b", phase: "commentary", text: "not yet" },
        { type: "assistant_message", runId: "b", text: "sibling", threadId: "other" },
        {
          type: "assistant_message",
          runId: "c",
          text: "token=abcdef " + "x".repeat(25_000) + " ok",
        },
      ],
      checkpoints: [{ runId: "a", files: [{ path: "other.txt" }] }],
    };
    const selection = workerRunSelection(query, projection);
    expect(selection.incomplete).toBe(false);
    const captures = captureWorkerRuns(query, selection.runs, projection);
    expect(captures).toMatchObject([
      { runId: "a", latestReply: "hello" },
      { runId: "b", latestReply: "", resultDigest: null },
      { runId: "c", replyTruncated: true },
    ]);
    expect(captures[2]?.latestReply).toHaveLength(16_000);
    expect(captures[2]?.latestReply).not.toContain("…");
    expect(captures[2]?.captureState).toBe("truncated");
    expect(JSON.stringify(captures)).not.toContain("abcdef");
    const read = (offset: number) =>
      nativeThreadDigest(environmentId, threadId, projection, 7, query.through, offset);
    expect(read(0).latestReply + read(7).latestReply).toBe("token=[redacte");
    expect(read(7).changedFiles).toEqual([]);
    expect(() =>
      nativeThreadDigest(environmentId, threadId, projection, 7, "unknown" as RunId),
    ).toThrow(/unavailable/);
  });

  it("keeps typed submitted data separate from final prose, including on failure", () => {
    const run = {
      id: "c",
      ordinal: 3,
      status: "failed",
      error: { message: "timeout token=abc" },
      output: { value: { version: 1, summary: "Completed", secret: "abc", detail: "token=abc" } },
    };
    const items = [
      { id: "wrong", runId: "a", text: "sibling", type: "assistant_message" },
      {
        id: "comment",
        runId: "c",
        phase: "commentary",
        text: "internal",
        type: "assistant_message",
      },
      { id: "stream", runId: "c", streaming: true, text: "partial", type: "assistant_message" },
      {
        id: "async",
        runId: "c",
        delivery: "async",
        text: "side update",
        type: "assistant_message",
      },
    ];
    const projection = {
      turnItems: items,
      messages: [
        { role: "assistant", runId: "c", streaming: true, text: "unfinished" },
        { role: "assistant", runId: "c", phase: "commentary", text: "thinking" },
        { role: "tool", runId: "c", text: "not a reply" },
      ],
    };
    const absent = captureWorkerRuns(query, [run], projection)[0]!;
    expect(absent).toMatchObject({
      captureState: "missing",
      latestReply: "",
      status: "failed",
      resultDigest: null,
      failure: "timeout token=[redacted]",
      nativeOutput: {
        version: 1,
        summary: "Completed",
        secret: "[redacted]",
        detail: "token=[redacted]",
      },
    });
    expect(JSON.stringify(absent)).not.toContain("abc");
    const capture = (text: string) =>
      captureWorkerRuns(query, [run], {
        turnItems: [
          ...items,
          { id: "final", runId: "c", phase: "final_answer", text, type: "assistant_message" },
        ],
      })[0]!;
    expect(capture("")).toMatchObject({ captureState: "empty", latestReply: "" });
    expect(capture("What should we do?")).toMatchObject({
      captureState: "complete",
      latestReply: "What should we do?",
    });
    expect(capture("")).not.toHaveProperty("sourceDigest", absent.sourceDigest);
  });

  it("retrieves a redacted exact-run middle range without making a spliced document", () => {
    const text =
      "a".repeat(15_999) + "🌳".repeat(45) + 'Which "session" duration?' + "z".repeat(18_000);
    const runs = [{ id: "c", ordinal: 3, status: "completed" }];
    const projection = {
      thread: { id: threadId },
      runs,
      turnItems: [{ type: "assistant_message", runId: "c", text }],
    };
    const [capture] = captureWorkerRuns(query, runs, projection);
    expect(capture?.latestReply).toBe("a".repeat(15_999));
    expect(capture).toMatchObject({ totalChars: text.length, captureState: "truncated" });
    const range = nativeThreadDigest(
      environmentId,
      threadId,
      projection,
      128,
      query.through,
      capture?.latestReply.length,
    );
    expect(range.latestReply).toContain('Which "session" duration?');
  });

  it("drains missed executions in order and detects gaps in bounded snapshots", () => {
    const runs = Array.from({ length: 32 }, (_, i) => ({
      ordinal: i + 1,
      id: String(i + 1),
      status: "completed",
    }));
    const after = { runId: "3" as RunId, ordinal: 3, resultDigest: "prior" };
    const range = { ...query, through: "32" as RunId, after };
    expect(workerRunSelection(range, { runs: runs.slice(10) }).incomplete).toBe(true);
    const first = workerRunSelection(range, { runs });
    expect(first.runs).toEqual(runs.slice(3, 23));
    const second = workerRunSelection(
      { ...range, after: { ...after, runId: "23" as RunId, ordinal: 23 } },
      { runs },
    );
    expect(second.runs).toEqual(runs.slice(23));
    const cursorWithoutOrdinal = {
      ...range,
      after: { ...after, ordinal: null, resultDigest: null },
    };
    expect(workerRunSelection(cursorWithoutOrdinal, { runs }).runs[0]).toEqual(runs[2]);
  });

  it("preserves concurrent requests, feedback and subagent provenance without projecting secrets", async () => {
    const shell = {
      pendingRuntimeRequest: { id: "a" },
      lineage: { relationshipToParent: "subagent", parentThreadId: "main" },
    };
    const result = await nativeThreadShell(identity, shell, async () => ({
      runs: [{ id: "c", status: "waiting" }],
      runtimeRequests: [
        {
          id: "a",
          status: "pending",
          kind: "command",
          responseCapability: { supportsFeedback: true },
        },
        { id: "b", status: "pending", kind: "user_input" },
      ],
      subagents: [{ id: "node" }],
      turnItems: [
        {
          type: "approval_request",
          requestId: "a",
          nodeId: "node",
          runId: "c",
          command: "pnpm check",
        },
        {
          type: "user_input_request",
          requestId: "b",
          runId: "c",
          questions: [{ invalid: "unsupported" }],
        },
        {
          type: "secret_request",
          id: "private",
          runId: "c",
          status: "waiting",
          prompt: "sensitive",
        },
      ],
    }));
    expect(result.parentThreadId).toBe("main");
    expect(result.pendingRequestsComplete).toBe(true);
    expect(result.pendingRequests).toMatchObject([
      {
        requestId: "a",
        runId: "c",
        command: "pnpm check",
        subagentId: "node",
        supportsFeedback: true,
      },
      { requestId: "b", nativeOnly: true },
      { requestId: "private", userOnly: true },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/sensitive|unsupported/);
    const partial = await nativeThreadShell(identity, shell, () =>
      Promise.reject(new Error("offline")),
    );
    expect(partial.pendingRequestsComplete).toBe(false);
    expect(partial.pendingRequests).toMatchObject([
      { requestId: "a", incomplete: true, nativeOnly: true },
    ]);
  });

  it("follows T3 awaited background semantics and projects only the required intervention", async () => {
    const read = (task: Record<string, unknown>) =>
      nativeThreadShell(
        identity,
        { pendingRuntimeRequest: null, pendingBackgroundTasks: [task] },
        async () => ({}),
      );
    const task = { kind: "command", taskId: "build", runId: "c" };
    expect((await read(task)).hasPendingWork).toBe(false);
    expect((await read({ ...task, awaited: true })).hasPendingWork).toBe(true);
    const blocked = await read({ ...task, needsUserAction: true, detail: "private" });
    expect(blocked.pendingRequests).toMatchObject([
      { requestId: "background:build:c", nativeOnly: true, backgroundTask: true },
    ]);
    expect(JSON.stringify(blocked)).not.toContain("private");
  });

  it("keeps an unmarked private field and all sibling answers on the native worker", async () => {
    const option = { label: "West", description: "Western region" };
    const question = {
      id: "region",
      header: "Region",
      question: "Choose a region",
      options: [option],
    };
    const summary = {
      id: "auth",
      kind: "user_input",
      status: "pending",
      responseCapability: { supportsFeedback: true },
    };
    for (const extra of [
      { question: "What is your OTP?" },
      { header: "Which API key should I use?" },
      { options: [{ ...option, label: "Which API key should I use?" }] },
      { options: [{ ...option, description: "What is your OTP?" }] },
      { options: [{ ...option, value: "password=not-for-echo" }] },
      { initialAnswer: "token=not-for-echo" },
    ]) {
      const projection = {
        runtimeRequests: [summary],
        turnItems: [
          {
            type: "user_input_request",
            requestId: "auth",
            runId: "c",
            questions: [
              { ...question, id: "sibling", initialAnswer: "private sibling" },
              { ...question, ...extra },
            ],
          },
        ],
      };
      const result = await nativeThreadShell(
        identity,
        { pendingRuntimeRequest: summary },
        async () => projection,
      );
      expect(result.pendingRequestsComplete).toBe(true);
      expect(result.pendingRequests).toMatchObject([
        {
          requestId: "auth",
          runId: "c",
          userOnly: true,
          nativeOnly: true,
          supportsFeedback: false,
          detail: "",
        },
      ]);
      expect(JSON.stringify(result)).not.toMatch(/sibling|region|West|OTP|API key|not-for-echo/i);
    }
    await expect(
      resolveRequestResponse(
        {
          kind: "answer_request",
          environmentId,
          threadId,
          requestId: "auth",
          source: "t3_request",
          text: "West",
        },
        async () => ({
          turnItems: [
            {
              type: "user_input_request",
              requestId: "auth",
              questions: [{ ...question, question: "What is your OTP?" }],
            },
          ],
        }),
      ),
    ).rejects.toThrow(/worker thread/);
  });

  it("suppresses private approvals, shell summaries and background prompts from stock workers", async () => {
    const summary = { id: "auth", kind: "command", status: "pending" };
    const approval = {
      type: "approval_request",
      requestId: "auth",
      command: "private-operation",
      prompt: "Confirm operation",
      options: [
        { decision: "accept", label: "Grant", warning: "What is your OTP?" },
        { decision: "decline", label: "Decline" },
      ],
    };
    for (const privateSummary of [false, true]) {
      const shell = {
        pendingRuntimeRequest: privateSummary
          ? { ...summary, title: "Which API key should I use?" }
          : summary,
        pendingBackgroundTasks: [
          { taskId: "setup", needsUserAction: true, description: "What is your OTP?" },
        ],
      };
      const result = await nativeThreadShell(identity, shell, async () => ({
        runtimeRequests: [summary],
        turnItems: [privateSummary ? { ...approval, options: [] } : approval],
      }));
      expect(result.pendingRequests).toMatchObject([
        { requestId: "auth", userOnly: true, supportsFeedback: false, detail: "" },
        { userOnly: true, backgroundTask: true, title: "Complete a background step in T3" },
      ]);
      expect(JSON.stringify(result)).not.toMatch(/operation|OTP|API key|Grant/i);
    }
    expect(
      extractPendingRequestDetail("Worker", false, summary, undefined, "What is your OTP?"),
    ).toMatchObject({ userOnly: true, nativeOnly: true, detail: "" });
  });
});
