import { createFileRoute } from "@tanstack/react-router";

// The _chat layout owns EchoRouteView so Settings/Usage keeps custom project boards mounted behind the modal.
export const Route = createFileRoute("/_chat/echo/projects/$projectId/boards/$slug")({
  component: () => null,
});
