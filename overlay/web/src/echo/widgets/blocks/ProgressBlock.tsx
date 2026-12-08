import type { WidgetProgressNode } from "@echo/contracts";
import { cn } from "../../t3";

export type ProgressTone = "default" | "success" | "warning" | "error";

function barToneClass(tone: ProgressTone): string {
  switch (tone) {
    case "success":
      return "bg-success";
    case "warning":
      return "bg-warning";
    case "error":
      return "bg-destructive";
    default:
      return "bg-foreground/75";
  }
}

export function ProgressBlock({
  node,
  tone,
}: {
  readonly node: WidgetProgressNode;
  readonly tone?: ProgressTone | undefined;
}) {
  const clamped = Math.max(0, Math.min(100, node.value));
  const resolvedTone: ProgressTone = tone ?? (clamped >= 100 ? "success" : "default");

  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="min-w-0 truncate font-medium text-foreground">{node.label}</span>
        <span className="shrink-0 text-muted-foreground tabular-nums">
          {node.detail ?? `${Math.round(clamped)}%`}
        </span>
      </div>
      <div
        role="progressbar"
        aria-valuenow={Math.round(clamped)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={node.label}
        className="h-[5px] w-full overflow-hidden rounded-full bg-foreground/10"
      >
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-300 ease-out",
            barToneClass(resolvedTone),
          )}
          style={{ width: `${clamped}%` }}
        />
      </div>
    </div>
  );
}
