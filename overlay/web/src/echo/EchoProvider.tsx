import { EchoConnection, createMutationId } from "@echo/client-runtime/connection";
import { emptyEchoState, type EchoClientState } from "@echo/client-runtime/sync";
import type { EchoRpcMethod, EnvironmentId } from "@echo/contracts";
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
import { useMasterLayout } from "./stores/orbitLayoutStore";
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

export interface EchoContextValue {
  readonly state: EchoClientState;
  readonly layout: ReturnType<typeof useMasterLayout>;
  readonly status: EchoClientState["status"];
  /** True only while awaiting the first workspace snapshot, never on a reconnect with cached data. */
  readonly isInitialLoading: boolean;
  readonly error: string | null;
  /** The T3 EnvironmentId currently acting as this client's Echo Master (local or remote VPS). */
  readonly activeMasterEnvironmentId: EnvironmentId | null;
  /** Display label for the currently targeted Echo Master. */
  readonly activeMasterLabel: string;
  /** True when Echo Master is running on a remote server rather than this computer. */
  readonly activeMasterIsRemote: boolean;
  /** Live Echo Master probe results per connected T3 environment. */
  readonly masterProbes: ReadonlyMap<EnvironmentId, EchoMasterProbeInfo>;
  /** Local desktop server role (`master` | `worker` | `off`). */
  readonly localRole: EchoLocalRole;
  /** Re-probe all connected T3 environments to detect which servers run Echo Master. */
  readonly refreshMasterProbes: () => Promise<void>;
  readonly rpc: <TResult>(
    method: EchoRpcMethod,
    payload?: Record<string, unknown>,
  ) => Promise<TResult>;
  readonly mutate: <TResult>(
    method: EchoRpcMethod,
    payload?: Record<string, unknown>,
  ) => Promise<TResult>;
  readonly refreshSnapshot: () => Promise<void>;
  readonly retryConnection: () => Promise<void>;
}

const EchoContext = createContext<EchoContextValue | null>(null);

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
  masterProbes,
  localRole,
  refreshMasterProbes,
  children,
}: {
  readonly resolvedTarget: ResolvedEchoMasterTarget;
  readonly activeTargetPreparedUrl: string | null;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly candidates: ReadonlyArray<EchoMasterCandidate>;
  readonly masterProbes: ReadonlyMap<EnvironmentId, EchoMasterProbeInfo>;
  readonly localRole: EchoLocalRole;
  readonly refreshMasterProbes: () => Promise<void>;
  readonly children: ReactNode;
}) {
  const [connection] = useState(
    () =>
      new EchoConnection(
        buildTransportForTarget(resolvedTarget),
        resolvedTarget.kind === "environment" ? resolvedTarget.environmentId : undefined,
      ),
  );
  const [state, setState] = useState<EchoClientState>(() => emptyEchoState());

  // A saved secondary commonly appears several ticks after the router. Wait
  // for its native connection before reporting an offline workspace.
  const [waitForCatalog] = useState(
    () =>
      resolvedTarget.kind === "environment" &&
      !resolvedTarget.isPrimary &&
      activeTargetPreparedUrl === null,
  );
  const disabled = resolvedTarget.kind === "none";
  useEffect(() => {
    const unsub = connection.subscribe((next) => setState(next));
    const deadline = waitForCatalog ? setTimeout(() => void connection.start(), 12_000) : null;
    if (!disabled && !waitForCatalog) void connection.start();
    return () => {
      if (deadline !== null) clearTimeout(deadline);
      unsub();
      connection.stop();
    };
  }, [connection, disabled, waitForCatalog]);

  // Immediately reconnect when the targeted Master environment's PreparedConnection comes online.
  useEffect(() => {
    if (
      activeTargetPreparedUrl !== null &&
      (connection.getState().status === "unavailable" ||
        connection.getState().status === "disconnected")
    ) {
      void connection.retryNow();
    }
  }, [connection, activeTargetPreparedUrl]);

  // Keep command identities stable for effects that load data when the Master changes.
  const [commands] = useState(() => ({
    retryConnection: () => connection.retryNow(),
    refreshSnapshot: () => connection.refreshSnapshot(),
    rpc: <TResult,>(method: EchoRpcMethod, payload: Record<string, unknown> = {}) =>
      connection.call<TResult>(method, payload),
    mutate: <TResult,>(method: EchoRpcMethod, payload: Record<string, unknown> = {}) =>
      connection.call<TResult>(method, { mutationId: createMutationId(), ...payload }),
  }));

  const activeMasterEnvironmentId: EnvironmentId | null =
    state.hello?.masterEnvironmentId ??
    (resolvedTarget.kind === "environment"
      ? resolvedTarget.environmentId
      : resolvedTarget.kind === "none"
        ? null
        : primaryEnvironmentId);

  const entries = useEchoMasterStore((s) => s.profile.entries);
  const [hostIds] = useState(
    () => window.desktopBridge?.getEchoHosts?.().hosts.map((host) => host.environmentId) ?? [],
  );
  const hosts = new Set<string>([...hostIds, ...entries.map((entry) => entry.id)]);
  for (const [id, info] of masterProbes) if (info.status === "master") hosts.add(id);
  if (activeMasterEnvironmentId) hosts.delete(activeMasterEnvironmentId);
  // A native connection or execution grant does not make another workspace's
  // private Orchestrator threads part of this workspace.
  const scoped = hosts.size ? { ...state, otherWorkspaceHosts: hosts } : state;
  const layout = useMasterLayout(activeMasterEnvironmentId, scoped);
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
        state: scoped,
        layout,
        status: state.status,
        isInitialLoading:
          !disabled &&
          !state.hydrated &&
          (state.status === "disconnected" || state.status === "connecting"),
        error: state.error,
        activeMasterEnvironmentId,
        activeMasterLabel,
        activeMasterIsRemote,
        masterProbes,
        localRole,
        refreshMasterProbes,
        ...commands,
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
  const blocked = useEchoMasterStore(
    (s) => s.damaged || (s.profile.detached && !s.preferredMasterEnvironmentId),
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

  const resolvedTarget: ResolvedEchoMasterTarget = blocked
    ? { kind: "none", reason: "Choose a workspace." }
    : resolveEffectiveEchoMasterTarget({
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
      masterProbes={masterProbes}
      localRole={localRole}
      refreshMasterProbes={refreshMasterProbes}
    >
      {children}
    </EchoConnectionSession>
  );
}

/** Native thread headers can also render outside the main application shell. */
export function useOptionalEcho() {
  return use(EchoContext);
}

export function useEcho(): EchoContextValue {
  const ctx = useOptionalEcho();
  if (!ctx) {
    throw new Error("useEcho must be used inside <EchoProvider>.");
  }
  return ctx;
}

/** Keep a stale snapshot visible while the event stream reconnects. */
export function EchoOfflineBanner() {
  const { status, error, activeMasterLabel, activeMasterEnvironmentId, retryConnection } =
    useEcho();
  const navigate = useNavigate();
  const [retrying, setRetrying] = useState(false);

  // The snapshot and RPC endpoint can still work while the event stream is down.
  // The transport retries that stream automatically, so manual Retry has no effect here.
  if (status === "connected" && error !== null) {
    return (
      <div
        role="status"
        className="flex shrink-0 items-center gap-2 border-b border-warning/25 bg-warning-surface px-4 py-1.5 text-xs text-warning-foreground"
      >
        <WifiOffIcon aria-hidden className="size-3.5 shrink-0" />
        Live updates paused. Reconnecting…
      </div>
    );
  }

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
      ? "No workspace connected"
      : `${activeMasterLabel} is offline`;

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
        <Button size="xs" variant="outline" disabled={retrying} onClick={() => void handleRetry()}>
          <RefreshCwIcon className={retrying ? "size-3 animate-spin" : "size-3"} />
          <span>{retrying ? "Reconnecting…" : "Retry"}</span>
        </Button>
        <Button
          size="xs"
          variant="ghost-muted"
          onClick={() => void navigate({ to: "/settings/workspaces" })}
        >
          <ServerIcon className="size-3" />
          <span>Switch workspace</span>
        </Button>
      </div>
    </div>
  );
}
