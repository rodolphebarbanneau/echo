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

export function createMutationId(): ClientMutationId {
  const raw =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `mut_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  return raw as ClientMutationId;
}

/**
 * Single-origin HTTP + SSE transport against `/api/echo/rpc` and `/api/echo/events`.
 * Uses credentials: "include" so T3 Code browser session cookies work automatically,
 * and supports optional Bearer/DPoP headers for native/mobile clients.
 */
export function createHttpEchoTransport(options?: {
  readonly baseUrl?: string;
  readonly getAuthHeaders?: () => Promise<Record<string, string>> | Record<string, string>;
}): EchoTransport {
  const baseUrl = (options?.baseUrl ?? "").replace(/\/$/u, "");

  return {
    async call<TResult>(method: EchoRpcMethod, payload: unknown): Promise<TResult> {
      const authHeaders = (await options?.getAuthHeaders?.()) ?? {};
      const response = await fetch(`${baseUrl}/api/echo/rpc`, {
        method: "POST",
        credentials: "include",
        headers: {
          "content-type": "application/json",
          ...authHeaders,
        },
        body: JSON.stringify({ method, payload }),
      });
      if (!response.ok) {
        const text = await response.text().catch(() => response.statusText);
        throw new Error(`Echo RPC ${method} failed (${response.status}): ${text}`);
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
      let currentSince = since;

      const connect = () => {
        if (closed) return;
        const query = currentSince !== undefined && currentSince > 0 ? `?since=${currentSince}` : "";
        const url = `${baseUrl}/api/echo/events${query}`;
        if (typeof EventSource === "undefined") {
          onError(new Error("EventSource unavailable in this runtime"));
          return;
        }
        eventSource = new EventSource(url, { withCredentials: true });
        eventSource.onmessage = (msg) => {
          try {
            const event = JSON.parse(msg.data as string) as EchoSyncEvent;
            if (event.type === "snapshot") {
              currentSince = event.snapshot.revision;
            } else {
              currentSince = event.revision;
            }
            onEvent(event);
          } catch (error) {
            onError(error instanceof Error ? error : new Error(String(error)));
          }
        };
        eventSource.onerror = () => {
          eventSource?.close();
          eventSource = null;
          if (!closed) {
            retryTimer = setTimeout(connect, 2_000);
          }
        };
      };

      connect();

      return () => {
        closed = true;
        if (retryTimer !== null) clearTimeout(retryTimer);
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

  async start(): Promise<void> {
    this.setState({ ...this.state, status: "connecting", error: null });
    try {
      const hello = await this.transport.call<EchoHello>("echo.hello", {});
      this.setState({ ...this.state, hello });
      const snapshot = await this.transport.call<EchoSnapshot>("echo.sync.snapshot", {});
      this.setState(applySyncEvent({ ...this.state, hello }, { type: "snapshot", snapshot }));

      this.unsubscribeStream?.();
      this.unsubscribeStream = this.transport.subscribe(
        snapshot.revision,
        (event) => {
          this.setState(applySyncEvent(this.state, event));
        },
        (error) => {
          this.setState({ ...this.state, error: error.message });
        },
      );
    } catch (error) {
      this.setState({
        ...this.state,
        status: "unavailable",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  stop(): void {
    this.unsubscribeStream?.();
    this.unsubscribeStream = null;
    this.setState({ ...this.state, status: "disconnected" });
  }

  call<TResult>(method: EchoRpcMethod, payload: unknown): Promise<TResult> {
    return this.transport.call<TResult>(method, payload);
  }
}
