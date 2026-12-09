import type { WidgetNavAction, WidgetTimelineNode, WidgetTone } from "@echo/contracts";
import { cn } from "../../t3";
import { assignStableKeys } from "../WidgetBlockRenderer.logic";

function dotToneClass(tone: WidgetTone | undefined): string {
  switch (tone) {
    case "ok":
      return "bg-success";
    case "warn":
      return "bg-warning";
    case "bad":
      return "bg-destructive";
    case "run":
      return "bg-info";
    default:
      return "bg-muted-foreground/50";
  }
}

export function TimelineBlock({
  node,
  onNav,
}: {
  readonly node: WidgetTimelineNode;
  readonly onNav: (action: WidgetNavAction) => void;
}) {
  if (node.items.length === 0) {
    return (
      <p className="border-t border-border py-3 text-xs text-muted-foreground">No recent events.</p>
    );
  }

  const keyedItems = assignStableKeys(
    node.items,
    (item) => `${item.time}\0${item.title}\0${item.subtitle ?? ""}`,
  );

  return (
    <ol className="relative space-y-0.5">
      {keyedItems.map(({ key, item }, idx) => {
        const isLast = idx === keyedItems.length - 1;
        const row = (
          <div className="flex items-start gap-3 py-1.5 text-left">
            <time className="w-16 shrink-0 truncate pt-0.5 text-right text-2xs text-muted-foreground tabular-nums">
              {item.time}
            </time>
            <div className="relative flex flex-col items-center self-stretch pt-1.5">
              <span
                aria-hidden="true"
                className={cn("z-10 size-2 shrink-0 rounded-full", dotToneClass(item.tone))}
              />
              {!isLast ? (
                <span aria-hidden="true" className="mt-1 w-px flex-1 bg-border" />
              ) : null}
            </div>
            <div className="min-w-0 flex-1 pb-1">
              <p className="truncate text-sm leading-snug font-medium text-foreground">
                {item.title}
              </p>
              {item.subtitle ? (
                <p className="mt-0.5 truncate text-xs text-muted-foreground">{item.subtitle}</p>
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
                {row}
              </button>
            ) : (
              row
            )}
          </li>
        );
      })}
    </ol>
  );
}
