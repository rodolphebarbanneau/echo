import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { ECHO_API_VERSION, ECHO_RPC_METHODS } from "@echo/contracts";
import type {
  Action,
  ActionId,
  EchoHello,
  SpaceId,
  EchoSnapshot,
  EchoSyncEvent,
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ThreadId,
} from "@echo/contracts";
import { EchoConnection, createHttpEchoTransport, type EchoTransport } from "./EchoConnection.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function makeHello(revision = 0): EchoHello {
  return {
    serverVersion: "0.1.0",
    apiVersion: ECHO_API_VERSION,
    capabilities: ["actions.inbox", "boards.core", "widgets.custom"],
    masterEnvironmentId: "env_master" as EnvironmentId,
    revision,
  };
}

function makeSnapshot(
  revision = 0,
  rootOrchestratorThreadId: ThreadId | null = null,
): EchoSnapshot {
  return {
    revision,
    rootOrchestratorThreadId,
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

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Supervised assistance deadlines", () => {
  const start = "2026-12-10T10:00:00.000Z" as IsoDateTime;
  function offer(id: string, createdAt = start): Action {
    const environmentId = "env_master" as EnvironmentId;
    return {
      id: id as ActionId,
      spaceId: "team" as SpaceId,
      environmentId,
      threadId: null,
      checkId: null,
      source: "engine",
      sourceRef: id,
      dedupeKey: id,
      kind: "approval",
      rank: 15,
      ask: "Let Echo help?",
      summary: "Show settings",
      options: [{ id: "approve", label: "Approve" }],
      steps: [],
      recommendation: null,
      evidence: [],
      effect: {
        kind: "launch_thread",
        environmentId,
        projectId: "project" as ProjectId,
        prompt: "Show settings",
        purpose: "helper",
        supervisedAssistance: true,
      },
      payloadDigest: "digest",
      status: "open",
      snoozedUntil: null,
      resolvedBy: null,
      resolution: null,
      undo: null,
      createdAt,
      resolvedAt: null,
    };
  }

  it.each(["pointerdown", "keydown", "timer"])(
    "retires stale choices on %s after system sleep without a stream or focus event",
    async (trigger) => {
      vi.useFakeTimers();
      vi.setSystemTime(start);
      const target = new EventTarget();
      vi.stubGlobal("window", target);
      const item = offer("sleep");
      const conn = new EchoConnection({
        async call<TResult>(method: string) {
          return (
            method === "echo.hello"
              ? { ...makeHello(1), serverTimeMs: Date.parse(start) }
              : { ...makeSnapshot(1), actions: [item] }
          ) as TResult;
        },
        subscribe() {
          return () => {};
        },
      });
      await conn.start();
      const seen = vi.fn();
      conn.subscribe(seen);
      vi.advanceTimersByTime(60_000);
      expect(seen).not.toHaveBeenCalled();
      vi.setSystemTime(Date.parse(start) + 42 * 60_000);
      if (trigger === "timer") vi.advanceTimersByTime(30_000);
      else target.dispatchEvent(new Event(trigger));
      expect(conn.getState().actions.get(item.id)).toMatchObject({
        status: "expired",
        options: [],
      });
      expect(seen).toHaveBeenCalledOnce();
      conn.stop();
    },
  );

  it("uses host time to retire open and snoozed offers offline without advancing the cursor", async () => {
    vi.useFakeTimers();
    vi.setSystemTime("2026-12-10T20:00:00.000Z");
    const first = offer("first");
    const ordinary = { ...offer("ordinary"), effect: null };
    const second: Action = {
      ...offer("second", "2026-12-10T10:00:10.000Z" as IsoDateTime),
      status: "snoozed",
      snoozedUntil: "2026-12-10T12:00:00.000Z" as IsoDateTime,
    };
    const calls: string[] = [];
    let emit!: (event: EchoSyncEvent) => void;
    let drop!: (error: Error) => void;
    const conn = new EchoConnection({
      async call<TResult>(method: string) {
        calls.push(method);
        return (
          method === "echo.hello"
            ? { ...makeHello(4), serverTimeMs: Date.parse(start) + 899_999 }
            : { ...makeSnapshot(4), actions: [first, ordinary] }
        ) as TResult;
      },
      subscribe(_since, onEvent, onError) {
        emit = onEvent;
        drop = onError;
        return () => {};
      },
    });
    await conn.start();
    emit({ type: "delta", revision: 5, changes: [{ kind: "action", value: second }] });
    drop(new Error("offline"));
    expect(conn.getState().actions.get(first.id)).toBe(first);
    const listener = vi.fn();
    conn.subscribe(listener);
    vi.advanceTimersByTime(1);
    expect(listener).toHaveBeenCalledTimes(1);
    const visible = conn.getState();
    expect(visible).toMatchObject({ revision: 5, error: "offline" });
    expect(visible.actions.get(first.id)).toMatchObject({
      status: "expired",
      resolvedAt: "2026-12-10T10:15:00.000Z",
      options: [],
      resolvedBy: null,
      resolution: null,
    });
    expect(first.status).toBe("open");
    expect(visible.actions.get(second.id)).toBe(second);
    vi.advanceTimersByTime(9_999);
    expect(conn.getState().actions.get(second.id)?.status).toBe("snoozed");
    vi.advanceTimersByTime(1);
    expect(conn.getState().actions.get(second.id)).toMatchObject({
      status: "expired",
      snoozedUntil: null,
    });
    expect(conn.getState().revision).toBe(5);
    const projected = conn.getState().actions;
    emit({ type: "delta", revision: 6, changes: [{ kind: "automation_pause", value: "hold" }] });
    expect(conn.getState().actions).toBe(projected);
    expect(projected.get(ordinary.id)).toBe(ordinary);
    const accepted: Action = {
      ...first,
      status: "resolved",
      resolvedBy: "user",
      resolution: { optionId: "approve" },
      resolvedAt: "2026-12-10T10:14:59.999Z" as IsoDateTime,
    };
    emit({ type: "delta", revision: 7, changes: [{ kind: "action", value: accepted }] });
    expect(conn.getState().actions.get(first.id)).toBe(accepted);
    expect(calls).toEqual(["echo.hello", "echo.sync.snapshot"]);
    conn.stop();
  });

  it("hides stale replay before publishing, catches suspended timers on wake and clears on stop", async () => {
    vi.useFakeTimers();
    vi.setSystemTime("2026-12-10T10:15:00.000Z");
    const browser = new EventTarget();
    vi.stubGlobal("window", browser);
    const old = offer("old");
    const fresh = offer("new", "2026-12-10T10:15:00.000Z" as IsoDateTime);
    const cursors: Array<number | undefined> = [];
    let emit!: (event: EchoSyncEvent) => void;
    let reconnect!: (reset?: boolean) => void;
    const conn = new EchoConnection({
      async call<TResult>(method: string) {
        return (
          method === "echo.hello" ? { ...makeHello(9), feedEpoch: "master" } : makeSnapshot(7)
        ) as TResult;
      },
      subscribe(since, onEvent, _drop, _open, resume) {
        cursors.push(since);
        emit = onEvent;
        reconnect = resume!;
        return () => {};
      },
    });
    const seen: string[] = [];
    conn.subscribe((state) => {
      const action = state.actions.get(old.id);
      if (action) seen.push(action.status);
    });
    await conn.start();
    reconnect();
    await vi.advanceTimersByTimeAsync(0);
    expect(cursors).toEqual([7, 7]);
    emit({ type: "delta", revision: 8, changes: [{ kind: "action", value: old }] });
    expect(seen).toEqual(["expired"]);
    emit({ type: "delta", revision: 9, changes: [{ kind: "action", value: fresh }] });
    expect(conn.getState().actions.get(fresh.id)?.status).toBe("open");
    vi.setSystemTime("2026-12-10T10:46:00.000Z");
    browser.dispatchEvent(new Event("focus"));
    expect(conn.getState().actions.get(fresh.id)?.status).toBe("expired");
    expect(conn.getState().revision).toBe(9);
    const last = offer("last", "2026-12-10T10:46:00.000Z" as IsoDateTime);
    emit({ type: "snapshot", snapshot: { ...makeSnapshot(10), actions: [old, last] } });
    expect(seen.every((status) => status === "expired")).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
    conn.stop();
    expect(vi.getTimerCount()).toBe(0);
    const stopped = conn.getState();
    vi.advanceTimersByTime(900_000);
    browser.dispatchEvent(new Event("focus"));
    expect(conn.getState()).toBe(stopped);
  });
});

describe("EchoConnection lifecycle, /pair 401 retry & SSE transport", () => {
  it("only consumes delegated machine access after a successful registration", async () => {
    for (const admin of [false, true]) {
      let fail = true;
      const connection = new EchoConnection({
        async call<TResult>(method: string) {
          if (method === "echo.hello")
            return {
              ...makeHello(),
              canAddMachine: true,
              permissions: admin ? ["access:write"] : [],
            } as TResult;
          if (method === "echo.fleet.addWorker" && fail) throw new Error("offline");
          return makeSnapshot() as TResult;
        },
        subscribe: () => () => {},
      });
      await connection.start();
      await expect(connection.call("echo.fleet.addWorker", {})).rejects.toThrow("offline");
      expect(connection.getState().hello?.canAddMachine).toBe(true);
      fail = false;
      await connection.call("echo.fleet.addWorker", {});
      expect(connection.getState().hello?.canAddMachine).toBe(admin);
      connection.stop();
    }
  });

  it("forgets the snapshot after revocation and preserves it on a single denied operation", async () => {
    let status = 200;
    const unsubscribe = vi.fn();
    vi.stubGlobal("fetch", async (_input: unknown, init: RequestInit) => {
      if (status !== 200) return new Response("private response", { status });
      const { method } = JSON.parse(String(init.body));
      return Response.json({
        ok: true,
        result: method === "echo.hello" ? makeHello() : makeSnapshot(42),
      });
    });
    const connection = new EchoConnection({
      ...createHttpEchoTransport({ baseUrl: "https://example.test" }),
      subscribe: () => unsubscribe,
    });
    try {
      await connection.start();
      expect(connection.getState().hydrated).toBe(true);
      status = 403;
      await expect(connection.call("echo.policy.update", {})).rejects.toThrow("403");
      expect(connection.getState().hydrated).toBe(true);
      status = 401;
      await expect(connection.refreshSnapshot()).rejects.toThrow("revoked");
      expect(connection.getState()).toMatchObject({
        status: "unavailable",
        hydrated: false,
        hello: null,
      });
      expect(unsubscribe).toHaveBeenCalledOnce();
    } finally {
      connection.stop();
      vi.unstubAllGlobals();
    }
  });

  it("rejects a different workspace before fetching or publishing any user data", async () => {
    const calls: string[] = [];
    const subscribe = vi.fn(() => () => {});
    const conn = new EchoConnection(
      {
        async call<TResult>(method: string) {
          calls.push(method);
          return makeHello(42) as TResult;
        },
        subscribe,
      },
      "another_master",
    );
    await conn.start();
    expect(calls).toEqual(["echo.hello"]);
    expect(subscribe).not.toHaveBeenCalled();
    expect(conn.getState()).toMatchObject({
      status: "unavailable",
      hydrated: false,
      hello: null,
      error: expect.stringContaining("identity mismatch"),
    });
    conn.stop();
  });

  it("stops before snapshot or stream on an incompatible server API", async () => {
    const calls: string[] = [];
    const subscribe = vi.fn(() => () => {});
    const conn = new EchoConnection({
      async call<TResult>(method: string) {
        calls.push(method);
        return { ...makeHello(1), apiVersion: ECHO_API_VERSION - 1 } as TResult;
      },
      subscribe,
    });
    await conn.start();
    expect(calls).toEqual(["echo.hello"]);
    expect(subscribe).not.toHaveBeenCalled();
    expect(conn.getState()).toMatchObject({
      status: "unavailable",
      hydrated: false,
      error: expect.stringContaining("Incompatible server API"),
    });
    conn.stop();
  });

  it("isolates pending requests and stream callbacks across stop and restart", async () => {
    const first = deferred<EchoHello>();
    let attempts = 0;
    const streams: Array<(event: EchoSyncEvent) => void> = [];
    const conn = new EchoConnection({
      async call<TResult>(method: string) {
        if (method === "echo.hello") {
          attempts += 1;
          return (attempts === 1 ? await first.promise : makeHello(attempts)) as TResult;
        }
        return makeSnapshot(attempts) as TResult;
      },
      subscribe(_since, emit) {
        streams.push(emit);
        return () => {};
      },
    });
    const pending = conn.start();
    conn.stop();
    const restarted = conn.start();
    first.resolve(makeHello(1));
    await Promise.all([pending, restarted]);
    await conn.start();
    expect(conn.getState().hello?.revision).toBe(2);
    expect(streams).toHaveLength(1);
    conn.stop();
    await conn.start();
    streams[0]?.({ type: "snapshot", snapshot: makeSnapshot(99) });
    expect(conn.getState().revision).toBe(3);
    conn.stop();
  });

  it("resnapshots across gaps, discards late callbacks and checks identity after a restore", async () => {
    const streams: Array<{
      emit: (event: EchoSyncEvent) => void;
      reconnect: ((reset?: boolean) => void) | undefined;
    }> = [];
    let snapshot = makeSnapshot(4);
    let hello = makeHello(4);
    const stop = vi.fn();
    const conn = new EchoConnection({
      async call<TResult>(method: string) {
        return (method === "echo.hello" ? hello : snapshot) as TResult;
      },
      subscribe(_since, emit, _error, _open, reconnect) {
        streams.push({ emit, reconnect });
        return stop;
      },
    });
    await conn.start();
    snapshot = makeSnapshot(7, "fresh" as ThreadId);
    streams[0]!.emit({ type: "delta", revision: 7, changes: [] });
    expect(conn.getState().revision).toBe(4);
    await vi.waitFor(() => expect(streams).toHaveLength(2));
    expect(conn.getState().rootOrchestratorThreadId).toBe("fresh");
    streams[0]!.emit({ type: "snapshot", snapshot: makeSnapshot(99) });
    expect(conn.getState().revision).toBe(7);
    snapshot = makeSnapshot(2);
    streams[1]!.reconnect!();
    await vi.waitFor(() => expect(streams).toHaveLength(3));
    expect(conn.getState().revision).toBe(2);
    hello = { ...hello, masterEnvironmentId: "different" as EnvironmentId };
    streams[2]!.reconnect!();
    await vi.waitFor(() => expect(conn.getState().hydrated).toBe(false));
    expect(streams).toHaveLength(3);
    expect(stop).toHaveBeenCalledTimes(3);
    conn.stop();
  });

  it("backs off repeated stream failures without clearing the banner or reloading a healthy snapshot", async () => {
    vi.useFakeTimers();
    const urls: string[] = [];
    let snapshots = 0;
    let epoch = "a";
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.startsWith("/api/echo/events")) {
        urls.push(url);
        return new Response(null, { status: 503 });
      }
      const result =
        JSON.parse(String(init.body)).method === "echo.hello"
          ? { ...makeHello(2), feedEpoch: epoch }
          : makeSnapshot(++snapshots);
      return Response.json({ ok: true, result });
    });
    const connection = new EchoConnection(createHttpEchoTransport({ credentials: "omit" }));
    await connection.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(connection.getState().error).toContain("503");
    const states: Array<string | null> = [];
    connection.subscribe((state) => states.push(state.error));
    await vi.advanceTimersByTimeAsync(2999);
    expect(urls).toEqual(["/api/echo/events?since=1&epoch=a", "/api/echo/events?since=1&epoch=a"]);
    expect(snapshots).toBe(1);
    epoch = "b";
    await vi.advanceTimersByTimeAsync(1);
    expect(urls[2]).toBe("/api/echo/events?since=2&epoch=b");
    expect(snapshots).toBe(2);
    expect(states).not.toContain(null);
    connection.stop();
  });

  it("reports an origin mismatch without invalidating the workspace grant", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json(
        {
          ok: false,
          error: { code: "origin_mismatch", reason: "Check the host URL." },
        },
        { status: 403 },
      ),
    );
    await expect(createHttpEchoTransport().call("echo.hello", {})).rejects.toThrow(
      "Check the host URL.",
    );
  });

  it("refreshes consecutive automation changes when the stream drops during Stop all", async () => {
    const control = ECHO_RPC_METHODS.orchestratorControlAutomation;
    const stop = deferred<void>();
    let snapshots = 0;
    let pause: string | null = null;
    let drop!: (error: Error) => void;
    let open: (() => void) | undefined;
    const conn = new EchoConnection({
      async call<TResult>(method: string) {
        if (method === "echo.hello") return makeHello(1) as TResult;
        if (method === control) {
          await stop.promise;
          return {
            paused: pause !== null,
            pauseId: pause,
            interrupted: 0,
            failures: [],
          } as TResult;
        }
        return { ...makeSnapshot(++snapshots), automationPause: pause } as TResult;
      },
      subscribe(_since, _emit, onError, onOpen) {
        drop = onError;
        open = onOpen;
        return () => {};
      },
    });
    await conn.start();
    const stopping = conn.call(control, { operation: "stop" });
    drop(new Error("Stream down"));
    pause = "pause_1";
    stop.resolve();
    await stopping;
    await vi.waitFor(() => expect(conn.getState().automationPause).toBe("pause_1"));
    expect(conn.getState().error).toBe("Stream down");

    pause = null;
    await conn.call(control, { operation: "resume", pauseId: "pause_1" });
    await vi.waitFor(() => expect(conn.getState().automationPause).toBeNull());
    expect(conn.getState().error).toBe("Stream down");
    expect(snapshots).toBe(3);

    open?.();
    expect(conn.getState().error).toBeNull();
    pause = "pause_2";
    await conn.call(control, { operation: "pause" });
    expect(snapshots).toBe(3);
    expect(conn.getState().automationPause).toBeNull();
    conn.stop();
  });

  it("refreshes a rotated token after a resume conflict even with a healthy stream", async () => {
    let snapshots = 0;
    const conn = new EchoConnection({
      async call<TResult>(method: string) {
        if (method === "echo.hello") return makeHello(1) as TResult;
        if (method === ECHO_RPC_METHODS.orchestratorControlAutomation)
          throw new Error("The pause changed.");
        return { ...makeSnapshot(++snapshots), automationPause: `pause_${snapshots}` } as TResult;
      },
      subscribe: () => () => {},
    });
    await conn.start();
    await expect(
      conn.call(ECHO_RPC_METHODS.orchestratorControlAutomation, {
        operation: "resume",
        pauseId: "pause_1",
      }),
    ).rejects.toThrow("The pause changed.");
    await vi.waitFor(() => expect(conn.getState().automationPause).toBe("pause_2"));
    expect(conn.getState().error).toBeNull();
    conn.stop();
  });

  it("uses the current stream warning when manual snapshots arrive out of order", async () => {
    const first = deferred<EchoSnapshot>();
    const second = deferred<EchoSnapshot>();
    const third = deferred<EchoSnapshot>();
    const replies = [first, second, third];
    let initial = true;
    let drop!: (error: Error) => void;
    let open: (() => void) | undefined;
    const conn = new EchoConnection({
      async call<TResult>(method: string) {
        if (method === "echo.hello") return makeHello(1) as TResult;
        if (!initial) return (await replies.shift()!.promise) as TResult;
        initial = false;
        return makeSnapshot(1) as TResult;
      },
      subscribe(_since, _emit, onError, onOpen) {
        drop = onError;
        open = onOpen;
        return () => {};
      },
    });
    await conn.start();
    const older = conn.refreshSnapshot();
    const newer = conn.refreshSnapshot();
    drop(new Error("Stream dropped during refresh"));
    second.resolve({ ...makeSnapshot(3), automationPause: "new" });
    await newer;
    first.resolve({ ...makeSnapshot(2), automationPause: "old" });
    await older;
    expect(conn.getState()).toMatchObject({
      revision: 3,
      automationPause: "new",
      error: "Stream dropped during refresh",
    });
    const recovered = conn.refreshSnapshot();
    open?.();
    third.resolve(makeSnapshot(4));
    await recovered;
    expect(conn.getState()).toMatchObject({ revision: 4, automationPause: null, error: null });
    conn.stop();
  });

  it("applies manual snapshots to the live state without rolling back newer events", async () => {
    const pending = deferred<EchoSnapshot>();
    let calls = 0;
    const streams: Array<(event: EchoSyncEvent) => void> = [];
    const conn = new EchoConnection({
      async call<TResult>(method: string) {
        if (method === "echo.hello") return makeHello(1) as TResult;
        calls += 1;
        if (calls === 2) return (await pending.promise) as TResult;
        return makeSnapshot(calls, "manual" as ThreadId) as TResult;
      },
      subscribe(_since, emit) {
        streams.push(emit);
        return () => {};
      },
    });
    await conn.start();
    const refresh = conn.refreshSnapshot();
    streams[0]?.({ type: "delta", revision: 2, changes: [] });
    pending.resolve(makeSnapshot(1));
    await refresh;
    expect(conn.getState().revision).toBe(2);
    await conn.refreshSnapshot();
    streams[0]?.({ type: "snapshot", snapshot: makeSnapshot(2) });
    expect(conn.getState().revision).toBe(3);
    streams[0]?.({ type: "delta", revision: 4, changes: [] });
    expect(conn.getState().rootOrchestratorThreadId).toBe("manual");
    conn.stop();
  });

  it("reconnects a silent desktop stream after three missed heartbeats and keeps its cursor", async () => {
    vi.useFakeTimers();
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const fetch = vi.fn(
      async (_url: string, options: RequestInit) =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              stream = controller;
              options.signal!.addEventListener("abort", () =>
                controller.error(new Error("aborted")),
              );
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    );
    vi.stubGlobal("fetch", fetch);
    const errors = vi.fn();
    const off = createHttpEchoTransport({ credentials: "omit" }).subscribe(5, vi.fn(), errors);
    await vi.advanceTimersByTimeAsync(0);
    stream.enqueue(
      new TextEncoder().encode('data: {"type":"delta","revision":6,"changes":[]}\n\n'),
    );
    await vi.advanceTimersByTimeAsync(50_000);
    stream.enqueue(new TextEncoder().encode(": keepalive\n\n"));
    await vi.advanceTimersByTimeAsync(64_999);
    expect(errors).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1001);
    expect(errors).toHaveBeenCalledOnce();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "/api/echo/events?since=5",
      "/api/echo/events?since=6",
    ]);
    off();
    await vi.advanceTimersByTimeAsync(70_000);
    expect(errors).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("resyncs after malformed SSE and discards later frames from the broken stream", async () => {
    vi.useFakeTimers();
    const delta = JSON.stringify({ type: "delta", revision: 7, changes: [] });
    const fetch = vi.fn(
      async (_url: string) =>
        new Response(`data: {"type":"delta","revision":6}\n\ndata: ${delta}\n\n`, {
          headers: { "content-type": "text/event-stream" },
        }),
    );
    vi.stubGlobal("fetch", fetch);
    const events = vi.fn();
    const errors = vi.fn();
    const transport = createHttpEchoTransport({ credentials: "omit" });
    const unsubscribe = transport.subscribe(5, events, errors);
    await vi.advanceTimersByTimeAsync(0);
    expect(events).not.toHaveBeenCalled();
    expect(errors).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "/api/echo/events?since=5",
      "/api/echo/events",
    ]);
    unsubscribe();
  });

  it("reports an Echo resource 404 separately from a missing Master endpoint", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json(
        { ok: false, error: { code: "not_found", reason: "Goal not found." } },
        { status: 404 },
      ),
    );
    await expect(createHttpEchoTransport().call("echo.goals.update", {})).rejects.toThrow(
      "Goal not found.",
    );
  });

  it("recovers from 503 on start() via bounded backoff (1s, 2s, 4s, capped 5s) and transitions to connected", async () => {
    vi.useFakeTimers();

    let helloCalls = 0;
    let subscribedSince: number | undefined;
    const streamSink: { emit: ((event: EchoSyncEvent) => void) | null } = { emit: null };
    const unsubscribeSpy = vi.fn();

    const transport: EchoTransport = {
      async call<TResult>(method: string): Promise<TResult> {
        if (method === "echo.hello") {
          helloCalls += 1;
          if (helloCalls <= 4) {
            throw new Error("Echo RPC echo.hello failed (503): Unavailable");
          }
          return makeHello(0) as TResult;
        }
        if (method === "echo.sync.snapshot") {
          return makeSnapshot(0, "thr_root_1" as ThreadId) as TResult;
        }
        throw new Error(`Unexpected method: ${method}`);
      },
      subscribe(since, onEvent) {
        subscribedSince = since;
        streamSink.emit = onEvent;
        return unsubscribeSpy;
      },
    };

    const conn = new EchoConnection(transport);

    // Attempt 1 (immediate) -> 503 -> unavailable, schedules +1000ms
    await conn.start();
    expect(helloCalls).toBe(1);
    expect(conn.getState().status).toBe("unavailable");
    expect(conn.getState().error).toContain("503");

    // Not yet retried at 999ms
    await vi.advanceTimersByTimeAsync(999);
    expect(helloCalls).toBe(1);

    // Attempt 2 at 1000ms -> 503, schedules +2000ms
    await vi.advanceTimersByTimeAsync(1);
    expect(helloCalls).toBe(2);
    expect(conn.getState().status).toBe("unavailable");

    // Attempt 3 at +2000ms -> 503, schedules +4000ms
    await vi.advanceTimersByTimeAsync(1999);
    expect(helloCalls).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(helloCalls).toBe(3);

    // Attempt 4 at +4000ms -> 503, schedules +5000ms (capped!)
    await vi.advanceTimersByTimeAsync(3999);
    expect(helloCalls).toBe(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(helloCalls).toBe(4);

    // Attempt 5 at +5000ms (capped at 5s, NOT 8s) -> succeeds!
    await vi.advanceTimersByTimeAsync(4999);
    expect(helloCalls).toBe(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(helloCalls).toBe(5);
    expect(conn.getState().status).toBe("connected");
    expect(conn.getState().error).toBeNull();
    expect(conn.getState().rootOrchestratorThreadId).toBe("thr_root_1");
    expect(subscribedSince).toBe(0);

    // Incoming SSE delta applies cleanly
    streamSink.emit?.({
      type: "delta",
      revision: 1,
      changes: [
        {
          kind: "space",
          value: {
            id: "proj_1" as SpaceId,
            name: "Alpha",
            color: "#3b82f6",
            status: "active",
            description: "",
            pinned: false,
            position: 0,
            icon: null,
            updatedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
            orchestratorThreadId: null,
            createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
          },
        },
      ],
    });
    expect(conn.getState().revision).toBe(1);
    expect(conn.getState().spaces.size).toBe(1);

    conn.stop();
    expect(unsubscribeSpy).toHaveBeenCalledTimes(1);
    expect(conn.getState().status).toBe("disconnected");
  });

  it("supports immediate retryNow() and ignores retryNow() once connected", async () => {
    vi.useFakeTimers();

    let shouldFail = true;
    let calls = 0;
    const transport: EchoTransport = {
      async call<TResult>(method: string): Promise<TResult> {
        if (method === "echo.hello") {
          calls += 1;
          if (shouldFail) throw new Error("503 Unavailable");
          return makeHello(2) as TResult;
        }
        return makeSnapshot(2) as TResult;
      },
      subscribe() {
        return () => {};
      },
    };

    const conn = new EchoConnection(transport);
    await conn.start();
    expect(conn.getState().status).toBe("unavailable");
    expect(calls).toBe(1);

    // Auth finishes before backoff timer fires -> retryNow() connects immediately
    shouldFail = false;
    conn.retryNow();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toBe(2);
    expect(conn.getState().status).toBe("connected");

    // Calling retryNow() while already connected is a no-op
    conn.retryNow();
    await Promise.resolve();
    expect(calls).toBe(2);

    conn.stop();
  });

  it("triggers retryNow() on browser focus, online, and visibilitychange events and detaches on stop()", async () => {
    vi.useFakeTimers();

    const winListeners = new Map<string, Set<() => void>>();
    const docListeners = new Map<string, Set<() => void>>();
    let visibilityState = "hidden";

    vi.stubGlobal("window", {
      addEventListener(type: string, fn: () => void) {
        const set = winListeners.get(type) ?? new Set();
        set.add(fn);
        winListeners.set(type, set);
      },
      removeEventListener(type: string, fn: () => void) {
        winListeners.get(type)?.delete(fn);
      },
    });
    vi.stubGlobal("document", {
      get visibilityState() {
        return visibilityState;
      },
      addEventListener(type: string, fn: () => void) {
        const set = docListeners.get(type) ?? new Set();
        set.add(fn);
        docListeners.set(type, set);
      },
      removeEventListener(type: string, fn: () => void) {
        docListeners.get(type)?.delete(fn);
      },
    });

    let failCount = 2;
    let helloCalls = 0;
    const transport: EchoTransport = {
      async call<TResult>(method: string): Promise<TResult> {
        if (method === "echo.hello") {
          helloCalls += 1;
          if (helloCalls <= failCount) throw new Error("503");
          return makeHello(1) as TResult;
        }
        return makeSnapshot(1) as TResult;
      },
      subscribe() {
        return () => {};
      },
    };

    const conn = new EchoConnection(transport);
    await conn.start();
    expect(helloCalls).toBe(1);
    expect(conn.getState().status).toBe("unavailable");

    // Hidden visibilitychange should NOT trigger retry
    for (const fn of docListeners.get("visibilitychange") ?? []) fn();
    await Promise.resolve();
    expect(helloCalls).toBe(1);

    // Focus event triggers retry #2 (still fails)
    for (const fn of winListeners.get("focus") ?? []) fn();
    await Promise.resolve();
    await Promise.resolve();
    expect(helloCalls).toBe(2);
    expect(conn.getState().status).toBe("unavailable");

    // Visible visibilitychange triggers retry #3 -> succeeds!
    visibilityState = "visible";
    for (const fn of docListeners.get("visibilitychange") ?? []) fn();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(helloCalls).toBe(3);
    expect(conn.getState().status).toBe("connected");

    // stop() detaches all browser listeners
    conn.stop();
    expect(winListeners.get("focus")?.size ?? 0).toBe(0);
    expect(winListeners.get("online")?.size ?? 0).toBe(0);
    expect(docListeners.get("visibilitychange")?.size ?? 0).toBe(0);
  });

  it("createHttpEchoTransport.subscribe sends ?since=0 and reconnects SSE with updated revision on error", async () => {
    vi.useFakeTimers();

    const openedUrls: Array<string> = [];
    const instances: Array<{
      url: string;
      onopen: (() => void) | null;
      onmessage: ((ev: { data: string }) => void) | null;
      onerror: (() => void) | null;
      closed: boolean;
      close: () => void;
    }> = [];

    class FakeEventSource {
      url: string;
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      closed = false;

      constructor(url: string) {
        this.url = url;
        openedUrls.push(url);
        instances.push(this);
      }

      close() {
        this.closed = true;
      }
    }

    vi.stubGlobal("EventSource", FakeEventSource);

    const transport = createHttpEchoTransport({ baseUrl: "http://127.0.0.1:3773" });
    const received: Array<EchoSyncEvent> = [];
    const unsubscribe = transport.subscribe(
      0,
      (ev) => received.push(ev),
      () => {},
    );

    // Must preserve ?since=0 so a fresh revision-0 DB does NOT send a duplicate snapshot!
    expect(openedUrls).toEqual(["http://127.0.0.1:3773/api/echo/events?since=0"]);

    // Receive delta rev 3
    instances[0]?.onmessage?.({
      data: JSON.stringify({
        type: "delta",
        revision: 3,
        changes: [{ kind: "root_orchestrator_thread", threadId: "thr_root_9" }],
      }),
    });
    expect(received.length).toBe(1);

    // Simulate drop -> surfaces error via onError and reconnects after 1000ms with ?since=3
    const streamErrors: Array<string> = [];
    const unsubscribe2 = transport.subscribe(
      0,
      () => {},
      (err) => streamErrors.push(err.message),
    );
    instances[0]?.onerror?.();
    expect(instances[0]?.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(openedUrls).toEqual([
      "http://127.0.0.1:3773/api/echo/events?since=0",
      "http://127.0.0.1:3773/api/echo/events?since=0",
      "http://127.0.0.1:3773/api/echo/events?since=3",
    ]);

    instances[1]?.onerror?.();
    expect(streamErrors.some((msg) => msg.includes("disconnected"))).toBe(true);

    unsubscribe();
    unsubscribe2();
    expect(instances[2]?.closed).toBe(true);
  });

  it("extracts JSON envelope.error.reason on non-2xx RPC responses and clears transient stream error on next delta", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 403,
        statusText: "Forbidden",
        text: async () =>
          JSON.stringify({
            ok: false,
            error: { code: "insufficient_scope", reason: "Missing scope settings:write" },
          }),
      })),
    );
    const httpTransport = createHttpEchoTransport({ baseUrl: "http://127.0.0.1:3773" });
    await expect(httpTransport.call("echo.policy.update", {})).rejects.toThrow(
      "Missing scope settings:write",
    );

    const sink: {
      emitEvent: ((ev: EchoSyncEvent) => void) | null;
      emitErr: ((err: Error) => void) | null;
    } = { emitEvent: null, emitErr: null };
    const conn = new EchoConnection({
      async call<TResult>(method: string): Promise<TResult> {
        if (method === "echo.hello") return makeHello(1) as TResult;
        return makeSnapshot(1) as TResult;
      },
      subscribe(_since, onEvent, onError) {
        sink.emitEvent = onEvent;
        sink.emitErr = onError;
        return () => {};
      },
    });
    await conn.start();
    expect(conn.getState().error).toBeNull();

    sink.emitErr?.(new Error("Stream dropped"));
    expect(conn.getState().error).toBe("Stream dropped");

    sink.emitEvent?.({
      type: "delta",
      revision: 2,
      changes: [{ kind: "root_orchestrator_thread", threadId: "thr_recovered" as ThreadId }],
    });
    expect(conn.getState().error).toBeNull();
    expect(conn.getState().revision).toBe(2);
    conn.stop();
  });

  it("supports dynamic getBaseUrl, credentials:'omit', Bearer auth headers, and fetch-based SSE streaming for Electron Desktop", async () => {
    const encoder = new TextEncoder();
    const fetchCalls: Array<{
      readonly url: string;
      readonly method: string;
      readonly credentials: RequestCredentials | undefined;
      readonly headers: Record<string, string>;
    }> = [];

    const sseBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(": keepalive\n\n"));
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              type: "delta",
              revision: 4,
              changes: [{ kind: "root_orchestrator_thread", threadId: "thr_desktop_4" }],
            })}\n\n`,
          ),
        );
      },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) => {
        fetchCalls.push({
          url: input,
          method: init?.method ?? "GET",
          credentials: init?.credentials,
          headers: (init?.headers ?? {}) as Record<string, string>,
        });
        if (input.endsWith("/api/echo/rpc")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ ok: true, result: makeHello(3) }),
          };
        }
        return {
          ok: true,
          status: 200,
          body: sseBody,
        };
      }),
    );

    let currentPort = 41234;
    const transport = createHttpEchoTransport({
      getBaseUrl: () => `http://127.0.0.1:${currentPort}/`,
      credentials: "omit",
      getAuthHeaders: async () => ({ authorization: "Bearer desktop-secret-token" }),
    });

    const hello = await transport.call<EchoHello>("echo.hello", {});
    expect(hello.revision).toBe(3);
    expect(fetchCalls[0]).toMatchObject({
      url: "http://127.0.0.1:41234/api/echo/rpc",
      method: "POST",
      credentials: "omit",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer desktop-secret-token",
      },
    });

    currentPort = 41235;
    const received: Array<EchoSyncEvent> = [];
    const unsubscribe = transport.subscribe(
      3,
      (ev) => received.push(ev),
      () => {},
    );

    await vi.waitFor(() => {
      expect(received).toHaveLength(1);
    });
    expect(fetchCalls[1]).toMatchObject({
      url: "http://127.0.0.1:41235/api/echo/events?since=3",
      method: "GET",
      credentials: "omit",
      headers: {
        accept: "text/event-stream",
        authorization: "Bearer desktop-secret-token",
      },
    });
    expect(received[0]).toMatchObject({ type: "delta", revision: 4 });
    unsubscribe();
  });

  it("passes per-request method and URL context to getAuthHeaders (DPoP) and reports 404 worker mode clearly", async () => {
    const authContexts: Array<{ readonly method: string; readonly url: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        if (input.includes("worker.ts.net")) {
          return {
            ok: false,
            status: 404,
            statusText: "Not Found",
            text: async () => "Not Found",
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, result: makeHello(9) }),
        };
      }),
    );

    const vpsTransport = createHttpEchoTransport({
      getBaseUrl: () => "https://vps.ts.net/",
      getCredentials: () => "omit",
      getAuthHeaders: async (ctx) => {
        authContexts.push(ctx);
        return {
          authorization: "DPoP access-tok",
          dpop: `proof:${ctx.method}:${ctx.url}`,
        };
      },
    });

    const hello = await vpsTransport.call<EchoHello>("echo.hello", {});
    expect(hello.revision).toBe(9);
    expect(authContexts).toEqual([{ method: "POST", url: "https://vps.ts.net/api/echo/rpc" }]);

    const workerTransport = createHttpEchoTransport({
      getBaseUrl: () => "https://worker.ts.net",
      credentials: "omit",
    });
    await expect(workerTransport.call<EchoHello>("echo.hello", {})).rejects.toThrow(
      /does not host an Echo workspace/i,
    );
  });
});
