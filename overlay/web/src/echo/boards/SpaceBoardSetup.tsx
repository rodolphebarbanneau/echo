import {
  ECHO_RPC_METHODS,
  type Board,
  type BoardId,
  type BoardTemplate,
  type SpaceId,
} from "@echo/contracts";
import { LayoutDashboardIcon, PanelsTopLeftIcon, SquareDashedIcon } from "lucide-react";
import { useState } from "react";
import { useEcho } from "../EchoProvider";
import {
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Spinner,
  useGT,
} from "../t3";

export function SpaceBoardSetup({
  spaceId,
  onBlankCreated,
}: {
  readonly spaceId: SpaceId;
  readonly onBlankCreated: (id: BoardId) => void;
}) {
  const gt = useGT();
  const { mutate, refreshSnapshot, state } = useEcho();
  const [pending, setPending] = useState<BoardTemplate | null>(null);
  const [error, setError] = useState<string | null>(null);
  const offline = state.status !== "connected";

  async function initialize(template: BoardTemplate) {
    if (pending || offline) return;
    setError(null);
    setPending(template);
    try {
      const board = await mutate<Board>(ECHO_RPC_METHODS.boardsInitialize, { spaceId, template });
      if (template === "blank") onBlankCreated(board.id);
      // Keep both choices disabled until the board arrives on the change feed.
    } catch (cause) {
      // A concurrent setup or a lost response may have already created the board.
      setError(cause instanceof Error ? cause.message : gt`Could not create the board. Try again.`);
      setPending(null);
      void refreshSnapshot().catch(() => undefined);
    }
  }

  return (
    <Empty data-board-setup="" aria-busy={pending !== null} className="px-0">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <LayoutDashboardIcon />
        </EmptyMedia>
        <EmptyTitle>{gt`Set up your board`}</EmptyTitle>
        <EmptyDescription>
          {gt`Start with widgets for goals, work in progress, and recent decisions, or choose your own.`}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent className="max-w-md gap-2 @min-[26rem]/board:flex-row @min-[26rem]/board:justify-center">
        <Button
          className="w-full max-w-64 @min-[26rem]/board:w-auto"
          disabled={offline || pending !== null}
          onClick={() => void initialize("default")}
        >
          {pending === "default" ? <Spinner size="xs" /> : <PanelsTopLeftIcon />}
          {gt`Create default board`}
        </Button>
        <Button
          variant="outline"
          className="w-full max-w-64 @min-[26rem]/board:w-auto"
          disabled={offline || pending !== null}
          onClick={() => void initialize("blank")}
        >
          {pending === "blank" ? <Spinner size="xs" /> : <SquareDashedIcon />}
          {gt`Start with blank canvas`}
        </Button>
      </EmptyContent>
      {offline ? (
        <EmptyDescription>{gt`Reconnect to Echo to set up this board.`}</EmptyDescription>
      ) : error ? (
        <p role="alert" className="max-w-sm text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </Empty>
  );
}
