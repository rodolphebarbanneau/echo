import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_chat/echo/widgets/$slug")({
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/settings/widgets/$slug",
      params: { slug: params.slug },
      replace: true,
    });
  },
});
