import type { EchoProjectId, GoalId } from "@echo/contracts";
import { createFileRoute } from "@tanstack/react-router";
import { GoalView } from "../echo/goals/GoalView";

export const Route = createFileRoute("/_chat/echo/projects/$projectId/goals/$goalId")({
  component: EchoProjectGoalRoute,
});

function EchoProjectGoalRoute() {
  const { projectId, goalId } = Route.useParams();
  return (
    <GoalView
      echoProjectId={projectId as EchoProjectId}
      goalId={goalId as GoalId}
    />
  );
}
