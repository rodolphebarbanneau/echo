import { createFileRoute } from "@tanstack/react-router";

// The _chat layout owns EchoRouteView so Settings/Usage keeps the Space Orchestrator mounted behind the modal.
export const Route = createFileRoute("/_chat/echo/spaces/$spaceId/orchestrator")({
  component: () => null,
});
