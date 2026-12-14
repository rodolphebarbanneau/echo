import type { BuiltinWidgetSlug } from "@echo/contracts";
import {
  ActivityIcon,
  CheckCheckIcon,
  CheckIcon,
  GaugeIcon,
  GitBranchIcon,
  LayoutGridIcon,
  LoaderCircleIcon,
  ServerIcon,
  SlidersHorizontalIcon,
  SunIcon,
  TargetIcon,
} from "lucide-react";
import { cn } from "../t3";

export function BuiltinWidgetIcon({
  slug,
  spinning = false,
  className,
}: {
  readonly slug: BuiltinWidgetSlug;
  readonly spinning?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  const iconClass = cn("size-3.5 shrink-0 text-muted-foreground", className);
  switch (slug) {
    case "brief":
      return <SunIcon className={iconClass} />;
    case "by_space":
      return <LayoutGridIcon className={iconClass} />;
    case "goals":
      return <TargetIcon className={iconClass} />;
    case "in_progress":
      return <LoaderCircleIcon className={cn(iconClass, spinning && "text-info")} />;
    case "landed":
      return <CheckIcon className={iconClass} />;
    case "handled_for_you":
      return <CheckCheckIcon className={iconClass} />;
    case "pull_requests":
      return <GitBranchIcon className={iconClass} />;
    case "builds":
      return <ActivityIcon className={iconClass} />;
    case "usage_and_limits":
      return <GaugeIcon className={iconClass} />;
    case "where_it_works":
      return <ServerIcon className={iconClass} />;
    case "rules":
      return <SlidersHorizontalIcon className={iconClass} />;
  }
}
