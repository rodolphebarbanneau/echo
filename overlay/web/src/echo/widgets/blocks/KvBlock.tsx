import type { WidgetKvNode, WidgetTone } from "@echo/contracts";
import { cn } from "../../t3";
import { assignStableKeys } from "../WidgetBlockRenderer.logic";

function kvToneClass(tone: WidgetTone | undefined): string {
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

export function KvBlock({ node }: { readonly node: WidgetKvNode }) {
  if (node.items.length === 0) {
    return (
      <p className="border-t border-border py-3 text-xs text-muted-foreground">No entries.</p>
    );
  }

  const keyedItems = assignStableKeys(node.items, (item) => item.key);

  return (
    <dl className="divide-y divide-border border-t border-border text-sm">
      {keyedItems.map(({ key, item }) => (
        <div
          key={key}
          className="flex min-h-[28px] items-center justify-between gap-3 py-1.5"
        >
          <dt className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{item.key}</dt>
          <dd
            className={cn(
              "max-w-[60%] min-w-0 truncate text-right text-sm font-medium tabular-nums",
              kvToneClass(item.tone),
            )}
          >
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
