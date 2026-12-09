import {
  EchoConnection,
  createHttpEchoTransport,
  createMutationId,
} from "@echo/client-runtime/connection";
import {
  applySnapshot,
  emptyEchoState,
  type EchoClientState,
} from "@echo/client-runtime/sync";
import {
  ECHO_RPC_METHODS,
  type EchoRpcMethod,
  type EchoSnapshot,
} from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import { RefreshCwIcon, WifiOffIcon } from "lucide-react";
import { createContext, use, useEffect, useState, type ReactNode } from "react";
import "./echo.css";
import {
  Button,
  readDesktopPrimaryBearerToken,
  resolvePrimaryEnvironmentHttpUrl,
} from "./t3";

type RetryableEchoConnection = EchoConnection & {
  readonly retryNow?: () => Promise<void>;
};

export interface EchoContextValue {
  readonly state: EchoClientState;
  readonly status: EchoClientState["status"];
  readonly error: string | null;
  readonly rpc: <TResult>(method: EchoRpcMethod, payload?: Record<string, unknown>) => Promise<TResult>;
  readonly mutate: <TResult>(method: EchoRpcMethod, payload?: Record<string, unknown>) => Promise<TResult>;
  readonly refreshSnapshot: () => Promise<void>;
  readonly retryConnection: () => Promise<void>;
}

const EchoContext = createContext<EchoContextValue | null>(null);

async function retryEchoConnection(connection: EchoConnection): Promise<void> {
  const conn = connection as RetryableEchoConnection;
  if (typeof conn.retryNow === "function") {
    await conn.retryNow();
    return;
  }
  await connection.start();
}

function isSameOriginBrowserPrimary(): boolean {
  if (
    typeof window === "undefined" ||
    window.desktopBridge !== undefined ||
    !window.location.origin.startsWith("http")
  ) {
    return false;
  }
  try {
    return new URL(resolvePrimaryEnvironmentHttpUrl("/")).origin === window.location.origin;
  } catch {
    return true;
  }
}

function resolveEchoMasterBaseUrl(): string {
  if (typeof window === "undefined") {
    return "";
  }
  if (window.desktopBridge !== undefined || !window.location.origin.startsWith("http")) {
    try {
      return resolvePrimaryEnvironmentHttpUrl("/").replace(/\/+$/u, "");
    } catch (error) {
      if (
        error instanceof Error &&
        error.name === "PrimaryEnvironmentProtocolUnsupportedError"
      ) {
        throw new Error("Waiting for local Echo Master backend...", { cause: error });
      }
      throw error;
    }
  }
  try {
    return resolvePrimaryEnvironmentHttpUrl("/").replace(/\/+$/u, "");
  } catch {
    return "";
  }
}

function createPrimaryEchoTransport() {
  if (isSameOriginBrowserPrimary()) {
    return createHttpEchoTransport({
      getBaseUrl: resolveEchoMasterBaseUrl,
      credentials: "include",
    });
  }
  return createHttpEchoTransport({
    getBaseUrl: resolveEchoMasterBaseUrl,
    credentials: "omit",
    getAuthHeaders: async () => {
      const token = await readDesktopPrimaryBearerToken();
      return token ? { authorization: `Bearer ${token}` } : {};
    },
  });
}

export function EchoProvider({ children }: { readonly children: ReactNode }) {
  // Resolves same-origin cookies in browsers and primary local httpBaseUrl + Bearer token in Electron Desktop.
  const [connection] = useState(() => new EchoConnection(createPrimaryEchoTransport()));
  const [state, setState] = useState<EchoClientState>(() => emptyEchoState());

  const retryConnection = () => retryEchoConnection(connection);

  useEffect(() => {
    const unsub = connection.subscribe((next) => setState(next));
    void connection.start();
    return () => {
      unsub();
      connection.stop();
    };
  }, [connection]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onOnline = () => {
      if (connection.getState().status === "unavailable") {
        void retryEchoConnection(connection);
      }
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [connection]);

  const rpc = <TResult,>(method: EchoRpcMethod, payload: Record<string, unknown> = {}) =>
    connection.call<TResult>(method, payload);

  const mutate = <TResult,>(method: EchoRpcMethod, payload: Record<string, unknown> = {}) =>
    connection.call<TResult>(method, {
      mutationId: createMutationId(),
      ...payload,
    });

  const refreshSnapshot = async () => {
    const snapshot = await connection.call<EchoSnapshot>(ECHO_RPC_METHODS.syncSnapshot, {});
    setState((prev) => applySnapshot(prev, snapshot));
  };

  return (
    <EchoContext
      value={{
        state,
        status: state.status,
        error: state.error,
        rpc,
        mutate,
        refreshSnapshot,
        retryConnection,
      }}
    >
      {children}
    </EchoContext>
  );
}

export function useEcho(): EchoContextValue {
  const ctx = use(EchoContext);
  if (!ctx) {
    throw new Error("useEcho must be used inside <EchoProvider>.");
  }
  return ctx;
}

/**
 * Clean, non-intrusive offline strip rendered below page chrome whenever
 * the Echo Master connection is unavailable.
 */
export function EchoOfflineBanner() {
  const { status, error, retryConnection } = useEcho();
  const navigate = useNavigate();
  const [retrying, setRetrying] = useState(false);

  if (status !== "unavailable") {
    return null;
  }

  const handleRetry = async () => {
    if (retrying) return;
    setRetrying(true);
    try {
      await retryConnection();
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-destructive/20 bg-destructive/[0.06] px-4 py-1.5 text-xs text-foreground"
    >
      <div className="flex min-w-0 items-center gap-2">
        <WifiOffIcon className="size-3.5 shrink-0 text-destructive-foreground" />
        <span className="font-medium text-destructive-foreground">Echo Master is offline</span>
        {error ? (
          <span className="hidden truncate text-muted-foreground sm:inline">· {error}</span>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          size="xs"
          variant="outline"
          disabled={retrying}
          onClick={() => void handleRetry()}
        >
          <RefreshCwIcon className={retrying ? "size-3 animate-spin" : "size-3"} />
          <span>{retrying ? "Reconnecting…" : "Retry"}</span>
        </Button>
        <Button
          size="xs"
          variant="ghost-muted"
          onClick={() => void navigate({ to: "/settings/connections" })}
        >
          Environments
        </Button>
      </div>
    </div>
  );
}
