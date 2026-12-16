import { describe, expect, it } from "vite-plus/test";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthTerminalOperateScope,
} from "@t3tools/contracts";
import {
  ECHO_RPC_METHODS as rpc,
  linkRemovalReview,
  verificationTarget,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
  type ThreadLink,
  type Goal,
  type GoalCheck,
} from "@echo/contracts";
import type { EchoAuthenticatedUser } from "../host/EchoHost.ts";
import { createMcpHarness } from "../mcp/mcp.fixture.ts";

const user: EchoAuthenticatedUser = {
  sessionId: "reviewer",
  subject: "reviewer",
  scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope, AuthTerminalOperateScope],
};
const actor = "user:reviewer";
const environmentId = "env_master" as EnvironmentId;
const projectId = "handbook" as ProjectId;
const file = { kind: "file_exists", environmentId, projectId, relativePath: "guide.md" } as const;
const command = {
  kind: "command",
  environmentId,
  projectId,
  mode: "exec",
  executable: "demo",
  args: [],
  timeoutMs: 1000,
} as const;

async function fixture(
  config: GoalCheck["verifierConfig"] = { kind: "none" },
  closeMode: Goal["closeMode"] = "all_checks",
) {
  const { engine } = createMcpHarness();
  await engine.start();
  const { goals } = engine.store;
  const space = engine.store.createSpace({ actor, name: "Handbook", color: "#123" });
  engine.store.addSpaceProject(actor, space.id, environmentId, projectId);
  const goal = goals.createGoal({ actor, spaceId: space.id, title: "Prepare guide", closeMode });
  const first = goals.createCheck({
    actor,
    goalId: goal.id,
    text: "Review examples",
    decider: config.kind === "none" ? "human" : "echo",
    verifierConfig: config,
  });
  const checkId = first.id;
  const check = () => goals.getCheck(checkId)!;
  const currentGoal = () => goals.getGoal(goal.id)!;
  const link = (
    threadId: string,
    role: ThreadLink["role"] = "proof",
    status: ThreadLink["status"] = "linked",
  ) =>
    goals.upsertThreadLink({
      actor,
      checkId,
      environmentId,
      threadId: threadId as ThreadId,
      role,
      status,
      createdBy: status === "linked" ? "user" : "echo",
    })!;
  const remove = () =>
    engine.handleRpc(user, rpc.checksRemove, { checkId }) as Promise<
      GoalCheck & { restoreVersion: string }
    >;
  const restore = (restoreVersion: string, by = user) =>
    engine.handleRpc(by, rpc.checksRestore, { checkId, restoreVersion });
  const mark = () =>
    engine.handleRpc(user, rpc.checksMarkMet, { checkId, proofText: "Compared with the draft." });
  const unlink = (entry: ThreadLink, review = linkRemovalReview(entry, check(), currentGoal())) =>
    engine.handleRpc(user, rpc.linksRemove, { linkId: entry.id, review });
  return { engine, goals, checkId, check, currentGoal, link, mark, remove, restore, unlink };
}

describe("removing and restoring a Goal check", () => {
  it.each(["verifier", "manual", "open", "held"] as const)(
    "restores the original %s check, evidence, position and every association without launching work",
    async (kind) => {
      const h = await fixture(kind === "verifier" ? file : { kind: "none" });
      const goalId = h.currentGoal().id;
      const second = h.goals.createCheck({
        actor,
        goalId,
        text: "Proofread",
        decider: "human",
        verifierConfig: { kind: "none" },
      });
      const links = [
        h.link("draft", "works_for"),
        h.link("proof"),
        h.link("suggestion", "proof", "suggested"),
        h.link("dismissed", "proof", "dismissed"),
      ];
      if (kind === "verifier")
        await h.engine.handleRpc(user, rpc.checksVerifyNow, { checkId: h.checkId });
      if (kind === "manual") await h.mark();
      if (kind === "held")
        await h.engine.handleRpc(user, rpc.checksMarkUnmet, { checkId: h.checkId });
      const before = h.check();
      expect(before.proofKind).toBe(
        kind === "verifier" ? "verifier" : kind === "manual" ? "attestation" : null,
      );
      expect(before.heldOpen).toBe(kind === "held");
      const wakes = h.engine.store.getSnapshot().wakes.length;
      const removed = await h.remove();
      expect(h.goals.listChecksForGoal(goalId)).toEqual([second]);
      await expect(h.restore(removed.restoreVersion)).resolves.toEqual(before);
      expect(h.goals.listChecksForGoal(goalId)).toEqual([before, second]);
      for (const entry of links) expect(h.goals.getThreadLink(entry.id)).toEqual(entry);
      expect(h.engine.store.getSnapshot().wakes.length).toBe(wakes);
      await expect(h.restore(removed.restoreVersion)).rejects.toMatchObject({ code: "conflict" });
      expect(h.check()).toEqual(before);
    },
  );

  it("reconciles Goal progress and does not manufacture command approvals", async () => {
    const h = await fixture(command);
    const first = await h.remove();
    await h.restore(first.restoreVersion);
    expect(h.check().verifierApprovalDigest).toBeNull();
    await h.engine.handleRpc(user, rpc.checksApproveCommand, {
      checkId: h.checkId,
      verifierConfig: command,
    });
    await h.engine.handleRpc(user, rpc.checksVerifyNow, { checkId: h.checkId });
    const before = h.check();
    expect(before).toMatchObject({
      met: true,
      proofKind: "verifier",
      lastCommandResult: { exitCode: 0 },
    });
    expect(h.currentGoal().status).toBe("achieved");
    const second = await h.remove();
    expect(h.currentGoal().status).toBe("active");
    await expect(h.restore(first.restoreVersion)).rejects.toMatchObject({ code: "conflict" });
    await h.restore(second.restoreVersion);
    expect(h.check()).toEqual(before);
    expect(h.currentGoal().status).toBe("achieved");
  });

  it("requires the removal receipt, current permissions and original session", async () => {
    const h = await fixture();
    const first = await h.remove();
    await expect(
      h.restore(first.restoreVersion, { ...user, scopes: [AuthOrchestrationReadScope] }),
    ).rejects.toMatchObject({ code: "insufficient_scope" });
    await expect(
      h.restore(first.restoreVersion, { ...user, sessionId: "other" }),
    ).rejects.toMatchObject({ code: "conflict" });
    await h.restore(first.restoreVersion);
    const second = await h.remove();
    await expect(h.restore(first.restoreVersion)).rejects.toMatchObject({ code: "conflict" });
    expect(h.check().status).toBe("removed");
    await h.restore(second.restoreVersion);
  });

  it.each(["evidence", "link", "goal", "deleted"])(
    "rejects intervening %s changes atomically",
    async (change) => {
      const h = await fixture();
      const goalId = h.currentGoal().id;
      const linked = h.link("proof");
      const { restoreVersion } = await h.remove();
      if (change === "link") h.goals.removeThreadLink(actor, linked.id);
      if (change === "goal") h.goals.updateGoal(actor, goalId, { title: "Changed" });
      if (change === "evidence")
        h.goals.updateCheck(actor, "user", h.checkId, { expectedProof: "Changed" });
      if (change === "deleted") h.goals.deleteGoal(actor, goalId);
      await expect(h.restore(restoreVersion)).rejects.toMatchObject({ code: "conflict" });
      expect(h.check()?.status).toBe(change === "deleted" ? undefined : "removed");
    },
  );
});

describe("reviewed thread changes", () => {
  it.each([true, false])(
    "enforces the first suggestion answer including accept=%s",
    async (accept) => {
      const h = await fixture();
      const link = h.link("guide", "proof", "suggested");
      const decide = (yes: boolean) =>
        h.engine.handleRpc(user, yes ? rpc.linksAcceptSuggestion : rpc.linksDismissSuggestion, {
          linkId: link.id,
          role: link.role,
        });
      await decide(accept);
      expect(h.check().met).toBe(false);
      if (accept) await h.mark();
      const before = h.check();
      await expect(decide(!accept)).rejects.toMatchObject({ code: "conflict" });
      expect(h.goals.getThreadLink(link.id)?.status).toBe(accept ? "linked" : "dismissed");
      expect(h.check()).toEqual(before);
    },
  );

  it("requires the reviewed suggestion role and refuses direct creation over a newer link", async () => {
    const h = await fixture();
    const link = h.link("guide", "proof", "suggested");
    h.link("guide", "works_for", "suggested");
    for (const method of [rpc.linksAcceptSuggestion, rpc.linksDismissSuggestion]) {
      await expect(
        h.engine.handleRpc(user, method, { linkId: link.id, role: "proof" }),
      ).rejects.toMatchObject({ code: "conflict" });
    }
    await expect(
      h.engine.handleRpc(user, rpc.linksCreate, {
        checkId: h.checkId,
        threadId: link.threadId,
        environmentId,
        role: "proof",
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(h.goals.getThreadLink(link.id)).toMatchObject({
      status: "suggested",
      role: "works_for",
    });
  });

  it("rejects an obsolete note retry and a stale proof unlink even when met is unchanged", async () => {
    const h = await fixture();
    const link = h.link("proof");
    const expectedTarget = verificationTarget(h.check());
    await h.mark();
    const review = linkRemovalReview(link, h.check(), h.currentGoal());
    await expect(
      h.engine.handleRpc(user, rpc.checksMarkMet, {
        checkId: h.checkId,
        expectedTarget,
        proofText: "stale",
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    h.goals.updateCheck(actor, "user", h.checkId, { proofText: "A different reviewer note." });
    await expect(h.unlink(link, review)).rejects.toMatchObject({ code: "conflict" });
    expect(h.goals.getThreadLink(link.id)).toEqual(link);
    expect(h.check().met).toBe(true);
    h.goals.updateGoal(actor, h.currentGoal().id, { status: "paused" });
    const newReview = linkRemovalReview(link, h.check(), h.currentGoal());
    h.goals.updateGoal(actor, h.currentGoal().id, { status: "active" });
    await expect(h.unlink(link, newReview)).rejects.toMatchObject({ code: "conflict" });
  });

  it.each(["manual", "standing", "paused", "all_checks"] as const)(
    "unlinks only the confirmed proof and reports the %s outcome",
    async (mode) => {
      const h = await fixture({ kind: "none" }, mode === "paused" ? "all_checks" : mode);
      const proof = h.link("proof");
      const second = h.link("other");
      const work = h.link("work", "works_for");
      if (mode === "paused") h.goals.updateGoal(actor, h.currentGoal().id, { status: "paused" });
      await h.mark();
      const before = h.check();
      await expect(h.unlink(work)).resolves.toEqual({
        removed: true,
        clearedProof: false,
        reopenedGoal: false,
      });
      expect(h.check()).toEqual(before);
      await expect(h.unlink(proof)).resolves.toEqual({
        removed: true,
        clearedProof: true,
        reopenedGoal: mode === "all_checks",
      });
      expect(h.check()).toMatchObject({
        met: false,
        proofKind: null,
        proofText: null,
        proofAt: null,
      });
      expect(h.goals.getThreadLink(second.id)).toEqual(second);
      await expect(h.unlink(proof)).rejects.toMatchObject({ code: "conflict" });
      await expect(h.unlink(second)).resolves.toEqual({
        removed: true,
        clearedProof: false,
        reopenedGoal: false,
      });
    },
  );

  it("unlinks a verifier proof without deleting the verification history", async () => {
    const h = await fixture(file);
    const link = h.link("proof");
    await h.engine.handleRpc(user, rpc.checksVerifyNow, { checkId: h.checkId });
    const verifiedAt = h.check().lastVerifiedAt;
    await expect(h.unlink(link)).resolves.toEqual({
      removed: true,
      clearedProof: true,
      reopenedGoal: true,
    });
    expect(h.check()).toMatchObject({ met: false, proofKind: null, lastVerifiedAt: verifiedAt });
  });
});
