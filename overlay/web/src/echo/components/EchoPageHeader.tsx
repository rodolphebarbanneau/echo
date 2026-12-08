import { selectFleetEnvironments } from "@echo/client-runtime/state/fleet";
import { useNavigate } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  KeyboardIcon,
  PanelRightIcon,
  ServerIcon,
  SettingsIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { useEcho } from "../EchoProvider";
import { useOrchestratorPanelStore } from "../stores/orchestratorPanelStore";
import {
  Button,
  Kbd,
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  SharedTooltipTrigger,
  WorkspacePageHeader,
  cn,
} from "../t3";
import { EchoMark } from "./EchoBrand";

/**
 * Unified borderless top chrome for all Echo pages.
 * Wraps T3 Code's `WorkspacePageHeader` so collapsed-sidebar inset and topbar height
 * match native T3 Code screens pixel-for-pixel without duplicating the sidebar toggle.
 */
export function EchoPageHeader({
  left,
  right,
  showOrchestratorToggle = true,
  className,
}: {
  readonly left?: ReactNode;
  readonly right?: ReactNode;
  readonly showOrchestratorToggle?: boolean;
  readonly className?: string;
}) {
  const navigate = useNavigate();
  const { state, status } = useEcho();
  const orchestratorOpen = useOrchestratorPanelStore((s) => s.open);
  const toggleOrchestrator = useOrchestratorPanelStore((s) => s.toggle);

  const environments = selectFleetEnvironments(state);
  const offlineCount = environments.filter((e) => e.status !== "connected").length;
  const warningCount = environments.filter((e) => e.versionWarning).length;
  const hasBad = status === "unavailable" || offlineCount > 0;
  const hasWarn = !hasBad && (status === "connecting" || warningCount > 0);

  return (
    <WorkspacePageHeader className={cn("justify-between gap-2", className)}>
      <div className="flex min-w-0 flex-1 items-center gap-2">{left}</div>

      <div className="flex shrink-0 items-center gap-1">
        {right}

        {showOrchestratorToggle && !orchestratorOpen ? (
          <SharedTooltipTrigger
            render={
              <Button
                variant="ghost-muted"
                size="icon-sm"
                aria-label="Show orchestrator conversation"
                onClick={toggleOrchestrator}
              />
            }
            label={
              <span className="inline-flex items-center gap-1.5">
                <span>Show conversation</span>
                <Kbd>C</Kbd>
              </span>
            }
            side="bottom"
          >
            <PanelRightIcon className="size-4" />
          </SharedTooltipTrigger>
        ) : null}

        {/* Top-right Echo environment & settings corner menu (mockup corner.js) */}
        <Menu>
          <MenuTrigger
            render={
              <button
                type="button"
                aria-label="Echo fleet and settings"
                className="relative ml-1 inline-flex size-7 cursor-pointer items-center justify-center rounded-full border border-border/70 bg-secondary/70 text-foreground transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              />
            }
          >
            <EchoMark size={14} />
            {hasBad || hasWarn ? (
              <span
                aria-hidden="true"
                className={cn(
                  "absolute -top-0.5 -right-0.5 size-2.5 rounded-[3px] border-2 border-background",
                  hasBad ? "bg-destructive" : "bg-warning",
                )}
              />
            ) : null}
          </MenuTrigger>
          <MenuPopup align="end" sideOffset={6} className="w-60">
            <MenuGroup>
              <MenuGroupLabel>
                Echo · {status === "connected" ? "Connected" : status === "connecting" ? "Syncing..." : "Offline"}
              </MenuGroupLabel>
              {hasBad || hasWarn ? (
                <MenuItem onClick={() => void navigate({ to: "/echo/fleet" })}>
                  <AlertTriangleIcon className={cn("size-3.5", hasBad ? "text-destructive-foreground" : "text-warning-foreground")} />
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
              <MenuItem onClick={() => void navigate({ to: "/echo/fleet" })}>
                <ServerIcon className="size-3.5" />
                <span className="flex-1">Fleet &amp; Devices</span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {environments.filter((e) => e.status === "connected").length}/{environments.length}
                </span>
              </MenuItem>
              <MenuItem onClick={() => void navigate({ to: "/echo/board" })}>
                <SlidersHorizontalIcon className="size-3.5" />
                <span className="flex-1">Home Board</span>
                <Kbd>B</Kbd>
              </MenuItem>
              <MenuItem onClick={() => void navigate({ to: "/settings/general" })}>
                <SettingsIcon className="size-3.5" />
                <span className="flex-1">T3 Settings</span>
              </MenuItem>
            </MenuGroup>

            <MenuSeparator />

            <MenuItem
              onClick={() => {
                window.dispatchEvent(new KeyboardEvent("keydown", { key: "?" }));
              }}
            >
              <KeyboardIcon className="size-3.5" />
              <span className="flex-1">Keyboard shortcuts</span>
              <Kbd>?</Kbd>
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>
    </WorkspacePageHeader>
  );
}
