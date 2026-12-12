import { createFileRoute } from "@tanstack/react-router";

// The _chat layout owns EchoRouteView so Settings/Usage keeps the Home Orchestrator mounted behind the modal.
export const Route = createFileRoute("/_chat/echo/orchestrator")({
  component: () => null,
});
