import { createFileRoute } from "@tanstack/react-router";
import { ConnectionsSettings } from "../echo/t3";

export const Route = createFileRoute("/_chat/settings/connections")({
  component: () => <ConnectionsSettings view="environments" />,
});
