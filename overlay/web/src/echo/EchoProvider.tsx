import { EchoConnection, createMutationId } from "@echo/client-runtime/connection";
import {
  applySnapshot,
  emptyEchoState,
  type EchoClientState,
} from "@echo/client-runtime/sync";
import {
  ECHO_RPC_METHODS,
  type EchoRpcMethod,
  type EchoSnapshot,
  type EnvironmentId,
} from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { RefreshCwIcon, ServerIcon, WifiOffIcon } from "lucide-react";
import {
  createContext,
  use,
  useEffect,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import "./echo.css";
import {
  createEnvironmentEchoTransport,
  createPrimaryEchoTransport,
  createUnavailableEchoTransport,
  probeEnvironmentEchoMaster,
  readDesktopEchoLocalRole,
} from "./echoMasterConnection";
import {
  resolveEffectiveEchoMasterTarget,
  useEchoMasterStore,
  type EchoLocalRole,
  type EchoMasterCandidate,
  type EchoMasterProbeInfo,
  type ResolvedEchoMasterTarget,
} from "./stores/echoMasterStore";
import {
  Button,
  isLocalEnvironmentDisabled,
  readPreparedConnection,
  useEnvironments,
  usePreparedConnection,
  usePrimaryEnvironmentId,
} from "./t3";

type RetryableEchoConnection = EchoConnection & {
  readonly retryNow?: () => Promise<void> | void;
};

export interface EchoContextValue {
  readonly state: EchoClientState;
  readonly status: EchoClientState["status"];
  readonly error: string | null;
  /** The T3 EnvironmentId currently acting as this client's Echo Master (local or remote VPS). */
  readonly activeMasterEnvironmentId: EnvironmentId | null;
  /** Display label for the currently targeted Echo Master. */
  readonly activeMasterLabel: string;
  /** True when Echo Master is running on a remote server rather than this computer. */
  readonly activeMasterIsRemote: boolean;
  /** User's explicit Master pin (`null` = Auto). */
  readonly preferredMasterEnvironmentId: EnvironmentId | null;
  /** Pin a specific connected environment (e.g. a VPS) as Echo Master, or `null` for Auto. */
  readonly setPreferredMasterEnvironmentId: (environmentId: EnvironmentId | null) => void;
  /** Live Echo Master probe results per connected T3 environment. */
  readonly masterProbes: ReadonlyMap<EnvironmentId, EchoMasterProbeInfo>;
  /** Local desktop server role (`master` | `worker` | `off`). */
  readonly localRole: EchoLocalRole;
  /** Re-probe all connected T3 environments to detect which servers run Echo Master. */
  readonly refreshMasterProbes: () => Promise<void>;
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

function targetDescriptorKey(target: ResolvedEchoMasterTarget): string {
  switch (target.kind) {
    case "environment":
      return target.isPrimary ? "primary" : `env:${target.environmentId}`;
    case "primary-fallback":
      return "primary";
    case "none":
      return `none:${target.reason}`;
  }
}

function buildTransportForTarget(target: ResolvedEchoMasterTarget) {
  switch (target.kind) {
    case "environment":
      return target.isPrimary
        ? createPrimaryEchoTransport()
        : createEnvironmentEchoTransport(target.environmentId, target.label);
    case "primary-fallback":
      return createPrimaryEchoTransport();
    case "none":
      return createUnavailableEchoTransport(target.reason);
  }
}

async function runEnvironmentMasterProbes(input: {
  readonly ids: ReadonlyArray<EnvironmentId>;
  readonly force: boolean;
  readonly probedKeys: Map<EnvironmentId, string>;
  readonly setMasterProbes: Dispatch<
    SetStateAction<ReadonlyMap<EnvironmentId, EchoMasterProbeInfo>>
  >;
}): Promise<void> {
  const { probedKeys } = input;
  const toProbe = input.ids.filter((envId) => {
    const prepared = readPreparedConnection(envId);
    if (!prepared) return false;
    const sig = `${prepared.httpBaseUrl}|${prepared.httpAuthorization?._tag ?? "cookie"}`;
    if (!input.force && probedKeys.get(envId) === sig) {
      return false;
    }
    probedKeys.set(envId, sig);
    return true;
  });
  if (toProbe.length === 0) return;

  input.setMasterProbes((prev) => {
    const next = new Map(prev);
    for (const envId of toProbe) {
      if (!next.has(envId)) {
        next.set(envId, { status: "checking" });
      }
    }
    return next;
  });

  const results = await Promise.all(
    toProbe.map(async (envId) => [envId, await probeEnvironmentEchoMaster(envId)] as const),
  );
  for (const [envId, info] of results) {
    // Only cache definitive probe outcomes; transient offline/auth errors should auto-reprobe on reconnect.
    if (info.status !== "master" && info.status !== "worker_only") {
      probedKeys.delete(envId);
    }
  }
  input.setMasterProbes((prev) => {
    const next = new Map(prev);
    for (const [envId, info] of results) {
      next.set(envId, info);
    }
    return next;
  });
}

/**
 * Keyed per resolved Master target (`key={targetKey}`), so switching between local Master and a
 * remote VPS cleanly stops the previous connection, clears stale Echo state, and connects fresh.
 */
function EchoConnectionSession({
  resolvedTarget,
  activeTargetPreparedUrl,
  primaryEnvironmentId,
  candidates,
  preferredMasterEnvironmentId,
  setPreferredMasterEnvironmentId,
  masterProbes,
  localRole,
  refreshMasterProbes,
  children,
}: {
  readonly resolvedTarget: ResolvedEchoMasterTarget;
  readonly activeTargetPreparedUrl: string | null;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly candidates: ReadonlyArray<EchoMasterCandidate>;
  readonly preferredMasterEnvironmentId: EnvironmentId | null;
  readonly setPreferredMasterEnvironmentId: (environmentId: EnvironmentId | null) => void;
  readonly masterProbes: ReadonlyMap<EnvironmentId, EchoMasterProbeInfo>;
  readonly localRole: EchoLocalRole;
  readonly refreshMasterProbes: () => Promise<void>;
  readonly children: ReactNode;
}) {
  const [connection] = useState(() => new EchoConnection(buildTransportForTarget(resolvedTarget)));
  const [state, setState] = useState<EchoClientState>(() => emptyEchoState());

  useEffect(() => {
    const unsub = connection.subscribe((next) => setState(next));
    void connection.start();
    return () => {
      unsub();
      connection.stop();
    };
  }, [connection]);

  // Immediately reconnect when the targeted Master environment's PreparedConnection comes online.
  useEffect(() => {
    if (
      activeTargetPreparedUrl !== null &&
      (connection.getState().status === "unavailable" ||
        connection.getState().status === "disconnected")
    ) {
      void retryEchoConnection(connection);
    }
  }, [connection, activeTargetPreparedUrl]);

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

  const retryConnection = () => retryEchoConnection(connection);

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

  const activeMasterEnvironmentId: EnvironmentId | null =
    state.hello?.masterEnvironmentId ??
    (resolvedTarget.kind === "environment"
      ? resolvedTarget.environmentId
      : primaryEnvironmentId);

  const activeMasterEnvRecord = activeMasterEnvironmentId
    ? (state.environments.get(activeMasterEnvironmentId) ?? null)
    : null;
  const activeMasterCandidate = activeMasterEnvironmentId
    ? (candidates.find((c) => c.environmentId === activeMasterEnvironmentId) ?? null)
    : null;

  const activeMasterLabel =
    activeMasterCandidate?.label ??
    activeMasterEnvRecord?.name ??
    (resolvedTarget.kind === "none" ? "No Echo Master" : resolvedTarget.label);

  const activeMasterIsRemote =
    resolvedTarget.kind === "environment"
      ? !resolvedTarget.isPrimary
      : activeMasterCandidate !== null && !activeMasterCandidate.isPrimary;

  return (
    <EchoContext
      value={{
        state,
        status: state.status,
        error: state.error,
        activeMasterEnvironmentId,
        activeMasterLabel,
        activeMasterIsRemote,
        preferredMasterEnvironmentId,
        setPreferredMasterEnvironmentId,
        masterProbes,
        localRole,
        refreshMasterProbes,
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

export function EchoProvider({ children }: { readonly children: ReactNode }) {
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const preferredMasterEnvironmentId = useEchoMasterStore((s) => s.preferredMasterEnvironmentId);
  const setPreferredMasterEnvironmentId = useEchoMasterStore(
    (s) => s.setPreferredMasterEnvironmentId,
  );

  const localEnvironmentDisabled = isLocalEnvironmentDisabled();
  const localRole = readDesktopEchoLocalRole();

  const [masterProbes, setMasterProbes] = useState<ReadonlyMap<EnvironmentId, EchoMasterProbeInfo>>(
    () => new Map(),
  );
  const [probedKeys] = useState(() => new Map<EnvironmentId, string>());

  const candidates: ReadonlyArray<EchoMasterCandidate> = environments.map((env) => {
    const isPrimary =
      env.entry.target._tag === "PrimaryConnectionTarget" ||
      (primaryEnvironmentId !== null && env.environmentId === primaryEnvironmentId);
    const prepared = readPreparedConnection(env.environmentId);
    return {
      environmentId: env.environmentId,
      label: env.label,
      isPrimary,
      isConnected: env.connection.phase === "connected",
      hasPreparedConnection: prepared !== null,
    };
  });

  const connectedEnvSignature = candidates
    .filter((c) => c.isConnected || c.hasPreparedConnection)
    .map((c) => {
      const prepared = readPreparedConnection(c.environmentId);
      return `${c.environmentId}|${c.isConnected ? "1" : "0"}|${prepared?.httpBaseUrl ?? ""}`;
    })
    .sort()
    .join("\n");

  useEffect(() => {
    if (!connectedEnvSignature) return;
    const ids = connectedEnvSignature
      .split("\n")
      .map((line) => line.split("|")[0] as EnvironmentId)
      .filter(Boolean);
    void runEnvironmentMasterProbes({
      ids,
      force: false,
      probedKeys,
      setMasterProbes,
    });
  }, [connectedEnvSignature, probedKeys]);

  const resolvedTarget = resolveEffectiveEchoMasterTarget({
    preferredMasterEnvironmentId,
    candidates,
    probes: masterProbes,
    localEnvironmentDisabled,
    localRole,
  });
  const targetKey = targetDescriptorKey(resolvedTarget);
  const targetEnvId = resolvedTarget.kind === "environment" ? resolvedTarget.environmentId : null;
  const targetPreparedOpt = usePreparedConnection(targetEnvId);
  const activeTargetPreparedUrl = Option.isSome(targetPreparedOpt)
    ? targetPreparedOpt.value.httpBaseUrl
    : null;

  const refreshMasterProbes = async () => {
    const ids = candidates
      .filter((c) => c.isConnected || c.hasPreparedConnection)
      .map((c) => c.environmentId);
    await runEnvironmentMasterProbes({
      ids,
      force: true,
      probedKeys,
      setMasterProbes,
    });
  };

  return (
    <EchoConnectionSession
      key={targetKey}
      resolvedTarget={resolvedTarget}
      activeTargetPreparedUrl={activeTargetPreparedUrl}
      primaryEnvironmentId={primaryEnvironmentId}
      candidates={candidates}
      preferredMasterEnvironmentId={preferredMasterEnvironmentId}
      setPreferredMasterEnvironmentId={setPreferredMasterEnvironmentId}
      masterProbes={masterProbes}
      localRole={localRole}
      refreshMasterProbes={refreshMasterProbes}
    >
      {children}
    </EchoConnectionSession>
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
  const { status, error, activeMasterLabel, activeMasterEnvironmentId, retryConnection } =
    useEcho();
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

  const headline =
    activeMasterEnvironmentId === null
      ? "No Echo Master connected"
      : `${activeMasterLabel} (Echo Master) is offline`;

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-destructive/20 bg-destructive/[0.06] px-4 py-1.5 text-xs text-foreground"
    >
      <div className="flex min-w-0 items-center gap-2">
        <WifiOffIcon className="size-3.5 shrink-0 text-destructive-foreground" />
        <span className="font-medium text-destructive-foreground">{headline}</span>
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
          <ServerIcon className="size-3" />
          <span>Choose Master</span>
        </Button>
      </div>
    </div>
  );
}
