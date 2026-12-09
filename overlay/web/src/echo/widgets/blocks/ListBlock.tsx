import type { WidgetListNode, WidgetNavAction, WidgetTone } from "@echo/contracts";
import { ChevronRightIcon } from "lucide-react";
import { Badge } from "../../t3";
import { assignStableKeys } from "../WidgetBlockRenderer.logic";

function toneToBadgeVariant(
  tone: WidgetTone,
): "success" | "warning" | "error" | "info" | "secondary" {
  switch (tone) {
    case "ok":
      return "success";
    case "warn":
      return "warning";
    case "bad":
      return "error";
    case "run":
      return "info";
    default:
      return "secondary";
  }
}

export function ListBlock({
  node,
  onNav,
}: {
  readonly node: WidgetListNode;
  readonly onNav: (action: WidgetNavAction) => void;
}) {
  if (node.items.length === 0) {
    return (
      <p className="border-t border-border py-3 text-xs text-muted-foreground">Nothing to show.</p>
    );
  }

  const keyedItems = assignStableKeys(
    node.items,
    (item) => `${item.title}\0${item.subtitle ?? ""}`,
  );

  return (
    <ul className="divide-y divide-border border-t border-border">
      {keyedItems.map(({ key, item }) => {
        const inner = (
          <div className="flex min-h-[38px] w-full items-center justify-between gap-3 py-2 text-left">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm leading-snug font-medium text-foreground">
                {item.title}
              </p>
              {item.subtitle ? (
                <p className="mt-0.5 truncate text-xs text-muted-foreground">{item.subtitle}</p>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {item.meta ? (
                <span className="text-2xs text-muted-foreground tabular-nums">{item.meta}</span>
              ) : null}
              {item.badge ? (
                <Badge variant={toneToBadgeVariant(item.badge.tone)} size="sm">
                  {item.badge.label}
                </Badge>
              ) : null}
              {item.onPress ? (
                <ChevronRightIcon className="size-3.5 text-muted-foreground/60" />
              ) : null}
            </div>
          </div>
        );

        return (
          <li key={key}>
            {item.onPress ? (
              <button
                type="button"
                className="block w-full cursor-pointer rounded-lg px-2 transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                onClick={() => onNav(item.onPress!)}
              >
                {inner}
              </button>
            ) : (
              inner
            )}
          </li>
        );
      })}
    </ul>
  );
}
