import { createFileRoute } from "@tanstack/react-router";

// The _chat layout owns EchoRouteView so Settings/Usage keeps custom space boards mounted behind the modal.
export const Route = createFileRoute("/_chat/echo/spaces/$spaceId/boards/$slug")({
  component: () => null,
});
