import { createFileRoute } from "@tanstack/react-router";
import { WidgetsLibraryView } from "../echo/widgets/WidgetsLibraryView";

export const Route = createFileRoute("/_chat/echo/widgets/")({
  component: EchoWidgetsLibraryRoute,
});

function EchoWidgetsLibraryRoute() {
  return <WidgetsLibraryView />;
}
