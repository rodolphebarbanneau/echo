import { ECHO_RPC_METHODS, type Board } from "@echo/contracts";
import { PencilIcon, PlusIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useEcho } from "../EchoProvider";
import { Button, Input, SharedTooltipTrigger, cn, toastManager } from "../t3";

export const BOARD_TAB_ROW = "flex min-w-0 items-center gap-1 whitespace-nowrap";

export function BoardTab({
  title,
  active,
  onSelect,
}: {
  readonly title: string;
  readonly active: boolean;
  readonly onSelect: () => void;
}) {
  return (
    <Button
      variant="ghost-muted"
      size="sm"
      aria-pressed={active}
      className={cn("max-w-45 text-xs sm:text-xs", active && "bg-accent text-foreground")}
      onClick={onSelect}
    >
      <span className="truncate">{title}</span>
    </Button>
  );
}

export function NewBoardButton({ onClick }: { readonly onClick: () => void }) {
  return (
    <SharedTooltipTrigger
      render={
        <Button size="icon-sm" variant="ghost-muted" aria-label="New board" onClick={onClick} />
      }
      label="New board"
      side="bottom"
    >
      <PlusIcon className="size-4" />
    </SharedTooltipTrigger>
  );
}

export function BoardTabRenameInput({ board }: { readonly board: Board }) {
  const { mutate } = useEcho();
  const [draft, setDraft] = useState(board.title);
  const [submitting, setSubmitting] = useState(false);
  const cancelOnBlur = useRef(false);

  const commit = async () => {
    if (submitting) return;
    const trimmed = draft.trim();
    if (cancelOnBlur.current || !trimmed || trimmed === board.title) {
      cancelOnBlur.current = false;
      setDraft(board.title);
      return;
    }
    setSubmitting(true);
    try {
      await mutate<Board>(ECHO_RPC_METHODS.boardsRename, { boardId: board.id, title: trimmed });
      toastManager.add({ title: `Renamed board to "${trimmed}"`, type: "success" });
    } catch (err) {
      toastManager.add({
        title: "Could not rename board",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-board-rename-input=""
      className="inline-flex h-8 max-w-45 shrink-0 items-center gap-1.5 rounded-md border border-input bg-background px-2 text-xs font-medium text-foreground shadow-xs/5 ring-ring/24 transition-shadow has-focus-visible:border-ring has-focus-visible:shadow-none has-focus-visible:ring-[3px] has-focus-visible:ring-inset not-dark:bg-clip-padding sm:h-7 dark:bg-input/32"
    >
      <PencilIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
      <span className="relative inline-flex min-w-0 items-center">
        <span aria-hidden="true" className="invisible min-w-[2ch] truncate px-0.5 whitespace-pre">
          {draft || board.title}
        </span>
        <Input
          unstyled
          size="compact"
          type="text"
          aria-label={`Rename board ${board.title}`}
          className="absolute inset-0 inline-flex w-full [&_input]:!h-full [&_input]:!px-0.5 [&_input]:text-xs [&_input]:font-medium [&_input]:!leading-normal"
          value={draft}
          maxLength={32}
          disabled={submitting}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => void commit()}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape"))
              return;
            event.preventDefault();
            event.stopPropagation();
            cancelOnBlur.current = event.key === "Escape";
            event.currentTarget.blur();
          }}
        />
      </span>
    </div>
  );
}
