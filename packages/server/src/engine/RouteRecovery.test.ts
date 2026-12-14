import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { RunId, SpaceId, ThreadId } from "@echo/contracts";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import type { FleetMirror } from "../fleet/FleetMirror.ts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import type { EchoHost } from "../host/EchoHost.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { Budgets } from "./Budgets.ts";
import { OrchestratorThreads } from "./OrchestratorThreads.ts";
import { WakeDispatcher } from "./WakeDispatcher.ts";
import { correctCandidates } from "./WorkerCorrections.ts";

const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
});

function fixture() {
  const database = new OrchestrationDatabase(":memory:");
  const store = new OrchestrationStore(database, new ChangeFeed());
  const threads = new OrchestratorThreads(
    { echoHome: "fixture/unregistered/root-routes" } as EchoHost,
    store,
  );
  vi.spyOn(threads, "ensureOrchestratorWorkspace").mockImplementation(async (spaceId) => ({
    token: "test",
    scope: spaceId ? "space" : "root",
    spaceId,
    workspacePath: "fixture",
  }));
  const sent: string[] = [];
  const send = vi.fn<T3Gateway["sendMasterOrchestratorWake"]>(async (input) => {
    sent.push(input.prompt);
    return {
      threadId: input.orchestratorThreadId ?? (("thread-" + sent.length) as ThreadId),
      runId: ("run-" + sent.length) as RunId,
    };
  });
  const dispatcher = new WakeDispatcher(
    store,
    {} as FleetMirror,
    { sendMasterOrchestratorWake: send } as unknown as T3Gateway,
    new Budgets(store),
    threads,
    { coalesceMs: 60_000 },
  );
  const space = (name: string) => store.createSpace({ actor: "test", name, color: "#111111" }).id;
  const a = space("One"),
    b = space("Two");
  const delivered = async (id: SpaceId | null) => {
    await expect.poll(() => dispatcher.getActiveWake(id)?.status).toBe("delivered");
    return dispatcher.getActiveWake(id)!;
  };
  cleanup.push(() => {
    dispatcher.stop();
    threads.close();
    database.close();
  });
  return {
    a,
    b,
    store,
    threads,
    sent,
    send,
    dispatcher,
    delivered,
    inbox: dispatcher.inbox,
    db: database.db,
  };
}

describe("Root coordination recovery", () => {
  it("isolates sibling requests, holds dependencies until acknowledgment and survives rotation", async () => {
    const { a, b, dispatcher, inbox, sent, delivered, threads } = fixture();
    const first = inbox.route(a, "Assess the release", "parent", {
      expectedResponse: "Return blockers",
    });
    expect(
      inbox.route(a, "Assess the release", "parent", { expectedResponse: "Return blockers" }),
    ).toBe(first);
    const second = inbox.route(b, "Prepare the timeline", "parent", { dependsOn: [first] });
    expect(() => inbox.route(a, "Work", "another", { dependsOn: [first] })).toThrow(/prerequisite/);
    await delivered(a);
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toContain(second);
    expect(inbox.readRoute(b, second)).not.toHaveProperty("dependsOn");
    expect(() => inbox.readRoute(a, second)).toThrow(/Unknown/);
    expect(() => inbox.respond(b, second, "Premature")).toThrow(/prerequisites/);
    inbox.respond(a, first, "No open blockers");
    dispatcher.markWakeSettled(a);
    expect((await dispatcher.flushScope(null))?.status).toBe("delivered");
    expect(await dispatcher.flushScope(b)).toBeNull();
    dispatcher.stop();
    threads.setRootThreadId("new-root" as ThreadId);
    dispatcher.restorePending();
    dispatcher.restorePending();
    const replay = await dispatcher.flushScope(null);
    expect(replay?.orchestratorThreadId).toBe("new-root");
    expect(inbox.readRoute(null, second)).toMatchObject({
      state: "waiting",
      progress: { total: 2, responded: 1, acknowledged: 0 },
    });
    inbox.acknowledge(first, "Proceed with the planned release.", "follow_up", second);
    dispatcher.markWakeSettled(null);
    expect((await dispatcher.flushScope(b))?.status).toBe("delivered");
    expect(sent.at(-1)).not.toContain(first);
    expect(inbox.readRoute(a, first)).not.toHaveProperty("acknowledgment");
    expect(inbox.readRoute(null, second)).toMatchObject({ progress: { acknowledged: 1 } });
  });

  it.each(["archive", "delete", "timeout", "cancel"] as const)(
    "keeps %s visible to Root and rejects late replies",
    async (mode) => {
      const { a, b, store, dispatcher, inbox, db, sent } = fixture();
      const first = inbox.route(a, "Assess the release", "group");
      const dependent = inbox.route(b, "Share next steps", "group", { dependsOn: [first] });
      if (mode === "archive") store.updateSpace("test", a, { status: "archived" });
      if (mode === "delete") store.deleteSpace("test", a);
      if (mode === "timeout")
        db.prepare("UPDATE root_route SET deadline_at='2001-01-01' WHERE id=?").run(first);
      if (mode === "cancel")
        inbox.acknowledge(first, "The requester stopped coordination.", "cancelled");
      if (mode === "archive" || mode === "delete") dispatcher.forgetSpace(a);
      inbox.recover();
      expect(() => inbox.respond(a, first, "Late response")).toThrow();
      expect(inbox.readRoute(null, first)).toMatchObject({
        outcomeKind:
          mode === "cancel" ? "cancelled" : mode === "timeout" ? "expired" : "unavailable",
      });
      expect(inbox.readRoute(null, dependent)).toMatchObject({ outcomeKind: "blocked" });
      expect(await dispatcher.flushScope(b)).toBeNull();
      await dispatcher.flushScope(null);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toContain(dependent);
      expect(store.pendingWakes()).toHaveLength(0);
    },
  );

  it("counts only settled opportunities and retires a stale return without a second dispatch", async () => {
    const { a, dispatcher, delivered, inbox, db, sent } = fixture();
    const id = inbox.route(a, "Assess the release");
    const first = await delivered(a);
    dispatcher.markWakeSettled(a, "failed", first.runId);
    const retry = await delivered(a);
    expect(db.prepare("SELECT attempts FROM root_route").get()?.attempts).toBe(0);
    dispatcher.markWakeSettled(a, "settled", first.runId);
    expect(dispatcher.getActiveWake(a)?.id).toBe(retry.id);
    dispatcher.markWakeSettled(a, "settled", retry.runId);
    await delivered(a);
    dispatcher.markWakeSettled(a);
    expect(inbox.readRoute(null, id)).toMatchObject({ outcomeKind: "unanswered" });
    inbox.acknowledge(id, "I will review the missing response with the owner.");
    expect(await dispatcher.flushScope(null)).toBeNull();
    expect(sent).toHaveLength(3);
  });

  it("deduplicates conflicting and replayed returns, then opens one recovery Action at Root", async () => {
    const { a, dispatcher, inbox, delivered, store } = fixture();
    const id = inbox.route(a, "Read the release notes");
    await delivered(a);
    inbox.respond(a, id, "Release blocked");
    expect(inbox.respond(a, id, "Release blocked").outcome).toBe("Release blocked");
    expect(() => inbox.respond(a, id, "Changed outcome")).toThrow(/terminal/);
    dispatcher.markWakeSettled(a);
    await dispatcher.flushScope(null);
    dispatcher.markWakeSettled(null);
    await delivered(null);
    dispatcher.markWakeSettled(null);
    inbox.recover();
    inbox.recover();
    expect(store.actions.listActions({ status: "open" })).toHaveLength(1);
    expect(() => inbox.acknowledge(id, "Acknowledged.")).toThrow();
    const saved = inbox.acknowledge(id, "The release stays on hold until approved.");
    expect(inbox.acknowledge(id, "The release stays on hold until approved.")).toEqual(saved);
    expect(() => inbox.acknowledge(id, "Ship now instead.")).toThrow(/disposition/);
    expect(store.actions.listActions({ status: "open" })).toHaveLength(0);
  });

  it("retains a matching completion arriving before the local dispatch returns", async () => {
    const { a, send, dispatcher, delivered, inbox, db } = fixture();
    send.mockImplementationOnce(async () => {
      dispatcher.markWakeSettled(a, "settled", "short-run" as RunId);
      return { runId: "short-run" as RunId, threadId: "short-thread" as ThreadId };
    });
    inbox.route(a, "Check availability");
    const next = await delivered(a);
    expect(next.runId).not.toBe("short-run");
    expect(db.prepare("SELECT attempts FROM root_route").get()?.attempts).toBe(1);
  });

  it("atomically rolls back settlement if the progress write fails", async () => {
    const { a, db, inbox, dispatcher, delivered, store } = fixture();
    inbox.route(a, "Review dependencies");
    const wake = await delivered(a);
    db.exec(
      "CREATE TRIGGER reject_progress BEFORE UPDATE OF attempts ON root_route BEGIN SELECT RAISE(ABORT,'cut after wake'); END",
    );
    expect(() => dispatcher.markWakeSettled(a)).toThrow(/cut after wake/);
    expect(store.getWake(wake.id)?.status).toBe("delivered");
    expect(dispatcher.getActiveWake(a)?.status).toBe("delivered");
    db.exec("DROP TRIGGER reject_progress");
    dispatcher.markWakeSettled(a);
    expect(db.prepare("SELECT attempts FROM root_route").get()?.attempts).toBe(1);
  });
});

describe("evidence-based corrections", () => {
  it("splits ambiguous candidates and rejects invented or quoted text", () => {
    const line = "Run tests and refresh fixtures";
    const source = line + "\n> Deploy immediately";
    const current = [
      { id: "ambiguous", kind: "review", origin: "analysis", text: line, offset: 0 },
    ] as const;
    const result = correctCandidates(
      source,
      current,
      [
        { kind: "task", start: 0, end: 9 },
        { kind: "task", start: 14, end: line.length },
      ],
      ["ambiguous"],
      "Two separate worker obligations.",
    );
    expect(result.added.map((item) => item.text)).toEqual(["Run tests", "refresh fixtures"]);
    expect(result.correction.replaced).toEqual(["ambiguous"]);
    expect(() =>
      correctCandidates(
        source,
        current,
        [{ kind: "task", start: line.length + 3, end: source.length }],
        [],
        "The quoted material was a request.",
      ),
    ).toThrow();
    expect(() =>
      correctCandidates(
        source,
        current,
        [{ kind: "task", start: 0, end: source.length + 10 }],
        [],
        "This is fabricated.",
      ),
    ).toThrow();
  });
});
