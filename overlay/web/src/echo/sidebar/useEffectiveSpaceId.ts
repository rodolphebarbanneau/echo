import { useLocation } from "@tanstack/react-router";
import { useEcho } from "../EchoProvider";
import { useActionOrigin } from "../actions/useActionOrigin";
import { useShownWorkspacePathname } from "../routes/EchoRouteView";
import { useSidebarScopeStore } from "../stores/sidebarScopeStore";
import { draftKey, useDraftIntents } from "./draftAssignment";
import { extractActionIdFromPath, resolveEffectiveSpaceId } from "./scope";
import { readThreadRouteScope } from "./threadRouteState";

export function useEffectiveSpaceId() {
  const { state, activeMasterEnvironmentId } = useEcho();
  const { pathname, modalOpen } = useShownWorkspacePathname();
  const sticky = useSidebarScopeStore((s) => s.activeSpaceId);
  const thread = useLocation({ select: (l) => readThreadRouteScope(l.state.echoThreadScope) });
  const action = useActionOrigin();
  const draft = useDraftIntents((s) =>
    activeMasterEnvironmentId && pathname.startsWith("/draft/")
      ? s.drafts[draftKey(activeMasterEnvironmentId, pathname.slice(7))]
      : undefined,
  );
  const origin = modalOpen
    ? sticky
    : extractActionIdFromPath(pathname)
      ? action?.spaceId
      : draft
        ? draft.origin
        : thread;
  return resolveEffectiveSpaceId(pathname, sticky, state, origin);
}
