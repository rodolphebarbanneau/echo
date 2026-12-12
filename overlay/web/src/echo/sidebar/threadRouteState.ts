import type { SpaceId } from "@echo/contracts";

interface ThreadScope {
  readonly spaceId: SpaceId | null;
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    echoThreadScope?: ThreadScope;
  }
}

export function threadRouteState(spaceId: SpaceId | null) {
  return { echoThreadScope: { spaceId } };
}

export function readThreadRouteScope(value: unknown): SpaceId | null | undefined {
  if (!value || typeof value !== "object" || !("spaceId" in value)) return undefined;
  const id = value.spaceId;
  if (id === null) return null;
  return typeof id === "string" && id.length > 0 ? (id as SpaceId) : undefined;
}
