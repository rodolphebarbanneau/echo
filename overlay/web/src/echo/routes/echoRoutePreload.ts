import { createLazyBoundary } from "../lazyBoundary";
import {
  preloadChatMarkdown,
  preloadChatView,
  getLazyBoundaryOptions,
  preloadThreadRouteView,
} from "../t3";
import { workspacePreloads, type WorkspaceChunk } from "./echoRoutePreload.logic";

export const LazyBoardView = createLazyBoundary(
  () => import("../boards/BoardView").then((module) => ({ default: module.BoardView })),
  getLazyBoundaryOptions(),
);

export const LazyActionView = createLazyBoundary(
  () => import("../actions/ActionView").then((module) => ({ default: module.ActionView })),
  getLazyBoundaryOptions(),
);

export const LazyGoalView = createLazyBoundary(
  () => import("../goals/GoalView").then((module) => ({ default: module.GoalView })),
  getLazyBoundaryOptions(),
);

export const LazyOrbitView = createLazyBoundary(
  () => import("../orbit/OrbitView").then((module) => ({ default: module.OrbitView })),
  getLazyBoundaryOptions(),
);

export const LazyOrchestratorView = createLazyBoundary(
  () =>
    import("../orchestrator/OrchestratorView").then((module) => ({
      default: module.OrchestratorView,
    })),
  getLazyBoundaryOptions(),
);

// Run from the authenticated route loader. Reading bindings during module evaluation
// can see an uninitialized chat adapter on a cold deep link.
export function preloadWorkspacePathname(pathname: string): void {
  const preloaders = {
    board: LazyBoardView.preload,
    action: LazyActionView.preload,
    goal: LazyGoalView.preload,
    orbit: LazyOrbitView.preload,
    orchestrator: LazyOrchestratorView.preload,
    markdown: preloadChatMarkdown,
    chat: preloadChatView,
    thread: preloadThreadRouteView,
  } satisfies Record<WorkspaceChunk, () => void>;
  for (const chunk of workspacePreloads(pathname)) preloaders[chunk]();
}
