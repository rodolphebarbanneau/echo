import type { EchoProjectId } from "@echo/contracts";
import { createFileRoute } from "@tanstack/react-router";
import { BoardView } from "../echo/boards/BoardView";

export const Route = createFileRoute("/_chat/echo/projects/$projectId/boards/$slug")({
  component: EchoProjectBoardSlugRoute,
});

function EchoProjectBoardSlugRoute() {
  const { projectId, slug } = Route.useParams();
  return <BoardView echoProjectId={projectId as EchoProjectId} boardSlug={slug} />;
}
