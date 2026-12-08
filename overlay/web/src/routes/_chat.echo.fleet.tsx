import { createFileRoute } from "@tanstack/react-router";
import { FleetView } from "../echo/fleet/FleetView";

export const Route = createFileRoute("/_chat/echo/fleet")({
  component: FleetView,
});
