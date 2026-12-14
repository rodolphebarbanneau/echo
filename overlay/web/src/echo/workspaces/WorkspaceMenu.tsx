import { CheckIcon, LayersIcon, LinkIcon, PlusIcon, SettingsIcon } from "lucide-react";
import { useState } from "react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { cancelWorkspaceSwitch, useEchoMasterStore } from "../stores/echoMasterStore";
import { MenuGroup, MenuItem, MenuSearchInput, MenuSeparator, toastManager } from "../t3";
import { activateWorkspace } from "./activate";

export function WorkspaceMenu() {
  const { profile, preferredMasterEnvironmentId } = useEchoMasterStore();
  const [query, setQuery] = useState("");
  const navigate = useNavigate();
  const router = useRouter();
  const openSetup = (hash: "create" | "connect") => {
    cancelWorkspaceSwitch();
    void navigate({ to: "/welcome", hash });
  };
  const matches = profile.entries.filter((entry) =>
    (entry.name + " " + entry.host).toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <>
      <MenuSeparator />
      <MenuGroup>
        {profile.entries.length > 6 && (
          <MenuSearchInput
            aria-label="Search workspaces"
            placeholder="Search workspaces…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        )}
        <div className="max-h-44 overflow-y-auto">
          {matches.map((entry) => (
            <MenuItem
              key={entry.id}
              onClick={async () => {
                if (preferredMasterEnvironmentId === entry.id) return cancelWorkspaceSwitch();
                try {
                  const path = await activateWorkspace(entry.id);
                  if (path) router.history.replace(path);
                } catch {
                  toastManager.add({
                    type: "error",
                    title: "Could not switch to " + entry.name,
                    description:
                      "Your current workspace is still open. Check the host in Workspaces and try again.",
                  });
                }
              }}
            >
              {entry.icon ? <span className="max-w-6 truncate">{entry.icon}</span> : <LayersIcon />}
              <span className="min-w-0 flex-1 truncate">{entry.name}</span>
              {preferredMasterEnvironmentId === entry.id && (
                <CheckIcon aria-label="Current workspace" />
              )}
            </MenuItem>
          ))}
          {!matches.length && query && (
            <div role="status" className="px-2 py-1 text-xs text-muted-foreground">
              No matching workspaces
            </div>
          )}
        </div>
        <MenuItem onClick={() => openSetup("create")}>
          <PlusIcon />
          Create workspace
        </MenuItem>
        <MenuItem onClick={() => openSetup("connect")}>
          <LinkIcon />
          Connect to workspace
        </MenuItem>
        <MenuItem
          onClick={() => {
            cancelWorkspaceSwitch();
            void navigate({ to: "/settings/workspaces" });
          }}
        >
          <SettingsIcon />
          Manage workspaces
        </MenuItem>
      </MenuGroup>
    </>
  );
}
