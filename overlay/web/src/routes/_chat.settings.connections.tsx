import { createFileRoute } from "@tanstack/react-router";
import { EchoEnvironmentsSettings } from "../echo/fleet/FleetView";

function SettingsConnectionsRoute() {
  return <EchoEnvironmentsSettings />;
}

export const Route = createFileRoute("/_chat/settings/connections")({
  component: SettingsConnectionsRoute,
});
