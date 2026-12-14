import { normalizePathname, resolveEchoRouteTarget, type EchoRouteTarget } from "./echoRoutes";

export type WorkspaceChunk = EchoRouteTarget["kind"] | "thread" | "chat" | "markdown";

const routeChunks = {
  board: ["board"],
  action: ["action", "markdown"],
  goal: ["goal"],
  orbit: ["orbit"],
  orchestrator: ["orchestrator", "chat"],
} as const satisfies Record<EchoRouteTarget["kind"], readonly WorkspaceChunk[]>;

const NON_THREAD_TOP_LEVEL_SEGMENTS = new Set([
  "approve-agent",
  "connect",
  "connect-agent",
  "draft",
  "echo",
  "guest",
  "issues",
  "linked",
  "new",
  "pair",
  "projects",
  "pull-requests",
  "settings",
  "threads",
  "usage",
  "welcome",
  "workflows",
]);

function isThreadOrDraftPathname(pathname: string): boolean {
  const normalized = normalizePathname(pathname);
  if (/^\/draft\/[^/]+$/.test(normalized)) return true;
  const segments = normalized.split("/");
  if (segments.length !== 3 || segments[0] !== "") return false;
  const top = segments[1];
  const second = segments[2];
  return Boolean(top && second && !NON_THREAD_TOP_LEVEL_SEGMENTS.has(top));
}

export function workspacePreloads(pathname: string): readonly WorkspaceChunk[] {
  const target = resolveEchoRouteTarget(pathname);
  if (target !== null) return routeChunks[target.kind];
  return isThreadOrDraftPathname(pathname) ? ["thread"] : [];
}
