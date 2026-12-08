import { createFileRoute } from "@tanstack/react-router";
import { BoardView } from "../echo/boards/BoardView";

export const Route = createFileRoute("/_chat/echo/board")({
  component: EchoHomeBoardRoute,
});

function EchoHomeBoardRoute() {
  return <BoardView echoProjectId={null} />;
}
