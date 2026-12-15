import type { Space } from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import { OrbitIcon } from "lucide-react";
import type { ReactNode } from "react";
import { EchoOfflineBanner } from "../EchoProvider";
import { AutomationStatusBanner } from "../orchestrator/AutomationControls";
import { useShownWorkspacePathname } from "../routes/EchoRouteView";
import { orbitDestination } from "../routes/echoRoutes";
import { Button, Kbd, SharedTooltipTrigger, WorkspacePageHeader, cn, isElectron } from "../t3";

import { EchoCornerMenu } from "./EchoCornerMenu";
import { SpaceSettingsButton } from "./ScopePath";

/**
 * Unified borderless top chrome for all Echo pages.
 * Wraps T3 Code's `WorkspacePageHeader` so collapsed-sidebar inset, Electron drag-region,
 * and topbar height match native screens pixel-for-pixel without duplicating the sidebar toggle.
 */
export function PageHeader({
  left,
  right,
  space,
  className,
}: {
  readonly left?: ReactNode;
  readonly right?: ReactNode;
  readonly space?: Space | null | undefined;
  readonly className?: string;
}) {
  return (
    <>
      <WorkspacePageHeader
        electron={isElectron}
        reserveNativeControls={isElectron}
        className={cn(
          "justify-between gap-2 !pr-(--echo-chrome-edge-end)",
          isElectron && "wco:!pr-(--workspace-native-controls-inset)",
          className,
        )}
      >
        <div className="@container/header flex min-w-0 flex-1 items-center gap-2 [-webkit-app-region:no-drag]">
          {left}
        </div>

        <div className="flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
          {right}

          <WorkspaceTools space={space} />
        </div>
      </WorkspacePageHeader>

      <EchoOfflineBanner />
      <AutomationStatusBanner />
    </>
  );
}

export function WorkspaceTools({ space }: { readonly space?: Space | null | undefined }) {
  const navigate = useNavigate();
  const { pathname: shownPathname } = useShownWorkspacePathname();

  return (
    <>
      {space && <SpaceSettingsButton space={space} />}
      <SharedTooltipTrigger
        render={
          <Button
            variant="ghost-muted"
            size="icon-sm"
            data-echo-overview-trigger=""
            aria-label="Overview"
            className="shrink-0 [-webkit-app-region:no-drag]"
            onClick={() => {
              void navigate(orbitDestination(shownPathname));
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

      <EchoCornerMenu className="ml-2" />
    </>
  );
}
