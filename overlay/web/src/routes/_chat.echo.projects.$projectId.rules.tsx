import type { EchoProjectId } from "@echo/contracts";
import { createFileRoute } from "@tanstack/react-router";
import { RulesView } from "../echo/rules/RulesView";

export const Route = createFileRoute("/_chat/echo/projects/$projectId/rules")({
  component: EchoProjectRulesRoute,
});

function EchoProjectRulesRoute() {
  const { projectId } = Route.useParams();
  return <RulesView echoProjectId={projectId as EchoProjectId} />;
}
