import type { ActionId, SpaceId, GoalId } from "@echo/contracts";
import { redirect } from "@tanstack/react-router";
import { create } from "zustand";
import { useEchoMasterStore, workspacePath } from "../stores/echoMasterStore";

/** Only an explicit draft request should start T3's native Project landing flow. */
export function resolveChatLanding({ location }: { readonly location: { readonly searchStr: string } }) {
  if (new URLSearchParams(location.searchStr).get("draft") !== "1") {
    const { profile, preferredMasterEnvironmentId } = useEchoMasterStore.getState();
    const saved = profile.entries.find((entry) => entry.id === preferredMasterEnvironmentId);
    const path = workspacePath(saved);
    // Preload follows redirects via buildLocation, which only reads `to`.
    // An href-only redirect can recursively preload the same landing route.
    throw redirect({ to: resolveEchoRouteTarget(path) ? path : "/echo", replace: true });
  }
}

export interface EchoOrbitRouteTarget {
  readonly kind: "orbit";
  readonly orbitLevel: "root" | "space" | "goal" | "action" | "loose";
  readonly spaceId?: SpaceId | undefined;
  readonly goalId?: GoalId | undefined;
  readonly actionId?: ActionId | undefined;
  readonly pathname: string;
}

export type EchoRouteTarget =
  | {
      readonly kind: "board";
      readonly spaceId: SpaceId | null;
      readonly boardSlug?: string | undefined;
      readonly pathname: string;
    }
  | {
      readonly kind: "action";
      readonly actionId: ActionId;
      readonly pathname: string;
    }
  | {
      readonly kind: "goal";
      readonly spaceId: SpaceId;
      readonly goalId: GoalId;
      readonly pathname: string;
    }
  | {
      readonly kind: "orchestrator";
      readonly spaceId: SpaceId | null;
      readonly pathname: string;
    }
  | EchoOrbitRouteTarget;

const SHELL_LESS_OR_MODAL_PREFIXES = [
  "/settings",
  "/usage",
  "/pair",
  "/connect",
  "/connect-agent",
  "/welcome",
] as const;

export function safeDecodeURIComponent(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function normalizePathname(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, "");
  return trimmed.length > 0 ? trimmed : "/";
}

/**
 * Legacy Echo redirect routes that immediately bounce into `/settings/*`.
 * They must never overwrite the last non-modal workspace page shown behind Settings.
 */
export function isEchoRedirectPathname(pathname: string): boolean {
  const normalized = normalizePathname(pathname);
  return (
    normalized === "/echo/fleet" ||
    normalized === "/echo/widgets" ||
    normalized.startsWith("/echo/widgets/") ||
    /^\/echo\/spaces\/[^/]+\/rules$/.test(normalized)
  );
}

/**
 * Returns true when `pathname` is a real main-app workspace route that can sit
 * behind `AppRouteModal` (`/settings/*`, `/usage`).
 */
export function isRecordableWorkspacePathname(pathname: string): boolean {
  const normalized = normalizePathname(pathname);
  if (normalized === "/") return false;
  for (const prefix of SHELL_LESS_OR_MODAL_PREFIXES) {
    if (normalized === prefix || normalized.startsWith(`${prefix}/`)) {
      return false;
    }
  }
  if (isEchoRedirectPathname(normalized)) return false;
  return true;
}

/**
 * Parses any Echo main-app route rendered inside `/_chat` so `_chat.tsx` can keep
 * it mounted and inert behind Settings/Usage modals, matching `ThreadRouteView`.
 */
export function resolveEchoRouteTarget(pathname: string): EchoRouteTarget | null {
  const normalized = normalizePathname(pathname);

  if (normalized === "/echo" || normalized === "/echo/board") {
    return { kind: "board", spaceId: null, pathname: normalized };
  }

  const rootBoardSlugMatch = /^\/echo\/boards\/([^/]+)$/.exec(normalized);
  if (rootBoardSlugMatch?.[1]) {
    return {
      kind: "board",
      spaceId: null,
      boardSlug: safeDecodeURIComponent(rootBoardSlugMatch[1]),
      pathname: normalized,
    };
  }

  const spaceBoardMatch = /^\/echo\/spaces\/([^/]+)(?:\/board)?$/.exec(normalized);
  if (spaceBoardMatch?.[1]) {
    return {
      kind: "board",
      spaceId: safeDecodeURIComponent(spaceBoardMatch[1]) as SpaceId,
      pathname: normalized,
    };
  }

  const spaceBoardSlugMatch = /^\/echo\/spaces\/([^/]+)\/boards\/([^/]+)$/.exec(normalized);
  if (spaceBoardSlugMatch?.[1] && spaceBoardSlugMatch[2]) {
    return {
      kind: "board",
      spaceId: safeDecodeURIComponent(spaceBoardSlugMatch[1]) as SpaceId,
      boardSlug: safeDecodeURIComponent(spaceBoardSlugMatch[2]),
      pathname: normalized,
    };
  }

  if (normalized === "/echo/orchestrator") {
    return { kind: "orchestrator", spaceId: null, pathname: normalized };
  }

  const spaceOrchestratorMatch = /^\/echo\/spaces\/([^/]+)\/orchestrator$/.exec(normalized);
  if (spaceOrchestratorMatch?.[1]) {
    return {
      kind: "orchestrator",
      spaceId: safeDecodeURIComponent(spaceOrchestratorMatch[1]) as SpaceId,
      pathname: normalized,
    };
  }

  const actionMatch = /^\/echo\/actions\/([^/]+)$/.exec(normalized);
  if (actionMatch?.[1]) {
    return {
      kind: "action",
      actionId: safeDecodeURIComponent(actionMatch[1]) as ActionId,
      pathname: normalized,
    };
  }

  if (normalized === "/echo/orbit") {
    return { kind: "orbit", orbitLevel: "root", pathname: normalized };
  }

  if (normalized === "/echo/orbit/loose") {
    return { kind: "orbit", orbitLevel: "loose", pathname: normalized };
  }

  const orbitActionMatch = /^\/echo\/orbit\/actions\/([^/]+)$/.exec(normalized);
  if (orbitActionMatch?.[1]) {
    return {
      kind: "orbit",
      orbitLevel: "action",
      actionId: safeDecodeURIComponent(orbitActionMatch[1]) as ActionId,
      pathname: normalized,
    };
  }

  const orbitGoalMatch = /^\/echo\/orbit\/spaces\/([^/]+)\/goals\/([^/]+)$/.exec(normalized);
  if (orbitGoalMatch?.[1] && orbitGoalMatch[2]) {
    return {
      kind: "orbit",
      orbitLevel: "goal",
      spaceId: safeDecodeURIComponent(orbitGoalMatch[1]) as SpaceId,
      goalId: safeDecodeURIComponent(orbitGoalMatch[2]) as GoalId,
      pathname: normalized,
    };
  }

  const orbitSpaceMatch = /^\/echo\/orbit\/spaces\/([^/]+)$/.exec(normalized);
  if (orbitSpaceMatch?.[1]) {
    return {
      kind: "orbit",
      orbitLevel: "space",
      spaceId: safeDecodeURIComponent(orbitSpaceMatch[1]) as SpaceId,
      pathname: normalized,
    };
  }

  const goalMatch = /^\/echo\/spaces\/([^/]+)\/goals\/([^/]+)$/.exec(normalized);
  if (goalMatch?.[1] && goalMatch[2]) {
    return {
      kind: "goal",
      spaceId: safeDecodeURIComponent(goalMatch[1]) as SpaceId,
      goalId: safeDecodeURIComponent(goalMatch[2]) as GoalId,
      pathname: normalized,
    };
  }

  return null;
}

export function orchestratorDestination(spaceId: SpaceId | null) {
  return spaceId === null
    ? ({ to: "/echo/orchestrator" } as const)
    : ({ to: "/echo/spaces/$spaceId/orchestrator", params: { spaceId } } as const);
}

/** The first board by position is the default. The seeded board can be moved. */
export function boardDestination(
  spaceId: SpaceId | null,
  slug: string | null,
  defaultSlug?: string,
) {
  if (slug && slug !== defaultSlug) {
    return spaceId
      ? ({ to: "/echo/spaces/$spaceId/boards/$slug", params: { spaceId, slug } } as const)
      : ({ to: "/echo/boards/$slug", params: { slug } } as const);
  }
  return spaceId
    ? ({ to: "/echo/spaces/$spaceId", params: { spaceId } } as const)
    : ({ to: "/echo" } as const);
}

/** Let the board view resolve the first board by position or offer setup for a new Space. */
export function orbitBoardDestination(spaceId: SpaceId | null) {
  const search = { face: "board" } as const;
  return spaceId === null
    ? ({ to: "/echo/orbit", search } as const)
    : ({ to: "/echo/orbit/spaces/$spaceId", params: { spaceId }, search } as const);
}

/** Keep an open conversation when entering Orbit via the toolbar, account menu or V. */
export function orbitDestination(pathname: string) {
  const href = orbitPathForDashboardPath(pathname);
  return resolveEchoRouteTarget(pathname)?.kind === "orchestrator"
    ? { href, state: { echoOrbitConversation: true as const } }
    : { href };
}

/** Maps a Dashboard Echo pathname to its matching Overview (Orbit) pathname for `V` toggle. */
export function orbitPathForDashboardPath(pathname: string): string {
  const normalized = normalizePathname(pathname);
  const board = /^\/echo(\/spaces\/[^/]+)?\/boards\/([^/]+)$/.exec(normalized);
  if (board?.[2]) {
    const slug = encodeURIComponent(safeDecodeURIComponent(board[2]));
    return "/echo/orbit" + (board[1] ?? "") + "?board=" + slug;
  }
  const actionMatch = /^\/echo\/actions\/([^/]+)$/.exec(normalized);
  if (actionMatch?.[1]) {
    return `/echo/orbit/actions/${actionMatch[1]}`;
  }
  const goalMatch = /^\/echo\/spaces\/([^/]+)\/goals\/([^/]+)$/.exec(normalized);
  if (goalMatch?.[1] && goalMatch[2]) {
    return `/echo/orbit/spaces/${goalMatch[1]}/goals/${goalMatch[2]}`;
  }
  const spaceMatch = /^\/echo\/spaces\/([^/]+)(?:\/board|\/boards\/[^/]+|\/orchestrator)?$/.exec(
    normalized,
  );
  if (spaceMatch?.[1]) {
    return `/echo/orbit/spaces/${spaceMatch[1]}`;
  }
  return "/echo/orbit";
}

/** Maps an active Overview (Orbit) route target back to its corresponding Dashboard route for `V` toggle. */
export function dashboardPathForOrbitTarget(
  target: EchoOrbitRouteTarget,
  boardSlug?: string | null,
): string {
  switch (target.orbitLevel) {
    case "action":
      return target.actionId ? `/echo/actions/${encodeURIComponent(target.actionId)}` : "/echo";
    case "goal":
      return target.spaceId && target.goalId
        ? `/echo/spaces/${encodeURIComponent(target.spaceId)}/goals/${encodeURIComponent(target.goalId)}`
        : "/echo";
    case "space":
      if (!target.spaceId) return "/echo";
      if (boardSlug) {
        return `/echo/spaces/${encodeURIComponent(target.spaceId)}/boards/${encodeURIComponent(boardSlug)}`;
      }
      return `/echo/spaces/${encodeURIComponent(target.spaceId)}`;
    case "root":
    case "loose":
      if (boardSlug) {
        return `/echo/boards/${encodeURIComponent(boardSlug)}`;
      }
      return "/echo";
  }
}

export function echoRouteTargetKey(target: EchoRouteTarget | null): string | null {
  if (!target) return null;
  switch (target.kind) {
    case "board":
      return `board:${target.spaceId ?? "root"}:${target.boardSlug ?? ""}`;
    case "action":
      return `action:${target.actionId}`;
    case "goal":
      return `goal:${target.spaceId}:${target.goalId}`;
    case "orchestrator":
      return `orchestrator:${target.spaceId ?? "root"}`;
    case "orbit":
      return `orbit:${target.orbitLevel}:${target.spaceId ?? ""}:${target.goalId ?? ""}:${target.actionId ?? ""}`;
  }
}

export function serializeRouteSearch(search: unknown): string {
  if (typeof search === "string") {
    if (search.length === 0) return "";
    return search.startsWith("?") ? search : `?${search}`;
  }
  if (!search || typeof search !== "object") return "";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search as Record<string, unknown>)) {
    if (value === undefined || value === null) continue;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      params.set(key, String(value));
    }
  }
  const encoded = params.toString();
  return encoded.length > 0 ? `?${encoded}` : "";
}

interface BackgroundRouteState {
  readonly lastWorkspacePathname: string | null;
  readonly lastWorkspaceSearch: string;
  readonly recordPathname: (pathname: string, search?: string) => void;
  readonly reset: () => void;
}

export const useBackgroundRouteStore = create<BackgroundRouteState>((set) => ({
  lastWorkspacePathname: null,
  lastWorkspaceSearch: "",
  recordPathname: (pathname, search) => {
    if (!isRecordableWorkspacePathname(pathname)) return;
    const normalized = normalizePathname(pathname);
    set((state) => {
      const nextSearch =
        search !== undefined
          ? search
          : state.lastWorkspacePathname === normalized
            ? state.lastWorkspaceSearch
            : "";
      if (state.lastWorkspacePathname === normalized && state.lastWorkspaceSearch === nextSearch) {
        return state;
      }
      return {
        lastWorkspacePathname: normalized,
        lastWorkspaceSearch: nextSearch,
      };
    });
  },
  reset: () => set({ lastWorkspacePathname: null, lastWorkspaceSearch: "" }),
}));

export function recordBackgroundWorkspacePathname(pathname: string, search?: string): void {
  useBackgroundRouteStore.getState().recordPathname(pathname, search);
}
