import { describe, expect, it } from "vite-plus/test";
import type { EnvironmentId, RunId, ThreadId } from "@echo/contracts";
import {
  captureWorkerRuns,
  extractPendingRequestDetail,
  nativeRequestTarget,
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
  it("checks held queues after a stop without probing ordinary completed histories", async () => {
    const requested = "2026-01-01T10:00:00.000Z";
    const probe = async (status: string, latestUserMessageAt: string | null) =>
      (
        await nativeThreadShell(
          identity,
          { status, latestRunRequestedAt: requested, latestUserMessageAt },
          async () => ({}),
        )
      ).mayHaveHeldRuns;
    expect(await probe("idle", null)).toBe(false);
    expect(await probe("idle", requested)).toBe(true);
    expect(await probe("interrupted", requested)).toBe(true);
    expect(await probe("completed", requested)).toBe(false);
    expect(await probe("completed", "2026-01-01T10:01:00.000Z")).toBe(true);
  });

  it("preserves native permission durations and never broadens an unsupported approval", async () => {
    const choices = ["cancel", "decline", "acceptForSession", "acceptAlways", "accept"];
    const pending = async (ids: string[]) =>
      (
        await nativeThreadShell(
          identity,
          { pendingRuntimeRequest: { id: "permit" } },
          async () => ({
            runs: [{ id: "r", status: "waiting" }],
            runtimeRequests: [
              {
                id: "permit",
                status: "pending",
                kind: "mcp-elicitation",
                responseCapability: { type: "live" },
              },
            ],
            turnItems: [
              {
                type: "approval_request",
                requestId: "permit",
                runId: "r",
                prompt: "Allow calendar access?",
                options: ids.map((decision) => ({
                  decision,
                  label: decision,
                  warning: "Read events",
                })),
              },
            ],
          }),
        )
      ).pendingRequests[0]!;
    const request = await pending(choices);
    expect(request.nativeOnly).not.toBe(true);
    expect(request.options?.map((option) => option.id)).toEqual(choices);
    expect(request.options?.[0]?.hint).toBe("Read events");
    for (const decision of ["acceptForSession", "acceptAlways", "cancel"] as const) {
      expect(
        await resolveRequestResponse(
          {
            kind: "answer_request",
            environmentId,
            threadId,
            source: "t3_request",
            requestId: "permit",
            decision,
          },
          async () => undefined,
        ),
      ).toEqual({ decision });
    }
    expect((await pending([...choices, "unsupported"])).nativeOnly).toBe(true);
    expect((await pending([...choices, "accept"])).nativeOnly).toBe(true);
    expect((await pending([])).nativeOnly).toBe(true);
  });

  it.each([
    ["command", "Command approval"],
    ["file-change", "File change approval"],
    ["file-read", "File read approval"],
    ["permission", "App permission approval"],
    ["mcp-elicitation", "App access approval"],
  ] as const)("identifies the app and scope on a %s request", (requestKind, label) => {
    const prompt =
      requestKind === "command"
        ? "pnpm run verify\n\npnpm run check"
        : "Allow access to the project calendar, including changes to recurring reservations, cancellations, and guest lists for all future meetings in the shared workspace?";
    const reason = "The schedule is required before booking.";
    const request = extractPendingRequestDetail(
      "Worker",
      true,
      { id: "permit", kind: "approval" },
      {
        turnItems: [
          {
            type: "approval_request",
            requestId: "permit",
            requestKind,
            appName: "Team Calendar",
            prompt,
            reason,
            options: [
              { decision: "acceptAlways", label: "Always allow", warning: "All calendars" },
            ],
          },
        ],
      },
    );
    expect(request).toMatchObject({
      requestId: "permit",
      source: "t3_workflow",
      kind: "approval",
      title: label + " · Team Calendar",
      detail: requestKind === "command" ? reason : prompt + "\n\n" + reason,
      options: [{ id: "acceptAlways", label: "Always allow", hint: "All calendars" }],
    });
    expect(request.command).toBe(requestKind === "command" ? prompt : undefined);
  });

  it("keeps a distinct approval title and explanation alongside the exact command", () => {
    const request = extractPendingRequestDetail(
      "Worker",
      false,
      { id: "run", kind: "command" },
      {
        turnItems: [
          {
            type: "approval_request",
            requestId: "run",
            appName: "Release tools",
            title: "Check staging",
            command: "pnpm verify",
            prompt: "Run the release checks against staging?",
            reason: "Needed for the rollout.",
          },
        ],
      },
    );
    expect(request).toMatchObject({
      title: "Check staging",
      command: "pnpm verify",
      detail:
        "Command approval · Release tools\n\nRun the release checks against staging?\n\nNeeded for the rollout.",
    });
  });

  it("uses the last approval card for both displayed scope and live request ownership", async () => {
    const request = {
      id: "permit",
      kind: "permission",
      status: "pending",
      responseCapability: { type: "live" },
    };
    const prompt =
      "Allow the calendar to see all events, including private events and appointments on shared calendars, for the remaining duration of the entire project?";
    const projection = {
      runtimeRequests: [request],
      turnItems: [
        {
          type: "approval_request",
          requestId: "permit",
          runId: "old",
          prompt: "See public events?",
        },
        {
          type: "approval_request",
          requestId: "permit",
          runId: "current",
          appName: "Team Calendar",
          title: prompt.slice(0, 140),
          prompt,
        },
      ],
    };
    const shell = await nativeThreadShell(
      identity,
      { pendingRuntimeRequest: request },
      async () => projection,
    );
    expect(shell.pendingRequests).toMatchObject([
      {
        title: "App permission approval · Team Calendar",
        detail: prompt,
        runId: "current",
      },
    ]);
    expect(extractPendingRequestDetail("Worker", false, request, projection).detail).toBe(prompt);
    expect(nativeRequestTarget(projection, "permit").liveRunId).toBe("current");
  });

  it("leaves a private app name or inconsistent approval category in T3", () => {
    for (const extra of [{ appName: "token=private-app" }, { requestKind: "file-change" }]) {
      const request = extractPendingRequestDetail(
        "Worker",
        false,
        { id: "read", kind: "file-read" },
        {
          turnItems: [
            {
              type: "approval_request",
              requestId: "read",
              prompt: "Open the project file",
              ...extra,
            },
          ],
        },
      );
      expect(request).toMatchObject({ nativeOnly: true, userOnly: true, detail: "" });
      expect(JSON.stringify(request)).not.toMatch(/private-app|project file/);
    }
  });

  it("distinguishes omitted approval options from an explicit empty or malformed list", () => {
    const read = (options?: unknown) =>
      extractPendingRequestDetail(
        "Worker",
        false,
        { id: "permit", kind: "command" },
        {
          turnItems: [
            {
              type: "approval_request",
              requestId: "permit",
              command: "npm run check",
              ...(options === undefined ? {} : { options }),
            },
          ],
        },
      );
    expect(read().nativeOnly).not.toBe(true);
    expect(read().options).toBeUndefined();
    for (const options of [
      [],
      null,
      "accept",
      [null],
      [{ decision: "accept" }],
      [{ decision: "accept", label: 7 }],
      [{ decision: "accept", label: "Approve", warning: 42 }],
      [{ decision: "accept", label: "Approve" }, {}],
    ]) {
      expect(read(options)).toMatchObject({ nativeOnly: true, userOnly: true, detail: "" });
      expect(read(options).options).toBeUndefined();
    }
  });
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

  it("shows native worker permissions and never guesses a missing or unknown mode", async () => {
    for (const runtimeMode of [
      "auto",
      "approval-required",
      "full-access",
      "auto-accept-edits",
      "unknown",
      undefined,
    ]) {
      const shell = await nativeThreadShell(identity, { runtimeMode }, async () => ({}));
      expect(shell.runtimeMode).toBe(runtimeMode === "unknown" ? undefined : runtimeMode);
    }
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

  it("only sends notes with a live decline that accepts feedback", async () => {
    const answer = {
      kind: "answer_request",
      environmentId,
      threadId,
      requestId: "cmd",
      source: "t3_request",
      text: "Use the other folder",
    } as const;
    const decline = { ...answer, decision: "reject" } as const;
    const capability = { type: "live", supportsFeedback: true };
    const request = {
      id: "cmd",
      kind: "command",
      status: "pending",
      responseCapability: capability,
    };
    const unexpected = async () => {
      throw new Error("Unexpected projection lookup");
    };
    expect(await resolveRequestResponse({ ...answer, decision: "approve" }, unexpected)).toEqual({
      decision: "accept",
    });
    expect(await resolveRequestResponse({ ...decline, text: "  " }, unexpected)).toEqual({
      decision: "decline",
    });
    expect(
      await resolveRequestResponse(decline, async () => ({ runtimeRequests: [request] })),
    ).toEqual({
      decision: "decline",
      feedback: answer.text,
    });
    for (const change of [
      { kind: "user_input" },
      { id: "other" },
      { status: "resolved" },
      { responseCapability: { ...capability, type: "message" } },
      { responseCapability: { ...capability, supportsFeedback: false } },
    ]) {
      expect(
        await resolveRequestResponse(decline, async () => ({
          runtimeRequests: [{ ...request, ...change }],
        })),
      ).toEqual({ decision: "decline" });
    }
    await expect(resolveRequestResponse(answer, async () => ({}))).rejects.toThrow(
      /no longer available/,
    );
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
      { isSecret: true, header: "Value", question: "Which value?", initialAnswer: "414993" },
      { question: "What is your OTP?" },
      { header: "Which API key should I use?" },
      { options: [{ ...option, label: "Which API key should I use?" }] },
      { options: [{ ...option, description: "What is your OTP?" }] },
      { options: [{ ...option, preview: "What is your OTP?" }] },
      { options: [{ ...option, preview: "Details needed to choose a region" }] },
      { appName: "Which API key should I use?" },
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
      expect(JSON.stringify(result)).not.toMatch(
        /sibling|region|West|OTP|API key|not-for-echo|414993/i,
      );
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

  it("derives distinct multi-step input titles from questions and thread subjects while keeping private steps hidden", () => {
    const guide = extractPendingRequestDetail(
      "Guide review",
      false,
      { id: "req_guide", kind: "user_input" },
      {
        turnItems: [
          {
            type: "user_input_request",
            requestId: "req_guide",
            questions: [
              {
                id: "examples",
                header: "Question",
                question: "Include guide examples?",
                options: [
                  { label: "Yes", description: "Include runnable examples" },
                  { label: "No", description: "Keep it brief" },
                ],
              },
              {
                id: "preview",
                header: "Question",
                question: "Share a preview?",
                options: [
                  { label: "Yes", description: "Share draft link" },
                  { label: "No", description: "Wait until published" },
                ],
              },
            ],
          },
        ],
      },
    );
    expect(guide.title).toBe("Guide review · Include guide examples? + 1 more");
    expect(guide.steps?.map((s) => s.id)).toEqual(["examples", "preview"]);

    const untitled = extractPendingRequestDetail(
      "Untitled thread",
      false,
      { id: "req_untitled", kind: "user_input" },
      {
        turnItems: [
          {
            type: "user_input_request",
            requestId: "req_untitled",
            questions: [
              { id: "q1", header: "Frage 1", question: "Keep glossary sorted?", options: [] },
              { id: "q2", header: "Frage 2", question: "Add cross links?", options: [] },
            ],
          },
        ],
      },
    );
    expect(untitled.title).toBe("Keep glossary sorted? + 1 more");

    const customHeading = extractPendingRequestDetail(
      "Rollout",
      false,
      { id: "req_custom", kind: "user_input" },
      {
        turnItems: [
          {
            type: "user_input_request",
            requestId: "req_custom",
            questions: [
              { id: "target", header: "Target", question: "Which cluster?", options: [] },
              { id: "window", header: "Window", question: "Which window?", options: [] },
            ],
          },
        ],
      },
    );
    expect(customHeading.title).toBe("Rollout · Target + 1 more");

    const singleLong = extractPendingRequestDetail(
      "Guide review",
      false,
      { id: "req_long", kind: "user_input" },
      {
        turnItems: [
          {
            type: "user_input_request",
            requestId: "req_long",
            questions: [
              {
                id: "long",
                header: "Question",
                question:
                  "Please confirm which release checklist items should stay in the public alpha summary after reviewing the workspace permissions, sidebar counters, notification privacy rules, and French wording across both desktop and browser builds before sign-off?",
                options: [],
              },
            ],
          },
        ],
      },
    );
    expect(singleLong.title.length).toBeLessThanOrEqual(121);
    expect(singleLong.title.endsWith("…")).toBe(true);
    expect(singleLong.steps?.[0]?.question).toContain("before sign-off?");
  });
});
