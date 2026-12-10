import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type {
  EchoHello,
  EchoProjectId,
  EchoSnapshot,
  EchoSyncEvent,
  EnvironmentId,
  IsoDateTime,
  ThreadId,
} from "@echo/contracts";
import {
  EchoConnection,
  createHttpEchoTransport,
  type EchoTransport,
} from "./EchoConnection.ts";

function makeHello(revision = 0): EchoHello {
  return {
    serverVersion: "0.1.0",
    apiVersion: 1,
    capabilities: ["actions.inbox", "boards.core", "widgets.custom"],
    masterEnvironmentId: "env_master" as EnvironmentId,
    revision,
  };
}

function makeSnapshot(
  revision = 0,
  homeOrchestratorThreadId: ThreadId | null = null,
): EchoSnapshot {
  return {
    revision,
    homeOrchestratorThreadId,
    projects: [],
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

describe("EchoConnection lifecycle, /pair 401 retry & SSE transport", () => {
  it("recovers from 401 on start() via bounded backoff (1s, 2s, 4s, capped 5s) and transitions to connected", async () => {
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
            throw new Error("Echo RPC echo.hello failed (401): Unauthorized");
          }
          return makeHello(0) as TResult;
        }
        if (method === "echo.sync.snapshot") {
          return makeSnapshot(0, "thr_home_1" as ThreadId) as TResult;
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

    // Attempt 1 (immediate) -> 401 -> unavailable, schedules +1000ms
    await conn.start();
    expect(helloCalls).toBe(1);
    expect(conn.getState().status).toBe("unavailable");
    expect(conn.getState().error).toContain("401");

    // Not yet retried at 999ms
    await vi.advanceTimersByTimeAsync(999);
    expect(helloCalls).toBe(1);

    // Attempt 2 at 1000ms -> 401, schedules +2000ms
    await vi.advanceTimersByTimeAsync(1);
    expect(helloCalls).toBe(2);
    expect(conn.getState().status).toBe("unavailable");

    // Attempt 3 at +2000ms -> 401, schedules +4000ms
    await vi.advanceTimersByTimeAsync(1999);
    expect(helloCalls).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(helloCalls).toBe(3);

    // Attempt 4 at +4000ms -> 401, schedules +5000ms (capped!)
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
    expect(conn.getState().homeOrchestratorThreadId).toBe("thr_home_1");
    expect(subscribedSince).toBe(0);

    // Incoming SSE delta applies cleanly
    streamSink.emit?.({
      type: "delta",
      revision: 1,
      changes: [
        {
          kind: "project",
          value: {
            id: "proj_1" as EchoProjectId,
            name: "Alpha",
            color: "#3b82f6",
            status: "active",
            orchestratorThreadId: null,
            createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
          },
        },
      ],
    });
    expect(conn.getState().revision).toBe(1);
    expect(conn.getState().projects.size).toBe(1);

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
          if (shouldFail) throw new Error("401 Unauthorized");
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
          if (helloCalls <= failCount) throw new Error("401");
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
        changes: [{ kind: "home_orchestrator_thread", threadId: "thr_home_9" }],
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
      changes: [{ kind: "home_orchestrator_thread", threadId: "thr_recovered" as ThreadId }],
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
              changes: [{ kind: "home_orchestrator_thread", threadId: "thr_desktop_4" }],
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
    expect(authContexts).toEqual([
      { method: "POST", url: "https://vps.ts.net/api/echo/rpc" },
    ]);

    const workerTransport = createHttpEchoTransport({
      getBaseUrl: () => "https://worker.ts.net",
      credentials: "omit",
    });
    await expect(workerTransport.call<EchoHello>("echo.hello", {})).rejects.toThrow(
      /Worker mode/i,
    );
  });
});
