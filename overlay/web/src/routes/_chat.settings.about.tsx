import { Link, createFileRoute } from "@tanstack/react-router";
import { ExternalLinkIcon } from "lucide-react";
import { EchoMark } from "../echo/components/EchoBrand";
import {
  APP_DISPLAY_NAME,
  APP_VERSION,
  Badge,
  Button,
  ECHO_TRADEMARK_NOTICE,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "../echo/t3";

const ECHO_REPO_URL = "https://github.com/rodolphebarbanneau/echo";

function EchoAboutSettingsRoute() {
  const formattedVersion = APP_VERSION.startsWith("v") ? APP_VERSION : `v${APP_VERSION}`;

  return (
    <SettingsPageContainer>
      <SettingsSection id="about" title="App">
        <SettingsRow
          id="app-version"
          title={
            <span className="inline-flex items-center gap-2">
              <EchoMark size={18} />
              <span>{APP_DISPLAY_NAME}</span>
              <Badge variant="secondary" size="sm">
                <span className="font-mono tabular-nums">{formattedVersion}</span>
              </Badge>
            </span>
          }
          description="Goal-driven orchestration, Action inbox, and live workspace boards running on your own machines."
        />

        <SettingsRow
          title="Source repository"
          description="Documentation, issue tracker, and MIT-licensed source code on GitHub."
          control={
            <Button
              size="sm"
              variant="outline"
              render={
                <a href={ECHO_REPO_URL} target="_blank" rel="noreferrer noopener" />
              }
            >
              <span>View on GitHub</span>
              <ExternalLinkIcon className="size-3.5" />
            </Button>
          }
        />
      </SettingsSection>

      <SettingsSection id="legal" title="Legal & attribution">
        <SettingsRow
          id="trademark-notice"
          title="Independent open-source project"
          description={ECHO_TRADEMARK_NOTICE}
        />

        <SettingsRow
          id="privacy-policy"
          title="Local-first networking"
          description="Echo connects directly over your local network or Tailscale. Cloud relay sign-in and hosted product telemetry are disabled."
        />

        <SettingsRow
          id="open-source-licenses"
          title="Open-source licenses"
          description="Notices for dependencies, assets, and optional tools included in this build."
          control={
            <Button
              render={<Link to="/settings/open-source-licenses" />}
              size="sm"
              variant="outline"
            >
              View licenses
            </Button>
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/about")({
  component: EchoAboutSettingsRoute,
});
