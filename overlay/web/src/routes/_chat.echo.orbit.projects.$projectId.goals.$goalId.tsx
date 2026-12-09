import { createFileRoute } from "@tanstack/react-router";

// The _chat layout owns EchoRouteView so Settings/Usage keeps Overview (Orbit) mounted behind the modal.
export const Route = createFileRoute("/_chat/echo/orbit/projects/$projectId/goals/$goalId")({
  component: () => null,
});
