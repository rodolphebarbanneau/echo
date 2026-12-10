import { createFileRoute } from "@tanstack/react-router";
import { EchoProjectsSettingsView } from "../echo/settings/EchoProjectsSettingsView";
import { validateSettingsRouteSearch, type SettingsScopeSearch } from "../echo/t3";

export interface ProjectsSettingsSearch extends SettingsScopeSearch {
  readonly echoProject?: string | undefined;
}

export function validateProjectsSettingsSearch(
  raw: Record<string, unknown>,
): ProjectsSettingsSearch {
  const scopeSearch = validateSettingsRouteSearch(raw);
  const echoProject =
    typeof raw.echoProject === "string" && raw.echoProject.trim().length > 0
      ? raw.echoProject.trim()
      : undefined;
  return echoProject ? { ...scopeSearch, echoProject } : scopeSearch;
}

function EchoProjectsSettingsRoute() {
  const { echoProject } = Route.useSearch();
  return <EchoProjectsSettingsView selectedEchoProjectId={echoProject} />;
}

export const Route = createFileRoute("/_chat/settings/projects")({
  validateSearch: validateProjectsSettingsSearch,
  component: EchoProjectsSettingsRoute,
});
