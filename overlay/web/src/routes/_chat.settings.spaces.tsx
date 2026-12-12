import { createFileRoute } from "@tanstack/react-router";
import { SpacesSettings } from "../echo/settings/SpacesSettings";

export const Route = createFileRoute("/_chat/settings/spaces")({
  validateSearch: (raw: Record<string, unknown>): { spaceId?: string | undefined } =>
    typeof raw.spaceId === "string" && raw.spaceId.trim() ? { spaceId: raw.spaceId.trim() } : {},
  component: SpacesPage,
});

function SpacesPage() {
  const { spaceId } = Route.useSearch();
  return <SpacesSettings selectedId={spaceId} />;
}
