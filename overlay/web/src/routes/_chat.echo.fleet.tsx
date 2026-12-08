import { Navigate, createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/_chat/echo/fleet")({
  component: EchoFleetRedirectRoute,
});

function EchoFleetRedirectRoute() {
  return <Navigate to="/settings/connections" replace />;
}
