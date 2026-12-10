import { selectFleetEnvironments } from "@echo/client-runtime/state/fleet";
import { useNavigate } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  BlocksIcon,
  HomeIcon,
  KeyboardIcon,
  LayoutDashboardIcon,
  OrbitIcon,
  PanelsTopLeftIcon,
  RefreshCwIcon,
  ServerIcon,
  SettingsIcon,
} from "lucide-react";
import { useEcho } from "../EchoProvider";
import { useShownWorkspacePathname } from "../routes/EchoRouteView";
import {
  dashboardPathForOrbitTarget,
  orbitPathForDashboardPath,
  resolveEchoRouteTarget,
} from "../routes/echoRoutes";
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
import { openEchoShortcutsDialog } from "./EchoGlobalShortcuts";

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
  const { state, status, activeMasterLabel, activeMasterIsRemote, retryConnection } = useEcho();
  const { pathname: shownPathname, search: shownSearch } = useShownWorkspacePathname();
  const clearScope = useSidebarScopeStore((s) => s.clearScope);

  const shownTarget = resolveEchoRouteTarget(shownPathname);
  const orbitTarget = shownTarget?.kind === "orbit" ? shownTarget : null;

  const environments = selectFleetEnvironments(state);
  const masterEnv = environments.find((e) => e.role === "master") ?? environments[0] ?? null;
  const accountLabel =
    activeMasterLabel && activeMasterLabel !== "No Echo Master"
      ? activeMasterLabel
      : (masterEnv?.name ?? "Echo workspace");
  const avatarSeed = masterEnv
    ? `${masterEnv.environmentId}:${accountLabel}`
    : `echo-workspace:${accountLabel}`;

  const connectedCount = environments.filter((e) => e.status === "connected").length;
  const offlineCount = environments.length - connectedCount;
  const warningCount = environments.filter((e) => e.versionWarning).length;
  const hasBad = status === "unavailable" || offlineCount > 0;
  const hasWarn = !hasBad && (status === "connecting" || warningCount > 0);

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
        <EnvironmentAvatar seed={avatarSeed} label={accountLabel} size={28} />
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

      <MenuPopup align="end" sideOffset={6} className="w-60">
        <MenuGroup>
          <div
            className="flex items-center gap-2.5 px-2 py-1.5"
            title={masterEnv ? `${masterEnv.name} (${masterEnv.environmentId})` : accountLabel}
          >
            <EnvironmentAvatar seed={avatarSeed} label={accountLabel} size={28} />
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
                    ? activeMasterIsRemote
                      ? "Connected · Remote Master"
                      : accountLabel.toLowerCase() === "master"
                        ? masterEnv
                          ? `Connected · ${masterEnv.environmentId.slice(0, 8)}`
                          : "Connected"
                        : "Connected · Master"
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
          ) : hasBad || hasWarn ? (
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
                    : "Syncing with Master"}
              </span>
            </MenuItem>
          ) : null}
        </MenuGroup>

        <MenuSeparator />

        <MenuGroup>
          <MenuItem
            onClick={() => {
              clearScope();
              void navigate({ to: "/echo" });
            }}
          >
            <HomeIcon className="size-3.5" />
            <span className="flex-1">Home</span>
            <Kbd>B</Kbd>
          </MenuItem>
          {orbitTarget ? (
            <MenuItem
              onClick={() => {
                const params = new URLSearchParams(
                  shownSearch.startsWith("?") ? shownSearch.slice(1) : shownSearch,
                );
                const slug = params.get("face") === "board" ? params.get("board") : null;
                const dest = dashboardPathForOrbitTarget(orbitTarget, slug);
                void navigate({ to: dest as "/echo" });
              }}
            >
              <LayoutDashboardIcon className="size-3.5" />
              <span className="flex-1">Dashboard</span>
              <Kbd>V</Kbd>
            </MenuItem>
          ) : (
            <MenuItem
              onClick={() => {
                const dest = orbitPathForDashboardPath(shownPathname);
                void navigate({ to: dest as "/echo/orbit" });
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
                to: "/settings/projects",
                search: () => ({
                  project: undefined,
                  machine: undefined,
                  checkout: undefined,
                  echoProject: undefined,
                }),
              })
            }
          >
            <PanelsTopLeftIcon className="size-3.5" />
            <span className="flex-1">Projects</span>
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
