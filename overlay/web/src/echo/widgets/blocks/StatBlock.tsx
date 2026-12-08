import type { WidgetStatNode, WidgetTone } from "@echo/contracts";
import { cn } from "../../t3";

function statToneClass(tone: WidgetTone | undefined): string {
  switch (tone) {
    case "ok":
      return "text-success-foreground";
    case "warn":
      return "text-warning-foreground";
    case "bad":
      return "text-destructive-foreground";
    case "run":
      return "text-info-foreground";
    case "muted":
      return "text-muted-foreground";
    default:
      return "text-foreground";
  }
}

function deltaBadgeClass(delta: string): string {
  const trimmed = delta.trim();
  if (trimmed.startsWith("+") || trimmed.startsWith("▲") || trimmed.startsWith("↑")) {
    return "bg-success/12 text-success-foreground";
  }
  if (trimmed.startsWith("-") || trimmed.startsWith("▼") || trimmed.startsWith("↓")) {
    return "bg-destructive/12 text-destructive-foreground";
  }
  return "bg-secondary text-muted-foreground";
}

export function StatBlock({ node }: { readonly node: WidgetStatNode }) {
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-baseline gap-2">
        <span
          className={cn(
            "text-[28px] leading-[1.1] font-semibold tracking-[-0.02em] tabular-nums",
            statToneClass(node.tone),
          )}
        >
          {node.value}
        </span>
        {node.delta ? (
          <span
            className={cn(
              "inline-flex items-center rounded-md px-1.5 py-0.5 font-mono text-[11px] leading-none font-medium tabular-nums",
              deltaBadgeClass(node.delta),
            )}
          >
            {node.delta}
          </span>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">{node.label}</p>
    </div>
  );
}
