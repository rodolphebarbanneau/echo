import { createFileRoute } from "@tanstack/react-router";
import { EchoDevicesSettingsSection } from "../echo/fleet/FleetView";
import { ConnectionsSettings, WorkspacePageContainer } from "../echo/t3";

function SettingsAccessRoute() {
  return (
    <div className="topbar-scroll-fade scrollbar-gutter-both flex min-h-0 flex-1 flex-col overflow-y-auto [&>[data-settings-page-scroll]]:flex-none [&>[data-settings-page-scroll]]:overflow-visible [&>[data-settings-page-scroll]]:[mask-image:none] [&>[data-settings-page-scroll]]:[-webkit-mask-image:none] [&>[data-settings-page-scroll]]:[scrollbar-gutter:auto] [&_[data-settings-page-scroll]>div]:pb-6">
      <ConnectionsSettings view="access" />
      <WorkspacePageContainer width="readable" className="gap-8 pt-2 pb-12">
        <EchoDevicesSettingsSection />
      </WorkspacePageContainer>
    </div>
  );
}

export const Route = createFileRoute("/_chat/settings/access")({
  component: SettingsAccessRoute,
});
