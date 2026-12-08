import type { WidgetStatNode } from "@echo/contracts";
import { cn } from "../../t3";
import { statDeltaToneClass, statToneClass } from "../WidgetBlockRenderer.logic";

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
              "inline-flex items-center rounded-md px-1.5 py-0.5 font-mono text-2xs leading-none font-medium tabular-nums",
              statDeltaToneClass(node.tone),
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
