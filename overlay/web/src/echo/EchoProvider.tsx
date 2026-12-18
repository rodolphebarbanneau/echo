import { reconcileActionAttachments } from "./actions/actionDiscussionState";
import { useRecoverySubjects } from "./actions/recoverySubjects";
import { isHelperTab, type BrowserTab } from "./actions/sharedBrowser";
import { EchoConnection, createMutationId } from "@echo/client/connection";
import { emptyEchoState, managedThreadKey, type EchoClientState } from "@echo/client/sync";
import type { EchoRpcMethod, EnvironmentId, ScopedThreadRef } from "@echo/contracts";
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
import { useEchoNotificationSync } from "./notifications/echoNotificationStore";
import { useWorkspaceLayout } from "./stores/orbitLayoutStore";
import {
  createEnvironmentEchoTransport,
  createPrimaryEchoTransport,
  createUnavailableEchoTransport,
  probeWorkspaceHost,
  readDesktopEchoLocalRole,
} from "./workspaceConnection";
import {
  resolveWorkspaceTarget,
  useWorkspaceStore,
  type EchoLocalRole,
  type HostCandidate,
  type HostProbe,
  type WorkspaceTarget,
} from "./stores/workspaceStore";
import {
  Button,
  isLocalEnvironmentDisabled,
  readPreparedConnection,
  useEnvironments,
  usePreparedConnection,
  usePrimaryEnvironmentId,
} from "./t3";

import { EchoWindowHost } from "./desktop/EchoWindowHost";

export interface EchoContextValue {
  readonly state: EchoClientState;
  /** Latest server state for event-time access checks, ahead of React's next commit. */
  readonly getState?: () => EchoClientState;
  readonly layout: ReturnType<typeof useWorkspaceLayout>;
  readonly status: EchoClientState["status"];
  /** True only while awaiting the first workspace snapshot, never on a reconnect with cached data. */
  readonly isInitialLoading: boolean;
  readonly error: string | null;
  /** The T3 EnvironmentId currently acting as this client's Echo Master (local or remote VPS). */
  readonly activeHostEnvironmentId: EnvironmentId | null;
  /** Display label for the currently targeted Echo Master. */
  readonly activeHostLabel: string;
  /** True when Echo Master is running on a remote server rather than this computer. */
  readonly activeHostIsRemote: boolean;
  /** Live Echo Master probe results per connected T3 environment. */
  readonly hostProbes: ReadonlyMap<EnvironmentId, HostProbe>;
  /** Local desktop server role (`master` | `worker` | `off`). */
  readonly localRole: EchoLocalRole;
  /** Re-probe all connected T3 environments to detect which servers run Echo Master. */
  readonly refreshHostProbes: () => Promise<void>;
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

export const EchoContext = createContext<EchoContextValue | null>(null);

function targetDescriptorKey(target: WorkspaceTarget): string {
  switch (target.kind) {
    case "environment":
      return target.isPrimary ? "primary" : `env:${target.environmentId}`;
    case "primary-fallback":
      return "primary";
    case "none":
      return `none:${target.reason}`;
  }
}

function buildTransportForTarget(target: WorkspaceTarget) {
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

async function runHostProbes(input: {
  readonly ids: ReadonlyArray<EnvironmentId>;
  readonly force: boolean;
  readonly probedKeys: Map<EnvironmentId, string>;
  readonly setHostProbes: Dispatch<SetStateAction<ReadonlyMap<EnvironmentId, HostProbe>>>;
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

  input.setHostProbes((prev) => {
    const next = new Map(prev);
    for (const envId of toProbe) {
      if (!next.has(envId)) {
        next.set(envId, { status: "checking" });
      }
    }
    return next;
  });

  const results = await Promise.all(
    toProbe.map(async (envId) => [envId, await probeWorkspaceHost(envId)] as const),
  );
  for (const [envId, info] of results) {
    // Only cache definitive probe outcomes; transient offline/auth errors should auto-reprobe on reconnect.
    if (info.status !== "master" && info.status !== "worker_only") {
      probedKeys.delete(envId);
    }
  }
  input.setHostProbes((prev) => {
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
  hostProbes,
  localRole,
  refreshHostProbes,
  children,
}: {
  readonly resolvedTarget: WorkspaceTarget;
  readonly activeTargetPreparedUrl: string | null;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly candidates: ReadonlyArray<HostCandidate>;
  readonly hostProbes: ReadonlyMap<EnvironmentId, HostProbe>;
  readonly localRole: EchoLocalRole;
  readonly refreshHostProbes: () => Promise<void>;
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
    getState: () => connection.getState(),
    retryConnection: () => connection.retryNow(),
    refreshSnapshot: () => connection.refreshSnapshot(),
    rpc: <TResult,>(method: EchoRpcMethod, payload: Record<string, unknown> = {}) =>
      connection.call<TResult>(method, payload),
    mutate: <TResult,>(method: EchoRpcMethod, payload: Record<string, unknown> = {}) =>
      connection.call<TResult>(method, { mutationId: createMutationId(), ...payload }),
  }));

  const activeHostEnvironmentId: EnvironmentId | null =
    state.hello?.masterEnvironmentId ??
    (resolvedTarget.kind === "environment"
      ? resolvedTarget.environmentId
      : resolvedTarget.kind === "none"
        ? null
        : primaryEnvironmentId);

  useEffect(() => {
    if (activeHostEnvironmentId && state.hydrated)
      reconcileActionAttachments(activeHostEnvironmentId, state.actions);
  }, [activeHostEnvironmentId, state.hydrated, state.actions]);

  const entries = useWorkspaceStore((s) => s.profile.entries);
  const [hostIds] = useState(
    () => window.desktopBridge?.getEchoHosts?.().hosts.map((host) => host.environmentId) ?? [],
  );
  const hosts = new Set<string>([...hostIds, ...entries.map((entry) => entry.id)]);
  for (const [id, info] of hostProbes) if (info.status === "master") hosts.add(id);
  if (activeHostEnvironmentId) hosts.delete(activeHostEnvironmentId);
  // A native connection or execution grant does not make another workspace's
  // private Orchestrator threads part of this workspace.
  const named = useRecoverySubjects(state, activeHostEnvironmentId, commands.rpc);
  const scoped = hosts.size ? { ...named, otherWorkspaceHosts: hosts } : named;
  useEchoNotificationSync(activeHostEnvironmentId, scoped, connection.getServerOffsetMs());
  const layout = useWorkspaceLayout(activeHostEnvironmentId, scoped);
  const activeHostEnvRecord = activeHostEnvironmentId
    ? (state.environments.get(activeHostEnvironmentId) ?? null)
    : null;
  const activeHostCandidate = activeHostEnvironmentId
    ? (candidates.find((c) => c.environmentId === activeHostEnvironmentId) ?? null)
    : null;

  const activeHostLabel =
    activeHostCandidate?.label ??
    activeHostEnvRecord?.name ??
    (resolvedTarget.kind === "none" ? "No Echo Master" : resolvedTarget.label);

  const activeHostIsRemote =
    resolvedTarget.kind === "environment"
      ? !resolvedTarget.isPrimary
      : activeHostCandidate !== null && !activeHostCandidate.isPrimary;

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
        activeHostEnvironmentId,
        activeHostLabel,
        activeHostIsRemote,
        hostProbes,
        localRole,
        refreshHostProbes,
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
  const preferredHostEnvironmentId = useWorkspaceStore((s) => s.preferredHostEnvironmentId);
  const blocked = useWorkspaceStore(
    (s) => s.damaged || (s.profile.detached && !s.preferredHostEnvironmentId),
  );

  const localEnvironmentDisabled = isLocalEnvironmentDisabled();
  const localRole = readDesktopEchoLocalRole();

  const [hostProbes, setHostProbes] = useState<ReadonlyMap<EnvironmentId, HostProbe>>(
    () => new Map(),
  );
  const [probedKeys] = useState(() => new Map<EnvironmentId, string>());

  const candidates: ReadonlyArray<HostCandidate> = environments.map((env) => {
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
    void runHostProbes({
      ids,
      force: false,
      probedKeys,
      setHostProbes,
    });
  }, [connectedEnvSignature, probedKeys]);

  const resolvedTarget: WorkspaceTarget = blocked
    ? { kind: "none", reason: "Choose a workspace." }
    : resolveWorkspaceTarget({
        preferredHostEnvironmentId,

        candidates,
        probes: hostProbes,
        localEnvironmentDisabled,
        localRole,
      });
  const targetKey = targetDescriptorKey(resolvedTarget);
  const targetEnvId = resolvedTarget.kind === "environment" ? resolvedTarget.environmentId : null;
  const targetPreparedOpt = usePreparedConnection(targetEnvId);
  const activeTargetPreparedUrl = Option.isSome(targetPreparedOpt)
    ? targetPreparedOpt.value.httpBaseUrl
    : null;

  const refreshHostProbes = async () => {
    const ids = candidates
      .filter((c) => c.isConnected || c.hasPreparedConnection)
      .map((c) => c.environmentId);
    await runHostProbes({
      ids,
      force: true,
      probedKeys,
      setHostProbes,
    });
  };

  return (
    <>
      <EchoWindowHost />
      <EchoConnectionSession
        key={targetKey}
        resolvedTarget={resolvedTarget}
        activeTargetPreparedUrl={activeTargetPreparedUrl}
        primaryEnvironmentId={primaryEnvironmentId}
        candidates={candidates}
        hostProbes={hostProbes}
        localRole={localRole}
        refreshHostProbes={refreshHostProbes}
      >
        {children}
      </EchoConnectionSession>
    </>
  );
}

/** Native thread headers can also render outside the main application shell. */
export function useOptionalEcho() {
  return use(EchoContext);
}

// A supervised tab starts on about:blank. Display the actual stream there
// instead of covering it with the native suggestions for a new tab.
export function usePreviewStartPage(idle: boolean, ref: ScopedThreadRef, tab: BrowserTab | null) {
  if (!idle || !tab || !isHelperTab(tab, ref)) return idle;
  const helper = use(EchoContext)?.state.managedThreads.get(
    managedThreadKey(ref.environmentId, ref.threadId),
  );
  return !(
    helper?.managed &&
    helper.launchedByEcho &&
    helper.purpose === "helper" &&
    helper.assistanceActionId
  );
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
  const { status, error } = useEcho();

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

  return status === "unavailable" ? <WorkspaceConnectionBanner /> : null;
}

function WorkspaceConnectionBanner() {
  const { state, activeHostEnvironmentId, retryConnection } = useEcho();
  const navigate = useNavigate();
  const [retry, setRetry] = useState<"idle" | "pending" | "attempted">("idle");
  const retrying = retry === "pending";

  const handleRetry = async () => {
    if (retrying) return;
    setRetry("pending");
    try {
      await retryConnection();
    } finally {
      setRetry("attempted");
    }
  };

  // A hydrated session keeps its last snapshot and automatically retries.
  // Expired access and identity changes clear the snapshot and need their own guidance.
  const headline = state.hydrated
    ? "Reconnecting to workspace…"
    : activeHostEnvironmentId === null
      ? "No workspace connected"
      : "Can’t connect to workspace";
  const detail = state.hydrated
    ? retry === "attempted"
      ? "Check that the workspace host is running."
      : "Showing data from the last sync."
    : state.error;

  return (
    <div
      role="status"
      data-echo-workspace-disconnected=""
      aria-live="polite"
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-warning/25 bg-warning-surface px-4 py-1.5 text-xs text-foreground"
    >
      <div className="flex min-w-0 items-center gap-2">
        <WifiOffIcon aria-hidden className="size-3.5 shrink-0 text-warning-foreground" />
        <div>
          <span className="font-medium text-warning-foreground">{headline}</span>
          {detail && <span className="ml-1 text-muted-foreground">{detail}</span>}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button size="xs" variant="outline" disabled={retrying} onClick={() => void handleRetry()}>
          <RefreshCwIcon className={retrying ? "size-3 animate-spin" : "size-3"} />
          <span>{retrying ? "Retrying…" : "Retry now"}</span>
        </Button>
        <Button
          size="xs"
          variant="ghost-muted"
          onClick={() => void navigate({ to: "/settings/workspaces" })}
        >
          <ServerIcon className="size-3" />
          <span>Manage workspaces</span>
        </Button>
      </div>
    </div>
  );
}
