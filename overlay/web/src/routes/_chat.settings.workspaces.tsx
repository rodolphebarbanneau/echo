import { createFileRoute } from "@tanstack/react-router";
import { WorkspaceSettings } from "../echo/settings/WorkspaceSettings";

export const Route = createFileRoute("/_chat/settings/workspaces")({
  validateSearch: (raw: Record<string, unknown>): { workspaceId?: string | undefined } =>
    typeof raw.workspaceId === "string" ? { workspaceId: raw.workspaceId } : {},
  component: WorkspacesPage,
});

function WorkspacesPage() {
  const { workspaceId } = Route.useSearch();
  return <WorkspaceSettings selectedId={workspaceId} />;
}
