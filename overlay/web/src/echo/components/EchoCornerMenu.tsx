import { selectFleetEnvironments } from "@echo/client/state/fleet";
import { useNavigate } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  BlocksIcon,
  FolderRootIcon,
  KeyboardIcon,
  OrbitIcon,
  PanelsTopLeftIcon,
  RefreshCwIcon,
  ServerIcon,
  SettingsIcon,
} from "lucide-react";
import { WorkspaceMenu } from "../workspaces/WorkspaceMenu";
import { useEcho } from "../EchoProvider";
import { AutomationWorkspaceMenuItems } from "../orchestrator/AutomationControls";
import { useShownWorkspacePathname } from "../routes/EchoRouteView";
import { orbitDestination, resolveEchoRouteTarget } from "../routes/echoRoutes";
import { useSidebarScopeStore } from "../stores/sidebarScopeStore";
import {
  Button,
  Kbd,
  Menu,
  MenuGroup,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  SharedTooltipTrigger,
  cn,
} from "../t3";
import { EnvironmentAvatar } from "./EchoBrand";
import { openEchoShortcutsDialog } from "./GlobalShortcuts";

/**
 * Far top-right account / workspace avatar menu.
 * Renders a deterministic GitHub-style identicon seeded from the active Master environment
 * alias/ID (ready to display a user's profile picture when hosted accounts/VPS environments
 * are enabled). Mounted once at the true outer top-right corner of the app window.
 */
export function EchoCornerMenu({
  onSidebar = false,
  className,
}: {
  readonly onSidebar?: boolean;
  readonly className?: string;
}) {
  const navigate = useNavigate();
  const { state, status, activeHostEnvironmentId, activeHostLabel, retryConnection } = useEcho();
  const { pathname: shownPathname } = useShownWorkspacePathname();
  const clearScope = useSidebarScopeStore((s) => s.clearScope);

  const shownTarget = resolveEchoRouteTarget(shownPathname);
  const inOrbit = shownTarget?.kind === "orbit";

  const environments = selectFleetEnvironments(state);
  const masterEnv = environments.find((e) => e.environmentId === activeHostEnvironmentId);
  const accountLabel =
    state.hello?.workspaceName ||
    (activeHostLabel && activeHostLabel !== "No Echo Master"
      ? activeHostLabel
      : (masterEnv?.name ?? "Echo workspace"));
  const avatarSeed = masterEnv
    ? `${masterEnv.environmentId}:${accountLabel}`
    : `echo-workspace:${accountLabel}`;

  const isPaused = state.automationPause !== null;
  const connectedCount = environments.filter((e) => e.status === "connected").length;
  const offlineCount = environments.length - connectedCount;
  const warningCount = environments.filter((e) => e.versionWarning).length;
  const hasBad = status === "unavailable" || offlineCount > 0;
  const hasConnectionWarn = !hasBad && (status === "connecting" || warningCount > 0);
  const hasWarn = hasConnectionWarn || (!hasBad && isPaused);

  return (
    <Menu>
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                data-echo-corner-menu=""
                aria-label="Settings and environments"
                className={cn(
                  "rounded-full border-0 p-0 [-webkit-app-region:no-drag] hover:ring-2 hover:ring-ring/40",
                  className,
                )}
              />
            }
          />
        }
        label={`${accountLabel} · Settings and environments`}
        side="bottom"
      >
        {state.hello?.workspaceIcon ? (
          <span
            aria-hidden
            className="inline-flex size-7 items-center justify-center truncate rounded-full bg-muted text-sm"
          >
            {state.hello.workspaceIcon}
          </span>
        ) : (
          <EnvironmentAvatar seed={avatarSeed} label={accountLabel} size={28} />
        )}
        {hasBad || hasWarn ? (
          <span
            aria-hidden="true"
            className={cn(
              "absolute -top-0.5 -right-0.5 size-2.5 rounded-full border-2",
              onSidebar ? "border-sidebar" : "border-background",
              hasBad ? "bg-destructive" : "bg-warning",
            )}
          />
        ) : null}
      </SharedTooltipTrigger>

      <MenuPopup
        align="end"
        sideOffset={6}
        className="w-68 max-h-[var(--available-height)] overflow-y-auto"
      >
        <MenuGroup>
          <div className="flex items-center gap-2.5 px-2 py-1.5" title={accountLabel}>
            {state.hello?.workspaceIcon ? (
              <span
                aria-hidden
                className="inline-flex size-7 items-center justify-center truncate rounded-full bg-muted text-sm"
              >
                {state.hello.workspaceIcon}
              </span>
            ) : (
              <EnvironmentAvatar seed={avatarSeed} label={accountLabel} size={28} />
            )}
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-medium text-foreground">{accountLabel}</div>
              <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    hasBad ? "bg-destructive" : hasWarn ? "bg-warning" : "bg-success",
                  )}
                />
                <span className="truncate">
                  {status === "connected"
                    ? isPaused
                      ? "Paused · " + activeHostLabel
                      : "Connected · " + activeHostLabel
                    : status === "connecting"
                      ? "Syncing…"
                      : "Offline"}
                </span>
              </div>
            </div>
          </div>
          {status === "unavailable" ? (
            <MenuItem onClick={() => void retryConnection()}>
              <RefreshCwIcon className="size-3.5 text-destructive-foreground" />
              <span className="flex-1 truncate">Retry connection</span>
            </MenuItem>
          ) : hasBad || hasConnectionWarn ? (
            <MenuItem onClick={() => void navigate({ to: "/settings/connections" })}>
              <AlertTriangleIcon
                className={cn(
                  "size-3.5",
                  hasBad ? "text-destructive-foreground" : "text-warning-foreground",
                )}
              />
              <span className="flex-1 truncate">
                {offlineCount > 0
                  ? `${offlineCount} server${offlineCount === 1 ? "" : "s"} offline`
                  : warningCount > 0
                    ? `${warningCount} version warning${warningCount === 1 ? "" : "s"}`
                    : "Syncing workspace"}
              </span>
            </MenuItem>
          ) : null}
        </MenuGroup>

        <AutomationWorkspaceMenuItems />
        <WorkspaceMenu />
        <MenuSeparator />

        <MenuGroup>
          <MenuItem
            onClick={() => {
              clearScope();
              void navigate({ to: "/echo" });
            }}
          >
            <FolderRootIcon className="size-3.5" />
            <span className="flex-1">Root</span>
            <Kbd>B</Kbd>
          </MenuItem>
          {!inOrbit && (
            <MenuItem
              onClick={() => {
                void navigate(orbitDestination(shownPathname));
              }}
            >
              <OrbitIcon className="size-3.5" />
              <span className="flex-1">Overview</span>
              <Kbd>V</Kbd>
            </MenuItem>
          )}
        </MenuGroup>

        <MenuSeparator />

        <MenuGroup>
          <MenuItem onClick={() => void navigate({ to: "/settings/general" })}>
            <SettingsIcon className="size-3.5" />
            <span className="flex-1">Settings</span>
          </MenuItem>
          <MenuItem
            onClick={() =>
              void navigate({
                to: "/settings/spaces",
                search:
                  shownTarget && "spaceId" in shownTarget && shownTarget.spaceId
                    ? { spaceId: shownTarget.spaceId }
                    : {},
              })
            }
          >
            <PanelsTopLeftIcon className="size-3.5" />
            <span className="flex-1">Spaces</span>
          </MenuItem>
          <MenuItem onClick={() => void navigate({ to: "/settings/widgets" })}>
            <BlocksIcon className="size-3.5" />
            <span className="flex-1">Widgets</span>
          </MenuItem>
          <MenuItem onClick={() => void navigate({ to: "/settings/connections" })}>
            <ServerIcon className="size-3.5" />
            <span className="flex-1">Environments</span>
            <span className="text-xs text-muted-foreground tabular-nums">
              {connectedCount}/{environments.length}
            </span>
          </MenuItem>
        </MenuGroup>

        <MenuSeparator />

        <MenuItem onClick={() => openEchoShortcutsDialog()}>
          <KeyboardIcon className="size-3.5" />
          <span className="flex-1">Keyboard shortcuts</span>
          <Kbd>?</Kbd>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
