import { createFileRoute } from "@tanstack/react-router";
import { WidgetsLibraryView } from "../echo/widgets/WidgetsLibraryView";

export const Route = createFileRoute("/_chat/settings/widgets/")({
  component: SettingsWidgetsLibraryRoute,
});

function SettingsWidgetsLibraryRoute() {
  return <WidgetsLibraryView />;
}
