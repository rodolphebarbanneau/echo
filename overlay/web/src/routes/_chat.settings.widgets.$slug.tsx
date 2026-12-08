import type { WidgetSlug } from "@echo/contracts";
import { createFileRoute } from "@tanstack/react-router";
import { WidgetView } from "../echo/widgets/WidgetView";

export const Route = createFileRoute("/_chat/settings/widgets/$slug")({
  component: SettingsWidgetStudioRoute,
});

function SettingsWidgetStudioRoute() {
  const { slug } = Route.useParams();
  return <WidgetView slug={slug as WidgetSlug} />;
}
