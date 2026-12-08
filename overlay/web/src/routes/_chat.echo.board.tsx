import { createFileRoute } from "@tanstack/react-router";

// The _chat layout owns EchoRouteView so Settings/Usage keeps the Home Board mounted behind the modal.
export const Route = createFileRoute("/_chat/echo/board")({
  component: () => null,
});
