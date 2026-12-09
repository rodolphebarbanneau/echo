import { createFileRoute, redirect } from "@tanstack/react-router";

// Project rules & autonomy live cohesively inside Settings → Projects.
export const Route = createFileRoute("/_chat/echo/projects/$projectId/rules")({
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/settings/projects",
      search: { echoProject: params.projectId },
      replace: true,
    });
  },
});
