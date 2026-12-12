import { createFileRoute, redirect } from "@tanstack/react-router";

// Space rules & autonomy live cohesively inside Settings → Spaces.
export const Route = createFileRoute("/_chat/echo/spaces/$spaceId/rules")({
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/settings/spaces",
      search: { spaceId: params.spaceId },
      replace: true,
    });
  },
});
