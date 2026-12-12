import { useGT } from "gt-react";
import { BotMessageSquareIcon } from "lucide-react";
import { Button, SharedTooltipTrigger, cn } from "../t3";

export function ConversationToggle({
  variant,
  expanded,
  highlighted = false,
  working = false,
  onToggle,
}: {
  readonly variant: "board" | "orbit";
  readonly expanded: boolean;
  readonly highlighted?: boolean;
  readonly working?: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const label = expanded
    ? gt`Return to ${{ view: variant === "orbit" ? "Orbit" : "board" }}`
    : gt`Open Orchestrator conversation`;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="icon-sm"
          variant="ghost-muted"
          aria-label={gt`Orchestrator conversation`}
          aria-pressed={expanded}
          data-board-orchestrator-open={variant === "board" ? "" : undefined}
          data-orbit-conv-toggle={variant === "orbit" ? "" : undefined}
          onPointerDown={(event) => event.preventDefault()}
          onClick={(event) => {
            event.stopPropagation();
            onToggle();
          }}
          className={cn(
            "relative shrink-0",
            expanded && "bg-accent text-foreground",
            !expanded && highlighted && "text-primary",
          )}
        />
      }
      label={label}
      side="top"
    >
      <BotMessageSquareIcon aria-hidden="true" className="size-4" />
      {working && (
        <span
          aria-hidden="true"
          className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-info"
        />
      )}
    </SharedTooltipTrigger>
  );
}
