import { WorkspaceDiagnostics } from "./WorkspaceDiagnostics";
import { useRecoveryLanguage } from "../actions/recoverySubjects";
import { ECHO_RPC_METHODS, type EnvironmentId } from "@echo/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { ChevronRightIcon, LayersIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { useEcho } from "../EchoProvider";
import { rememberWorkspace, forgetWorkspace, useWorkspaceStore } from "../stores/workspaceStore";
import { workspace, type Workspace } from "../stores/workspaceRegistry";
import { activateWorkspace } from "../workspaces/activate";
import {
  type HostAction,
  canManageLocalHost,
  HOST_RECOVERY_INSTRUCTIONS,
} from "../workspaces/localHost";
import {
  Button,
  Input,
  ITEM_ROW_CLASSNAME,
  PageEmptyState,
  SettingsPageContainer,
  SettingsRow,
  SettingsScopeMenu,
  SettingsSection,
  Switch,
  cn,
  requestConfirmDialog,
  toastManager,
} from "../t3";

const readHosts = () => window.desktopBridge?.getEchoHosts?.();
type Host = NonNullable<ReturnType<typeof readHosts>>["hosts"][number];
function WorkspaceIcon({ entry }: { entry: Workspace }) {
  return entry.icon ? (
    <span className="max-w-6 truncate">{entry.icon}</span>
  ) : (
    <LayersIcon className="size-4" />
  );
}

export function WorkspaceSettings({ selectedId }: { selectedId?: string | undefined }) {
  const diagnosticLocale = useRecoveryLanguage();
  const { profile, preferredHostEnvironmentId } = useWorkspaceStore();
  const [desktop, setDesktop] = useState(readHosts);
  const navigate = useNavigate();
  const open = (workspaceId?: string) =>
    void navigate({
      to: "/settings/workspaces",
      search: workspaceId ? { workspaceId } : {},
    });
  const entries = [...profile.entries];
  for (const host of desktop?.hosts ?? []) {
    const index = entries.findIndex((entry) => entry.id === host.environmentId);
    if (index === -1) {
      entries.push(workspace(host.environmentId as EnvironmentId, host.name));
    } else if (host.unavailable) {
      // Local renames cannot change the name served to connected devices.
      entries[index] = { ...entries[index]!, name: host.name };
    }
  }
  const selected = entries.find((entry) => entry.id === selectedId);
  const localHost = (entry: Workspace) =>
    desktop?.hosts.find((item) => item.environmentId === entry.id);
  const subtitle = (entry: Workspace) => {
    const host = localHost(entry);
    if (host?.archived) return "Archived on this computer";
    if (host?.unavailable) return "Unavailable on this computer";
    if (host && !host.running) return "Stopped on this computer";
    return [
      entry.id === preferredHostEnvironmentId ? "Current workspace" : null,
      host ? "This computer" : entry.host,
    ]
      .filter(Boolean)
      .join(" · ");
  };
  return (
    <SettingsPageContainer key={selectedId} className={selected ? "gap-6" : "min-h-full"}>
      <p className="flex min-w-0 flex-wrap items-center gap-1.5 px-3 text-sm text-muted-foreground sm:px-4">
        Applying settings for
        <SettingsScopeMenu
          ariaLabel="Workspace scope"
          icon={selected && <WorkspaceIcon entry={selected} />}
          label={selected?.name ?? "All workspaces"}
          value={selected ? "workspace:" + selected.id : "all"}
          onChange={(value) => open(value === "all" ? undefined : value.slice(10))}
          searchLabel="Search workspaces"
          allOption={{ value: "all", label: "All workspaces" }}
          optionValues={entries.map((entry) => "workspace:" + entry.id)}
          getOptions={() =>
            entries.map((entry) => ({
              value: "workspace:" + entry.id,
              label: entry.name,
              secondary: subtitle(entry),
              icon: <WorkspaceIcon entry={entry} />,
            }))
          }
        />
      </p>
      {selected ? (
        <WorkspaceDetails
          key={selected.id}
          entry={selected}
          host={localHost(selected)}
          onChange={() => setDesktop(readHosts())}
          onClose={() => open()}
        />
      ) : (
        <div className="flex flex-1 flex-col justify-center gap-4">
          <PageEmptyState
            icon={<LayersIcon />}
            title="Choose a workspace"
            description="Manage workspace names, connections and local hosting on this device."
          >
            <div className="flex flex-wrap justify-center gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => void navigate({ to: "/welcome", hash: "create" })}
              >
                <PlusIcon />
                Create workspace
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void navigate({ to: "/welcome", hash: "connect" })}
              >
                Connect to workspace
              </Button>
            </div>
          </PageEmptyState>
          {!!entries.length && (
            <SettingsSection id="workspaces" title="Your workspaces">
              {entries.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => open(entry.id)}
                  className={cn(
                    ITEM_ROW_CLASSNAME,
                    "flex w-full min-w-0 cursor-pointer items-center gap-3 text-left hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  )}
                >
                  <WorkspaceIcon entry={entry} />
                  <span className="min-w-0 truncate text-sm font-medium">{entry.name}</span>
                  <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                    {subtitle(entry)}
                  </span>
                  <ChevronRightIcon className="size-4 text-muted-foreground" />
                </button>
              ))}
            </SettingsSection>
          )}
        </div>
      )}
      <WorkspaceDiagnostics fr={diagnosticLocale === "fr"} selectedId={selectedId} />
    </SettingsPageContainer>
  );
}

function WorkspaceDetails({
  entry,
  host,
  onChange,
  onClose,
}: {
  entry: Workspace;
  host: Host | undefined;
  onChange: () => void;
  onClose: () => void;
}) {
  const { state, mutate, hostProbes, activeHostEnvironmentId } = useEcho();
  const active = activeHostEnvironmentId === entry.id;
  const connected = !host?.unavailable && active && state.status === "connected";
  const localRename = host?.unavailable && canManageLocalHost(host, "rename");
  const canEdit = connected && state.hello?.permissions?.includes("access:write");
  const [draftName, setName] = useState<string | null>(null);
  const [draftIcon, setIcon] = useState<string | null>(null);
  const name = draftName ?? entry.name;
  const icon = draftIcon ?? entry.icon ?? "";
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const router = useRouter();
  const update = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch {
      toastManager.add({
        type: "error",
        title: "Workspace change failed",
        description: "Check host availability, access and the local snapshot before retrying.",
      });
    } finally {
      setBusy(false);
      onChange();
    }
  };
  const manage = async (action: HostAction) => {
    const bridge = window.desktopBridge;
    if (!host || !bridge?.manageEchoHost) throw new Error("Missing local host.");
    if (!canManageLocalHost(host, action.kind)) throw new Error(HOST_RECOVERY_INSTRUCTIONS);
    await bridge.manageEchoHost({ ...action, id: host.id });
  };
  const trigger = (action: HostAction, warning?: string) =>
    void update(async () => {
      if (warning && !(await requestConfirmDialog(warning))) return;
      await manage({ ...action, confirmed: !!warning });
      if (action.kind === "delete") {
        forgetWorkspace(entry.id);
        onClose();
      }
    });
  const machines = [...state.environments.values()].filter((item) => item.status !== "removed");
  const devices = [...state.devices.values()].filter((item) => !item.revokedAt);
  const verified = hostProbes.get(entry.id)?.status === "master";
  const status = host?.archived
    ? "Archived"
    : host?.unavailable
      ? "Unavailable"
      : host && !host.running
        ? "Stopped"
        : connected
          ? "Connected"
          : active
            ? "Reconnecting"
            : verified
              ? "Available"
              : "Connection required";
  const changed = name.trim() !== entry.name || icon.trim() !== (entry.icon ?? "");
  return (
    <>
      <SettingsSection id="workspaces" title="Workspace" hideTitle>
        <SettingsRow
          title={localRename ? "Local name" : "Name"}
          description={
            localRename
              ? "Only the name on this computer changes."
              : "Shown on devices connected to this workspace."
          }
          control={
            <Input
              aria-label="Workspace name"
              className="w-64 max-w-full"
              size="sm"
              value={name}
              maxLength={120}
              disabled={(!canEdit && !localRename) || busy}
              onChange={(event) => setName(event.target.value)}
            />
          }
        />
        <SettingsRow
          title="Workspace icon"
          description="Use an emoji or initials. Leave empty for the automatic icon."
          control={
            <Input
              aria-label="Workspace icon"
              size="sm"
              className="w-24"
              value={icon}
              maxLength={12}
              disabled={!canEdit || busy}
              onChange={(event) => setIcon(event.target.value)}
            />
          }
        />
        {(canEdit || localRename) && changed && (
          <SettingsRow
            title="Save changes"
            control={
              <Button
                size="sm"
                disabled={busy || !name.trim()}
                onClick={() =>
                  void update(async () => {
                    if (localRename) {
                      await manage({ kind: "rename", name: name.trim() });
                      setName(null);
                      setConfirm("");
                      return;
                    }
                    const saved = await mutate<{ name: string; icon: string | null }>(
                      ECHO_RPC_METHODS.workspaceUpdate,
                      { name: name.trim(), icon: icon.trim() || null },
                    );
                    setName(null);
                    setIcon(null);
                    if (useWorkspaceStore.getState().preferredHostEnvironmentId !== entry.id)
                      return;
                    rememberWorkspace(entry.id, { name: saved.name, icon: saved.icon });
                    if (host && saved.name !== host.name)
                      await manage({ kind: "rename", name: saved.name });
                  })
                }
              >
                Save
              </Button>
            }
          />
        )}
        <SettingsRow
          title="Host"
          description={
            host?.unavailable
              ? HOST_RECOVERY_INSTRUCTIONS
              : host
                ? "This computer"
                : entry.host || "Saved machine"
          }
          control={
            <span role="status" className="text-sm">
              {status}
            </span>
          }
        />
        {!connected && !host?.archived && !host?.unavailable && (!host || host.running) && (
          <SettingsRow
            title="Open workspace"
            description="Verify the host and return to your last page."
            control={
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void update(async () => {
                    const path = await activateWorkspace(entry.id);
                    if (path) router.history.replace(path);
                  })
                }
              >
                {active ? "Reconnect" : "Switch workspace"}
              </Button>
            }
          />
        )}
      </SettingsSection>
      {host?.archived ? (
        <SettingsSection title="Recovery">
          <SettingsRow
            title="Recover workspace"
            description="Restore this workspace to the list with hosting stopped."
            control={
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => trigger({ kind: "unarchive" })}
              >
                Recover
              </Button>
            }
          />
        </SettingsSection>
      ) : (
        host &&
        !host.unavailable && (
          <SettingsSection title="This computer">
            <SettingsRow
              title="Host this workspace on this computer"
              description="Work continues when you switch workspaces."
              control={
                <Switch
                  aria-label="Host this workspace on this computer"
                  checked={host.running}
                  disabled={busy}
                  onCheckedChange={(enabled) =>
                    enabled
                      ? trigger({ kind: "start" })
                      : trigger(
                          { kind: "stop" },
                          "Stop this workspace? Running work may be interrupted and all devices will lose access until you start it again." +
                            (host.autoStart
                              ? " This also turns off automatic startup at sign-in."
                              : ""),
                        )
                  }
                />
              }
            />
            <SettingsRow
              title="Start automatically when I sign in"
              description="Start Echo and this host at sign-in."
              control={
                <Switch
                  aria-label="Start automatically when I sign in"
                  checked={host.autoStart}
                  disabled={busy || !host.running}
                  onCheckedChange={(enabled) => trigger({ kind: "autostart", enabled })}
                />
              }
            />
            {!host.primary && (
              <SettingsRow
                title="Use this computer’s agent profiles"
                description={
                  "When enabled, agents use your existing sign-ins and settings. " +
                  (host.running
                    ? "Stop hosting to change this setting."
                    : "Start hosting again to use the selected profiles.")
                }
                control={
                  <Switch
                    aria-label="Use this computer’s agent profiles"
                    checked={host.agentProfile === "system"}
                    disabled={busy || host.running}
                    onCheckedChange={(enabled) =>
                      trigger(
                        { kind: "agentProfile", agentProfile: enabled ? "system" : "workspace" },
                        enabled
                          ? "Use this computer’s agent profiles? Anyone who can run agents here can use your existing sign-ins and settings."
                          : "Use separate agent profiles? You may need to sign in again for this workspace.",
                      )
                    }
                  />
                }
              />
            )}
          </SettingsSection>
        )
      )}
      {connected && (
        <SettingsSection title="Access">
          <SettingsRow
            title="Machines"
            description={
              machines.filter((item) => item.status === "connected").length + " connected"
            }
            control={
              <Button
                variant="outline"
                size="sm"
                onClick={() => void navigate({ to: "/settings/connections" })}
              >
                Environments
              </Button>
            }
          />
          <SettingsRow
            title="Workspace devices"
            description={
              canEdit ? devices.length + " authorized" : "Review your connection and permissions."
            }
            control={
              <Button
                variant="outline"
                size="sm"
                onClick={() => void navigate({ to: "/settings/access" })}
              >
                Sharing &amp; access
              </Button>
            }
          />
        </SettingsSection>
      )}
      {host && !host.archived && !host.unavailable && (
        <SettingsSection title="Backup and restore">
          <SettingsRow
            title="Local workspace snapshot"
            description={
              (host.backupAt
                ? "Last saved " + new Date(host.backupAt).toLocaleString() + ". "
                : "") +
              "Stop the host first. Snapshots include Echo data. Projects, native threads and credentials stay on their machines."
            }
            control={
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || host.running}
                  onClick={() =>
                    trigger(
                      { kind: "backup" },
                      host.backupAt ? "Replace the previous local snapshot?" : undefined,
                    )
                  }
                >
                  Back up
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || host.running || !host.backupAt}
                  onClick={() =>
                    trigger(
                      { kind: "restore" },
                      "Restore the local snapshot? This replaces current workspace data. Echo will check for newer work or permission changes first.",
                    )
                  }
                >
                  Restore
                </Button>
              </div>
            }
          />
        </SettingsSection>
      )}
      <SettingsSection title="Advanced">
        <SettingsRow
          title="Workspace identity"
          description={<code className="text-xs wrap-anywhere">{entry.id}</code>}
        />
        <SettingsRow
          title="Last connected"
          description={
            entry.lastConnectedAt
              ? new Date(entry.lastConnectedAt).toLocaleString()
              : "No recorded connection"
          }
        />
      </SettingsSection>
      {!host?.archived && (
        <SettingsSection title="Danger zone">
          {!host && (
            <SettingsRow
              title="Remove from this device"
              description="The workspace keeps running. Manage native machine access separately in Environments."
              control={
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    void update(async () => {
                      if (
                        !(await requestConfirmDialog(
                          "Remove this workspace from the list on this device?",
                        ))
                      )
                        return;
                      forgetWorkspace(entry.id);
                      if (active) await navigate({ to: "/welcome", replace: true });
                      else onClose();
                    })
                  }
                >
                  Remove
                </Button>
              }
            />
          )}
          {host && !host.archived && (
            <SettingsRow
              title={host.unavailable ? "Archive local workspace" : "Delete local workspace"}
              description={
                host.unavailable
                  ? "Type “" +
                    host.name +
                    "” to archive this entry. Echo keeps any existing files and backups."
                  : "Stop the host and type “" +
                    host.name +
                    "” to confirm. Echo archives the workspace and keeps its files and existing backups."
              }
              control={
                <div className="flex max-w-full gap-2">
                  <Input
                    size="sm"
                    aria-label="Confirm workspace name"
                    value={confirm}
                    disabled={busy || host.running}
                    onChange={(event) => setConfirm(event.target.value)}
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || host.running || confirm !== host.name}
                    onClick={() =>
                      trigger(
                        { kind: "delete", name: confirm },
                        host.unavailable
                          ? "Archive this workspace entry without making a new backup?"
                          : "Delete this workspace from active use and archive its data locally?",
                      )
                    }
                  >
                    {host.unavailable ? "Archive" : "Delete"}
                  </Button>
                </div>
              }
            />
          )}
        </SettingsSection>
      )}
    </>
  );
}
