import type { ActionId, EchoProjectId, GoalId } from "@echo/contracts";
import { create } from "zustand";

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
      readonly kind: "rules";
      readonly echoProjectId: EchoProjectId;
      readonly pathname: string;
    };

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
    normalized.startsWith("/echo/widgets/")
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

  const actionMatch = /^\/echo\/actions\/([^/]+)$/.exec(normalized);
  if (actionMatch?.[1]) {
    return {
      kind: "action",
      actionId: safeDecodeURIComponent(actionMatch[1]) as ActionId,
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

  const rulesMatch = /^\/echo\/projects\/([^/]+)\/rules$/.exec(normalized);
  if (rulesMatch?.[1]) {
    return {
      kind: "rules",
      echoProjectId: safeDecodeURIComponent(rulesMatch[1]) as EchoProjectId,
      pathname: normalized,
    };
  }

  return null;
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
    case "rules":
      return `rules:${target.echoProjectId}`;
  }
}

interface BackgroundRouteState {
  readonly lastWorkspacePathname: string | null;
  readonly recordPathname: (pathname: string) => void;
  readonly reset: () => void;
}

export const useBackgroundRouteStore = create<BackgroundRouteState>((set) => ({
  lastWorkspacePathname: null,
  recordPathname: (pathname) => {
    if (!isRecordableWorkspacePathname(pathname)) return;
    const normalized = normalizePathname(pathname);
    set((state) =>
      state.lastWorkspacePathname === normalized ? state : { lastWorkspacePathname: normalized },
    );
  },
  reset: () => set({ lastWorkspacePathname: null }),
}));

export function recordBackgroundWorkspacePathname(pathname: string): void {
  useBackgroundRouteStore.getState().recordPathname(pathname);
}
