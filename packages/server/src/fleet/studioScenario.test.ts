import { expect, it } from "vite-plus/test";
import { AuthFilesystemReadScope } from "@t3tools/contracts";
import { CheckVerifier } from "../proof/CheckVerifier.ts";
import { epochMillis, isoAt } from "../time.ts";
import { temporaryLoopbackHome } from "./loopbackT3.fixture.ts";
import { projectId, setup, threadId, worker } from "./remoteCoordination.fixture.ts";

it("resumes a release after an offline restart and requires proof from the publishing machine", async ({
  annotate,
}) => {
  const home = temporaryLoopbackHome();
  const publisher = await worker("publisher", "0.1.16", {
    additionalScopes: [AuthFilesystemReadScope],
  });
  const reviewer = await worker("reviewer", "custom");
  const report = "release/manifest.json";
  let coordinator = setup(home);
  try {
    const publishing = await coordinator.connect(publisher);
    const reviewing = await coordinator.connect(reviewer);
    const goal = coordinator.store.goals.createGoal({
      actor: "user",
      spaceId: coordinator.space.id,
      title: "Publish the release manifest",
    });
    const check = coordinator.store.goals.createCheck({
      actor: "user",
      goalId: goal.id,
      text: "The publishing machine has the release manifest",
      decider: "echo",
      verifierConfig: {
        kind: "file_exists",
        environmentId: publishing,
        projectId,
        relativePath: report,
      },
    });
    coordinator.store.goals.upsertThreadLink({
      actor: "user",
      checkId: check.id,
      environmentId: publishing,
      threadId,
      role: "works_for",
      status: "linked",
      createdBy: "user",
    });

    const publish = coordinator.reserve(publishing);
    const review = coordinator.reserve(reviewing);
    await coordinator.deliveries.dispatch(publish);
    await coordinator.deliveries.dispatch(review);
    const message = publisher.commands[0]?.messageId;
    expect(message).toBeTypeOf("string");
    expect(coordinator.receipt(publish)).toMatchObject({ state: "waiting", run_id: null });
    await annotate("Both machines accepted their work. Echo is waiting for results.");

    // Both machines share the same native project, thread and run IDs.
    publisher.state.offline = true;
    await coordinator.mirror.pollEnvironment(publishing);
    expect(coordinator.store.fleet.getEnvironment(publishing)?.status).toBe("retrying");
    reviewer.state.files.set(report, '{"stage":"review"}');
    reviewer.state.runs.push({
      messageId: String(reviewer.commands[0]?.messageId),
      text: "Review complete.",
    });
    await coordinator.mirror.pollEnvironment(reviewing);
    coordinator.deliveries.reconcile();
    expect(coordinator.receipt(review)).toMatchObject({ state: "completed", run_id: "1" });
    expect(coordinator.receipt(publish)).toMatchObject({ state: "waiting", run_id: null });
    await annotate(
      "Review finished while the publisher returned HTTP 503. Publishing is still pending.",
    );

    // Echo was closed longer than the follow-up deadline. A sequence-only
    // receipt still needs its first chance to correlate with the native run.
    coordinator.store.database.db
      .prepare("UPDATE action_delivery SET updated_at=? WHERE id=?")
      .run(isoAt(epochMillis() - 60 * 60_000), publish);
    coordinator.close();
    coordinator = setup(home);
    coordinator.deliveries.reconcile(true);
    await coordinator.mirror.pollEnvironment(publishing);
    coordinator.deliveries.reconcile();
    expect(coordinator.receipt(publish)).toMatchObject({ state: "waiting", run_id: null });
    expect(coordinator.receipt(review)?.state).toBe("completed");
    const verifier = new CheckVerifier(coordinator.store, coordinator.gateway);
    const verify = () => verifier.verifyChecksForThread(publishing, threadId);
    expect(await verify()).toMatchObject([{ checkId: check.id, skippedReason: "error" }]);
    expect(coordinator.store.goals.getCheck(check.id)).toEqual(check);
    await annotate("Echo reopened its database without re-pairing. The outage provides no proof.");

    publisher.state.runs.push({ messageId: String(message), text: "Manifest published." });
    publisher.state.offline = false;
    await coordinator.mirror.pollEnvironment(publishing);
    coordinator.deliveries.reconcile();
    expect(coordinator.store.fleet.getEnvironment(publishing)?.status).toBe("connected");
    expect(coordinator.receipt(publish)).toMatchObject({
      state: "completed",
      run_id: "1",
      observed_run_id: "1",
    });
    expect(coordinator.store.actions.findActionByDedupeKey("delivery:" + publish)).toBeNull();
    expect(publisher.commands).toHaveLength(1);
    expect(await verify()).toEqual([
      {
        checkId: check.id,
        verified: false,
        proofText: "File not found: " + report,
      },
    ]);
    expect(coordinator.store.goals.getCheck(check.id)?.met).toBe(false);
    expect(coordinator.store.goals.getGoal(goal.id)?.status).toBe("active");
    await annotate(
      "Delivery recovered. The publisher claims success but only the reviewer has a manifest.",
    );

    publisher.state.files.set(report, '{"stage":"published"}');
    expect(await verify()).toEqual([
      {
        checkId: check.id,
        verified: true,
        proofText: "File exists: " + report,
      },
    ]);
    expect(coordinator.store.goals.getCheck(check.id)).toMatchObject({
      met: true,
      proofKind: "verifier",
    });
    expect(coordinator.store.goals.getGoal(goal.id)?.status).toBe("achieved");
    await coordinator.deliveries.dispatch(publish);
    expect(publisher.commands).toHaveLength(1);
    expect(reviewer.commands).toHaveLength(1);
    await annotate(
      "The publisher now has the manifest. Goal achieved with exactly one command per machine.",
    );
  } finally {
    coordinator.close();
  }
});
