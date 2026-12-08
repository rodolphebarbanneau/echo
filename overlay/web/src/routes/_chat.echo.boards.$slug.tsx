import { createFileRoute } from "@tanstack/react-router";
import { BoardView } from "../echo/boards/BoardView";

export const Route = createFileRoute("/_chat/echo/boards/$slug")({
  component: EchoHomeBoardSlugRoute,
});

function EchoHomeBoardSlugRoute() {
  const { slug } = Route.useParams();
  return <BoardView echoProjectId={null} boardSlug={slug} />;
}
