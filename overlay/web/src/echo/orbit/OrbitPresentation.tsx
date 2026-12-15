import { useRouter, useRouterState } from "@tanstack/react-router";
import { useEffect, useEffectEvent, type ReactNode } from "react";
import { OrchestratorPanel } from "../orchestrator/OrchestratorPanel";
import { orbitOverviewDestination } from "../routes/echoRoutes";
import { OrbitUtilityContext } from "./OrbitUtilityContext";
import { OrbitHistoryNav, OrbitRootButton } from "./OrbitNavigationControls";
import { isOrbit, isUtility, orbitReturnHref, orbitReturnSteps } from "./orbitNavigation";

export function useOrbitPresentation(renderedPathname: string) {
  const router = useRouter();
  // TanStack may start a new navigation while the old page is still painted.
  const pathname = renderedPathname.replace(/\/+$/, "");
  const href = useRouterState({
    select: (state) => {
      const shown =
        state.location.pathname.replace(/\/+$/, "") === pathname
          ? state.location
          : state.resolvedLocation;
      return shown && shown.pathname.replace(/\/+$/, "") === pathname
        ? orbitReturnHref(shown)
        : null;
    },
  });
  return {
    orbit: isOrbit(renderedPathname) || href !== null,
    utility:
      href && isUtility(renderedPathname)
        ? {
            root: (
              <OrbitRootButton
                onClick={() => void router.navigate(orbitOverviewDestination(null))}
              />
            ),
            history: <OrbitUtilityHistory href={href} />,
          }
        : null,
  };
}

/** The shared sidebar shell owns both page presentation and the global controls. */
export function EchoWorkspace({
  utility,
  children,
}: {
  readonly utility: ReturnType<typeof useOrbitPresentation>["utility"];
  readonly children: ReactNode;
}) {
  return (
    <>
      <OrbitUtilityContext value={utility}>{children}</OrbitUtilityContext>
      <OrchestratorPanel />
    </>
  );
}

function OrbitUtilityHistory({ href }: { readonly href: string }) {
  const router = useRouter();
  const goBack = (target: "previous" | "origin") => {
    const steps = orbitReturnSteps(router.state.location, target);
    if (steps > 0) router.history.go(-steps);
    else void router.navigate({ href, replace: true });
  };
  const onEscape = useEffectEvent(() => goBack("origin"));
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.repeat)
        return;
      if (
        event.target instanceof Element &&
        event.target.closest(
          'input, textarea, [contenteditable="true"], [role=dialog], [role=menu], [role=listbox]',
        )
      )
        return;
      if (
        document.querySelector("[data-app-modal], [data-popup-open], [role=dialog]:not([hidden])")
      )
        return;
      event.preventDefault();
      onEscape();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, []);
  return <OrbitHistoryNav onUtilityBack={() => goBack("previous")} />;
}
