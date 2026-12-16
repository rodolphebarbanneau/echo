import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type {
  EnvironmentId,
  GoalCheck,
  ProjectId,
  ThreadId,
  VerifierConfig,
} from "@echo/contracts";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import type { GatewayPullRequestState, T3Gateway } from "../fleet/T3Gateway.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { CheckVerifier, computeCommandApprovalDigest } from "./CheckVerifier.ts";
import { COMMAND_CANCELLED, runCommandVerifier } from "./runCommandVerifier.ts";

const environmentId = "env_master" as EnvironmentId;
const projectId = "project" as ProjectId;
const file = { kind: "file_exists", environmentId, projectId, relativePath: "report.md" } as const;
const merged = {
  kind: "pr_merged",
  environmentId,
  projectId,
  repository: "us/repo",
  pullRequestNumber: 7,
} as const;
const command = {
  kind: "command",
  environmentId,
  projectId,
  mode: "shell",
  command: "npm test",
  timeoutMs: 60_000,
} as const;
const pullRequest: GatewayPullRequestState = {
  number: 7,
  repository: "us/repo",
  title: "Ship",
  state: "merged",
  headSha: "abc1234def",
  baseBranch: "main",
  url: "https://example.test/us/repo/pull/7",
  checks: [],
  allChecksGreen: false,
};
const passed = { exitCode: 0, stdout: "", stderr: "", cwd: "/repo", durationMs: 1, error: null };

const closers: Array<() => void> = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

function fixture(
  verifierConfig: VerifierConfig,
  gateway: Partial<T3Gateway>,
  decider: GoalCheck["decider"] = "echo",
) {
  const database = new OrchestrationDatabase(":memory:");
  closers.push(() => database.close());
  const store = new OrchestrationStore(database, new ChangeFeed());
  const space = store.createSpace({ actor: "user", name: "Proof", color: "#123" });
  const goal = store.goals.createGoal({ actor: "user", spaceId: space.id, title: "Ship" });
  const check = store.goals.createCheck({
    actor: "user",
    goalId: goal.id,
    text: "Done",
    decider,
    verifierConfig,
  });
  if (verifierConfig.kind === "command") {
    store.goals.updateCheck("user", "user", check.id, {
      verifierApprovalDigest: computeCommandApprovalDigest(verifierConfig),
    });
  }
  const changed = vi.fn<(check: GoalCheck) => void>();
  const verifier = new CheckVerifier(store, gateway as T3Gateway, { onCheckChanged: changed });
  return {
    store,
    verifier,
    changed,
    verify: () => verifier.verifyCheck(check.id),
    check: () => store.goals.getCheck(check.id)!,
    goal: () => store.goals.getGoal(goal.id)!.status,
    lastCheckEvent: () => {
      const event = database.db
        .prepare(
          "SELECT detail_json FROM activity WHERE verb='check.updated' AND subject_id=? ORDER BY rowid DESC LIMIT 1",
        )
        .get(check.id);
      return JSON.parse(String(event?.detail_json)) as Record<string, unknown>;
    },
    outages: () =>
      (
        database.db
          .prepare(
            "SELECT detail_json FROM activity WHERE verb='check.verification_unavailable' AND subject_id=? ORDER BY rowid",
          )
          .all(check.id) as Array<{ detail_json: string }>
      ).map((row) => JSON.parse(row.detail_json) as { reason: string; met: boolean }),
    confirmation: () => store.actions.findActionByDedupeKey(`verifier_ready:${check.id}`),
  };
}

describe("CheckVerifier outages", () => {
  it("records the probe outcome separately from a standing reviewer attestation", async () => {
    const checkFileExists = vi.fn<T3Gateway["checkFileExists"]>(async () => false);
    const h = fixture(file, { checkFileExists }, "human");
    h.store.goals.updateCheck("reviewer", "user", h.check().id, {
      met: true,
      proofKind: "attestation",
      proofBy: "reviewer",
      proofText: "Checked the draft.",
    });
    expect((await h.verify()).verified).toBe(false);
    expect(h.lastCheckEvent()).toMatchObject({
      verificationOutcome: "failed",
      verified: false,
      verificationFailed: true,
      met: true,
      previousMet: true,
      proofKind: "attestation",
    });
    expect(h.check()).toMatchObject({ met: true, proofText: "Checked the draft." });
    expect(h.check()).not.toHaveProperty("verificationOutcome");
    checkFileExists.mockResolvedValueOnce(true);
    expect((await h.verify()).verified).toBe(true);
    expect(h.lastCheckEvent()).toMatchObject({ verificationOutcome: "passed", verified: true });
    expect(h.check().proofKind).toBe("attestation");
    expect(h.changed).not.toHaveBeenCalled();
  });

  it("discards a probe from before a remove and undo even if the check is identical again", async () => {
    const pending = Promise.withResolvers<boolean>();
    const h = fixture(file, { checkFileExists: () => pending.promise });
    const verifying = h.verify();
    const removed = h.store.goals.removeActiveCheck("user", h.check().id);
    h.verifier.invalidatePending(removed.id);
    h.store.goals.restoreCheck("user", removed.id, removed.restoreVersion);
    pending.resolve(true);
    await expect(verifying).resolves.toMatchObject({ skippedReason: "stale" });
    expect(h.check().met).toBe(false);
    expect(h.changed).not.toHaveBeenCalled();
  });

  it("keeps a verifier proof and its achieved Goal while a file cannot be read", async () => {
    const checkFileExists = vi.fn<T3Gateway["checkFileExists"]>(async () => true);
    const h = fixture(file, { checkFileExists });
    await h.verify();
    const proven = h.check();
    expect(proven).toMatchObject({ met: true, proofKind: "verifier" });
    expect(h.goal()).toBe("achieved");
    h.changed.mockClear();

    checkFileExists.mockRejectedValue(new Error("T3 server /api/projects returned 503. token=abc"));
    for (let poll = 0; poll < 3; poll++) {
      expect(await h.verify()).toMatchObject({ verified: false, skippedReason: "error" });
    }
    // The outage changed nothing a person or the Orchestrator acts on.
    expect(h.check()).toEqual(proven);
    expect(h.goal()).toBe("achieved");
    expect(h.changed).not.toHaveBeenCalled();
    // Recorded once, with the credential removed, however long the outage lasts.
    expect(h.outages()).toHaveLength(1);
    expect(h.outages()[0]).toMatchObject({ met: true });
    expect(h.outages()[0]!.reason).toContain("503");
    expect(h.outages()[0]!.reason).not.toContain("abc");

    // A different failure is a new fact worth recording. A recovery clears the memory.
    checkFileExists.mockRejectedValue(new Error("Worker environment not registered"));
    await h.verify();
    expect(h.outages()).toHaveLength(2);
    checkFileExists.mockResolvedValue(true);
    expect((await h.verify()).verified).toBe(true);
    expect(h.check()).toMatchObject({ met: true, proofKind: "verifier" });
    checkFileExists.mockRejectedValue(new Error("Worker environment not registered"));
    await h.verify();
    expect(h.outages()).toHaveLength(3);
    expect(h.changed).not.toHaveBeenCalled();

    // The workspace was read and the file is gone: a real negative still reopens.
    checkFileExists.mockResolvedValue(false);
    expect(await h.verify()).toMatchObject({ verified: false, proofText: /not found/u });
    expect(h.check()).toMatchObject({ met: false, proofKind: null });
    expect(h.goal()).toBe("active");
    expect(h.changed).toHaveBeenCalledTimes(1);
  });

  it("tells an unreachable pull request host from a pull request that does not exist", async () => {
    const readPullRequest = vi.fn<T3Gateway["readPullRequest"]>(async () => pullRequest);
    const h = fixture(merged, { readPullRequest });
    await h.verify();
    const proven = h.check();
    expect(h.goal()).toBe("achieved");
    h.changed.mockClear();

    readPullRequest.mockRejectedValueOnce(new Error("WebSocket RPC timed out after 30000ms"));
    expect((await h.verify()).skippedReason).toBe("error");
    // A different pull request, or one without a revision, is not an answer either.
    readPullRequest.mockResolvedValueOnce({ ...pullRequest, repository: "someone/else" });
    expect((await h.verify()).skippedReason).toBe("error");
    readPullRequest.mockResolvedValueOnce({ ...pullRequest, headSha: " " });
    expect((await h.verify()).skippedReason).toBe("error");
    expect(h.check()).toEqual(proven);
    expect(h.goal()).toBe("achieved");
    expect(h.changed).not.toHaveBeenCalled();

    readPullRequest.mockResolvedValueOnce(null);
    expect(await h.verify()).toMatchObject({ verified: false, proofText: "PR #7 not found." });
    expect(h.check().met).toBe(false);
    expect(h.goal()).toBe("active");
    expect(h.changed).toHaveBeenCalledTimes(1);
  });

  it("reopens only on an exit code, never on a command that could not finish", async () => {
    const runApprovedCommand = vi.fn<T3Gateway["runApprovedCommand"]>(async () => passed);
    const h = fixture(command, { runApprovedCommand });
    await h.verify();
    const proven = h.check();
    expect(proven).toMatchObject({ met: true, proofText: "Command exited 0." });
    h.changed.mockClear();

    const timedOut = { ...passed, exitCode: null, error: "Timed out after 60000 ms" };
    runApprovedCommand.mockResolvedValueOnce(timedOut);
    expect(await h.verify()).toMatchObject({ verified: false, skippedReason: "inconclusive" });
    // The failed run is shown beside the standing proof, not instead of it.
    expect(h.check()).toMatchObject({
      met: true,
      proofKind: "verifier",
      proofText: proven.proofText,
      proofAt: proven.proofAt,
      lastCommandResult: timedOut,
    });
    runApprovedCommand.mockRejectedValueOnce(new Error("Project workspace not found on Master"));
    expect((await h.verify()).skippedReason).toBe("inconclusive");
    expect(h.lastCheckEvent()).toMatchObject({
      verificationOutcome: "inconclusive",
      verified: false,
      met: true,
      previousMet: true,
    });
    expect(h.lastCheckEvent()).not.toHaveProperty("commandTimedOut");
    // Killed by a signal: an exit status without a verdict.
    runApprovedCommand.mockResolvedValueOnce({
      ...passed,
      exitCode: null,
      error: "Stopped by SIGKILL",
    });
    expect((await h.verify()).skippedReason).toBe("inconclusive");
    expect(h.check()).toMatchObject({ met: true, proofAt: proven.proofAt });
    expect(h.goal()).toBe("achieved");
    expect(h.changed).not.toHaveBeenCalled();
    expect(h.outages().map((entry) => entry.reason)).toEqual([
      "Timed out after 60000 ms",
      "Project workspace not found on Master",
      "Stopped by SIGKILL",
    ]);

    runApprovedCommand.mockResolvedValueOnce({ ...passed, exitCode: 1 });
    expect(await h.verify()).toMatchObject({ verified: false, proofText: "Command exited 1." });
    expect(h.check()).toMatchObject({ met: false, proofKind: null });
    expect(h.goal()).toBe("active");
    expect(h.changed).toHaveBeenCalledTimes(1);
  });

  it("leaves a pending human confirmation open during an outage and expires it on a negative", async () => {
    const checkFileExists = vi.fn<T3Gateway["checkFileExists"]>(async () => true);
    const h = fixture(file, { checkFileExists }, "human");
    await h.verify();
    expect(h.confirmation()?.status).toBe("open");
    expect(h.check().met).toBe(false);

    checkFileExists.mockRejectedValueOnce(new Error("Offline"));
    await h.verify();
    expect(h.confirmation()?.status).toBe("open");

    checkFileExists.mockResolvedValueOnce(false);
    await h.verify();
    expect(h.confirmation()?.status).toBe("expired");
    expect(h.changed).not.toHaveBeenCalled();
  });

  it("stops an approved command with its caller and with the verifier", async () => {
    const signals: AbortSignal[] = [];
    const runApprovedCommand = vi.fn<T3Gateway["runApprovedCommand"]>(
      (_config, signal) =>
        new Promise((resolve) => {
          signals.push(signal!);
          signal!.addEventListener("abort", () =>
            resolve({ ...passed, exitCode: null, error: COMMAND_CANCELLED }),
          );
        }),
    );
    const h = fixture(command, { runApprovedCommand });
    const caller = new AbortController();
    const first = h.verifier.verifyCheck(h.check().id, undefined, undefined, caller.signal);
    await expect.poll(() => signals.length).toBe(1);
    caller.abort();
    expect(await first).toMatchObject({ verified: false, skippedReason: "inconclusive" });

    const second = h.verify();
    await expect.poll(() => signals.length).toBe(2);
    h.verifier.stop();
    expect(signals[1]!.aborted).toBe(true);
    expect((await second).skippedReason).toBe("stale");
    expect(h.check().met).toBe(false);
  });

  it("kills the process tree of a cancelled command instead of waiting for its timeout", async () => {
    const cancelled = AbortSignal.abort();
    const result = await runCommandVerifier(
      {
        ...command,
        mode: "exec",
        executable: process.execPath,
        args: ["-e", "setTimeout(() => {}, 60000)"],
      },
      process.cwd(),
      AbortSignal.timeout(300),
    );
    expect(result).toMatchObject({ exitCode: null, error: COMMAND_CANCELLED });
    expect(result.durationMs).toBeLessThan(20_000);
    // An already cancelled run never starts a process.
    expect(
      await runCommandVerifier(
        { ...command, mode: "exec", executable: "echo-missing-binary-73", args: [] },
        process.cwd(),
        cancelled,
      ),
    ).toMatchObject({ exitCode: null, error: COMMAND_CANCELLED, durationMs: 0 });
  });

  it("holds new verification work while paused across all entry points and resumes cleanly", async () => {
    const checkFileExists = vi.fn<T3Gateway["checkFileExists"]>(async () => true);
    const h = fixture(file, { checkFileExists });
    const check = h.check();
    const goal = h.store.goals.getGoal(check.goalId)!;
    const threadId = "thr_verify_pause" as ThreadId;
    h.store.upsertManagedThread("user", {
      environmentId,
      threadId,
      spaceId: goal.spaceId,
      managed: true,
      launchedByEcho: true,
      purpose: "work",
      autoFollowUps: 0,
      reviewRound: 0,
    });
    h.store.goals.upsertThreadLink({
      actor: "user",
      environmentId,
      threadId,
      checkId: check.id,
      role: "works_for",
      status: "linked",
      createdBy: "echo",
    });

    h.store.setAutomationPause("user", "pause_verify");

    expect(await h.verifier.verifyAllActive()).toEqual([]);
    expect(await h.verifier.verifyCheck(check.id)).toMatchObject({
      checkId: check.id,
      verified: false,
      skippedReason: "paused",
    });
    expect(await h.verifier.verifyChecksForGoal(goal.id)).toEqual([
      expect.objectContaining({ checkId: check.id, verified: false, skippedReason: "paused" }),
    ]);
    expect(await h.verifier.verifyChecksForThread(environmentId, threadId)).toEqual([
      expect.objectContaining({ checkId: check.id, verified: false, skippedReason: "paused" }),
    ]);
    expect(checkFileExists).not.toHaveBeenCalled();
    expect(h.check().met).toBe(false);
    expect(h.outages()).toHaveLength(0);

    // Clearing pause allows verification to proceed normally.
    h.store.setAutomationPause("user", null);
    expect(await h.verifier.verifyCheck(check.id)).toMatchObject({
      checkId: check.id,
      verified: true,
    });
    expect(checkFileExists).toHaveBeenCalledTimes(1);
    expect(h.check().met).toBe(true);
  });

  it("allows an already-running check to finish on pause while holding subsequent checks", async () => {
    const firstGate = Promise.withResolvers<boolean>();
    const paths: Array<string> = [];
    const checkFileExists = vi.fn<T3Gateway["checkFileExists"]>((_env, _proj, relativePath) => {
      paths.push(relativePath);
      return relativePath === "report.md" ? firstGate.promise : Promise.resolve(true);
    });
    const h = fixture(file, { checkFileExists });
    const firstCheck = h.check();
    const secondCheck = h.store.goals.createCheck({
      actor: "user",
      goalId: firstCheck.goalId,
      text: "Second artifact",
      decider: "echo",
      verifierConfig: { ...file, relativePath: "second.md" },
    });

    const batch = h.verifier.verifyChecksForGoal(firstCheck.goalId);
    await expect.poll(() => paths.length).toBe(1);
    expect(paths).toEqual(["report.md"]);

    // Pause while the first check is in flight: first finishes, second is held.
    h.store.setAutomationPause("user", "pause_mid_batch");
    firstGate.resolve(true);

    const results = await batch;
    expect(results).toEqual([
      expect.objectContaining({ checkId: firstCheck.id, verified: true }),
      expect.objectContaining({
        checkId: secondCheck.id,
        verified: false,
        skippedReason: "paused",
      }),
    ]);
    expect(paths).toEqual(["report.md"]);
    expect(h.store.goals.getCheck(firstCheck.id)?.met).toBe(true);
    expect(h.store.goals.getCheck(secondCheck.id)?.met).toBe(false);

    // On resume, the remaining check verifies and achieves the goal.
    h.store.setAutomationPause("user", null);
    const resumed = await h.verifier.verifyChecksForGoal(firstCheck.goalId);
    expect(resumed.every((r) => r.verified)).toBe(true);
    expect(h.store.goals.getCheck(secondCheck.id)?.met).toBe(true);
    expect(h.goal()).toBe("achieved");
  });
});
