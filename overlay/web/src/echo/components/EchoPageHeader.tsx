import { useNavigate } from "@tanstack/react-router";
import { OrbitIcon } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { EchoOfflineBanner } from "../EchoProvider";
import { useShownWorkspacePathname } from "../routes/EchoRouteView";
import { orbitPathForDashboardPath } from "../routes/echoRoutes";
import {
  Button,
  Kbd,
  SharedTooltipTrigger,
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
  WorkspacePageHeader,
  cn,
  isElectron,
} from "../t3";
import { ProjectMonogram } from "./EchoBrand";
import { EchoCornerMenu } from "./EchoCornerMenu";

/**
 * Shared interactive breadcrumb link class matching T3 Code's `ChatHeader.tsx`
 * so every Echo view breadcrumb aligns visually and cleanly on focus/hover.
 */
export const ECHO_BREADCRUMB_LINK_CLASS =
  "inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-hidden";

export interface EchoBreadcrumbSegment {
  readonly key?: string | undefined;
  readonly label: string;
  readonly onClick?: (() => void) | undefined;
  readonly tooltip?: ReactNode | undefined;
  readonly maxWidthClassName?: string | undefined;
}

/**
 * Single-source-of-truth workspace breadcrumb for all Echo pages.
 * Renders the optional leading Project (with its monogram) or Home root followed
 * strictly by plain text segments (no Lucide icons) with unified truncation and
 * focus/hover styling matching T3 Code's ChatHeader.
 */
export function EchoBreadcrumb({
  ariaLabel,
  project,
  fallbackRootLabel,
  onClickRoot,
  segments,
  className,
}: {
  readonly ariaLabel: string;
  readonly project?: { readonly name: string; readonly color: string } | null | undefined;
  readonly fallbackRootLabel?: string | undefined;
  readonly onClickRoot?: (() => void) | undefined;
  readonly segments: ReadonlyArray<EchoBreadcrumbSegment>;
  readonly className?: string | undefined;
}) {
  const hasRoot = Boolean(project || fallbackRootLabel);

  return (
    <WorkspaceBreadcrumb ariaLabel={ariaLabel} className={cn("min-w-0", className)}>
      {hasRoot ? (
        <WorkspaceBreadcrumbItem>
          {onClickRoot ? (
            <button type="button" onClick={onClickRoot} className={ECHO_BREADCRUMB_LINK_CLASS}>
              {project ? (
                <ProjectMonogram name={project.name} color={project.color} size="sm" />
              ) : null}
              <WorkspaceBreadcrumbText className={project ? "max-w-[160px]" : undefined}>
                {project ? project.name : fallbackRootLabel}
              </WorkspaceBreadcrumbText>
            </button>
          ) : (
            <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-muted-foreground">
              {project ? (
                <ProjectMonogram name={project.name} color={project.color} size="sm" />
              ) : null}
              <WorkspaceBreadcrumbText className={project ? "max-w-[160px]" : undefined}>
                {project ? project.name : fallbackRootLabel}
              </WorkspaceBreadcrumbText>
            </span>
          )}
        </WorkspaceBreadcrumbItem>
      ) : null}

      {segments.map((segment, index) => {
        const isCurrent = index === segments.length - 1;
        const textNode = (
          <WorkspaceBreadcrumbText
            className={
              segment.maxWidthClassName ??
              (isCurrent ? "max-w-[260px] sm:max-w-[420px]" : "max-w-[180px] sm:max-w-[220px]")
            }
          >
            {segment.label}
          </WorkspaceBreadcrumbText>
        );
        const content =
          !isCurrent && segment.onClick ? (
            segment.tooltip ? (
              <SharedTooltipTrigger
                side="bottom"
                label={segment.tooltip}
                render={
                  <button
                    type="button"
                    onClick={segment.onClick}
                    className={ECHO_BREADCRUMB_LINK_CLASS}
                  />
                }
              >
                {textNode}
              </SharedTooltipTrigger>
            ) : (
              <button
                type="button"
                onClick={segment.onClick}
                className={ECHO_BREADCRUMB_LINK_CLASS}
              >
                {textNode}
              </button>
            )
          ) : (
            textNode
          );

        return (
          <Fragment key={segment.key ?? segment.label}>
            {hasRoot || index > 0 ? <WorkspaceBreadcrumbSeparator /> : null}
            <WorkspaceBreadcrumbItem
              current={isCurrent}
              className={isCurrent ? "min-w-0 flex-1" : "min-w-0 shrink"}
            >
              {content}
            </WorkspaceBreadcrumbItem>
          </Fragment>
        );
      })}
    </WorkspaceBreadcrumb>
  );
}

/**
 * Unified borderless top chrome for all Echo pages.
 * Wraps T3 Code's `WorkspacePageHeader` so collapsed-sidebar inset, Electron drag-region,
 * and topbar height match native screens pixel-for-pixel without duplicating the sidebar toggle.
 */
export function EchoPageHeader({
  left,
  right,
  className,
}: {
  readonly left?: ReactNode;
  readonly right?: ReactNode;
  /** @deprecated No longer needed now that Standard View has no docked Orchestrator rail. */
  readonly showOrchestratorToggle?: boolean;
  readonly className?: string;
}) {
  const navigate = useNavigate();
  const { pathname: shownPathname } = useShownWorkspacePathname();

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
        <div className="flex min-w-0 flex-1 items-center gap-2 [-webkit-app-region:no-drag]">
          {left}
        </div>

        <div className="flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
          {right}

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

          <EchoCornerMenu className="ml-2" />
        </div>
      </WorkspacePageHeader>

      <EchoOfflineBanner />
    </>
  );
}
