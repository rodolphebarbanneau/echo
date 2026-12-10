import type {
  ClientMutationId,
  EchoHello,
  EchoRpcMethod,
  EchoSnapshot,
  EchoSyncEvent,
} from "@echo/contracts";
import { applySyncEvent, emptyEchoState, type EchoClientState } from "../sync/changeFeed.ts";

export type EchoStateListener = (state: EchoClientState) => void;

export interface EchoTransport {
  readonly call: <TResult>(method: EchoRpcMethod, payload: unknown) => Promise<TResult>;
  readonly subscribe: (
    since: number | undefined,
    onEvent: (event: EchoSyncEvent) => void,
    onError: (error: Error) => void,
  ) => () => void;
}

const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 5_000;

function computeRetryDelayMs(attempt: number): number {
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, attempt));
}

export function createMutationId(): ClientMutationId {
  const raw =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `mut_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  return raw as ClientMutationId;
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
        credentials,
        headers: {
          "content-type": "application/json",
          ...authHeaders,
        },
        body: JSON.stringify({ method, payload }),
      });
      if (!response.ok) {
        if (response.status === 404 || response.status === 405) {
          throw new Error(
            "Echo Master is not enabled on this server (it is running in Worker mode or is a stock T3 Code server).",
          );
        }
        const text = await response.text().catch(() => response.statusText);
        let parsedReason: string | null = null;
        try {
          const parsed = JSON.parse(text) as {
            readonly error?: { readonly reason?: unknown };
          };
          if (typeof parsed?.error?.reason === "string" && parsed.error.reason.trim().length > 0) {
            parsedReason = parsed.error.reason.trim();
          }
        } catch {
          // non-JSON error body; fall back to raw text
        }
        throw new Error(
          parsedReason ?? `Echo RPC ${method} failed (${response.status}): ${text}`,
        );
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

    subscribe(since, onEvent, onError) {
      let closed = false;
      let retryTimer: ReturnType<typeof setTimeout> | null = null;
      let eventSource: EventSource | null = null;
      let activeAbort: AbortController | null = null;
      let currentSince = since;
      let retryAttempt = 0;

      const useFetchStream =
        typeof options?.getAuthHeaders === "function" ||
        resolveCredentials() === "omit" ||
        typeof EventSource === "undefined";

      const handleParsedEvent = (rawData: string) => {
        const event = JSON.parse(rawData) as EchoSyncEvent;
        if (event.type === "snapshot") {
          currentSince = event.snapshot.revision;
        } else {
          currentSince = event.revision;
        }
        onEvent(event);
      };

      const scheduleReconnect = (reconnectFn: () => void) => {
        if (closed) return;
        const delayMs = computeRetryDelayMs(retryAttempt);
        retryAttempt += 1;
        retryTimer = setTimeout(() => {
          retryTimer = null;
          reconnectFn();
        }, delayMs);
      };

      const connectFetchSse = async () => {
        if (closed) return;
        const controller = new AbortController();
        activeAbort = controller;
        try {
          const baseUrl = resolveBaseUrl();
          const credentials = resolveCredentials();
          const query =
            currentSince !== undefined && currentSince >= 0 ? `?since=${currentSince}` : "";
          const url = `${baseUrl}/api/echo/events${query}`;
          const authHeaders = (await options?.getAuthHeaders?.({ method: "GET", url })) ?? {};
          if (closed) return;
          const response = await fetch(url, {
            method: "GET",
            credentials,
            headers: {
              accept: "text/event-stream",
              ...authHeaders,
            },
            signal: controller.signal,
          });
          if (!response.ok) {
            throw new Error(`Echo live event stream failed (${response.status})`);
          }
          if (!response.body) {
            throw new Error("Echo live event stream response has no readable body");
          }
          retryAttempt = 0;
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
            try {
              handleParsedEvent(dataLines.join("\n"));
            } catch (error) {
              onError(error instanceof Error ? error : new Error(String(error)));
            }
          };

          for (;;) {
            if (closed) break;
            const { done, value } = await reader.read();
            if (done || closed) break;
            buffer += decoder.decode(value, { stream: true });
            const frames = buffer.split(/\r?\n\r?\n/u);
            buffer = frames.pop() ?? "";
            for (const frame of frames) {
              if (frame.trim().length > 0) {
                flushFrame(frame);
              }
            }
          }
          if (!closed) {
            buffer += decoder.decode();
            if (buffer.trim().length > 0) {
              flushFrame(buffer);
            }
            throw new Error("Echo live event stream disconnected; reconnecting...");
          }
        } catch (error) {
          if (closed || controller.signal.aborted) return;
          onError(error instanceof Error ? error : new Error(String(error)));
          scheduleReconnect(() => {
            void connectFetchSse();
          });
        } finally {
          if (activeAbort === controller) {
            activeAbort = null;
          }
        }
      };

      const connectEventSource = () => {
        if (closed) return;
        const baseUrl = resolveBaseUrl();
        const credentials = resolveCredentials();
        const query = currentSince !== undefined && currentSince >= 0 ? `?since=${currentSince}` : "";
        const url = `${baseUrl}/api/echo/events${query}`;
        if (typeof EventSource === "undefined") {
          onError(new Error("EventSource unavailable in this runtime"));
          return;
        }
        eventSource = new EventSource(url, { withCredentials: credentials === "include" });
        eventSource.onopen = () => {
          retryAttempt = 0;
        };
        eventSource.onmessage = (msg) => {
          retryAttempt = 0;
          try {
            handleParsedEvent(msg.data as string);
          } catch (error) {
            onError(error instanceof Error ? error : new Error(String(error)));
          }
        };
        eventSource.onerror = () => {
          eventSource?.close();
          eventSource = null;
          if (!closed) {
            onError(new Error("Echo live event stream disconnected; reconnecting..."));
            scheduleReconnect(connectEventSource);
          }
        };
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
  private readonly listeners = new Set<EchoStateListener>();
  private unsubscribeStream: (() => void) | null = null;
  private readonly transport: EchoTransport;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryAttempt = 0;
  private active = false;
  private inFlightConnect: Promise<void> | null = null;
  private detachWindowListeners: (() => void) | null = null;

  constructor(transport: EchoTransport) {
    this.transport = transport;
  }

  getState(): EchoClientState {
    return this.state;
  }

  subscribe(listener: EchoStateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setState(next: EchoClientState): void {
    if (next === this.state) return;
    this.state = next;
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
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

    window.addEventListener("focus", handleWake);
    window.addEventListener("online", handleWake);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibility);
    }

    this.detachWindowListeners = () => {
      window.removeEventListener("focus", handleWake);
      window.removeEventListener("online", handleWake);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibility);
      }
    };
  }

  private connectOnce(): Promise<void> {
    if (this.inFlightConnect !== null) {
      return this.inFlightConnect;
    }
    this.clearRetryTimer();

    const run = (async () => {
      if (!this.active) return;
      this.setState({ ...this.state, status: "connecting", error: null });
      try {
        const hello = await this.transport.call<EchoHello>("echo.hello", {});
        if (!this.active) return;
        this.setState({ ...this.state, hello });
        const snapshot = await this.transport.call<EchoSnapshot>("echo.sync.snapshot", {});
        if (!this.active) return;
        this.retryAttempt = 0;
        this.setState(applySyncEvent({ ...this.state, hello }, { type: "snapshot", snapshot }));

        this.unsubscribeStream?.();
        this.unsubscribeStream = this.transport.subscribe(
          snapshot.revision,
          (event) => {
            if (!this.active) return;
            const applied = applySyncEvent(this.state, event);
            this.setState(applied.error !== null ? { ...applied, error: null } : applied);
          },
          (error) => {
            if (!this.active) return;
            this.setState({ ...this.state, error: error.message });
          },
        );
      } catch (error) {
        if (!this.active) return;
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
    this.active = true;
    this.attachWindowListeners();
    return this.connectOnce();
  }

  /**
   * Immediately retries connecting when disconnected or unavailable (e.g. right after `/pair` completes
   * or when the browser tab regains focus/connectivity).
   */
  retryNow(): void {
    if (this.state.status === "connected" || this.state.status === "connecting") {
      return;
    }
    this.clearRetryTimer();
    this.retryAttempt = 0;
    this.active = true;
    this.attachWindowListeners();
    void this.connectOnce();
  }

  stop(): void {
    this.active = false;
    this.clearRetryTimer();
    this.retryAttempt = 0;
    this.detachWindowListeners?.();
    this.detachWindowListeners = null;
    this.unsubscribeStream?.();
    this.unsubscribeStream = null;
    this.setState({ ...this.state, status: "disconnected" });
  }

  call<TResult>(method: EchoRpcMethod, payload: unknown): Promise<TResult> {
    return this.transport.call<TResult>(method, payload);
  }
}
