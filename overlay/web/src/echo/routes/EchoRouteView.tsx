import { useMatches } from "@tanstack/react-router";
import { useEffect } from "react";
import { ActionView } from "../actions/ActionView";
import { BoardView } from "../boards/BoardView";
import { GoalView } from "../goals/GoalView";
import { OrchestratorView } from "../orchestrator/OrchestratorView";
import { OrbitView } from "../orbit/OrbitView";
import { getAppModalReturnThreadTarget, isAppModalPage } from "../t3";
import {
  resolveEchoRouteTarget,
  serializeRouteSearch,
  useBackgroundRouteStore,
  type EchoRouteTarget,
} from "./echoRoutes";

/**
 * Returns the workspace pathname & query string currently shown behind any open
 * `AppRouteModal` (`/settings/*`, `/usage`), or the live matched pathname/search
 * when no modal is open.
 * Reads `useMatches` (not `useLocation`) so pathname, search, and `modalOpen` stay
 * atomic across async route transitions, keeping Echo boards, views, Orbit board/cluster
 * state, header controls, sidebar selection, and the docked Orchestrator rail mounted
 * with zero remount.
 */
export function useShownWorkspacePathname(): {
  readonly pathname: string;
  readonly search: string;
  readonly modalOpen: boolean;
} {
  const matchedPathname = useMatches({
    select: (matches) => matches.at(-1)?.pathname ?? "/",
  });
  const matchedSearch = useMatches({
    select: (matches) => serializeRouteSearch(matches.at(-1)?.search),
  });
  const modalOpen = useMatches({
    select: (matches) => matches.some((match) => isAppModalPage(match.pathname)),
  });
  const lastWorkspacePathname = useBackgroundRouteStore((s) => s.lastWorkspacePathname);
  const lastWorkspaceSearch = useBackgroundRouteStore((s) => s.lastWorkspaceSearch);
  const recordPathname = useBackgroundRouteStore((s) => s.recordPathname);

  useEffect(() => {
    if (!modalOpen && !isAppModalPage(matchedPathname)) {
      recordPathname(matchedPathname, matchedSearch);
    }
  }, [modalOpen, matchedPathname, matchedSearch, recordPathname]);

  if (!modalOpen && !isAppModalPage(matchedPathname)) {
    return { pathname: matchedPathname, search: matchedSearch, modalOpen: false };
  }

  if (lastWorkspacePathname !== null) {
    return {
      pathname: lastWorkspacePathname,
      search: lastWorkspaceSearch,
      modalOpen: true,
    };
  }

  if (getAppModalReturnThreadTarget() !== null) {
    return { pathname: matchedPathname, search: "", modalOpen: true };
  }

  // Cold load directly onto `/settings/*` or `/usage`: Home Board is Echo's landing page.
  return { pathname: "/echo", search: "", modalOpen: true };
}

/**
 * Resolves the active or background Echo route owned by `/_chat` so Echo views
 * remain mounted behind Settings/Usage modals identically to `ThreadRouteView`.
 */
export function useShownEchoRouteTarget(hasThreadTarget: boolean): {
  readonly shownEchoTarget: EchoRouteTarget | null;
  readonly modalOpen: boolean;
} {
  const { pathname, modalOpen } = useShownWorkspacePathname();
  if (hasThreadTarget) {
    return { shownEchoTarget: null, modalOpen };
  }
  return {
    shownEchoTarget: resolveEchoRouteTarget(pathname),
    modalOpen,
  };
}

/**
 * Renders the active Echo main-app route inside `/_chat` so opening or closing
 * Settings/Usage preserves the mounted view, scroll position, and live state
 * behind the blurred backdrop while keeping it `inert`.
 */
export function EchoRouteView({
  target,
  background = false,
}: {
  readonly target: EchoRouteTarget;
  readonly background?: boolean;
}) {
  let view = null;
  switch (target.kind) {
    case "board":
      view = (
        <BoardView echoProjectId={target.echoProjectId} boardSlug={target.boardSlug ?? null} />
      );
      break;
    case "action":
      view = <ActionView selectedActionId={target.actionId} />;
      break;
    case "goal":
      view = (
        <GoalView
          key={`${target.echoProjectId}:${target.goalId}`}
          echoProjectId={target.echoProjectId}
          goalId={target.goalId}
        />
      );
      break;
    case "orbit":
      view = <OrbitView target={target} background={background} />;
      break;
    case "orchestrator":
      view = <OrchestratorView echoProjectId={target.echoProjectId} background={background} />;
      break;
  }

  return (
    <div
      data-echo-route-shell=""
      className="flex h-svh min-h-0 min-w-0 flex-1 flex-col overflow-hidden md:h-dvh"
      inert={background}
    >
      {view}
    </div>
  );
}
