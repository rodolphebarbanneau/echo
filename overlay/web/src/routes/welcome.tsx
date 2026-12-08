import { Navigate, createFileRoute, redirect } from "@tanstack/react-router";
import { useEffect } from "react";
import { completeOnboarding } from "../onboarding/firstRun";

function WelcomeRedirectRoute() {
  useEffect(() => {
    void completeOnboarding().catch(() => undefined);
  }, []);
  return <Navigate to="/echo" replace />;
}

export const Route = createFileRoute("/welcome")({
  beforeLoad: ({ context }) => {
    const { authGateState } = context;
    if (authGateState.status !== "authenticated" && authGateState.status !== "hosted-static") {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  component: WelcomeRedirectRoute,
});
