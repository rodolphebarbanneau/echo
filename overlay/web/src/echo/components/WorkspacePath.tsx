import type { Space } from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import { FolderRootIcon, Settings2Icon } from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import {
  Button,
  SharedTooltipTrigger,
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
  cn,
  useGT,
} from "../t3";
import { SpaceIcon } from "./SpaceIcon";
import { BOARD_TAB_ROW } from "./BoardTabs";
import { boardDestination } from "../routes/echoRoutes";

export const BREADCRUMB_LINK_CLASS =
  "inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-hidden";

interface WorkspaceProps {
  /** An explicit null is Root. An unresolved Space must never open the global conversation. */
  readonly space: Space | null;
  readonly onOpen?: () => void;
}

export function WorkspaceIdentity({ space, onOpen }: WorkspaceProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const name = space?.name ?? gt`Root`;
  const title = onOpen
    ? gt`Open Orchestrator for ${{ workspace: name }}`
    : gt`Open board for ${{ workspace: name }}`;
  const open = () => {
    if (onOpen) return onOpen();
    void navigate(boardDestination(space?.id ?? null, null));
  };

  return (
    // Let the 16px folder set the breadcrumb spacing while keeping the full icon-sm hit area.
    <WorkspaceBreadcrumbItem className={space ? "shrink" : "-mx-2 sm:-mx-1.5"}>
      <SharedTooltipTrigger
        label={title}
        side="bottom"
        render={
          space ? (
            <button
              type="button"
              onClick={open}
              data-echo-workspace={space.id}
              className={cn(BREADCRUMB_LINK_CLASS, "min-h-7 [-webkit-app-region:no-drag]")}
            />
          ) : (
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-sm"
              aria-label={name}
              onClick={open}
              data-echo-workspace="root"
              className="min-w-8 [-webkit-app-region:no-drag] sm:min-w-7"
            />
          )
        }
      >
        <WorkspaceLabel space={space} />
      </SharedTooltipTrigger>
    </WorkspaceBreadcrumbItem>
  );
}

export function WorkspaceLabel({ space }: Pick<WorkspaceProps, "space">) {
  return space ? (
    <>
      <SpaceIcon space={space} size={16} />
      <WorkspaceBreadcrumbText>{space.name}</WorkspaceBreadcrumbText>
    </>
  ) : (
    <FolderRootIcon aria-hidden="true" className="size-4 shrink-0" />
  );
}

export function Breadcrumb({
  ariaLabel,
  space,
  workspace = space === undefined ? null : <WorkspaceIdentity space={space} />,
  label,
  icon,
  current,
  className,
}: {
  readonly ariaLabel: string;
  readonly space?: Space | null | undefined;
  readonly workspace?: ReactNode;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly current?: ReactNode;
  readonly className?: string;
}) {
  return (
    <WorkspaceBreadcrumb ariaLabel={ariaLabel} className={cn("echo-path min-w-0", className)}>
      {workspace && (
        <>
          {workspace}
          <WorkspaceBreadcrumbSeparator />
        </>
      )}
      <WorkspaceBreadcrumbItem current className="min-w-0 gap-1.5 [&>svg]:size-4 [&>svg]:shrink-0">
        {current ?? (
          <>
            {icon}
            <WorkspaceBreadcrumbText title={label}>{label}</WorkspaceBreadcrumbText>
          </>
        )}
      </WorkspaceBreadcrumbItem>
    </WorkspaceBreadcrumb>
  );
}

export function BoardPath({
  space,
  onOpen,
  children,
}: {
  readonly space: Space | null | undefined;
  readonly children: ReactNode;
  readonly onOpen: () => void;
}) {
  const tabs = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = tabs.current;
    if (!row) return;
    const reveal = () => {
      const active = row.querySelector<HTMLElement>('[aria-pressed="true"], input');
      if (!active) return;
      const frame = row.getBoundingClientRect();
      const tab = active.getBoundingClientRect();
      if (tab.left < frame.left || tab.width > frame.width) row.scrollLeft += tab.left - frame.left;
      else if (tab.right > frame.right) row.scrollLeft += tab.right - frame.right;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(row);
    return () => observer.disconnect();
  }, []);
  return (
    <WorkspaceBreadcrumb ariaLabel="Board path" className="echo-board-path min-w-0 flex-1">
      {space !== undefined && <WorkspaceIdentity space={space} onOpen={onOpen} />}
      <WorkspaceBreadcrumbItem className="min-w-0 shrink">
        <div
          ref={tabs}
          data-echo-board-tabs=""
          className={cn(
            BOARD_TAB_ROW,
            "overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
          )}
        >
          {children}
        </div>
      </WorkspaceBreadcrumbItem>
    </WorkspaceBreadcrumb>
  );
}

export function SpaceSettingsButton({ space, orbit = false }: { space: Space; orbit?: boolean }) {
  const navigate = useNavigate();
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      label={gt`Space settings`}
      side="bottom"
      render={
        <Button
          variant="ghost-muted"
          size="icon-sm"
          className="shrink-0 [-webkit-app-region:no-drag]"
          aria-label={gt`Space settings for ${{ space: space.name }}`}
          data-echo-space-settings={space.id}
          data-orbit-space-settings={orbit ? space.id : undefined}
          onClick={() => void navigate({ to: "/settings/spaces", search: { spaceId: space.id } })}
        />
      }
    >
      <Settings2Icon className="size-4" aria-hidden="true" />
    </SharedTooltipTrigger>
  );
}
