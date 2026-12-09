import { createFileRoute } from "@tanstack/react-router";
import { EchoProjectsSettingsView } from "../echo/settings/EchoProjectsSettingsView";

interface ProjectsSettingsSearch {
  readonly echoProject?: string | undefined;
}

function EchoProjectsSettingsRoute() {
  const { echoProject } = Route.useSearch();
  return <EchoProjectsSettingsView selectedEchoProjectId={echoProject} />;
}

export const Route = createFileRoute("/_chat/settings/projects")({
  validateSearch: (raw: Record<string, unknown>): ProjectsSettingsSearch => {
    const echoProject =
      typeof raw.echoProject === "string" && raw.echoProject.trim().length > 0
        ? raw.echoProject.trim()
        : undefined;
    return echoProject ? { echoProject } : {};
  },
  component: EchoProjectsSettingsRoute,
});
