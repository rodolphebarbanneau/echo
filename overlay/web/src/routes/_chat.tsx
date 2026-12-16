import { Navigate, Outlet, createFileRoute, redirect } from "@tanstack/react-router";

import { EchoRouteView, useShownEchoRouteTarget } from "../echo/routes/EchoRouteView";
import { preloadWorkspacePathname } from "../echo/routes/echoRoutePreload";
import { recordBackgroundWorkspacePathname } from "../echo/routes/echoRoutes";
import { useOrchestratorRedirect } from "../echo/routes/useOrchestratorRedirect";
import {
  GlobalVoiceInputIndicator,
  SidebarInset,
  ThreadLinkPrompt,
  ThreadRouteView,
  isAppModalPage,
  resolveThreadRouteTarget,
  retainThreadFindForRoute,
  useShownThreadRouteTarget,
} from "../echo/t3";

function ChatRouteLayout() {
  // Own both ThreadRouteView and EchoRouteView here so opening Settings/Usage
  // keeps the active Echo page or thread mounted, inert, and visible behind the backdrop.
  const { shownTarget, modalOpen } = useShownThreadRouteTarget();
  const { shownEchoTarget } = useShownEchoRouteTarget(shownTarget !== null);
  const orchestrator = useOrchestratorRedirect(
    !modalOpen && shownTarget?.kind === "server" ? shownTarget.threadRef : null,
  );
  if (orchestrator === "pending") return <SidebarInset className="h-dvh" />;
  if (orchestrator) return <Navigate {...orchestrator} replace />;
  return (
    <>
      {shownTarget?.kind === "server" && !modalOpen ? (
        <ThreadLinkPrompt threadRef={shownTarget.threadRef} />
      ) : null}
      {shownTarget ? (
        <ThreadRouteView target={shownTarget} background={modalOpen} />
      ) : shownEchoTarget ? (
        <EchoRouteView target={shownEchoTarget} background={modalOpen} />
      ) : modalOpen ? (
        <SidebarInset className="h-dvh" />
      ) : (
        <Outlet />
      )}
      {modalOpen ? <Outlet /> : null}
      <GlobalVoiceInputIndicator hidden={modalOpen} />
    </>
  );
}

export const Route = createFileRoute("/_chat")({
  beforeLoad: async ({ context, location }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
    preloadWorkspacePathname(location.pathname);
    recordBackgroundWorkspacePathname(location.pathname);
    return { appModalPage: isAppModalPage(location.pathname) };
  },
  component: ChatRouteLayout,
  // Every match carries the whole location's params, so this layout sees the thread route's too.
  onEnter: ({ context, params }) => retainThreadFindForRouteMatch(context.appModalPage, params),
  onStay: ({ context, params }) => retainThreadFindForRouteMatch(context.appModalPage, params),
  onLeave: () => retainThreadFindForRoute({ modalPage: false, threadRef: null }),
});

function retainThreadFindForRouteMatch(
  modalPage: boolean,
  params: Partial<Record<"environmentId" | "threadId", string>>,
) {
  const target = resolveThreadRouteTarget(params);
  retainThreadFindForRoute({
    modalPage,
    threadRef: target?.kind === "server" ? target.threadRef : null,
  });
}
