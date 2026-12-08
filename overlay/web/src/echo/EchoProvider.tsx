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
import { createContext, use, useEffect, useState, type ReactNode } from "react";

export interface EchoContextValue {
  readonly state: EchoClientState;
  readonly status: EchoClientState["status"];
  readonly error: string | null;
  readonly rpc: <TResult>(method: EchoRpcMethod, payload?: Record<string, unknown>) => Promise<TResult>;
  readonly mutate: <TResult>(method: EchoRpcMethod, payload?: Record<string, unknown>) => Promise<TResult>;
  readonly refreshSnapshot: () => Promise<void>;
}

const EchoContext = createContext<EchoContextValue | null>(null);

export function EchoProvider({ children }: { readonly children: ReactNode }) {
  // Single-origin networking: always same origin as the served app (Spec 3.2)
  const [connection] = useState(
    () => new EchoConnection(createHttpEchoTransport({ baseUrl: "" })),
  );
  const [state, setState] = useState<EchoClientState>(() => emptyEchoState());

  useEffect(() => {
    const unsub = connection.subscribe((next) => setState(next));
    void connection.start();
    return () => {
      unsub();
      connection.stop();
    };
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
