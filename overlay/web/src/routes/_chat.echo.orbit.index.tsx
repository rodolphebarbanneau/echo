import { createFileRoute } from "@tanstack/react-router";

export interface OrbitRouteSearch {
  readonly cluster?: string | undefined;
  readonly face?: "orbit" | "board" | undefined;
  readonly board?: string | undefined;
}

function validateOrbitSearch(search: Record<string, unknown>): OrbitRouteSearch {
  return {
    cluster:
      typeof search.cluster === "string" && search.cluster.length > 0 ? search.cluster : undefined,
    face: search.face === "board" ? "board" : search.face === "orbit" ? "orbit" : undefined,
    board: typeof search.board === "string" && search.board.length > 0 ? search.board : undefined,
  };
}

// The _chat layout owns EchoRouteView so Settings/Usage keeps Overview (Orbit) mounted behind the modal.
export const Route = createFileRoute("/_chat/echo/orbit/")({
  validateSearch: validateOrbitSearch,
  component: () => null,
});
