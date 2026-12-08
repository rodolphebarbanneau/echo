import { selectFleetEnvironments } from "@echo/client-runtime/state/fleet";
import { useNavigate, useRouter } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  BlocksIcon,
  KeyboardIcon,
  LayoutDashboardIcon,
  RefreshCwIcon,
  ServerIcon,
  SettingsIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { useEcho } from "../EchoProvider";
import { useSidebarScopeStore } from "../stores/sidebarScopeStore";
import {
  Kbd,
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  cn,
} from "../t3";
import { EchoMark } from "./EchoBrand";
import { openEchoShortcutsDialog } from "./EchoGlobalShortcuts";

/**
 * Far top-right Echo status & navigation corner menu.
 * Mounted once at the true outer top-right corner of the app window:
 * inside `OrchestratorPanel`'s header when docked open on desktop,
 * or inside `EchoPageHeader` / the thread-route top-right anchor otherwise.
 */
export function EchoCornerMenu({
  onSidebar = false,
  className,
}: {
  readonly onSidebar?: boolean;
  readonly className?: string;
}) {
  const navigate = useNavigate();
  const router = useRouter();
  const { state, status, retryConnection } = useEcho();
  const clearScope = useSidebarScopeStore((s) => s.clearScope);

  const environments = selectFleetEnvironments(state);
  const connectedCount = environments.filter((e) => e.status === "connected").length;
  const offlineCount = environments.length - connectedCount;
  const warningCount = environments.filter((e) => e.versionWarning).length;
  const hasBad = status === "unavailable" || offlineCount > 0;
  const hasWarn = !hasBad && (status === "connecting" || warningCount > 0);

  return (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            aria-label="Settings and environments"
            className={cn(
              "relative inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full border border-border bg-card text-foreground transition-colors [-webkit-app-region:no-drag] hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              className,
            )}
          />
        }
      >
        <EchoMark size={14} />
        {hasBad || hasWarn ? (
          <span
            aria-hidden="true"
            className={cn(
              "absolute -top-0.5 -right-0.5 size-2.5 rounded-[3px] border-2",
              onSidebar ? "border-sidebar" : "border-background",
              hasBad ? "bg-destructive" : "bg-warning",
            )}
          />
        ) : null}
      </MenuTrigger>

      <MenuPopup align="end" sideOffset={6} className="w-60">
        <MenuGroup>
          <MenuGroupLabel>
            Echo ·{" "}
            {status === "connected"
              ? "Connected"
              : status === "connecting"
                ? "Syncing..."
                : "Offline"}
          </MenuGroupLabel>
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
            <LayoutDashboardIcon className="size-3.5" />
            <span className="flex-1">Home Board</span>
            <Kbd>B</Kbd>
          </MenuItem>
          <MenuItem onClick={() => void router.navigate({ href: "/echo/widgets" })}>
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
          <MenuItem onClick={() => void navigate({ to: "/settings/access" })}>
            <ShieldCheckIcon className="size-3.5" />
            <span className="flex-1">Sharing &amp; access</span>
          </MenuItem>
          <MenuItem onClick={() => void navigate({ to: "/settings/general" })}>
            <SettingsIcon className="size-3.5" />
            <span className="flex-1">Settings</span>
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
