import type { ActionId } from "@echo/contracts";
import { createFileRoute } from "@tanstack/react-router";
import { ActionView } from "../echo/actions/ActionView";

export const Route = createFileRoute("/_chat/echo/actions/$actionId")({
  component: EchoActionRoute,
});

function EchoActionRoute() {
  const { actionId } = Route.useParams();
  return <ActionView selectedActionId={actionId as ActionId} />;
}
