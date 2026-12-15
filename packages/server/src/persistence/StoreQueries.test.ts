import { afterEach, describe, expect, it } from "vite-plus/test";
import type { Action, EffectId, EnvironmentId, ThreadId, WakeId } from "@echo/contracts";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import { buildWakePacket, computeWakeContextFingerprint } from "../engine/WakePacket.ts";
import type { FleetMirror } from "../fleet/FleetMirror.ts";
import { epochMillis, isoAt } from "../time.ts";
import { OrchestrationDatabase } from "./OrchestrationDatabase.ts";
import { OrchestrationStore } from "./OrchestrationStore.ts";

const databases: OrchestrationDatabase[] = [];
afterEach(() => {
  while (databases.length) databases.pop()?.close();
});

function fixture() {
  const database = new OrchestrationDatabase(":memory:");
  databases.push(database);
  const store = new OrchestrationStore(database, new ChangeFeed());
  const space = store.createSpace({ actor: "test", name: "Team", color: "#123" });
  return { database, store, spaceId: space.id };
}

describe("Orchestration read boundaries", () => {
  it("projects the delivery reserved after resolution into the same delta and later reads", () => {
    const { database, store, spaceId } = fixture();
    const action = store.actions.upsertAction("test", {
      spaceId,
      environmentId: null,
      threadId: null,
      checkId: null,
      source: "orchestrator",
      sourceRef: null,
      dedupeKey: "question",
      kind: "input",
      rank: 1,
      ask: "When?",
      summary: "",
      options: [],
      steps: [],
      recommendation: null,
      evidence: [],
      effect: null,
      status: "open",
      snoozedUntil: null,
      resolvedBy: null,
      resolution: null,
      undo: null,
      resolvedAt: null,
    });
    const before = database.getRevision();
    const reserve = database.db.prepare(`INSERT INTO action_delivery
      (id,action_id,actor,decision_digest,payload_digest,kind,state,created_at,updated_at)
      VALUES (?,?,'user',?,'digest','send_message','saved',?,?)`);
    store.atomic(() => {
      store.actions.updateAction("test", {
        ...action,
        status: "resolved",
        resolvedBy: "user",
        resolution: { note: "Now" },
        resolvedAt: action.createdAt,
      });
      reserve.run("receipt", action.id, "first", action.createdAt, action.createdAt);
    });
    const deltas = store.feed.getDeltasSince(before);
    expect(deltas).toHaveLength(1);
    expect(deltas?.[0]?.changes[0]).toMatchObject({
      kind: "action",
      value: { id: action.id, status: "resolved", deliveryId: "receipt" },
    });
    database.db.exec("UPDATE action_delivery SET state='completed'");
    const delivered = store.actions.getAction(action.id)!;
    expect(delivered.deliveryId).toBe("receipt");
    expect(store.actions.findActionByDedupeKey("question")?.deliveryId).toBe("receipt");
    expect(store.getSnapshot().actions[0]?.deliveryId).toBe("receipt");
    expect(store.actions.contextPage(spaceId, "recent", 1).actions[0]?.deliveryId).toBe("receipt");
    // The newest delivery controls eligibility, even if an earlier one completed.
    reserve.run("latest", action.id, "second", action.createdAt, action.createdAt);
    database.db.exec("UPDATE action_delivery SET state='retired' WHERE id='latest'");
    const previous = database.getRevision();
    store.actions.updateAction("test", delivered);
    expect(store.getSnapshot().actions[0]?.deliveryId).toBeUndefined();
    const change = store.feed.getDeltasSince(previous)?.[0]?.changes[0];
    expect(change?.kind).toBe("action");
    if (change?.kind === "action") expect(change.value.deliveryId).toBeUndefined();
  });

  it("keeps historical worker effects and pending delivery available beyond display windows", () => {
    const { database, store, spaceId } = fixture();
    const pending = store.queueWake(spaceId, "Continue this task", []);
    const activityCount = () =>
      Number(database.db.prepare("SELECT count(*) AS n FROM activity").get()?.n);
    const before = activityCount();
    store.atomic(() => {
      for (let i = 0; i <= 201; i++) {
        const createdAt = isoAt(Math.floor(i / 2));
        const wakeId = ("wake_" + i) as WakeId;
        store.saveWake("test", {
          id: wakeId,
          spaceId,
          reason: "Work",
          eventIds: [],
          status: i ? "settled" : "delivered",
          orchestratorThreadId: null,
          runId: null,
          toolCalls: 1,
          createdAt,
          settledAt: i ? createdAt : null,
        });
        store.actions.recordEffect(
          "test",
          {
            id: ("effect_" + i) as EffectId,
            actionId: null,
            wakeId,
            effectClass: "steer",
            kind: "send_message",
            payload: {
              kind: "send_message",
              environmentId: "env" as EnvironmentId,
              threadId: "thread" as ThreadId,
              message: "Proceed",
            },
            payloadDigest: "test",
            gateVerdict: "allow",
            gateReason: "Fixture",
            status: "done",
            t3CommandId: "command_" + i,
            attempts: 1,
            createdAt,
            finishedAt: createdAt,
          },
          spaceId,
        );
      }
    });
    const snapshot = store.getSnapshot();
    const visibleIds = (table: "effect_row" | "wake", limit: number) =>
      database.db
        .prepare(`SELECT id FROM ${table} ORDER BY created_at DESC LIMIT ?`)
        .all(limit)
        .map((row) => row.id);
    expect(snapshot.effects.map((effect) => effect.id)).toEqual(visibleIds("effect_row", 200));
    expect(snapshot.wakes.map((wake) => wake.id)).toEqual(visibleIds("wake", 100));
    expect(snapshot.recentActivity).toHaveLength(100);
    expect(activityCount() - before).toBe(404);
    expect(store.unfinishedWakes().map((wake) => wake.id)).toEqual(["wake_0"]);
    expect(store.actions.hasWorkerEffect("wake_0" as WakeId)).toBe(true);
    expect(store.pendingWakes().map((wake) => wake.receipt)).toEqual([pending]);
  });

  it("retains the newest replies on timestamp ties and never prunes delivery records", () => {
    const { database, store, spaceId } = fixture();
    const receipt = store.queueWake(spaceId, "Retry later", []);
    const cache = store.mutations;
    for (const id of ["old", "new", "newest"]) cache.saveCachedMutation(id, "write", "test", id);
    const now = epochMillis();
    database.db.prepare("UPDATE client_mutation SET created_at=?").run(isoAt(now));
    expect(cache.pruneCachedMutations(now, 2)).toBe(1);
    expect(cache.getCachedMutation("old", "write", "test")).toBeNull();
    expect(cache.getCachedMutation("new", "write", "test")).toBe("new");
    expect(cache.getCachedMutation("newest", "write", "test")).toBe("newest");
    expect(cache.pruneCachedMutations(now + 24 * 60 * 60 * 1000 + 1)).toBe(2);
    expect(store.pendingWakes()[0]?.receipt).toBe(receipt);
  });

  it("only loads unresolved native requests addressed to the same worker", () => {
    const { store, spaceId } = fixture();
    const env = "east" as EnvironmentId;
    const thread = "worker" as ThreadId;
    const request = (
      key: string,
      status: Action["status"],
      source: Action["source"],
      environmentId = env,
      threadId = thread,
    ) =>
      store.actions.upsertAction("test", {
        spaceId,
        environmentId,
        threadId,
        checkId: null,
        source,
        sourceRef: key,
        dedupeKey: key,
        kind: "input",
        rank: 12,
        ask: key,
        summary: "",
        options: [],
        steps: [],
        recommendation: null,
        evidence: [],
        effect: null,
        status,
        snoozedUntil: null,
        resolvedBy: null,
        resolution: null,
        undo: null,
        resolvedAt: null,
      });
    const first = request("first", "open", "t3_request");
    const second = request("second", "snoozed", "t3_workflow");
    request("elsewhere", "open", "t3_request", "west" as EnvironmentId);
    request("sibling", "open", "t3_request", env, "other" as ThreadId);
    request("internal", "open", "engine");
    request("closed", "resolved", "t3_request");
    expect(store.actions.pendingNativeRequests(env, thread).map((a) => a.id)).toEqual([
      first.id,
      second.id,
    ]);
    expect(store.getSnapshot().actions).toHaveLength(6);
  });

  it("counts checks beyond the wake preview and avoids the full snapshot for warm and cold wakes", () => {
    const { store, spaceId } = fixture();
    const actor = "test";
    const goal = store.goals.createGoal({ actor, spaceId, title: "Complete work" });
    const checks = Array.from({ length: 11 }, (_, i) =>
      store.goals.createCheck({
        actor,
        goalId: goal.id,
        decider: "human",
        text: "Milestone " + i,
        verifierConfig: { kind: "none" },
      }),
    );
    store.getSnapshot = () => {
      throw new Error("A wake must not load a full workspace snapshot.");
    };
    const input = { store, spaceId, mirror: {} as FleetMirror, reason: "Review", events: [] };
    const before = computeWakeContextFingerprint(input);
    store.goals.updateCheck(actor, "user", checks[10]!.id, { met: true });
    expect(computeWakeContextFingerprint(input)).not.toBe(before);
    const packet = buildWakePacket(input);
    expect(packet).toContain("1/11 met");
    expect(packet).toContain("Milestone 9");
    expect(packet).not.toContain("Milestone 10");
    expect(buildWakePacket({ ...input, compact: true })).not.toContain("Milestone");
  });
});
