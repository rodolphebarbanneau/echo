// oxlint-disable effecttsgo/global-fetch, effecttsgo/global-timers, effecttsgo/crypto-random-uuid -- Browser transport owns the fetch and reconnect lifecycle outside an Effect runtime.
import {
  assistanceExpiresAt,
  ECHO_API_VERSION,
  ECHO_RPC_METHODS,
  type Action,
  type ActionId,
  type ClientMutationId,
  EchoHello,
  type EchoRpcMethod,
  type EchoSnapshot,
  EchoSyncEvent,
  type IsoDateTime,
} from "@echo/contracts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { applySyncEvent, emptyEchoState, type EchoClientState } from "../sync/changeFeed.ts";

export type EchoStateListener = (state: EchoClientState) => void;

export interface EchoTransport {
  readonly call: <TResult>(method: EchoRpcMethod, payload: unknown) => Promise<TResult>;
  readonly subscribe: (
    since: number | undefined,
    onEvent: (event: EchoSyncEvent) => void,
    onError: (error: Error) => void,
    onOpen?: () => void,
    reconnect?: (reset?: boolean) => void,
    cursor?: { readonly epoch?: string | undefined; readonly attempt: number },
  ) => () => void;
}

// The server emits a comment every 20 seconds. Allow three missed
// heartbeats before resuming the desktop stream from its last cursor.
const STREAM_IDLE_MS = 65_000;
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 5_000;
const isEchoHello = Schema.is(EchoHello);
const isSyncEvent = Schema.is(EchoSyncEvent);

class WorkspaceAccessError extends Schema.TaggedError<
  WorkspaceAccessError,
  { readonly brand: unique symbol }
>()("WorkspaceAccessError", {}) {
  override get message() {
    return "Workspace authorization expired or was revoked. Pair again to reconnect.";
  }
}
const isWorkspaceAccessError = Schema.is(WorkspaceAccessError);

function computeRetryDelayMs(attempt: number): number {
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, attempt));
}

export function createMutationId(): ClientMutationId {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID() as ClientMutationId;
  // Local network HTTP contexts expose getRandomValues but not randomUUID.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("") as ClientMutationId;
}

export interface EchoTransportAuthContext {
  readonly method: "GET" | "POST";
  readonly url: string;
}

/**
 * HTTP + SSE transport against `/api/echo/rpc` and `/api/echo/events`.
 * Supports same-origin browser cookies (`credentials: "include"`) as well as cross-origin
 * Electron Desktop / remote VPS Bearer and DPoP auth (`credentials: "omit"` + per-request
 * `getAuthHeaders`, streaming SSE via `fetch` so auth headers never leak into URLs).
 */
export function createHttpEchoTransport(options?: {
  readonly baseUrl?: string;
  readonly getBaseUrl?: () => string;
  readonly credentials?: RequestCredentials;
  readonly getCredentials?: () => RequestCredentials;
  readonly getAuthHeaders?: (
    context: EchoTransportAuthContext,
  ) => Promise<Record<string, string>> | Record<string, string>;
}): EchoTransport {
  const resolveCredentials = (): RequestCredentials =>
    options?.getCredentials ? options.getCredentials() : (options?.credentials ?? "include");
  const resolveBaseUrl = (): string => {
    const raw = options?.getBaseUrl ? options.getBaseUrl() : (options?.baseUrl ?? "");
    return raw.replace(/\/+$/u, "");
  };

  return {
    async call<TResult>(method: EchoRpcMethod, payload: unknown): Promise<TResult> {
      const baseUrl = resolveBaseUrl();
      const url = `${baseUrl}/api/echo/rpc`;
      const credentials = resolveCredentials();
      const authHeaders = (await options?.getAuthHeaders?.({ method: "POST", url })) ?? {};
      const response = await fetch(url, {
        method: "POST",
        redirect: "error",
        credentials,
        headers: {
          "content-type": "application/json",
          ...authHeaders,
        },
        body: JSON.stringify({ method, payload }),
      });
      if (!response.ok) {
        if (response.status === 401) {
          await response.body?.cancel().catch(() => undefined);
          throw new WorkspaceAccessError();
        }
        const text = await response.text().catch(() => response.statusText);
        let parsedReason: string | null = null;
        let originMismatch = false;
        try {
          const parsed = JSON.parse(text) as {
            readonly error?: { readonly code?: unknown; readonly reason?: unknown };
          };
          originMismatch = parsed?.error?.code === "origin_mismatch";
          if (typeof parsed?.error?.reason === "string" && parsed.error.reason.trim().length > 0) {
            parsedReason = parsed.error.reason.trim();
          }
        } catch {
          // A proxy error body may contain sensitive connection details.
        }
        if (
          response.status === 403 &&
          !originMismatch &&
          (method === "echo.hello" || method === "echo.sync.snapshot")
        )
          throw new WorkspaceAccessError();
        if (parsedReason) throw new Error(parsedReason);
        if (response.status === 404 || response.status === 405) {
          throw new Error(
            "This machine does not host an Echo workspace. Choose a workspace host or install Echo here.",
          );
        }
        throw new Error(`Echo RPC ${method} failed (${response.status}).`);
      }
      const envelope = (await response.json()) as {
        readonly ok: boolean;
        readonly result?: TResult;
        readonly error?: { readonly code: string; readonly reason: string };
      };
      if (!envelope.ok) {
        throw new Error(envelope.error?.reason ?? `Echo RPC ${method} failed`);
      }
      return envelope.result as TResult;
    },

    subscribe(since, onEvent, onError, onOpen, reconnect, cursor) {
      let closed = false;
      let retryTimer: ReturnType<typeof setTimeout> | null = null;
      let eventSource: EventSource | null = null;
      let activeAbort: AbortController | null = null;
      let currentSince = since;
      let retryAttempt = cursor?.attempt ?? 0;
      const eventUrl = () => {
        const url = resolveBaseUrl() + "/api/echo/events";
        if (currentSince === undefined || currentSince < 0) return url;
        return (
          url +
          "?since=" +
          currentSince +
          (cursor?.epoch ? "&epoch=" + encodeURIComponent(cursor.epoch) : "")
        );
      };

      const useFetchStream =
        typeof options?.getAuthHeaders === "function" ||
        resolveCredentials() === "omit" ||
        typeof EventSource === "undefined";

      const handleParsedEvent = (rawData: string) => {
        try {
          const event: unknown = JSON.parse(rawData);
          if (!isSyncEvent(event)) throw new Error("Invalid Echo live event.");
          onEvent(event);
          currentSince =
            event.type === "snapshot"
              ? event.snapshot.revision
              : Math.max(currentSince ?? 0, event.revision);
        } catch (error) {
          // A bad frame cannot be skipped safely. Get a fresh snapshot on reconnect.
          currentSince = undefined;
          throw error;
        }
      };

      const scheduleReconnect = (reconnectFn: () => void) => {
        if (closed) return;
        const delayMs = computeRetryDelayMs(retryAttempt);
        retryAttempt += 1;
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (reconnect) reconnect(currentSince === undefined);
          else reconnectFn();
        }, delayMs);
      };

      const connectFetchSse = async () => {
        if (closed) return;
        const controller = new AbortController();
        activeAbort = controller;
        let idle: ReturnType<typeof setTimeout> | undefined;
        const armWatchdog = () => {
          clearTimeout(idle);
          idle = setTimeout(() => {
            if (closed || activeAbort !== controller) return;
            controller.abort();
            onError(new Error("Echo live event stream timed out. Reconnecting…"));
            scheduleReconnect(() => void connectFetchSse());
          }, STREAM_IDLE_MS);
        };
        const clearWatchdog = () => clearTimeout(idle);
        controller.signal.addEventListener("abort", clearWatchdog, { once: true });
        try {
          const credentials = resolveCredentials();
          const url = eventUrl();
          const authHeaders = (await options?.getAuthHeaders?.({ method: "GET", url })) ?? {};
          if (closed) return;
          armWatchdog();
          const response = await fetch(url, {
            method: "GET",
            redirect: "error",
            credentials,
            headers: {
              accept: "text/event-stream",
              ...authHeaders,
            },
            signal: controller.signal,
          });
          if (closed || controller.signal.aborted) return;
          if (!response.ok) {
            if (response.status === 401 || response.status === 403)
              throw new WorkspaceAccessError();
            throw new Error(`Echo live event stream failed (${response.status})`);
          }
          const contentType = response.headers?.get("content-type");
          if (contentType && !/^text\/event-stream(?:;|$)/iu.test(contentType)) {
            throw new Error("Echo live event stream returned an unexpected content type.");
          }
          if (!response.body) {
            throw new Error("Echo live event stream response has no readable body");
          }
          retryAttempt = 0;
          onOpen?.();
          const reader = response.body.getReader();
          const decoder = new TextDecoder("utf-8");
          let buffer = "";

          const flushFrame = (rawFrame: string) => {
            const dataLines: Array<string> = [];
            for (const line of rawFrame.split(/\r?\n/u)) {
              if (line.length === 0 || line.startsWith(":")) continue;
              if (line.startsWith("data:")) {
                dataLines.push(line.slice(5).replace(/^ /u, ""));
              }
            }
            if (dataLines.length === 0) return;
            handleParsedEvent(dataLines.join("\n"));
          };

          for (;;) {
            if (closed) break;
            const { done, value } = await reader.read();
            if (controller.signal.aborted) return;
            if (done || closed) break;
            armWatchdog();
            buffer += decoder.decode(value, { stream: true });
            const frames = buffer.split(/\r?\n\r?\n/u);
            buffer = frames.pop() ?? "";
            for (const frame of frames) {
              if (closed) break;
              if (frame.trim().length > 0) {
                flushFrame(frame);
              }
            }
          }
          if (!closed) {
            // An unterminated SSE frame is incomplete. Resume from the last delivered event.
            throw new Error("Echo live event stream disconnected; reconnecting...");
          }
        } catch (error) {
          if (closed || controller.signal.aborted) return;
          controller.abort();
          onError(error instanceof Error ? error : new Error(String(error)));
          scheduleReconnect(() => {
            void connectFetchSse();
          });
        } finally {
          clearWatchdog();
          controller.signal.removeEventListener("abort", clearWatchdog);
          if (activeAbort === controller) {
            activeAbort = null;
          }
        }
      };

      const connectEventSource = () => {
        if (closed) return;
        const credentials = resolveCredentials();
        const url = eventUrl();
        if (typeof EventSource === "undefined") {
          onError(new Error("EventSource unavailable in this runtime"));
          return;
        }
        const source = new EventSource(url, { withCredentials: credentials === "include" });
        eventSource = source;
        const disconnect = (error: Error) => {
          if (closed || eventSource !== source) return;
          source.close();
          eventSource = null;
          onError(error);
          scheduleReconnect(connectEventSource);
        };
        source.onopen = () => {
          if (closed || eventSource !== source) return;
          retryAttempt = 0;
          onOpen?.();
        };
        source.onmessage = (msg) => {
          if (closed || eventSource !== source) return;
          retryAttempt = 0;
          try {
            handleParsedEvent(msg.data as string);
          } catch (error) {
            disconnect(error instanceof Error ? error : new Error(String(error)));
          }
        };
        source.onerror = () =>
          disconnect(new Error("Echo live event stream disconnected; reconnecting..."));
      };

      if (useFetchStream) {
        void connectFetchSse();
      } else {
        connectEventSource();
      }

      return () => {
        closed = true;
        if (retryTimer !== null) {
          clearTimeout(retryTimer);
          retryTimer = null;
        }
        activeAbort?.abort();
        activeAbort = null;
        eventSource?.close();
        eventSource = null;
      };
    },
  };
}

export class EchoConnection {
  private state: EchoClientState = emptyEchoState();
  // Keep the host's records and replay cursor intact while a disconnected
  // device hides expired choices. A later receipt can still supersede them.
  private visible = this.state;
  private readonly assistanceDeadlines = new Map<ActionId, number>();
  private nextAssistanceDeadline = Infinity;
  private assistanceTimer: ReturnType<typeof setTimeout> | null = null;
  private serverOffsetMs = 0;
  private readonly listeners = new Set<EchoStateListener>();
  private unsubscribeStream: (() => void) | null = null;
  private readonly transport: EchoTransport;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryAttempt = 0;
  private streamFailures = 0;
  private needsSnapshot = true;
  private active = false;
  private generation = 0;
  private inFlightConnect: Promise<void> | null = null;
  private detachWindowListeners: (() => void) | null = null;

  private expectedMasterEnvironmentId: string | undefined;

  constructor(transport: EchoTransport, expectedMasterEnvironmentId?: string) {
    this.transport = transport;
    this.expectedMasterEnvironmentId = expectedMasterEnvironmentId;
  }

  /** Offset sampled at handshake for client-side deadlines on this host. */
  getServerOffsetMs(): number {
    return this.serverOffsetMs;
  }

  getState(): EchoClientState {
    return this.visible;
  }

  subscribe(listener: EchoStateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setState(next: EchoClientState, event?: EchoSyncEvent): void {
    if (next === this.state) return;
    const actionsChanged = next.actions !== this.state.actions;
    const helloChanged = next.hello !== this.state.hello;
    this.state = next;
    if (actionsChanged) {
      if (event?.type === "delta") {
        for (const change of event.changes) {
          if (change.kind === "action") this.trackAssistance(change.value);
        }
      } else {
        this.assistanceDeadlines.clear();
        for (const action of next.actions.values()) this.trackAssistance(action);
      }
    }
    if (actionsChanged || (helloChanged && this.assistanceDeadlines.size)) {
      this.refreshAssistance();
    } else {
      this.publish(this.visible.actions);
    }
  }

  private publish(actions: EchoClientState["actions"]): void {
    this.visible = actions === this.state.actions ? this.state : { ...this.state, actions };
    for (const listener of this.listeners) {
      listener(this.visible);
    }
  }

  private trackAssistance(action: Action): void {
    const deadline = assistanceExpiresAt(action);
    if (deadline !== null && (action.status === "open" || action.status === "snoozed"))
      this.assistanceDeadlines.set(action.id, deadline);
    else this.assistanceDeadlines.delete(action.id);
  }

  private clearAssistanceTimer(): void {
    if (this.assistanceTimer !== null) clearTimeout(this.assistanceTimer);
    this.assistanceTimer = null;
    this.nextAssistanceDeadline = Infinity;
  }

  private readonly checkAssistanceDeadline = () => {
    if (!this.active || !Number.isFinite(this.nextAssistanceDeadline)) return;
    if (
      DateTime.toEpochMillis(DateTime.nowUnsafe()) + this.serverOffsetMs >=
      this.nextAssistanceDeadline
    )
      this.refreshAssistance();
  };

  private scheduleAssistanceCheck(remaining: number): void {
    // OS sleep can suspend monotonic timers. Recheck wall time without
    // publishing a new React snapshot until a choice actually expires.
    this.assistanceTimer = setTimeout(
      () => {
        this.assistanceTimer = null;
        if (!this.active) return;
        const left =
          this.nextAssistanceDeadline -
          (DateTime.toEpochMillis(DateTime.nowUnsafe()) + this.serverOffsetMs);
        if (left > 0) this.scheduleAssistanceCheck(left);
        else this.refreshAssistance();
      },
      Math.min(30_000, remaining),
    );
  }

  private refreshAssistance(): void {
    this.clearAssistanceTimer();
    const now = DateTime.toEpochMillis(DateTime.nowUnsafe()) + this.serverOffsetMs;
    let earliest = Infinity;
    let projected: Map<ActionId, Action> | undefined;
    for (const [id, deadline] of this.assistanceDeadlines) {
      // Transport latency can put a newly received creation just ahead of our
      // clock estimate. Only the host can detect a genuine clock rollback.
      if (deadline > now) {
        earliest = Math.min(earliest, deadline);
        continue;
      }
      const action = this.state.actions.get(id)!;
      projected ??= new Map(this.state.actions);
      projected.set(id, {
        ...action,
        status: "expired",
        options: [],
        snoozedUntil: null,
        resolvedAt: Number.isFinite(deadline)
          ? (DateTime.formatIso(DateTime.makeUnsafe(deadline)) as IsoDateTime)
          : null,
      });
    }
    if (this.active && Number.isFinite(earliest)) {
      this.nextAssistanceDeadline = earliest;
      this.scheduleAssistanceCheck(earliest - now);
    }
    this.publish(projected ?? this.state.actions);
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  // A dropped network may recover with the same grant. An authorization
  // failure invalidates the snapshot and every in-flight callback immediately.
  private invalidateAccess(error: WorkspaceAccessError): void {
    this.generation += 1;
    this.inFlightConnect = null;
    this.clearRetryTimer();
    this.unsubscribeStream?.();
    this.unsubscribeStream = null;
    this.setState({ ...emptyEchoState(), status: "unavailable", error: error.message });
  }

  private scheduleRetry(): void {
    if (!this.active) return;
    this.clearRetryTimer();
    const delayMs = computeRetryDelayMs(this.retryAttempt);
    this.retryAttempt += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.active) {
        void this.connectOnce();
      }
    }, delayMs);
  }

  private attachWindowListeners(): void {
    if (this.detachWindowListeners !== null || typeof window === "undefined") {
      return;
    }
    const handleWake = () => {
      if (this.active && this.assistanceTimer !== null) this.refreshAssistance();
      if (
        this.active &&
        (this.state.status === "unavailable" || this.state.status === "disconnected")
      ) {
        this.retryNow();
      }
    };
    const handleVisibility = () => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        handleWake();
      }
    };

    // A resumed window may still have focus and receive input before
    // the browser has delivered a timer, focus or network event.
    window.addEventListener("pointerdown", this.checkAssistanceDeadline, true);
    window.addEventListener("keydown", this.checkAssistanceDeadline, true);
    window.addEventListener("focus", handleWake);
    window.addEventListener("online", handleWake);
    window.addEventListener("pageshow", handleWake);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibility);
    }

    this.detachWindowListeners = () => {
      window.removeEventListener("pointerdown", this.checkAssistanceDeadline, true);
      window.removeEventListener("keydown", this.checkAssistanceDeadline, true);
      window.removeEventListener("focus", handleWake);
      window.removeEventListener("online", handleWake);
      window.removeEventListener("pageshow", handleWake);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibility);
      }
    };
  }

  // A restored host may have the same (or a lower) revision with different data.
  // Recheck identity and access before subscribing to a new stream. While
  // offline, keep the last good view and its stale-data warning visible.
  private resubscribe(reset = false): void {
    if (reset) this.needsSnapshot = true;
    this.generation += 1;
    this.inFlightConnect = null;
    this.unsubscribeStream?.();
    this.unsubscribeStream = null;
    void this.connectOnce();
  }

  private connectOnce(): Promise<void> {
    if (this.inFlightConnect !== null) {
      return this.inFlightConnect;
    }
    this.clearRetryTimer();

    const generation = this.generation;
    const isCurrent = () => this.active && generation === this.generation;
    const run = (async () => {
      if (!isCurrent()) return;
      if (!this.state.hydrated) this.setState({ ...this.state, status: "connecting", error: null });
      try {
        const hello = await this.transport.call<EchoHello>("echo.hello", {});
        if (!isCurrent()) return;
        const expected = this.expectedMasterEnvironmentId;
        if (
          !isEchoHello(hello) ||
          !hello.masterEnvironmentId ||
          (expected && hello.masterEnvironmentId !== expected)
        ) {
          this.setState({
            ...emptyEchoState(),
            status: "unavailable",
            error:
              "Workspace identity mismatch. Check the host address or reconnect this workspace.",
          });
          return;
        }
        if (hello.apiVersion !== ECHO_API_VERSION) {
          this.setState({
            ...emptyEchoState(),
            status: "unavailable",
            error: `Incompatible server API (${hello.apiVersion}). Update Echo on both devices to use API ${ECHO_API_VERSION}.`,
          });
          return;
        }
        this.expectedMasterEnvironmentId ??= hello.masterEnvironmentId;
        this.serverOffsetMs =
          hello.serverTimeMs === undefined
            ? 0
            : hello.serverTimeMs - DateTime.toEpochMillis(DateTime.nowUnsafe());
        const resume =
          !this.needsSnapshot &&
          this.state.hydrated &&
          !!hello.feedEpoch &&
          hello.feedEpoch === this.state.hello?.feedEpoch &&
          hello.revision >= this.state.revision;
        if (!resume) {
          this.needsSnapshot = true;
          const snapshot = await this.transport.call<EchoSnapshot>("echo.sync.snapshot", {});
          if (!isCurrent()) return;
          const next = applySyncEvent({ ...this.state, hello }, { type: "snapshot", snapshot });
          this.needsSnapshot = false;
          this.setState(this.state.hydrated ? { ...next, error: this.state.error } : next);
        } else {
          this.setState({ ...this.state, hello, status: "connected" });
        }
        if (!isCurrent()) return;
        this.retryAttempt = 0;
        const since = this.state.revision;
        const unsubscribe = this.transport.subscribe(
          since,
          (event) => {
            if (!isCurrent()) return;
            // A manual refresh can overtake the stream's initial snapshot.
            // Going behind even the subscription cursor may be a host restore.
            if (event.type === "snapshot" && event.snapshot.revision < this.state.revision) {
              if (event.snapshot.revision < since) this.resubscribe(true);
              return;
            }
            if (event.type === "delta" && event.revision > this.state.revision + 1) {
              this.resubscribe(true);
              return;
            }
            this.streamFailures = 0;
            const applied = applySyncEvent(this.state, event);
            this.setState(applied.error !== null ? { ...applied, error: null } : applied, event);
          },
          (error) => {
            if (!isCurrent()) return;
            if (isWorkspaceAccessError(error)) return this.invalidateAccess(error);
            this.streamFailures += 1;
            this.setState({ ...this.state, error: error.message });
          },
          () => {
            if (!isCurrent()) return;
            this.streamFailures = 0;
            if (this.state.error !== null) {
              this.setState({ ...this.state, error: null });
            }
          },
          (reset) => {
            if (isCurrent()) this.resubscribe(reset);
          },
          { epoch: hello.feedEpoch, attempt: this.streamFailures },
        );
        if (isCurrent()) this.unsubscribeStream = unsubscribe;
        else unsubscribe();
      } catch (error) {
        if (!isCurrent()) return;
        if (isWorkspaceAccessError(error)) return this.invalidateAccess(error);
        this.setState({
          ...this.state,
          status: "unavailable",
          error: error instanceof Error ? error.message : String(error),
        });
        this.scheduleRetry();
      }
    })().finally(() => {
      if (this.inFlightConnect === run) {
        this.inFlightConnect = null;
      }
    });

    this.inFlightConnect = run;
    return run;
  }

  async start(): Promise<void> {
    if (this.active && this.state.status === "connected") return;
    const restarting = !this.active && this.state.hydrated;
    this.active = true;
    if (restarting) this.refreshAssistance();
    this.attachWindowListeners();
    return this.connectOnce();
  }

  /**
   * Immediately retries connecting when disconnected or unavailable (e.g. right after `/pair` completes
   * or when the browser tab regains focus/connectivity).
   */
  async retryNow(): Promise<void> {
    if (this.state.status === "connected") return;
    this.clearRetryTimer();
    this.retryAttempt = 0;
    return this.start();
  }

  async refreshSnapshot(): Promise<void> {
    if (!this.active || this.state.status !== "connected") return;
    const generation = this.generation;
    const snapshot = await this.call<EchoSnapshot>("echo.sync.snapshot", {});
    if (
      generation !== this.generation ||
      this.state.status !== "connected" ||
      snapshot.revision < this.state.revision
    )
      return;
    // A successful RPC tells us nothing about the live stream. Only its open
    // or event callback can clear a warning, including one raised mid-refresh.
    const next = applySyncEvent(this.state, { type: "snapshot", snapshot });
    this.setState({ ...next, error: this.state.error });
  }

  stop(): void {
    this.active = false;
    this.clearAssistanceTimer();
    this.needsSnapshot = true;
    this.streamFailures = 0;
    this.generation += 1;
    this.inFlightConnect = null;
    this.clearRetryTimer();
    this.retryAttempt = 0;
    this.detachWindowListeners?.();
    this.detachWindowListeners = null;
    this.unsubscribeStream?.();
    this.unsubscribeStream = null;
    this.setState({ ...this.state, status: "disconnected" });
  }

  async call<TResult>(method: EchoRpcMethod, payload: unknown): Promise<TResult> {
    const generation = this.generation;
    let result: TResult;
    let failed = false;
    try {
      result = await this.transport.call<TResult>(method, payload);
    } catch (error) {
      failed = true;
      if (isWorkspaceAccessError(error) && generation === this.generation)
        this.invalidateAccess(error);
      throw error;
    } finally {
      // Stop all can outlive both the initiating menu and the live stream.
      // Check health at completion. A failed resume can also mean the pause
      // token changed, even while the stream appears healthy.
      if (
        method === ECHO_RPC_METHODS.orchestratorControlAutomation &&
        (this.state.error !== null ||
          (failed &&
            typeof payload === "object" &&
            payload !== null &&
            "operation" in payload &&
            payload.operation === "resume"))
      ) {
        void this.refreshSnapshot().catch(() => undefined);
      }
    }
    // Non-admin devices can receive a one-use execution grant. Consume the
    // local capability only after a successful pairing on this connection.
    const hello = this.state.hello;
    if (
      method === "echo.fleet.addWorker" &&
      generation === this.generation &&
      hello?.canAddMachine &&
      !hello.permissions?.includes("access:write")
    ) {
      this.setState({ ...this.state, hello: { ...hello, canAddMachine: false } });
    }
    return result;
  }
}
