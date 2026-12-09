import { useNavigate } from "@tanstack/react-router";
import { OrbitIcon, PanelRightIcon } from "lucide-react";
import type { ReactNode } from "react";
import { EchoOfflineBanner } from "../EchoProvider";
import { useShownWorkspacePathname } from "../routes/EchoRouteView";
import { orbitPathForDashboardPath } from "../routes/echoRoutes";
import {
  isOrchestratorRouteAllowed,
  isStandaloneOrchestratorRoute,
  useIsOrchestratorDesktop,
  useOrchestratorPanelStore,
} from "../stores/orchestratorPanelStore";
import {
  Button,
  Kbd,
  SharedTooltipTrigger,
  Toggle,
  WorkspacePageHeader,
  cn,
  isElectron,
} from "../t3";
import { EchoCornerMenu } from "./EchoCornerMenu";

/**
 * Shared interactive breadcrumb link class matching T3 Code's `ChatHeader.tsx`
 * so every Echo view breadcrumb aligns visually and cleanly on focus/hover.
 */
export const ECHO_BREADCRUMB_LINK_CLASS =
  "inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-hidden";

/**
 * Unified borderless top chrome for all Echo pages.
 * Wraps T3 Code's `WorkspacePageHeader` so collapsed-sidebar inset, Electron drag-region,
 * and topbar height match native screens pixel-for-pixel without duplicating the sidebar toggle.
 *
 * When the desktop Orchestrator rail is docked open, far top-right chrome (`Hide conversation`
 * + `<EchoCornerMenu />`) lives in the Orchestrator header instead of the center column.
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
  const { pathname: shownPathname } = useShownWorkspacePathname();
  const isDesktop = useIsOrchestratorDesktop();
  const orchestratorOpen = useOrchestratorPanelStore((s) => s.open);
  const orchestratorMobileOpen = useOrchestratorPanelStore((s) => s.mobileOpen);
  const toggleOrchestrator = useOrchestratorPanelStore((s) => s.toggle);

  const routeAllowed =
    isOrchestratorRouteAllowed(shownPathname) && isStandaloneOrchestratorRoute(shownPathname);
  const isDockedDesktopOpen = isDesktop && orchestratorOpen && routeAllowed;
  const orchestratorVisible = isDesktop ? orchestratorOpen : orchestratorMobileOpen;

  return (
    <>
      <WorkspacePageHeader
        electron={isElectron}
        reserveNativeControls={isDockedDesktopOpen ? false : isElectron}
        className={cn("justify-between gap-2", className)}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2 [-webkit-app-region:no-drag]">
          {left}
        </div>

        <div className="flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
          {right}

          {!isDockedDesktopOpen ? (
            <>
              <SharedTooltipTrigger
                render={
                  <Button
                    variant="ghost-muted"
                    size="icon-sm"
                    data-echo-overview-trigger=""
                    aria-label="Overview"
                    className="shrink-0 [-webkit-app-region:no-drag]"
                    onClick={() => {
                      const dest = orbitPathForDashboardPath(shownPathname);
                      void navigate({ to: dest as "/echo/orbit" });
                    }}
                  />
                }
                label={
                  <span className="inline-flex items-center gap-1.5">
                    <span>Overview</span>
                    <Kbd>V</Kbd>
                  </span>
                }
                side="bottom"
              >
                <OrbitIcon className="size-4" />
              </SharedTooltipTrigger>

              {showOrchestratorToggle && routeAllowed && !orchestratorVisible ? (
                <SharedTooltipTrigger
                  render={<span className="flex shrink-0" />}
                  label={
                    <span className="inline-flex items-center gap-1.5">
                      <span>Show conversation</span>
                      <Kbd>C</Kbd>
                    </span>
                  }
                  side="bottom"
                >
                  <Toggle
                    variant="ghost"
                    size="sm"
                    pressed={false}
                    data-echo-right-panel-toggle=""
                    aria-label="Show conversation"
                    className="shrink-0 text-muted-foreground hover:text-foreground data-pressed:text-foreground [-webkit-app-region:no-drag]"
                    onPressedChange={toggleOrchestrator}
                  >
                    <PanelRightIcon className="size-4" />
                  </Toggle>
                </SharedTooltipTrigger>
              ) : null}

              <EchoCornerMenu />
            </>
          ) : null}
        </div>
      </WorkspacePageHeader>

      <EchoOfflineBanner />
    </>
  );
}
