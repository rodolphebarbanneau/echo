import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_chat/echo/widgets/")({
  beforeLoad: () => {
    throw redirect({ to: "/settings/widgets", replace: true });
  },
});
