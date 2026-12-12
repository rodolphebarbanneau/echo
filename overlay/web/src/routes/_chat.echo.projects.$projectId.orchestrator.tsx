import { createFileRoute } from "@tanstack/react-router";

// The _chat layout owns EchoRouteView so Settings/Usage keeps the Project Orchestrator mounted behind the modal.
export const Route = createFileRoute("/_chat/echo/projects/$projectId/orchestrator")({
  component: () => null,
});
