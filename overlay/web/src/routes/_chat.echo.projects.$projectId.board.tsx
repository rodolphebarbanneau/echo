import type { EchoProjectId } from "@echo/contracts";
import { createFileRoute } from "@tanstack/react-router";
import { BoardView } from "../echo/boards/BoardView";

export const Route = createFileRoute("/_chat/echo/projects/$projectId/board")({
  component: EchoProjectBoardRoute,
});

function EchoProjectBoardRoute() {
  const { projectId } = Route.useParams();
  return <BoardView echoProjectId={projectId as EchoProjectId} />;
}
