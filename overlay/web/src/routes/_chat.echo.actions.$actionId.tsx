import type { ActionId } from "@echo/contracts";
import { createFileRoute, useLocation } from "@tanstack/react-router";
import { ActionView } from "../echo/actions/ActionView";
import { useEcho } from "../echo/EchoProvider";
import { resolveEffectiveEchoProjectId } from "../echo/sidebar/EchoSidebar.logic";
import { useSidebarScopeStore } from "../echo/stores/sidebarScopeStore";
import { useT3ThreadShells } from "../echo/t3";

export const Route = createFileRoute("/_chat/echo/actions/$actionId")({
  component: EchoActionRoute,
});

function EchoActionRoute() {
  const { actionId } = Route.useParams();
  const location = useLocation();
  const { state } = useEcho();
  const t3Threads = useT3ThreadShells();
  const stickyProjectId = useSidebarScopeStore((s) => s.activeProjectId);
  const scopedProjectId = resolveEffectiveEchoProjectId(
    location.pathname,
    stickyProjectId,
    state,
    t3Threads,
  );

  return <ActionView echoProjectId={scopedProjectId} selectedActionId={actionId as ActionId} />;
}
