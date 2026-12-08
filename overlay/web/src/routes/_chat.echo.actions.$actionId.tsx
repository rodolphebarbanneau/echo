import { createFileRoute } from "@tanstack/react-router";

// The _chat layout owns EchoRouteView so Settings/Usage keeps ActionView mounted behind the modal.
export const Route = createFileRoute("/_chat/echo/actions/$actionId")({
  component: () => null,
});
