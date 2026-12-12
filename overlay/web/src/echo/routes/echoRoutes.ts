import type { ActionId, EchoProjectId, GoalId } from "@echo/contracts";
import { create } from "zustand";

export interface EchoOrbitRouteTarget {
  readonly kind: "orbit";
  readonly orbitLevel: "home" | "project" | "goal" | "action" | "loose";
  readonly echoProjectId?: EchoProjectId | undefined;
  readonly goalId?: GoalId | undefined;
  readonly actionId?: ActionId | undefined;
  readonly pathname: string;
}

export type EchoRouteTarget =
  | {
      readonly kind: "board";
      readonly echoProjectId: EchoProjectId | null;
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
      readonly echoProjectId: EchoProjectId;
      readonly goalId: GoalId;
      readonly pathname: string;
    }
  | {
      readonly kind: "orchestrator";
      readonly echoProjectId: EchoProjectId | null;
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

function safeDecodeURIComponent(segment: string): string {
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
    /^\/echo\/projects\/[^/]+\/rules$/.test(normalized)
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
    return { kind: "board", echoProjectId: null, pathname: normalized };
  }

  const homeBoardSlugMatch = /^\/echo\/boards\/([^/]+)$/.exec(normalized);
  if (homeBoardSlugMatch?.[1]) {
    return {
      kind: "board",
      echoProjectId: null,
      boardSlug: safeDecodeURIComponent(homeBoardSlugMatch[1]),
      pathname: normalized,
    };
  }

  const projectBoardMatch = /^\/echo\/projects\/([^/]+)(?:\/board)?$/.exec(normalized);
  if (projectBoardMatch?.[1]) {
    return {
      kind: "board",
      echoProjectId: safeDecodeURIComponent(projectBoardMatch[1]) as EchoProjectId,
      pathname: normalized,
    };
  }

  const projectBoardSlugMatch = /^\/echo\/projects\/([^/]+)\/boards\/([^/]+)$/.exec(normalized);
  if (projectBoardSlugMatch?.[1] && projectBoardSlugMatch[2]) {
    return {
      kind: "board",
      echoProjectId: safeDecodeURIComponent(projectBoardSlugMatch[1]) as EchoProjectId,
      boardSlug: safeDecodeURIComponent(projectBoardSlugMatch[2]),
      pathname: normalized,
    };
  }

  if (normalized === "/echo/orchestrator") {
    return { kind: "orchestrator", echoProjectId: null, pathname: normalized };
  }

  const projectOrchestratorMatch = /^\/echo\/projects\/([^/]+)\/orchestrator$/.exec(normalized);
  if (projectOrchestratorMatch?.[1]) {
    return {
      kind: "orchestrator",
      echoProjectId: safeDecodeURIComponent(projectOrchestratorMatch[1]) as EchoProjectId,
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
    return { kind: "orbit", orbitLevel: "home", pathname: normalized };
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

  const orbitGoalMatch = /^\/echo\/orbit\/projects\/([^/]+)\/goals\/([^/]+)$/.exec(normalized);
  if (orbitGoalMatch?.[1] && orbitGoalMatch[2]) {
    return {
      kind: "orbit",
      orbitLevel: "goal",
      echoProjectId: safeDecodeURIComponent(orbitGoalMatch[1]) as EchoProjectId,
      goalId: safeDecodeURIComponent(orbitGoalMatch[2]) as GoalId,
      pathname: normalized,
    };
  }

  const orbitProjectMatch = /^\/echo\/orbit\/projects\/([^/]+)$/.exec(normalized);
  if (orbitProjectMatch?.[1]) {
    return {
      kind: "orbit",
      orbitLevel: "project",
      echoProjectId: safeDecodeURIComponent(orbitProjectMatch[1]) as EchoProjectId,
      pathname: normalized,
    };
  }

  const goalMatch = /^\/echo\/projects\/([^/]+)\/goals\/([^/]+)$/.exec(normalized);
  if (goalMatch?.[1] && goalMatch[2]) {
    return {
      kind: "goal",
      echoProjectId: safeDecodeURIComponent(goalMatch[1]) as EchoProjectId,
      goalId: safeDecodeURIComponent(goalMatch[2]) as GoalId,
      pathname: normalized,
    };
  }

  return null;
}

/** Maps a Dashboard Echo pathname to its matching Overview (Orbit) pathname for `V` toggle. */
export function orbitPathForDashboardPath(pathname: string): string {
  const normalized = normalizePathname(pathname);
  const actionMatch = /^\/echo\/actions\/([^/]+)$/.exec(normalized);
  if (actionMatch?.[1]) {
    return `/echo/orbit/actions/${actionMatch[1]}`;
  }
  const goalMatch = /^\/echo\/projects\/([^/]+)\/goals\/([^/]+)$/.exec(normalized);
  if (goalMatch?.[1] && goalMatch[2]) {
    return `/echo/orbit/projects/${goalMatch[1]}/goals/${goalMatch[2]}`;
  }
  const projectMatch =
    /^\/echo\/projects\/([^/]+)(?:\/board|\/boards\/[^/]+|\/orchestrator)?$/.exec(normalized);
  if (projectMatch?.[1]) {
    return `/echo/orbit/projects/${projectMatch[1]}`;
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
      return target.echoProjectId && target.goalId
        ? `/echo/projects/${encodeURIComponent(target.echoProjectId)}/goals/${encodeURIComponent(target.goalId)}`
        : "/echo";
    case "project":
      if (!target.echoProjectId) return "/echo";
      if (boardSlug && boardSlug !== "board") {
        return `/echo/projects/${encodeURIComponent(target.echoProjectId)}/boards/${encodeURIComponent(boardSlug)}`;
      }
      return `/echo/projects/${encodeURIComponent(target.echoProjectId)}`;
    case "home":
    case "loose":
      if (boardSlug && boardSlug !== "board") {
        return `/echo/boards/${encodeURIComponent(boardSlug)}`;
      }
      return "/echo";
  }
}

export function echoRouteTargetKey(target: EchoRouteTarget | null): string | null {
  if (!target) return null;
  switch (target.kind) {
    case "board":
      return `board:${target.echoProjectId ?? "home"}:${target.boardSlug ?? ""}`;
    case "action":
      return `action:${target.actionId}`;
    case "goal":
      return `goal:${target.echoProjectId}:${target.goalId}`;
    case "orchestrator":
      return `orchestrator:${target.echoProjectId ?? "home"}`;
    case "orbit":
      return `orbit:${target.orbitLevel}:${target.echoProjectId ?? ""}:${target.goalId ?? ""}:${target.actionId ?? ""}`;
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
