import type { EnvironmentId } from "@echo/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { ArrowLeftIcon, CheckIcon, MonitorIcon, ServerIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useEcho } from "../EchoProvider";
import { probeWorkspaceHost } from "../workspaceConnection";
import { authorizeMachineExecution } from "../fleet/machineExecution";
import { enrollWithConfirmation, isMachineAuthorizationError } from "../fleet/machineGrant";
import {
  clearWindowSelection,
  workspacePath,
  saveSetup,
  selectWorkspace,
  rememberWorkspace,
  useWorkspaceStore,
  type HostProbe,
} from "../stores/workspaceStore";
import { recoverProfile, type Setup } from "../stores/workspaceRegistry";
import {
  AddEnvironmentDialog,
  Button,
  Input,
  SidebarInset,
  Switch,
  WorkspacePageHeader,
  cn,
  isElectron,
  randomUUID,
  readPreparedConnection,
  useEnvironments,
  usePrimaryEnvironmentId,
  workspaceAreaProps,
} from "../t3";
import { ServerGuide } from "./ServerGuide";
import { activateWorkspace } from "./activate";
import { canManageLocalHost, HOST_RECOVERY_INSTRUCTIONS } from "./localHost";

export function WelcomeFrame({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return (
    <SidebarInset
      {...workspaceAreaProps("home", 1, "Welcome")}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none bg-background"
    >
      {isElectron && <WorkspacePageHeader electron />}
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div
          className={cn(
            "mx-auto flex min-h-full w-full flex-col justify-center gap-6 px-6 py-10",
            wide ? "max-w-3xl" : "max-w-lg",
          )}
        >
          {children}
        </div>
      </div>
    </SidebarInset>
  );
}

function Heading({ title, children }: { title: string; children: ReactNode }) {
  return (
    <header className="space-y-2">
      <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
      <p className="text-sm leading-relaxed text-muted-foreground">{children}</p>
    </header>
  );
}

const permissionLabel: Record<string, string> = {
  "orchestration:read": "View workspace",
  "orchestration:operate": "Manage work",
  "access:write": "Manage access",
  "access:read": "View access",
  "shell:read": "Read projects",
  "shell:write": "Edit projects",
  "terminal:write": "Run terminal commands",
};

function safeAddress(id: EnvironmentId) {
  try {
    const url = new URL(readPreparedConnection(id)?.httpBaseUrl ?? "");
    return url.host;
  } catch {
    return "Native connection";
  }
}

export function WorkspaceWelcome({ hash }: { hash: string }) {
  const { profile, damaged, preferredHostEnvironmentId: selected } = useWorkspaceStore();
  const [desktop] = useState(() => window.desktopBridge?.getEchoHosts?.());
  const bridge = window.desktopBridge;
  const { state, localRole, retryConnection, refreshSnapshot, mutate: stateMutate } = useEcho();
  const navigate = useNavigate();
  const router = useRouter();
  const { environments } = useEnvironments();
  const primaryId = usePrimaryEnvironmentId();
  const setup = profile.setup;
  const [pairing, setPairing] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("Personal");
  const [remote, setRemote] = useState(!bridge?.manageEchoHost);
  const [useSystemProfiles, setUseSystemProfiles] = useState(true);
  // A second invitation may replace the verification screen without remounting.
  // Consent belongs to the reviewed setup, never the next host or a retry.
  const [executionConsent, setExecutionConsent] = useState<Setup | null>(null);
  const [probe, setProbe] = useState<HostProbe | null>(null);
  const id = setup && "id" in setup ? setup.id : null;
  const setupHost = desktop?.hosts.find((item) => item.environmentId === id);
  const target = environments.find((env) => env.environmentId === id);
  const label = target?.label ?? "Workspace host";
  const current = profile.entries.find((entry) => entry.id === selected);
  const isRecovery = damaged || desktop?.status === "recovery";
  const screen = isRecovery ? "recovery" : setup?.kind || hash;
  const ready = !!id && target?.connection.phase === "connected" && !!readPreparedConnection(id);
  const open = (next: string) => {
    saveSetup(null);
    setError(null);
    setProbe(null);
    void navigate({ to: "/welcome", hash: next, replace: true });
  };
  const enter = (path = "/echo") => {
    saveSetup(null);
    router.history.replace(path);
  };
  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      await action();
    } catch (cause) {
      setError(
        isMachineAuthorizationError(cause)
          ? cause.message
          : "Could not finish setup. Check the host and your permissions, then retry.",
      );
    } finally {
      setBusy(false);
    }
  };
  const verify = (environmentId: EnvironmentId) => {
    setError(null);
    setProbe(null);
    saveSetup({ kind: "verify", id: environmentId });
  };

  useEffect(() => {
    if (
      isRecovery ||
      setupHost?.unavailable ||
      !id ||
      (setup?.kind !== "verify" && setup?.kind !== "create")
    )
      return;
    let cancelled = false;
    const timeout = setTimeout(() => {
      if (!cancelled)
        setProbe({
          status: "offline",
          reason: "Still waiting for the host. Check the machine and retry.",
        });
    }, 15000);
    if (ready)
      void probeWorkspaceHost(id).then((result) => {
        if (cancelled) return;
        clearTimeout(timeout);
        setProbe(result);
        if (result.status === "master" && setup.kind === "create") {
          rememberWorkspace(id, {
            name: result.hello?.workspaceName || setup.name,
            host: label,
            lastConnectedAt: Date.now(),
            showGettingStarted: true,
          });
          selectWorkspace(id, { kind: "agents", id });
        }
      });
    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [id, ready, setup, label, isRecovery, setupHost]);

  const enrollment =
    setup?.kind === "enroll" &&
    !setupHost?.unavailable &&
    selected === setup.id &&
    state.hydrated &&
    state.status === "connected" &&
    state.hello?.masterEnvironmentId === setup.id
      ? setup
      : null;
  const machine = enrollment && primaryId ? state.environments.get(primaryId) : undefined;
  const registered = machine?.role === "worker" && machine.status === "connected";
  const [attempt, setAttempt] = useState<{
    setup: Setup;
    machineId: EnvironmentId;
    result: Awaited<ReturnType<typeof enrollWithConfirmation>> | null;
  } | null>(null);
  const activeAttempt =
    attempt?.setup === enrollment && attempt?.machineId === primaryId ? attempt : null;
  const result = activeAttempt?.result;
  // Derive pending from the current attempt so buttons are disabled even on
  // the render before its effect starts. A one-use grant can be consumed
  // before the live feed delivers its worker record. Await its response.
  const enrolling = !!(
    enrollment &&
    !result &&
    !isRecovery &&
    localRole === "worker" &&
    primaryId &&
    primaryId !== enrollment.id &&
    (activeAttempt || state.hello?.canAddMachine) &&
    !machine
  );
  useEffect(() => {
    if (!enrolling || !enrollment || !primaryId) return;
    const controller = new AbortController();
    const { signal } = controller;
    void enrollWithConfirmation({
      mutate: (method, payload) => {
        setAttempt({ setup: enrollment, machineId: primaryId, result: null });
        return stateMutate(method, payload);
      },
      refreshSnapshot,
      signal,
      authorize: (mutate) =>
        authorizeMachineExecution({
          environmentId: primaryId,
          workspaceEnvironmentId: enrollment.id,
          mutate,
          signal,
        }),
    }).then((result) => {
      if (!signal.aborted) setAttempt({ setup: enrollment, machineId: primaryId, result });
    });
    return () => controller.abort();
  }, [enrolling, enrollment, primaryId, stateMutate, refreshSnapshot]);

  const saved = environments.filter((env) => env.entry.target._tag !== "PrimaryConnectionTarget");
  const changeMachine = (
    <AddEnvironmentDialog
      hideTrigger
      open={pairing}
      routeTarget={null}
      error={pairError}
      onErrorChange={setPairError}
      onOpenChange={setPairing}
      savedEnvironments={saved}
      onConnected={verify}
    />
  );
  const cancel = (
    <Button variant="ghost" disabled={busy} className="self-start" onClick={() => open("")}>
      <ArrowLeftIcon /> Back
    </Button>
  );
  const host = desktop?.hosts.find((item) => item.environmentId === selected);
  const pairs = (
    <div className="space-y-3">
      {environments.length > 0 && (
        <div className="divide-y divide-border/50 rounded-xl border border-border/60 bg-card">
          {environments.map((env) => (
            <button
              key={env.environmentId}
              type="button"
              onClick={() => verify(env.environmentId)}
              className="flex w-full items-center gap-3 rounded-lg px-4 py-3 text-left hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ServerIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="flex-1 truncate text-sm font-medium">{env.label}</span>
              <span className="text-xs text-muted-foreground">
                {env.connection.phase === "connected" ? "Connected" : "Check connection"}
              </span>
            </button>
          ))}
        </div>
      )}
      <Button variant="outline" className="w-full" onClick={() => setPairing(true)}>
        Connect another machine
      </Button>
    </div>
  );

  const connect = async (environmentId: EnvironmentId, execute: boolean) => {
    const next: Setup | null = execute ? { kind: "enroll", id: environmentId } : null;
    const path = await activateWorkspace(environmentId, next);
    if (!path) return;
    if (!execute) {
      enter(path);
      return;
    }
    if (localRole === "off") await bridge?.setEchoLocalRole?.("worker");
  };
  let content: ReactNode;
  if (isRecovery) {
    content = (
      <>
        <Heading title="Recover workspace settings">
          Echo stopped setup to protect your data. Restore a saved configuration or reconnect to
          existing hosts.
        </Heading>
        {desktop?.status === "recovery" ? (
          <Button
            onClick={() =>
              void run(async () => {
                await bridge?.manageEchoHost?.({ kind: "repair", confirmed: true });
              })
            }
          >
            Repair local configuration
          </Button>
        ) : (
          <>
            <Button
              onClick={() =>
                void run(async () => {
                  recoverProfile(localStorage, false);
                  clearWindowSelection();
                  location.reload();
                })
              }
            >
              Restore previous list
            </Button>
            <Button
              variant="outline"
              onClick={() =>
                void run(async () => {
                  recoverProfile(localStorage, true);
                  clearWindowSelection();
                  location.reload();
                })
              }
            >
              Rebuild list and keep workspace data
            </Button>
          </>
        )}
      </>
    );
  } else if (setupHost?.unavailable || (screen === "reconnect" && host?.unavailable)) {
    content = (
      <>
        <Heading title="Workspace unavailable">{HOST_RECOVERY_INSTRUCTIONS}</Heading>
        <Button variant="outline" onClick={() => open("connect")}>
          Switch workspace
        </Button>
        <Button variant="ghost" onClick={() => void navigate({ to: "/settings/workspaces" })}>
          Manage workspaces
        </Button>
        {cancel}
      </>
    );
  } else if (screen === "reconnect") {
    const auth = /401|403|unauthorized|authorization|expired|identity|forbidden/iu.test(
      state.error ?? "",
    );
    const upgrade = state.error?.startsWith("Incompatible");
    content = (
      <>
        <Heading
          title={
            upgrade
              ? "Update Echo"
              : auth
                ? "Reconnect your account"
                : "Reconnect to " + (current?.name ?? "your workspace")
          }
        >
          {upgrade
            ? "Update Echo on this device and its host to the same version."
            : auth
              ? "Access has expired or changed. Verify the address and request a new invitation."
              : "Check the host and your network. Work on other machines can continue."}
        </Heading>
        {host && !host.running && canManageLocalHost(host, "start") && (
          <Button
            onClick={() =>
              void run(async () => {
                await bridge?.manageEchoHost?.({ kind: "start", id: host.id });
                location.reload();
              })
            }
          >
            Start workspace host
          </Button>
        )}
        <Button
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await retryConnection();
              enter(workspacePath(current));
            })
          }
        >
          {state.status === "connected" ? "Open workspace" : "Retry"}
        </Button>
        <Button variant="outline" onClick={() => setPairing(true)}>
          Pair again
        </Button>
        <Button variant="ghost" onClick={() => open("connect")}>
          Switch workspace
        </Button>
        <Button variant="ghost" onClick={() => void navigate({ to: "/settings/workspaces" })}>
          Manage workspaces
        </Button>
      </>
    );
  } else if (setup?.kind === "enroll") {
    const done = registered || result?.status === "confirmed";
    const pending = busy || enrolling;
    const previouslyLinked = !!machine;
    const message = enrolling
      ? "Checking local execution…"
      : previouslyLinked
        ? "Check this computer’s execution access in Environments."
        : result && result.status !== "confirmed"
          ? result.message
          : localRole === "off"
            ? "Start the local environment to continue."
            : enrollment && !state.hello?.canAddMachine
              ? "Ask a workspace administrator to allow execution on this computer."
              : "Waiting for a connection…";
    content = (
      <>
        <Heading title={done ? "This computer is ready" : "Workspace connected"}>
          {done
            ? "The workspace can now run work on this computer."
            : "Your workspace is available even if it cannot reach this computer."}
        </Heading>
        {!done && (
          <p role="status" className="text-sm text-muted-foreground">
            {message}
          </p>
        )}
        {!done && !previouslyLinked && (!enrollment || state.hello?.canAddMachine) && (
          <Button
            variant="outline"
            disabled={pending}
            onClick={() =>
              void run(async () => {
                if (localRole === "off") await bridge?.setEchoLocalRole?.("worker");
                else {
                  await retryConnection();
                  await refreshSnapshot();
                  if (useWorkspaceStore.getState().profile.setup === setup) saveSetup({ ...setup });
                }
              })
            }
          >
            Retry
          </Button>
        )}
        {!done && (
          <Button
            variant="outline"
            disabled={pending}
            onClick={() => {
              saveSetup(null);
              void navigate({ to: "/settings/connections" });
            }}
          >
            Connection details
          </Button>
        )}
        <Button disabled={pending} onClick={() => enter(workspacePath(current))}>
          {done || previouslyLinked || result?.status === "unknown"
            ? "Open workspace"
            : "Continue without local execution"}
        </Button>
      </>
    );
  } else if (setup?.kind === "create" || setup?.kind === "verify") {
    const hello =
      probe?.status === "master" && probe.hello?.masterEnvironmentId === setup.id
        ? probe.hello
        : null;
    const localWorker =
      localRole !== "master" &&
      bridge?.setEchoLocalRole &&
      hello?.canAddMachine &&
      primaryId !== id &&
      !desktop?.hosts.some((item) => item.environmentId === id);
    content = (
      <>
        <Heading title={setup.kind === "create" ? "Starting " + setup.name : "Verify workspace"}>
          {hello
            ? "Check the workspace and your access before connecting."
            : (probe?.reason ?? "Waiting for a secure connection to the host…")}
        </Heading>
        {hello && setup.kind === "verify" ? (
          <>
            <dl className="divide-y divide-border/50 rounded-xl border bg-card text-sm">
              {Object.entries({
                Workspace: hello.workspaceName || label,
                Host: label,
                Address: safeAddress(setup.id),
                Access:
                  hello.permissions
                    ?.map((permission) => permissionLabel[permission] ?? permission)
                    .join(", ") || "Permissions unavailable on this version",
                Status: "Connected",
              }).map(([key, value]) => (
                <div key={key} className="flex items-start justify-between gap-5 px-4 py-3">
                  <dt className="text-muted-foreground">{key}</dt>
                  <dd className="min-w-0 text-right wrap-anywhere">{value}</dd>
                </div>
              ))}
            </dl>
            {localWorker && (
              <label className="flex items-center justify-between gap-4 text-sm">
                <span>
                  Allow this workspace to run work on this computer
                  <span className="mt-1 block text-xs text-muted-foreground">
                    Echo can use authorized local agents and projects when this computer is
                    available.
                  </span>
                </span>
                <Switch
                  checked={executionConsent === setup}
                  onCheckedChange={(enabled) => setExecutionConsent(enabled ? setup : null)}
                />
              </label>
            )}
            <Button
              disabled={busy}
              onClick={() =>
                void run(() =>
                  connect(setup.id, Boolean(localWorker && executionConsent === setup)),
                )
              }
            >
              {hash === "create" ? "Connect to existing workspace" : "Connect"}
            </Button>
            {hash === "create" && (
              <Button variant="outline" onClick={() => open("server")}>
                Set up a separate workspace
              </Button>
            )}
          </>
        ) : (
          probe && (
            <>
              <Button
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    if (setup.kind === "create" && !ready) {
                      const found = bridge
                        ?.getEchoHosts?.()
                        .hosts.find((item) => item.environmentId === setup.id);
                      if (!found) await bridge?.manageEchoHost?.(setup);
                      else if (found.unavailable) {
                        setError(HOST_RECOVERY_INSTRUCTIONS);
                        return;
                      } else if (!found.running && canManageLocalHost(found, "start"))
                        await bridge?.manageEchoHost?.({ kind: "start", id: found.id });
                    }
                    setProbe(null);
                    saveSetup({ ...setup });
                  })
                }
              >
                Retry
              </Button>
              {probe.status === "worker_only" && (
                <Button
                  variant="outline"
                  onClick={() => {
                    open("server");
                  }}
                >
                  Set up a new server
                </Button>
              )}
              <Button variant="outline" onClick={() => setPairing(true)}>
                Pair again
              </Button>
            </>
          )
        )}
        {cancel}
      </>
    );
  } else if (screen === "worker") {
    content = (
      <>
        <Heading title="Set up this computer as a worker">
          Run local agents and projects without creating a workspace. Authorize each workspace
          separately in Environments.
        </Heading>
        {localRole === "off" ? (
          <Button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                saveSetup({ kind: "worker" });
                await bridge?.setEchoLocalRole?.("worker");
              })
            }
          >
            Start local environment
          </Button>
        ) : (
          <>
            <Button onClick={() => open("connect")}>Connect to a workspace</Button>
            <Button
              variant="outline"
              onClick={() => {
                saveSetup(null);
                void navigate({ to: "/settings/access" });
              }}
            >
              Sharing &amp; access
            </Button>
          </>
        )}
        {cancel}
      </>
    );
  } else if (screen === "server") {
    content = (
      <>
        <Heading title="Set up a separate workspace">
          Host a new workspace without changing existing machines or data.
        </Heading>
        <label className="text-sm font-medium">
          Workspace name
          <Input
            className="mt-2"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={120}
          />
        </label>
        <ServerGuide name={name} pair={() => setPairing(true)} />
        <Button variant="ghost" onClick={() => open("create")}>
          Back
        </Button>
      </>
    );
  } else if (screen === "create") {
    content = (
      <>
        <Heading title="Create a workspace">
          Choose where Echo will store your work and run your Orchestrator.
        </Heading>
        <label className="space-y-2 text-sm font-medium">
          Workspace name
          <Input
            className="mt-2"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={120}
          />
        </label>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Workspace host</legend>
          <div className="divide-y divide-border/50 rounded-xl border bg-card">
            {[false, true].map((other) => (
              <button
                type="button"
                key={String(other)}
                aria-pressed={remote === other}
                className="flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left text-sm hover:bg-accent disabled:opacity-50"
                disabled={!other && !bridge?.manageEchoHost}
                onClick={() => setRemote(other)}
              >
                {other ? <ServerIcon className="size-4" /> : <MonitorIcon className="size-4" />}
                <span className="flex-1">
                  {other ? "Another machine" : "This computer"}
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {other
                      ? "Keep working when this device disconnects."
                      : bridge?.manageEchoHost
                        ? "Recommended · Runs while this computer is awake."
                        : "Available in Echo Desktop."}
                  </span>
                </span>
                {other === remote && <CheckIcon className="size-4 text-primary" />}
              </button>
            ))}
          </div>
        </fieldset>
        {remote ? (
          <>
            {pairs}
            <Button variant="outline" onClick={() => open("server")}>
              Set up a new server
            </Button>
          </>
        ) : (
          <>
            <label className="flex items-center justify-between gap-4 text-sm">
              <span>
                <span id="agent-profile-label">Use this computer’s agent profiles</span>
                <span
                  id="agent-profile-description"
                  className="mt-1 block text-xs text-muted-foreground"
                >
                  {useSystemProfiles
                    ? "Anyone who can run agents here can use your existing sign-ins and settings."
                    : "Agents use separate profiles for this workspace. You may need to sign in again."}
                </span>
              </span>
              <Switch
                aria-labelledby="agent-profile-label"
                aria-describedby="agent-profile-description"
                checked={useSystemProfiles}
                disabled={busy}
                onCheckedChange={setUseSystemProfiles}
              />
            </label>
            <Button
              disabled={busy || !name.trim()}
              onClick={() =>
                void run(async () => {
                  const action = {
                    kind: "create",
                    name: name.trim(),
                    id: randomUUID() as EnvironmentId,
                    agentProfile: useSystemProfiles ? "system" : "workspace",
                  } as const;
                  saveSetup(action);
                  await bridge?.manageEchoHost?.(action);
                })
              }
            >
              Create workspace
            </Button>
          </>
        )}
        {cancel}
      </>
    );
  } else if (screen === "connect") {
    content = (
      <>
        <Heading title="Connect to a workspace">
          Select a machine or use a pairing link, code or SSH connection.
        </Heading>
        {pairs}
        {cancel}
      </>
    );
  } else {
    content = (
      <div className="mx-auto flex w-full max-w-sm flex-col items-center gap-6 text-center">
        <img alt="" src="/echo-app-icon.svg" className="size-10" />
        <Heading title="Welcome to Echo">
          Organize your work, coordinate agents and manage projects across your machines.
        </Heading>
        <div className="flex w-full flex-col gap-2">
          <Button onClick={() => open("create")}>Create a workspace</Button>
          <Button variant="outline" onClick={() => open("connect")}>
            Connect to a workspace
          </Button>
          {bridge?.setEchoLocalRole && localRole !== "master" && (
            <Button variant="ghost-muted" onClick={() => open("worker")}>
              Set up this computer as a worker
            </Button>
          )}
          {current && (
            <Button variant="ghost" onClick={() => enter(workspacePath(current))}>
              Return to {current.name}
            </Button>
          )}
        </div>
      </div>
    );
  }
  return (
    <WelcomeFrame>
      {content}
      {error && (
        <p role="alert" className="text-sm text-destructive-foreground">
          {error}
        </p>
      )}
      {changeMachine}
    </WelcomeFrame>
  );
}
