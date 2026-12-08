import { createFileRoute } from "@tanstack/react-router";
import { BoardView } from "../echo/boards/BoardView";

export const Route = createFileRoute("/_chat/echo/")({
  component: EchoHomeRoute,
});

function EchoHomeRoute() {
  return <BoardView echoProjectId={null} />;
}
