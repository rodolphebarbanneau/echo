import type { Space, SpaceId } from "@echo/contracts";
import { ChevronDownIcon } from "lucide-react";
import { BREADCRUMB_LINK_CLASS, WorkspaceLabel } from "../components/WorkspacePath";
import { SpacePicker } from "../sidebar/SpaceSwitcher";
import { ComboboxTrigger, SharedTooltipTrigger, WorkspaceBreadcrumbItem, cn, useGT } from "../t3";

export function OrchestratorSpaceSwitcher({
  space,
  pending,
}: {
  readonly space: Space | null;
  readonly pending: ReadonlyMap<SpaceId | null, number>;
}) {
  const gt = useGT();
  const label = gt`Switch Orchestrator`;
  const name = space?.name ?? gt`Root`;
  return (
    <WorkspaceBreadcrumbItem className="-mx-1.5">
      <SpacePicker mode="orchestrator" spaceId={space?.id ?? null} pending={pending}>
        <SharedTooltipTrigger
          label={label}
          side="bottom"
          render={
            <ComboboxTrigger
              render={
                <button
                  type="button"
                  aria-label={label}
                  aria-description={gt`Current workspace: ${{ name }}`}
                  data-echo-workspace={space?.id ?? "root"}
                  data-echo-orchestrator-switcher=""
                  className={cn(
                    BREADCRUMB_LINK_CLASS,
                    "group/switcher min-h-8 px-1.5 text-left data-popup-open:text-foreground sm:min-h-7",
                  )}
                />
              }
            />
          }
        >
          <span data-echo-switcher-label="" className="inline-flex min-w-0 max-w-full items-center gap-1">
            <span className="inline-flex min-w-0 items-center gap-1.5 [&>:first-child]:shrink-0">
              <WorkspaceLabel space={space} />
            </span>
            <ChevronDownIcon
              aria-hidden
              className="size-3.5 shrink-0 text-muted-foreground opacity-60 transition-opacity group-hover/switcher:opacity-100 group-focus-visible/switcher:opacity-100 group-data-popup-open/switcher:opacity-100"
            />
          </span>
        </SharedTooltipTrigger>
      </SpacePicker>
    </WorkspaceBreadcrumbItem>
  );
}
