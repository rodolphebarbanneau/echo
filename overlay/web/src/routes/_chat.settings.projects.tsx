import { EnvironmentId } from "@t3tools/contracts";
import { createFileRoute } from "@tanstack/react-router";
import { LayersIcon } from "lucide-react";
import {
  ALL_ENVIRONMENTS_VALUE,
  Button,
  ProjectActionsSettings,
  ProjectSettingsPanel,
  SettingsPageContainer,
  SettingsScopeNotice,
  selectEnvironmentAxis,
  useSettingsScope,
} from "../echo/t3";

function EchoProjectsSettingsRoute() {
  const { search: value, scope, selectScope } = useSettingsScope();
  const unavailable =
    scope.kind === "unavailable" ? (
      <SettingsPageContainer>
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">{scope.message}</p>
          {value.machine || value.checkout ? (
            <Button
              variant="outline"
              size="xs"
              onClick={() => selectScope(selectEnvironmentAxis(value, ALL_ENVIRONMENTS_VALUE))}
            >
              <LayersIcon />
              <span>Show all environments</span>
            </Button>
          ) : null}
        </div>
      </SettingsPageContainer>
    ) : null;

  // Keep the panel mounted so it can follow members when regrouping changes the project key.
  const projectScope =
    scope.kind === "project" ||
    scope.kind === "checkout" ||
    (scope.kind === "unavailable" &&
      (scope.reason === "project-missing" || scope.reason === "checkout-missing"));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {value.project && projectScope ? (
        <ProjectSettingsPanel
          projectKey={value.project}
          environmentId={value.machine ? EnvironmentId.make(value.machine) : null}
          checkoutKey={value.checkout ?? null}
          unavailable={unavailable}
        />
      ) : unavailable ? (
        unavailable
      ) : (
        <SettingsPageContainer className="gap-6">
          <ProjectActionsSettings />
          <SettingsScopeNotice inline target="project">
            Choose a project to manage its name, icon, checkouts and actions.
          </SettingsScopeNotice>
        </SettingsPageContainer>
      )}
    </div>
  );
}

export const Route = createFileRoute("/_chat/settings/projects")({
  component: EchoProjectsSettingsRoute,
});
