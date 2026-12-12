import { createFileRoute } from "@tanstack/react-router";

export interface OrbitSpaceSearch {
  readonly face?: "orbit" | "board" | undefined;
  readonly board?: string | undefined;
  readonly tab?: "actions" | "goals" | "threads" | undefined;
}

function validateOrbitSpaceSearch(search: Record<string, unknown>): OrbitSpaceSearch {
  return {
    face: search.face === "board" ? "board" : search.face === "orbit" ? "orbit" : undefined,
    board: typeof search.board === "string" && search.board.length > 0 ? search.board : undefined,
    tab:
      search.tab === "actions" || search.tab === "goals" || search.tab === "threads"
        ? search.tab
        : undefined,
  };
}

// The _chat layout owns EchoRouteView so Settings/Usage keeps Overview (Orbit) mounted behind the modal.
export const Route = createFileRoute("/_chat/echo/orbit/spaces/$spaceId/")({
  validateSearch: validateOrbitSpaceSearch,
  component: () => null,
});
