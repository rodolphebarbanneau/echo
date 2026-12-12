import { describe, expect, it } from "vite-plus/test";
import type { EchoSnapshot, EchoSyncEvent, ThreadId } from "@echo/contracts";
import { ChangeFeed } from "./ChangeFeed.ts";

function makeSnapshot(revision: number): EchoSnapshot {
  return {
    revision,
    rootOrchestratorThreadId: null,
    spaces: [],
    members: [],
    policies: [],
    rules: [],
    goals: [],
    checks: [],
    links: [],
    actions: [],
    effects: [],
    wakes: [],
    environments: [],
    devices: [],
    deviceGrants: [],
    threadAssignments: [],
    managedThreads: [],
    boards: [],
    boardWidgets: [],
    widgets: [],
    widgetApprovals: [],
    widgetSnapshots: [],
    recentActivity: [],
  };
}

describe("ChangeFeed restart desync and incremental delivery", () => {
  it("forces a full snapshot after server restart when delta buffer is empty and since !== currentRevision", () => {
    const feed = new ChangeFeed();
    // Simulate freshly restarted server whose SQLite revision is 42, delta buffer is empty.
    expect(feed.getDeltasSince(10, 42)).toBeNull();
    expect(feed.getDeltasSince(42, 42)).toEqual([]);

    const received: Array<EchoSyncEvent> = [];
    const unsub = feed.subscribe(
      10,
      () => makeSnapshot(42),
      (ev) => received.push(ev),
    );
    expect(received).toHaveLength(1);
    expect(received[0]?.type).toBe("snapshot");
    if (received[0]?.type === "snapshot") {
      expect(received[0].snapshot.revision).toBe(42);
    }
    unsub();
  });

  it("does not emit snapshot on empty buffer when client is already at currentRevision", () => {
    const feed = new ChangeFeed();
    const received: Array<EchoSyncEvent> = [];
    const unsub = feed.subscribe(
      42,
      () => makeSnapshot(42),
      (ev) => received.push(ev),
    );
    expect(received).toHaveLength(0);

    feed.publish(43, [{ kind: "root_orchestrator_thread", threadId: "thr_root" as ThreadId }]);
    expect(received).toHaveLength(1);
    expect(received[0]?.type).toBe("delta");
    if (received[0]?.type === "delta") {
      expect(received[0].revision).toBe(43);
    }
    unsub();
  });

  it("replays buffered deltas when since is within retained window and falls back to snapshot if too old or ahead", () => {
    const feed = new ChangeFeed();
    feed.publish(10, [{ kind: "root_orchestrator_thread", threadId: "thr_1" as ThreadId }]);
    feed.publish(11, [{ kind: "root_orchestrator_thread", threadId: "thr_2" as ThreadId }]);
    feed.publish(12, [{ kind: "root_orchestrator_thread", threadId: "thr_3" as ThreadId }]);

    // Within window: receives revs 11 and 12
    const inWindow: Array<EchoSyncEvent> = [];
    const u1 = feed.subscribe(
      10,
      () => makeSnapshot(12),
      (ev) => inWindow.push(ev),
    );
    expect(inWindow.map((e) => (e.type === "delta" ? e.revision : "snap"))).toEqual([11, 12]);
    u1();

    // Too old (before oldest - 1 = 9): receives snapshot
    const tooOld: Array<EchoSyncEvent> = [];
    const u2 = feed.subscribe(
      5,
      () => makeSnapshot(12),
      (ev) => tooOld.push(ev),
    );
    expect(tooOld).toHaveLength(1);
    expect(tooOld[0]?.type).toBe("snapshot");
    u2();

    // Ahead of current revision (e.g., DB recreated): receives snapshot
    const ahead: Array<EchoSyncEvent> = [];
    const u3 = feed.subscribe(
      99,
      () => makeSnapshot(12),
      (ev) => ahead.push(ev),
    );
    expect(ahead).toHaveLength(1);
    expect(ahead[0]?.type).toBe("snapshot");
    u3();
  });
});
